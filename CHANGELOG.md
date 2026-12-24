# 更新记录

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
