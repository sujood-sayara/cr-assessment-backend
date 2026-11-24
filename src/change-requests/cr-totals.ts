import { Budget, ChangeRequest, LineItem, PurchaseAgreement } from './cr.types';
import { lineTotal, round2, sumMoney } from '../common/money.util';

export type MoneyTotals = {
	baselineTotal: number;
	newTotal: number;
	delta: number;
};
/**
 * Compute baseline (current agreement), new (after draftChanges), and delta totals for a CR.
 */
export function computeBaselineTotal(agreement: PurchaseAgreement): number {
	return sumMoney(agreement.lineItems.map((li) => lineTotal(li.quantity, li.unitPrice)));
}

export function computeNewTotal(agreement: PurchaseAgreement, draftItems?: LineItem[]): number {
	const items = draftItems && draftItems.length ? draftItems : agreement.lineItems;
	return sumMoney(items.map((li) => lineTotal(li.quantity, li.unitPrice)));
}

export function computeTotals(agreement: PurchaseAgreement, cr: Pick<ChangeRequest, 'draftChanges'>): MoneyTotals {
	const baselineTotal = computeBaselineTotal(agreement);
	const newTotal = computeNewTotal(agreement, cr.draftChanges?.lineItems);
	const delta = round2(newTotal - baselineTotal);
	return { baselineTotal, newTotal, delta };
}

export function sameTotals(savedTotal: MoneyTotals, currentTotal: MoneyTotals): boolean {
	return (
		savedTotal.baselineTotal === currentTotal.baselineTotal &&
		savedTotal.newTotal === currentTotal.newTotal &&
		savedTotal.delta === currentTotal.delta
	);
}

export function applyDeltaToBudget(budget: Budget, delta: number): Budget {
	const balance = round2(budget.balance - delta);
	const booked = round2(budget.booked + delta);
	return { ...budget, balance, booked };
}
