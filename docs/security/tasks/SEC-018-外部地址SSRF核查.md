# SEC-018：服务器访问外部地址的 SSRF 核查

- 状态：已确认（Daniel验收通过）；日期：2026-12-01
- 基线444e325，SEC-017已由Daniel验收；codex/security-local-followup。
- 授权：本地核查与必要最小修复、合成验证和提交；不访问生产／真实模型／内网服务，不上传。

## 核查与本次范围

| 入口 | 地址来源及已有边界 | 结论／处理 |
| --- | --- | --- |
| Agent read_web_page／OpenWebResearchClient | 用户／模型URL；http(s)、禁凭据、全DNS地址检查、连接核准IP并保留TLS身份、每跳重检查、禁环境代理、10次重定向、15秒网络超时、2MB正文 | 复用既有实现并回归；不重建抓取系统 |
| Crossref DOI | 用户提供DOI，被quote编码进固定api.crossref.org路径；当前urllib自动重定向且json.load不限大小 | 明确加固缺口；仅此入口修复，拒绝重定向、固定HTTPS／host、公共DNS与IP绑定、限制读取和禁环境代理 |
| 自定义搜索／Tavily | 运维配置endpoint或SDK；用户词由urlencode编码，网页结果经后续网页读取验证 | 配置／供应商信任边界；自定义搜索urllib重定向需后续独立核查，不把用户词等同任意目标URL |
| DashScope上传／结果地址 | 服务商响应中的upload_host、transcription_url；默认httpx不跟随重定向，但地址未公共IP校验、结果读取未限长 | 间接不可信边界，需单独卡；可能回传音频到服务商地址，不能随意套固定Crossref规则 |
| 模型／embedding／reranker／frontier模型与向量 | 服务器配置endpoint，不是普通用户请求直接提供；部分urllib可跟随重定向，frontier httpx已禁环境代理和重定向 | 配置误用／供应商重定向及密钥边界待独立核查；不能默认禁止私有模型endpoint |
| frontier来源目录、邮件SDK、导入文件 | 来源目录含站点配置，目录本身不等于抓取器；邮件链接作为正文不由服务器抓取；PPTX过滤External关系 | 不宣称全部外部库已审计；未发现上述目录／邮件链接直接任意URL抓取证据 |

本项不将全部外部网络调用重构为一个新框架，不改变模型服务配置、服务商允许域或部署网络；公开知识完整性按原S3顺序保留。

## 验收计划

- [x] DOI内容不能改变固定host／scheme／path边界；内网或混合DNS不建立连接。
- [x] 固定核准IP连接且TLS SNI／Host为api.crossref.org，禁环境代理，8秒超时；3xx全部拒绝且不访问Location。
- [x] 成功JSON兼容；超过1MiB、无效JSON、网络错误稳定不可用；流式解码读取预算不由Content-Length控制。
- [x] 原网页DNS／重定向／TLS保护、DOI映射和架构回归通过；文档／提交自查。

1MiB为本次DOI元数据响应工程上限，非全站配额。网络timeout不是整体DNS／读取墙钟期限；不承诺所有SSRF与DoS边界解决。无契约、依赖、迁移或前端改动；Crossref若未来依赖重定向会安全失败，需要核实固定endpoint再调整，不能自动放开Location。

## 实际记录

完成：仅改Crossref默认HTTP下载器，用已有httpx依赖及网页地址／DNS校验函数，连接核准公共IP并保留Host及TLS SNI；固定HTTPS api.crossref.org:443 /works/，禁止query，拒绝3xx。复用现有DOI归一化／quote，仍可注入fetch_json合成夹具。采用8秒网络timeout、禁止环境代理、TLS证书验证、identity编码请求，分块读取解码数据上限1MiB；不因Content-Length较小而放行较大实际正文。网络／策略／解析失败映射已有DoiMetadataUnavailable及API503，不返回敏感地址。

环境：Windows、Python3.12.10、锁文件依赖，同盘忽略目录TEMP／TMP，PYTHONUTF8=1。DNS、HTTP及底层httpcore连接均模拟；无真实DNS／模型／外部服务／内网请求。真实本地FastAPI／SQLite用于503错误映射，未访问真实数据库。

- `ruff check .`通过。
- `pytest tests/test_doi_ssrf.py tests/test_doi_metadata.py tests/test_web_research_tools.py tests/test_research_material_application.py tests/test_architecture.py -q -o addopts=''`：**49 passed**。
- 新增DOI SSRF文件23项：固定host与DOI特殊字符编码；5组私网／IPv6与公共地址混合DNS在连接前拒绝；301／302／303／307／308不跟随；超量／无效JSON／错误形状；5组错误endpoint拒绝；底层httpcore模拟证明实际拨号核准IP、TLS验证与SNI和Host仍为Crossref、环境代理不使用；连接超时稳定失败；真实API上游302映射503且不回显内部Location。
- 流式测试在伪造Content-Length=1、连续100块正文时只读取17个64KiB块（16块达到上限，下一块触发拒绝），关闭响应，不读完后续块。此限制不等同整个HTTP栈所有缓冲／解压CPU的硬资源上限。
- 既有网页读取测试继续覆盖限制地址、混合DNS、重定向逐跳、公共IP绑定、TLS及代理；原DOI作者／日期／标识映射和领域架构测试通过。底层模拟fixture复用原web测试，不新增网络测试服务。
- 首轮超量参数自动生成过长测试ID导致Windows临时夹具错误并产生大量诊断输出；改用简短显式ids、同盘TEMP后重跑通过。未为通过测试更改操作系统权限或业务断言。
- 差异格式、文档相对链接和提交范围自查；无API／生成客户端、依赖锁文件、迁移、前端或部署改动，不提交凭据、真实数据或产物。

| 未完成 | 原因 | 影响 |
| --- | --- | --- |
| DashScope返回的upload_host／transcription_url防护 | 第三方间接地址信任边界，上传还涉及音频与供应商签名策略，需独立设计与测试 | 仍可能信任被篡改／异常供应商响应；不能声称所有SSRF入口已封堵，建议下一张卡优先核查 |
| 自定义搜索及模型／embedding／reranker的重定向、代理与响应预算 | endpoint由运维配置，私有endpoint可能合理；本次不同时重写全部供应商适配 | 仍需限制配置写权限、供应商重定向和出站网络；不等同普通用户可直接任意指定目标 |
| DNS整体期限、HTTP慢速传输整体期限、解压硬资源预算 | 当前继承系统解析，HTTP timeout为连接／读写等阶段，不是统一墙钟限制 | 极慢DNS／持续小块或异常压缩仍可能占用资源，需独立预算任务及部署出站策略 |
| 实际Crossref联网、Linux、全量、生产代理／防火墙与真实模型验证 | 本项只用合成和模拟网络，避免访问生产／内网 | 固定API当前真实响应／代理环境兼容性未验证；Crossref若改用重定向会503，需先核实再明确放行策略 |
| GitHub上传、远程CI、上线 | Daniel要求本地任务 | 不更新#559、不部署；SEC-017验收仅在本地记录 |

代码回退可恢复此前下载方式，但会移除本项保护；无数据迁移或恢复操作。Daniel已验收本项并授权下一本地任务，本项提交5393f87，未上传或部署。公开知识不防查阅／复制的约定继续有效，未加入任何防抽取设计。
