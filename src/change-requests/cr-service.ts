import { CrRepo } from './cr-repo';
import { ChangeRequest, Budget, Committee, PurchaseAgreement, COMMITTEE_DELTA_THRESHOLD } from './cr.types';
import { CrStatus, CrAction, isTerminal } from './cr.enums';
import { assertTransition } from './cr-state-machine';
import { applyDeltaToBudget, computeTotals, sameTotals } from './cr-totals';
import { Errors } from '../common/errors';
import { ReqUser, hasScopedPolicy, PolicyAction } from '../common/policy';
import { CommitteeConfig, assertCanVote, buildCommittee, committeeOutcome, requiresCommittee } from './cr-committee';

/** Statuses whose totals may still be recomputed: no approval decision has been made yet. */
const RECOMPUTABLE_STATUSES = [CrStatus.DRAFT, CrStatus.SUBMITTED, CrStatus.PENDING_APPROVAL];

/**
 * Orchestrates CR actions. The transition + audit helper is provided
 */
export class CrService {
	constructor(
		private readonly repo: CrRepo,
		private readonly agreements: Map<string, PurchaseAgreement>,
		private readonly budgets: Map<string, Budget>,
		// Committee membership used when routing large changes to a vote (Task 3).
		private readonly committeeConfig?: CommitteeConfig,
	) {}

	/**
	 * Load a CR for this user or throw NOT_FOUND. A CR outside the user's read scope is reported as
	 * NOT_FOUND (not FORBIDDEN) so callers can't tell whether it exists.
	 */
	private getOrThrow(user: ReqUser, id: string): ChangeRequest {
		const cr = this.repo.findOne(user, id);
		if (!cr || !this.canRead(user, cr)) {
			throw Errors.notFound(`CR ${id} not found`);
		}
		return cr;
	}

	private canRead(user: ReqUser, cr: ChangeRequest): boolean {
		return hasScopedPolicy(user, PolicyAction.READ, cr);
	}

	/** Apply a legal transition and append an immutable audit entry. Provided helper. */
	private transition(cr: ChangeRequest, to: CrStatus, action: CrAction, byUserId: string, at: string, note?: string): void {
		assertTransition(cr.status, to);
		cr.status = to;
		cr.audit = [...cr.audit, { action, byUserId, at, note }];
	}

	submit(user: ReqUser, id: string, at: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!hasScopedPolicy(user, PolicyAction.UPDATE, cr)) {
			throw Errors.forbidden('Cannot submit');
		}
		this.assertValidDraftChanges(cr.draftChanges, at);
		this.transition(cr, CrStatus.SUBMITTED, CrAction.SUBMIT, user.id, at);
		return this.repo.save(cr);
	}

	sendForApproval(user: ReqUser, id: string, at: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!hasScopedPolicy(user, PolicyAction.UPDATE, cr)) {
			throw Errors.forbidden('Cannot send for approval');
		}

		assertTransition(cr.status, CrStatus.PENDING_APPROVAL);
		const totals = this.getTotals(cr);
		// Build (and validate) the committee before any change, so a bad config leaves the CR untouched.
		const committee = requiresCommittee(totals.delta) ? buildCommittee(this.committeeConfig) : undefined;

		cr.totals = totals;
		this.transition(cr, CrStatus.PENDING_APPROVAL, CrAction.SEND_FOR_APPROVAL, user.id, at);
		if (committee) {
			this.routeToCommittee(cr, committee, user.id, at, `|delta| ${Math.abs(totals.delta)} > ${COMMITTEE_DELTA_THRESHOLD}`);
		}
		return this.repo.save(cr);
	}

	approve(user: ReqUser, id: string, at: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!hasScopedPolicy(user, PolicyAction.APPROVE, cr)) {
			throw Errors.forbidden('Cannot approve');
		}
		assertTransition(cr.status, CrStatus.APPROVED);

		const totals = this.getTotals(cr);
		const committee = requiresCommittee(totals.delta) ? buildCommittee(this.committeeConfig) : undefined;

		if (committee) {
			const note = `|delta| ${Math.abs(totals.delta)} > ${COMMITTEE_DELTA_THRESHOLD}; routed to committee by approver`;
			this.routeToCommittee(cr, committee, user.id, at, note);
		} else {
			if (cr.createdBy === user.id) {
				throw Errors.forbidden('Cannot approve your own change request');
			}
			this.transition(cr, CrStatus.APPROVED, CrAction.APPROVE, user.id, at);
			cr.approvals = [...cr.approvals, { userId: user.id, action: CrAction.APPROVE, at }];
		}
		cr.totals = totals;
		return this.repo.save(cr);
	}

	castVote(user: ReqUser, id: string, decision: 'APPROVE' | 'REJECT', at: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!hasScopedPolicy(user, PolicyAction.APPROVE, cr)) {
			throw Errors.forbidden('Cannot cast vote');
		}

		assertCanVote(cr, user);
		const committee = { ...cr.committee, votes: [...cr.committee.votes, { userId: user.id, decision, at }] };
		cr.committee = committee;

		if (decision === 'APPROVE') {
			cr.approvals = [...cr.approvals, { userId: user.id, action: CrAction.CAST_VOTE, at }];
		}

		const outcome = committeeOutcome(committee);
		if (outcome !== 'PENDING') {
			committee.resolvedAt = at;
			const { votes, members, head } = committee;
			const approvedCount = votes.filter((v) => v.decision === 'APPROVE').length;
			const headVote = votes.find((v) => v.userId === head)?.decision ?? 'NONE';
			const note = `${approvedCount}/${members.length} approved, head ${headVote}`;
			this.transition(cr, CrStatus.COMMITTEE_DECISION, CrAction.RESOLVE_COMMITTEE, user.id, at, note);
			this.transition(
				cr,
				outcome === 'APPROVED' ? CrStatus.APPROVED : CrStatus.REJECTED,
				CrAction.RESOLVE_COMMITTEE,
				user.id,
				at,
				`Committee ${outcome}`,
			);
		}
		return this.repo.save(cr);
	}

	returnToDraft(user: ReqUser, id: string, at: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!hasScopedPolicy(user, PolicyAction.UPDATE, cr)) {
			throw Errors.forbidden('Cannot return to draft');
		}
		this.transition(cr, CrStatus.RETURNED, CrAction.RETURN, user.id, at);
		this.transition(cr, CrStatus.DRAFT, CrAction.RETURN, user.id, at);
		cr.approvals = [];
		cr.committee = undefined;
		return this.repo.save(cr);
	}

	reject(user: ReqUser, id: string, at: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!hasScopedPolicy(user, PolicyAction.APPROVE, cr)) {
			throw Errors.forbidden('Cannot reject');
		}
		this.transition(cr, CrStatus.REJECTED, CrAction.REJECT, user.id, at);
		return this.repo.save(cr);
	}

	cancel(user: ReqUser, id: string, at: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!hasScopedPolicy(user, PolicyAction.UPDATE, cr)) {
			throw Errors.forbidden('Cannot cancel');
		}
		this.transition(cr, CrStatus.CANCELLED, CrAction.CANCEL, user.id, at);
		return this.repo.save(cr);
	}

	apply(user: ReqUser, id: string, at: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!hasScopedPolicy(user, PolicyAction.APPLY, cr)) {
			throw Errors.forbidden('Cannot apply');
		}
		assertTransition(cr.status, CrStatus.APPLIED);

		const agreement = this.getAgreementOrThrow(cr);
		const budget = this.getBudgetOrThrow(agreement);

		const totals = this.getTotals(cr);

		// Check that the agreement totals haven't changed since the CR was approved. If it has, the CR is stale
		if (!sameTotals(totals, cr.totals)) {
			throw Errors.conflict(
				`Agreement ${agreement.id} changed since this CR was approved (approved delta ${cr.totals.delta}, now ${totals.delta}); ` +
					'cancel or reject it and raise a new CR',
			);
		}
		if (totals.delta > 0 && budget.balance < totals.delta) {
			throw Errors.insufficientBudget(`Budget balance ${budget.balance} cannot cover change delta ${totals.delta}`);
		}

		this.transition(cr, CrStatus.APPLIED, CrAction.APPLY, user.id, at);
		const saved = this.repo.save(cr);
		this.saveBudget(applyDeltaToBudget(budget, totals.delta));
		this.saveAgreement(this.applyChangesToAgreement(agreement, cr.draftChanges, totals.newTotal));
		return saved;
	}

	private saveAgreement(updatedAgreement: PurchaseAgreement): void {
		this.agreements.set(updatedAgreement.id, updatedAgreement);
	}

	private applyChangesToAgreement(
		agreement: PurchaseAgreement,
		changes: ChangeRequest['draftChanges'],
		newTotal: number,
	): PurchaseAgreement {
		const lineItems = changes?.lineItems?.length ? changes.lineItems.map((li) => ({ ...li })) : agreement.lineItems;
		return { ...agreement, lineItems, total: newTotal, endDate: changes?.newEndDate ?? agreement.endDate };
	}

	private getBudgetOrThrow(agreement: PurchaseAgreement): Budget {
		const budget = this.budgets.get(agreement.budgetId);
		if (!budget) throw Errors.notFound('Budget not found');
		if (budget.orgCode !== agreement.orgCode || budget.currency !== agreement.currency) {
			throw Errors.validation(
				`Budget ${budget.id} (${budget.orgCode}, ${budget.currency}) does not match agreement ${agreement.id} ` +
					`(${agreement.orgCode}, ${agreement.currency})`,
			);
		}
		return budget;
	}

	private getAgreementOrThrow(cr: ChangeRequest): PurchaseAgreement {
		const agreement = this.agreements.get(cr.agreementId);
		// An agreement from another org is treated as missing, like a cross-org CR.
		if (!agreement || agreement.orgCode !== cr.orgCode) {
			throw Errors.notFound('Agreement not found');
		}
		return agreement;
	}

	private saveBudget(updatedBudget: Budget): void {
		this.budgets.set(updatedBudget.id, updatedBudget);
	}

	private getTotals(cr: ChangeRequest): ChangeRequest['totals'] {
		return computeTotals(this.getAgreementOrThrow(cr), cr);
	}

	/** Move a PENDING_APPROVAL CR to COMMITTEE_VOTING with an already-validated committee snapshot. */
	private routeToCommittee(cr: ChangeRequest, committee: Committee, userId: string, at: string, note: string): void {
		this.transition(cr, CrStatus.COMMITTEE_VOTING, CrAction.SEND_FOR_APPROVAL, userId, at, note);
		cr.committee = committee;
	}

	/** `now` is the action time (`at`), so the check is deterministic and doesn't depend on the clock. */
	private assertValidDraftChanges(changes: ChangeRequest['draftChanges'], now: string): void {
		for (const li of changes?.lineItems ?? []) {
			if (!li.sku) throw Errors.validation('Line item SKU is required');
			if (!Number.isFinite(li.quantity) || li.quantity < 0) {
				throw Errors.validation(`Line item ${li.sku}: quantity must be a non-negative number (got ${li.quantity})`);
			}
			if (!Number.isFinite(li.unitPrice) || li.unitPrice < 0) {
				throw Errors.validation(`Line item ${li.sku}: unit price must be a non-negative number (got ${li.unitPrice})`);
			}
		}
		if (changes?.newEndDate !== undefined) {
			const newEnd = Date.parse(changes.newEndDate);
			if (Number.isNaN(newEnd)) {
				throw Errors.validation(`newEndDate is not a valid date (got ${changes.newEndDate})`);
			}
			// An agreement can't be set to end in the past.
			if (newEnd <= Date.parse(now)) {
				throw Errors.validation(`newEndDate ${changes.newEndDate} must be in the future (now ${now})`);
			}
		}
	}

	/** Read a single CR. */
	get(user: ReqUser, id: string): ChangeRequest {
		return this.getOrThrow(user, id);
	}

	/** List the CRs this user is allowed to see. Honor the user's read scope (u/w/o). */
	list(user: ReqUser): ChangeRequest[] {
		return this.repo.list(user).filter((cr) => this.canRead(user, cr));
	}

	/**
	 * Recompute and persist totals for a CR. Only before a decision: once a CR is approved (or sent to
	 * the committee) its totals are what was approved, and apply compares against them; terminal CRs
	 * are immutable.
	 */
	recomputeTotals(user: ReqUser, id: string): ChangeRequest {
		const cr = this.getOrThrow(user, id);
		if (!hasScopedPolicy(user, PolicyAction.UPDATE, cr)) {
			throw Errors.forbidden('Cannot recompute totals');
		}
		if (isTerminal(cr.status)) throw Errors.terminal(`Cannot recompute totals of a ${cr.status} change request`);
		if (!RECOMPUTABLE_STATUSES.includes(cr.status)) {
			throw Errors.illegalTransition(
				`Cannot recompute totals of a ${cr.status} change request; its totals are already approved or under vote`,
			);
		}
		cr.totals = this.getTotals(cr);
		return this.repo.save(cr);
	}
}
