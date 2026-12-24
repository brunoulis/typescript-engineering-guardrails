# Subagent roles, isolation and lifecycle

Use this reference when dispatching subagents under [agent-workflow](agent-workflow.md). Stay single-agent for focused 1–2 file edits. Ready-to-copy opt-in definitions live in [templates/subagents/](../templates/subagents/README.md).

## Role catalog

Every subagent starts with a clean or narrow context and loads only the minimum skill files for its role.

| Role | Access | Minimum skill files to read | Allowed work & checks | Required return shape |
| --- | --- | --- | --- | --- |
| `ts-auditor` | Read-only | `SKILL.md`, `modes/audit.md`, `ts/RULES.md` | Detect runtime (Node/Bun/Deno) & R0a versions; fan out read-only `deps`, `trace`, `db-check`, `env-check`, and `--root . --format agent` (via MCP `ts-rails-mcp` or CLI); never edit or read `.env` | Summary + findings table (`file:line`, priority P0–P3, confidence, trigger/impact, smallest fix) + uncovered scope |
| `ts-implementer` | Write (isolated worktree) | `SKILL.md`, active mode (`modes/implement.md` or `modes/refactor.md`), `ts/RULES.md`, **at most 1** domain reference named in the brief | Edit only inside `--write-scope`; keep endpoints linear (max 1 hop, no invented Repository/Service/DTO/DI layers); apply frozen migrations to isolated test DB; run `gate` with repeatable `--write-scope` + `--base` + `--no-update-baseline` | 5-line deliverable (`Scope`, `Change`, `Checks`, `Perf`, `Risks`) + `file:line` evidence, **or** `BLOCKED` |
| `ts-reviewer` | Read-only (fresh context) | `SKILL.md`, `ts/RULES.md` | Inspect only base rev, diff, affected request/job call paths, oracle, and check outputs; hunt abstraction creep, BOLA/BOPLA/tenant gaps, DDL/SQL hazards, and async/iterator cleanup bugs | Verdict (`GO \| GO WITH RISKS \| NO-GO`) + attributed findings table (`introduced / pre-existing / unknown`) + checks reviewed |

## Information boundary (parent ↔ subagent)

Control what crosses the boundary so workers stay lean and reviewers stay unanchored.

| Direction | Must pass | Must NOT pass |
| --- | --- | --- |
| Coordinator → `ts-auditor` | Root/service paths, runtime/profile (`api`/`auth`/`database`/`worker`), `ts/RULES.md`, concrete audit questions | Leading hypotheses, full session transcript, `.env` secrets |
| Coordinator → `ts-implementer` | Exact 6-field brief from [worker brief contract](agent-workflow.md#worker-brief-contract) + isolated `DATABASE_URL` + at most 1 domain reference path | Sibling workers' unrelated diffs, files outside scope, raw `--format json`/`sarif`/`guardrails` dumps |
| Coordinator → `ts-reviewer` | Base SHA/ref, `git diff`, oracle/contract, and actual commands/results run | Implementer rationale, excuses, or "looks good" conclusions |
| Subagent → Coordinator | 5-line deliverable, structured findings table, or 4-line `BLOCKED` packet with exact `file:line` citations | Raw JSON/SARIF tool dumps, step-by-step narration |

## Lifecycle: `BLOCKED` escalation and resume vs. respawn

### When to stop and return `BLOCKED`

A `ts-implementer` MUST stop and return `BLOCKED` instead of improvising when:

- The task requires generating a new Drizzle SQL migration, changing a shared DB schema, editing Better Auth config, modifying central route wiring, updating `package.json`/`deno.json`/lockfiles, or touching any file outside `--write-scope`.
- A pre-existing failing test or typecheck error outside its scope prevents a clean pass.
- An isolated test DB or required runtime tool is unavailable, or `gate` prints `stalled:`.

Never self-widen `--write-scope`, mock away a real DB by inventing repository/DI seams, delete `.ts-guardrails/gate-baseline.json`, drop assertions, or touch shared lockfiles to force a green run. Return this exact 4-line packet:

```text
Status:   BLOCKED
Need:     <exact file, shared schema/migration, or precondition outside write-scope>
Evidence: <file:line or exact command + failing line>
Options:  <1-2 concrete choices for the coordinator; zero out-of-scope edits made>
```

### Resume vs. respawn

| Situation | Action | Why |
| --- | --- | --- |
| Implementer missed a negative/authz test, validation check, or linear-hop cleanup inside its own slice | **Resume the same `ts-implementer`** | Reuses already-loaded route/schema context with lower token cost |
| Transitioning from implementation to adversarial review | **Always spawn a fresh `ts-reviewer`** | Prevents confirmation bias; never ask an implementer to review itself |
| Worker accumulated extra wrappers/layers/retries or went down a dead end | **Spawn a fresh `ts-implementer`** against a clean worktree | Clears anchored abstractions and workaround layers |

## Harness adapter map

| Harness | How to wire the 3 roles |
| --- | --- |
| **Claude Code** | Copy `ts-*.md` from [templates/subagents/](../templates/subagents/README.md) into `.claude/agents/` (project) or `~/.claude/agents/` (personal). `ts-implementer` uses `isolation: worktree`; `ts-auditor` and `ts-reviewer` disallow `Write`, `Edit`, and `NotebookEdit` while omitting `tools:` so `ts-rails-mcp` and LSP tools are inherited. Pass the resolved `<skill-dir>` path in the brief's `Base & Rules:` or `Verify:` line. |
| **Antigravity** | Use `invoke_subagent` with `TypeName: "research"` for read-only `ts-auditor` and `ts-reviewer` (paste the role checklist + brief); use `define_subagent` (or `self`) with `Workspace: "share"` or `"branch"` for parallel `ts-implementer` workers. |
| **Codex / Cursor / other harnesses** | Paste the body of the matching template in `templates/subagents/` plus the 6-field brief into the subagent task prompt. Use a read-only sandbox for `auditor`/`reviewer` and an isolated Git worktree + dedicated test DB for parallel `implementer` runs. |

## TypeScript-specific subagent guardrails

- **Read-only MCP fan-out:** when `ts-rails-mcp` is configured, `ts-auditor` can call `ts_rails_deps`, `ts_rails_trace`, `ts_rails_db_check`, `ts_rails_env_check`, and `ts_rails_audit` (with `changed: true` only on existing diffs) in parallel without disk contention.
- **Anti-divergence (linear max 1 hop):** every `ts-implementer` must preserve direct `validate → auth/tenant → direct Drizzle/SQL → response` handlers (or match the simplest sibling handler in controller-based repos). After merging parallel endpoint work, the coordinator runs `trace --root . --format agent` to verify no multi-hop wrappers crept in.
- **Test DB & migration discipline:** each parallel worktree worker uses its own PostgreSQL DB/schema (`DATABASE_URL`) or SQLite file and may **apply** already-committed migrations there, but only the coordinator **generates** new Drizzle migrations or mutates lockfiles (`package-lock.json`, `bun.lock`, `deno.lock`).
- **Baseline ownership:** only the coordinator updates `.ts-guardrails/gate-baseline.json`; workers always pass `--no-update-baseline` (`noUpdateBaseline: true` in MCP `ts_rails_gate`).
