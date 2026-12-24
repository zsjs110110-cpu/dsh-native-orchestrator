# 更新记录

## 0.2.1 — 2026-12-24

修复真实会话反馈，并为插件面板增加直接修改配置的入口。

### 新增

- 模型菜单的编排面板新增「配置…」：可修改 7 个配置项、保存或恢复默认值；保存经 DSH `configEditor` 写回当前 profile 并重载插件。
- 新增 `/orchestrator config [show|set key=value ...|reset]`，返回完整配置 JSON；`src/config.js` 导出 Standard Schema `Config`。
- 通过 DSH `job/registered` 与 `job/settled` 事件读取结构化退出码与 jobId，实时与重放一致；`stateVersion` 升至 8。

### 修复

- 预算耗尽时不再暗示会自动进入下一回合；Planner 在预算耗尽后获准使用 `create_goal`，`update_goal` 始终可用，拒绝文案改为报告未决项或创建目标。
- 预算耗尽且未进入复核时，`turn/start` 保留锁定验收条件、候选上限、豁免与最后证据，即使 `open_items` 为空。
- 结构化退出码现在可按 job 生命周期生效，支持 `allowed_exit_codes` 与按 jobId 去重；无 job 事件时仍按 `isError` 判定。
- 改进 Planner 只读护栏对 PowerShell 拒绝的提示；复核要求新的只读抽查，并提醒不要重复 Executor 已给出的完整最终答复。

### 验证与兼容性

- 111 项自动化测试通过，客户端构建通过。
- 本次改动仅经模拟 Host、jsdom 与旧日志离线重放验证；未重装 profile，未重新进行真机验收。DSH 要求仍为 `^0.3.0-rc.4`。

## 0.2.0-rc.1 — 测试版（2026-12-24）

此版本面向 npm 的 `next` 渠道，保留 `0.2.0` 正式版本号。本版重点是 PR #4 的跨交接验收增强，以及发布与文档整理。

### 新增（PR #4）

- 验收指标锁定、候选上限、显式豁免、跨交接未决事项与阶段门。
- Planner 独立证据核验，避免直接接受 Executor 的验收结论。
- 结构化退出码分类、允许预期非零退出码，并按 job 标识去重（需 Host 同时提供 live 与 durable 字段）。

### 修复和维护

- 修复 skip_review 的 prior-handoff 与 clear_open_items 绕过。
- GitHub Actions 标签发布流程、包内容校验与 npm Trusted Publishing 支持。
- 精简 README，将实现细节、历史修复和测试范围移入技术参考。

### 验证与兼容性

- 100 项自动化测试通过（模拟 Host 与 DOM 等）。此前 12 月 20 日周期复核修复已在真实 DSH 会话复测。
- PR #2、#4 的后续改动未重新进行完整真机验收。DSH 0.3.0-rc.4 缺少可重放的退出码/job 字段，按 isError 降级。
- projection stateVersion 7 会重算旧检查点；依赖与宿主版本要求不变。

详见 [实现参考](IMPLEMENTATION.md) 和 [验收记录](ACCEPTANCE-20261219.md)。

## 0.1.0 — 2026-12-21

首次 npm 发布：同会话双模型 Planner/Executor 切换、模型菜单 GUI、交接、复核和恢复。12 月 19 日真机验收针对压平前的代码快照，见 [验收记录](ACCEPTANCE-20261219.md)；历史缓存优化、周期复核等详细修复见 [实现参考](IMPLEMENTATION.md)。
