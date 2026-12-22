# Anti-slop quality gates for AI-generated TypeScript

**Anti-slop is not minimizing lines:** require focused intention, explicit invariants, correct async behavior and reviewable diffs.

## Suspect patterns — inspect, do not blindly flag
- **Over-abstraction & pinball indirection slop:** jumping `route → service → repository → mapper` to trace a single endpoint; `Repository` classes or `BaseRepository<T>` wrappers over Drizzle/SQL (Drizzle/SQL is already the repository); one-interface-per-class (`interface IFoo` + `class Foo implements IFoo`, flagged by `SINGLE_IMPL_INTERFACE` under `--score`); pass-through wrapper classes (`DELEGATING_LAYER`); forwarding functions that only pass their exact arguments onward (`PASSTHROUGH_FUNCTION`); scattered 3–8 line single-use private helpers; `Row → Entity → DTO` double-mappers identical to `.select({...})` / `.returning({...})`; `Result<T, E>` monads or custom error-class-per-HTTP-status hierarchies; 4-subfolder micro-scaffolding in repos that do not require them; factories without runtime variability; DI containers/bags for pure helpers; speculative branded IDs where ID mixup is impossible.
- Copy-pasted input/output DTOs, duplicated validators, shadow types with different meanings, `any` replacing actual domain modeling, assertions on `response.json()`.
- Catch-all `try/catch` returning `null`, 200 responses for errors, error normalization that loses original cause or sensitive exception details returned to clients.
- Handlers that need decoding: several `try/catch` blocks each, the same `instanceof`/`error.name` ladder copied across handlers, 5–10 validations joined with `||` behind one generic message, or database error codes in a controller (flagged as `HANDLER_*`). See the [handler shape](hono.md#handler-shape-in-controller-based-repositories).
- Monolithic route handlers mixing unrelated features, network retries, and side effects without clear transaction boundaries or error handling (normal linear validate → auth → query → response inside one handler is **good**, not slop).
- Object spread into ORM update allowing mass assignment; `tenantId`/`userId` read from request body without independent authorization.
- `await Promise.all(rows.map(...))` with potentially large rows; timers/streams/connections without lifecycle or cancellation; unlimited retries and recursive background jobs.
- Overuse of `singleton` import graphs, global mutable caches, duplicated sources of truth; unnecessary custom wrappers around stable existing library APIs.
- Large agent PRs mixing migration + formatting + refactor + new feature; invented 'best practice' claims; tests that only check mocks/implementation details.

## Proof obligation before any abstraction
Document: (a) actual pain or change pressure; (b) alternatives considered, including keeping code local; (c) coupling reduced; (d) extra moving parts; (e) test and rollback implications. If unsupported, keep simpler design.

## Agent execution rule
The implementer must point to existing neighboring code and preserve conventions. Reviewer looks for pointless layers, meaningless indirection, incorrect authority boundaries, unnecessary `as`/`!`, test gaps and unsupported performance claims. No automatic refactor solely for aesthetics.

## Churn and regression surface

Compare the first proposal with the current candidate when a repair accumulates flags, retries, caches, timers, queues or new layers. Record new/removed states, dependencies, abstractions and lifecycle obligations, the finding that motivated each, and why a local correction cannot meet the contract. Reconsider an addition whose purpose is to repair the preceding workaround. A necessary new state can be legitimate; neither LOC growth, number of revisions nor a fixed percentage decides quality.

For changed resources/state identify owner, mutators, reset/invalidation/cancel/disposal and failure/shutdown paths. Map existing/new files to changed endpoint/job/event semantics, DB effects and actual consumers. Keep observed inventory separate from inferred paths and executed paths; report the affected-scenario denominator only when established. Use the [report](../templates/audit-report.md) fields once, not parallel checklists. A comment-only local change can use justified N/A and a brief handoff.

## Quality review questions
Can a developer read this endpoint **top-to-bottom in under 30 seconds with at most 1 hop**? Is every extracted function/layer reused by 2+ callers or isolating a genuinely complex boundary? Could this change leak another tenant's data? Does every async operation have failure handling? Could the same behavior be expressed with fewer concepts and zero repository/mapper boilerplate? Did the PR preserve contracts?
