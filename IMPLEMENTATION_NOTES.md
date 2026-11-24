# Implementation Notes

## 1. What I changed
<!-- A short summary of the changes you made, ideally grouped by task. What bugs did you fix, what did you
implement, and why? -->

-

## 2. Domain model
The purchasing process between a buyer organization and a vendor is managed through a Purchase Agreement, which defines the parties, item details (SKU, quantity, price), payment currency and total amount, and links to a buyer Budget (a separate entity with allocated, booked, spent and balance). Any changes to an active agreement must go through a Change Request (CR), where each CR belongs to exactly one organization and one agreement and follows the states shown in the workflow below until it reaches a terminal state (APPLIED, REJECTED or CANCELLED), after which it can't be changed.

The CR workflow is governed by user policies and permissions, which control who can create, read, update, approve, and apply CRs (with read scope determining which CRs a user can see). Every state transition is recorded in the CR's audit trail.

Any proposed agreement changes trigger a totals recalculation, producing `baselineTotal`, `newTotal`, and `delta`. The `delta` determines the approval route: a single approver if `|delta| ≤ threshold`, or a committee requiring a majority vote followed by the head's confirmation. If the `delta` is positive, a budget check is also performed when applying the changes.

Note: The workflow diagram is based on the CR transition table.
![State machine diagram](images/state-diagram.png)

## 3. Invariants I enforce (and how)
<!-- Which properties your implementation guarantees, and where in the code each one is enforced. -->

| Invariant | How it's enforced | Where (file / function) |
|---|---|---|
|  |  |  |

## 4. Testing strategy
<!-- What did you test and why? What did you deliberately NOT test, and why was that a reasonable cut
given the time budget? -->

-

## 5. Assumptions
<!-- The rules leave some things open to interpretation. Where you had to make a judgment call, state the
decision you made and the reasoning behind it. -->

-

## 6. Where I used AI
<!-- Allowed and expected. Briefly: what you used it for, and how you verified the output. No transcripts
needed. -->

-

## 7. What I'd improve with more time
<!-- The riskiest part of your solution, known limitations, and what you'd do next. -->

-
