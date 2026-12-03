# Windows 部署、升级与卸载

[返回首页](../README.md) · [用户操作手册](USER-GUIDE.md) · [本机配置](../config/README.md)

本项目是 Windows CLI，不是 Chrome、Eagle 或 Node.js 的重新分发安装包，不需要作者的其他本地工程，不要求固定安装盘符。下文 `ecom …` 表示在项目根目录运行 `node scripts/ecom.mjs …` 或 PowerShell 中的 `.\ecom.cmd …`，不是全局安装命令。

## 1. 准备环境

| 依赖 | 要求与用途 |
|---|---|
| Windows | 当前支持的运行平台 |
| [Node.js](https://nodejs.org/) | 20.19+；CI 使用 22/24；V3 和统一历史恢复需要 24+ |
| [Google Chrome](https://www.google.com/chrome/) | 已安装桌面版；使用独立浏览器登录环境 |
| Eagle + [官方 MCP Server](https://community-cn.eagle.cool/plugin/mcp-server) | Eagle 4.0 Build 12+；已验证 MCP 0.3.1；打开自己的素材库并启用 MCP |
| FFmpeg/FFprobe（可选） | 自动/手动长图需要；动画 WebP 需验证解码能力 |
| Python 3（可选） | 配置 OCR 环境后提取主图、详情文案 |

Chrome DevTools MCP 固定在 package.json/锁文件（当前 1.11.0），按需安装于项目 node_modules；不另装一份 Chrome，不需要共享 Chrome Agent。其他依赖版本或系统软件升级不是本项目日常安装的必要步骤。

## 2. 首次安装（推荐）

1. 下载可信源码 ZIP 或 Git 克隆仓库，解压至本机可写目录。确认有 package.json、ecom.cmd、scripts/、config/local.example.json。不要直接在压缩包内运行。
2. 安装必需软件。在 Eagle 中打开目标库、安装并启动官方 MCP Server。默认地址 http://127.0.0.1:41596/mcp，不能与 Eagle Web API 41595 混用。
3. 在项目根目录打开 PowerShell：

```powershell
node scripts/ecom.mjs setup
```

统一入口按需安装已锁定的项目内依赖，初始化缺少的本机配置/登记及输出目录，启动专用 Chrome 并检查 MCP。不覆盖原配置、登记，不自动安装系统软件或替用户登录。按返回的 nextActions 处理缺项。

4. 在新打开的专用 Chrome 中正常登录天猫。保持浏览器开启，检查环境及真实页面：

```powershell
.\ecom.cmd doctor
.\ecom.cmd scan "<完整原始天猫商品链接>"
```

扫描不向 Eagle 导入；准备好目标库、完整链接、存储模式及需要的长图依赖后，对一个未登记的新商品执行：

```powershell
.\ecom.cmd capture "<完整原始天猫商品链接>"
```

检查图片、分类、长图、输出及回执；已有回执按[恢复指南](RECOVERY.md)处理，不重复采集。

### 缺少系统软件

Windows PowerShell 安装器可先只检查依赖：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -CheckOnly
```

仅在用户授权安装缺失系统软件后，使用：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -InstallSystemDependencies
```

安装器用 winget 精确包 ID（OpenJS.NodeJS.LTS、Google.Chrome、ogdesign.Eagle），可能要求用户批准；不会替用户启用 Eagle 插件或网站登录。日志位于本机 runtime/installer-logs/。已安装 Node 的 Agent 优先使用统一 Node CLI。

### 底层兼容与诊断

```powershell
npm ci
node scripts/setup.mjs
node scripts/browser.mjs start
node scripts/check-environment.mjs
```

只检查缺失目录/配置用 node scripts/setup.mjs --check；统一入口 ecom setup --check 不安装依赖或启动浏览器，但会检查服务，未启动可能报告 needs_action。

## 3. 浏览器资料与迁移

默认 chromeMode=project 使用已有 Chrome 的独立调试实例。新安装默认：

```text
%LOCALAPPDATA%\EcomImageCapture\chrome-profile
```

按当前 Windows 用户解析，不固定用户名、盘符或源码目录。Win+R 输入 %LOCALAPPDATA%\EcomImageCapture 可查看实际位置。实例记录和启动锁在 Profile 内的 .ecom-browser/。首选端口 9222；冲突按规则避让 9223–9250，实际端口以 ecom browser status 的 result 为准；只连接本机回环。

同一 Windows 用户、同一 Profile 路径的不同源码版本可复用已验证的浏览器；不能由此推断跨电脑/账号共享登录，也不能并行采集。网站会话可能独立过期。

已有 runtime/chrome-profile/ 的用户在默认 auto 下继续使用旧目录。显式迁移：

1. 结束任务，关闭旧专用 Chrome，确认旧 Profile 无活跃进程/启动锁；备份本机配置。
2. 在 config/local.json 设置 "chromeProfileDir": "local-app-data"，保留其余配置。
3. 运行 ecom browser start，自行登录，检查 Chrome/Eagle 连接并完成一次真实采集验证。
4. 验证通过且经授权才移除旧 Profile 与匹配的旧实例记录；不自动复制 Cookie 或清理登录资料。若旧目录仍存在，可关闭新实例并显式改回 legacy。旧目录已退役后，须从原备份恢复或重新登录。

自定义专用绝对路径、shared 和 autoConnect 见[配置说明](../config/README.md)及[MCP 依赖契约](MCP-DEPENDENCIES.md)。

## 4. 存储与可选能力

默认 storageMode=copy 同时保留 Eagle 原图、本地 main/、detail/ 及 detail/HTML.html；设为 eagle 后不自动复制整套原图或生成依赖切片的 HTML，但保留本机登记及回执。历史输出不自动迁移/删除。路径优先级：显式参数 > ECOM_OUTPUT_ROOT > outputRoot > 项目 output/；历史商品按原登记输出路径处理。

- 长图：配置 FFmpeg/FFprobe（PATH 或本机路径），doctor 查看 readiness.stitch。完整归档后自动尝试生成长图；缺依赖时仍可采集原图，后续按手册补处理。
- OCR：明确需要时运行 ecom ocr-install，建立项目 runtime/ocr/.venv；可复用兼容的已安装运行时。详见 [FFmpeg/OCR](SHARED-RUNTIME.md)。
- 预览：node scripts/build-eagle-plugin.mjs 生成独立手机预览插件，通过 Eagle 正常安装入口安装 .eagleplugin，不能替代官方 MCP Server。见[插件指南](EAGLE-ARCHIVE-PLUGIN.md)。

## 5. 版本升级、备份、回退

先结束任务，保存回执与日志，确认活动库、版本、工作树与锁状态。更新源码不需要复制登录资料。

- Git 安装：按 [Git 协作规范](GIT-COLLABORATION.md) 核实目标分支，保持干净工作树并安全快进更新。保留被忽略的本机文件。
- ZIP 安装：备份原工作目录，新 ZIP 先解压到另一个目录检查。优先在保持原项目路径、本机数据及有效输出的前提下更新白名单源码；不能以空白登记或配置模板覆盖旧状态。若要换目录，单独核验旧登记的绝对路径、相对配置路径、库身份、映射及恢复证据。不能只复用浏览器就认定历史已经迁移。
- 更新后运行 setup（按需安装锁定依赖）、doctor 和只读验收；新版源码不会自动升级已安装的 Eagle 预览插件，需使用正常安装入口单独验证原生窗口。
- 失败时停止受影响的写入、保留日志，可回退到已验证的源码版本。回退代码不会撤销已经发生的 Eagle 写入；不可覆盖新回执、重发不确定操作。

| 本机私有数据 | 升级/备份规则 |
|---|---|
| 外置 Profile 和启动状态 | 保留；不跨电脑/用户共享登录资料 |
| config/local.json | 保留本机模式及路径，不公开 |
| data/ | 保留登记、原回执、映射、指纹、迁移及恢复证据 |
| output/ 或指定输出目录 | 按实际交付方式保留，旧路径可能固定 |
| Eagle 自有素材库 | 用 Eagle 支持的备份方法保护，不直接修改内部文件 |
| runtime/ | 日志、可选环境、恢复材料；不能整目录盲删 |
| node_modules/ | 可用锁定依赖正常重建 |
| release/ | 本机候选发行包，与正式 GitHub Release 区分 |

## 6. 停用或卸载

结束采集并关闭项目拥有的专用浏览器（共享/授权连接不关闭其他浏览器）。先保护需要的素材、登记和未决证据，之后可移除源码及可重建依赖。外置 Profile 保留供重装；只有明确不需要登录资料且确认无其他版本使用时才单独清理。Chrome、Node、Eagle、共享运行时可能供其他项目使用，不随本项目自动卸载。手机预览插件通过 Eagle 正常管理入口卸载；不删除 Eagle 素材库。

## 7. 故障排查

| 现象 | 首选处理 |
|---|---|
| Node 不存在或版本不足 | 按第 1/2 节准备 |
| 项目 Chrome MCP 缺失 | 运行 setup，检查 npm 网络及锁文件 |
| Project Chrome unavailable | ecom browser status，按实际状态启动 |
| port_conflict/profile_busy/unknown 或锁残留 | 核对 Profile、监听 PID 和锁所有者；不杀未知进程或盲删锁 |
| Eagle MCP 不通 | 打开目标库、官方 MCP Server，检查 41596 |
| 登录/页面异常 | 正常登录、检查完整 URL，不绕过验证码 |
| 完整原图但长图失败 | 检查 FFmpeg 与回执；只补后处理 |
| 重复提示、超时、未知结果 | 保留回执/日志/锁，按 [恢复指南](RECOVERY.md)核验，不重发整单 |

## 8. 独立部署验收

setup=ready 与 doctor=ready 仅证明依赖连接可用。完整新机验收还包括实际登录、真实新商品、原图回读与分类、当前存储模式、长图（已配置 FFmpeg）及原生插件窗口。具体发布闸门见[发行验收](GITHUB-RELEASE.md)；不能用另一台电脑的历史测试替代。
