import { CrStatus, CrAction } from '../src/change-requests/cr.enums';
import { Errors } from '../src/common/errors';
import { AT, items, makeCr, setup } from './helpers';

describe('approval flow: small delta (single approver)', () => {
	it('should be moved from DRAFT -> SUBMITTED -> PENDING_APPROVAL -> APPROVED -> APPLIED, with one audit entry per step when user has approve and update access', () => {
		const seedWithFullInfo = setup();
		const { alice, mona } = seedWithFullInfo.u;

		seedWithFullInfo.service.submit(alice, 'CR-DRAFT', '2026-03-01T09:00:00.000Z');
		seedWithFullInfo.service.sendForApproval(alice, 'CR-DRAFT', '2026-03-01T09:05:00.000Z');
		seedWithFullInfo.service.approve(mona, 'CR-DRAFT', '2026-03-01T09:10:00.000Z');
		const applied = seedWithFullInfo.service.apply(mona, 'CR-DRAFT', '2026-03-01T09:15:00.000Z');

		expect(applied.status).toBe(CrStatus.APPLIED);
		expect(applied.audit).toEqual([
			{ action: CrAction.SUBMIT, byUserId: 'alice', at: '2026-03-01T09:00:00.000Z', note: undefined },
			{ action: CrAction.SEND_FOR_APPROVAL, byUserId: 'alice', at: '2026-03-01T09:05:00.000Z', note: undefined },
			{ action: CrAction.APPROVE, byUserId: 'mona', at: '2026-03-01T09:10:00.000Z', note: undefined },
			{ action: CrAction.APPLY, byUserId: 'mona', at: '2026-03-01T09:15:00.000Z', note: undefined },
		]);
		expect(applied.approvals).toEqual([{ userId: 'mona', action: CrAction.APPROVE, at: '2026-03-01T09:10:00.000Z' }]);
	});

	it('recomputes totals on send-for-approval instead of trusting stored ones (seed CR-DRAFT has 0/0/0)', () => {
		const seedWithFullInfo = setup();
		seedWithFullInfo.service.submit(seedWithFullInfo.u.alice, 'CR-DRAFT', AT);
		const cr = seedWithFullInfo.service.sendForApproval(seedWithFullInfo.u.alice, 'CR-DRAFT', AT);
		expect(cr.totals).toEqual({ baselineTotal: 8000, newTotal: 8500, delta: 500 });
	});

	it('apply consumes budget for a positive delta and keeps balance = allocated - booked - spent', () => {
		const seedWithFullInfo = setup();
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		const b = seedWithFullInfo.budgets.get('BUD-1');
		expect(b).toMatchObject({ allocated: 20000, booked: 8500, spent: 2000, balance: 9500 });
		expect(b.balance).toBe(b.allocated - b.booked - b.spent);
	});

	it('apply releases budget for a negative delta', () => {
		const seedWithFullInfo = setup({
			extraCrs: [makeCr('CR-DOWN', { status: CrStatus.PENDING_APPROVAL, draftChanges: { lineItems: items(9) } })],
		});
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-DOWN', AT);
		seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-DOWN', AT);
		expect(seedWithFullInfo.budgets.get('BUD-1')).toMatchObject({ booked: 7500, balance: 10500 });
	});

	it('the author cannot approve their own CR, even with approve rights', () => {
		const seedWithFullInfo = setup({ extraCrs: [makeCr('CR-MONA', { createdBy: 'mona', status: CrStatus.PENDING_APPROVAL })] });
		expect(() => seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-MONA', AT)).toThrow(
			expect.objectContaining({ code: 'FORBIDDEN' }),
		);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-MONA').status).toBe(CrStatus.PENDING_APPROVAL);
	});

	it.each([
		{ status: CrStatus.DRAFT, id: 'CR-DRAFT' },
		{ status: CrStatus.SUBMITTED, id: 'CR-SUB' },
	])('should not approve a $status CR (it has not been sent for approval yet)', ({ status, id }) => {
		const seedWithFullInfo = setup({ extraCrs: [makeCr('CR-SUB', { status: CrStatus.SUBMITTED })] });
		expect(() => seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, id, AT)).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, id).status).toBe(status);
	});

	it('cannot send a DRAFT for approval without submitting first', () => {
		const seedWithFullInfo = setup();
		expect(() => seedWithFullInfo.service.sendForApproval(seedWithFullInfo.u.alice, 'CR-DRAFT', AT)).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-DRAFT').status).toBe(CrStatus.DRAFT);
	});
});

describe('apply: budget guard', () => {
	function withBudget(budgetId: string) {
		const seedWithFullInfo = setup();
		seedWithFullInfo.agreements.set('AGR-1', { ...seedWithFullInfo.agreements.get('AGR-1'), budgetId });
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT); // delta +500
		return seedWithFullInfo;
	}

	it('fails with INSUFFICIENT_BUDGET and leaves the CR APPROVED and the budget untouched', () => {
		const seedWithFullInfo = withBudget('BUD-LOW'); // balance 100 < 500
		const before = { ...seedWithFullInfo.budgets.get('BUD-LOW') };
		expect(() => seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT)).toThrow(
			expect.objectContaining({ code: 'INSUFFICIENT_BUDGET' }),
		);
		expect(seedWithFullInfo.budgets.get('BUD-LOW')).toEqual(before);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL').status).toBe(CrStatus.APPROVED);
	});

	it('succeeds when the balance exactly covers the delta (boundary)', () => {
		const seedWithFullInfo = withBudget('BUD-EXACT');
		seedWithFullInfo.budgets.set('BUD-EXACT', {
			id: 'BUD-EXACT',
			orgCode: 'org-alpha',
			currency: 'USD',
			allocated: 500,
			booked: 0,
			spent: 0,
			balance: 500,
		});
		seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		expect(seedWithFullInfo.budgets.get('BUD-EXACT').balance).toBe(0);
	});

	it('fails by one cent over the balance', () => {
		const seedWithFullInfo = withBudget('BUD-CENT');
		seedWithFullInfo.budgets.set('BUD-CENT', {
			id: 'BUD-CENT',
			orgCode: 'org-alpha',
			currency: 'USD',
			allocated: 499.99,
			booked: 0,
			spent: 0,
			balance: 499.99,
		});
		expect(() => seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT)).toThrow(
			expect.objectContaining({ code: 'INSUFFICIENT_BUDGET' }),
		);
	});

	it('a negative delta applies even with a tiny balance (nothing is consumed)', () => {
		const seedWithFullInfo = setup({
			extraCrs: [makeCr('CR-DOWN', { status: CrStatus.PENDING_APPROVAL, draftChanges: { lineItems: items(9) } })],
		});
		seedWithFullInfo.agreements.set('AGR-1', { ...seedWithFullInfo.agreements.get('AGR-1'), budgetId: 'BUD-LOW' });
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-DOWN', AT);
		expect(seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-DOWN', AT).status).toBe(CrStatus.APPLIED);
		expect(seedWithFullInfo.budgets.get('BUD-LOW').balance).toBe(600);
	});

	it.each([
		{ status: CrStatus.DRAFT, id: 'CR-DRAFT' },
		{ status: CrStatus.PENDING_APPROVAL, id: 'CR-PENDING-SMALL' },
	])('should not apply a $status CR and leave the budget and agreement untouched', ({ status, id }) => {
		const seedWithFullInfo = setup();
		const budgetBefore = { ...seedWithFullInfo.budgets.get('BUD-1') };
		const agreementBefore = { ...seedWithFullInfo.agreements.get('AGR-1') };

		expect(() => seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, id, AT)).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
		expect(seedWithFullInfo.budgets.get('BUD-1')).toEqual(budgetBefore);
		expect(seedWithFullInfo.agreements.get('AGR-1')).toEqual(agreementBefore);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, id).status).toBe(status);
	});

	it('cannot apply the same CR twice (second apply hits TERMINAL_STATE, budget charged once)', () => {
		const seedWithFullInfo = setup();
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		expect(() => seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT)).toThrow(
			expect.objectContaining({ code: 'TERMINAL_STATE' }),
		);
		expect(seedWithFullInfo.budgets.get('BUD-1').balance).toBe(9500);
	});

	// BUD-LOW has a balance of 100, CR-PENDING-SMALL needs 500: approved, but it can't be applied.
	it('should let the author cancel an approved CR the budget cannot cover', () => {
		const seedWithFullInfo = withBudget('BUD-LOW');
		expect(() => seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT)).toThrow(
			expect.objectContaining({ code: 'INSUFFICIENT_BUDGET' }),
		);

		const cr = seedWithFullInfo.service.cancel(seedWithFullInfo.u.alice, 'CR-PENDING-SMALL', AT);
		expect(cr.status).toBe(CrStatus.CANCELLED);
		expect(seedWithFullInfo.budgets.get('BUD-LOW').balance).toBe(100);
	});

	it('if the budget is topped up, the same approved CR can be applied later', () => {
		const seedWithFullInfo = withBudget('BUD-LOW');
		expect(() => seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT)).toThrow(
			expect.objectContaining({ code: 'INSUFFICIENT_BUDGET' }),
		);
		seedWithFullInfo.budgets.set('BUD-LOW', { ...seedWithFullInfo.budgets.get('BUD-LOW'), allocated: 600, balance: 600 });
		expect(seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT).status).toBe(CrStatus.APPLIED);
	});
});

describe('apply: updates the agreement', () => {
	it('replaces the agreement line items and total with the CR’s new ones', () => {
		const seedWithFullInfo = setup();
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		expect(seedWithFullInfo.agreements.get('AGR-1')).toMatchObject({ total: 8500, lineItems: items(11) });
	});

	it('extends the end date for a DURATION change and leaves items alone', () => {
		const cr = makeCr('CR-DUR', { type: ['DURATION'], status: CrStatus.PENDING_APPROVAL, draftChanges: { newEndDate: '2027-06-30' } });
		const seedWithFullInfo = setup({ extraCrs: [cr] });
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-DUR', AT);
		seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-DUR', AT);
		expect(seedWithFullInfo.agreements.get('AGR-1')).toMatchObject({ endDate: '2027-06-30', total: 8000, lineItems: items(10) });
		expect(seedWithFullInfo.budgets.get('BUD-1').balance).toBe(10000);
	});

	it('a later CR approved against the old baseline is refused with CONFLICT (no double charge)', () => {
		// Both CRs were approved against baseline 8000. After the first is applied, AGR-1 is 8500, so the
		// second CR's approved delta (+4000) no longer matches what applying it would do (+3500).
		const seedWithFullInfo = setup();
		const { mona, carl, dina } = seedWithFullInfo.u;
		seedWithFullInfo.service.approve(mona, 'CR-PENDING-SMALL', AT);
		seedWithFullInfo.service.approve(mona, 'CR-PENDING-LARGE', AT);
		seedWithFullInfo.service.castVote(carl, 'CR-PENDING-LARGE', 'APPROVE', AT);
		seedWithFullInfo.service.castVote(dina, 'CR-PENDING-LARGE', 'APPROVE', AT);

		seedWithFullInfo.service.apply(mona, 'CR-PENDING-SMALL', AT);
		const budgetAfterFirst = { ...seedWithFullInfo.budgets.get('BUD-1') };
		expect(() => seedWithFullInfo.service.apply(mona, 'CR-PENDING-LARGE', AT)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));

		expect(seedWithFullInfo.budgets.get('BUD-1')).toEqual(budgetAfterFirst);
		expect(seedWithFullInfo.budgets.get('BUD-1')).toMatchObject({ booked: 8500, balance: 9500 });
		expect(seedWithFullInfo.agreements.get('AGR-1').total).toBe(8500);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-PENDING-LARGE').status).toBe(CrStatus.APPROVED);
	});

	it('a CR approved after an earlier one was applied uses the new baseline', () => {
		const seedWithFullInfo = setup();
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		// CR-PENDING-LARGE sets SKU A to 18: against the new 8500 baseline that is +3500.
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-LARGE', AT);
		seedWithFullInfo.service.castVote(seedWithFullInfo.u.carl, 'CR-PENDING-LARGE', 'APPROVE', AT);
		const approved = seedWithFullInfo.service.castVote(seedWithFullInfo.u.dina, 'CR-PENDING-LARGE', 'APPROVE', AT);
		expect(approved.totals).toEqual({ baselineTotal: 8500, newTotal: 12000, delta: 3500 });
		seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-LARGE', AT);
		expect(seedWithFullInfo.budgets.get('BUD-1')).toMatchObject({ booked: 12000, balance: 6000 });
		expect(seedWithFullInfo.agreements.get('AGR-1').total).toBe(12000);
	});

	it('a failed apply changes neither the agreement nor the budget', () => {
		const seedWithFullInfo = withBudgetLow();
		const agreementBefore = { ...seedWithFullInfo.agreements.get('AGR-1') };
		expect(() => seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT)).toThrow(
			expect.objectContaining({ code: 'INSUFFICIENT_BUDGET' }),
		);
		expect(seedWithFullInfo.agreements.get('AGR-1')).toEqual(agreementBefore);
	});

	it('a CONFLICT when saving the CR leaves the budget and agreement untouched', () => {
		const seedWithFullInfo = setup();
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		const budgetBefore = { ...seedWithFullInfo.budgets.get('BUD-1') };
		const agreementBefore = { ...seedWithFullInfo.agreements.get('AGR-1') };
		jest.spyOn(seedWithFullInfo.repo, 'save').mockImplementationOnce(() => {
			throw Errors.conflict();
		});
		expect(() => seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT)).toThrow(
			expect.objectContaining({ code: 'CONFLICT' }),
		);
		expect(seedWithFullInfo.budgets.get('BUD-1')).toEqual(budgetBefore);
		expect(seedWithFullInfo.agreements.get('AGR-1')).toEqual(agreementBefore);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL').status).toBe(CrStatus.APPROVED);
	});

	function withBudgetLow() {
		const seedWithFullInfo = setup();
		seedWithFullInfo.agreements.set('AGR-1', { ...seedWithFullInfo.agreements.get('AGR-1'), budgetId: 'BUD-LOW' });
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		return seedWithFullInfo;
	}
});

describe('draft validation', () => {
	it.each([
		['negative quantity', [{ sku: 'A', quantity: -100, unitPrice: 500 }]],
		['negative price', [{ sku: 'A', quantity: 1, unitPrice: -5 }]],
		['NaN quantity', [{ sku: 'A', quantity: NaN, unitPrice: 500 }]],
		['infinite price', [{ sku: 'A', quantity: 1, unitPrice: Infinity }]],
		['missing SKU', [{ sku: '', quantity: 1, unitPrice: 500 }]],
	])('%s -> VALIDATION on submit, and the CR stays DRAFT', (_label, lineItems) => {
		const seedWithFullInfo = setup({ extraCrs: [makeCr('CR-BAD', { draftChanges: { lineItems } })] });
		expect(() => seedWithFullInfo.service.submit(seedWithFullInfo.u.alice, 'CR-BAD', AT)).toThrow(
			expect.objectContaining({ code: 'VALIDATION' }),
		);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-BAD').status).toBe(CrStatus.DRAFT);
	});

	it('an invalid end date -> VALIDATION', () => {
		const seedWithFullInfo = setup({ extraCrs: [makeCr('CR-BAD-DATE', { draftChanges: { newEndDate: 'not-a-date' } })] });
		expect(() => seedWithFullInfo.service.submit(seedWithFullInfo.u.alice, 'CR-BAD-DATE', AT)).toThrow(
			expect.objectContaining({ code: 'VALIDATION' }),
		);
	});

	// "Now" is the action time AT = 2026-03-01T10:00Z.
	it.each([
		{ when: 'in the past', newEndDate: '2026-02-01' },
		{ when: 'earlier today', newEndDate: '2026-03-01' },
	])('should refuse a new end date $when', ({ newEndDate }) => {
		const seedWithFullInfo = setup({ extraCrs: [makeCr('CR-OLD-DATE', { type: ['DURATION'], draftChanges: { newEndDate } })] });
		expect(() => seedWithFullInfo.service.submit(seedWithFullInfo.u.alice, 'CR-OLD-DATE', AT)).toThrow(
			expect.objectContaining({ code: 'VALIDATION', message: expect.stringMatching(/must be in the future/) }),
		);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-OLD-DATE').status).toBe(CrStatus.DRAFT);
	});

	it('should accept a new end date in the future, even if it shortens the agreement', () => {
		// AGR-1 ends 2026-12-31; 2026-06-30 is earlier than that but still after now.
		const seedWithFullInfo = setup({
			extraCrs: [makeCr('CR-NEW-DATE', { type: ['DURATION'], draftChanges: { newEndDate: '2026-06-30' } })],
		});
		expect(seedWithFullInfo.service.submit(seedWithFullInfo.u.alice, 'CR-NEW-DATE', AT).status).toBe(CrStatus.SUBMITTED);
	});

	it('quantity 0 and fractional quantities are allowed', () => {
		const seedWithFullInfo = setup({
			extraCrs: [
				makeCr('CR-OK', {
					draftChanges: {
						lineItems: [
							{ sku: 'A', quantity: 0, unitPrice: 500 },
							{ sku: 'B', quantity: 2.5, unitPrice: 100 },
						],
					},
				}),
			],
		});
		expect(seedWithFullInfo.service.submit(seedWithFullInfo.u.alice, 'CR-OK', AT).status).toBe(CrStatus.SUBMITTED);
	});
});

describe('return to draft', () => {
	it('PENDING_APPROVAL -> RETURNED -> DRAFT, audits both steps and resets approval progress', () => {
		const seedWithFullInfo = setup();
		const cr = seedWithFullInfo.service.returnToDraft(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		expect(cr.status).toBe(CrStatus.DRAFT);
		expect(cr.audit.map((a) => a.action)).toEqual([CrAction.RETURN, CrAction.RETURN]);
		expect(cr.approvals).toEqual([]);
		expect(cr.committee).toBeUndefined();
	});

	it('clears approvals and committee left over from an earlier round', () => {
		const stale = makeCr('CR-OLD-ROUND', {
			status: CrStatus.PENDING_APPROVAL,
			approvals: [{ userId: 'carl', action: CrAction.CAST_VOTE, at: AT }],
			committee: { members: ['carl', 'dina'], head: 'dina', votes: [{ userId: 'carl', decision: 'APPROVE', at: AT }] },
		});
		const seedWithFullInfo = setup({ extraCrs: [stale] });
		const cr = seedWithFullInfo.service.returnToDraft(seedWithFullInfo.u.mona, 'CR-OLD-ROUND', AT);
		expect(cr.approvals).toEqual([]);
		expect(cr.committee).toBeUndefined();
	});

	it('a returned CR can go through the whole flow again', () => {
		const seedWithFullInfo = setup();
		seedWithFullInfo.service.returnToDraft(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		seedWithFullInfo.service.submit(seedWithFullInfo.u.alice, 'CR-PENDING-SMALL', AT);
		seedWithFullInfo.service.sendForApproval(seedWithFullInfo.u.alice, 'CR-PENDING-SMALL', AT);
		expect(seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT).status).toBe(CrStatus.APPROVED);
	});

	it('should not return a DRAFT CR (it is not pending, so there is nothing to return)', () => {
		const seedWithFullInfo = setup();
		expect(() => seedWithFullInfo.service.returnToDraft(seedWithFullInfo.u.mona, 'CR-DRAFT', AT)).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-DRAFT').status).toBe(CrStatus.DRAFT);
	});

	it('should not return an APPLIED CR (terminal states are immutable)', () => {
		const seedWithFullInfo = setup();
		expect(() => seedWithFullInfo.service.returnToDraft(seedWithFullInfo.u.mona, 'CR-APPLIED', AT)).toThrow(
			expect.objectContaining({ code: 'TERMINAL_STATE' }),
		);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-APPLIED').status).toBe(CrStatus.APPLIED);
	});
});

describe('reject and cancel', () => {
	it('an approver can reject a pending CR; it is then terminal', () => {
		const seedWithFullInfo = setup();
		const cr = seedWithFullInfo.service.reject(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		expect(cr.status).toBe(CrStatus.REJECTED);
		expect(cr.audit).toEqual([{ action: CrAction.REJECT, byUserId: 'mona', at: AT, note: undefined }]);
	});

	it('the author can cancel a draft', () => {
		const seedWithFullInfo = setup();
		expect(seedWithFullInfo.service.cancel(seedWithFullInfo.u.alice, 'CR-DRAFT', AT).status).toBe(CrStatus.CANCELLED);
	});

	it('the author can cancel a submitted CR', () => {
		const seedWithFullInfo = setup();
		seedWithFullInfo.service.submit(seedWithFullInfo.u.alice, 'CR-DRAFT', AT);
		expect(seedWithFullInfo.service.cancel(seedWithFullInfo.u.alice, 'CR-DRAFT', AT).status).toBe(CrStatus.CANCELLED);
	});

	// Judgment call: once approved, the decision is made; an approved CR is cancelled, not rejected.
	it('should not reject an approved CR (it can only be cancelled)', () => {
		const seedWithFullInfo = setup();
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		expect(() => seedWithFullInfo.service.reject(seedWithFullInfo.u.carl, 'CR-PENDING-SMALL', AT)).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL').status).toBe(CrStatus.APPROVED);
	});

	it('should not let a single approver overturn a committee approval', () => {
		const seedWithFullInfo = setup();
		const { mona, carl, dina } = seedWithFullInfo.u;
		seedWithFullInfo.service.approve(mona, 'CR-PENDING-LARGE', AT);
		seedWithFullInfo.service.castVote(carl, 'CR-PENDING-LARGE', 'APPROVE', AT);
		seedWithFullInfo.service.castVote(dina, 'CR-PENDING-LARGE', 'APPROVE', AT);
		expect(() => seedWithFullInfo.service.reject(mona, 'CR-PENDING-LARGE', AT)).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
		expect(seedWithFullInfo.service.get(mona, 'CR-PENDING-LARGE').status).toBe(CrStatus.APPROVED);
	});

	it('an approved CR can be cancelled by its author', () => {
		const seedWithFullInfo = setup();
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		expect(seedWithFullInfo.service.cancel(seedWithFullInfo.u.alice, 'CR-PENDING-SMALL', AT).status).toBe(CrStatus.CANCELLED);
	});

	it('the author can withdraw a pending CR', () => {
		const seedWithFullInfo = setup();
		const cr = seedWithFullInfo.service.cancel(seedWithFullInfo.u.alice, 'CR-PENDING-SMALL', AT);
		expect(cr.status).toBe(CrStatus.CANCELLED);
		expect(cr.audit).toEqual([{ action: CrAction.CANCEL, byUserId: 'alice', at: AT, note: undefined }]);
	});

	it('should not reject a DRAFT CR (nobody has been asked to review it yet)', () => {
		const seedWithFullInfo = setup();
		expect(() => seedWithFullInfo.service.reject(seedWithFullInfo.u.mona, 'CR-DRAFT', AT)).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-DRAFT').status).toBe(CrStatus.DRAFT);
	});

	it('should not reject a SUBMITTED CR (it has not been sent for approval yet)', () => {
		const seedWithFullInfo = setup({ extraCrs: [makeCr('CR-SUB', { status: CrStatus.SUBMITTED })] });
		expect(() => seedWithFullInfo.service.reject(seedWithFullInfo.u.mona, 'CR-SUB', AT)).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-SUB').status).toBe(CrStatus.SUBMITTED);
	});
});

describe('terminal states are immutable', () => {
	const everyAction = (seedWithFullInfo: ReturnType<typeof setup>, id: string) => {
		const { alice, mona, carl } = seedWithFullInfo.u;
		return {
			submit: () => seedWithFullInfo.service.submit(alice, id, AT),
			sendForApproval: () => seedWithFullInfo.service.sendForApproval(alice, id, AT),
			approve: () => seedWithFullInfo.service.approve(mona, id, AT),
			returnToDraft: () => seedWithFullInfo.service.returnToDraft(mona, id, AT),
			reject: () => seedWithFullInfo.service.reject(mona, id, AT),
			cancel: () => seedWithFullInfo.service.cancel(mona, id, AT),
			apply: () => seedWithFullInfo.service.apply(mona, id, AT),
			castVote: () => seedWithFullInfo.service.castVote(carl, id, 'APPROVE', AT),
		};
	};

	/** Build a world with one CR in the given terminal state, reached through the real service. */
	function terminal(status: 'APPLIED' | 'REJECTED' | 'CANCELLED') {
		const seedWithFullInfo = setup();
		if (status === 'REJECTED') seedWithFullInfo.service.reject(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		if (status === 'CANCELLED') seedWithFullInfo.service.cancel(seedWithFullInfo.u.alice, 'CR-DRAFT', AT);
		const id = { APPLIED: 'CR-APPLIED', REJECTED: 'CR-PENDING-SMALL', CANCELLED: 'CR-DRAFT' }[status];
		return { seedWithFullInfo, id };
	}

	describe.each(['APPLIED', 'REJECTED', 'CANCELLED'] as const)('%s', (status) => {
		it.each(['submit', 'sendForApproval', 'approve', 'returnToDraft', 'reject', 'cancel', 'apply', 'castVote'] as const)(
			'%s is refused with TERMINAL_STATE and changes nothing',
			(action) => {
				const { seedWithFullInfo, id } = terminal(status);
				const before = seedWithFullInfo.service.get(seedWithFullInfo.u.mona, id);
				const budgetBefore = { ...seedWithFullInfo.budgets.get('BUD-1') };
				const agreementBefore = { ...seedWithFullInfo.agreements.get('AGR-1') };
				expect(everyAction(seedWithFullInfo, id)[action]).toThrow(expect.objectContaining({ code: 'TERMINAL_STATE' }));
				expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, id)).toEqual(before);
				expect(seedWithFullInfo.budgets.get('BUD-1')).toEqual(budgetBefore);
				expect(seedWithFullInfo.agreements.get('AGR-1')).toEqual(agreementBefore);
			},
		);
	});
});

describe('recomputeTotals', () => {
	it('works before a decision (DRAFT, SUBMITTED, PENDING_APPROVAL)', () => {
		const seedWithFullInfo = setup({ extraCrs: [makeCr('CR-SUB', { status: CrStatus.SUBMITTED })] });
		expect(seedWithFullInfo.service.recomputeTotals(seedWithFullInfo.u.mona, 'CR-DRAFT').totals.delta).toBe(500);
		expect(seedWithFullInfo.service.recomputeTotals(seedWithFullInfo.u.mona, 'CR-SUB').totals.delta).toBe(500);
		expect(seedWithFullInfo.service.recomputeTotals(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL').totals.delta).toBe(500);
	});

	it('refuses an APPLIED CR with TERMINAL_STATE and changes nothing', () => {
		const seedWithFullInfo = setup();
		const before = seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-APPLIED');
		expect(() => seedWithFullInfo.service.recomputeTotals(seedWithFullInfo.u.mona, 'CR-APPLIED')).toThrow(
			expect.objectContaining({ code: 'TERMINAL_STATE' }),
		);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-APPLIED')).toEqual(before);
	});

	it('refuses an APPROVED or COMMITTEE_VOTING CR (its totals are what was approved / is being voted on)', () => {
		const seedWithFullInfo = setup();
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-LARGE', AT);
		expect(() => seedWithFullInfo.service.recomputeTotals(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL')).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
		expect(() => seedWithFullInfo.service.recomputeTotals(seedWithFullInfo.u.mona, 'CR-PENDING-LARGE')).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
	});

	it('cannot be used to get around the stale-baseline CONFLICT on apply', () => {
		const seedWithFullInfo = setup();
		const { mona, carl, dina } = seedWithFullInfo.u;
		seedWithFullInfo.service.approve(mona, 'CR-PENDING-SMALL', AT);
		seedWithFullInfo.service.approve(mona, 'CR-PENDING-LARGE', AT);
		seedWithFullInfo.service.castVote(carl, 'CR-PENDING-LARGE', 'APPROVE', AT);
		seedWithFullInfo.service.castVote(dina, 'CR-PENDING-LARGE', 'APPROVE', AT);
		seedWithFullInfo.service.apply(mona, 'CR-PENDING-SMALL', AT);

		expect(() => seedWithFullInfo.service.apply(mona, 'CR-PENDING-LARGE', AT)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
		expect(() => seedWithFullInfo.service.recomputeTotals(mona, 'CR-PENDING-LARGE')).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
		expect(() => seedWithFullInfo.service.apply(mona, 'CR-PENDING-LARGE', AT)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
		expect(seedWithFullInfo.budgets.get('BUD-1')).toMatchObject({ booked: 8500, balance: 9500 });
	});
});

describe('agreement and budget  belong together', () => {
	function approvedWithBudget(budget: { orgCode?: string; currency?: string }) {
		const seedWithFullInfo = setup();
		seedWithFullInfo.budgets.set('BUD-1', { ...seedWithFullInfo.budgets.get('BUD-1'), ...budget });
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT);
		return seedWithFullInfo;
	}

	it.each([
		['a different currency', { currency: 'EUR' }],
		['another org', { orgCode: 'org-beta' }],
	])('apply refuses a budget in %s with VALIDATION and changes nothing', (_label, budget) => {
		const seedWithFullInfo = approvedWithBudget(budget);
		const budgetBefore = { ...seedWithFullInfo.budgets.get('BUD-1') };
		const agreementBefore = { ...seedWithFullInfo.agreements.get('AGR-1') };
		expect(() => seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL', AT)).toThrow(
			expect.objectContaining({ code: 'VALIDATION' }),
		);
		expect(seedWithFullInfo.budgets.get('BUD-1')).toEqual(budgetBefore);
		expect(seedWithFullInfo.agreements.get('AGR-1')).toEqual(agreementBefore);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-PENDING-SMALL').status).toBe(CrStatus.APPROVED);
	});

	it('a CR pointing at another org’s agreement is treated as if the agreement does not exist', () => {
		const seedWithFullInfo = setup({ extraCrs: [makeCr('CR-X', { status: CrStatus.SUBMITTED, agreementId: 'AGR-2' })] });
		expect(() => seedWithFullInfo.service.sendForApproval(seedWithFullInfo.u.alice, 'CR-X', AT)).toThrow(
			expect.objectContaining({ code: 'NOT_FOUND' }),
		);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-X').status).toBe(CrStatus.SUBMITTED);
	});
});

describe('more lifecycle edge cases', () => {
	it('a CR under committee vote cannot be returned to draft (the committee decides)', () => {
		const seedWithFullInfo = setup();
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-LARGE', AT);
		expect(() => seedWithFullInfo.service.returnToDraft(seedWithFullInfo.u.alice, 'CR-PENDING-LARGE', AT)).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
		const cr = seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-PENDING-LARGE');
		expect(cr.status).toBe(CrStatus.COMMITTEE_VOTING);
		expect(cr.committee).toBeDefined();
	});

	it('leaving an item out of the draft removes it: -3000 goes to the committee, then releases budget', () => {
		// Draft keeps only SKU A (5000); SKU B (3000) is dropped.
		const cr = makeCr('CR-DROP-B', {
			status: CrStatus.SUBMITTED,
			draftChanges: { lineItems: [{ sku: 'A', quantity: 10, unitPrice: 500 }] },
		});
		const seedWithFullInfo = setup({ extraCrs: [cr] });
		const routed = seedWithFullInfo.service.sendForApproval(seedWithFullInfo.u.alice, 'CR-DROP-B', AT);
		expect(routed.totals).toEqual({ baselineTotal: 8000, newTotal: 5000, delta: -3000 });
		expect(routed.status).toBe(CrStatus.COMMITTEE_VOTING);

		seedWithFullInfo.service.castVote(seedWithFullInfo.u.carl, 'CR-DROP-B', 'APPROVE', AT);
		seedWithFullInfo.service.castVote(seedWithFullInfo.u.dina, 'CR-DROP-B', 'APPROVE', AT);
		seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-DROP-B', AT);

		expect(seedWithFullInfo.agreements.get('AGR-1')).toMatchObject({
			total: 5000,
			lineItems: [{ sku: 'A', quantity: 10, unitPrice: 500 }],
		});
		const b = seedWithFullInfo.budgets.get('BUD-1');
		expect(b).toMatchObject({ booked: 5000, balance: 13000 });
		expect(b.balance).toBe(b.allocated - b.booked - b.spent);
	});

	it('a large decrease applies even when the budget balance is tiny (nothing is consumed)', () => {
		const cr = makeCr('CR-CUT', { status: CrStatus.PENDING_APPROVAL, draftChanges: { lineItems: items(2) } }); // -4000
		const seedWithFullInfo = setup({ extraCrs: [cr] });
		// BUD-1 almost fully spent: allocated 20000, booked 8000 (AGR-1), spent 11950 -> balance 50.
		seedWithFullInfo.budgets.set('BUD-1', { ...seedWithFullInfo.budgets.get('BUD-1'), spent: 11950, balance: 50 });
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-CUT', AT);
		seedWithFullInfo.service.castVote(seedWithFullInfo.u.carl, 'CR-CUT', 'APPROVE', AT);
		seedWithFullInfo.service.castVote(seedWithFullInfo.u.dina, 'CR-CUT', 'APPROVE', AT);
		expect(seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-CUT', AT).status).toBe(CrStatus.APPLIED);
		const b = seedWithFullInfo.budgets.get('BUD-1');
		expect(b).toMatchObject({ booked: 4000, balance: 4050 });
		expect(b.balance).toBe(b.allocated - b.booked - b.spent);
	});

	it('an ITEMS + DURATION change updates items, total and end date together', () => {
		const cr = makeCr('CR-BOTH', {
			type: ['ITEMS', 'DURATION'],
			status: CrStatus.PENDING_APPROVAL,
			draftChanges: { lineItems: items(11), newEndDate: '2027-03-31' },
		});
		const seedWithFullInfo = setup({ extraCrs: [cr] });
		seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-BOTH', AT);
		seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-BOTH', AT);
		expect(seedWithFullInfo.agreements.get('AGR-1')).toMatchObject({ total: 8500, endDate: '2027-03-31', lineItems: items(11) });
		expect(seedWithFullInfo.budgets.get('BUD-1').balance).toBe(9500);
	});
});

describe('version goes up by exactly one per successful action', () => {
	it('single-approver path: submit, send, approve, apply', () => {
		const seedWithFullInfo = setup();
		const versions = [seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-DRAFT').version];
		versions.push(seedWithFullInfo.service.submit(seedWithFullInfo.u.alice, 'CR-DRAFT', AT).version);
		versions.push(seedWithFullInfo.service.sendForApproval(seedWithFullInfo.u.alice, 'CR-DRAFT', AT).version);
		versions.push(seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-DRAFT', AT).version);
		versions.push(seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-DRAFT', AT).version);
		expect(versions).toEqual([1, 2, 3, 4, 5]);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-DRAFT').version).toBe(5);
	});

	it('committee path: route, vote, deciding vote (two transitions in one call = one save)', () => {
		const seedWithFullInfo = setup();
		expect(seedWithFullInfo.service.approve(seedWithFullInfo.u.mona, 'CR-PENDING-LARGE', AT).version).toBe(2);
		expect(seedWithFullInfo.service.castVote(seedWithFullInfo.u.carl, 'CR-PENDING-LARGE', 'APPROVE', AT).version).toBe(3);
		expect(seedWithFullInfo.service.castVote(seedWithFullInfo.u.dina, 'CR-PENDING-LARGE', 'APPROVE', AT).version).toBe(4);
	});

	it('a refused action does not change the version', () => {
		const seedWithFullInfo = setup();
		expect(() => seedWithFullInfo.service.apply(seedWithFullInfo.u.mona, 'CR-DRAFT', AT)).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
		expect(seedWithFullInfo.service.get(seedWithFullInfo.u.mona, 'CR-DRAFT').version).toBe(1);
	});
});
