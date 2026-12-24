# Refactor

Improve an identified issue while preserving observable behavior.

1. Classify the request first: **bug fix**, **behavior-preserving cleanup**, **API change**, or **migration**. Never disguise the latter two as cleanup.
2. Establish a *before* baseline and characterize risky untested behavior (including errors and authorization) before editing.
3. Prefer simplifying, flattening, and collapsing multi-hop `route → service → repository → mapper` chains into linear top-to-bottom code (max 1 hop) rather than adding new files or abstractions. Inline pass-through wrappers and single-use micro-helpers. Keep one structural theme per slice; separate formatting, bug fixes, and moves.
4. Verify preserved contracts with affected tests and `scripts/run-audit.sh gate --root .`. When splitting a refactor across parallel workers, use isolated worktrees with `--write-scope`, `--no-update-baseline`, and isolated test DBs, then run one integrated `trace` + `gate` ([agent-workflow](../references/agent-workflow.md#topology-decision-matrix)). Record rollback notes and what was intentionally left untouched using [refactor-plan](../templates/refactor-plan.md).
