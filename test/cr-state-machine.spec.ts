import { assertTransition, canTransition, LEGAL_TRANSITIONS } from '../src/change-requests/cr-state-machine';
import { CrStatus, isTerminal } from '../src/change-requests/cr.enums';

const ALL_STATES = Object.values(CrStatus);
const TERMINAL = [CrStatus.APPLIED, CrStatus.REJECTED, CrStatus.CANCELLED];

describe('state machine: transition table', () => {
	const legalPairs = ALL_STATES.flatMap((from) => (LEGAL_TRANSITIONS[from] ?? []).map((to) => [from, to] as const));
	const illegalPairs = ALL_STATES.flatMap((from) =>
		ALL_STATES.filter((to) => !isTerminal(from) && !(LEGAL_TRANSITIONS[from] ?? []).includes(to)).map((to) => [from, to] as const),
	);

	it.each(legalPairs)('allows state transition from %s to %s', (from, to) => {
		expect(canTransition(from, to)).toBe(true);
		expect(() => assertTransition(from, to)).not.toThrow();
	});

	it.each(illegalPairs)('rejects %s -> %s with ILLEGAL_TRANSITION', (from, to) => {
		expect(canTransition(from, to)).toBe(false);
		expect(() => assertTransition(from, to)).toThrow(expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }));
	});

	it.each(TERMINAL.flatMap((from) => ALL_STATES.map((to) => [from, to] as const)))(
		'it should not allow transitions from terminal states %s to %s',
		(from, to) => {
			expect(() => assertTransition(from, to)).toThrow(expect.objectContaining({ code: 'TERMINAL_STATE' }));
		},
	);

	it('should not allow transitions out of terminal states', () => {
		for (const s of TERMINAL) expect(LEGAL_TRANSITIONS[s] ?? []).toEqual([]);
	});

	it('cannot skip approval: no state except PENDING_APPROVAL / COMMITTEE_DECISION reaches APPROVED', () => {
		const into = ALL_STATES.filter((from) => canTransition(from, CrStatus.APPROVED));
		expect(into.sort()).toEqual([CrStatus.COMMITTEE_DECISION, CrStatus.PENDING_APPROVAL].sort());
	});

	it('only APPROVED can be applied', () => {
		expect(ALL_STATES.filter((from) => canTransition(from, CrStatus.APPLIED))).toEqual([CrStatus.APPROVED]);
	});
});
