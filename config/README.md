# 本机配置参考

[Windows 部署](../docs/INSTALL-WINDOWS.md) · [用户手册](../docs/USER-GUIDE.md) · [MCP 依赖](../docs/MCP-DEPENDENCIES.md)

首次运行 node scripts/ecom.mjs setup，缺少 config/local.json 时从 [local.example.json](local.example.json) 建立；已有配置和商品登记不覆盖。本机配置不进入 Git/ZIP；修改时只改需要的字段，保持合法 JSON（双引号、无注释、无尾逗号），不要整份覆盖已有配置。

## 默认模板

```json
{
  "chromeMode": "project",
  "chromeProfileDir": "auto",
  "chromeDebugPort": 9222,
  "browserResponseFallback": false,
  "eagleMcpUrl": "http://127.0.0.1:41596/mcp",
  "outputRoot": "output",
  "storageMode": "copy"
}
```

此处应与 local.example.json 保持一致。未列出的可选字段不要求填写。

## 浏览器连接模式

| chromeMode | 行为 | 适用场景 |
|---|---|---|
| project（默认） | 项目内固定 Chrome MCP，启动/复用已安装 Chrome 的专用 Profile | 普通用户、独立部署 |
| shared | 从 chromeAgentSettings 读取外部共享 Chrome Agent 的 MCP 入口及本机端口 | 已有兼容共享环境的高级用户 |
| autoConnect | 通过项目内 MCP 请求已有 Chrome 的用户授权连接 | Chrome 144+；按 Chrome 受支持的授权流程 |

shared 和 autoConnect 不由项目浏览器启动器控制；不会自动切换或关闭外部 Chrome。普通用户不需要安装作者的共享工程。

### 专用 Profile（project 模式）

| chromeProfileDir | 路径规则 |
|---|---|
| auto（默认） | 存在旧 runtime/chrome-profile/ 则沿用；否则使用当前用户的外置目录 |
| local-app-data | %LOCALAPPDATA%\EcomImageCapture\chrome-profile |
| legacy | 当前项目内 runtime/chrome-profile/（兼容旧用户） |
| 自定义绝对路径 | 专用本机目录，如 D:/EcomChrome/Profile；不支持 UNC 或相对路径 |

外置路径按 Windows 当前用户解析，不固定 C 盘或用户名。相同用户与相同 Profile 的新版程序可以复用同一浏览器，其他电脑/账号不共享登录；站点会话仍可能过期。LOCALAPPDATA 不可用时应配置专用绝对路径。禁止使用日常 Chrome User Data 目录、其子目录或父目录、项目目录及其父级（legacy 除外），不要将 Profile 放到素材库、共享网盘或其他应用的数据目录中。

Profile 内 .ecom-browser/ 保存 browser-instance.json 和 launch.lock。跨源码目录复用同一 Profile 时共用同一实例状态和启动锁。启动及连接通过真实 Profile、Chrome 进程和回环监听 PID 核验归属，不凭旧 PID/CDP 响应就连接陌生实例。不同源码目录不得并行采集。

首选端口 chromeDebugPort=9222；无本 Profile 的运行实例、优先端口被占用时可尝试 9223–9250。已有同 Profile 的实例优先复用实际已验证端口。显式环境变量 ECOM_CHROME_DEBUG_PORT 固定本次端口，不自动避让；不同于配置中的首选端口。端口必须在 1024–65535，CDP 仅本机回环访问。以 browser status 返回的实际 port 为准。

旧 Profile 切换及回退见 [安装指南](../docs/INSTALL-WINDOWS.md)。关闭旧浏览器、保留配置备份、自行登录并验证后才退役旧资料。不得自动复制 Cookie。若启动锁异常残留，先核对 status、锁所有者 PID、Chrome 进程、端口及未决任务，确认安全且经授权才恢复锁，禁止盲删或杀陌生进程。

## 其他配置

| 字段 | 含义 |
|---|---|
| chromeExecutablePath | 已安装 Chrome 的 chrome.exe 路径；常规安装无需填写 |
| chromeMcpEntry | 可选 MCP JS 入口覆盖，必须存在；公共默认从本项目 node_modules 定位锁定版本 |
| chromeAgentSettings | shared 模式的外部设置文件；其中 host 必须为 127.0.0.1、端口合法，chromeMcpEntryRelative 指向已有入口 |
| eagleMcpUrl | 官方 MCP Server 地址，默认 41596/mcp，不是 41595 Web API |
| outputRoot | 本地输出根目录，默认 output/；历史商品路径不会自动迁移 |
| storageMode | copy（公共默认）或 eagle；后者不自动重复复制整套原图 |
| ffmpegExecutablePath / ffprobeExecutablePath | 本机已安装程序路径，用于自动及手动长图 |
| sharedPython | 可选共享图像工具 Python 路径（如 Pillow/NumPy 检查），不是 OCR 环境选择 |
| ocrPython | 可选 RapidOCR Python；默认 runtime/ocr/.venv/Scripts/python.exe；shared 旧环境有兼容回退 |
| v3Experimental | 未设置即关闭；Node 24+ 且显式 true 才可执行 V3 采集/批次 |
| browserResponseFallback | 默认 false；V2 的受控浏览器原始响应试验，不是普通采集的自动下载替代方案 |

输出路径优先级：命令显式参数 > ECOM_OUTPUT_ROOT > 本机 outputRoot > 项目 output/。旧商品使用登记的原输出路径。copy/eagle 变化不迁移或删除已有素材。日常使用详见 [用户手册](../docs/USER-GUIDE.md)。

## 环境变量覆盖

| 变量 | 覆盖内容 |
|---|---|
| CHROME_CONNECTION_MODE | chromeMode |
| CHROME_MCP_ENTRY | Chrome MCP 入口 |
| ECOM_CHROME_DEBUG_PORT | project 模式固定端口 |
| EAGLE_MCP_URL | MCP 地址 |
| ECOM_OUTPUT_ROOT | 输出路径（显式命令参数优先） |
| STITCH_FFMPEG / STITCH_FFPROBE | FFmpeg/FFprobe 路径，优先于本机配置，再回退 PATH |
| SHARED_PYTHON | 共享 Python 图像工具 |
| ECOM_OCR_PYTHON | OCR Python，优先于 ocrPython，再按兼容路径解析 |

填写 Windows JSON 路径可用正斜杠，如 D:/Tools/ffmpeg/bin/ffmpeg.exe；使用反斜杠时必须正确转义。按需配置实际已有软件，不写死作者个人路径。实验功能的证据条件和恢复约束见[采集契约](../docs/PIPELINE-RULES.md)及[恢复 SOP](../docs/RECOVERY.md)，不可通过临时改开关绕过失败保护。
