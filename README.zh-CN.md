# agent-rail

**面向 AI 编程代理的跨平台、跨工具、全技术栈确定性护栏与 100% 覆盖率审计 CLI。**

零外部运行时依赖，原生支持 **macOS / Linux / Windows**，一键适配 **Antigravity、Claude Code、Codex CLI、Cursor、Windsurf、OpenCode**，并自动探测 **Go / TypeScript / Node / Python / Rust / Java 及多栈 Monorepo**。

[English README](./README.md)

---

## 为什么做 `agent-rail`？

AI 编程代理写代码很快，但缺少硬护栏时反复出现四类通病：
1. **大任务漏项**：做到一半提前宣称完成。
2. **小任务陷入局部补丁**：丢掉全局不变量，反复叠 `if` 补丁。
3. **爱造脆弱土轮子**：不复用项目已有代码、标准库或成熟生态。
4. **审查迎合硬找茬**：让它找问题时，哪怕代码没问题也硬凑风格偏好或人造边界，导致你分不清真没问题还是假没问题。

`agent-rail` 用**外部确定性护栏**替代冗长脆弱的口头 Prompt：
- **21 行紧凑工程宪法**（英文 653 词 / 中文 2,560 字）：内置 4 级复用漏斗、Spec-First 清单、2 轮熔断、Test-First 与高危不变量验证、**PASS 优先反凑数评审门禁**、单主干 Git 发布门禁，通过 SHA-256 校验的托管副本一键同步到 6 款 AI 工具。
- **全栈自适应项目初始化（`init` & `verify`）**：自动识别单栈或多栈 Monorepo，生成 `<80` 行 `AGENTS.md`、`agent-rail.json` 与 GitHub Actions CI。
- **100% 覆盖率审计（`audit`）**：强制校验 `Scanned + Excluded === Total` 并输出互斥分片（`partitionVerified=true`），支持递归已初始化的 Git Submodule（含子模块内未跟踪文件）、识别 UTF-16LE/BE BOM 源码、`Dockerfile.*` / 运维基建配置 / 无后缀 shebang 脚本，以及 `--include-tests` 纳入测试文件审计。
- **AST/SAST 漏洞与密钥扫描编排（`scan`）**：将 100% 文件覆盖账本与业内权威 AST/SAST 引擎（`semgrep`、`gitleaks`、`go vet`、`govulncheck`、`ruff`、`bandit`、`shellcheck`）统一编排，保持 0 运行时依赖；未安装的工具会显式报告为 `MISSING_TOOL`（附安装命令，支持 `--strict` CI 强拦截），绝不伪装成 `0 findings`。

---

## 快速开始

```bash
# 1. 自动探测本机已安装的 AI 工具，备份旧规则并同步全局工程宪法（支持中英文）
npx agent-rail install --lang zh

# 2. 查看所有 AI 工具的接入状态（支持 --json）
npx agent-rail status

# 3. 进入任意技术栈项目，自动生成 <80 行 AGENTS.md + agent-rail.json + GitHub CI 门禁
cd /path/to/any-project
npx agent-rail init

# 4. 本地一键运行确定性护栏（自动识别单栈或多栈）
npx agent-rail verify
npx agent-rail verify --quick

# 5. 输出数学可验证的 100% 文件覆盖率扫描清单与互斥分片
npx agent-rail audit
npx agent-rail audit --json

# 6. 运行 100% 覆盖账本 + AST/SAST 与密钥扫描（缺失工具显式标为 MISSING_TOOL）
npx agent-rail scan
npx agent-rail scan --strict --json
```

---

## 基准测试与真实工程验证

所有 CLI 性能基准均可在本机直接复现：`npm run bench`（脚本见 [benchmarks/cli-bench.mjs](./benchmarks/cli-bench.mjs)，原始实测 JSON 见 [benchmarks/cli-results.json](./benchmarks/cli-results.json)）。

### 1. CLI 性能、覆盖率与上下文开销

实测环境：**Apple M4（10 核），macOS arm64，Node.js v22.23.2**（1 次预热后取 5 次中位数）：

| 仓库规模 | 总文件数 | 已扫描 + 排除 | 代码行数 (LOC) | 互斥分片数 | `audit --json` 中位耗时 | `detect` 中位耗时 | 数学覆盖校验 |
| :--- | ---: | :--- | ---: | ---: | ---: | ---: | :--- |
| `agent-rail`（自测，Node ESM） | 18 | `8 + 10 = 18` | 1,562 | 1 | **79.7 ms** | **0.2 ms** | `true` |
| 可复现多栈测试仓（Go + TS + Py） | 1,000 | `810 + 190 = 1000` | 94,200 | 27 | **84.2 ms** | **0.6 ms** | `true` |
| 真实生产多栈仓（`ArkAPI`，Go + TS/TSX + Py） | 2,229 | `1704 + 525 = 2229` | 320,412 | 57 | **127.2 ms** | **1.5 ms** | `true` |

- **运行时依赖**：`0`（纯 Node.js 标准库）。
- **6 款 AI 工具全量同步**（隔离 `HOME` 实测）：`install --all` 中位数 **36.6 ms**，`status --json` 中位数 **34.1 ms**。
- **上下文窗口占用**：`core/CONSTITUTION.md` 仅 **21 行 / 653 词 / 4,784 字节**（约 850 tokens，不到 200k 窗口的 0.5%）。

### 2. 真实 32 万行生产仓库审计实证

将该套宪法与确定性验证闭环直接用于真实线上 2,229 文件 / 320,412 LOC 的 Go + TypeScript API 网关项目（`ArkAPI`）：
- **真实阻塞缺陷检出（Test-First 闭环修复）**：
  - **P0**：抓出生产渠道同步进程缺省字段仍含 `"key"`（`["base_url", "key"]`），与 ADR「分账子 Key 永不默认覆盖」不变量直接冲突；先写红灯测试复现再修复并过 `-race`。
  - **P1**：抓出前端 `useMutation` / 直调 `api.*` 遇到 `401` 时仅清状态不跳登录页的闭环缺口。
  - **并发与静态门禁**：`-race` 抓出 3 处 Go 测试竞态、`eslint` 抓出 2 处不稳定依赖报错；`cli-bench.mjs` 自身也在大仓压测中抓出并修复了 `agent-rail audit --json` 超过 64KB 管道截断的真实 Bug。
- **高危不变量 Fuzz 吞吐**：Go 原生计费不变量 Fuzz（`FuzzTieredBillingInvariants`）5 秒实跑 **565,255 次**（~108k execs/s，0 违背）。
- **反迎合 / 降噪校准**：面对静态扫描器输出的 **1,300+ 条原始告警**，P0/P1 真实触发路径双门槛成功剔除静态误报，对高危计费/账本/鉴权内核与 `agent-rail` 自身自审均直接给出带实测证据的 **`PASS`（0 阻塞缺陷）**，未硬凑噪音。

### 3. 开源行为 A/B 评测集

仓库内置 6 场景二值评分行为评测协议 [benchmarks/ab-eval-suite.md](./benchmarks/ab-eval-suite.md)（覆盖紧急催单迎合、评审反凑数、4 级复用漏斗、单侧契约破坏、假测试识别、覆盖率诚实度）。本 README **刻意不放任何自造或受污染的 LLM 胜率榜单**，欢迎在完全隔离配置下用自己的模型直接复现对比。

---

## 支持的 AI 工具（全平台自包含 SHA-256 托管副本）

| AI 工具 | 全局规则路径 | 同步模式 |
| :--- | :--- | :--- |
| Antigravity | `~/.gemini/GEMINI.md` | 托管副本（带 frontmatter） |
| Claude Code | `~/.claude/CLAUDE.md` | 托管副本（SHA-256 校验） |
| Codex CLI | `~/.codex/AGENTS.md` | 托管副本（SHA-256 校验） |
| Cursor | `~/.cursor/rules/agent-rail.mdc` | 托管副本（`alwaysApply: true`） |
| Windsurf | `~/.codeium/windsurf/memories/global_rules.md` | 托管副本（SHA-256 校验） |
| OpenCode | `~/.config/opencode/AGENTS.md` | 托管副本（SHA-256 校验） |

卸载安全，绝不删除用户自写未托管文件：`npx agent-rail uninstall`。

## License

MIT
