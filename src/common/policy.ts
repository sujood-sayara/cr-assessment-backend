import { ChangeRequest } from '../change-requests/cr.types';

/**
 * Policy-string RBAC + request-user model. Policies are `cr_{action}_{scope}` (see README).
 *
 * The request user carries the org code used for tenant scoping. Read scope (u/w/o) determines
 * which CRs the user may list/see; action policies gate create/update/approve/apply.
 */

export enum PolicyAction {
	CREATE = 'c',
	READ = 'r',
	UPDATE = 'u',
	APPROVE = 'a',
	APPLY = 'x',
}

export enum CrScope {
	USER = 'u',
	WORKSPACE = 'w',
	ORG = 'o',
}

export interface ReqUser {
	id: string;
	orgCode: string;
	workspaceIds: string[];
	policies: `cr_${PolicyAction}_${CrScope}`[]; // e.g. ['cr_c_u', 'cr_r_o', 'cr_a_o']
}

/** True if the user holds the exact policy string. */
export function hasPolicy(user: ReqUser, policy: `cr_${PolicyAction}_${CrScope}`): boolean {
	return user.policies.includes(policy);
}

/** The user's highest read scope for CRs, or null if they cannot read CRs at all. */
export function crReadScope(user: ReqUser): CrScope | null {
	if (hasPolicy(user, 'cr_r_o')) return CrScope.ORG;
	if (hasPolicy(user, 'cr_r_w')) return CrScope.WORKSPACE;
	if (hasPolicy(user, 'cr_r_u')) return CrScope.USER;
	return null;
}

export function isWithinScope(user: ReqUser, scope: CrScope, cr: ChangeRequest): boolean {
	if (user.orgCode !== cr.orgCode) return false;
	switch (scope) {
		case CrScope.ORG:
			return true;
		case CrScope.WORKSPACE:
			return user.workspaceIds.includes(cr.workspaceId);
		case CrScope.USER:
			return user.id === cr.createdBy;
		default:
			return false;
	}
}

/** True if any of the user's `cr_{action}_{scope}` policies covers this CR. */
export function hasScopedPolicy(user: ReqUser, action: PolicyAction, cr: ChangeRequest): boolean {
	return Object.values(CrScope).some((scope) => hasPolicy(user, `cr_${action}_${scope}`) && isWithinScope(user, scope, cr));
}
