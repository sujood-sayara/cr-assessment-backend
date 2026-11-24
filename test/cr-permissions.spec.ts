import { CrStatus } from '../src/change-requests/cr.enums';
import { AT, items, makeCr, setup, user } from './helpers';

describe('organization isolation', () => {
	it('should hide another org’s CR from bob, even with full rights in his own org', () => {
		const w = setup();
		expect(() => w.service.get(w.u.bob, 'CR-PENDING-SMALL')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
		expect(() => w.service.approve(w.u.bob, 'CR-PENDING-SMALL', AT)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
		expect(() => w.service.apply(w.u.bob, 'CR-PENDING-SMALL', AT)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
		expect(w.service.get(w.u.mona, 'CR-PENDING-SMALL').status).toBe(CrStatus.PENDING_APPROVAL);
	});

	it('should return NOT_FOUND for both a cross-org CR and a CR that does not exist', () => {
		const w = setup();
		expect(() => w.service.get(w.u.mona, 'CR-BETA')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
		expect(() => w.service.get(w.u.mona, 'CR-DOES-NOT-EXIST')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
	});

	it('should only list CRs from the user’s own org', () => {
		const w = setup();
		expect(w.service.list(w.u.bob).map((c) => c.id)).toEqual(['CR-BETA']);
		expect(w.service.list(w.u.mona).every((c) => c.orgCode === 'org-alpha')).toBe(true);
	});
});

describe('read scope', () => {
	const extra = [
		makeCr('CR-MONA-WS2', { createdBy: 'mona', workspaceId: 'ws-2' }),
		makeCr('CR-ZED-WS1', { createdBy: 'zed', workspaceId: 'ws-1' }),
	];

	it('should show only own CRs with cr_r_u', () => {
		const w = setup({ extraCrs: extra });
		const ids = w.service.list(w.u.alice).map((c) => c.id);
		expect(ids).toContain('CR-DRAFT');
		expect(ids).not.toContain('CR-ZED-WS1');
		expect(() => w.service.get(w.u.alice, 'CR-ZED-WS1')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
	});

	it('should show only CRs in the user’s workspaces with cr_r_w', () => {
		const w = setup({ extraCrs: extra });
		const wsReader = user('wendy', ['cr_r_w'], { workspaceIds: ['ws-2'] });
		expect(w.service.list(wsReader).map((c) => c.id)).toEqual(['CR-MONA-WS2']);
	});

	it('should show every CR in the org with cr_r_o', () => {
		const w = setup({ extraCrs: extra });
		expect(w.service.list(w.u.mona)).toHaveLength(6);
	});

	it('should not let a user act on a CR they cannot read', () => {
		const w = setup();
		const noRead = user('noread', ['cr_a_o', 'cr_x_o', 'cr_u_o']);
		expect(w.service.list(noRead)).toEqual([]);
		expect(() => w.service.approve(noRead, 'CR-PENDING-SMALL', AT)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
	});
});

describe('action policies', () => {
	it('should forbid a read-only user from changing a CR, and leave it unchanged', () => {
		const w = setup();
		const readOnly = user('ro', ['cr_r_o']);
		expect(() => w.service.approve(readOnly, 'CR-PENDING-SMALL', AT)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
		expect(() => w.service.cancel(readOnly, 'CR-PENDING-SMALL', AT)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
		expect(w.service.get(w.u.mona, 'CR-PENDING-SMALL').status).toBe(CrStatus.PENDING_APPROVAL);
	});

	it('should check permission before state (FORBIDDEN, not ILLEGAL_TRANSITION)', () => {
		const w = setup();
		expect(() => w.service.apply(w.u.carl, 'CR-DRAFT', AT)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
	});

	it('should not let the author (alice) approve or apply', () => {
		const w = setup();
		expect(() => w.service.approve(w.u.alice, 'CR-PENDING-SMALL', AT)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
		expect(() => w.service.apply(w.u.alice, 'CR-PENDING-SMALL', AT)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
	});

	it('should let carl approve but not apply', () => {
		const w = setup();
		w.service.approve(w.u.carl, 'CR-PENDING-SMALL', AT);
		expect(() => w.service.apply(w.u.carl, 'CR-PENDING-SMALL', AT)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
		expect(w.service.apply(w.u.mona, 'CR-PENDING-SMALL', AT).status).toBe(CrStatus.APPLIED);
	});

	it('should limit a workspace approver (cr_a_w) to their own workspace', () => {
		const w = setup({ extraCrs: [makeCr('CR-WS2', { createdBy: 'zed', workspaceId: 'ws-2', status: CrStatus.PENDING_APPROVAL })] });
		const wsApprover = user('w2', ['cr_r_o', 'cr_a_w'], { workspaceIds: ['ws-2'] });
		expect(() => w.service.approve(wsApprover, 'CR-PENDING-SMALL', AT)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
		expect(w.service.approve(wsApprover, 'CR-WS2', AT).status).toBe(CrStatus.APPROVED);
	});

	it('should limit a user-scoped updater (cr_u_u) to their own CRs', () => {
		const w = setup();
		const otherAuthor = user('al2', ['cr_r_o', 'cr_u_u']);
		expect(() => w.service.cancel(otherAuthor, 'CR-DRAFT', AT)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
	});

	it('should record who did each step in the audit', () => {
		const w = setup();
		w.service.approve(w.u.carl, 'CR-PENDING-SMALL', AT);
		w.service.apply(w.u.mona, 'CR-PENDING-SMALL', AT);
		expect(w.service.get(w.u.mona, 'CR-PENDING-SMALL').audit.map((a) => a.byUserId)).toEqual(['carl', 'mona']);
	});
});

describe('judgment calls', () => {
	it('should let the author return their own pending CR (return needs UPDATE)', () => {
		const w = setup();
		expect(w.service.returnToDraft(w.u.alice, 'CR-PENDING-SMALL', AT).status).toBe(CrStatus.DRAFT);
	});

	it('should not let an approver without UPDATE (carl) return a CR', () => {
		const w = setup();
		expect(() => w.service.returnToDraft(w.u.carl, 'CR-PENDING-SMALL', AT)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
	});

	it('should not let the author approve their own small CR', () => {
		const small = makeCr('CR-MONA-SMALL', { createdBy: 'mona', status: CrStatus.PENDING_APPROVAL });
		const w = setup({ extraCrs: [small] });
		expect(() => w.service.approve(w.u.mona, 'CR-MONA-SMALL', AT)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
		expect(w.service.get(w.u.mona, 'CR-MONA-SMALL').status).toBe(CrStatus.PENDING_APPROVAL);
	});

	it('should let the author send their own large CR to the committee (routing is not approving)', () => {
		const big = makeCr('CR-MONA-BIG', { createdBy: 'mona', status: CrStatus.PENDING_APPROVAL, draftChanges: { lineItems: items(18) } });
		const w = setup({ extraCrs: [big] });
		const cr = w.service.approve(w.u.mona, 'CR-MONA-BIG', AT);
		expect(cr.status).toBe(CrStatus.COMMITTEE_VOTING);
		expect(cr.approvals).toEqual([]);
	});
});
