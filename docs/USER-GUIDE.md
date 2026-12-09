# ecom-image-capture 用户操作手册

[返回首页](../README.md) · [部署、升级与卸载](INSTALL-WINDOWS.md) · [本机配置](../config/README.md)

适用于普通用户和能访问本机项目的 AI Agent。以下命令在含 ecom.cmd 的项目根目录运行，示例使用 PowerShell；也可用 node scripts/ecom.mjs 替代 .\ecom.cmd。命令中的尖括号是占位符，替换为真实值后再执行。下文 `ecom …` 为上述两个入口的简写，并不要求全局安装 ecom 命令。

## 1. 日常准备

打开 Eagle 及目标素材库 → 启动官方 MCP Server → 启动/复用专用 Chrome → 正常登录天猫 → 检查环境 → 采集 → 验收 → 浏览或后处理。首次按[安装指南](INSTALL-WINDOWS.md)完成 setup。

```powershell
.\ecom.cmd browser start
.\ecom.cmd doctor
.\ecom.cmd help
```

browser start/status 仅适用于默认 project 模式；shared/autoConnect 按其配置准备浏览器。doctor=ready 不证明网站已登录或商品已完成。不同源码版本不得同时使用同一 Profile 发起采集。

## 2. 单商品采集

正常 CLI 支持 HTTPS detail.tmall.com/item.htm?id=... 商品链接；从商品页面复制用户完整原始 URL，保留 SKU、跟踪和来源参数，不改写成简化链接。其他平台不视为已支持。

```powershell
# 先扫描页面，不向 Eagle 导入
.\ecom.cmd scan "<完整原始天猫商品链接>"
# 对尚未登记的新商品执行一次正式采集
.\ecom.cmd capture "<完整原始天猫商品链接>"
```

如需指定本地输出目录：

```powershell
.\ecom.cmd capture "<完整原始天猫商品链接>" "D:\MyEcomAssets"
```

程序准备浏览器与 MCP、扫描实际加载的主图/详情、分批入库、核验实物及分类；完整原图归档后尝试自动拼接 750px 详情长图。已有回执或未决写入须按恢复流程处理，不重跑整单。

## 3. 批量采集

准备 UTF-8 文本 urls.txt，一行一条完整原始商品 URL；也支持 JSON 字符串数组文件。单批最多 40 个有效链接；文本允许空行和以 # 开头的注释，不能添加未支持的平台链接或重复商品 ID。

```powershell
.\ecom.cmd batch "urls.txt" --check
# 核对预检与原清单，确认真实入库范围
.\ecom.cmd batch "urls.txt" --apply
```

统一精确去重引擎串行队列，每商品保留回执和状态。已完成同 SKU 商品先独立复核；旧失败回执、共享服务故障、未决写入或未知进程不能盲目继续。仅程序证明符合有限例外条件才允许其他商品继续。批次失败不等于所有商品均未写入；不重复提交不确定操作。见[采集契约](PIPELINE-RULES.md)与[恢复 SOP](RECOVERY.md)。

## 4. 查看结果和存储模式

| 功能 | 默认 copy | 可选 eagle |
|---|---|---|
| Eagle 原图及分类 | 有 | 有 |
| 本地图片副本 | 自动保留 | 不自动复制 |
| 离线 HTML | 自动生成 | 不自动生成 |
| 本机登记、回执、映射 | 保留 | 保留 |
| 详情长图 | 完整归档后自动尝试 | 同左 |
| OCR/独立图片交付 | 使用本地副本 | 按需导出 |

在 config/local.json 设置 "storageMode": "copy" 或 "eagle"，保持其他配置。旧商品按原记录处理，切换不会自动迁移/删除旧数据。输出路径规则见[配置说明](../config/README.md)。

Eagle 中查看 `电商平台批量采集/<行业>/<商品ID>/主图` 和 `详情页`，已核验长图在商品根目录。未知行业进入「待分类」，不直接修改 Eagle 库内部文件。

```powershell
.\ecom.cmd list
.\ecom.cmd verify-live <商品ID> --check
.\ecom.cmd archive <商品ID> --check
```

data/captures.json 是本机登记，data/runs/ 保留原始回执，data/product-maps/ 保存逻辑图片位置与 Eagle itemId 的映射。同一实体可被多商品复用，不因旧名称不同而改名或重复导入。实际交付与初次回执是两个视角；不得编辑旧回执制造成功。

copy 模式通常得到：

```text
output/
  商品ID/
    main/
      01.jpg ...
    detail/
      01.jpg ...
      HTML.html
    商品ID-主图文案.txt        （按需 OCR）
    商品ID-详情页文案.txt      （按需 OCR）
```

实际扩展名遵循原图格式；保留 GIF 等动态素材。按需独立交付使用 `ecom export <商品ID>`，它复制已验证 Eagle 图片，不重新导入；已有切片可用 `ecom html <商品ID>` 生成预览，人工定制 HTML 不自动覆盖。

## 5. Eagle 手机详情页预览

Eagle 官方 MCP Server 负责采集；Ecom 详情页手机预览是另一个插件。

```powershell
node scripts/build-eagle-plugin.mjs
```

使用 Eagle 正常安装入口安装生成的 `release/Eagle-Detail-Preview-<版本>.eagleplugin`；开发测试可导入 eagle-plugin/ 本地项目。升级后重新打开窗口并核实插件版本。

| 操作 | 效果 |
|---|---|
| 选中详情目录、商品目录或详情切片，点击「从 Eagle 加载」 | 优先按商品映射或兼容顺序查看原始切片及 GIF；证实没有可用切片时才兜底长图，映射或接口异常不兜底 |
| 选中已拼接长图（含右键打开插件） | 识别所属商品，优先显示详情页切片；没有可用切片且无映射异常时按宽度和分段顺序显示长图 |
| 上一页/下一页、←/→ | 同行业相邻商品；逐商品切片优先、长图兜底，不循环、不跨行业，保留缩放并归顶 |
| ↑/↓、滚轮、缩放控件 | 正常滚动缩放，编辑控件不被导航键抢占 |
| 「在 Eagle 中定位」 | 打开当前可靠商品身份的根目录，不改图片 |
| 拖入可唯一核验的当前库原图 | 尝试恢复对应商品的浏览上下文 |
| 外部图片/目录、无法确认归属的拖入 | 本地预览，不保证商品翻页与定位 |
| 本地文件夹路径 + 回车 / 加载路径 | 在支持 Node 文件系统的 Eagle 原生窗口直接读取直属图片 |
| 选择文件夹 | 优先使用 Eagle 原生目录选择，普通浏览器使用授权选择 |
| 切片排序 / 检查顺序 | 自然排序、首组/末组数字、倒序，支持上下移动与拖拽手动调整；点击文件名定位画面 |

Eagle 商品预览在库切换后重新加载；本地预览独立于 Eagle 素材库。普通浏览器可打开唯一入口 `eagle-plugin/index.html` 进行文件夹选择/拖入预览，但不能直接通过绝对路径枚举目录。Eagle 专属导航及原生路径读取需相应插件宿主接口。原生窗口验收与浏览器模拟测试不同，详见[插件指南](EAGLE-ARCHIVE-PLUGIN.md)。

0.4.3 保留 0.4.2 的「加载本地切片」区分绿色加载路径、橙色选择文件夹及紫色虚线拖放区；蓝色「从 Eagle 加载」独立在素材库分组。四个操作标题字号一致。升级后关闭并重新打开插件窗口，原有排序、缩放和商品浏览操作保持不变。

### 5.1 详情页手机分享（公网预览包）

用户可对 Agent 说“把这个切片目录制作成手机分享 ZIP”或“把 Eagle 商品 <商品ID> 的详情切片打包”。从本机项目执行：

```powershell
node scripts/ecom.mjs share --dir "<绝对切片目录>" --check
node scripts/ecom.mjs share --dir "<绝对切片目录>"
node scripts/ecom.mjs share --product <商品ID>
node scripts/ecom.mjs share --eagle-folder <Eagle目录ID>
node scripts/ecom.mjs share --eagle-selected
```

本地入口不需要 Eagle、Chrome、网站登录、FFmpeg 或 OCR；仅识别 JPG/JPEG、PNG、GIF、WebP。支持直属切片、唯一的 images/ 或 detail/ 子目录；出现混合版本、重复/缺失编号或多个候选目录时停止。仅在人工已确认文件名自然排序符合设计顺序时使用 `--name-order`，不能借此混合设计版本。Eagle 商品入口依据记录、实时素材库绑定、商品映射与原始实体文件；明确目录 ID 可指定详情页目录或具有唯一详情页子目录的商品目录。当前选中入口使用官方实时 folder_get(isSelected) 与 item_get_selected；只接受可唯一识别详情页的选区，空选区、冲突或跨商品歧义停止。Eagle 不可达即停止该来源，不重新采集或导入。

`--check` 不生成文件；`--no-open` 仅打包。默认输出 `output/mobile-share/<名称>-<UTC时间>-<随机后缀>.zip`，每次创建新文件。ZIP 根为 `index.html`，图片为 `images/0001.gif` 等安全编号，原图按 SHA-256 回读核验，动图不转码，网页自适应实际屏幕、无外部资源、带宽高及懒加载。ZIP 使用存储模式，避免大量已压缩图片重复压缩；与原始容量接近。失败的中间文件为 `.part`，不得上传。

正常打包后请求 Windows 资源管理器定位 ZIP 并打开 https://hsk.oray.com/drop/ 。本机执行回执为 launch_requested 时仅表示操作系统进程已启动；若桌面未显示则手动打开回执 path 与网址。由用户手动拖入 ZIP、获取公网链接和验证手机 5G，托管期限和配额以平台当次提示为准。此功能不自动上传、不创建公网服务、不登录、不管理发布记录，不修改 Eagle 或现有预览插件。所有真实素材和分享包留在本机 Git 忽略目录；不要将其加入源码发行包。

## 6. 长图与文案

### 详情长图

完整归档后自动尝试生成 750px JPEG，需要 FFmpeg/FFprobe。直接读取 Eagle 已验证原图、逻辑顺序与哈希，无需 export 整套源图；过高时按规则分段。JPEG 只显示静态帧，原 GIF/动画 WebP 保留。

```powershell
.\ecom.cmd stitch-eagle <商品ID> --check
.\ecom.cmd finish <商品ID>
```

finish 核验完整原图再拼接/回存 750px 成品。自定义宽度可用 `ecom stitch-eagle <商品ID> 750`（替换数字）。已有同名成品或提交不确定时先核验，不能重复写入。ecom stitch 是基于本地副本的兼容入口。见[可选运行时](SHARED-RUNTIME.md)。

### OCR

需要文案且已有 Python 3 时，可按需安装项目 OCR：

```powershell
.\ecom.cmd ocr-install
# Eagle-only 商品如无本地副本，先按需 export <商品ID>
.\ecom.cmd ocr <商品ID>
```

可复用现有兼容运行时，见配置指南。输出主图、详情两个 TXT 文件，复杂文字、动图、促销数值需人工核对。OCR 未配置不阻断基本图片采集。

## 7. 行业分类与修正

自动按商品标题识别行业/子类，使用实体行业目录和长图专用标签，不再自动创建行业 Smart Folder。已有原图、商品和子目录身份应保留。

```powershell
.\ecom.cmd industry --check <商品ID>
.\ecom.cmd industry-folders --check <商品ID>
# 已确认枕类寝具并获人工更正授权时
.\ecom.cmd industry --set <商品ID> home pillow
```

--set 写入人工锁定、尝试移动整个商品目录并同步长图标签，按真实结果复核。industry --apply 只维护业务分类，industry --sync-eagle 同步专用标签，不生成智能文件夹。分类异常不重采、不自动覆盖人工锁定。类目表、迁移与回退见[行业分类指南](INDUSTRY-CLASSIFICATION.md)。

## 8. AI Agent 使用方式

项目唯一 Skill 源码：`.agents/skills/ecom-image-capture/SKILL.md`（随源码版本管理）。支持项目内 Skill 发现的 Agent 可在项目工作区选择该 Skill；其他宿主可安装由此目录打包的 `skill.zip`，或明确要求 Agent 连接目标电脑、读取本项目 AGENTS.md 后调用 CLI。项目级注册不代表已全局安装，不保证任意宿主自动触发。

显式调用：`ecom-image-capture`、`电商图片采集`，不要求冒号或固定格式。六大能力域：商品采集（单/批次/进度）、素材管理（Eagle/导出/归档/分类）、图片处理（长图/OCR）、预览与分享、质量与恢复、项目维护。泛化例句如“采集到哪了”“导出商品原图”“检查缺图”“拼接京东本地详情切片”“手机看详情页”“环境诊断”。能力登记表和操作导航位于项目 Skill 的 `references/capabilities.json`、`references/operation-guide.md`；命令与权限以实时项目为准。已获得的淘宝、天猫、京东等平台本地素材可做格式兼容的预览、拼接和分享；当前直接采集仍按实际 HTTPS detail.tmall.com/item.htm 校验执行，不能把本地素材兼容解释成全部平台 URL 采集。仅讨论不执行，普通图片下载不属于此流程。

手机分享推荐短语：`详情页手机分享`、`手机看详情页`、`跨网络预览`、`详情切片打包`、`GIF 预览 ZIP`。附本地绝对路径、Eagle 商品 ID/目录 ID，或明确指定当前 Eagle 选区。例如“PC2，详情页手机分享：<本地目录>”“把 Eagle 商品 <ID> 制作成手机预览分享包”“将 Eagle 当前选中的详情页打包，打开上传网页”。Agent 先 `--check`，通过后打包并定位文件、打开上传页面；用户手动上传。无明确来源或选择歧义先停止，不猜测。

支持访问本机项目并执行 Windows 命令的 Agent 先读 [AGENTS.md](../AGENTS.md)，使用同一 CLI，无需额外注册作者的本地 MCP 工程。提供项目目录、完整原始链接、目标 Eagle 库、需要的存储模式和本次操作范围。

示例任务：在本机 ecom-image-capture 项目中先执行 doctor，核实目标 Eagle 库和当前浏览器；按我提供的完整原始链接采集一个新商品，保留原图及回执，报告主图/详情数、归档、长图和是否需人工处理。若已有或未决回执，只读检查，不重发导入。

首次使用 node scripts/ecom.mjs setup；系统软件安装、库切换、恢复写入、清理、Git 提交/推送分别遵守本次授权。云端环境不等于用户本机实测。

## 9. 状态、注意事项与恢复

| 状态/现象 | 应对 |
|---|---|
| ready | 依赖就绪，实际登录和商品尚需核实 |
| needs_action / CLI 10 | 按 nextActions 处理依赖/浏览器/插件 |
| completed / CLI 0 | 检查嵌套 result、原图、归档、后处理及当前验收 |
| failed_no_automatic_retry / CLI 2 | 保留回执、日志、锁，按失败阶段诊断 |
| 未登录、验证码、详情未加载 | 用户在专用浏览器处理，不绕过网站验证 |
| Eagle 重复添加提示 | 核对任务及素材，按授权处理已识别弹窗，再验证真实成员、文件与哈希；ACK 不等于交付 |
| 端口冲突、启动锁 | browser status 与 doctor；不杀未知进程、不删除 Profile |
| 原图完整、长图失败 | 检查 FFmpeg、现有长图与提交记录，先预检再补后处理 |

```powershell
.\ecom.cmd doctor
.\ecom.cmd list
node scripts/lock-health-cli.mjs status
.\ecom.cmd verify-live <商品ID> --check
```

Node 24+ 可通过 `ecom recover --check <商品ID> "<原始完整URL>"` 进行统一历史恢复预检；首次旧 V2 部分任务须原 URL。预检可能更新本机指纹缓存，但不写 Eagle。仅证据通过并获授权才执行相应 --apply；已提交位置不可重发。不能仅凭缺图数、进程重启或超时推断旧请求未发生。详见[恢复 SOP](RECOVERY.md)。

## 10. 高级及历史兼容功能

| 功能 | 边界 |
|---|---|
| 统一采集 | Node 24+；capture 与 batch 自动初始化/增量刷新索引，原图和长图按精确 SHA-256 复用，无须选择引擎 |
| 历史回执兼容 | 旧 V2/V3 记录保留原身份，recover 按证据恢复；旧引擎不再用于新采集 |
| 浏览器响应诊断 | 仅显式只读诊断；旧 browserResponseFallback 不再启用普通采集交付 |
| 来源文件夹收尾 | AA/BB 快照式解除已核验来源关联，不删原图 |
| 历史迁移、库重命名、映射和补图 | 维护用途；先查实体、回执、锁，不自动全库处理 |
| shared / autoConnect | 高级连接方式，普通部署不需要 |

全部参数见 ecom help；高级操作以[采集契约](PIPELINE-RULES.md)、[恢复 SOP](RECOVERY.md)和实际源码为准。旧 capture-v3 及 --engine v3 仅为兼容别名，--engine v2 与 --isolate-prior 已退役。

## 11. 更新与数据安全

新安装 Chrome Profile 默认 %LOCALAPPDATA%\EcomImageCapture\chrome-profile，按 Windows 当前用户解析。同一用户换源码目录可以复用浏览器；回执、Eagle 库、旧输出路径与恢复材料须另行保留。登录资料、私有配置、实际商品链接参数、素材和回执不进入公开源码。

更新、迁移、停用或卸载按[部署与备份规则](INSTALL-WINDOWS.md)；不能清空整个 data/runtime 来恢复正常。故障报告只提交脱敏版本、命令、状态、阶段、可复现样例与获授权日志，见[安全说明](../SECURITY.md)。

## 智能详情页解析（Agent 辅助）

已有唯一核验长图或本地静态长图时，使用 `ecom detail-analyze check` 和 `ecom detail-analyze start --run <run> --product <ID>`（或 `--source <绝对长图路径>`）。Agent 按状态提供实际图像语义分屏提案与逐屏文案提案；使用 `advance` 继续、`status` 恢复和核验。输出分屏对照、完整/核心文案、结构化 JSON、重复判断与原始证据，不修改源素材。操作细节见 [共享运行时 §5](SHARED-RUNTIME.md#5-agent-辅助智能详情页解析)。独立准确率未测，非无人值守模型；原 OCR 入口不变。
