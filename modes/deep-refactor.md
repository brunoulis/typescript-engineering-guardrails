# Deep refactor

Use only for explicitly requested architecture work or concrete evidence that a smaller change cannot solve the problem—never because a file is long or style feels imperfect.

1. Compare at least two viable options, including **keep local / simplify**, across coupling, cognitive load, regression surface, testability, compatibility, and rollback.
2. Define migration milestones, compatibility gates, and fallback paths before editing; prefer incremental feature-by-feature changes over speculative rewrites.
3. Stay in plan-only mode unless the user explicitly authorizes implementing specific slices. Follow [refactoring](../references/refactoring.md) and [architecture](../references/architecture.md), and coordinate multi-slice merges and clean-context review via [agent-workflow](../references/agent-workflow.md#coordinator-integration-and-stall-protocol).
