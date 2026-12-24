# Install TypeScript Engineering Guardrails

Install only the language skill needed by the project. This repository distributes a portable skill folder with supporting resources, universal one-command installers, and RAM-safe audit wrappers.

## One-command universal install

The installer stores one canonical copy in `.agents/skills/typescript-engineering-guardrails` (global `~/.agents/skills/...` or project-local with `--project .`) and creates symlinks (POSIX) or NTFS junctions (Windows) for every detected AI harness.

**macOS / Linux / WSL:**

```sh
curl -fsSL https://raw.githubusercontent.com/brunoulis/typescript-engineering-guardrails/main/install.sh | sh
```

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/brunoulis/typescript-engineering-guardrails/main/install.ps1 | iex
```

### Common installer flags

| Flag | PowerShell | Purpose |
| --- | --- | --- |
| `--global` | `-Global` | Install for the current user (default) |
| `--project [dir]` | `-Project <dir>` | Install into a project directory (default `.`) |
| `--agent <list>` | `-Agent <list>` | Comma-separated agents (`agents`/`codex`/`antigravity`, `claude-code`, `cursor`, `gemini-cli`, `opencode`, `windsurf`, `copilot`, `hermes`, `roo`, `cline`) |
| `--all` | `-All` | Link all 10 supported harnesses |
| `--copy` | `-Copy` | Copy files instead of symlinks/junctions |
| `--with-tool` | `-WithTool` | Run `npm ci --ignore-scripts && npm run build` inside the installed skill copy when free RAM >= 768 MB |
| `--max-memory-mb <MB>` | `-MaxMemoryMb <MB>` | Override detected Node heap cap (`>= 64`) |
| `--ref <git-ref>` | `-Ref <git-ref>` | Branch, tag, or commit to download (default `main`) |
| `--source <dir>` | `-Source <dir>` | Install from a local directory instead of downloading |
| `--dry-run` | `-DryRun` | Preview planned actions and detected RAM without writing |
| `--list-agents` | `-ListAgents` | Print supported harnesses and target paths |
| `--uninstall` | `-Uninstall` | Remove only the managed installation and links |
| `--force` | `-Force` | Overwrite an unmanaged directory or bypass the `--with-tool` low-RAM guard |

Environment overrides: `TS_RAILS_SCOPE`, `TS_RAILS_PROJECT`, `TS_RAILS_AGENTS`, `TS_RAILS_ALL`, `TS_RAILS_COPY`, `TS_RAILS_WITH_TOOL`, `TS_RAILS_REF`, `TS_RAILS_SOURCE`, `TS_RAILS_MAX_MEM_MB`, `TS_RAILS_FORCE`.

## Portable folder or `skills` CLI

You can also copy the clean repository folder directly into `.agents/skills/typescript-engineering-guardrails/`, `.claude/skills/typescript-engineering-guardrails/`, or `~/.agents/skills/typescript-engineering-guardrails/`.

With the [skills CLI 1.8.1](https://github.com/vercel-labs/skills/tree/v1.8.1) (Node >=22.20.0):

```sh
npx --yes skills@1.8.1 add "<absolute-path-to-clean-skill-folder>" --skill typescript-engineering-guardrails --agent codex --copy
```

## Optional tool preparation & MCP server

The skill instructions need no Node runtime. The optional auditor, endpoint tracer, R0a deps inspector, native MCP server, and dev dependency set require Node **>=22.13.0** (full local checks recorded on 24.22.1) and the skill's locked TypeScript **6.0.3**. Run inside the installed skill folder, never inside the audited backend:

```sh
npm ci --ignore-scripts
npm run build
npm run check
npm test
```

Use `<skill>/scripts/run-audit.sh` (or `scripts/run-audit.ps1`) to run the auditor with automatic RAM caps and `--low-memory` protection (auto-falls back to `deno` if `node` is missing, or set `TS_RAILS_RUNTIME=deno`). To register the zero-dependency native MCP server (`scripts/ts-rails-mcp.cjs`) in Claude Code, Cursor, Codex, or Antigravity, copy [templates/mcp-config.json](templates/mcp-config.json) (Node) or [templates/mcp-config-deno.json](templates/mcp-config-deno.json) (Deno) and replace the absolute path.

## Confirm discovery and project routing

Refresh your host's skill list or start a new session, then ask:

> Use `typescript-engineering-guardrails` in audit mode. Check actual runtime/library versions, validation, authorization, async bounds, and unnecessary abstractions. Keep the audit read-only.

If persistent project guidance is wanted, merge the short snippet from [templates/always-on-agent-rule.md](templates/always-on-agent-rule.md) into your existing `AGENTS.md` or `CLAUDE.md`. Do not paste the entire skill into every prompt.

## Optional subagent templates

For hosts that support custom subagents, [templates/subagents/](templates/subagents/README.md) provides three opt-in role definitions (`ts-auditor`, `ts-implementer`, `ts-reviewer`) paired with [references/subagents.md](references/subagents.md). In Claude Code, copy the desired files into `.claude/agents/` (project) or `~/.claude/agents/` (personal); on Antigravity, Codex, or Cursor, paste the role body with the 6-field brief. Installing the skill never writes to `.claude/agents/` automatically.
