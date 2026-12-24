# DSH Native Orchestrator

[![npm version](https://img.shields.io/npm/v/dsh-native-orchestrator)](https://www.npmjs.com/package/dsh-native-orchestrator)

DeepSeek Harness 的原生双模型编排插件：在**同一个会话、同一份上下文**中，让 Planner 负责规划与验收，Executor 负责执行。不是子代理调度，也不依赖 Antigravity 或额外 API 服务。

## 工作流程

```mermaid
flowchart LR
    U["用户"] --> P["Planner · 规划"]
    P -->|"交接：计划与验收条件"| E["Executor · 执行"]
    E -->|"阶段完成 / 失败 / 自动复核"| R["Planner · 核验与重规划"]
    R -->|"需要返修"| E
    R -->|"验收通过"| D["完成"]
```

- **同会话切换**：两种模型共享 DSH 对话历史，可分别配置 provider、model 与 effort。
- **职责隔离**：Planner 默认只读，Executor 才执行变更；支持中途重规划及周期复核。
- **验收约束**：验收指标、候选上限、豁免与未决事项跨交接保留，复核要求独立查看证据。
- **稳定运行**：保留交接记录，支持压缩失败暂停、重启恢复、手动换模型暂停以及用户插话回到 Planner。

## 安装

要求 **DSH `^0.3.0-rc.4`、Node.js ≥20**。这是 DSH bundle，不是独立 CLI 或 MCP。

**从源码安装（当前开发版）**

```bash
git clone https://github.com/zsjs110110-cpu/dsh-native-orchestrator.git
cd dsh-native-orchestrator
npm ci
npm run build
```

在 DSH 中打开 **Plugins → Add plugin**，选择该目录；也可以让宿主 agent 使用 `plugin_manager` 的 `install_bundle` 加载同一绝对路径。安装会修改目标 profile。安装后建议新建会话。

**已发布版本**见 [npm](https://www.npmjs.com/package/dsh-native-orchestrator)。如果使用 npm 管理 DSH profile 的依赖，在目标 profile 目录安装 `npm install dsh-native-orchestrator`，并将包名追加至该 profile 的 `dsh.profile.bundles`，保留已有 bundle 后重新加载。

> 当前源码版本见 `package.json`；npm 徽章显示实际已发布版本。两者不一定相同。

## 使用

**界面**：在输入框的模型菜单中打开 **双模型编排 / Two-model orchestration**，分别选择 Planner 和 Executor（以及推理等级），点击「启用」。面板会显示角色、计划摘要、交接次数与暂停状态；点击「配置…」可以直接修改插件配置，保存或恢复默认会写入当前 profile 并重载插件。

**命令**：

```text
/orchestrator on planner=<provider>/<model>[@<effort>] executor=<provider>/<model>[@<effort>]
/orchestrator on      恢复已保存的模型配置
/orchestrator off     关闭编排，不改变当前模型
/orchestrator status  查看编排状态
/orchestrator config                     查看当前配置（JSON）
/orchestrator config set key=value ...   修改配置并重载插件
/orchestrator config reset               恢复 bundle 默认值并重载
```

启用后正常发送任务即可。Planner 使用 `orchestrator_handoff` 交接计划，Executor 使用 `orchestrator_replan` 交回控制权；默认执行结束后自动复核。新一轮用户消息从 Planner 开始。

## 配置

默认值位于 `cordis.patch.yml`：

| 参数 | 默认 | 作用 |
| --- | --- | --- |
| `autoReview` | `true` | Executor 结束后交给 Planner 复核 |
| `maxHandoffsPerTurn` | `6` | 每轮成功 handoff 上限 |
| `frictionThreshold` | `2` | 连续失败工具结果触发重规划 |
| `enforcePlannerReadOnly` | `true` | 强制 Planner 只读工具护栏 |
| `maxExecutorStepsPerHandoff` | `24` | 周期性复核；0 禁用 |
| `returnToPlannerOnUserMessage` | `true` | 用户插话时回到 Planner |
| `plannerAllowedTools` | `[]` | 额外审计过的只读工具名称 |

在面板点击「配置…」即可修改上表 7 项；也可以用 `/orchestrator config set ...`。配置变更经 DSH 的 `configEditor` 写回当前 profile（包内 `cordis.patch.yml` 只是默认值），保存后插件自动重载。未知工具默认拒绝；扩展白名单不能覆盖明确禁止的操作。

## 限制与验收状态

- Planner 护栏不是操作系统安全沙箱，不能替代 DSH 自身权限机制。
- 编排只作用于顶层会话；不同模型共享对话历史，**并不共享 KV cache**。额外的交接、复核与摘要会产生正常模型费用。
- 结构化退出码读取 DSH 持久化的 `job/registered` / `job/settled` 事件及其 `toolCall.callId` 关联（只接受 `status: completed` 且 `detail` 为 `exit code: N` 的结算结果），因此 live 与重放一致；没有 job 事件、格式不符或仅 `isError` 可用的工具仍按 `isError` 判定，不解析 stdout/stderr。
- 当前版本通过 111 项自动化测试（模拟 Host / DOM 等）。12 月 19 日的旧版主链路及 12 月 20 日的周期复核修复已真机验证；**0.2.1 的后续修复与 GUI 配置尚未重新真机验收**。

## 开发与文档

```bash
npm ci
npm run check    # 构建客户端并运行测试
```

| 资料 | 内容 |
| --- | --- |
| [更新记录](https://github.com/zsjs110110-cpu/dsh-native-orchestrator/blob/main/CHANGELOG.md) | 按版本整理的功能与修复 |
| [实现与技术参考](https://github.com/zsjs110110-cpu/dsh-native-orchestrator/blob/main/IMPLEMENTATION.md) | 工具参数、状态机、缓存、护栏和测试历史 |
| [设计](https://github.com/zsjs110110-cpu/dsh-native-orchestrator/blob/main/DESIGN.md) | 架构与设计背景 |
| [真机测试计划](https://github.com/zsjs110110-cpu/dsh-native-orchestrator/blob/main/TEST-PLAN.md) · [验收记录](https://github.com/zsjs110110-cpu/dsh-native-orchestrator/blob/main/ACCEPTANCE-20261219.md) | 真机测试与证据 |
| [发布指南](https://github.com/zsjs110110-cpu/dsh-native-orchestrator/blob/main/RELEASING.md) | GitHub Actions 与 npm Trusted Publishing |

## License

本仓库自有原创部分采用 [MIT + NO CLAUDE (MITNC-1.0)](LICENSE)，不是 OSI 认可的开源许可证。第三方依赖沿用各自许可证，既有副本已获得的 MIT 授权不受影响。
