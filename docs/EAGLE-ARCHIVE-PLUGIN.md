# Eagle 归档闭环与手机详情页窗口插件

本说明与 `docs/PIPELINE-RULES.md` 配套。项目仍只支持已适配的天猫/淘宝商品页面；以下操作不替代网站登录、Eagle 许可证或素材来源核验。

## 1. 单商品采集的完整闭环

默认入口：`node scripts/ecom.mjs capture "<完整商品链接>"`。

1. 使用完整 URL 扫描；从网页取得主图及详情图的明确顺序。
2. Eagle MCP `item_add` **按最多 8 张分批提交，每张原图仅提交一次**；`item_get` 根据确切的素材 ID、实际文件路径和尺寸回读。新素材核验名称；Eagle「使用原图」时按商品图片位置映射到共享的真实 itemId，保留旧素材原名。
3. 通过 `scripts/eagle-archive.mjs` 自动建立/复用 `电商平台批量采集/<行业>/<商品ID>/主图|详情页`，用 `item_add_to_folders` 仅建立文件夹关联，不重复下载图片，不删除原分类。
4. 再次只读回查每个素材是否处于正确的 Eagle 子文件夹；`receipt.archive.status` 必须为 `complete` 才视为分类闭环完成。
5. 完整采集后自动拼接 750px 长图并回存商品根目录；Eagle 入库、本地副本、归档、长图、HTML 和 OCR 独立记录。任何一步不完整不得伪装成成功。

归档命令仅查询和移动**文件夹关联**，不会调用 Eagle `item_add`：

- `node scripts/ecom.mjs archive <商品ID> --check`：只读检查，不创建目录。
- `node scripts/ecom.mjs archive <商品ID> [YYYY-MM-DD]`：补分类、读取 Eagle 当前真实素材并保存独立对账快照；原始 receipt 不改写。
- `node scripts/ecom.mjs stitch-eagle <商品ID> [宽度] [--check]`：直接从 Eagle 原图拼接，仅成品 JPG 回存 Eagle 商品根目录；默认按图片常见宽度，超长自动分段。
- `node scripts/ecom.mjs export <商品ID>`：只在需要 OCR 或独立源图交付时复制原图到本地，不重新采集。
- `node scripts/ecom.mjs migrate-eagle --check|--apply`：旧日期根目录合并工具，已兼容新的行业嵌套结构，不会把行业文件夹展平。
- `node scripts/ecom.mjs industry-folders --check [ID]`：只读检查商品文件夹行业归属；`--apply <ID>|--all` 通过 `folder_update(parentId)` 迁移整个商品目录，保留主图、详情页和长图原 ID。移动前保存目录及全部 itemId 关联快照，不调用图片导入。
- `node scripts/ecom.mjs recover-eagle <商品ID> --check|--apply`：只回存已经本地校验的缺图并单独保存日志；不确定的 `item_add` 禁止重试。
- `node scripts/ecom.mjs finish <商品ID>`：历史商品在 Eagle 全部图片齐全时补做 750px 长图。

**失败处理：** Eagle 返回素材 ID 不等于确认落库。PC1 Eagle 已实测「重复添加提示」在等待处理时不会产生可回读的实体文件；先检查 GUI 是否有该弹窗，仅对任务内已授权测试素材选择恰当处理，其他既有素材不可擅自覆盖。对 `item_add` 状态不确定的批次，先通过 `item_get` 查证，严禁自动重复提交。对 `folder_create`、`item_add_to_folders` 状态不确定的写入也先只读检查。GIF 等动态素材必须校验实际可读及帧信息，不把本地直连补图冒充 Eagle 完整。

### 新增：Eagle「使用原图」无需重复入库

- `node scripts/ecom.mjs reconcile-reused <商品ID> --check|--apply`：对历史商品中可证明复用的图片位置建立映射，**零次 item_add**。只保存本机 `data/product-maps/<ID>.json`，不改变原图文件和初次失败回执。
- `node scripts/ecom.mjs map-eagle <商品ID> --check|--apply`：从完整的 Eagle 原图现状生成/核验商品级映射，并将紧凑顺序信息写入「主图」「详情页」文件夹 `description`。如果文件夹已有其它文字说明，原文保留。重复运行应幂等。
- 同一 Eagle itemId 可以在不同商品的 `详情页` 目录里共享。映射描述仅保存逻辑序号和原始 ID，不复制图片，也不重命名全局素材。新采集自动处理可唯一核验的复用；无法唯一确认时保留待核验，而非继续导入重复副本。
- 插件的 `html3.html` 与 `eagle-plugin/index.html` 源码由 `node scripts/build-eagle-plugin.mjs` 同步；项目 Chrome + Eagle 实物联合预览测试不等于已经安装到 Eagle 原生窗口。PC1 更新主线后需要对本机库与插件分别验收。

## 2. 两种本地存储模式

在本机 `config/local.json` 中配置：

```json
{"storageMode":"eagle"}
```

- `copy`（默认）：维持传统的 Eagle 归档 + 本地 `main/`、`detail/` 副本 + HTML。
- `eagle`：Eagle 是唯一常规图片库。采集回执与分类索引仍保存在项目 `data/`，不再自动复制图片至 `output/`，也不生成依赖本地切片的离线 HTML。插件直接读取 Eagle `fileURL`。
- 只有 OCR、外部软件或交付独立图片才按需执行 `ecom export <商品ID>`。**拼接不用 export**：`ecom stitch-eagle <商品ID> [宽度] [--check]` 直接读取 Eagle 原图，自动按高度分段，生成 JPG 并回存 Eagle 商品根目录；旧文件不自动清理。

## 3. Agent 直接读取 Eagle 拼接

PC1 已用独立 Eagle QA 商品实测，PC2 已用完整 50 张真实商品详情图实测：不依赖复制整套切片，也不调用 Eagle 的手动拼接窗口。FFmpeg 路径来自本机配置，推荐使用可解码动画 WEBP 的 FFmpeg 9+；Eagle 自带 6.1 对部分动画 WEBP 解码失败，勿直接覆盖官方依赖二进制。

`ecom stitch-eagle <商品ID> --check` 先确认 Eagle 当前分类、连续编号、物理文件与 SHA-256；执行时保留 `data/stitch-eagle/` 下可追溯的成品与提交状态，向商品 ID 根目录导入长图并回读。若目标已经存在、发生同名或出现不确定提交状态，则停止自动重复写入。原始详情切片不更改；本地 `ecom stitch` 作为独立图片副本的兼容入口。

## 4. html3.html / Eagle 窗口插件

`html3.html` 是统一 UI 源码，保留普通文件夹选择、拖入、手机连续预览和缩放。运行在 Eagle 插件窗口时，额外显示「从 Eagle 加载」。

使用官方 `eagle.folder.getSelected()`、`eagle.folder.getById()`、`eagle.item.get()` 和 `item.fileURL`；优先读取「详情页」文件夹 description 中的商品级序号→itemId 映射（其他原有描述保留），按逻辑序号预览，包括同一 itemId 多位置复用；未映射的旧目录继续按 `Tmall-<商品ID>-detail-001` / `Taobao-<商品ID>-detail-001` 文件名兼容排序。读取文件不会复制、覆盖 Eagle 原始图片。

在 PC1 或 PC2 项目目录执行：

```powershell
node scripts/build-eagle-plugin.mjs
```

生成：

- `eagle-plugin/manifest.json`
- `eagle-plugin/index.html`
- `eagle-plugin/logo.png`
- `release/Eagle-Detail-Preview-<manifest.version>.eagleplugin`（当前开发候选为 0.3.0，旧版保留）

**V0.1.2 的 PC1 Eagle 4.0 原生实测**：通过 Eagle「插件 → 开发者选项 → 导入本地项目」选择 `eagle-plugin` 文件夹注册，插件会出现于「开发」分类。已验证 3/3 张详情图片读取、原生弹窗、100%→150% 缩放。**仅复制文件到插件目录，在运行中的 Eagle 不一定完成注册**；或者用 Eagle 的安装/打包功能安装 `.eagleplugin`。仅开发测试时可将插件文件夹置于当前 Windows 用户 `%APPDATA%\\Eagle\\Plugins\\ECOMPREVIEW26`，需根据 Eagle 当前版本重新加载/重启后才可能出现在插件菜单。

### V0.2.0 同类目连续浏览

- 选中一个商品的拼接长图后打开插件，进入**长图模式**；从「详情页」文件夹、商品目录或编号详情切片进入时，保留**切片模式**（商品目录内明确选择长图则进入长图模式）。两种模式均支持同类目相邻商品翻页。普通浏览器中的文件夹选择/拖入功能不变，不显示 Eagle 翻页按钮；V0.2.2 中具有可核验 Eagle 原始身份的拖入可恢复商品导航。
- 左侧显示当前类目目录位置与上一页/下一页。←/→ 与按钮走同一个异步流程，↑/↓ 保留滚动；编辑控件、缩放滑块及带修饰键的组合按键不被截获。翻页成功回到顶部、保持缩放；首尾禁用，不循环、不跨类目。加载期间禁用翻页按钮，忽略按键自动重复与过期响应。重新点击「从 Eagle 加载」按当前选择重建队列。
- 范围为当前商品真实父行业目录中的商品子文件夹，沿官方 Folder.children 返回顺序建立会话快照。计数是目录位置，不冒充 Eagle 主窗口筛选后的视觉排序。没有可证明行业目录的旧素材仍可单商品预览。每次只查询目标商品，跳过已知缺失或歧义目标并明确提示（在本次会话中保留跳过记录）；接口故障则保留当前画面并可重试。素材库切换后须重新加载。
- 长图模式依据项目既有 `Tmall|Taobao-<商品ID>-detail-long-<宽度>w[-partN]` 命名及真实目录成员识别 JPEG；选中的宽度优先，其余商品在无该宽度时优先750px，再选最小可用宽度。分段按数字排序、作为同一商品页显示，拒绝重复、内部断号、单独一个 part 或整图/分段冲突；仅靠命名无法证明外部删除了最后一个分段。切片模式仍优先 V1 映射，支持共享 ID 多位置及密集展示序号，保留 GIF。
- V0.2.0 的浏览通过官方只读 Plugin API（folder.getSelected/getById、item.getSelected/get、library.path）获取当前数据，不移动/修改 Eagle 文件，不改变采集、拼接和指纹协议；不查询全库，不预先解码其它商品长图。V0.2.1 只额外调用官方窗口/目录导航 API。

### V0.2.0 验证与安装

PC2 使用真实库中同一行业的5个相邻商品，项目 Chrome 内模拟 Plugin API，共32次翻页（16次方向键、16次按钮），真实长图解码、页码、缩放保留及归顶全部通过；另通过27个 V1 映射切片的真实文件解码。该验证不是 Eagle 原生窗口测试。安装包使用同一插件 ID；请通过 Eagle 的正常安装/本地项目导入入口更新，原生窗口重新打开后确认版本、按钮、左右键与缩放。原生验收需单独记录；回退可使用构建前保留的 V0.1.2 包，不重采素材或回滚项目数据库。

### V0.2.1 当前商品定位

- 「在 Eagle 中定位」绑定最后一次成功显示的商品根目录 ID，而非最初选中的素材、当前主窗口选择或类目队列索引。长图及切片都打开商品根目录；切片同时验证详情子目录的实际归属。可识别的旧商品目录即使不具备同类目队列也可定位；普通浏览器、无可靠商品目录身份的旧素材不显示定位入口。
- 点击时复核当前库路径、目录 ID、商品名称和父级、必要时复核详情子目录归属；调用官方 [folder.open](https://developer.eagle.cool/plugin-api/api/folder)，若支持则调用 [app.show](https://developer.eagle.cool/plugin-api/api/app)（Build18+），有界读取 getSelected 核验唯一目标目录。打开目录和唤起主窗口是两个结果：唤起失败仍可确认目录，未读回目标不得标记定位成功，不自动重发。
- 该按钮不关闭预览、不改变滚动/缩放/队列或重新读取图片。定位与翻页、重新加载互斥；本机文件选择清除定位身份；库切换清空队列及定位身份。若定位后从插件菜单重新进入且仍选中同一目标目录，保留当前预览一次；明确点击「从 Eagle 加载」仍重建上下文。
- 商品目录本身含主图、详情页等下级目录。Eagle 原生「[显示子文件夹内容](https://en.eagle.cool/support/article/show-subfolder-contents)」可在父级集中查看其内容；公开 Plugin API 未发现强制开启/展开子目录的专用接口，沿用主窗口的现有展示设置，必要时由用户在 Eagle 内勾选，不改内部配置、不模拟操作该开关，不改变素材关联。
- V0.2.1 在 PC2 真实文件 + Chrome 模拟 Plugin API 中复验同类目5个商品的32次翻页（按钮16、方向键16）、32次长图定位及1次切片根目录定位；27个映射切片解码正常，定位未新增图片查询，返回后预览保持。已通过官方安装入口安装并核验实际 manifest/HTML/logo。原生 Eagle 窗口曾取得实际截图，但远程前台焦点不稳定，未可靠完成原生定位和30次翻页验收；此项仍须现场完成。V0.2.0 安装包及旧安装文件保留，可通过正常 Eagle 安装入口回退。

### V0.2.2 拖拽来源识别与统一加载

- 以前的 drop 入口无条件清除商品定位和浏览队列，再加载为本地文件。新版先检查拖入文件是否具有当前库的真实原始路径：兼容宿主提供的 `File.path` 和 Electron 29+ `webUtils.getPathForFile`（若宿主提供 Node require），两种路径冲突时拒绝关联。不修改宿主安全设置或使用未公开的拖拽 MIME 协议。
- 仅以当前库 `images/<itemId>.info/<文件>` 原始路径提取候选 ID；通过官方 `eagle.item.getById` 核验 ID、原图路径、存在状态、格式、可用的实际文件大小及归属，再用指定商品目录的实时查询核验有效预览序列。不依赖文件名、主窗口选区、哈希相同或临时副本推断拖拽来源；不扫描全库。每次最多识别64个文件/单素材64个关联目录，文件夹身份读取按本次请求缓存。
- 拼接长图必须属于唯一商品根目录，保留拖入的宽度族、完整分段；切片必须属于唯一有效详情页目录，有 V1 映射时以 itemId 映射为准（包含复用旧文件名），没有映射时保持原命名规则。多文件必须全部属于同一商品、模式和宽度族，歧义、混拖、删除或移动、错误大小、未知路径、接口故障均回退离线预览并提示；不偷偷选择其中一个商品。普通目录拖入仍只读直属文件。
- 识别成功复用 `commitEagleSource` 与现有商品加载、队列、定位机制：重建真实类目队列、保留缩放、归顶。请求 token、库身份与定位互斥保护旧响应，切库不恢复旧控件；新的加载/拖入可以替代尚未完成的识别。拖拽身份不能验证时，不显示翻页/定位；可手动选中 Eagle 原素材再点「从 Eagle 加载」。
- 验证：新增10项拖拽自动测试；PC2 Chrome 使用实际磁盘文件 CDP 拖拽（5个 Eagle 长图、1个映射详情切片、1个外部同名文件）全部通过，另复验32次翻页、33次定位、27个实际切片解码。Plugin API 和 Electron 路径提供器为模拟，不能当作 Eagle 原生载荷的证据；当前 Eagle 原生窗口状态变化，未能稳定完成从素材网格拖入插件的操作。已安装 V0.2.2；原生拖拽仍待实际验证，若宿主仅提供临时副本或无路径，保留离线模式，不扩大权限。保留 V0.2.1 包及安装备份以便回退。
- 官方依据：[Eagle Item API](https://developer.eagle.cool/plugin-api/api/item)、[Electron webUtils](https://www.electronjs.org/docs/latest/api/web-utils)、[Electron File.path 变更说明](https://www.electronjs.org/docs/latest/breaking-changes)。

### V0.3.0 候选：简洁界面与可移动预览

- 保留独立左侧控制面板、同类目翻页、商品定位、Eagle/本地加载、原有共享素材映射、60%–160% 缩放。界面使用统一浅灰画布、白色面板、蓝色强调；删除重复标题、常驻操作说明和正常状态的冗长文案，保留错误/异常反馈。
- 鼠标或触控笔按住手机预览或画布拖动，横向移动手机、纵向浏览长图；触摸屏保留原生滚动，也可用手机上方拖动手柄。缩放及窗口尺寸变化按可用画布限制横向位置，超宽时可拖动横向滚动区域。拖动不修改文件或素材。
- 「居中」仅恢复横向位置，不改变缩放或纵向浏览进度；「重置缩放」独立恢复 100%。同类目翻页仍归顶，保留缩放与横向位置。手柄聚焦时 ←/→ 微调横向位置、Home 居中，不触发商品翻页；其他普通方向键行为不变。
- 700px Eagle 最小窗口保持双栏，更窄的普通浏览器采用单栏。保持普通文件拖入与画布内部拖动相互独立；取消、失焦、改变尺寸均结束当前拖动。预留滚动条宽度，防止长图载入时首次拖动跳位。
- 构建、自动回归和独立 Chromium 实际指针拖动已通过；0.3.0 早期安装记录并不证明最终候选 HTML 与当前安装一致。本轮确认本地插件包 manifest、logo、HTML 三个成员与复查基线源码一致，原生安装内容及拖动、翻页、共享长图验收仍须单独验证。不得将浏览器模拟 Plugin API 当作原生验证。

## 5. 验收标准

- 全部 Eagle 已验证素材的分类关联准确；名称、itemId、文件路径及实际文件存在。
- 初次采集以 `receipt.archive.status=complete` 表示当次分类成功；历史补图通过 `ecom archive <商品ID> --check` 查询 Eagle 当前实物，新的 itemId / 格式替换保存在独立快照，保留原始 receipt。缺图、重复名称和无实体文件都不得视为完整。
- 长图拼接的前置是 Eagle 当前分类图片序号连续、实物可读、哈希可核、FFmpeg 与 FFprobe 可用、根目录没有同名长图。超过 65,500px 分段；GIF/动画 WebP 只以静态首帧写入 JPG，原动图不变。目标导入状态不明确时不得自动重复提交。
- 插件：使用真实选中目录，检查切片映射、GIF 播放、长图与分段顺序、缺图提示、缩放及重新打开；在原生窗口至少连续30次用按钮和左右键翻页，核对真实商品及首尾禁用、上下滚动、滑块焦点和快速切换；长图和切片各在翻页后点击定位，核对 Eagle 主窗口唯一选中当前商品根目录、返回预览状态不变、子目录内容展示沿用原生设置。V0.2.2 额外检查实际从 Eagle 拖入其他商品长图后上下页、方向键、定位及类目归属，另测试分段、切片、外部同名文件与多商品混拖；若宿主缺少可核验路径则确认离线提示及手动加载回退。浏览器模拟测试不得冒充 Eagle 原生窗口验收。
- 两台电脑分别运行 `node --test tests/*.test.mjs`；插件构建运行 `node scripts/build-eagle-plugin.mjs`。PC2 可额外使用 `node tests/eagle-plugin-browser-smoke.mjs <详情页文件夹ID>` 做 Chrome 模拟测试，**该模拟不能替代 Eagle 原生窗口测试**。
- 发布到 GitHub 前：运行 `node scripts/audit-public.mjs` 与 `node scripts/package.mjs --tag <新标签>` 的公开包核验；不推送本机配置、素材与回执。Git commit 和 push 均须单独授权。
