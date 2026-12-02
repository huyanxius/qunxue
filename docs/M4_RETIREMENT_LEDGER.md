# 旧 M4 理论判断退役台账

本页只记录原架构审计 FE-15 和 [R43c 计划](https://github.com/huyanxius/qunxue/blob/6b5378e904f1e46fef03851644ff28bd548a7f1c/docs/plans/2026-11-29-full-refactor.md#r43c) 所指的旧独立实现。原审计在 `d3d26d40` 已区分不可达旧界面与仍作为兼容入口的 `/match`，要求先复核消费者再删。以下复核固定于正式主干 `8e50761e340615c7b32bd12e4edc81714e13a212`。本页不变更产品、权限、接口或发布策略。

## 归属和处置

| 范围 | 维护与复核角色 | 已证消费者与处置 |
| --- | --- | --- |
| 旧 `M4TheoryJudgmentRoute`、`m4-theory-judgment/` 界面、适配器、样式、专属测试 | 研究工作区前端维护者 | **已退役。** [#576](https://github.com/huyanxius/qunxue/pull/576) 删除 9 个私有文件和 4 条专属规则豁免。合入前内部代码本身仍可运行，但主要入口、外部于该组的源码/测试/类型导入均未消费它。现行存续实现由 `ResearchProjectWorkspacePage` 嵌入 `ResearchDocumentWorkbench` 提供；不能把现用的模式、数据和模型因名字含 M4 一并删去。 |
| 旧研究页面 URL（下表四条） | Web 路由与研究导航 API 的维护者共同复核 | **保留。** 服务器仍产生旧阶段恢复路径；应用保护路由负责登录后恢复和规范化，保留 query/hash。旧书签、其他站外调用量未知，不作为零使用。 |
| 匹配/决定/理论方案 HTTP 与生成 SDK（下方 12 项） | 理论匹配后端与 API 契约维护者；若提议变更，由发布维护者核对外部消费者证据 | **保留当前契约。** 当前工作台直接使用其中 6 项；另外 5 项已有服务端实现但在现行 Web 未找到调用，1 项是 501 占位。生成 SDK 提供契约，不是业务调用或生产流量证明。 |
| 含 M4 的历史数据库迁移与已存匹配、决定、批准方案 | 数据迁移与理论匹配维护者 | **保留。** 依然是迁移历史或现用研究数据，不属于独立页面退役。已正式标记 410 的旧框架 API 由 [架构文档的独立台账](./ARCHITECTURE.md#退役的框架-api) 管理，不混算。 |

### 兼容地址（保留）

下表以 `/research/:task_id/` 为前缀；[导航服务](../backend/src/qunxue_api/api/routes/research_tasks.py) 仍为工作流生成它们，[App](../frontend/src/app/App.tsx) 和 [地址转换](../frontend/src/app/research-workspace/researchProjectWorkspaceModel.ts) 保持保护与等价目的地。

| 旧后缀 | 现行目的地后缀 |
| --- | --- |
| `phenomenon` | `workspace/map` |
| `match` | `workspace/theory` |
| `framework` | `workspace/writing` |
| `method` | `workspace/method` |

### HTTP 合约（保留）

以 `/api/` 为前缀，共 12 个 method＋path；[FastAPI 匹配路由](../backend/src/qunxue_api/api/routes/matching.py)、[OpenAPI](../backend/openapi.json) 和 [生成 SDK](../frontend/src/api/generated/sdk.gen.ts) 一致，12 项均未标退役。下面简写匹配、决定集、任务、方案的路径参数为 `{run}`、`{decision}`、`{task}`、`{plan}`。

| 分类 | 操作 |
| --- | --- |
| 现行工作台直接调用（6） | POST `research-tasks/{task}/match-runs`；GET `match-runs/{run}`；POST `match-runs/{run}/partial-completion-acknowledgements`；GET、POST `match-runs/{run}/decisions`；POST `decision-sets/{decision}/confirm`。 |
| 有服务端实现，未找到现行 Web 业务调用（5） | GET `match-runs/{run}/candidates`；POST `match-runs/{run}/candidates/{candidate_id}/retry`；GET、PUT `match-runs/{run}/decision-draft`；GET `theory-plans/{plan}`。 |
| 占位（1） | POST `match-runs/{run}/defer` 到达 handler 后返回 501。没有现行 Web 调用；是否继续保留占位，由契约维护者在后续独立议题决定，不按「空闲」直接删除。 |

## 证据、删除门槛与回退

- **已完成的退役验证：** #576 的 Knip 与 TS 依赖核对、真实 Chromium/FastAPI 的旧链接/登录回跳/非本人访问、定向路由检查 33/33；删除 `/match` 的负对照会失败。#576 的 53 个生产构建产物逐字节不变。再次按 TS AST 核对，#576 前后应用可达文件集合完全相同（352），当前 490 个 TS/JS 源/测试文件中原 9 个文件和外部引用均为 0；现行转换函数复跑四个别名均保留编码任务 ID、query 和 hash。以上是仓内与隔离测试证据，未收集真实外部流量。
- **若将来提议缩减兼容面：** 先由两层导航所有者确认服务器不再产生目标旧 URL，迁移已知深链接、预览及外部入口，并冻结替代地址的身份、历史和定位行为。API 变更须盘清每个接口的消费者和替代、同步 OpenAPI/客户端，履行正式弃用约定。由发布维护者在约定窗口核对按路径模板聚合的兼容访问次数、替代成功率和异常率；没有授权日志、没有观测或没有已知清单都记作「未知」。不采集路径中的项目 ID 或研究内容。不因 Knip、一个仓内 grep 或空白图表删除。
- **回退检查：** 本页可单独撤回，不复活旧 UI。未来迁移/弃用是独立变更；发布和回退都要验证 4 个旧链接（保持定位及原鉴权）、当前理论匹配→决定→确认→文稿主链，以及 12 项中受影响操作的状态、响应与 SDK。一旦出现未迁移消费者，恢复稳定别名或服务兼容层并补登记，不将现行用户导回已退役实现。
