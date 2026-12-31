# agent-rail

**面向 AI 编程代理的跨平台、跨工具、全技术栈确定性护栏与 100% 覆盖率审计 CLI。**

零外部运行时依赖，原生支持 **macOS / Linux / Windows**，一键适配 **Antigravity、Claude Code、Codex CLI、Cursor、Windsurf、OpenCode**，并自动探测 **Go / TypeScript / Node / Python / Rust / Java 及多栈 Monorepo**。

[English README](./README.md)

---

## 快速开始

```bash
# 1. 自动探测本机已安装的 AI 工具，备份旧规则并同步全局工程宪法（支持中英文）
npx agent-rail install --lang=zh

# 2. 查看所有 AI 工具的接入状态
npx agent-rail status

# 3. 进入任意技术栈项目，自动生成 <80 行 AGENTS.md + agent-rail.json + GitHub CI 门禁
cd /path/to/any-project
npx agent-rail init

# 4. 本地一键运行确定性护栏（自动识别单栈或多栈）
npx agent-rail verify
npx agent-rail verify --quick

# 5. 输出数学可验证的 100% 文件覆盖率扫描清单与互斥分片
npx agent-rail audit
```

## 核心理念
- **少写长 Prompt 叮嘱，多建确定性护栏**：用强类型、Test-First、Fuzz/不变量测试、CI 门禁与 100% 覆盖率台账替代口头约束。
- **4 级选型漏斗**：`项目已有 → 语言/平台原生 → 业内成熟生态（先查最新文档）→ 自研最后手段`，杜绝 AI 手搓脆弱土轮子。
- **2 轮熔断与上下文卫生**：局部补丁 2 轮未根治立刻丢弃补丁切架构解重做；阶段收口及时重置上下文。

## License
MIT
