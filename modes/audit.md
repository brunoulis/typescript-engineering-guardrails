# Audit

Inspect the authorized scope and report evidence. Do not modify source files or lockfiles.

1. Identify the actual runtime (Node, Bun, or Deno), resolved dependency versions (R0a), and existing project layout.
2. Run `scripts/run-audit.sh deps --root . --format agent` (for fast R0a checks), `scripts/run-audit.sh trace --root . --format agent` (to inspect endpoint hops, validation, auth, and DB scope), `scripts/run-audit.sh db-check --root . --format agent` (offline SQL migrations + Drizzle data safety), `scripts/run-audit.sh env-check --root . --format agent` (`.env.example` drift & secret hygiene, never reads `.env`), and `scripts/run-audit.sh --root . --format agent` (or `--changed`), plus project typechecks when relevant. Fall back to direct file reads if Node or the auditor is unavailable.
3. For each finding give `file:line`, severity (`P0`–`P3`), confidence (`CONFIRMED`/`LIKELY`/`HEURISTIC`/`UNKNOWN`), trigger/impact, disposition (**fixed and verified**, **legitimate use retained**, or **investigation deferred**), smallest fix, and verification. Flag unnecessary layers and single-implementation interfaces alongside real bugs.
4. Report skipped paths, diagnostics, and uncovered scope. A clean audit can finish with zero confirmed defects. Use [audit-report](../templates/audit-report.md) for formal reports. Across multi-service or large monorepos, optionally fan out read-only subagents (or parallel MCP calls) using [agent-workflow](../references/agent-workflow.md#worker-brief-contract) and verify every P0/P1 claim against the code yourself.
