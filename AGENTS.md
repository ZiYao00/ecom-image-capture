# ecom-image-capture｜Agent 执行约束

> 入口：`README.md`；完整规范：`docs/PIPELINE-RULES.md`；恢复：`docs/RECOVERY.md`。**不需要 Agent 从几十份历史 HANDOFF 中推断规则**。确定性的规则必须由项目脚本和测试强制执行。
> **跨电脑 Git/分支/PR/同步**：先读 `docs/GIT-COLLABORATION.md`，再根据当前主机读取存在的 `runtime/agent-guides/PC1-GIT-RUNBOOK.md` 或 `runtime/agent-guides/PC2-GIT-RUNBOOK.md`。本机指南不进入 GitHub；`main` 更新前检查工作树，Git commit 与 push 各自需授权。

## 标准执行（用户已授权的单商品任务）

1. **Agent 首选** `node scripts/ecom.mjs setup`：安装项目内 Chrome MCP、初始化目录和配置、启动独立浏览器并验证 Eagle；不需外部 Agent 工程。命令返回 JSON `status` / `nextActions` 和退出码。只有 Node 未安装或明确需要系统依赖检测时，才从 `install.ps1 -CheckOnly` 开始；系统软件安装必须另获授权后显式使用 `-InstallSystemDependencies`。受限 Agent 宿主不必强制经 PowerShell 进程包装层。缺少 Eagle 插件或网站登录时准确反馈，OCR/FFmpeg 缺失不阻断采集。
2. `ecom.mjs setup` 会幂等调用原 `setup.mjs`，不覆盖已有商品索引和本机配置，也不需要额外重复执行初始化命令。
3. 传入**用户的完整原始天猫 URL**，执行 `node scripts/ecom.mjs capture "<完整URL>" ["<根目录>"]` 或 `.\ecom.cmd capture ...`。CLI 负责浏览器准备、MCP 预检和一次正式采集；禁止删掉 URL 参数，禁止失败后自动重提 Eagle。
4. 批量模式通过 `node scripts/ecom.mjs batch <urls.txt|urls.json> --check|--apply` 进入；顺序采集、不修改原始 URL、已有回执禁止重新采集；显式 V3 批次可在逐位置证据充分时进入受控恢复，每个商品独立记录状态。共享服务异常或结果不确定时批次熔断，后续商品标记 `not_started_due_to_batch_halt`；仅有明确退出、零 Eagle 写入的商品局部扫描或源地址元数据失败可继续。失败商品不得直接重跑整单；只在受控恢复后用 `ecom verify-live <ID> --apply` 更新本地索引，不改原始 receipt。
5. 默认 `storageMode: copy` 本地输出到 `output/`；用户显式路径优先。`storageMode: eagle` 时不复制本地图片，但仍保存索引与回执；按需 `ecom export <商品ID>`。旧商品输出路径保持不变，不移动或重采。
6. Eagle `item_add` 按最多 8 张分批提交且记录每批提交状态，`item_get` 由脚本自动有限次重查；遇 Eagle「使用原图」时，先验证已关联原 itemId 和商品级图片序号映射，再计入已完成。既有素材不改名不覆盖。**Eagle 的「重复添加提示」可能让导入等待选择，即使 MCP 返回成功也未落盘**；必须核对物理文件，不得对不确定的批次自动重发 `item_add`。
7. V2 直连交付仅限 `recover-direct.mjs` 的受控例外（Eagle 已部分验证且同一商品累计不超过 10 张）；V2 复用读回允许在目标目录已有候选且历史映射未能核验时，对至多 10 个未确认逻辑位置做内存原图 SHA-256 比对（不落盘、不导入、不替代 Eagle 交付）。优先有限 MCP 目标目录读回、Web API 交叉核验；不唯一或哈希冲突即停止。V3 原始字节预取仍按独立状态机约束。
8. 新商品采集必须自动创建/复用 Eagle 的 `电商平台批量采集/<行业>/<ID>/主图|详情页`，分类用已有 itemId 建立文件夹关联并回读；不重发 `item_add`。`receipt.archive.status` 必须单独报告，缺图或分类不完整不得报整体完成。
9. `copy` 模式生成 `main/`、`detail/` 和 `detail/HTML.html`；`eagle` 模式直接通过 Eagle 窗口插件预览，不创建重复素材。OCR 只按需执行；新商品完整归档后自动拼接 750px 长图，既有商品用 `ecom finish <ID>` 验证后续做，直接读 Eagle 原图与哈希并仅回存成品。`ecom stitch` 为本地副本兼容入口。
10. 历史补图应以 `ecom archive <商品ID> --check` 对账 Eagle 当前实物；若已有受控本地补图，可先执行 `ecom recover-eagle <ID> --check`；保存独立快照，不改原始 receipt。文件缺失或同名/重导入结果不确定时不得重复 `item_add`。
11. 回执不完整、页面访问异常、已有人工 HTML 或旧文件冲突时按 `docs/RECOVERY.md` 选择固定命令，不凭 Agent 猜测处理。只操作当前 Agent 创建并拥有的商品标签页。
12. 项目内目录、配置、锁和历史回执各有所属；不直接修改外部 Chrome Profile 或 Eagle 素材库内部文件；经授权新增/分类 Eagle 素材只使用官方 API，保留原图。统一 setup 可在项目内部自动执行固定版本 `npm ci`，但**系统软件安装仅能在明确授权下通过 `-InstallSystemDependencies`**。不自动处理验证码、账号登录；未获各自明确授权不得执行 Git commit/push，不批量删除历史文件。

## 浏览器生命周期

- `project` 为公开版默认：新安装使用 `%LOCALAPPDATA%\EcomImageCapture\chrome-profile`；存在旧 `runtime/chrome-profile` 时 `auto` 兼容旧目录。显式 `chromeProfileDir: "local-app-data"` 才切换旧用户；不自动迁移或清理登录资料。按真实 Profile 路径、Chrome 进程及回环端口归属核验连接，使用同 Profile 的 `.ecom-browser` 启动锁，禁止连接陌生 CDP 或杀死未知进程。`shared` / `autoConnect` 保持原有接入方式。不同源码版本可复用一个 Profile，但不能据此并行采集；真实端口以 `browser.mjs status` 为准。详见 `config/README.md`。

## 采集异常专项规则

- 新页面扫描只排除浏览器已完成加载、实际 currentSrc 与选中 URL 一致且自然尺寸为 1x1 的详情占位资源，记录 scan.excludedOnePixelDetails；不得因 HTTP 404、0x0、懒加载或尺寸未知而随意排除实际详情图。已有失败回执的历史源位置不因新版扫描结果自动改变。
- V2 导入异常保留先前已核验位置、当前批次的提交意图/已返回 ID 和明确未提交尾部；不重试 item_add。旧式终止在 submitting/acknowledged 的回执仅在连续批次、原始名称、ID 汇总及异常证据一致时允许只读恢复规划，已提交位置仍须逐个精确核实。
- FFprobe 的 ETIMEDOUT 允许一次有界只读重试。V2 批次仅在全部原图、归档、商品映射已证实完整、且具体长图失败属于 FFprobe 超时并无活动锁/未知子进程时，可走独立 stitch-eagle --check / finish / verify-live 流程，绝不重采或重发未知长图。工具返回锁冲突时先读现场锁、任务日志和回执，不能当作未执行。
- 历史回执含被证实的非内容占位图时，保留原回执、原位置及既有素材；仅可通过下述 S7 独立证据登记、受控恢复及验收流程处理。不得通过改写回执、伪造图片、改名、硬改映射或跳过保护位置来标记完成。

## C2 素材交付视图

- 统一使用 capture-policy.mjs 的 classifyObservedSource 判定浏览器内容证据；新选图记录 scan.excludedOnePixelDetails 中的实际 URL、currentSrc、complete、自然尺寸与原因。HTTP 错误本身不是非内容证据。不要自行在其它模块追加排除规则。
- 新采集的每批已验证图片在下一批提交前保存实际文件 SHA-256、路径、字节数；后续哈希冲突停止发布映射，不覆盖旧证据。完整映射发布前使用 projectCompleteSnapshot 对独立实物快照与原始位置、有效数量、V1 预览序号进行只读一致性校验。
- projectVerifiedDelivery 是纯只读投影，不是写入/恢复授权器。素材有效性与提交状态独立：已提交结果未知的图片即使观察为 1x1，也保持待核查。只有明确从未提交、无历史身份/写入意图且有正向像素证据的非内容源才可在投影视图中排除。原始序号和展示序号分别保存；有未决位置时不生成完整预览映射。
- C2 的只读投影不授权历史排除；S7 独立证据登记及受控恢复流程见下文。继续沿用现有恢复 CLI 及严格原回执校验。插件 V1 格式及安装文件不变。

## C3 源素材前置检查

- V2 在创建 Eagle 目录及调用 item_add 前，先记录 scan.browserReadiness：每个选中位置必须有浏览器实际加载、有效自然尺寸及精确地址或既有尺寸/质量变体对应证据；仅存在 CDN URL 不算就绪。保留原始选中 URL、位置与实际加载 URL 的区别。占位图仍按 C2 正向证据规则处理。
- V2 使用 sourcePreflight 对选中 URL 执行有界 HEAD 元数据检查（不读图片正文、不保存原图、不导入，默认并发3、单请求8秒、总预算45秒、最多512个位置）。metadata_ready 只是地址元数据可达，不代表原始字节已取得或 Eagle 已交付。404/410 不等于占位图，不能删除实际商品图。其它不明确响应/共享服务异常保持停止。
- 仅在完整浏览器观测与 HEAD 逐位置对应、全部其它响应无歧义且失败源有同源健康响应、当前子进程明确退出（code=2）、原回执为 incomplete_before_eagle / not_called、无图片提交意图、目录/映射/归档/任务记录时，才将 local_unavailable 作为商品局部零写入失败，允许批次继续。保留 zeroWriteLocalScan 兼容标记；既有未知写入、旧日志阻断、活动锁及 SKU 冲突保护不变。
- `node scripts/capture.mjs --dry-run "<完整URL>"` 为只读页面扫描和 HEAD 预检，既不创建/改写正式回执，也不调用 Eagle；失败不关闭不属于自己的标签页。不得把只读预检报成入库完成。
- 浏览器网络状态200不代表 Node/Eagle 同 URL 能取图。浏览器响应证据能力已实现，自动浏览器字节交付默认关闭；Chrome DevTools MCP 的响应文件写入必须通过其正常工作区权限配置获得授权。不得绕过工作区拒绝、擅自扩大权限、截图替代原图或启用批量直连下载。旧提交未知任务仍按 RECOVERY 严格预检恢复。

## 任务互斥与统一恢复

- `ecom recover --check|--apply <ID> [原始完整URL]` 是已失败商品的显式恢复入口（Node 24+；已完成商品只读复核），首次 V2 部分恢复必须提供原 URL。统一执行增量索引、只读预检、至多一次受控 apply、独立验收及登记更新；不改本机 v3Experimental，不改变默认 V2。批量的显式 V3 恢复复用同一入口；默认 V2 批次仍不隐式切换 V3。
- `ecom v3-index --build` 完整清单对账并增量更新，旧签名缺失时一次性重哈希；`--full` 强制完整重哈希，`--check` 仍仅检查样本。只在两次清单和文件签名一致时激活 generation。写入前最多一次安全增量刷新，后续写入阶段发生外部变化即保留日志停止。
- capture、batch、index build/full、recover、V3 resume 和 verify-live --apply 共用项目 workflow 互斥；串行子进程使用可核验的本机 lease。超时/未知子进程保留锁和 review.json；`node scripts/lock-health-cli.mjs status` 检查 workflow / workflow-child，不自动归档活动/未知锁。旧工具与 Eagle GUI 不受该项目互斥控制，仍须实际证据读回。禁止绕过锁或重发不确定写入。

## V3.1 实验分支约束

当前 V3 已具备本机指纹索引、浏览器一致性预取、哈希复用、单次导入状态机和 Web API 读回。PC2 已通过真实采集、长图核验及 AA 六商品（301 个位置）收尾，其中三个 V2 历史任务保护 32 个已提交位置并补齐 126 个明确未提交位置。零写入恢复使用 `ecom v3-resume --check|--apply <商品ID>`；历史 V2/部分 V3 使用 `ecom v3-resume-partial --check|--apply <商品ID> [原始完整URL]`，首次 V2 恢复须提供原 URL。先刷新索引并通过只读检查；已提交位置只允许精确证据回读，不允许重发。`capture` 默认仍为 V2；`capture-v3` 必须显式设置本机 `v3Experimental:true`，PC2 已通过新 V3 批次真实生产测试：4 个新商品、161 个逻辑位置（149 新增、12 复用）、4 张长图、1 次 FFprobe 超时的仅后处理自动恢复及 BB 4 个来源项快照收尾；仍需独立主机、未知写入及异常场景验收，不能因为 Git 合并而自动启用。
V3 只在 Node.js 24+ 使用内置 SQLite，不能因此抬高 V2 Node 最低版本或自动安装运行时。
禁止读取到旧的 `import_intent` 后重发 Eagle `item/add`；库级锁、独立导入事件日志、原图缓存与商品原回执都属于必须保留的恢复证据。批量可显式追加 `--engine v3`（本机开关开启、Node 24+），默认仍为 V2。队列自动刷新索引、只在持久化证据支持时执行一次受控恢复，完整独立验收后才继续；旧批次或 V3 任务未决、SKU 冲突/未知、活跃商品锁仍默认阻断；仅可使用下述已授权、证据充分的显式 V2 批次隔离。已有完成商品也必须现场验收，不再次提交。若日志已证明全部原图完成，恢复从后处理开始。详情见 `docs/PIPELINE-RULES.md`。

## 来源文件夹收尾

- `ecom source-closeout AA|BB --check` 只读检查；`--prepare` 保存本机来源快照；`--apply <snapshotId>` 只处理已明确验收、列入该快照的来源项。目录名大小写兼容但必须唯一；实际目标以 ID 为准。先核对原图 SHA-256、商品/SKU、目标关联，再解除源目录关联；禁止删除素材。中途新增、未验收或结果不确定的项保留。未知关联写入不得重发。

## 自动行业分类与 Eagle 展示

- 遇到待分类、用户指定分类、新产品类型或类目调整，先读 [docs/INDUSTRY-CLASSIFICATION.md](docs/INDUSTRY-CLASSIFICATION.md)，以 `scripts/industry-core.mjs` 为唯一可执行类目和关键词定义；不依据历史 HANDOFF 或临时自造标签扩展行业。优先使用已有行业，新增类目需用户授权并同步规则、回归测试与指南。只对当前获授权的商品 ID 调整，明确授权前不覆盖人工锁定，不批量迁移无关商品。分类修正不得触发重采。

- 分类使用商品 ID 而非共享 Eagle 图片 ID；商品登记 data/captures.json 是唯一事实来源，不修改历史 receipt 或淘宝 URL。人工更正 manualLocked 必须保留。
- 采集完成及 verify-live --apply 完成时按商品标题自动分类并在已验收的首张 750px 长图上增量设置专用行业标签；失败返回 industrySync 独立结果，不改变采集成功状态。
- PC2 已将 29 个历史商品完整迁移为 `电商平台批量采集/<行业>/<商品ID>/主图|详情页`，采用 Eagle 官方 `folder_update(parentId)`，保留商品 ID、主图/详情目录 ID 和物理原图；未知行业进「待分类」。`eagle-folder-layout.mjs` 负责新旧结构统一解析，任何重复商品 ID 必须拒绝新建。
- Eagle 行业智能文件夹（含 `采集行业｜...` 及其子类）已停用自动创建和依赖；只保留商品实体行业目录及长图行业/子类标签。旧智能视图仅在确认本项目描述标识、ID、筛选条件、成员与归档完整性并获得删除授权后逐项移除，禁止删除素材或用户自建视图。
- 行业实体目录操作：`ecom industry-folders --check [ID]` 只读、`--apply ID|--all` 按 ID 一次移动、`--rollback ID` 只读回退计划（真正回退需要再传 `--apply`）。`ecom industry --set ID industry subcategory` 人工锁定后会同步移动商品实体目录。分类证据不足需待人工确认，不自动调用 LLM。
- 迁移前记录 `data/migrations/industry` 快照（商品/主图/详情子目录 ID、根目录长图 itemId、各类目 itemId 集合）；`data/locks/industry-layout.lock` 存在时禁止新采集写入。未知文件夹移动结果必须只读核对，不重复提交；历史 `migrate-eagle` 只能合并旧日期根目录，不能把行业结构展平。

## 质量闸门

```powershell
node --test tests/*.test.mjs
node scripts/capture.mjs --self-test
node scripts/check-environment.mjs
```

只有实际运行并通过验证的步骤才能报告为已完成。跨 PC2 部署也必须按 `docs/INSTALL-WINDOWS.md` 验证；不得以 PC1 历史成功代替新电脑验收。

## C3 浏览器响应交付与旧任务隔离

- `capture.mjs --dry-run-browser-responses "<完整URL>"` 是只读诊断：在项目专用 Chrome 中核验精确已加载响应，使用当前 MCP 官方 `--filesystemRoot` 授权本次独立响应目录；最多 10 张，仅保存真实响应，校验 HTTP、MIME、实际格式、尺寸和 SHA-256，不直连下载、不转码、不扩大文件权限、不写 Eagle 或正式回执。浏览器响应与 URL 扩展名可不同，必须保留真实格式和来源证据。
- `browserResponseFallback` 默认 false。显式开启时也仅允许新 V2 任务在零写入、同源局部 HEAD 404/410 且原响应证据完整的条件下走本地路径导入。导入前后核验同一 SHA-256，保留原始回执及响应缓存；结果不明只读回核验，禁止重发。真实路径导入尚待独立生产验证，不因只读响应诊断成功而默认启用。
- 经用户授权，可用 `ecom batch <独立输入> --check|--apply --isolate-prior <旧商品ID>` 对单一已结束的 V2 transport incident 执行新商品隔离。仅限实际 API 进程全部晚于旧批次终止、旧商品原回执/原日志和实物目录快照稳定、无活跃/未知锁及其它阻断、输入全部为不同新商品的情况。每件写入前与验收后重核，保护已提交来源及 CDN 变体；任何证据漂移立即停止。旧任务仍 incomplete、普通批次仍阻断。进程代际变化不证明旧未知位置未写入，不允许恢复 apply 重发或修改历史回执。

## Eagle 重复添加提示专项实验：提交确认边界（2026-11-27）

- 独立合成素材测试已真实复现：重复 URL 导入返回 success:true/新 itemId，Web API 按 ID 直查及物理 PNG/metadata 可见且哈希相同，但 MCP 按 ID、Web 可见全量清单、目标目录成员均不可见；操作者确认 Eagle「重复添加提示」窗口持续存在。此时属于已提交、待人工决策/未结算，不等于失败后可重发，也不等于完整入库。工作流锁空闲不代表 Eagle 异步交互已结算。
- 对普通新图，MCP 与 Web API 路径导入均通过独立测试；V3 既有指纹选择 + 明确 itemId 目录关联通过 3/3、实体数不增长。优先完善现有 V3，最终接口选型仍须比较真实重复导入，不提前切换默认引擎或关闭全局重复提示。
- 修复前实测 `verifyEagleById` 会接受上述未进入可见清单的临时 ID。后续实现须把独立正式清单成员身份、实际目录成员、真实字节哈希、返回/复用 ID、预期数量与稳定复核纳入统一提交确认；在完成测试前，不把直查/物理存在单独作为最终 verified、更新指纹索引或发布映射的充分证据。本条记录已证实缺口和后续验收要求，不表示代码已修复。
- 独立测试库活动期间，禁止运行生产 capture、batch、recover、索引刷新或验收 apply；每项实验写入前核对目标库、样本、锁和前序结算证据。重复弹窗只对当前已授权测试样本由操作者确认「使用已存在文件导入」，不盲点、不覆盖、不重发、不修改 Eagle 内部文件。原始 intent/ack/needs_review 不改写，另存结算证据后才启动下一项实验。切回正式库须确认测试提交终结、真实库身份和生产回执，再进行单独批准的生产修复与验收。

## S3 提交确认协议实现（2026-11-27）

- Web V2 独立重复测试已由用户确认复用：应答临时 ID 与实际交付 ID 不同，原素材新增目标关联，实体总数不增加；临时实体清理后，直查仍可返回残留元数据。记录 ACK 与交付 ID 分离，不能据 ACK 直查确定交付或清理完成。
- S3 已实现 V3 独立可见成员、两次连续稳定读回、物理哈希与预期库存 +1/+0 的联合验收，复用须保留旧名称/旧文件夹成员，未决不写 verified 或索引；ACK 使用 acknowledgedItemId 保留，已有恢复入口只能以唯一真实目标成员结算。整单前后库存身份对账、SQLite 行与计数原子更新。V2 批次及长图同样要求独立目录成员；长图索引同步核对完整可见清单。保持 V2 默认、V3 和浏览器响应实验开关关闭。
- 新版通过独立真实库只读验证和模拟故障回放；S3 当时真实混合素材新写入 E2E、性能及跨机验证仍待完成。参见 runtime/eagle-lab-20261127/REPORT-S3-CONFIRMATION.md。旧 MCP 未决记录保护不变，不能重发。Web 交付核验不等同于残留元数据完全清理。

## S5 真实隔离链路验收（2026-11-27）

- 修复后独立合成素材真实 Eagle 链路5阶段全部通过：V3 6个逻辑位置（2新、4复用）、V2 两批3+2普通新图、750×2112长图回存/索引/幂等只读复核、同像素不同PNG元数据及无损WebP两样本。原24个实体保留，最终34个不同字节SHA及索引34行一致，两商品映射与镜像完整。全量283/283、公开审计148/148、自检通过。详见 `runtime/eagle-lab-20261127/REPORT-S5-LIVE-E2E.md`。
- 该测试使用本机合成HTTP源与实际项目模块/Eagle API/FFmpeg，不能替代真实天猫网页/CDN、大库性能及跨机验证。仅按字节精确去重，不自动合并视觉近似图。Web旧重复请求ACK残留已消失；旧MCP仍保留未知终态，不重发；正式恢复/切库另行授权并按现场证据核验。默认V2和两实验开关不变。

## S6 正式库恢复实测（2026-11-27）

- 已完成一件正式商品受控恢复：8 个历史保护位置核验、25 个明确未提交位置补齐，33/33 原图、长图、映射及登记完整。真实内容缺失与历史非内容像素分别处理；实物与源哈希一致才能结算已提交内容。原回执保持不变。

## S7 历史源证据及库重命名（2026-11-30）

- 对历史失败商品，先用原始完整 URL 做新的只读页面观察。`node scripts/historical-source-evidence.mjs --check|--record <ID> <原始完整URL> <本机runtime观察JSON>` 仅登记独立证据，不修改历史回执或 Eagle 素材。必须匹配 SKU、文件夹身份、原回执摘要及完整来源序列；保留原始浏览器响应和实际格式/尺寸/SHA，详见 RECOVERY。
- 历史详情位仅在 exact currentSrc、complete=true、自然尺寸 1×1、没有已验证身份/应答 ID/哈希、当前实物无冲突且其余完整来源严格一致时，允许持久化 `excluded_noncontent`。保留原始位置和 historical_uncertain，不推断旧提交终态，不导入占位，不将实际内容排除。其余所有受保护位置必须独立精确验明才允许恢复明确未提交尾部。映射保留原始 order，交付和 V1 预览派生连续 displayOrder；原回执不可变。历史未知真实内容即使已取得源字节且全库精确匹配为 0，仍不允许自动重发。预检汇总每个阻塞位置并保存报告。
- 若用户确已同一父目录改名 Eagle 库，使用 `library-relocation.mjs --check|--apply <旧.library路径> <新.library路径> [明确缺失ID逗号列表]`，经授权才 apply；核验旧路径消失、新活动库真实身份、至少95%旧物理身份及 SHA 精确保留、零内容变化、明确列出的缺失 ID 以及两次稳定清单；备份索引并以 SQLite 事务切换 generation，保留迁移凭据。历史路径只接受已完成迁移证据和同一当前物理目录身份，不改写旧回执/日志，不移动 Eagle 文件。异常停止，不自动重试事务或删除 sidecar。
- 已在正式库完成一件历史像素排除商品：33 个历史位置、15 个已有实体、17 个尾部位置、1 个排除，32 张有效原图/长图独立验收通过；同名既有长图由实际重拼 SHA 完全匹配后通过 verify-live 结算。S7 时另一真实内容任务仍有一个历史未知位置无正式匹配；后续 S8 已完成个案结算，见下文。默认 V2 和实验开关不变。具体商品、路径、哈希与本机现场证据见 runtime 中最新本机记录。
## S8 历史任务最终验收（2026-11-30）

- 已完成原七个历史商品及一个额外历史占位图商品的逐一独立实物验收，合计254个有效原图位置、8张长图，缺失/无效均0，登记 complete。真实内容缺失的个案经用户明确授权单位置补入，独立成员/哈希/库存证据通过后才恢复明确未提交的尾部；已有长图经重拼精确哈希比对后保留。旧回执、源证据及旧提交日志保持不变，旧请求终态不推断。该个案不构成通用重试授权，不重复运行一次性脚本；默认 V2 和实验开关不变。289/289 自动回归、151/151 公开审计通过。详细身份与运行证据保留在本机最终验收报告中。
