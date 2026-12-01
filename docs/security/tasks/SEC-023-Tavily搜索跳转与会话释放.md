# SEC-023：Tavily搜索跳转与会话释放

- 状态：已确认（Daniel验收通过）；日期2026-12-01；基线9bbf4ec，SEC-022已验收。
- codex/security-local-followup；仅本地实现、合成验证与提交，不上传或部署。

## 范围与验收

锁文件tavily-python 0.8.1、requests 2.34.2的实际源码确认：TavilyClient._search调用实例session.post，默认跟随跳转；请求头包含Bearer，正文包含query。requests有跨host移除Authorization和302／303改变方法的规则，不能说所有跳转都会转发密钥，但307／308可保留正文，同源跳转可保留认证。原适配器也未显式关闭Tavily会话。

仅在本次TavilyClient实例的response hook中拒绝全部3xx，并使用SDK上下文关闭会话。hook在requests解析／跟随Location之前执行；拒绝时关闭响应并抛固定错误，不打印响应、地址或密钥。不修改SDK安装文件、全局Session、依赖、产品权限或普通网页逐跳规则。

输入：web_research._search_tavily、锁定SDK／requests源码与现有搜索回归。输出：最小修复、真实SDK／Session配合合成HTTPAdapter验证、任务记录。验收：五种跳转×同源／外站／元数据地址均不发第二请求；正常POST、查询参数、Bearer、timeout、结果映射保持；正常／拒绝／服务异常均释放会话，原错误分类及工具开关回归通过。

不读取真实.env／密钥或访问真实搜索、DNS、模型、内网、生产数据库；不扩展到全部外联、响应体总预算、DNS／代理、学校部署或知识防抽取。完成后交Daniel验收。

## 实际记录

完成：`web_research._search_tavily`使用`with TavilyClient(...)`管理自有会话，并在该实例`session.hooks["response"]`追加`_reject_tavily_redirect`。requests在解析／跟随Location之前分发hook，遇到全部3xx先关闭响应，再抛固定中文RuntimeError，不把Location／密钥放进异常文字。正常状态返回响应交SDK原有JSON解析及错误分类；主Agent原有包装仍将搜索异常转换为固定`web_search_failed`。

没有给SDK.search传`allow_redirects=False`：0.8.1的kwargs会并入JSON，这样传参不能控制requests跳转。也没有设置全局session、改安装包、替换SDK、升级依赖或给公共网页禁止正常跳转。SDK只关闭自有session，当前实例不注入外部会话，正常和异常退出均调用其close。

源码依据（锁定运行环境）：tavily-python 0.8.1的`TavilyClient.__init__`、`_search`、`_handle_error_response`、`close`与上下文方法；requests 2.34.2的`Session.send`、`resolve_redirects`。版本来自锁文件及安装元数据，无外部联网查询或生产配置读取。

环境：Windows、Python3.12.10、锁文件依赖、PYTHONUTF8=1、忽略目录TEMP／TMP。新增测试调用真实SDK、Session.request／send和请求准备，仅HTTPAdapter.send为合成实现；非预期目标立即失败，不运行真实DNS、连接、Tavily或模型。测试清除可选Tavily代理／项目环境元数据，使用合成API Key及搜索内容；不读取.env或用户数据库。

- `ruff check .`通过。
- `pytest tests/test_tavily_redirect_policy.py tests/test_web_research_tools.py tests/test_custom_search_redirect_policy.py tests/test_provider_redirect_policy.py tests/test_doi_ssrf.py tests/test_architecture.py -q -o addopts='' --tb=short`：**107 passed**，无跳过或筛除。
- 新增20项：301／302／303／307／308×同源相对路径／外站／169.254.169.254地址共15项，验证仅向api.tavily.com/search发一次POST，合成Bearer／query保留在首请求，拒绝响应及会话关闭；正常JSON搜索验证原始raw_content映射、中文查询、max_results、语言、topic、timeout及TLS验证；401／429／503保持SDK错误类型并关闭会话；SDK超时也关闭会话。
- 既有SDK合成夹具补充上下文及session hooks，保留原参数／结果断言；没有只用假SDK证明跳转防护。自定义搜索预算、原网页DNS／IP／TLS逐跳保护、模型禁跳转、DOI与架构回归通过。
- 首轮新增测试错误地预期社会学查询清洗保留连字符，以及SDK抛内置TimeoutError；源码／执行显示原查询规划会去除连字符且SDK使用自身TimeoutError。改用空格合成查询并精确断言TavilyTimeoutError后通过，没有修改生产查询清洗、超时或错误规则。

| 未完成 | 原因 | 影响 |
| --- | --- | --- |
| 全流程正文大小、解压、DNS和慢响应硬预算 | Tavily仍使用SDK的默认非流式读取，响应hook不是资源隔离器 | 只承诺阻断后续跳转请求；不能把hook称为响应体上限、整体期限或抗DoS方案 |
| 环境代理、初始DNS／网络出站策略与SDK其他API | 本项仅平台当前使用的同步search及实例跳转规则，原代理行为保留 | 代理／DNS仍是部署信任边界；不能称所有SDK API或全站外联均通过审计 |
| 服务商隐私政策与真实线上搜索 | 本地合成验证，不使用真实密钥或查询 | 正常搜索仍把query发送给已配置服务商；禁跳转不能阻止服务商本身接收／处理查询，未证明真实服务成功 |
| Linux／浏览器／全量与既有课程计费失败和符号链接用例 | 与本项范围不同，旧记录保持 | 107项全绿只代表选定回归，不表示全仓库／端到端／生产通过 |
| GitHub上传、远程CI、合并和部署 | Daniel要求逐项本地交验 | 不改#559、不新建远程任务、不上传或部署 |

兼容影响：Tavily若将来依赖3xx跳转会明确失败，应核实正式服务地址／SDK变更后另行调整，不能自动信任Location；依赖未来升级也需继续运行真实SDK传输测试。无新增依赖、迁移、契约、前端或产品权限变更。撤销本项可回退，但会重新允许原跳转并移除显式会话释放。SEC-022验收已记录，本项Daniel已验收，不代表上传或部署；既有课程计费失败另拆SEC-024。
