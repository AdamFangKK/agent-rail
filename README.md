# agent-rail

**Deterministic guardrails, invariant verification, and 100% coverage auditing for AI coding agents.**

Zero runtime dependencies. Works on **macOS, Linux, and Windows**, across **Antigravity, Claude Code, Codex CLI, Cursor, Windsurf, and OpenCode**, and auto-adapts to **Go, TypeScript/Node, Python, Rust, Java, and multi-stack monorepos**.

[中文文档](./README.zh-CN.md)

---

## Why `agent-rail`?

AI agents are fast, but left unconstrained they suffer from three predictable failure modes:
1. **Large tasks drop requirements** (premature completion bias).
2. **Small tasks spiral into local patches** (losing global invariants and stacking `if` band-aids).
3. **Reinventing fragile wheels** instead of reusing project code, standard libraries, or proven ecosystems.

`agent-rail` replaces long, fragile prompt begging with **deterministic external rails**:
- **A concise 24-line Engineering Constitution** (4-tier reuse funnel, spec-first checklist, 2-round circuit breaker, Test-First & invariant verification, single-trunk Git release gate) synced across all installed AI agents.
- **Stack-adaptive project bootstrap (`init` & `verify`)** that auto-detects single or multi-stack repos and generates a `<80`-line `AGENTS.md`, `agent-rail.json`, and GitHub Actions CI.
- **100% file coverage auditing (`audit`)** enforcing `Scanned + Excluded === Total` with disjoint shards — no partial grep illusions.

---

## Quick Start

```bash
# 1. Install the global constitution into all detected AI tools (with automatic backup)
npx agent-rail install
# Or install the Chinese constitution:
npx agent-rail install --lang=zh

# 2. Check sync status across AI tools
npx agent-rail status

# 3. Bootstrap any repository (auto-detects Go / TS / Python / Rust / Java / monorepos)
cd /path/to/your-project
npx agent-rail init

# 4. Run deterministic guardrails locally
npx agent-rail verify
npx agent-rail verify --quick

# 5. Run a 100% coverage repository audit & shard manifest
npx agent-rail audit
npx agent-rail audit --json
```

## Supported AI Agents (`adapters`)

| Agent | Global Rule Path | Mode |
| :--- | :--- | :--- |
| Antigravity | `~/.gemini/GEMINI.md` | Managed sync (with frontmatter) |
| Claude Code | `~/.claude/CLAUDE.md` | Symlink (POSIX) / Managed copy (Windows) |
| Codex CLI | `~/.codex/AGENTS.md` | Symlink (POSIX) / Managed copy (Windows) |
| Cursor | `~/.cursor/rules/agent-rail.mdc` | Managed sync (with `alwaysApply: true`) |
| Windsurf | `~/.codeium/windsurf/memories/global_rules.md` | Symlink (POSIX) / Managed copy (Windows) |
| OpenCode | `~/.config/opencode/AGENTS.md` | Symlink (POSIX) / Managed copy (Windows) |

Uninstalling is safe and never touches user-authored unmanaged files:
```bash
npx agent-rail uninstall
```

## License

MIT
