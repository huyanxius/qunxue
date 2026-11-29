# 群学致知全量重构计划

按《群学致知 · 生产架构只读审计》第 11 节和证据包 `report/pr-plan.json` 整理，审计代码基线为 `d3d26d4`。原计划共 5 个阶段、76 项，覆盖前端、后端、AI 运行与证据、数据迁移、安全和工程交付。原任务和后续实施状态分开记录。

## 阶段与当前安排

| 阶段 | 原计划 | 项数 | 执行记录 |
| --- | --- | ---: | --- |
| 1 | 先立规矩、止血 | 26 | 24 项已合并，R13、R17 暂缓 |
| 2 | 统一边界与可观测的交付 | 11 | 下一批先做 R27、R28 |
| 3 | 事务、任务与存储协议 | 13 | 保留原计划 |
| 4 | 按领域提取与前端收敛 | 20 | 保留原计划 |
| 5 | 证据质量与持续验收 | 6 | 保留原计划 |

第一阶段按已发生的问题收窄了实施范围。R13、R17 暂缓；R21、R22a、R22b、R23a、R23b 实际合为 [R21+（#513）](https://github.com/huyanxius/qunxue/pull/513)，下文仍保留各自原编号。另有 [#481](https://github.com/huyanxius/qunxue/pull/481) 固化行为、首包和冷库查询基线，不占这 26 项。各项的第一阶段状态来自收尾台账。

当前要做的前端工作见[主题与材料工作台试接计划](./2026-11-29-frontend-refactor.md)。其余条目在这里完整保留，不等于现在一起开工。

原计划按编号拆分交付，后缀 a/b/c/d 表示同组拆开的子项；依赖写不带后缀的编号时，指该组所需子项。阶段是验收顺序，互不依赖的工作可独立推进。每项下的验收、发布与回退都是原审计建议；如与第一阶段实际范围不同，以已记录的实施结果为准。

## 阶段 1：先立规矩、止血（26 项）

### R01

契约/测试/生成器与检查脚本纳入 CI scope；规则变更和未知路径完整检查

- 对应问题：EN-01
- 依赖：无
- 验收：scope 参数表测试；make check-contract；生成物单改应失败
- 发布与回退：CI 独立发布；可 revert 配置，但合并前必须恢复等价门禁
- 第一阶段进度：已合并，[#478](https://github.com/huyanxius/qunxue/issues/478) / [#479](https://github.com/huyanxius/qunxue/pull/479)

### R02

更新实际架构/退役入口与唯一合并政策；配套 main ruleset 作为可审计配置步骤

- 对应问题：BE-13、EN-02
- 依赖：R01
- 验收：GitHub ruleset API 断言；模块矩阵生成检查
- 发布与回退：文档 PR 可独立回退；平台保护单独核验，保留作者自合并
- 第一阶段进度：已合并，[#492](https://github.com/huyanxius/qunxue/issues/492) / [#493](https://github.com/huyanxius/qunxue/pull/493)

### R03

记录既有边界债务；checker 补 CSS 解析、DTO 函数签名和未定义 var

- 对应问题：FE-04、FE-05、FE-08
- 依赖：R01
- 验收：TS AST/PostCSS 自测必须包含当前绕过样例
- 发布与回退：仅规则可独立发；既有债务先 baseline，不要求同 PR 全修
- 第一阶段进度：已合并，[#494](https://github.com/huyanxius/qunxue/issues/494) / [#497](https://github.com/huyanxius/qunxue/pull/497)

### R04

身份变化取消旧请求、清私人缓存；query key 加 owner/generation

- 对应问题：FE-01
- 依赖：R01
- 验收：QueryObserver+Vitest；A→退出→B慢响应/旧请求晚到
- 发布与回退：无 schema，可单独发；安全回退是临时禁止账户切换或热修，不恢复泄漏
- 第一阶段进度：已合并，[#482](https://github.com/huyanxius/qunxue/issues/482) / [#484](https://github.com/huyanxius/qunxue/pull/484)

### R05

统一材料 processing policy，覆盖分析派生文本与 context 出口

- 对应问题：AS-01
- 依赖：R01
- 验收：策略组合+人工标注→限制→Agent集成测试；MockTransport 捕获上下文
- 发布与回退：现有字段先修政策；可按能力关外发回退，不能回退成默认放行
- 第一阶段进度：已合并，[#483](https://github.com/huyanxius/qunxue/issues/483) / [#488](https://github.com/huyanxius/qunxue/pull/488)

### R06

网页读取统一受限出口，地址规范化、DNS绑定、重定向复核

- 对应问题：AS-02
- 依赖：R01
- 验收：fake resolver/transport：数字IP、IPv6、DNS变化/重定向
- 发布与回退：无业务 schema；无法满足政策时关闭网页读取，保留检索
- 第一阶段进度：已合并，[#485](https://github.com/huyanxius/qunxue/issues/485) / [#486](https://github.com/huyanxius/qunxue/pull/486)

### R07a

移除模型自报确认能力，仅提案/返回用户待处理状态

- 归组：`R07`
- 上下文：模型仅提案；纠正来源verified误升级，未通过硬校验的正式产物保留草稿
- 对应问题：AS-03、AS-09
- 依赖：R01
- 验收：模型伪造确认不得改正式方案；retrieved/read不得升级verified
- 发布与回退：两项独立发；保留真实用户确认；回退为关闭正式发布，不恢复假确认/假核验
- 第一阶段进度：已合并，[#487](https://github.com/huyanxius/qunxue/issues/487) / [#489](https://github.com/huyanxius/qunxue/pull/489) · [#510](https://github.com/huyanxius/qunxue/issues/510) / [#512](https://github.com/huyanxius/qunxue/pull/512)

### R07b

纠正来源verified误升级；未通过硬校验的正式产物保持草稿

- 归组：`R07`
- 上下文：模型仅提案；纠正来源verified误升级，未通过硬校验的正式产物保留草稿
- 对应问题：AS-03、AS-09
- 依赖：R01
- 验收：模型伪造确认不得改正式方案；retrieved/read不得升级verified
- 发布与回退：两项独立发；保留真实用户确认；回退为关闭正式发布，不恢复假确认/假核验
- 第一阶段进度：已合并，[#498](https://github.com/huyanxius/qunxue/issues/498) / [#499](https://github.com/huyanxius/qunxue/pull/499)

### R08

分析确认用例统一 UoW；子操作不提交父 session

- 对应问题：BE-01
- 依赖：R01
- 验收：真 SQLite 第N次写故障后全状态回滚；幂等 claim 同事务
- 发布与回退：无 schema 独立发；对已污染数据先只读识别，修复另 PR
- 第一阶段进度：已合并，[#490](https://github.com/huyanxius/qunxue/issues/490) / [#491](https://github.com/huyanxius/qunxue/pull/491)

### R09

材料 executor/recovery/shutdown 迁入真实 lifespan

- 对应问题：BE-02
- 依赖：R01
- 验收：真实 create_app 生命周期，不只直接调用钩子
- 发布与回退：保留现有表；单独发；关闭时排空或留下可恢复 lease
- 第一阶段进度：已合并，[#495](https://github.com/huyanxius/qunxue/issues/495) / [#496](https://github.com/huyanxius/qunxue/pull/496)

### R10

在现有材料 job 表上增加周期 claim、租约到期重扫与有界重试

- 对应问题：BE-02
- 依赖：R09
- 验收：子进程 kill/restart、未过期→过期、fencing；pytest
- 发布与回退：单独发；停新领取再回退，旧任务可继续读取
- 第一阶段进度：已合并，[#500](https://github.com/huyanxius/qunxue/issues/500) / [#501](https://github.com/huyanxius/qunxue/pull/501)

### R11

明确 operator-funded operation scope，修三项必需 billing 装配

- 对应问题：AS-04
- 依赖：R01
- 验收：真实 bootstrap + 三个真实 adapter + MockTransport，HTTP应可达
- 发布与回退：保留免费用户策略；不满足前置时禁用对应 capability
- 第一阶段进度：已合并，[#503](https://github.com/huyanxius/qunxue/issues/503) / [#505](https://github.com/huyanxius/qunxue/pull/505)

### R12

主运行接已有账本：operator 日预算、用户/能力额度与成本记录

- 对应问题：AS-05
- 依赖：R11
- 验收：并发 reservation/settlement、零用户余额仍合规免费、预算耗尽测试
- 发布与回退：配置准入独立发；兼容旧已完成记录；回退为停新付费调用
- 第一阶段进度：已合并，[#506](https://github.com/huyanxius/qunxue/issues/506) / [#509](https://github.com/huyanxius/qunxue/pull/509)

### R13

Agent 执行改有界 executor 与队列，明确慢消费者/取消语义

- 对应问题：BE-04
- 依赖：R01；可与R11/R12并行
- 验收：受控阻塞/慢读/断连；线程与队列上界断言
- 发布与回退：不改流事件契约；保守并发开关回退，停止新领取
- 第一阶段进度：暂缓。按当时用户量属防御性改造，留待有实际需要时再评估。

### R14

一次性管理员引导与运行账户路由分离；独立可轮换签名 key

- 对应问题：AS-06
- 依赖：R01
- 验收：初始化→去引导凭据→重启；25 handlers与签名过渡测试
- 发布与回退：先兼容旧 key 验证并发行新 key；再移除引导依赖；不可直接令存量凭证失效
- 第一阶段进度：已合并，[#514](https://github.com/huyanxius/qunxue/issues/514) / [#516](https://github.com/huyanxius/qunxue/pull/516)

### R15

复用 rate gates 到登录/注册发信；生产 Cookie 组合 preflight

- 对应问题：AS-07、AS-13
- 依赖：R01
- 验收：fake-clock/IP/多邮箱/多key；Set-Cookie 与 SameSite组合
- 发布与回退：不改业务数据；限流阈值可配置回退，安全默认保持
- 第一阶段进度：已合并，[#515](https://github.com/huyanxius/qunxue/issues/515) / [#518](https://github.com/huyanxius/qunxue/pull/518)

### R16

统一解析预算，消除 QDPX 重复整包读取；各格式早拒绝超预算

- 对应问题：AS-08
- 依赖：R01
- 验收：小合成ZIP/页/块预算；拒绝发生在全量read前
- 发布与回退：端点兼容；预算保守调优，不能关闭所有上限回退
- 第一阶段进度：已合并，[#507](https://github.com/huyanxius/qunxue/issues/507) / [#508](https://github.com/huyanxius/qunxue/pull/508)

### R17

高风险解析在受限子进程；async入口使用受限执行单元或已恢复job

- 对应问题：BE-05、AS-08
- 依赖：R10,R16
- 验收：慢parser屏障下health/SSE可响应；超时杀子进程、容量上限
- 发布与回退：能力逐入口切换；异常回退为排队/拒绝，不在event loop重跑
- 第一阶段进度：暂缓。按当时用户量属防御性改造，留待有实际需要时再评估。

### R18

移除匹配全局慢锁；短事务 CAS 领取，网络调用在锁外

- 对应问题：BE-03
- 依赖：R08
- 验收：慢judge不阻塞另一task/GET；同task只能一胜
- 发布与回退：现有字段可先短锁/CAS；并发开关单独回退
- 第一阶段进度：已合并，[#517](https://github.com/huyanxius/qunxue/issues/517) / [#519](https://github.com/huyanxius/qunxue/pull/519)

### R19

先修材料轮询重入、错误清空与取消；不全量迁 Query

- 对应问题：FE-07
- 依赖：R01
- 验收：fake timers+deferred promises；乱序/单in-flight/失败非空态
- 发布与回退：无协议变化独立发；保持最后成功值
- 第一阶段进度：已合并，[#520](https://github.com/huyanxius/qunxue/issues/520) / [#521](https://github.com/huyanxius/qunxue/pull/521)

### R20

供应链门禁与到期例外清单，保留 Dependabot

- 对应问题：EN-04
- 依赖：R01
- 验收：npm audit --omit=dev、pip-audit、OSV兼容数据；锁哈希
- 发布与回退：检查独立发；例外可审计，禁止全局忽略 high
- 第一阶段进度：已合并，[#502](https://github.com/huyanxius/qunxue/issues/502) / [#504](https://github.com/huyanxius/qunxue/pull/504)

### R21

分别更新 Tiptap/ProseMirror 兼容修复版本

- 对应问题：EN-04
- 依赖：R20
- 验收：编辑/粘贴/Markdown/导出行为测试与bundle比较
- 发布与回退：单领域依赖 PR；锁文件可回退但保留危险输入限制
- 第一阶段进度：已合并，[#511](https://github.com/huyanxius/qunxue/issues/511) / [#513](https://github.com/huyanxius/qunxue/pull/513)

### R22a

更新 pypdf 兼容修复版本

- 归组：`R22`
- 上下文：更新 pypdf 与证书/HTTP 传输修复版本
- 对应问题：EN-04、AS-08
- 依赖：R20
- 验收：最小PDF解析/坏页树拒绝；SDK MockTransport/TLS配置
- 发布与回退：每个不相关依赖族各独立 PR；保留解析预算
- 第一阶段进度：已合并，[#511](https://github.com/huyanxius/qunxue/issues/511) / [#513](https://github.com/huyanxius/qunxue/pull/513)

### R22b

更新证书/HTTP传输依赖的兼容修复版本

- 归组：`R22`
- 上下文：更新 pypdf 与证书/HTTP 传输修复版本
- 对应问题：EN-04、AS-08
- 依赖：R20
- 验收：最小PDF解析/坏页树拒绝；SDK MockTransport/TLS配置
- 发布与回退：每个不相关依赖族各独立 PR；保留解析预算
- 第一阶段进度：已合并，[#511](https://github.com/huyanxius/qunxue/issues/511) / [#513](https://github.com/huyanxius/qunxue/pull/513)

### R23a

更新 Pydantic AI 兼容补丁

- 归组：`R23`
- 上下文：更新 Pydantic AI 兼容补丁并修 js-yaml override（分别两个 PR）
- 对应问题：EN-04、AS-10
- 依赖：R11,R20
- 验收：provider request/stream/cancel/usage contract；audit
- 发布与回退：两个独立锁文件PR；SDK不升级major；不可跨项绑回滚
- 第一阶段进度：已合并，[#511](https://github.com/huyanxius/qunxue/issues/511) / [#513](https://github.com/huyanxius/qunxue/pull/513)

### R23b

修 js-yaml override 并更新兼容版本

- 归组：`R23`
- 上下文：更新 Pydantic AI 兼容补丁并修 js-yaml override（分别两个 PR）
- 对应问题：EN-04、AS-10
- 依赖：R20；不依赖模型装配
- 验收：provider request/stream/cancel/usage contract；audit
- 发布与回退：两个独立锁文件PR；SDK不升级major；不可跨项绑回滚
- 第一阶段进度：已合并，[#511](https://github.com/huyanxius/qunxue/issues/511) / [#513](https://github.com/huyanxius/qunxue/pull/513)

## 阶段 2：统一边界与可观测的交付（11 项）

### R24

公共错误 code/envelope 与 request ID 贯通，保留必要 headers

- 对应问题：BE-11、EN-03
- 依赖：R01,R08
- 验收：真实错误响应按OpenAPI验证；Retry-After与脱敏测试
- 发布与回退：先兼容已有code；API/前端契约同步，逐入口迁移

### R25

统一 transport；Agent非流CRUD使用SDK，流连接共享401/Abort/deadline

- 对应问题：FE-06
- 依赖：R04,R24
- 验收：Vitest/MSW：401/403/429/abort/idle/重连终态
- 发布与回退：保留SSE协议、重放/幂等；adapter可单独切换

### R26

抽 typed AppResources、factories；生产必需依赖显式构造

- 对应问题：BE-10
- 依赖：R09,R11,R24
- 验收：Pyright+真实create_app/lifespan wiring；禁止signature猜替身
- 发布与回退：每个资源族一个行为保持PR；可逐项回退，无schema

### R27

提取 qx 共享控件 CSS 到 ui，修未定义 token 与 alias 单向关系

- 对应问题：FE-04、FE-08
- 依赖：R03
- 验收：CSS边界/PostCSS var图；light/dark 页面截图
- 发布与回退：保持映射的样式PR可单独发；同步回退对应imports
- 接续：[前端主题与材料工作台试接计划](./2026-11-29-frontend-refactor.md)。

### R28

ui 固定SHA主题试接：Button/Input/ConfirmDialog/Tabs，一个真实流程

- 对应问题：FE-08、FE-09
- 依赖：R27
- 验收：peer/build、Tailwind reset/portal/焦点返回/axe/对比度
- 发布与回退：使用src/ui facade；单流程保留旧实现回退，不复制整库
- 接续：[前端主题与材料工作台试接计划](./2026-11-29-frontend-refactor.md)。

### R29a

导出能力动态加载

- 归组：`R29`
- 上下文：导出库在执行导出时加载；随后分别 lazy 文稿/图谱/教学路由
- 对应问题：FE-02
- 依赖：R27；路由依赖清单
- 验收：Vite静态闭包预算；路由smoke与CSS截图
- 发布与回退：导出与各路由分别独立PR；回退import即可，资源hash可缓存

### R29b

文稿路由按需加载

- 归组：`R29`
- 上下文：导出库在执行导出时加载；随后分别 lazy 文稿/图谱/教学路由
- 对应问题：FE-02
- 依赖：R27；路由依赖清单
- 验收：Vite静态闭包预算；路由smoke与CSS截图
- 发布与回退：导出与各路由分别独立PR；回退import即可，资源hash可缓存

### R29c

图谱路由按需加载

- 归组：`R29`
- 上下文：导出库在执行导出时加载；随后分别 lazy 文稿/图谱/教学路由
- 对应问题：FE-02
- 依赖：R27；路由依赖清单
- 验收：Vite静态闭包预算；路由smoke与CSS截图
- 发布与回退：导出与各路由分别独立PR；回退import即可，资源hash可缓存

### R29d

教学路由按需加载

- 归组：`R29`
- 上下文：导出库在执行导出时加载；随后分别 lazy 文稿/图谱/教学路由
- 对应问题：FE-02
- 依赖：R27；路由依赖清单
- 验收：Vite静态闭包预算；路由smoke与CSS截图
- 发布与回退：导出与各路由分别独立PR；回退import即可，资源hash可缓存

### R30

安全打印 renderer 与 URL allowlist 共用，隔离打印上下文

- 对应问题：FE-16
- 依赖：R01
- 验收：DOMParser最终属性；Playwright脚本/opener/正常打印
- 发布与回退：两个入口同一policy；可临时禁打印回退，不放开危险链接

### R31

schema维护发布副本演练，形成可核对升级/旧版回切/恢复记录

- 对应问题：EN-06
- 依赖：R01,R02
- 验收：Alembic/恢复脚本、copy校验；旧程序读新schema测试
- 发布与回退：只准备流程与副本；现网不随审计或演练自动变更

## 阶段 3：事务、任务与存储协议（13 项）

### R32a

新增向后兼容 confirmation receipt schema

- 归组：`R32`
- 上下文：用户确认 receipt：先expand schema，再REST确认，再工具引用receipt
- 对应问题：AS-03
- 依赖：R07,R31
- 验收：proposal hash/version绑定；重放/撤回/改内容不得复用
- 发布与回退：三个独立PR；旧记录只读兼容；回退保留列并停新确认

### R32b

用户 REST 持久化 proposal/hash/version 确认

- 归组：`R32`
- 上下文：用户确认 receipt：先expand schema，再REST确认，再工具引用receipt
- 对应问题：AS-03
- 依赖：R07,R31；R32a
- 验收：proposal hash/version绑定；重放/撤回/改内容不得复用
- 发布与回退：三个独立PR；旧记录只读兼容；回退保留列并停新确认

### R32c

工具仅引用有效 receipt，清理旧确认参数

- 归组：`R32`
- 上下文：用户确认 receipt：先expand schema，再REST确认，再工具引用receipt
- 对应问题：AS-03
- 依赖：R07,R31；R32b
- 验收：proposal hash/version绑定；重放/撤回/改内容不得复用
- 发布与回退：三个独立PR；旧记录只读兼容；回退保留列并停新确认

### R33a

新增转写 job 必需表/字段及兼容读

- 归组：`R33`
- 上下文：转写迁移可恢复本地 job 协议
- 对应问题：BE-06
- 依赖：R10,R26,R31
- 验收：lease/CAS、供应商调用结果未知、幂等与取消/重试
- 发布与回退：schema增加、worker接入、旧路径退役分别PR；停领取后回切

### R33b

转写 worker claim/checkpoint/恢复

- 归组：`R33`
- 上下文：转写迁移可恢复本地 job 协议
- 对应问题：BE-06
- 依赖：R10,R26,R31；R33a
- 验收：lease/CAS、供应商调用结果未知、幂等与取消/重试
- 发布与回退：schema增加、worker接入、旧路径退役分别PR；停领取后回切

### R33c

切换转写入口并退役同步执行路径

- 归组：`R33`
- 上下文：转写迁移可恢复本地 job 协议
- 对应问题：BE-06
- 依赖：R10,R26,R31；R33b
- 验收：lease/CAS、供应商调用结果未知、幂等与取消/重试
- 发布与回退：schema增加、worker接入、旧路径退役分别PR；停领取后回切

### R34

批量编码逐项 checkpoint、取消与恢复

- 对应问题：BE-06
- 依赖：R08,R33
- 验收：第N项kill与重放；每项effect幂等；进度已提交可见
- 发布与回退：独立于转写发布；旧run保持只读；状态可跨版本读取

### R35

Agent step journal：稳定逻辑ID、输入hash、结果引用；先覆盖写工具

- 对应问题：AS-12
- 依赖：R26,R31,R32
- 验收：提交后checkpoint前崩溃、改参数重放、未知外部结果
- 发布与回退：schema先加；记录开启后再切恢复；旧摘要仍可读

### R36

analysis批量锚点查询、材料summary、稳定cursor分页

- 对应问题：BE-07
- 依赖：R08,R24
- 验收：SQLAlchemy query-count N=1/100；权限/分页不漏重
- 发布与回退：读实现先发；新分页兼容旧端点窗口，再迁消费者

### R37

显式知识preview发布；health只读readiness；release投影有界缓存

- 对应问题：BE-14、BE-07
- 依赖：R26
- 验收：空/热库health零写/零文件读；发布幂等/失败不切pointer
- 发布与回退：维护准备命令先发，再切health；已有release不重建

### R38a

BlobStore本机端口和旧BLOB回退读取

- 归组：`R38`
- 上下文：BlobStore本机实现与Range streaming；旧BLOB双读复制校验
- 对应问题：BE-08
- 依赖：R26,R31
- 验收：checksum/Range/半复制；上一版本须能读切换后新上传，不能只验证旧文件
- 发布与回退：先部署双读回滚基线再切新写，或兼容期继续写BLOB；分PR复制/切换；旧数据暂留

### R38b

复制BLOB与checksum校验命令

- 归组：`R38`
- 上下文：BlobStore本机实现与Range streaming；旧BLOB双读复制校验
- 对应问题：BE-08
- 依赖：R26,R31；R38a
- 验收：checksum/Range/半复制；上一版本须能读切换后新上传，不能只验证旧文件
- 发布与回退：先部署双读回滚基线再切新写，或兼容期继续写BLOB；分PR复制/切换；旧数据暂留

### R38c

切换Range streaming并保留旧数据窗口

- 归组：`R38`
- 上下文：BlobStore本机实现与Range streaming；旧BLOB双读复制校验
- 对应问题：BE-08
- 依赖：R26,R31；R38b
- 验收：checksum/Range/半复制；上一版本须能读切换后新上传，不能只验证旧文件
- 发布与回退：先部署双读回滚基线再切新写，或兼容期继续写BLOB；分PR复制/切换；旧数据暂留

## 阶段 4：按领域提取与前端收敛（20 项）

### R39a

提取会话纯事件reducer

- 归组：`R39`
- 上下文：会话纯事件reducer、stream controller、附件controller分别提取
- 对应问题：FE-03、FE-13
- 依赖：R25；不等R35后端journal
- 验收：现有行为+replay/abort；Profiler只优化已测热点
- 发布与回退：一类职责一个行为保持PR；不同时改视觉/接口

### R39b

提取流连接controller

- 归组：`R39`
- 上下文：会话纯事件reducer、stream controller、附件controller分别提取
- 对应问题：FE-03、FE-13
- 依赖：R25；不等R35后端journal；R39a
- 验收：现有行为+replay/abort；Profiler只优化已测热点
- 发布与回退：一类职责一个行为保持PR；不同时改视觉/接口

### R39c

提取附件controller和独立渲染边界

- 归组：`R39`
- 上下文：会话纯事件reducer、stream controller、附件controller分别提取
- 对应问题：FE-03、FE-13
- 依赖：R25；不等R35后端journal；R39b
- 验收：现有行为+replay/abort；Profiler只优化已测热点
- 发布与回退：一类职责一个行为保持PR；不同时改视觉/接口

### R40a

提取文稿查询与编辑会话

- 归组：`R40`
- 上下文：文稿编辑会话与查询 owner 提取；审批/导出独立边界
- 对应问题：FE-03、FE-05
- 依赖：R24,R29,R32
- 验收：并行编辑冲突/保存恢复/取消；generated映射测试
- 发布与回退：每资源/操作一个PR；保存版本行为不变

### R40b

提取文稿审批和导出接口

- 归组：`R40`
- 上下文：文稿编辑会话与查询 owner 提取；审批/导出独立边界
- 对应问题：FE-03、FE-05
- 依赖：R24,R29,R32；R40a
- 验收：并行编辑冲突/保存恢复/取消；generated映射测试
- 发布与回退：每资源/操作一个PR；保存版本行为不变

### R41a

材料 Query owner 与映射

- 归组：`R41`
- 上下文：材料、账户、教学逐域接 Query；手写 Raw DTO 逐域回 SDK
- 对应问题：FE-05、FE-07
- 依赖：R04,R19,R25,R36
- 验收：query key owner/失效/空错态；契约枚举与取消
- 发布与回退：一个域一个PR；保留业务form/local state；URL契约不变

### R41b

账户 Raw DTO 回SDK与查询收口

- 归组：`R41`
- 上下文：材料、账户、教学逐域接 Query；手写 Raw DTO 逐域回 SDK
- 对应问题：FE-05、FE-07
- 依赖：R04,R19,R25,R36
- 验收：query key owner/失效/空错态；契约枚举与取消
- 发布与回退：一个域一个PR；保留业务form/local state；URL契约不变

### R41c

教学查询和公开DTO映射

- 归组：`R41`
- 上下文：材料、账户、教学逐域接 Query；手写 Raw DTO 逐域回 SDK
- 对应问题：FE-05、FE-07
- 依赖：R04,R19,R25,R36
- 验收：query key owner/失效/空错态；契约枚举与取消
- 发布与回退：一个域一个PR；保留业务form/local state；URL契约不变

### R42a

反馈/错误边界/wildcard

- 归组：`R42`
- 上下文：通用反馈移 ui、路由/编辑器错误边界、wildcard；主题runtime收口
- 对应问题：FE-10、FE-11
- 依赖：R24,R27,R28
- 验收：Playwright错误恢复/键盘；data-theme/CSS/GPU一致快照
- 发布与回退：反馈与theme分别PR；保留导航/编辑草稿恢复

### R42b

统一resolved theme与motion订阅

- 归组：`R42`
- 上下文：通用反馈移 ui、路由/编辑器错误边界、wildcard；主题runtime收口
- 对应问题：FE-10、FE-11
- 依赖：R24,R27,R28
- 验收：Playwright错误恢复/键盘；data-theme/CSS/GPU一致快照
- 发布与回退：反馈与theme分别PR；保留导航/编辑草稿恢复

### R43a

正常浏览器恢复FormData上传

- 归组：`R43`
- 上下文：正常上传恢复原生FormData；语言字典按模块迁移；旧路径退役
- 对应问题：FE-12、FE-14、FE-15
- 依赖：R25,R41
- 验收：真实浏览器上传内存/取消；locale key完整性；knip+消费者复核
- 发布与回退：三个独立PR族；不全站替换文案或自动删文件

### R43b

核心工作区语言字典与缺key检查

- 归组：`R43`
- 上下文：正常上传恢复原生FormData；语言字典按模块迁移；旧路径退役
- 对应问题：FE-12、FE-14、FE-15
- 依赖：R25,R41
- 验收：真实浏览器上传内存/取消；locale key完整性；knip+消费者复核
- 发布与回退：三个独立PR族；不全站替换文案或自动删文件

### R43c

确认消费者后删除M4退役链路

- 归组：`R43`
- 上下文：正常上传恢复原生FormData；语言字典按模块迁移；旧路径退役
- 对应问题：FE-12、FE-14、FE-15
- 依赖：R25,R41
- 验收：真实浏览器上传内存/取消；locale key完整性；knip+消费者复核
- 发布与回退：三个独立PR族；不全站替换文案或自动删文件

### R44a

抽取知识发布policy

- 归组：`R44`
- 上下文：知识发布policy、analysis规则逐族抽回领域；hash快照深不可变
- 对应问题：BE-09、BE-12
- 依赖：R08,R26,R36,R37
- 验收：characterization + 真SQLite约束；property tests防输入mutation
- 发布与回退：每族规则/快照一个PR，无一次大搬家

### R44b

抽取analysis计划规则

- 归组：`R44`
- 上下文：知识发布policy、analysis规则逐族抽回领域；hash快照深不可变
- 对应问题：BE-09、BE-12
- 依赖：R08,R26,R36,R37；R44a
- 验收：characterization + 真SQLite约束；property tests防输入mutation
- 发布与回退：每族规则/快照一个PR，无一次大搬家

### R44c

hash快照深不可变

- 归组：`R44`
- 上下文：知识发布policy、analysis规则逐族抽回领域；hash快照深不可变
- 对应问题：BE-09、BE-12
- 依赖：R08,R26,R36,R37；R44b
- 验收：characterization + 真SQLite约束；property tests防输入mutation
- 发布与回退：每族规则/快照一个PR，无一次大搬家

### R45a

隔离SDK provider兼容与计量

- 归组：`R45`
- 上下文：SDK provider兼容与工具family从runner提取
- 对应问题：AS-10
- 依赖：R11,R25,R26,R35
- 验收：import-linter禁止私有helper跨用；SDK固定流式/usage contract
- 发布与回退：每family一个PR；保留Pydantic AI与tool契约

### R45b

提取知识/材料tool family

- 归组：`R45`
- 上下文：SDK provider兼容与工具family从runner提取
- 对应问题：AS-10
- 依赖：R11,R25,R26,R35；R45a
- 验收：import-linter禁止私有helper跨用；SDK固定流式/usage contract
- 发布与回退：每family一个PR；保留Pydantic AI与tool契约

### R45c

提取分析/文稿tool family

- 归组：`R45`
- 上下文：SDK provider兼容与工具family从runner提取
- 对应问题：AS-10
- 依赖：R11,R25,R26,R35；R45b
- 验收：import-linter禁止私有helper跨用；SDK固定流式/usage contract
- 发布与回退：每family一个PR；保留Pydantic AI与tool契约

### R45d

提取记忆/研究决策tool family

- 归组：`R45`
- 上下文：SDK provider兼容与工具family从runner提取
- 对应问题：AS-10
- 依赖：R11,R25,R26,R35；R45c
- 验收：import-linter禁止私有helper跨用；SDK固定流式/usage contract
- 发布与回退：每family一个PR；保留Pydantic AI与tool契约

## 阶段 5：证据质量与持续验收（6 项）

### R46a

扩展完整来源状态契约（verified误升级已由R07b止血）

- 归组：`R46`
- 上下文：正式产物claims/source状态契约，修verified误升级
- 对应问题：AS-09
- 依赖：R05,R32,R35
- 验收：来源权限/read状态/版本/定位/覆盖检查；人工rubric
- 发布与回退：草稿先记录，验证成功才发布；历史自由文本保留可读

### R46b

正式产物claim验证与发布门禁

- 归组：`R46`
- 上下文：正式产物claims/source状态契约，修verified误升级
- 对应问题：AS-09
- 依赖：R05,R32,R35；R46a
- 验收：来源权限/read状态/版本/定位/覆盖检查；人工rubric
- 发布与回退：草稿先记录，验证成功才发布；历史自由文本保留可读

### R47a

prompt manifest/hash与run绑定

- 归组：`R47`
- 上下文：prompt manifest/hash与run绑定；扩离线评测并设置变更触发预算
- 对应问题：AS-11
- 依赖：R01；可提前与工具/claims重构并行
- 验收：deterministic policy CI；冻结calibration/test；成本/质量阈值
- 发布与回退：优先复用run snapshot记录hash；如新增列则先R31；模型/prompt可回退已知版本

### R47b

扩离线case并接变更触发评测

- 归组：`R47`
- 上下文：prompt manifest/hash与run绑定；扩离线评测并设置变更触发预算
- 对应问题：AS-11
- 依赖：R01；可提前与工具/claims重构并行；R47a
- 验收：deterministic policy CI；冻结calibration/test；成本/质量阈值
- 发布与回退：优先复用run snapshot记录hash；如新增列则先R31；模型/prompt可回退已知版本

### R48a

运行指标/脱敏关联和故障验收

- 归组：`R48`
- 上下文：运行指标与脱敏关联验收；生成实际发行SBOM/许可文件
- 对应问题：EN-03、EN-05、EN-07
- 依赖：R12,R13,R24,R33,R35
- 验收：trace→run→attempt故障注入；队列年龄/费用/SQLite busy；许可产物diff
- 发布与回退：日志与指标先低采样；许可清单独立PR；无需新监控集群

### R48b

生成真实发行SBOM/许可文件

- 归组：`R48`
- 上下文：运行指标与脱敏关联验收；生成实际发行SBOM/许可文件
- 对应问题：EN-03、EN-05、EN-07
- 依赖：R20；可独立于job/计费/journal完成
- 验收：trace→run→attempt故障注入；队列年龄/费用/SQLite busy；许可产物diff
- 发布与回退：日志与指标先低采样；许可清单独立PR；无需新监控集群

## 数据与长任务的发布约定

原审计的发布顺序是先加兼容字段或表，再部署兼容读，切换写协议并核对数据，最后移除旧路径。新版本继续识别上一版任务和检查点。回切前停止领取新任务，等待有界排空，保留可重试的租约。回退代码不意味着能降级数据库；恢复旧备份单独处理，不覆盖仍在写入的生产库。

验收看对应行为能否复现、修复后是否通过，而非增加测试条数。安全修复要保留等价约束，必要时停用受影响能力；数据修复、删除字段与普通代码改动分开。

## 来源

- 《群学致知 · 生产架构只读审计》第 11 节「独立 PR 重构路线」。
- 审计证据包 `report/pr-plan.json`：76 项原始任务、依赖、验收和发布/回退条件。
- 《重构第一阶段进度》：第一阶段各项状态与合并记录。
