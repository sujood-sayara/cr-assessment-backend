# Implementation Notes

## 1. What I changed

- **Task 1 – fixed the bugs in `round2` and `assertTransition`:** `round2` truncated instead of rounding (`Math.trunc` → `Math.round`), and `assertTransition` didn't check `LEGAL_TRANSITIONS`, so a CR could jump from `DRAFT` to `APPROVED`. I also completed the transition table.
- **Task 2 – implemented the approval flow from the brief's state diagram** (`sendForApproval`, `approve`, `returnToDraft`, `reject`, `cancel`, `apply`): every action runs in the same order – load → check policy → check transition → change → save – so a refused call changes nothing. Totals are always recomputed (stored ones can be stale), and `apply` also updates the agreement (items, total, end date), not just the budget.
- **Task 3 – implemented committee routing and `castVote`:** the committee is a snapshot taken at routing; large CRs already pending are routed by `approve`; votes end early on a head veto or when a majority is no longer possible.
- **Task 4 – enforced policies and read scope on every action and read:** one helper, `hasScopedPolicy(user, action, cr)`, checks the CR's owner / workspace / org. I also fixed two existing bugs:
  - `findOne` wasn't org-scoped – another org's CR could be loaded by id. It now goes through `scoped()`.
  - `submit` didn't check the policy covers *this* CR – anyone with `cr_u_u` could submit someone else's. It now uses `hasScopedPolicy`.
- **Task 5 – added tests** on top of the seed (see §4).
- **Beyond the tasks:** optimistic locking on save; `CONFLICT` on apply if the agreement changed since approval (no double-booking); draft validation at submit; `→ CANCELLED` from `PENDING_APPROVAL`, `COMMITTEE_VOTING` and `APPROVED` so no CR gets stuck.

## 2. Domain model
The purchasing process between a buyer organization and a vendor is managed through a Purchase Agreement, which defines the parties, item details (SKU, quantity, price), payment currency and total amount, and links to a buyer Budget (a separate entity with allocated, booked, spent and balance). Any changes to an active agreement must go through a Change Request (CR), where each CR belongs to exactly one organization and one agreement and follows the states shown in the workflow below until it reaches a terminal state (APPLIED, REJECTED or CANCELLED), after which it can't be changed.

The CR workflow is governed by user policies and permissions, which control who can create, read, update, approve, and apply CRs (with read scope determining which CRs a user can see). Every state transition is recorded in the CR's audit trail.

Any proposed agreement changes trigger a totals recalculation, producing `baselineTotal`, `newTotal`, and `delta`. The `delta` determines the approval route: a single approver if `|delta| ≤ threshold`, or a committee requiring a majority vote plus the head's confirmation. If the `delta` is positive, a budget check is also performed when applying the changes.

Note: The workflow diagram is based on the CR transition table.

<img src="images/state-diagram.png" alt="State machine diagram" width="420">

## 3. Invariants I enforce (and how)

| Invariant | How | Where |
|---|---|---|
| Only legal transitions; terminal states immutable | every status change goes through `assertTransition` | `cr-state-machine.ts` |
| No approval without review; no CR stuck | only `PENDING_APPROVAL` / `COMMITTEE_DECISION` → `APPROVED`; every resting state can be cancelled | `LEGAL_TRANSITIONS` |
| Every action checked against the user's policy for *this* CR | `hasScopedPolicy` before any state check | `policy.ts`, each action |
| Tenant isolation and read scope | repo filters by org; reads filter by `cr_r_*` | `CrRepo.scoped`, `getOrThrow`, `list` |
| Single approval never by the author | `FORBIDDEN` when `createdBy === user.id` | `CrService.approve` |
| Committee = majority of all + head | `committeeOutcome`, one vote each, snapshot at routing | `cr-committee.ts` |
| Budget never over-spent or double-booked | `INSUFFICIENT_BUDGET`; `CONFLICT` if totals changed since approval | `CrService.apply` |
| Refused action changes nothing; no lost updates | checks before changes; reads return copies; stale `version` → `CONFLICT` | every action, `CrRepo.save` |
| Every state change audited | `transition()` appends who / what / when | `CrService.transition` |

## 4. Testing strategy
Each test builds a fresh world from `buildSeed()` (`setup()`, plus `makeCr()` for extra CRs); files follow the tasks. I focused on edge cases: routing at 1000 vs 1000.01 and negative deltas, budget exact vs one cent short, two CRs on one agreement, cross-org and read scope, committee votes (once each, veto, early rejection), invalid drafts, every action on terminal states, and refused calls changing nothing. I checked the tests by breaking the code on purpose (e.g. majority off by one, `>` → `>=`) and confirming they fail. Not tested: real concurrency (the in-memory store is single-threaded, so I can only simulate a conflict) and performance (no real data volumes in this exercise). Result: 8 suites, 276 tests passing; `npm ci && npm test`, no special setup.

## 5. Assumptions
- **Committee:** majority = `floor(n/2)+1` of all members, head must approve; head reject is a veto.
- **Approve on a large CR** routes it to the committee, so already-pending large CRs aren't stuck.
- **Self-approval:** blocked for a single approver; committee members may vote on their own CR (one vote can't decide alone). Each member votes **only once** – a second vote is refused with `CONFLICT`.
- **Return needs UPDATE** (the author pulls the CR back); **reject needs approve rights**.
- **No reject after approval:** I see no sense in rejecting an approved CR, and a single approver shouldn't overturn a committee – it's cancelled instead (deliberate deviation from "any non-terminal → REJECTED").
- **Stale baseline:** if the agreement changed after approval, `apply` returns `CONFLICT`; cancel and raise a new CR.
- **Draft line items are the complete new list**, not a diff.
- **Validation at submit:** SKU present, quantity / price finite and ≥ 0, `newEndDate` in the future.
- **NOT_FOUND instead of FORBIDDEN** for CRs the user can't see, so callers can't tell they exist.
- **Budget formula `balance = allocated − booked − spent`**, inferred from the seed (`BUD-1`: 20000 − 8000 − 2000 = 10000); a negative delta releases budget.

## 6. Where I used AI
I used Claude Code to check my understanding of the brief and existing code, review my code after each task, suggest names and refactors, implement some fixes I asked for, and draft test cases, which I then reorganised and completed. I read every diff, made the design decisions myself (rejecting or changing several suggestions), and verified everything with `npm test`, `npm run lint` and Prettier.

## 7. What I'd improve with more time
- **Riskiest part:** `apply` writes the CR, budget and agreement without a transaction, and the budget has no version, so with a real database two CRs applied at once could both pass the balance check.
- **`round2` float edge cases** (`1.005 → 1.00`) – switch to integer cents.
- **More validation** (unique SKUs, agreement `ACTIVE`), checking committee members can vote at routing, and an `updateDraft` action.
- **Record `from` and `to` status in each audit entry.** Today an entry has the action, who, when and a note, so the status history has to be worked out from the actions; storing `from → to` would make the timeline self-explanatory and easy to check.
