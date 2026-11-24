import { buildCommittee, committeeOutcome, requiresCommittee } from '../src/change-requests/cr-committee';
import { Committee, COMMITTEE_DELTA_THRESHOLD } from '../src/change-requests/cr.types';
import { CrAction, CrStatus } from '../src/change-requests/cr.enums';
import { Errors } from '../src/common/errors';
import { AT, items, makeCr, setup, user } from './helpers';

describe('routing threshold', () => {
	it('should use a threshold of 1000', () => {
		expect(COMMITTEE_DELTA_THRESHOLD).toBe(1000);
	});

	it.each([
		{ delta: 0, route: 'a single approver', committee: false },
		{ delta: 1000, route: 'a single approver', committee: false },
		{ delta: -1000, route: 'a single approver', committee: false },
		{ delta: 4000, route: 'the committee', committee: true },
		{ delta: -4000, route: 'the committee', committee: true },
	])('should send a delta of $delta to $route', ({ delta, committee }) => {
		expect(requiresCommittee(delta)).toBe(committee);
	});

	// AGR-1 baseline 8000: SKU A qty 12 -> +1000 exactly; qty 2 -> -4000.
	it('delta exactly at the threshold (+1000) goes to a single approver', () => {
		const w = setup({ extraCrs: [makeCr('CR-EDGE', { status: CrStatus.SUBMITTED, draftChanges: { lineItems: items(12) } })] });
		expect(w.service.sendForApproval(w.u.alice, 'CR-EDGE', AT).status).toBe(CrStatus.PENDING_APPROVAL);
		expect(w.service.approve(w.u.mona, 'CR-EDGE', AT).status).toBe(CrStatus.APPROVED);
	});

	it('one cent over the threshold routes to the committee', () => {
		// B: 30 × 100.0004 = 3000.012 -> 3000.01; with A qty 12 the delta is 1000.01
		const w = setup({ extraCrs: [makeCr('CR-CENT', { status: CrStatus.SUBMITTED, draftChanges: { lineItems: items(12, 100.0004) } })] });
		const cr = w.service.sendForApproval(w.u.alice, 'CR-CENT', AT);
		expect(cr.totals.delta).toBe(1000.01);
		expect(cr.status).toBe(CrStatus.COMMITTEE_VOTING);
	});

	it('a large DECREASE also routes to the committee (|delta|)', () => {
		const w = setup({ extraCrs: [makeCr('CR-CUT', { status: CrStatus.SUBMITTED, draftChanges: { lineItems: items(2) } })] });
		const cr = w.service.sendForApproval(w.u.alice, 'CR-CUT', AT);
		expect(cr.totals.delta).toBe(-4000);
		expect(cr.status).toBe(CrStatus.COMMITTEE_VOTING);
	});

	it('routing is decided on recomputed totals, not stale stored ones', () => {
		// Stored totals claim +500, but the draft is really +4000.
		const lying = makeCr('CR-LIE', {
			status: CrStatus.PENDING_APPROVAL,
			draftChanges: { lineItems: items(18) },
			totals: { baselineTotal: 8000, newTotal: 8500, delta: 500 },
		});
		const w = setup({ extraCrs: [lying] });
		const cr = w.service.approve(w.u.mona, 'CR-LIE', AT);
		expect(cr.status).toBe(CrStatus.COMMITTEE_VOTING);
		expect(cr.totals.delta).toBe(4000);
		expect(cr.approvals).toEqual([]);
	});

	it('sendForApproval on a large CR records both steps and snapshots the committee', () => {
		const w = setup({ extraCrs: [makeCr('CR-BIG', { status: CrStatus.SUBMITTED, draftChanges: { lineItems: items(18) } })] });
		const cr = w.service.sendForApproval(w.u.alice, 'CR-BIG', AT);
		expect(cr.audit.map((a) => a.action)).toEqual([CrAction.SEND_FOR_APPROVAL, CrAction.SEND_FOR_APPROVAL]);
		expect(cr.committee).toEqual({ members: ['carl', 'dina'], head: 'dina', votes: [] });
	});

	it('a single approver on a large pending CR routes it to the committee instead of approving', () => {
		const w = setup();
		const cr = w.service.approve(w.u.mona, 'CR-PENDING-LARGE', AT);
		expect(cr.status).toBe(CrStatus.COMMITTEE_VOTING);
		expect(cr.approvals).toEqual([]);
		expect(() => w.service.approve(w.u.mona, 'CR-PENDING-LARGE', AT)).toThrow(expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }));
	});

	it('with no committee configured, a large CR is refused and left unchanged', () => {
		const w = setup({
			committee: null,
			extraCrs: [makeCr('CR-BIG', { status: CrStatus.SUBMITTED, draftChanges: { lineItems: items(18) } })],
		});
		const before = w.service.get(w.u.mona, 'CR-BIG');
		expect(() => w.service.sendForApproval(w.u.alice, 'CR-BIG', AT)).toThrow(expect.objectContaining({ code: 'VALIDATION' }));
		expect(() => w.service.approve(w.u.mona, 'CR-PENDING-LARGE', AT)).toThrow(expect.objectContaining({ code: 'VALIDATION' }));
		expect(w.service.get(w.u.mona, 'CR-BIG')).toEqual(before);
		expect(w.service.get(w.u.mona, 'CR-PENDING-LARGE').status).toBe(CrStatus.PENDING_APPROVAL);
	});
});

describe('committee config validation', () => {
	it.each([
		{ problem: 'no config is provided', config: undefined, message: /not provided/ },
		{ problem: 'the committee has no members', config: { members: [], head: 'dina' }, message: /no members/ },
		{ problem: 'a member is listed twice', config: { members: ['carl', 'carl', 'dina'], head: 'dina' }, message: /unique/ },
		{ problem: 'the head is not a member', config: { members: ['carl'], head: 'dina' }, message: /head dina must be a committee member/ },
	])('should refuse to build a committee when $problem', ({ config, message }) => {
		expect(() => buildCommittee(config)).toThrow(expect.objectContaining({ code: 'VALIDATION', message: expect.stringMatching(message) }));
	});

	it('should build an empty committee from a valid config', () => {
		expect(buildCommittee({ members: ['carl', 'dina'], head: 'dina' })).toEqual({ members: ['carl', 'dina'], head: 'dina', votes: [] });
	});

	it('copies members, so later config changes do not alter an existing committee', () => {
		const config = { members: ['carl', 'dina'], head: 'dina' };
		const committee = buildCommittee(config);
		config.members.push('eve');
		expect(committee.members).toEqual(['carl', 'dina']);
	});
});

describe('committeeOutcome (majority of ALL members + head)', () => {
	const c = (members: string[], head: string, votes: Record<string, 'APPROVE' | 'REJECT'>): Committee => ({
		members,
		head,
		votes: Object.entries(votes).map(([userId, decision]) => ({ userId, decision, at: AT })),
	});
	const three = ['m1', 'm2', 'h'];
	const five = ['m1', 'm2', 'm3', 'm4', 'h'];

	it.each([
		{ situation: 'nobody has voted yet', committee: c(three, 'h', {}), expected: 'PENDING' },
		{
			situation: 'a majority approved but the head has not',
			committee: c(three, 'h', { m1: 'APPROVE', m2: 'APPROVE' }),
			expected: 'PENDING',
		},
		{ situation: 'only the head approved', committee: c(three, 'h', { h: 'APPROVE' }), expected: 'PENDING' },
		{
			situation: 'the head and one member approved (2 of 3)',
			committee: c(three, 'h', { h: 'APPROVE', m1: 'APPROVE' }),
			expected: 'APPROVED',
		},
		{
			situation: 'the head rejected, even with a member majority (veto)',
			committee: c(three, 'h', { m1: 'APPROVE', m2: 'APPROVE', h: 'REJECT' }),
			expected: 'REJECTED',
		},
		{ situation: '2 of 3 rejected (majority impossible)', committee: c(three, 'h', { m1: 'REJECT', m2: 'REJECT' }), expected: 'REJECTED' },
		{ situation: '1 of 3 rejected (majority still possible)', committee: c(three, 'h', { m1: 'REJECT' }), expected: 'PENDING' },
		{ situation: '1 of 2 rejected (majority of 2 impossible)', committee: c(['m1', 'h'], 'h', { m1: 'REJECT' }), expected: 'REJECTED' },
		{ situation: 'both of 2 approved', committee: c(['m1', 'h'], 'h', { m1: 'APPROVE', h: 'APPROVE' }), expected: 'APPROVED' },
		{
			situation: 'the head and 2 members approved (3 of 5)',
			committee: c(five, 'h', { h: 'APPROVE', m1: 'APPROVE', m2: 'APPROVE' }),
			expected: 'APPROVED',
		},
		{
			situation: 'the head and 1 member approved (2 of 5, no majority)',
			committee: c(five, 'h', { h: 'APPROVE', m1: 'APPROVE' }),
			expected: 'PENDING',
		},
		{
			situation: '3 of 5 rejected (majority impossible)',
			committee: c(five, 'h', { m1: 'REJECT', m2: 'REJECT', m3: 'REJECT' }),
			expected: 'REJECTED',
		},
		{ situation: 'the only member (the head) approved', committee: c(['h'], 'h', { h: 'APPROVE' }), expected: 'APPROVED' },
	])('should be $expected when $situation', ({ committee, expected }) => {
		expect(committeeOutcome(committee)).toBe(expected);
	});
});

describe('castVote (seed committee: carl member, dina head)', () => {
	function voting() {
		const w = setup();
		w.service.approve(w.u.mona, 'CR-PENDING-LARGE', AT);
		return w;
	}

	it('both approve -> COMMITTEE_DECISION -> APPROVED, then apply books the 4000', () => {
		const w = voting();
		w.service.castVote(w.u.carl, 'CR-PENDING-LARGE', 'APPROVE', '2026-03-01T11:00:00.000Z');
		const cr = w.service.castVote(w.u.dina, 'CR-PENDING-LARGE', 'APPROVE', '2026-03-01T12:00:00.000Z');

		expect(cr.status).toBe(CrStatus.APPROVED);
		expect(cr.committee.resolvedAt).toBe('2026-03-01T12:00:00.000Z');
		expect(cr.audit.slice(-2)).toEqual([
			{ action: CrAction.RESOLVE_COMMITTEE, byUserId: 'dina', at: '2026-03-01T12:00:00.000Z', note: '2/2 approved, head APPROVE' },
			{ action: CrAction.RESOLVE_COMMITTEE, byUserId: 'dina', at: '2026-03-01T12:00:00.000Z', note: 'Committee APPROVED' },
		]);
		expect(cr.approvals.map((a) => [a.userId, a.action])).toEqual([
			['carl', CrAction.CAST_VOTE],
			['dina', CrAction.CAST_VOTE],
		]);

		w.service.apply(w.u.mona, 'CR-PENDING-LARGE', AT);
		expect(w.budgets.get('BUD-1')).toMatchObject({ booked: 12000, balance: 6000 });
	});

	it('the order of votes does not matter (head first)', () => {
		const w = voting();
		expect(w.service.castVote(w.u.dina, 'CR-PENDING-LARGE', 'APPROVE', AT).status).toBe(CrStatus.COMMITTEE_VOTING);
		expect(w.service.castVote(w.u.carl, 'CR-PENDING-LARGE', 'APPROVE', AT).status).toBe(CrStatus.APPROVED);
	});

	it('head rejects -> REJECTED immediately (veto)', () => {
		const w = voting();
		const cr = w.service.castVote(w.u.dina, 'CR-PENDING-LARGE', 'REJECT', AT);
		expect(cr.status).toBe(CrStatus.REJECTED);
		expect(cr.approvals).toEqual([]);
	});

	it('a member rejection that makes a majority impossible -> REJECTED early', () => {
		const w = voting();
		expect(w.service.castVote(w.u.carl, 'CR-PENDING-LARGE', 'REJECT', AT).status).toBe(CrStatus.REJECTED);
	});

	it('a member may vote only once', () => {
		const w = voting();
		w.service.castVote(w.u.dina, 'CR-PENDING-LARGE', 'APPROVE', AT);
		expect(() => w.service.castVote(w.u.dina, 'CR-PENDING-LARGE', 'APPROVE', AT)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
		expect(w.service.get(w.u.mona, 'CR-PENDING-LARGE').committee.votes).toHaveLength(1);
	});

	it('a non-member approver cannot vote', () => {
		const w = voting();
		expect(() => w.service.castVote(w.u.mona, 'CR-PENDING-LARGE', 'APPROVE', AT)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
	});

	it('a committee member without approve policy cannot vote', () => {
		const w = setup({ committee: { members: ['carl', 'dina', 'reader'], head: 'dina' } });
		w.service.approve(w.u.mona, 'CR-PENDING-LARGE', AT);
		expect(() => w.service.castVote(user('reader', ['cr_r_o']), 'CR-PENDING-LARGE', 'APPROVE', AT)).toThrow(
			expect.objectContaining({ code: 'FORBIDDEN' }),
		);
	});

	it('voting is only possible in COMMITTEE_VOTING', () => {
		const w = setup();
		expect(() => w.service.castVote(w.u.carl, 'CR-PENDING-LARGE', 'APPROVE', AT)).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
		expect(() => w.service.castVote(w.u.carl, 'CR-PENDING-SMALL', 'APPROVE', AT)).toThrow(
			expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
		);
	});

	it('a single approver cannot short-circuit the vote (approve / reject while voting)', () => {
		const w = voting();
		expect(() => w.service.approve(w.u.mona, 'CR-PENDING-LARGE', AT)).toThrow(expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }));
		expect(() => w.service.reject(w.u.mona, 'CR-PENDING-LARGE', AT)).toThrow(expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }));
		expect(() => w.service.apply(w.u.mona, 'CR-PENDING-LARGE', AT)).toThrow(expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }));
	});

	it('the author can cancel while the committee is voting', () => {
		const w = voting();
		expect(w.service.cancel(w.u.alice, 'CR-PENDING-LARGE', AT).status).toBe(CrStatus.CANCELLED);
	});

	it('a 3-member committee needs the head plus one more', () => {
		const eve = user('eve', ['cr_r_o', 'cr_a_o']);
		const w = setup({ committee: { members: ['carl', 'dina', 'eve'], head: 'dina' } });
		w.service.approve(w.u.mona, 'CR-PENDING-LARGE', AT);
		expect(w.service.castVote(w.u.carl, 'CR-PENDING-LARGE', 'APPROVE', AT).status).toBe(CrStatus.COMMITTEE_VOTING);
		expect(w.service.castVote(eve, 'CR-PENDING-LARGE', 'REJECT', AT).status).toBe(CrStatus.COMMITTEE_VOTING);
		expect(w.service.castVote(w.u.dina, 'CR-PENDING-LARGE', 'APPROVE', AT).status).toBe(CrStatus.APPROVED);
	});

	it('the committee is snapshotted at routing: a later config change does not affect it', () => {
		const config = { members: ['carl', 'dina'], head: 'dina' };
		const w = setup({ committee: config });
		w.service.approve(w.u.mona, 'CR-PENDING-LARGE', AT);
		config.members.push('mona');
		expect(() => w.service.castVote(w.u.mona, 'CR-PENDING-LARGE', 'APPROVE', AT)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
	});

	it('a CONFLICT on save does not leave the vote in the store', () => {
		const w = voting();
		jest.spyOn(w.repo, 'save').mockImplementationOnce(() => {
			throw Errors.conflict();
		});
		expect(() => w.service.castVote(w.u.carl, 'CR-PENDING-LARGE', 'APPROVE', AT)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
		expect(w.service.get(w.u.mona, 'CR-PENDING-LARGE').committee.votes).toEqual([]);
		// and carl can still vote once the conflict is gone
		expect(w.service.castVote(w.u.carl, 'CR-PENDING-LARGE', 'APPROVE', AT).committee.votes).toHaveLength(1);
	});
});
