import { buildSeed } from '../src/seed';
import { CrRepo } from '../src/change-requests/cr-repo';
import { CrService } from '../src/change-requests/cr-service';
import { CommitteeConfig } from '../src/change-requests/cr-committee';
import { ChangeRequest, LineItem } from '../src/change-requests/cr.types';
import { CrStatus } from '../src/change-requests/cr.enums';
import { ReqUser } from '../src/common/policy';

export const AT = '2026-03-01T10:00:00.000Z';

export function setup(options: { committee?: CommitteeConfig | null; extraCrs?: ChangeRequest[] } = {}) {
	const seed = buildSeed();
	const repo = new CrRepo();
	repo.seed([...seed.changeRequests, ...(options.extraCrs ?? [])]);
	const committee = options.committee === null ? undefined : options.committee ?? seed.committeeConfig;
	const service = new CrService(repo, seed.agreements, seed.budgets, committee);
	return { ...seed, repo, service, u: seed.users };
}

/** A CR on AGR-1 (baseline 8000) whose draft sets SKU A to `qtyA` → delta = (qtyA - 10) * 500. */
export function makeCr(id: string, overrides: Partial<ChangeRequest> = {}): ChangeRequest {
	return {
		id,
		orgCode: 'org-alpha',
		agreementId: 'AGR-1',
		createdBy: 'alice',
		workspaceId: 'ws-1',
		type: ['ITEMS'],
		status: CrStatus.DRAFT,
		draftChanges: { lineItems: items(11) },
		totals: { baselineTotal: 0, newTotal: 0, delta: 0 },
		approvals: [],
		version: 1,
		audit: [],
		...overrides,
	};
}

/** AGR-1 line items with SKU A set to `qtyA` (and optionally a custom unit price for B). */
export function items(qtyA: number, priceB = 100): LineItem[] {
	return [
		{ sku: 'A', quantity: qtyA, unitPrice: 500 },
		{ sku: 'B', quantity: 30, unitPrice: priceB },
	];
}

export function user(id: string, policies: string[], extra: Partial<ReqUser> = {}): ReqUser {
	return { id, orgCode: 'org-alpha', workspaceIds: ['ws-1'], policies: policies as ReqUser['policies'], ...extra };
}
