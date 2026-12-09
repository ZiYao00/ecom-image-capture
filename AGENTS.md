# ecom-image-capture｜Agent 执行约束

本文件是当前任务的入口与强制边界，不是完整开发历史。代码约束与实际回执优先；详细规则只维护在对应权威文档。不能把历史案例、命令、旧授权或另一台机器的验收当成本次执行依据。

## Skill 入口

项目级 Skill 源码唯一维护于 `.agents/skills/ecom-image-capture/SKILL.md`，只做意图路由并调用现有 CLI。显式名称 `ecom-image-capture`、`电商图片采集`；具体任务如商品采集、竞品详情切片、Eagle 归档、详情长图拼接、详情文案 OCR、详情页手机分享/跨网络预览均可按语义路由。宿主须能发现或加载该 Skill；未安装的宿主可直接按项目名称和目标电脑定位本文件及 CLI，不声明全局注册。不要另维护一套打包脚本。六大能力域与全部正式/兼容 CLI 入口登记于 `.agents/skills/ecom-image-capture/references/capabilities.json`，路由和宿主边界见同目录 `operation-guide.md`。任何新增、移除或变更的 CLI/用户入口须同步登记、Skill 描述及对应权威文档；运行 `node --test tests/skill-capabilities.test.mjs` 防止漏登记。现有本地切片处理不限制淘宝、天猫、京东来源；直接商品链接采集须遵守实际 URL 校验，不由平台名称推定。网页端以授权本机连接执行，不使用云沙箱冒充 Windows；私有主机映射不进入公开源码。

## 按任务读取文档

| 任务 | 权威入口 |
|---|---|
| 部署/升级/日常使用 | [INSTALL-WINDOWS](docs/INSTALL-WINDOWS.md)、[USER-GUIDE](docs/USER-GUIDE.md)、[本机配置](config/README.md) |
| 采集、交付、批次及数据契约 | [PIPELINE-RULES](docs/PIPELINE-RULES.md) |
| 失败/缺图/未知写入、锁、历史恢复 | [RECOVERY](docs/RECOVERY.md) |
| 行业分类和文件夹迁移 | [INDUSTRY-CLASSIFICATION](docs/INDUSTRY-CLASSIFICATION.md) |
| 详情页手机分享（公网预览包） | [USER-GUIDE](docs/USER-GUIDE.md) §5.1；使用 `ecom share`，不启动采集或导入 |
| Eagle 归档、长图、预览插件 | [EAGLE-ARCHIVE-PLUGIN](docs/EAGLE-ARCHIVE-PLUGIN.md)、[SHARED-RUNTIME](docs/SHARED-RUNTIME.md) |
| 浏览器/MCP 依赖 | [MCP-DEPENDENCIES](docs/MCP-DEPENDENCIES.md) |
| Git、跨机同步、公开发行 | [GIT-COLLABORATION](docs/GIT-COLLABORATION.md)、[GITHUB-RELEASE](docs/GITHUB-RELEASE.md) |

先核实目标电脑、授权项目、Git 状态、实际配置、Eagle 活动库和已有任务；Git 任务按协作文档读取存在的本机 runtime/agent-guides/PC1-GIT-RUNBOOK.md 或 PC2 对应指南。本机材料只作当前环境证据，不属于公开源码。

## 维护与部署角色

- 固定版本的部署使用实例只执行业务操作和必要诊断，不承担源码开发、实验、构建或 Git 发行；开发和修复由唯一维护主仓实施，再交付经验证的使用包。角色、机器绑定、私有业务迁移、回退及清理清单在本机私有接续记录中维护，不纳入公开源码。清理必须先核验运行依赖、业务证据、历史回执和恢复能力，不能以目录名或 Git 忽略状态判定垃圾。

## 1. 正常执行

- 首次优先 node scripts/ecom.mjs setup（按需安装项目内锁定 Chrome MCP、幂等初始化、不覆盖原配置或登记）；Node 已存在则无需额外 PowerShell 包装。缺系统软件先 install.ps1 -CheckOnly，只有当前授权才用 -InstallSystemDependencies。登录和验证码由用户正常处理。
- 日常先 ecom doctor，检查目标库、浏览器及需要的后处理依赖；MCP ready 不等于网站登录或采集完成。OCR/FFmpeg 缺失不阻断基本原图采集。
- 使用 `ecom capture "<完整原始天猫URL>" [outputRoot]`。首次导航必须保留用户完整原始 URL、SKU 和参数。只操作本任务创建并拥有的商品标签页。已有回执不得重采，失败不得重提 Eagle。
- 批量 `ecom batch <urls.txt|urls.json> --check|--apply`；统一精确去重引擎串行，保存原清单和逐商品证据。不同/未知 SKU、历史未决写入、未知进程和共享服务异常按契约阻断；不自动扩大隔离范围。
- 默认 storageMode=copy 生成本地切片与离线 HTML；eagle 模式不自动复制，按需 export。两者保留索引、原回执及映射。用户显式输出路径优先，旧登记路径不自动迁移；人工 HTML 不覆盖。
- 新商品自动创建/复用 `电商平台批量采集/<行业>/<ID>/主图|详情页`；完整原图归档后尝试 750px 长图，既有商品用 finish 检查后补处理。OCR 仅按需，长图和 OCR/HTML 结果与原图、归档分别报告。
- 详情文案交付以原图为唯一文字依据：对照实际分屏及完整 TXT/结构化 JSON 校对错字、漏字和阅读顺序；上下文只辅助定位疑点，不润色、不扩写、不猜测。原图自身文字原样保留。无法确认的文字明确列出商品、屏号及原图证据，向用户询问；用户暂时无法确认时保留待核，继续其他可独立完成的工作。原始 OCR 与历史报告不覆盖。校对记录、文件完整性或未标待核均不代表独立逐字准确率验收。若本机已安装独立竞品文案库（存在 `docs/COPY-LIBRARY-LOCAL.md`），文案入库任务先读该文档并通过本机校对证据校验再分类、入库；不得把该候选库视为正式公开 CLI 或自动采集步骤。

### 详情页手机分享

- 用户要求手机分享、跨网络预览、详情切片打包或上传预览 ZIP 时，复用 `node scripts/ecom.mjs share --dir "<绝对路径>"` 或 `share --product <商品ID>`；已核实的 Eagle 目录 ID 可用 `share --eagle-folder <folderId>`。用户明确指定 Eagle 当前选中的详情页时使用 `share --eagle-selected`，通过官方实时选区 API 验证唯一来源；空选区或歧义停止，改用明确商品/目录 ID，不猜测。离线文件夹不依赖 Eagle 或 Chrome MCP。
- 先用 `--check` 只读核验来源、编号、容量、格式；默认仅在唯一直属切片集合或唯一 images/detail 子目录明确且编号连续时打包。多版本、重复编号、缺号先确认，不以 `--name-order` 绕过不明确来源。
- 打包仅复制原始字节到 `output/mobile-share/` 中的唯一 ZIP；内含根 `index.html` 与按逻辑顺序编号的 images/，保留 GIF/动画 WebP；不得修改源目录、Eagle、采集回执、插件或自动上传。成功后默认请求 Windows Explorer 选中 ZIP、打开固定 Drop 网页；`--no-open` 禁止桌面唤起。返回实际本地路径、统计及哈希校验状态；不能把进程启动回执说成桌面窗口已看到，也不能把 ZIP 生成说成已发布。

## 2. 必须保护的数据与提交规则

- 常规采集先刷新绑定当前 Eagle 库的 SHA-256 索引，再按精确原始字节命中复用已有 ID；未命中通过 Eagle 官方 Web API 路径导入，记录意图，每张只提交一次；有限只读重查允许，不确定写入禁止重发。Eagle 返回 ACK/itemId、物理临时文件、metadata、工作流锁空闲均不等于正式落库。以独立正式清单、目标成员、物理文件/哈希及逻辑位置验收。重复添加提示仅对确认的授权任务由操作者处理，不盲点、不改全局偏好。
- 复用原图须证明真实原 itemId、目标关联和源身份，保存旧名称、旧关联和逐位置映射；不同商品或多个逻辑位置可引用同一实体。缺图、歧义或不确定提交不能用猜测、覆盖或重复导入补足。
- 旧 V2 回执的历史直连补救仅限 recover-direct 已部分验证的受控例外，同商品累计最多 10 张。V2 历史复用可对至多 10 个未确认位置做内存 SHA 比对，不落盘、不导入。浏览器响应仅保留只读诊断；诊断必须走受支持的 MCP 独立文件授权、原始实际响应、类型/尺寸/字节/哈希和数量限制，禁止截图代替原图、扩大权限或批量直连。
- C2/C3：只排除已加载、currentSrc 对应、真实自然尺寸 1x1 的详情占位图；0x0、404/410、未知尺寸不是非内容证据。新采集必须满足浏览器位置和原始字节证据；HEAD 仅用于旧诊断，metadata_ready 不是入库成功。每批已验位置的 SHA、路径和字节数先持久化，完整映射由共用只读投影核对；哈希冲突停止，不能将投影当写入授权。完整细节见采集契约。
- 0.3.0 起 Node 24+，正常单商品、批量、零写入导航恢复统一使用精确字节引擎；自动初始化/增量刷新绑定当前库的索引。旧 v3Experimental 配置不再选择引擎，V2 仅保留历史证据与恢复兼容，拒绝 --engine v2 及旧 --isolate-prior。指纹库仅本机可重建索引；每次写入前按契约核实库存和文件身份，保留导入事件、缓存及原回执；绝不重发旧 import_intent / reuse_link_intent。单次个案授权不能推广成通用规则。所有长图也必须经同一精确指纹去重、真实目标成员核验及持久化长图映射；共享文件不改名、不覆盖旧关联/标签。`ecom batch-status` 只读检查原批次状态；不因远程断开而重启。
- 项目核心 capture、batch、索引 build/full、recover、兼容恢复、verify-live --apply 等共享 workflow 互斥及子任务 lease；锁冲突先核查现有进程/日志，不启动重复任务，不自动释放未知锁。外部 Eagle GUI/其他工作区不受项目锁保证，不并行采集。
- 原始回执、Eagle 素材库、历史证据、本机数据及配置不得作为常规清理对象。Eagle 新增/关联/分类仅用官方 API；禁止改写内部文件或删除不相关素材。用户资料、登录、实际图片、回执不进入 Git/ZIP。

## 3. 异常与维护

- 先读 RECOVERY。Node 24+ 优先 `ecom recover --check <ID> [原始完整URL]`；首次旧 V2 部分恢复须完整原 URL。预检可能更新本机指纹，不写 Eagle；只有明确已提交位置全部可核验及未提交尾部证据充分才授权 apply 一次。已完成商品只读复核；失败保留原回执，最终用 verify-live --check / --apply 维护当前登记。
- 长图独立检查提交记录。FFprobe ETIMEDOUT 仅允许有界只读重试一次；证明确切长图超时、原图/归档/映射完整且无未知进程或写入时才按契约补后处理。未知长图或同名成品不重复导入。
- 旧未知请求、历史 1x1 排除、源内容缺失、库同父目录重命名、历史隔离证据须遵守对应 SOP 与独立证据要求；统一批次已退役旧隔离入口，不凭重启、404、哈希未命中或历史案例推断请求终态。不直接修改旧 receipt、映射、SQLite sidecar 或伪造实物。
- 来源文件夹 AA/BB 使用 `--check` / `--prepare` / `--apply <snapshotId>`；只解除已验收快照项指定来源关联、保留原图及其他关联，新增/未知项不动。
- 分类使用商品登记及 industry-core.mjs 唯一类目规则；人工锁定不得自动覆盖，新增类目需授权。自动规则不调用 LLM。--apply 只改分类登记，--set 经授权锁定并移动单商品目录；industry-folders 迁移先快照和只读核验，未知移动不重发。历史智能文件夹已退役，不自动创建。长图专用标签只对已验收首张 750px 长图同步；异常不重采。具体见行业指南。

## 4. 浏览器生命周期

默认 project，新安装外置 %LOCALAPPDATA%\EcomImageCapture\chrome-profile；auto 兼容已有旧目录，local-app-data 显式迁移。不同源码版本的同 Profile 共享 .ecom-browser 启动锁与实例记录。以真实 Profile、Chrome 进程、回环监听归属确认，实际端口见 browser status；禁止连接陌生 CDP、杀未知进程、自动迁移/复制登录资料。shared/autoConnect 保持兼容，不由启动器控制。旧 Profile 仅在关闭、核验新环境及用户授权后退役。见本机配置。

## 5. 变更、验收与交付

保留无关用户修改及历史证据，按授权范围工作。系统依赖变更、测试/正式库切换、真实采集及恢复、历史清理、Git commit 与 push、PR 合并和 Release 分别按当前授权，不将文档中的步骤视为自动授权。测试库活动时不得对正式库执行采集、索引写入或恢复；切回前先结算测试写入并核验库身份。

```powershell
node --test tests/*.test.mjs
node scripts/capture.mjs --self-test
node scripts/audit-public.mjs
node scripts/ecom.mjs doctor
```

根据改动范围执行对应独立实测、ZIP/插件构建和 CI 验收。只报告实际执行的结果；真实登录、网页采集、Eagle 原生 GUI 和模拟测试分别记录。历史 S3/S5/S7/S8 实证及其未覆盖范围保存在 PIPELINE-RULES、RECOVERY、CHANGELOG 和本机证据中，不需重复阅读早期交接，不用历史成功替代当前测试。公开发行前遵循 GITHUB-RELEASE。
