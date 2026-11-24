import { ChangeRequest } from './cr.types';
import { ReqUser } from '../common/policy';
import { Errors } from '../common/errors';

/**
 * Minimal in-memory repository standing in for the Mongoose data layer. In the full scaffold this
 * is backed by MongoDB and an org-scope helper that auto-injects `{ orgCode }` into every query;
 * here, `scoped()` is that helper's in-memory stand-in.
 */
export class CrRepo {
	private store = new Map<string, ChangeRequest>();

	seed(crs: ChangeRequest[]): void {
		for (const cr of crs) this.store.set(cr.id, { ...cr });
	}

	/** The org-scope choke point: filter a candidate set down to the caller's org. */
	private scoped(user: ReqUser, crs: ChangeRequest[]): ChangeRequest[] {
		return crs.filter((cr) => cr.orgCode === user.orgCode);
	}

	list(user: ReqUser): ChangeRequest[] {
		return this.scoped(user, [...this.store.values()]).map((cr) => ({ ...cr }));
	}

	findOne(user: ReqUser, id: string): ChangeRequest | undefined {
		const cr = this.scoped(user, [...this.store.values()]).find((c) => c.id === id);
		return cr ? { ...cr } : undefined;
	}

	/** Persist a CR and bump its version. Throws CONFLICT if it was changed since it was loaded. */
	save(cr: ChangeRequest): ChangeRequest {
		const current = this.store.get(cr.id);
		if (current && current.version !== cr.version) {
			throw Errors.conflict(`CR ${cr.id} was modified (version ${cr.version}, current ${current.version})`);
		}
		const saved = { ...cr, version: current ? current.version + 1 : cr.version };
		this.store.set(cr.id, saved);
		return saved;
	}
}
