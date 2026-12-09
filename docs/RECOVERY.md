# ecom-image-capture｜异常恢复 SOP（当前权威版本）

**原则：先检查既有回执及现场，再决定执行命令；绝不删除回执来重新入库。** 普通用户先读 [用户手册](USER-GUIDE.md)；Node 24+ 的统一历史恢复优先使用 `ecom recover --check`（不写 Eagle，但可更新本机索引），以下旧底层命令仅用于符合其证据条件的兼容任务。0.3.0 起新写入统一使用精确 SHA-256 去重，Node 24+；旧回执仍按原状态与提交证据处理，旧隔离及 V2 新采集入口退役。

| 现场与证据 | 正确动作 | 严禁 |
|---|---|---|
| `incomplete_before_eagle`、`eagle=not_called`、`leftPageOpen=true` | 检查现有商品标签，必要时以用户完整 URL 在**同一标签**中导航，随后 `ecom resume <ID>`（会复用保存的输出根目录） | 新建另一个采集任务并绕过旧回执 |
| `new_page` 明确返回 `Navigating frame was detached`，无保留标签、无图片/入库/映射证据 | 核对原始完整 URL 和 SKU、原库身份、任务锁；新回执要求 project/shared 模式、原始 URL SHA-256、SKU、引擎、端点及库绑定一致；统一用 `node scripts/ecom.mjs resume-detached "<原始完整URL>"`（旧 -v3 命令为兼容别名）。单商品或批次只在明确零写入时有界执行一次；无 SKU 必须有完整原始 URL 与环境绑定；旧无绑定回执仅允许显式符合证据的 project 兼容恢复。入口校验登记、回执、配置及目录不存在，先保存原字节和 SHA-256 至独立备份，再进入统一引擎采集。已有备份或其他证据时拒绝 | 删除回执、伪造 leftPageOpen、自动重复恢复、处理未知 Eagle 提交 |
| 页面显示“访问异常提示” | 停止 Eagle 提交，确认专用 Chrome 登录与当前页面；必要时等待用户在专用浏览器完成正常访问，再复用标签 | 自动破解验证码或绕过风控 |
| `eagle=may_have_submitted` 或 `uncertain_no_retry` | Eagle 结果不明确。只读查已有素材、记录 itemId 和回执 | 重新提交整个 `item_add` |
| `eagle=partially_verified` | 先等待/只读重查；用 `recover-known.mjs <ID>` 按名字唯一匹配；本地已安全补图时可以先执行 `ecom recover-eagle <ID> --check` | 用数组位置关联素材 |
| Eagle 重查确认为少量缺失 | `recover-direct.mjs <ID>` 只读判定，再 `--apply`，最多累计 10 张；回存 Eagle 单独执行 `ecom recover-eagle <ID> --apply` | Eagle 离线时改脚本批量主采集；超过 10 张或不确定提交再次重试 |
| `phase=success`、HTML 未生成 | `html-preview.mjs --product <ID>`；人工模板需要显式 `--force` 才能覆盖 | 重新采集同商品 |
| OCR 出错或不存在 | 检查独立 OCR 环境并只运行 `ocr.mjs --product <ID>` | 将原始图片标记失败 |
| 异常退出或索引落后 | `lock-health-cli.mjs status` 和 `reconcile-captures.mjs --check`；仅在确认情况后使用现有 `--apply` | 强制删活动锁、回执、历史目录 |

## 三种状态不混淆

- **Eagle 完整**：商品预期图片位置（类别 + 顺序）均唯一映射到已验证 itemId、正确文件夹与可读取物理素材；复用原图可保留旧商品名称，同一 itemId 允许多位置引用。
- **本地交付完整**：`copy` 模式要求原登记输出目录的预期副本可读及对应哈希/HTML 一致；允许标注最多 10 张的独立直连补图。`eagle` 模式不要求自动复制整套图片，不以缺少本地切片判失败。
- **后处理完整**：HTML、OCR、长图单独报告；其失败不影响已经交付的原图。

## 安全恢复规则

优先使用现行统一恢复入口。历史底层 `recover-known.mjs --apply` 与 `recover-direct.mjs --apply` 属于兼容流程，会在保留独立原文件备份后更新本机工作回执；不要将其描述为只读，也不要用它们绕过历史已提交位置保护。现行逐位置恢复、verify-live 的原始回执保护规则不因此改变。

1. 同一商品不重复执行正式 `capture.mjs`；回执存在必须先只读诊断。
2. 对已有商品使用原 `data/captures.json.outputDir`，不要把路径自动变更到项目 `output/`。
3. Eagle 回读出现延迟时，执行器只重试只读 `item_get`，不得重试 `item_add`。
4. 当 Eagle 查重结果非唯一、工具离线、原始图片 URL 非允许的 HTTPS CDN、已有同编号文件或待补图片超过十张时，脚本直连补图必须拒绝执行。
5. 所有直接补图保留独立记录。不能因为 `localStatus=complete` 就把 `eagleStatus` 或 `phase` 伪造成完全成功。
6. 历史目录、人工 HTML、浏览器 Profile、Eagle 素材库、工作区外软件及 Git 记录均不能作为常规清理对象。
7. PC2 真实案例：Eagle 返回 itemId 或 GUI 显示并不足以证明实体落库；必须 `item_get` + `.info` 文件存在、尺寸/哈希核验。遇到回存日志 `submitting` 与空实体时，停止所有自动重试。已发现同一图片内容可能存在于**其它商品**目录，Eagle 全库去重/已有素材引用可能导致原商品缺图与错误分类；只比对当前商品内部素材不足以排除重复。不要将另一个商品的图片直接重命名、覆盖或强制重新导入，也不要在没有独立商品序号映射的情况下把旧商品命名的素材算作本商品完整。
8. 当前 Eagle 归档路径为 `电商平台批量采集/<一级行业>/<ID>/主图|详情页`；旧日期路径仅供历史定位。PC2 29 个商品已使用官方 `folder_update(parentId)` 整体迁移，商品目录及其主图/详情目录 ID 未变。原始图片不重采、不复制，长图仍在商品 ID 根目录。
9. V2 的跨商品完全重复文件（GIF、PNG、JPG 或静态 WebP）可在受控直连本地补图（每商品≤10 张）后，使用 `ecom recover-duplicates <ID> --check` 做 Eagle 全库 SHA-256 对照及旧 itemId 物理缺失检查；只有确认可恢复才显式执行 `--apply`。副本改变字节哈希但须保留 GIF 动画帧、时序和真实像素；任意未知提交结果都停止。不能以此断定 Eagle 内部去重算法已被完全定位。
10. 已核验原图和长图、但历史 `data/captures.json` 仍标记不完整时，使用 `ecom verify-live <ID> --check` 再 `--apply` 更新当前索引状态，保留原始失败回执。批量任务使用 `ecom batch <urls.txt> --check|--apply`；已有完整同 SKU 商品先独立复核；不完整商品不得重新采集，统一批次仅允许符合下文证据条件的受控恢复，绝不覆盖旧回执重采。

## Eagle「使用原图」的优先恢复路径

先确认商品已有 Eagle 分类、记录了原始图片 URL / 顺序，并查看是否有重复弹窗或关联到当前分类的其它商品命名素材。不要直接调用 `recover-direct` 或重新编码。

1. `node scripts/ecom.mjs reconcile-reused <ID> --check`：在原本不完整的商品上，只读核对缺图位置与目标目录已有原图的 SHA-256、独立补图哈希（若已有）、原 Eagle itemId，无法唯一确定就停止。
2. `node scripts/ecom.mjs reconcile-reused <ID> --apply`：仅保存已证实的商品级映射，绝不调用 `item_add`。若映射完成，调用 `node scripts/ecom.mjs map-eagle <ID> --apply` 将序号信息写入 Eagle 分类文件夹说明以供窗口插件读取。
3. `node scripts/ecom.mjs archive <ID> --check`：按映射核验全部逻辑位置；`stitch-eagle --check` 核验长图。若长图已存在但缺乏原生成标记，报告 `existing_eagle_targets_no_retry`，不得重复提交。
4. 检查 `verify-live --check` 与 `captures.json` 状态时需区别**已完整的逻辑映射**和**主图分类中的历史无关附加素材**；未受本任务授权，不清理其它用户原有 Eagle 分类。原有 `recover-duplicates` 仅在无法安全复用且获得适当授权后作为备用工具。

## 统一恢复入口与并发边界

- 优先 `ecom recover --check <ID> [原始完整URL]` 或 `ecom recover --apply <ID> [原始完整URL]`。首次旧 V2 部分任务需完整原 URL；已完成商品即使使用 --apply 也只读验收。Node 24+ 执行统一证据保护恢复，不改变本机配置；保留原回执与协调器事件日志。--check 允许更新本地指纹缓存，但不写 Eagle；--apply 只有只读预检全部通过才执行一次恢复并独立 verify-live。
- 旧 V2 ghost ID：先有限次目标文件夹读回与 Web API 实物交叉验证，允许最多 10 个未确认源位置的内存哈希比对，不保存直连图片。已提交位置仅映射或读取，未知/歧义绝不重发 item_add。
- 指纹 --build 先读取完整清单，依据文件身份与物理签名增量复用哈希，读取第二份清单验证未改变才原子切换 generation；旧行缺少签名会一次性重新计算。--full 可明确强制重哈希；候选最终仍重新验证真实字节和目标文件夹。新增/替换/删除导致的漂移可在新写入前有限刷新；写入阶段发生变化或结果不明只允许记录并停止，不能自动重试写入。
- 核心入口共享 `data/locks/workflow.lock` 与串行子任务 `workflow-child.lock`。遇超时或不确定退出先查看 `node scripts/lock-health-cli.mjs status`、owner.json、review.json、商品锁、旧 V3 意图日志及现场。仅确认进程已退出、所有未决写入已查证后，才可使用现有 --archive-stale workflow-child（先）/workflow（后）；不得自动释放未知任务。此锁不能阻止 Eagle GUI/其它软件的独立写入。

## 统一引擎状态与历史恢复边界

- 本机专用：`data/fingerprints/v3-eagle.sqlite` 为可重建只读索引的本地缓存，`data/v3-cache/<ID>/` 为原始字节缓存；`data/v3-jobs/<ID>.json` 和 `<ID>.events.jsonl` 是必须保留的提交意图日志。
- `planned/prefetched/matched` 表示尚无图片导入提交；`reuse_link_intent` 表示可能提交过分类关联；`import_intent/import_acknowledged` 表示可能提交过不可幂等的 Eagle 入库；`verified` 只表示实体文件和逻辑位置完全验证。意图不确定时进入 `needs_read_only_review`，**不得再次调用 item/add**。
- 本机 `data/v3-locks` 是 Eagle 库级互斥，正常释放后归档锁文件；若意外中断残留，先核实进程和每个意图日志，不能简单删锁重做。
- Eagle Web API 与 MCP 的读取不一致时，以**同一个有效 ID 的当前 Eagle Web API 返回值、资源库物理素材 SHA-256 和正确文件夹关联**为判据；MCP 查询为空只是诊断信号，不代表可重发。
- 若外部 Eagle 库数量变化、索引非完整、CDN 返回编码变化、缓存被篡改或 GIF 动画不符，停止影响的导入部分。重新建立本地只读索引后再重新评审，不能自动重复已提交的请求。
- 用户历史商品 `1005836374256` 的 V2 原始回执与失败证据保留；即使 P0 已找到被复用的原始 GIF，正式完成状态仍以 `reconcile-reused` 映射、`archive --check` 和详情长图实物检查为准，不可只凭指纹匹配宣布完整。
- V3 有独立 `ecom v3-resume --check|--apply <商品ID>`：只有原始回执存在、完整事件日志证明**从未调用 Eagle 导入或关联写入**、商品图片序号和 URL 一致、Eagle 当前索引数量与缓存匹配，才允许基于同一商品安全继续；已提交过任何 `import_intent` / `reuse_link_intent` 一律拒绝重试。原始失败回执不改写；收尾仍需 `verify-live --check`，完整后 `--apply` 更新登记。
- 新增 `ecom v3-resume-partial --check <ID> [原始完整URL]` 与对应 `--apply`：支持严格可证的 V2 部分提交（首次须完整原 URL）以及 V3 部分任务。先 `v3-index --build`，检查日志、回执、SKU、目录、缓存和当前库；所有旧提交位置必须先取得确定的物理文件、SHA-256 与目标目录关联。只有明确没有提交意图的剩余位置允许写入；未知旧提交不能重新调用，即使 API 通道改变也不能。`--check` 不写 Eagle。完成后单独 `verify-live <ID> --check` / `--apply` 更新当前登记；原始 receipt 不改写。
- V3 的部分恢复入口若全部原图位置在持久化事件中已验证，按原 ID/哈希/目录重建并核验商品映射，报告 `resumeStage: postprocess_only`，不重新预取或进入原图导入。copy 模式仅补齐缺少的本地副本和项目生成的 HTML，冲突文件和人工 HTML 不覆盖；eagle 模式无本地副本要求。`verify-live` 独立验收交付后才登记完成。
- 长图 `rendering.json` 证明仅处在渲染阶段时，可在新子目录重新渲染，旧文件保留；存在 `submission.json` 时，已提交部分必须由实际名称、ID（已知时）、尺寸和 SHA-256 证明；结果不明时不得重发，只允许确证从未提交的 prepared 部分继续。没有有效标记的历史冲突仍须人工对账。
- V3 批次遇到可恢复失败最多走一次 `v3-resume-partial` 的检查与应用，完成后独立 `verify-live`；子进程超时、仍在运行、无证据或跨批次未决任务时熔断。2026-11-24 BB 真实批次中 FFprobe 渲染超时发生在长图提交前，队列自动刷新索引并检查 postprocess_only 后安全补齐长图，38 个原图位置与原回执哈希均保持。外层调用返回活跃批次锁时，应按既有进程与日志回读，绝不因调用结果异常启动重复批次。来源收尾的 `data/source-closeout` 快照和事件日志须保留，关联写入失败以实际目标/来源关联和实体哈希只读核对，禁止直接重复提交。
- 下述为旧版本历史验收记录；0.3.0 起 `ecom capture-v3` 是统一 capture 的兼容别名。PC2 五商品试验及 2026-11-24 AA 六商品真实收尾（301 个图片位置、6 张长图）通过，V2 部分提交续采与 V3 零写入恢复也已实测；BB 4 个新商品（161 个位置、4 张长图）通过新版 V3 两批真实采集，且实际 FFprobe 超时的仅后处理自动恢复及非空 BB 来源快照收尾已通过；不确定写入的逐位置恢复通过模拟回归，但跨主机、并发和真实丢失提交响应场景仍未全部验证；不得将历史测试替代本版本实际验收，也不清理真实原图或历史映射。

## 行业分类异常恢复

- 先执行 ecom industry --check [ID] 检查商品级分类，再用 --sync-eagle [ID] 恢复已验收商品的 Eagle 行业/子类标签；不创建智能文件夹。禁止将分类异常当作缺图重新采集。
- 人工更正：ecom industry --set <ID> <industryCode> <subcategoryCode>，写入人工锁定。只移除本项目的旧行业标签，保留全部其它 Eagle 标签和原始图片。
- incomplete 或没有已验收长图的商品返回 pending_long_image，分类可登记但不得发布代表图；未知商品名词为 needs_review，自动采集仍正常。
- Eagle 标签写入结果不明时，先核查 `data/industry-sync/<ID>.events.jsonl` 与当前 Eagle 标签；未确定前不重新执行不确定写入。旧行业 Smart Folder 已停用自动创建；历史视图清理或回退仅在明确授权、独立快照和官方操作验证下进行，不通过重复采集恢复视图。
- 分类前的商品登记快照保存于 runtime/industry-backups，恢复只针对受影响分类字段，保留期间其它采集信息修改。

## 商品行业文件夹迁移恢复

- 行业主目录现为 `电商平台批量采集/<一级行业>/<商品ID>/主图|详情页`。迁移时保存 `data/migrations/industry/<商品ID>-*.json`，含原父目录 ID、目标父目录 ID、商品目录与主图/详情目录 ID、根目录及子目录的原 itemId 集合。
- 如果 `folder_update` RPC 中断、不确定或存在 `move_intent` 但缺少 `move_verified`，先 `ecom industry-folders --check <ID>` 和 Eagle 当前 `folder_get`，再人工核对该迁移快照；**不要重新调用 --apply 或尝试第二次移动**。其他商品无需因此重采。
- 回退前先执行 `ecom industry-folders --rollback <ID>`（只读），确认当前父目录、原目录 ID、原 itemId 关联与迁移快照一致；只有另行显式执行 `--rollback <ID> --apply` 才会将商品文件夹移回原父目录，且保留已创建的行业目录，不做删除清理。回退后分类数据仍是原行业，可能暂时存在位置不一致，后续需统一补正。
- 人工重新分类 `ecom industry --set ID industry subcategory` 现会移动整个商品目录；写入失败时保留人工分类与待同步标记，不可误报全流程完成。行业/子类标签仅辅助筛选，旧行业 Smart Folder 不再创建；不需要重新生成长图或重复导入原图。

## 常用只读命令

```powershell
node scripts/check-environment.mjs
node scripts/captures.mjs list
node scripts/recover-known.mjs <商品ID>
node scripts/recover-direct.mjs <商品ID>
node scripts/lock-health-cli.mjs status
node scripts/reconcile-captures.mjs --check
```

除上述被代码保护的恢复入口外，`docs/HANDOFF-*` 与 `references/legacy/` 只作为历史诊断记录，不作为执行脚本来源。

## 物理路径误判的恢复规则

若首批已有有效 Eagle 原图及目标目录关联，但回执显示 material missing，先调用共用物理校验 `verifyEaglePhysicalFile` 只读复核，区分真实缺失与路径处理错误。修复校验后保留原始回执，使用 `ecom recover --apply` 保护已提交位置并续做有明确未提交证据的尾部；已完成商品不得重采以验证修复。真实入库回放与完整新商品 V2 一次成功验收必须分别记录。

## 旧版中断回执及已确认占位像素

当 Eagle item_add 传输异常后旧回执仍显示 terminal submitting/acknowledged，不等于该批次没有提交。修订后的 buildLegacyRecoveryPlan 以连续的持久化批次、名称、返回 ID 汇总及 Eagle 异常记录推导保护范围；没有明确通过检查的前缀不得重发，后续零提交尾部也只能在受保护位置全部核实后继续。新回执会保留已验证前缀以及 outcomeUncertain 和未提交尾部。

若浏览器证据证明某一历史源是已加载的 1x1 像素且 URL 对应 404，重新扫描只读验证实际有效图片数；不可改原始回执、删除占位位置或假造物理图/哈希来通过既有验收。历史非内容源排除使用下文 S7 独立证据及全链路验证；不能仅凭 404、尺寸推断或修改预期来结算。

对于完整原图的 V2 FFprobe 超时，优先单次只读探测重试；如仍失败，由批次在确切证据、无不确定进程且长图只读预检通过时尝试一次 finish，随后独立 verify-live。其它超时/写入不明不自动重试。外层调用报告活跃 workflow 锁时检查现有实际批次，尤其保留已开始的任务，不重发调用或清除活动锁。

## C2 执行现状与继续边界（历史实现记录，现行规则以采集契约为准）

新的页面观察判定已抽离到 `capture-policy.mjs`，实际新采集的完整映射发布前使用统一只读交付视图。批次验证时即时持久化实物哈希证据，复验不得覆盖此前不同哈希。模拟测试验证无提交意图的正向非内容证据可生成连续 V1 预览序号；既有 V1 预览插件不改。该视图对旧提交未知、既有 itemId 或哈希冲突严格停在 needs_review，不能被用作实际恢复批准。

历史任务仍以现有 `ecom recover --check|--apply` 为执行入口，不允许仅用新扫描替换原始回执、删除原位置或重新发起 capture。旧提交批次内的非内容占位位置使用 S7 独立、可审计的证据登记和持久化兼容流程，不能用只读视图直接排除。不能借其他接口、脚本、通道绕过被拦截的操作。保留现有素材、映射、回执及待恢复状态，继续执行不依赖该受限步骤的验证工作。

## C3 前置源地址异常（历史 V2 诊断）

`capture.mjs --dry-run "<完整URL>"` 可检查实际浏览器选中位置及 HEAD 元数据，读取 status / scan.browserReadiness / sourcePreflight，不创建或改写正式回执，也不调用 Eagle。metadata_ready 只说明元数据可达；local_unavailable 必须保留缺失位置，不将404/410当作非内容图片排除。若已明确在 Eagle 前退出，仍按已有安全页面恢复流程处理；不要重跑已存在回执的整单采集。

批次只可跳过已证实的零写入、进程明确退出的商品局部故障。未知写入、未知进程、共享服务异常和旧批次未决仍须保守阻断；经授权并满足下述独立 V2 隔离证据时，才允许另一个限定输入的全新商品批次。C3 的 HEAD 新预检不会修改旧 receipt，不会将已有失败任务标记完成或自动释放阻断项。

当 Chrome 显示成功但独立原图请求失败时，区分浏览器实际加载地址和独立请求结果；优先验证受支持的原始响应字节读取能力、原图格式/尺寸及 SHA-256。Chrome DevTools MCP 响应文件写入如报告不在配置的 workspace roots 内，应按正常工作区授权流程处理，不通过其它路径、权限提升、截图或替换图片来规避。未经完整原始字节与历史保护位置证据验证，不执行恢复 apply。历史占位图仅可按下文 S7 证据流程处理。

## C3 原响应验证与限定新批次隔离（历史记录，旧隔离选项已退役）

使用 `node scripts/capture.mjs --dry-run-browser-responses "<完整URL>"` 验证浏览器真实加载的响应。项目专用 Chrome DevTools MCP 通过官方 `--filesystemRoot` 只授权 `runtime/browser-responses/<商品ID>-<本次UUID>`，不扩大根路径；仅精确唯一 GET 200、与浏览器实际 currentSrc 一致、类型/尺寸/真实字节和 SHA-256 可核验才接收，保留实际 MIME 与扩展名。最多10张、单张30 MiB、总100 MiB，保留原响应与暂存文件的哈希。默认 `browserResponseFallback:false`，诊断不入库；新任务显式试验的本地路径导入必须持久化证据且读回同哈希，不能将新诊断补写进旧回执。历史未知提交仍以原始提交记录为准。

`ecom batch <独立输入> --check --isolate-prior <旧商品ID>` 只读评估单一旧 V2 transport incident 的隔离资格；经用户授权且检查通过才允许同一输入执行一次 `--apply --isolate-prior <旧商品ID>`。要求旧日志有明确终止时间、API 端口所有者与全部 Eagle 进程启动晚于此时间、旧回执/日志/文件夹 ID 与实物哈希快照连续一致，所有新商品尚无登记/回执/任务、不同于旧商品；核对 workflow lease 和无其它阻断。写入前检查与旧已提交来源（含变体）不重合并复核快照，验收后复核，任何变化立即停止。普通批次仍阻断，旧任务仍 incomplete。不得将进程重启或不存在精确匹配文件作为旧未知提交未发生的证据。无官方持久队列终态证明时不得重发旧写入；任何外部 GUI 活动引起证据变化均停止。外层工具报告失败/活跃锁时必须检查实际批次日志，不重发。

## 重复添加提示导致未结算提交

2026-11-27 独立合成样本实验，Eagle 原生重复添加提示持续存在（操作者现场确认）；MCP 已返回 success:true 及新 ID，且新 ID 的实际图片字节、metadata、Web V2 按 ID 直查存在，但 MCP 直查及正式可见清单、目标目录查询均不包含它，超过 4 分钟仍未结算。修复前 V3 单 ID 验证器会误接受这类临时实体。不要以接口应答、文件落盘、metadata 的 folders 字段、工作流锁释放或直查存在推断已完成。

恢复流程：先确认当前活动库及提交所属目标，保留原始回执/intent/ack、真实字节哈希及前序已验素材；仅在用户授权的测试库/素材范围内由操作者处理已识别的重复提示（优先「使用已存在文件导入」，不覆盖）；之后只读复核正式清单、实际目标成员、原 itemId/新 itemId、实物哈希及原有关联、数量和稳定性。若选择复用，应验证原 itemId 已新增目标关联、未额外生成重复可见素材；若新 ID 已终结为独立导入或仍未决，分别记录实际结果，不能假定都复用。另存独立结算日志，不将旧 needs_review 改成伪造的成功。无明确终态时停止后续导入，不重发或擅自关闭弹窗、重启 Eagle、清理内部文件或改全局重复提示偏好。测试期间不得对正式库执行索引刷新/恢复写入；库切换前先结算测试任务并复核目标。

### S3 后的结算判据

用户已真实确认 Web V2 重复导入，原 ID 进入目标文件夹、原物理文件及关联保留、总数不变，临时实体消失但 ACK 仍可直查残留元数据。区分 delivery_reused_verified 与 ack_metadata_residual：残留记录不作为正式素材，也不是再次提交或手工删除的依据。V3 新导入仍要求真实新 ID 可见且库存 +1；主动复用要求原成员和新关联可见、库存 +0。若未知导入最终实际 ID 不同，在刷新当前真实库索引并通过已有逐位置恢复 check 后，仅凭唯一真实目标成员、原始 SHA 和保护日志结算；保留 acknowledgedItemId 和最终 itemId，历史 receipt 不改写。旧 MCP 未确认请求仍不得重发。S3 实现已通过自动化及真实只读回放，未做新的实际导入；正式恢复和切库仍须单独按现场证据核验。

### S5 后的现场恢复停点

Web旧重复导入真实复用关联稳定，临时ACK直查及物理目录现均不存在；旧MCP请求目标仍空，临时ACK及物理目录均无，但不能推断为主动取消或从未提交。S5独立新样本均已结算，库存34、34个不同SHA、独立索引一致，三份历史商品回执和四份旧重复实验记录原哈希保留。S5 当时正式库尚未切回；后续 S6–S8 已完成本批正式恢复。现场恢复仍须单独批准后，先核验现场无待决重复提示、活动库身份/锁/历史记录及测试库存摘要，再切换并只读检查正式库。只通过既有恢复入口，在已提交位置全部证明后继续明确未提交尾部；不重新采集旧商品、重发旧批次、擅自启用V3或清理测试库。见 `runtime/eagle-lab-20261127/REPORT-S5-LIVE-E2E.md`。

### S6 正式恢复与剩余保护位置

正式库已验证一件受控恢复：8 个历史保护位置、25 个明确未提交位置、33/33 原图及长图和映射完整，原回执未改。后续真实内容 HTTP404 与历史 1×1 占位图分开处理，禁止重放未知提交。

### S7 历史源证据与非内容结算

1. 按原始完整商品 URL（含 SKU）执行 `node scripts/capture.mjs --dry-run "<原始完整URL>"`，保存完整观察 JSON 到本机 `runtime/`。若需要真实已加载浏览器字节，则用 `--dry-run-browser-responses`。不得直接构造排除清单或伪造观察。
2. `node scripts/historical-source-evidence.mjs --check <ID> "<原始完整URL>" <runtime观察JSON>` 核验原回执身份及完整证据。授权后用 `--record` 登记不可覆盖的 `data/reconciliations/historical-source-<ID>.json`。该步骤不写 Eagle、不修改原回执；仅支持尚未创建恢复任务的原始历史商品。
3. `node scripts/ecom.mjs recover --check <ID> "<原始完整URL>"` 刷新指纹并逐位置核对。正向证明的历史详情 1×1 像素才可登记 excluded_noncontent（不得有原验证身份/应答 ID/哈希；同名实物出现即停止）。原始 historical_uncertain 不改写，requestOutcome 保持 not_inferred。已取得的浏览器真实字节可以用于 SHA 精确读回；获取源字节不证明旧提交终结，不能把未知内容变成未提交。
4. 预检报告 protected/pending/excluded，若有 blocked，另存 `historical-preflight-<ID>-<UUID>.json` 并停止。仅所有非排除保护位均完成精确正式成员与哈希核验时，经授权调用 `recover --apply` 一次，续补明确未提交位置；不重发旧提交或排除占位。新日志、映射、预览、交付、拼接及登记保持可审计：原始位置全部保留；有效数量与展示顺序连续；插件 V1 格式不变。
5. 已有同名长图且缺提交标记时，恢复流程保持 `existing_eagle_targets_no_retry`。先独立 `verify-live --check`；必要时仅在本机独立 runtime 目录用当前有效详情原图重拼并比对现存长图精确 SHA-256，不向 Eagle 重复导入。实物、计划尺寸、正确关联和交付全部通过后，使用 `verify-live --apply` 更新当前登记，不伪造长图提交标记。若精确内容比对不一致或未明，保留待核查，不覆盖。

实测：一件 33 历史位置商品经证实排除 1×1 占位、15 个实物保护位、17 个未提交位，32/32 有效图片及 750×31310 长图通过独立验收；同名已有长图和重新拼接 SHA-256 完全一致。另一商品真实内容源为 WebP（790×1200），15 个保护位通过，唯一历史未知内容全库精确匹配为零，S7 当时26 个未提交位置未执行，保持 needs_read_only_review；S8 后续已完成个案恢复。具体产品 ID 和证据只存本机运行报告。

### S7 同一 Eagle 素材库目录重命名

使用 `node scripts/library-relocation.mjs --check <旧.library路径> <新.library路径> [明确缺失ID逗号列表]`，先核对同一父目录、旧路径不存在、新活动库真实路径和物理身份、原索引及稳定的完整清单。没有授权、低于 95% 原索引实体精确身份/哈希匹配、存在变化的旧实体、未明确列出缺失 ID、活动库变动均停止。确认缺失不涉及当前保护位置后，经授权 `--apply`，保留旧 SQLite 备份、独立暂存库和 prepared/complete 证据，再以 SQLite 事务切换当前 generation；不操作 Eagle 素材或修改原始回执。出现中断时先查实际 DB generation、备份、暂存库及迁移证明；只有证明未安装且暂存数据仍完整时，才可显式传入已保留的迁移 UUID 继续。完成后历史库绑定通过当前目录物理身份和独立迁移证据核验，不是任意路径别名；旧来源收尾快照等仍按各自严格边界验证。不删除 WAL/SHM 或手工改库路径。实测成功后新库指纹可正常刷新。该历史阶段的默认引擎与实验开关未变。
### S8 最终现场结算与停点

2026-11-30 原七商品及额外历史商品均独立 `verify-live --check` 通过，共254个有效原图位置、8张长图，缺失与无效均0，登记 complete。真实内容缺失个案在用户明确批准单个位置的独立补救写入后，以已取得的真实响应字节、旧记录完整性、目标目录、稳定实际库存与既有实体证据约束一次写入；经独立成员、物理 SHA 与数量验收后，按既有 recover 流程补齐明确未提交尾部。既有长图通过实际重拼 SHA 比对后保留。原始回执与旧提交日志未改写，旧请求终态仍 not_inferred。不得重跑该批商品或将个案脚本、授权或进程重启证据推广成普通未知写入的自动重试规则。该历史阶段的默认引擎及实验开关未变；完整本机证据保存在最终验收报告。
