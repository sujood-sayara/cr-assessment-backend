import { lineTotal, round2, sumMoney } from '../src/common/money.util';
import { applyDeltaToBudget, computeTotals } from '../src/change-requests/cr-totals';
import { buildSeed } from '../src/seed';
import { items } from './helpers';

describe('money helpers', () => {
	it.each([
		[20.007, 20.01],
		[20.004, 20],
		[-79.99, -79.99],
	])('should round2(%p) = %p to 2 decimals', (input, expected) => {
		expect(round2(input)).toBe(expected);
	});

	it('should sums without floating-point drift', () => {
		expect(sumMoney([0.1, 0.2, 0.3])).toBe(0.6);
		expect(sumMoney([])).toBe(0);
	});

	it('should rounds a line total to the cent (quantity × 3-decimal price)', () => {
		expect(lineTotal(3, 6.669)).toBe(20.01);
		expect(lineTotal(7, 0.333)).toBe(2.33);
	});
});

describe('should compute totals for seed AGR-1 when baseline is 8000)', () => {
	const agreement = buildSeed().agreements.get('AGR-1');

	it.each([
		{ label: 'increase', lineItems: items(11), newTotal: 8500, delta: 500, direction: 'positive' },
		{ label: 'decrease', lineItems: items(9), newTotal: 7500, delta: -500, direction: 'negative' },
		{ label: 'large increase', lineItems: items(18), newTotal: 12000, delta: 4000, direction: 'positive' },
		{ label: 'no change', lineItems: items(10), newTotal: 8000, delta: 0, direction: 'zero' },
	])('in case of $label: new total $newTotal, $direction delta ($delta)', ({ lineItems, newTotal, delta }) => {
		expect(computeTotals(agreement, { draftChanges: { lineItems } })).toEqual({ baselineTotal: 8000, newTotal, delta });
	});

	it('should treats missing or empty draft line items as "no item change" (delta 0)', () => {
		expect(computeTotals(agreement, { draftChanges: {} }).delta).toBe(0);
		expect(computeTotals(agreement, { draftChanges: { lineItems: [] } }).delta).toBe(0);
	});

	it('should computes delta from rounded totals, to 2 decimals', () => {
		const t = computeTotals(agreement, { draftChanges: { lineItems: items(10, 100.005) } }); // B: 30 × 100.005 = 3000.15
		expect(t).toEqual({ baselineTotal: 8000, newTotal: 8000.15, delta: 0.15 });
	});
});

describe('applyDeltaToBudget', () => {
	const bud1 = buildSeed().budgets.get('BUD-1'); // allocated 20000, booked 8000, spent 2000, balance 10000
	const invariant = (b: typeof bud1) => b.allocated - b.booked - b.spent;

	it('should books budget and lowers the balance for a positive delta', () => {
		const b = applyDeltaToBudget(bud1, 500);
		expect(b).toMatchObject({ booked: 8500, balance: 9500, allocated: 20000, spent: 2000 });
		expect(b.balance).toBe(invariant(b));
	});

	it('should releases budget for a negative delta', () => {
		const b = applyDeltaToBudget(bud1, -500);
		expect(b).toMatchObject({ booked: 7500, balance: 10500 });
		expect(b.balance).toBe(invariant(b));
	});

	it('should not mutate the input budget', () => {
		applyDeltaToBudget(bud1, 500);
		expect(bud1.balance).toBe(10000);
	});
});
