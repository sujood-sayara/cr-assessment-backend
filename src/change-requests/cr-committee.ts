import { Errors } from '../common/errors';
import { ReqUser } from '../common/policy';
import { CrStatus, isTerminal } from './cr.enums';
import { ChangeRequest, Committee, COMMITTEE_DELTA_THRESHOLD } from './cr.types';

export type CommitteeOutcome = 'APPROVED' | 'REJECTED' | 'PENDING';

export interface CommitteeConfig {
	members: string[];
	head: string;
}

/** True if a change of this size must go to the committee instead of a single approver. */
export function requiresCommittee(delta: number): boolean {
	return Math.abs(delta) > COMMITTEE_DELTA_THRESHOLD;
}

/** Build a fresh committee snapshot for a CR; throws VALIDATION if the config can never approve. */
export function buildCommittee(config: CommitteeConfig | undefined): Committee {
	if (!config) throw Errors.validation('Committee config not provided for large-delta CR');
	if (config.members.length === 0) throw Errors.validation('Committee has no members');
	if (new Set(config.members).size !== config.members.length) {
		throw Errors.validation('Committee members must be unique');
	}
	if (!config.members.includes(config.head)) {
		throw Errors.validation(`Committee head ${config.head} must be a committee member`);
	}
	return { members: [...config.members], head: config.head, votes: [] };
}

/**
 * Decide the committee result from the votes cast so far (majority-plus-head rule).
 *
 * - APPROVED: more than half of ALL members approved, and the head is one of them.
 * - REJECTED: the head rejected (veto), or too few members are left to reach a majority.
 * - PENDING:  neither is settled yet; keep collecting votes.
 */
export function committeeOutcome(committee: Committee): CommitteeOutcome {
	const totalCommitteeMembers = committee.members.length;
	const majority = Math.floor(totalCommitteeMembers / 2) + 1;
	const approvals = committee.votes.filter((v) => v.decision === 'APPROVE').length;
	const rejections = committee.votes.length - approvals;
	const headVote = committee.votes.find((v) => v.userId === committee.head)?.decision;

	if (headVote === 'REJECT') return 'REJECTED';
	if (approvals >= majority && headVote === 'APPROVE') return 'APPROVED';
	if (totalCommitteeMembers - rejections < majority) return 'REJECTED';
	return 'PENDING';
}

export function assertCanVote(cr: ChangeRequest, user: ReqUser): void {
	if (isTerminal(cr.status)) throw Errors.terminal(`Cannot vote on a ${cr.status} change request`);
	if (cr.status !== CrStatus.COMMITTEE_VOTING) {
		throw Errors.illegalTransition(`Cannot vote on a ${cr.status} change request; voting requires COMMITTEE_VOTING`);
	}
	const committee = cr.committee;
	if (!committee) throw Errors.validation('CR has no committee assigned');
	if (!committee.members.includes(user.id)) throw Errors.forbidden('Only committee members may vote');
	if (committee.votes.some((v) => v.userId === user.id)) throw Errors.conflict('User has already cast a vote');
}
