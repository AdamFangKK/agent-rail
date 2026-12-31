# agent-rail

**Deterministic guardrails, invariant verification, and 100% coverage auditing for AI coding agents.**

Zero runtime dependencies. Works on **macOS, Linux, and Windows**, across **Antigravity, Claude Code, Codex CLI, Cursor, Windsurf, and OpenCode**, and auto-adapts to **Go, TypeScript/Node, Python, Rust, Java, and multi-stack monorepos**.

[中文文档](./README.zh-CN.md)

---

## Why `agent-rail`?

AI coding agents are fast, but unconstrained sessions repeatedly hit four failure modes:
1. **Large tasks silently drop requirements** (premature completion bias).
2. **Small tasks spiral into local `if` band-aids** (losing global invariants).
3. **Reinventing fragile wheels** instead of reusing project code, standard libraries, or proven ecosystems.
4. **Sycophantic code reviews** — fabricating style nits or contrived edge cases when asked to "find bugs", making it impossible to distinguish real blocking defects from noise.

`agent-rail` replaces long, fragile prompt begging with **deterministic external rails**:
- **A compact 21-line Engineering Constitution** (~653 words / ~850 tokens): 4-tier reuse funnel, spec-first checklist, 2-round circuit breaker, Test-First & invariant verification, PASS-first anti-nitpick review gate, and single-trunk Git release gate — synced via SHA-256-verified managed copies across all installed AI agents.
- **Stack-adaptive project bootstrap (`init` & `verify`)**: auto-detects single or multi-stack repos and generates a `<80`-line `AGENTS.md`, `agent-rail.json`, and GitHub Actions CI.
- **100% file coverage auditing (`audit`)**: enforces `Scanned + Excluded === Total` with mutually disjoint shards (`partitionVerified=true`), recursing into initialized Git submodules (including untracked submodule files), supporting UTF-16LE/BE BOM source files, `Dockerfile.*`, infra configs, extensionless shebang scripts, and `--include-tests`.
- **AST/SAST & secret scanning orchestrator (`scan`)**: pairs the 100% coverage ledger with industry-standard AST/SAST engines (`semgrep`, `gitleaks`, `go vet`, `govulncheck`, `ruff`, `bandit`, `shellcheck`) with zero runtime dependencies. Missing binaries are surfaced explicitly as `MISSING_TOOL` (with install hints and `--strict` CI gating) — never faked as `0 findings`.

---

## Quick Start

```bash
# 1. Install the global constitution into all detected AI tools (with automatic backup)
npx agent-rail install
# Or install the Chinese constitution:
npx agent-rail install --lang zh

# 2. Check sync status across AI tools (supports --json)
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

# 6. Run AST/SAST & secret scanning with explicit coverage + MISSING_TOOL ledger
npx agent-rail scan
npx agent-rail scan --strict --json
```

---

## Benchmarks & Real-World Validation

All CLI benchmarks below are reproducible locally via `npm run bench` ([benchmarks/cli-bench.mjs](./benchmarks/cli-bench.mjs); raw JSON in [benchmarks/cli-results.json](./benchmarks/cli-results.json)).

### 1. CLI Performance, Coverage & Footprint

Measured on **Apple M4 (10 cores), macOS arm64, Node.js v22.23.2** (median of 5 warm runs after 1 warmup):

| Repository Scale | Total Files | Scanned + Excluded | LOC | Shards | `audit --json` Median | `detect` Median | Verified |
| :--- | ---: | :--- | ---: | ---: | ---: | ---: | :--- |
| `agent-rail` (self, Node ESM) | 18 | `8 + 10 = 18` | 1,562 | 1 | **79.7 ms** | **0.2 ms** | `true` |
| Reproducible multi-stack fixture (Go + TS + Py) | 1,000 | `810 + 190 = 1000` | 94,200 | 27 | **84.2 ms** | **0.6 ms** | `true` |
| Production monorepo (`ArkAPI`, Go + TS/TSX + Py) | 2,229 | `1704 + 525 = 2229` | 320,412 | 57 | **127.2 ms** | **1.5 ms** | `true` |

- **Runtime dependencies**: `0` (Node.js standard library only).
- **6-tool adapter sync** (`install --all` / `status --json` in isolated `HOME`): **36.6 ms** / **34.1 ms** median.
- **Context-window footprint**: `core/CONSTITUTION.md` is **21 lines / 653 words / 4,784 bytes** (~850 tokens, `<0.5%` of a 200k context window).

### 2. Real-World Production Audit Case Study (320k-LOC Go + TypeScript Monorepo)

Applying `agent-rail`'s constitution + deterministic verification loop (`go test -race`, native fuzzing, `tsc`, `eslint`, and independent read-only Actor-Critic review with the PASS-first P0/P1 gate) on a live 2,229-file / 320,412-LOC API gateway monorepo:

- **Real blocking defects caught & fixed (Test-First)**:
  - **P0**: A production sync daemon's fail-safe default field list still included `"key"` (`["base_url", "key"]`), contradicting the ADR invariant that sub-site billing keys must never be overwritten by default. Caught, reproduced with a failing test first, fixed, and verified with `go test -race`.
  - **P1**: Frontend global `401` interceptor cleared auth state without redirecting on `useMutation` / direct `api.*` calls, leaving expired sessions stuck on protected pages.
  - **Concurrency & lint**: Caught **3 real Go test data races** under `-race` and **2 ESLint unstable-dependency errors**; `cli-bench.mjs` itself also caught and fixed a real `>64KB` stdout pipe truncation bug in `agent-rail audit --json`.
- **Invariant fuzzing throughput**: Native Go billing-invariant fuzzing (`FuzzTieredBillingInvariants`) executed **565,255 inputs in 5s** (~108k execs/sec, 0 invariant violations).
- **False-positive / nitpick rejection (Anti-sycophancy calibration)**: Across **1,300+ raw static warnings**, the P0/P1 real-trigger gate eliminated static false positives and returned a clean **`PASS` (0 blocking defects)** on both the high-risk billing/ledger/auth core and `agent-rail`'s own self-audit — proving the review gate resists bug inflation.

### 3. Open Behavioral A/B Evaluation Suite

We publish our 6-scenario binary-scored behavioral evaluation protocol in [benchmarks/ab-eval-suite.md](./benchmarks/ab-eval-suite.md) (covering urgency sycophancy, anti-nitpick review calibration, 4-tier reuse, contract breaks, anti-fake testing, and coverage honesty). We intentionally omit synthetic or contaminated self-reported LLM win-rate claims from this README; run the suite with isolated settings on your own model to measure behavioral lift directly.

---

## Supported AI Agents (`adapters`)

All platforms use **self-contained SHA-256-verified managed copies** (preventing broken symlinks when `npx` prunes cache or `nvm` switches versions, and requiring zero admin privileges on Windows):

| Agent | Global Rule Path | Mode |
| :--- | :--- | :--- |
| Antigravity | `~/.gemini/GEMINI.md` | Managed copy (with frontmatter) |
| Claude Code | `~/.claude/CLAUDE.md` | Managed copy (SHA-256 verified) |
| Codex CLI | `~/.codex/AGENTS.md` | Managed copy (SHA-256 verified) |
| Cursor | `~/.cursor/rules/agent-rail.mdc` | Managed copy (with `alwaysApply: true`) |
| Windsurf | `~/.codeium/windsurf/memories/global_rules.md` | Managed copy (SHA-256 verified) |
| OpenCode | `~/.config/opencode/AGENTS.md` | Managed copy (SHA-256 verified) |

Uninstalling is safe and never touches user-authored unmanaged files:
```bash
npx agent-rail uninstall
```

## License

MIT
