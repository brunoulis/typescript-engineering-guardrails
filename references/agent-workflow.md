# Agent orchestration, review, token efficiency and handoff

## Topology decision matrix

Choose the smallest topology that matches the risk and independence of the work. Multi-agent coordination pays for itself only when parallelism or clean-context independence outweighs token and merge overhead.

| Situation | Topology | Why |
| --- | --- | --- |
| Focused endpoint or bug fix (1–2 files, 1 root cause, low risk) | **Single agent (linear)** | Fastest turnaround; preserves linear 1-hop code without merge drift |
| Wide audit, endpoint inventory, or pre-edit R0a/security discovery | **Read-only fan-out** (parallel MCP/CLI tools or 1 subagent per service/domain) | `deps`, `trace`, `db-check`, `env-check`, and `audit` are read-only and conflict-free |
| Drizzle schema/migration, Better Auth config, or shared router/API contract change | **Sequential pipeline** (Contract/Schema → Implement → Independent Review) | Prevents parallel workers from colliding on migration order or inventing incompatible contracts |
| 2+ independent failure classes or disjoint endpoint/module slices | **Parallel writers in isolated worktrees** (`--write-scope` + `--no-update-baseline` + isolated test DB) | Enforces write boundaries and avoids DB, migration, and baseline collisions |
| Auth/tenant boundaries, SQL migrations, Node→Bun/Deno migration, deep refactor, or release | **Implementer + clean-context adversarial reviewer** | Catches BOLA/BOPLA, migration hazards, and abstraction creep before handoff |

## Work partitioning and suggested roles

- **Coordinator**: owns the plan, freezes Drizzle schema/migrations, `package.json`/`deno.json` + lockfiles, shared Hono app wiring, and Better Auth setup on the base branch before fanning out writers; verifies delegated P0/P1 audit findings against code; merges slices in order; runs `trace` and the single integrated `gate`.
- **Architect**: compares alternatives (including keep local / simplify) and records the decision in [refactor-plan](../templates/refactor-plan.md) when architectural or runtime migration is requested.
- **Implementer**: delivers the smallest direct, linear (max 1 hop) change within its declared write scope—without inventing `Repository`/`Service`/double-mapper/DI layers—and tests endpoints directly via `app.request(...)` + a real test DB.
- **Adversarial Reviewer**: runs in a fresh context separate from the implementer; challenges auth/tenant scoping, untrusted input validation, Drizzle/SQL atomicity, async cleanup, and abstraction creep.

Partition rules:

- Split multi-failure work by **kind of failure** or **disjoint route/domain slice**—never assign two writers to the same root cause, Drizzle migration folder, central route registry, or lockfile (`package-lock.json`, `bun.lock`, `deno.lock`).
- Freeze shared DB schemas, auth middleware, and dependency changes on the base commit first; only then spawn parallel writers against that base.
- Read `scripts/run-audit.sh rules --root .` (`ts/RULES.md`) before delegating so every worker obeys project-specific rules from turn one.

## Worker brief contract

Give every delegated subagent the same six ordered fields (see [subagents](subagents.md) for role kits, `BLOCKED` escalation, resume-vs-respawn rules, and opt-in [templates/subagents/](../templates/subagents/README.md)) so workers stay inside scope, keep endpoints linear, and return compact, verifiable results:

```text
Mode/Runtime: <audit|implement|refactor> (<Node|Bun|Deno>)
Objective:    <1-2 sentences: observable outcome and what defines correctness>
Write scope:  READ-ONLY | <exact globs, e.g. src/routes/orders.ts and test/orders.test.ts>
Base & Rules: <base commit SHA/ref>; relevant ts/RULES.md items; linear max-1-hop rule; what NOT to touch
Verify:       <exact command; writers pass repeatable --write-scope <glob> flags (e.g. scripts/run-audit.sh gate --root . --write-scope src/routes/orders.ts --write-scope test/orders.test.ts --base <ref> --no-update-baseline)>
Return:       five-line deliverable (Scope, Change, Checks, Perf, Risks) + exact file:line evidence
```

- Read-only workers edit nothing and leave no scratch files in the repository.
- Writer workers run `gate` (via CLI or MCP `ts_rails_gate`) with `--write-scope` and `--no-update-baseline` so parallel branches never conflict on `.ts-guardrails/gate-baseline.json`.
- Workers never paste raw `--format json`, `sarif`, or `guardrails` dumps into their reply to the coordinator.

## Coordinator integration and stall protocol

1. **Verify delegated leads**: after a read-only audit fan-out, inspect the actual code for every P0/P1 finding before reporting or acting on it.
2. **Integrate in dependency order**: land shared Drizzle schemas/migrations and auth contracts first, then merge independent worker branches one by one.
3. **Check for architectural drift**: run `trace --root . --format agent` after merging parallel endpoint work to verify no worker introduced multi-hop wrappers or divergent patterns across sibling routes.
4. **Run one integrated `gate`**: once all slices are merged into the coordinator's working tree, run `scripts/run-audit.sh gate --root .` **without** `--no-update-baseline` so full typecheck, tests, audit, and the single `.ts-guardrails/gate-baseline.json` ratchet update happen cleanly.
5. **Stop on `stalled:`**: if `gate` prints `stalled:` (3 consecutive changes without lowering failing items), stop delegating retry loops and present the failing checks and options to the user.

## Use what the host offers

Use a row only when the host provides that tool; the skill works without any of them.

| Tool | Use it for |
| --- | --- |
| Native MCP server (`ts-rails-mcp`) | Parallel read-only calls (`ts_rails_deps`, `ts_rails_trace`, `ts_rails_db_check`, `ts_rails_env_check`, `ts_rails_audit` — pass `changed: true` only when auditing an existing diff) and worker-safe `ts_rails_gate` (`writeScope`, `base`, `noUpdateBaseline`). |
| TypeScript LSP / `tsc --noEmit` | Exact references, call sites, and inferred types before changing a contract or handler signature. |
| Scoped context helper (`scripts/package-context.cjs`) | Low-token `--brief FILE` or `--task FILE` context packets instead of reading whole directories. |
| Background commands | Long test suites or `gate` runs. Do not edit TypeScript files while the check runs, since its result covers the source it started from. |
| Subagents & isolated worktrees | Multi-service read-only audits, disjoint worktree writers (each with an isolated test DB and `--no-update-baseline`), or clean-context adversarial review. Use the role kits and `BLOCKED`/resume lifecycle in [subagents](subagents.md) (or opt-in [templates/subagents/](../templates/subagents/README.md)). |

## Context capsule and compaction recovery

During long or multi-agent sessions, maintain a compact 5-line state capsule in your working notes (updated when workers start, merge, or finish):

```text
Goal/Oracle:  <observable outcome + what defines done>
Base rev:     <SHA/ref>
Workers:      <name -> worktree/branch -> write-scope -> test DB -> status>
Decisions:    <closed design choices + rules added to ts/RULES.md>
Next gate:    <pending trace, migration, or integrated gate step>
```

After context compaction, reread `SKILL.md`, `rules --root .`, and the state capsule before the next edit or worker dispatch.

## Independent review prompt

Pass only the base revision, the diff, the contract/oracle, and the actual checks run—omit the implementer's rationale or conclusions.

```text
You are an adversarial TypeScript backend reviewer, independent of the implementation agent.
Inspect the diff and affected request/job call paths. Search for abstraction creep
(Repository/BaseRepository, Service layers, Row->Entity->DTO double-mappers,
single-implementation interfaces, DI containers, Result monads, or >1-hop indirection
in endpoints); missing input validation at trust boundaries; BOLA/BOPLA or missing
tenant scoping on reads/mutations; unsafe Drizzle/SQL migrations or exposed sensitive
columns; Deno permission widening; unhandled rejections, missing iterator cleanup,
or unbounded concurrency; Node/Bun/Deno runtime parity gaps; and missing negative/authz
tests. For every concern give: file:line, reachable trigger, violated contract, impact,
evidence, priority (P0-P3), attribution (introduced / pre-existing / unknown),
disposition, and smallest concrete fix. Distinguish confirmed defects from hypotheses.
Return GO / GO WITH RISKS / NO-GO and the exact checks that ran.
```

## Reviewer feedback handling

Triage findings by evidence, not volume. Resolve P0/P1 defects first, add negative/security regression tests, and keep pre-existing debt separate from introduced regressions. If successive fixes accumulate flags, layers, retries, or caches, run a churn review ([anti-slop](anti-slop.md)) comparing the first proposal against the smallest workable correction. Record stable, generalizable project rules (not one-off incident logs) with `scripts/run-audit.sh rules --root . --add "<rule>"` (`ts/RULES.md`).

## Runtime, database and filesystem hygiene in multi-agent workflows

- **Isolate test databases per worktree**: parallel workers running integration tests against one shared PostgreSQL database or SQLite file corrupt each other's fixtures and transactions. Give each worktree its own database/schema (`DATABASE_URL` or temp SQLite path) and apply existing frozen migrations there before running tests.
- **Single owner for generating Drizzle migrations & editing lockfiles**: workers may apply already-committed migrations to their isolated test DB, but never let two parallel branches generate new SQL migrations or mutate `package-lock.json` / `bun.lock` / `deno.lock` simultaneously.
- **Coordinator owns `.ts-guardrails/gate-baseline.json`**: parallel worktree workers pass `--no-update-baseline` (`noUpdateBaseline: true` in MCP) so baseline updates never collide on merge.
- Do **not** delete `node_modules/` or replace lockfiles as a casual workaround; ask permission before disruptive cleanup.

## Standard deliverable

Default handoff for focused changes is five lines:

```text
Scope:   <mode>: what changed and why; files touched
Change:  behavior added or preserved; contracts touched, or "none"
Checks:  each command or `gate` check: PASS | FAIL | UNVERIFIED (reason) | N/A (reason)
Perf:    measured before -> after on <workload>, or UNMEASURED
Risks:   open risks, unverified paths, rollback; or "none known"
```

Quote failing `gate` lines directly instead of retelling them. For `deep-refactor` or changes touching auth/tenant boundaries, SQL migrations, public payloads, or runtime migrations, include the change-surface and decision records in [audit-report](../templates/audit-report.md) and [refactor-plan](../templates/refactor-plan.md).
