# ecom-image-capture｜采集与交付规则（当前权威版本）

> 规则优先级：**代码中的约束与实际回执 > 本文 > README/AGENTS > 历史 HANDOFF**。历史案例只能用于诊断，不作为新执行入口。本规则适用于已适配的天猫商品，不承诺支持所有电商平台。

## 正式统一入口（用户与 Agent）

> 0.3.0：正常单商品、批量、明确零写入的导航恢复统一采用 Node 24+ 精确字节去重引擎。原图和长图均先查指纹，再复用或单次导入。旧 V2/V3 字段仅供历史证据兼容；以下注明 C2/C3、S3/S5/S7/S8 等段落是历史实施记录，不是当前引擎选择或授权。

```powershell
node scripts/ecom.mjs setup                              # 首次安装、初始化并检测环境
node scripts/ecom.mjs doctor                             # 只读诊断；不向 Eagle 写入
node scripts/ecom.mjs capture "<完整天猫URL>"              # Eagle 入库 + 自动建分类；默认 copy 本地输出
node scripts/ecom.mjs capture "<完整天猫URL>" "D:\素材"     # 用户指定路径优先
```

也可使用 `ecom.cmd` 调用相同命令。`scripts/setup.mjs`、`scripts/check-environment.mjs`、`scripts/capture.mjs` 是统一 CLI 调用的底层兼容入口，普通用户无需分别执行。首次安装会在项目内安装已锁定的 Chrome MCP 依赖，但不会擅自安装系统软件或替用户登录。

### 强制不变量（执行器而非 Agent 负责）

1. **首次导航必须传递用户提供的完整原始 URL。** 保留 `ali_refid`、`ali_trackid`、`spm` 等参数；只允许将 ID/SKU 规范化后用于商品索引和 Eagle `website` 元数据，不允许用简化 URL 代替网页导航。
2. 商品图片统一由浏览器选图、原始字节预取与当前 Eagle 库 SHA-256 索引对账；自动建立或增量刷新指纹索引，命中则核验物理文件后关联已有 ID，未命中则通过官方 Web API 路径导入一次。每个逻辑位置记录意图、ID、文件与哈希，不按数组返回顺序猜测；未知写入不重发。
3. `item_get` 可能存在索引延迟：只读等待、有限重查，不可直接重发 `item_add`。**PC1 实测 Eagle「重复添加提示」会在用户选择前让相同原图内容的新导入处于待处理状态；MCP 返回成功 ID 不等于实体落库**。对缺少 `.info` 实体的条目保留不完整与证据，先检查 Eagle 是否有待处理重复弹窗，优先在授权范围内复用已有原图，核验真实 item ID、目录与 SHA-256；GUI 弹窗控件识别需单独实测，不依赖固定坐标或默认点击；严禁脚本盲目重复提交、批量覆盖既有素材。
4. **旧 V2 失败回执的额外直连补图只是例外补救**：必须已有 `partially_verified` 回执，先读 Eagle 查重，按产品任务累计最多 **10 张**，不得使 Eagle 未启动时变成主采集路径。使用独立命令显式执行；不得自动绕过 `item_add`。
5. 禁止缺失图片、未加载详情、访问异常时提前提交 Eagle；要保留任务拥有的商品标签。不要代替浏览器解决登录/验证码/风控限制。
6. 已有回执时禁止新建同一商品重复入库，按错误阶段选择恢复命令；同一商品独占锁，核心工作流还受项目级 workflow/worker 互斥保护，批量串行执行。不同源码目录即使复用同一浏览器也不得并行采集；外部 Eagle GUI 不受该项目锁控制。
7. 输出路径优先级：**命令显式路径 > `ECOM_OUTPUT_ROOT` > `config/local.json.outputRoot` > 项目 `output/`**。历史 `data/captures.json.outputDir` 固定不迁移、不可被新默认路径覆盖。
8. 存储模式：默认 `storageMode: copy` 在 Eagle 归档后复制 `main/01.jpg`、`detail/01.gif` 等本地文件；可通过本机配置设置 `storageMode: eagle`，只保留 Eagle 原图与回执，**不再重复复制图片**。历史输出不会自动删除或迁移。
9. `copy` 模式生成 `detail/HTML.html`，相对路径引用、离线打开、GIF 原生播放；`eagle` 模式改由 Eagle Window Plugin 的 `eagle-plugin/index.html` 直接读取 `item.fileURL`，不生成本地图片目录或离线 HTML。拒绝覆盖人工定制 HTML，除非显式 `--force`。
10. OCR 是本地 RapidOCR 的可选后处理，可使用项目隔离环境或已配置的兼容运行时，分开生成 `商品ID-主图文案.txt` 与 `商品ID-详情页文案.txt`；未经人工核对的文本不视为准确原文。
11. 新商品在 Eagle 完整归档后**自动拼接 750px 详情长图**并验证回存；既有商品通过 `ecom finish <商品ID>` 继续。Eagle-only 首选 `ecom stitch-eagle <商品ID> [宽度] [--date YYYY-MM-DD] [--check]`：读取 Eagle 物理原图 → 哈希与顺序校验 → FFmpeg 拼接 → 仅成品 JPG 回存商品根目录 → 复验尺寸、哈希和分类。无需提前复制整套源图；原 `ecom stitch` 是本地副本兼容入口。拼接失败不改变原始采集状态。
12. 本地图片完整、Eagle 入库完整、Eagle 文件夹归档与后处理完成度分别报告。**本地补图不能伪装成 Eagle 已验证**。
13. 每次商品采集后调用 `eagle-archive.mjs` 创建/复用 `电商平台批量采集/<行业>/<商品ID>/主图` 和 `详情页`，通过 `item_add_to_folders` **只为已验证 itemId 建立分类关联**，随后再次只读 `item_get` 核对。失败保持 `receipt.archive.status=partial/needs_read_only_review`，不重发 `item_add`。
14. `archive <商品ID>` 以 Eagle 当前分类和真实物理素材核对，而不是把首次回执中旧 itemId 当作永久真相；`--check` 不写入，执行后保存独立当前快照到 `data/reconciliations/`，**原始 receipt 不改写**。旧日期目录可在迁移后按原回执回查；同 ID 多位置冲突必须停止；`export <商品ID>` 只供 OCR/独立源图交付等需要本地文件的场景。

## Eagle 原图复用与商品级顺序映射（兼容历史数据）

- 每个商品在本机保存 `data/product-maps/<ID>.json`（version 1）：`main/detail + order + sourceUrl -> Eagle itemId + resolution(imported/reused) + sha256`。同一 itemId 可对应多个商品/序号；`item.name` 是 Eagle 全局名称，不代表当前商品的逻辑序号。不得因外部商品名称不同而自动判缺图。
- 新采集在写入前建立目标分类、预取真实原始字节并核对 SHA-256；命中已存在实体，记录并核验目标关联与物理原图。历史 Eagle「使用原图」回执仍按原 itemId、目标归属及哈希证明结算。缺少证据或存在歧义记为 `needs_read_only_review`，不盲目补图。
- 若 Eagle 返回**明确的原 itemId**但尚未建立目标分类关联，可在记录提交意图后调用一次官方 `item_add_to_folders`，回读验证关联和哈希。不因一个未落库的 ghost itemId 猜测旧素材身份，也不修改共享素材的名称。
- 新商品完整映射保存时，以原子写入/独立历史副本更新本机映射，并将精简 `order->itemId` 信息写入 Eagle 主图/详情页文件夹的 `description`（保留其它已有说明）。Eagle 预览插件优先读取该信息；旧商品未映射时仍使用文件名兼容模式。
- 允许同一图片 ID 出现在多个逻辑位置：归档验收、长图和预览均以逻辑位置顺序为准，物理文件数可少于图片位置数。不得把多个位置折叠为一张长图切片。
- 历史商品先 `ecom reconcile-reused <ID> --check`，仅能以真实当前分类关联与已核实内容等证据恢复，再 `--apply` 保存映射；已完整商品可 `ecom map-eagle <ID> --check|--apply` 建立及镜像映射。不需要重采，也不修改历史 receipt。原格式重新编码仅保留为明确授权的特殊补救方法，**不是自动默认路径**。
- 这些映射绑定各电脑自己的 Eagle 素材库。PC2 的 `data/`、文件夹描述和 itemId **不通过 Git 同步到 PC1**，PC1 需单独核验和生成映射。

## 统一精确字节采集引擎（0.3.0）

- `ecom capture` 与 `ecom batch` 使用同一引擎，Node 24+；旧 `capture-v3` 和 `--engine v3` 为同义兼容入口，不再读取 `v3Experimental` 决定引擎。`--engine v2` 和 `--isolate-prior` 已退役。
- 指纹索引在新采集前自动初始化/增量刷新；`ecom v3-index --check [抽样数]` 只读诊断，`--build` 手动增量刷新，`--full` 手动重新哈希。索引位于本机 `data/fingerprints/v3-eagle.sqlite`，必须验证活动库身份，不能跨设备复制或未经核验改绑其他库。
- V3 预取诊断：`ecom v3-prefetch --check <已采商品ID>` 以浏览器一致性请求头读取 CDN 图片字节并与本机哈希索引比对，**不写入 Eagle**；`--cache` 只保存本项目 `data/v3-cache` 供调试，不导入 Eagle。CDN 返回格式与 URL 所标注编码不符时停下，不能直接认定为新素材。
- 正式 V3 任务先完整读取所有图片原始字节，再在 Eagle 本库锁下逐张执行：哈希精确匹配 → 当前 Web API 元数据 + 真实文件 SHA 校验 → 已有 ID 增加文件夹归属；未命中则将**同一份缓存原图**通过 Eagle Web API V2 `item/add(path)` 单次导入。不要修改旧原图的名称、元数据或文件内容。
- V3 `data/v3-jobs` 独立日志在任何官方写入之前持久化提交意图。遇到超时、接口不一致或不明结果即停止；不因为更换 API/MCP 通道而重发。整单成功以逻辑图片位置、文件夹、SHA-256 与后处理的独立验证为准。缓存暂不自动清理。
- 正式采集的 Web API V2 只读来源为当前本机 Eagle 41595；MCP 41596 继续承担文件夹与关联写入，V3 的读回可以使用 V2 元数据加独立物理文件校验，避免仅因 MCP 搜索延迟判缺图。每个正式商品或恢复任务前刷新索引；入库前比对全库图片 ID、物理文件大小、修改时间和数量，后续每次写入前检查库数量，精确命中项独立复核 SHA-256；同数量替换也会阻断预检。资源库发生外部变化时不冒险导入。
- 已通过 PC2 五商品真机试验：150 个逻辑位置完整、19 个位置完全复用 Eagle 原图，五张 750px 长图独立验证。仅当 V3 日志可证明零 Eagle 写入时允许使用 `ecom v3-resume --check|--apply <ID>`；原始回执不可重写，未知提交禁止重复调用。`ecom v3-resume-partial --check|--apply <ID> [原始完整URL]` 可恢复有提交历史的任务：V2 必须有可核对的提交前缀与显式未提交尾部；V3 必须有一致的独立事件日志。所有已提交位置先按真实 item ID、目标目录和 SHA-256 独立验证，只有明确未提交位置可新增写入。首次 V2 恢复提供原始完整 URL；只读预检通过后才执行。PC2 AA 实测 6/6 商品、301/301 位置、6/6 长图，其中 3 个 V2 历史任务保护 32 个既有位置、补齐 126 个未提交位置。
- 指纹索引的库存数量统一使用 `/api/v2/item/get` 所报告的可见素材 `total`，不要混用语义不同的 `countAll`；每次 Eagle 长图上传成功后将经 SHA 校验的成品纳入同一索引。外部认证资料图片要与真实商家详情图区分；CDN 实际编码与 URL 扩展名不同时，只有多次有界预取均返回相同原始字节且 MIME 有效才允许使用并记录格式差异，禁止隐式转码。
- 历史 V2 回执继续保留不确定批次及 `not_submitted_due_to_prior_uncertain_batch` 等原状态，按证据恢复，不重新启动 V2 导入；正式发布仍需独立设备、CI、实际新商品与原生插件窗口验收。

## 商品级行业分类独立阶段

- 分类任务先读 [INDUSTRY-CLASSIFICATION.md](INDUSTRY-CLASSIFICATION.md)；分类代码、规则版本、冲突处理、白名单发布及小范围迁移验收按该指南。已有 `manualLocked` 不因新增自动规则而覆盖；仅在用户明确授权更正具体商品时使用人工更正。新增类目不触发历史全量重算或无关商品目录迁移。

- 商品唯一分类来源为 data/captures.json.products[商品ID].classification，包含行业/子类编码、规则版本、证据、来源和人工锁定。原始 receipt 与历史淘宝 URL 不改写。分类不等于采集完整性。
- 商品标题按确切产品名词分类，AV、3C、mini 等泛词不作为行业依据；冲突或未知则 needs_review。人工锁定分类高于自动规则；本版无需 LLM API。
- ecom industry --check 只读预览；--apply 只修改业务分类；--list 查询；--set 手工改类并锁定；--sync-eagle 联动。原有 capture 与 verify-live --apply 只在完整商品验收后尝试自动联动，联动失败不影响采集状态。
- Eagle 仅同步带命名空间的 `采集行业｜...` / `采集子类｜...` 标签。只对独立验证过的商品首张 750px 长图设置标签；不导入或移动原图，不修改用户其它标签和文件夹。所有采集、验收、恢复及手动分类入口禁止自动创建或依赖行业 Smart Folder；`industrySync.status=synced` 表示标签已读回验证（`smartFolders: retired`，`smartFolderIds: []`）。
- 历史行业 Smart Folder 仅保留只读识别逻辑。本项目描述标识为 `ecom-image-capture:industry-v1:`；清理前必须核实具体 ID、父子关系、筛选条件和成员，保存快照，经明确授权后使用 Eagle 官方智能视图操作逐项移除。禁止普通文件夹/素材删除、直接修改素材库底层文件和盲目重复未知写入。标签写入前记录 `data/industry-sync` 事件并以 `industry_tags_verified` 验收。
- 未完成长图商品只登记行业，分类待同步状态不影响继续补图、去重和长图流程；PC1/PC2 各自维护 Eagle itemId、标签和历史智能视图清理证据，不跨机器复制元数据。

## Eagle 实体行业层级（当前主归档结构）

- **行业分类的主结果是整个商品 Eagle 文件夹的父目录**：`电商平台批量采集/<一级行业>/<商品ID>/主图|详情页`。一级行业由商品登记 `classification.industryCode` 唯一决定；二级子类仅为商品元数据和辅助筛选，不增加物理目录层级。未知行业进入 `待分类`。
- PC2 的 29 个原商品文件夹已按照成人用品 19、3C数码 8、服饰内衣 2 整体迁移；使用 Eagle 官方 `folder_update(parentId)`，不调用 `item_add`。商品、主图、详情目录 ID、图片关联及长图 ID 全部保留；原始 receipt、商品级映射、Windows 下 Eagle 库实体文件与旧本地交付路径均不修改。
- `scripts/eagle-folder-layout.mjs` 为唯一旧/新层级解析器；归档、补图、长图、V2/V3 路径均复用它。若同一商品 ID 出现在两个位置、行业目录名未知或行业 ID 冲突，必须停止并人工核验，禁止自动再创建同名商品目录。
- `ecom industry-folders --check [ID]` 只读；`--apply <ID>` 单商品迁移；`--apply --all` 将未归位商品逐个移动；`--rollback ID` 为只读回退资格检查，只有单独显式 `--rollback ID --apply` 才执行回退。任何真实移动都先在 `data/migrations/industry` 保存原父目录、商品/主图/详情文件夹 ID、商品根目录长图与源图片 itemId 集合，并在 `move_intent` 前持久化。RPC 结果不确定后只读复核，绝不直接重发。
- 迁移期间使用 `data/locks/industry-layout.lock`（独立保存归档历史）与 Eagle 资源库写入锁；已有正在处理的商品锁阻止迁移。旧版 `migrate-eagle` 仅合并日期根目录，已兼容行业嵌套，不能将商品展平回旧目录。
- `ecom industry --apply` 仍只更新分类元数据；`industry --set ID industryCode subcategoryCode` 会先保存人工锁定，再迁移已有商品目录，最后同步可用的长图行业及子类标签。若移动不明，分类登记保留为待同步，不重复调用 Eagle。
- **唯一目录展示为商品实体行业层级**。仅标记已验收长图的标签保留为辅助筛选元数据；禁止重新启用项目自动创建行业智能文件夹的旧逻辑。恢复/手工同步行业目录必须使用 `industry-folders` 命令。
- 新商品在页图读取完成后，按照人工锁定/规则识别结果选择行业并直接创建目标商品文件夹，不能先创建旧根级目录再移动。真实新商品再次完成采集的全链路验收仍属于发布回归，不能由目录模拟测试替代。

## 批量采集与当前状态对账

- `node scripts/ecom.mjs batch "链接清单.txt" --check`：UTF-8 每行完整 URL 或 JSON 字符串数组，最多 40 项；验证重复商品 ID、SKU、回执和跨批次未决任务，只读。不同或不明确 SKU 进入待检查；无 SKU 的新链接仍可保留完整原地址与证据。
- `node scripts/ecom.mjs batch "链接清单.txt" --apply`：串行调度，持久化输入 SHA、引擎与各商品意图；V3 每个正式商品和受控恢复前刷新索引。仅在子进程正常退出、回执/事件日志支持并且只读恢复预检通过时，允许一次逐位置恢复，不再运行原 capture。已完成同 SKU 商品也先现场验收。跨批次未决写入、活跃/未知商品锁、共享服务故障、未知退出和验收失败熔断；后续标记 `not_started_due_to_batch_halt`。多个未决任务时先独立安全恢复，不跳过障碍。读取重查仅限已知只读 API 的瞬态网络及 HTTP 错误，总预算内最多三次；Eagle 写入一律单次，保留请求操作、路由、阶段、超时与底层 cause。批次外层不叠加固定一小时超时，子流程预算以 `scripts/batch-core.mjs` 的 `BATCH_BUDGETS` 为准（当前 capture 外层/worker/recovery/read/index 分别为 1400s/1200s/2400s/240s/310s），宿主中断仍须检查持久化日志及实际进程。PC2 BB 两批 4 个新商品真实执行均完成：161 个位置、4 张长图；首个商品因 FFprobe 超时自动进入 postprocess_only，保持原图及原回执并成功补齐长图。两次遇到活跃批次锁时检查到同一批次正在执行，未重发；最终批次锁均正常释放。
- 新商品页面导航后 Chrome 执行上下文临时失效时，仅在原商品标签页进行有限次数 `evaluate_script` 重查；不重新打开商品、不重复提交 Eagle。
- `node scripts/ecom.mjs recover-duplicates <ID> --check|--apply`：**独立显式操作**，仅对 Eagle 部分验证且已有合规本地补图、数量不超过 10 的商品；核验 Eagle 全库完全相同的 SHA-256、旧提交 itemId 物理缺失、GIF 帧数/时序和像素后才可生成不同文件哈希的副本并单张回存。若提交结果不明确，保留独立日志停止，不自动重试。仅支持可证明无损处理的格式。
- `node scripts/ecom.mjs verify-live <ID> --check|--apply`：重新验证 Eagle 原始素材与长图实体、尺寸和 SHA-256，并按原回执/登记的存储模式验收；copy 模式还须本地编号图片哈希和离线 HTML 一致。只有完整才更新本地 `captures.json` 的最新完成状态；**历史 receipt 不改写**。
- `source-closeout AA|BB --check|--prepare` 分别只读检查/保存本机快照；`--apply <snapshotId>` 仅对快照中已独立验收的来源项增加目标关联并解除指定来源关联，记录逐项 intent/readback。目录名大小写不敏感且必须唯一，实际 ID 不变；未确认、未入快照或后续新增的项保留。禁止删除原文件或重复不明关联写入。PC2 BB 非空文件夹实测 4 个来源项已具备目标关联，解除来源关联后逐项核实原 ID、SHA-256、目标关联与商品交付，剩余 0 项。

## 产物结构（copy 模式）

`eagle` 模式不自动复制整套切片或生成依赖本地副本的 HTML。两种模式均保留登记及回执；升级及私有数据边界见 [安装指南](INSTALL-WINDOWS.md)。

```text
<输出根目录>/商品ID/
  main/01.jpg ...
  detail/01.jpg ...
  detail/HTML.html
  商品ID-主图文案.txt              # 可选
  商品ID-详情页文案.txt            # 可选
```

## 后处理、检查和恢复（均为现有脚本）

新分类与插件的完整 SOP 见 [EAGLE-ARCHIVE-PLUGIN.md](EAGLE-ARCHIVE-PLUGIN.md)。

```powershell
node scripts/html-preview.mjs --product <商品ID>      # 离线 HTML 独立重建
node scripts/ocr.mjs --product <商品ID>               # 可选 OCR
node scripts/recover-known.mjs <商品ID>               # Eagle 只读查重
node scripts/recover-direct.mjs <商品ID>              # 补图资格只读检查
node scripts/recover-direct.mjs --apply <商品ID>      # 经 Eagle 查重后显式本地补图，上限 10
node scripts/ecom.mjs recover-eagle <商品ID> --check   # 本地补图准备回存 Eagle 的只读检查
node scripts/ecom.mjs recover-eagle <商品ID> --apply   # 明确的单张回存及物理校验，不确定状态不重试
node scripts/ecom.mjs migrate-eagle --check           # 只读迁移规划
node scripts/ecom.mjs finish <商品ID>                   # Eagle 全部详情齐全后自动拼接 750px 长图
node scripts/lock-health-cli.mjs status
node scripts/reconcile-captures.mjs --check
node --test tests/*.test.mjs
```

异常处理以 [RECOVERY.md](RECOVERY.md) 为准；Windows 新机安装以 [INSTALL-WINDOWS.md](INSTALL-WINDOWS.md) 为准。正式规则不继承 `docs/HANDOFF-*` 中已废止的命令。


## 单商品与批次恢复统一、索引增量对账

- 历史 V2 复用读回限次重查目标文件夹，官方 Web API 可作物理交叉核验；确有候选且历史证据不足时，至多 10 个未确认逻辑位置使用内存 SHA-256 比对，不做直连交付或重复提交。记录真实提交意图、已应答提交位置、选中位置和核验数，区别于页面扫描数量。
- V3 `v3-index --build` 是增量刷新；--full 才是强制重哈希。以全量有效 itemId、物理签名（尺寸、大小、修改/创建/变更时间、文件身份等）和第二次完整清单为闸门；新旧 schema 兼容，旧签名不存在时重哈希。精确复用候选仍必须重新校验物理 SHA-256 与目标归档。外部 GUI 不可锁定；写入前只允许有限次对账，不确定写入不自动重发。
- 正式 `ecom recover --check|--apply ID [原始完整URL]` 复用逐位置部分恢复，Node 24+；单商品及统一批次均使用该协调器；完成后单独核验交付，已完成商品不会再次写入。任务级 workflow/worker 锁防止项目核心入口相互抢占，超时保留 review 证据，非确定写入必须停止。

- V2 原图入库和物理哈希共用 `eagle-current.mjs` 的 `verifyEaglePhysicalFile`：解析真实文件路径、统一 Windows/POSIX 路径分隔符、核对 itemId 所属目录及非空文件。禁止重复实现路径转义规则；物理路径回归必须使用真实本机文件，不得仅以 exists:()=>true 模拟。

## 统一去重与任务边界
- V3 原图和成品长图统一遵循原始字节 SHA-256 精确去重；写入前复核暂存文件、活动库、完整索引及目标成员。命中只关联已验证 ID，不改旧名称、旧文件、旧关联；未命中仅提交一次。不得关闭 Eagle 重复提示、模拟人工点击或使用感知哈希自动合并来冒充成功。
- 成品长图复用通过商品根目录描述中的 `[ECOM-LONG-MAP-V1] ... [/ECOM-LONG-MAP-V1]` 表达逻辑分段、真实 ID、原名、尺寸、字节数、SHA-256 与输入签名。保留原描述；更新意图先落盘，结果未知时只读验证，不重发。原有 V1 原图映射及未共享的旧命名长图继续兼容。预览与 verify-live 读取映射，原名属于多个商品时须明确目标商品；共享长图不覆盖原实体行业标签。
- 单商品及批次零写入导航恢复须绑定原始 URL 哈希、SKU（缺省 SKU 只允许完整原始绑定）、原回执引擎、浏览器端点和库身份；仅明确 new_page detached 且无其它写入证据时有界恢复一次，实际采集仍使用统一引擎。旧任务有提交意图时仅走只读预检及受保护的逐位置恢复；未确认写入仍熔断。
- `node scripts/ecom.mjs batch-status` 只读核对持久化日志、运行 PID、锁及登记状态，不启动任务；日志部分完成和当前登记完整必须分开报告。历史排除只接受原回执、证据、事件日志、映射一致的终态。
- PC2 隔离库实际验证两个合成商品：8 个逻辑位置含长图、4 个真实实体、第二商品 4/4 复用且 0 次新增素材请求；未持续观察原生窗口。正式库切回后仍为 3521 个可见素材，3469 个符合索引条件的图片实体全部可用。此证据不替代实际新商品、跨机及原生插件完整验收。

## 浏览器占位图、V2 中断证据与长图安全收尾

- 新扫描仅排除已完成加载且实际 currentSrc 等于选中 URL、naturalWidth=naturalHeight=1 的详情占位图；在 scan.excludedOnePixelDetails 记录实际证据。未加载、0x0、URL 不一致、普通 GIF 或 HTTP 错误本身都不足以排除商品图。
- eagle-batch 对传输、读回异常记录 failureStage/outcomeUncertain/halted/unsubmitted，持久化先前验证记录、当前批次意图与返回 ID；只标记后来未进入提交的尾部，禁止重发未知批次。旧式终端 submitting/acknowledged 回执必须满足严格连续批次、选图顺序、原始 ID 汇总和错误证据，恢复仍逐位置对照 CDN 精确原图与实际目标目录。
- FFprobe 只读进程 ETIMEDOUT 重试一次（15s -> 30s），其它错误、FFmpeg 输出和 Eagle 写入不据此重试。V2 批量遇全量原图、归档及映射已证实完整的具体 FFprobe 长图超时，且无活动锁/未知子进程，可通过 stitch-eagle --check 确证 ready 或 already_complete 后执行一次仅长图 finish（已有完整长图则不写），再 verify-live 独立验收并更新登记；失败继续熔断，不重发旧写入。
- 不把新的扫描选择覆盖历史 receipt。历史已提交位置若为被确认的非内容像素，仅可按 S7 独立、完整验证的排除与映射兼容流程处理；无充分证据时只报告待恢复，保留现有素材和回执。

## C2 素材证据与只读交付视图

- `capture-policy.mjs` 统一 browser source validity：valid / noncontent / unknown。只有 complete=true、currentSrc 与选中 URL 完全相同、有效自然尺寸为 1x1 的详情图才具有非内容正向证据；主图不按此规则过滤，HTTP 404、0x0、未加载或 URL 不一致均不证明非内容。选图回执保存排除证据。
- 提交状态与内容状态独立。V2 每个批次先保存提交意图，验证物理文件时保存 SHA-256、字节数及路径；下一批提交前持久化已核验位置。单位置哈希失败保留同组已证实记录并停止后续批次；完成映射阶段对已保存的 SHA-256 再核对，冲突不覆盖历史摘要。
- `projectVerifiedDelivery` 为纯只读视图，保持原始 source/order/name，派生连续 displayOrder 和 V1 预览格式；未决写入、身份/哈希/目录冲突、未知内容等不产生完整预览。仅明确从未提交且没有历史身份或意图的已证实非内容位置可从只读视图排除；不承担任何历史写入结算、持久化修改或恢复授权。
- 新采集在发布商品映射前调用 `projectCompleteSnapshot`，对已有严格校验的独立完整实物快照与原始图数、身份、哈希、V1 compactMap 比对。当前原始商品映射结构和 Eagle 插件不变；历史回执仍走旧严格路径。历史已提交不明非内容源通过 S7 独立证据契约进入受控恢复，C2 投影本身仍不授权排除。保留不可变回执、既有物理素材及官方 API 读回保护。

## C3 源素材前置检查与局部零写入故障（历史 V2 诊断）

- V2 仍以浏览器模拟浏览选图，选中位置必须与实际加载的同一资源对应。统一沿用原有 CDN 尺寸/质量后缀归一规则；记录 loaded_exact / loaded_variant / unresolved、实际 URL 和自然尺寸，变体加载不证明选定原地址字节一致。扫描在原时间预算内只复访未加载元素。
- 在 Eagle 建目录及导入之前调用 `preflightSourceMetadata`（v3-prefetch.mjs 中的独立共享只读函数，不启用 V3）：选中位置最多512，默认并发3、单请求8秒、总45秒，重复 URL 只检查一次，仅 HEAD、不读取图片正文、不缓存图片、不跟随重定向。保留 sourcePreflight 的原位置、HTTP 状态、MIME、声明长度。HTTP200且图片 MIME/长度元数据符合要求为 reachable，404/410 为 unavailable，其它为 unknown。所有可达才是 metadata_ready；同源有健康响应且仅明确404/410、无未知结果才是 local_unavailable；其余 needs_review。HEAD 不是 GET 或原始字节证明，也不能据此认定非内容资源。
- 本轮局部隔离仅适用于实际子进程明确退出 code=2、uncertainProcess=false 且 receipt.phase=incomplete_before_eagle / eagle=not_called、无 images、批次、返回ID、Eagle 目录、映射、归档或V3任务证据。局部 HEAD 失败还必须与完整浏览器观测逐名称、类别、位置、URL 对应。使用既有 zeroWriteLocalScan 日志语义，保留旧批次未知写入的全局阻断，不重发原采集。
- 新 `capture.mjs --dry-run` 是扫描+元数据检查，Eagle not_called、不写正式回执。新预检不能解决已写入不明的历史任务；不可重写历史来源或商品状态，亦不能用只读检查解除旧批次阻断。
- 已观察到 Chrome 实际网络200、Node GET/HEAD 404 的同地址差异；浏览器原始响应交付路线仍需通过受支持的工作区文件权限及原始字节/格式/哈希验证。权限拒绝不得绕过，不扩大下载策略。浏览器字节诊断已经过真实验证，生产交付仍默认关闭；不改变 V1 映射、插件、默认 V2 或 V3 实验开关。

## C3 后续：浏览器响应与隔离的历史实现边界（旧写入及隔离入口已退役）

- `browser-response.mjs` 通过项目专用 Chrome MCP 官方文件根授权取得已加载的精确响应。必须验证唯一 GET 200、实际 currentSrc、MIME、文件魔数、实际尺寸、原响应与暂存 SHA-256。URL 扩展名不同不能伪装格式。限制10张、单张30 MiB、合计100 MiB；不发独立图片 GET。新试验任务可用 Eagle 官方路径导入，必须记录原始 URL 及实际格式、同哈希回读；旧未知提交仍禁止重发。只读诊断使用 `--dry-run-browser-responses`，`browserResponseFallback` 默认 false。
- `batch-isolation.mjs` 为显式授权的新输入提供单一旧 V2 传输故障的隔离检查。旧回执/日志/目标目录与已提交来源受保护，API 服务代际及连续目录快照稳定，新输入只允许不同的全新商品。批次开始、每商品实际写入前、独立验收后及批次结束都检查证据；任何漂移、旧来源重合、其它阻断或锁不明均停止。未指定 `--isolate-prior ID` 的常规批次不改变既有阻断。旧任务继续 incomplete，绝不推导旧未知位置为未提交。

## Eagle 提交确认专项实证（2026-11-27，历史缺陷与 S3 实现）

独立 Eagle 测试库使用普通合成 PNG 验证：24 个不同哈希素材通过 MCP 单图/8 张批量及 Web API V2 单图路径导入；同名异内容分别保留；3 个已有指纹匹配项通过显式 ID 关联，新实体数为 0。不能仅依据接口确认耗时或小型库实验认定某接口在生产环境必然更可靠。

重复 URL 测试中，MCP 在约 34ms 返回成功及新 ID，新实体 PNG/metadata 落盘、Web V2 ID 直查及哈希验证成功，但正式可见清单、MCP 直查和两接口目标目录成员均无该 ID；超过 4 分钟仍未结算，操作者确认原生重复添加提示持续存在。这证明接口应答、实体暂存、用户选择及正式入库是不同阶段，不能用单纯延长读取窗口解决交互等待。历史商品的同类现象与该机制相符；其余源地址 404、FFprobe 和连接器异常仍分别核实，不把所有历史失败归因于一个弹窗。

S3 实施前制定的确认协议要求：

1. 保留独立逻辑位置、源字节哈希、已提交意图、应答 ID 与最终真实 ID；临时/等待选择/结果未知不得标记 verified 或推导为从未提交。
2. 新图验收至少要求原图哈希、非删除状态、正式清单及目标目录的实际成员关系、预期新增数量一致；复用要求已有真实 ID、哈希一致、新目录关联、原目录保留且无重复实体新增。直查和 metadata.folders 不是独立成员证据。
3. `verifyEagleById` 实测存在误接受临时 ID 的缺口，修复时审查 `validateEagleCandidate`、`resolveV3ExactMatch`、恢复保护位置、V2 复用确认、长图验收与索引更新的共同证据契约；不能仅更改一个函数或固定增加等待时间。先建立复现测试，再以有界只读轮询、正式成员与库存/哈希稳定证据结算；未知写入停止，不自动重发。
4. 保留现有索引库存一致性闸门及原始回执保护。只在独立测试库验证普通、跨 URL 重复、同名异内容、主动复用及未结算/延迟/明确终结场景。Web API 重复导入对照、完整 V2/V3 综合实测仍未完成；不启用生产 V3，不扩大浏览器响应或直连下载策略，不重写 V4。

### S3 实现及边界

Web V2 路径重复导入同样触发重复提示；用户选择复用并确认后，实际旧 ID 正式进入目标目录，库存保持24，临时文件删除，但临时 ID 仍可直查残留 metadata。ACK、实际交付 ID、残留清理状态必须分别记录。

V3 `verifyEagleById` / `validateEagleCandidate` 现要求无 ID 过滤的独立可见清单成员和实物 SHA；目标文件夹分页查询作为正常逐位置证明，未归类候选才查全库。新导入和复用须两次稳定读回与预期可见总数匹配，旧名称/原关联保留，行和总数事务提交；整单结束再次对账全库身份/物理签名。未确认的应答进入 needs_read_only_review，不写入索引/verified，不自动重发。`acknowledgedItemId` 与实际 `itemId` 区分；已有只读恢复以受保护的实际 ID 或唯一精确目标成员核验，不以残留 ID 阻断已证实的实际素材。V2 分批在保存已验证记录前独立枚举目录（批内缓存，必要时 Web 交叉查询），显式旧 ID 关联前后验证原成员，长图回存需连续实际成员与 SHA；V3 长图索引同步校验完整可见库存。默认引擎、历史回执、映射格式不变。S3 已通过自动化和真实只读回放，不代表正式混合导入、性能及跨主机验收通过。详细证据见 REPORT-S3-CONFIRMATION.md。

### S5 真实隔离链路验证

S5 已完成修复后本机合成HTTP源→真实Eagle→商品映射/长图/独立指纹库链路：V3混合6位（2新、4复用）；V2新图两批3+2；750×2112长图回存及独立索引更新、重复只读检查；同像素不同PNG元数据及无损WebP均被实际接受为不同字节实体。最终34个可见实体/34个SHA/34条索引，原24条及全部旧关联保留。不得将这两种编码的结果推广成Eagle所有格式判重规则，不自动使用感知哈希合并。全量283/283、审计148/148、自检通过。S5为小型合成源实验，不证明真实天猫Chrome/CDN、生产大库性能或跨机已通过。`stitchEagleProduct` 支持显式 `productMap` 以隔离工作根，省略时沿用原有默认行为。正式库切换、恢复和实验开关启用均不属于S5验收。证据见 `runtime/eagle-lab-20261127/REPORT-S5-LIVE-E2E.md`。

### S7 历史源与库绑定证据契约（2026-11-30）

- `historical-source-evidence.mjs` 保留完整原回执摘要、原 SKU/位置/URL、只读浏览器观察及响应证明；只能通过显式登记产生历史源 sidecar，不覆盖原回执。加载时复验完整序列、摘要和真实活动库身份。原始响应的 MIME、文件魔数、尺寸、字节及 SHA 仍按既有有界验证，真实内容不因 HTTP404 或历史未结算而被排除。
- `excluded_noncontent` 只表示有效交付排除；旧提交仍 historical_uncertain、requestOutcome=not_inferred。仅精确已加载 1×1 详情且无旧验证身份/应答/哈希、无冲突实物时适用。任务事件、映射、旧原始 order、有效计数和连续 displayOrder 由独立证据约束；历史映射读取/保存验证不可变 sidecar，预览镜像仍为 V1。其余已提交内容以实际目标成员和 SHA 证明，任何未决阻断全部新写入；不自动提交历史缺失内容。既有同名长图缺标记时仍不重复导入；独立重拼精确 SHA 对账及 verify-live 完成登记。
- `library-relocation.mjs` 提供显式同父目录重命名恢复：经严格匹配旧索引实体物理签名/摘要、明确缺失 ID、新活动库真实目录身份及稳定全量清单后，保存备份/暂存/迁移证据并事务切换本地索引。历史商品映射和恢复日志仅在已验证迁移凭据与当前目录身份相符时接受旧路径；默认不放宽任意库身份。不得改写历史回执、覆盖/移动 Eagle 文件或删除 SQLite sidecar。
- 正式场景已实测历史 1×1 排除至 32 张有效原图、既有长图重拼精确匹配及登记 complete；真实内容场景取得浏览器字节并核对 15 个旧位，S7 当时仍有 1 个未知内容无法匹配，保持 blocked、26 个明确未提交位未写入；S8 后续已完成个案结算。此结果不等价于全部历史任务已恢复或全部生产异常已覆盖。该历史阶段未改变当时的默认引擎、实验开关、插件文件。详见 RECOVERY 与本机运行报告。
### S8 历史正式交付收尾（2026-11-30）

原七商品与额外历史占位图商品已逐一验收 complete，254个有效原图位置及8张长图，缺失/无效均0。唯一真实内容缺失位经独立、明确的单位置补救授权及原字节/正式目标成员/库存证据验收，之后按标准恢复入口补齐明确未提交尾部。保留既有长图及历史回执、旧日志、源证据；不推断历史未知请求终态，不将单次补救授权推广为通用重试策略。全量回归289/289、公开审计151/151；默认采集引擎与实验开关不变，未扩大自动化写入范围。
