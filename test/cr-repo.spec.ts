import { CrRepo } from '../src/change-requests/cr-repo';
import { CrStatus } from '../src/change-requests/cr.enums';
import { buildSeed } from '../src/seed';

function repo() {
	const r = new CrRepo();
	r.seed(buildSeed().changeRequests);
	return r;
}
const { mona, bob } = buildSeed().users;

describe('CrRepo', () => {
	it('should only find CRs in the caller’s org', () => {
		const r = repo();
		expect(r.findOne(mona, 'CR-BETA')).toBeUndefined();
		expect(r.findOne(bob, 'CR-BETA')?.id).toBe('CR-BETA');
	});

	it('should return undefined (not an empty object) for an unknown id', () => {
		expect(repo().findOne(mona, 'NOPE')).toBeUndefined();
	});

	it('should return a copy from findOne so unsaved edits do not reach the store', () => {
		const r = repo();
		const cr = r.findOne(mona, 'CR-DRAFT');
		cr.status = CrStatus.APPLIED;
		expect(r.findOne(mona, 'CR-DRAFT').status).toBe(CrStatus.DRAFT);
	});

	it('should update the version on save', () => {
		const r = repo();
		const saved = r.save(r.findOne(mona, 'CR-DRAFT'));
		expect(saved.version).toBe(2);
		expect(r.findOne(mona, 'CR-DRAFT').version).toBe(2);
	});

	it('should reject a stale copy with CONFLICT and keep the first write', () => {
		const r = repo();
		const first = r.findOne(mona, 'CR-DRAFT');
		const second = r.findOne(mona, 'CR-DRAFT');
		r.save({ ...first, status: CrStatus.SUBMITTED });
		expect(() => r.save({ ...second, status: CrStatus.CANCELLED })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
		expect(r.findOne(mona, 'CR-DRAFT')).toMatchObject({ status: CrStatus.SUBMITTED, version: 2 });
	});

	it('list - should return copies from list so editing a listed CR does not reach the store', () => {
		const r = repo();
		r.list(mona).find((c) => c.id === 'CR-DRAFT').status = CrStatus.APPLIED;
		expect(r.findOne(mona, 'CR-DRAFT').status).toBe(CrStatus.DRAFT);
	});
});
