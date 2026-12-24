# Optional TypeScript Subagent Templates

Portable, opt-in subagent definitions paired with [references/subagents.md](../../references/subagents.md) and [references/agent-workflow.md](../../references/agent-workflow.md).

## Roles

- `ts-auditor.md` — read-only investigator for Node/Bun/Deno TypeScript backends (`disallowedTools: Write, Edit, NotebookEdit`; inherits `ts-rails-mcp` and LSP).
- `ts-implementer.md` — scoped implementer/refactorer in an isolated Git worktree (`isolation: worktree`, enforces linear max-1-hop code, `--write-scope`, and `--no-update-baseline`; inherits MCP/LSP).
- `ts-reviewer.md` — clean-context adversarial reviewer (`disallowedTools: Write, Edit, NotebookEdit`; inspects only base rev, diff, oracle, and checks).

## Usage

- **Claude Code:** copy the files you want into the project's `.claude/agents/` (or `~/.claude/agents/` for personal use). No `model:` or `tools:` allowlist is hardcoded, so each agent inherits your configured model, `ts-rails-mcp`, and LSP tools. Include the resolved skill path (`<skill-dir>`) in the brief's `Base & Rules:` or `Verify:` line so standalone agents can locate `SKILL.md` and `scripts/run-audit.sh`.
- **Antigravity / Codex / Cursor / other hosts:** copy the Markdown body below the YAML frontmatter into your subagent system/task prompt and attach the 6-field brief from [references/agent-workflow.md](../../references/agent-workflow.md#worker-brief-contract).

These files are opt-in templates; installing the skill never modifies `.claude/agents/` automatically.
