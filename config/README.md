# 每台 Windows 的本地配置

推荐首次运行 `node scripts/ecom.mjs setup`，它会调用底层 `setup.mjs`，由 `local.example.json` 建立本机 `local.json`；旧配置不覆盖，私有配置被 `.gitignore` 排除。

## 新用户默认配置

```json
{
  "chromeMode": "project",
  "chromeProfileDir": "auto",
  "chromeDebugPort": 9222,
  "eagleMcpUrl": "http://127.0.0.1:41596/mcp",
  "outputRoot": "output"
}
```

- `chromeMode=project`：**项目内部管理 Chrome MCP 连接**，Chrome MCP 从本项目 `node_modules` 定位；项目自有浏览器通过 `node scripts/browser.mjs start` 启动，专属登录 Profile 默认位于 `%LOCALAPPDATA%\EcomImageCapture\chrome-profile`，不依赖项目解压路径。
- `chromeProfileDir`：`auto`（默认）对已有 `runtime/chrome-profile` 继续使用旧目录；对新安装使用外置目录。显式设置 `local-app-data` 切换至外置目录；`legacy` 明确回用项目旧目录；也可填写独立的本机绝对路径。不得使用日常 Chrome 的 User Data 目录、项目目录或其父目录。切换前关闭旧浏览器，勿自动复制 Cookie/Profile；新目录由用户自行登录，旧资料在验收后另行退役。
- `chromeDebugPort`：优先端口（默认 9222），启动每次核验监听归属。若优先端口已被其他程序占用且本 Profile 无运行实例，尝试 9223–9250；同一 Profile 已运行时复用其已验证端口。`ECOM_CHROME_DEBUG_PORT` 显式指定则不自动避让；真实端口以 `browser.mjs status` 为准。所有 CDP 监听必须是本机回环。
- 实例状态和独占启动锁保存在选定 Profile 的 `.ecom-browser/` 下。不同源码版本使用同一个 Profile 时共享同一锁及实例。重复启动前核验 Windows Chrome 进程参数、Profile 真实路径、监听 PID 与回环地址，不信任旧 PID 或仅凭 CDP 能响应。启动锁异常遗留时先查 `status`、锁内 PID、Chrome 进程和端口；确认无启动者且无不确定运行状态后才手工恢复锁，不自动杀进程或删除 Profile。多版本共用浏览器不代表支持多工作区同时采集。
- `browserResponseFallback`：默认关闭的 V2 试验分支。仅在项目专用 Chrome、零写入、同源局部 HEAD 404/410 且精确已加载图片响应可验证时，最多暂存 10 张浏览器响应（不直连下载、不转码）。仅使用项目独立响应目录作为 MCP 文件授权范围；历史未知写入仍禁止重发。必须先用 `capture.mjs --dry-run-browser-responses` 验证，再进行明确批准的真实新任务测试。
- `chromeExecutablePath`：Chrome 未安装到常见目录时，可以手工指定电脑上已安装的 Chrome 程序路径。
- `eagleMcpUrl`：**官方 Eagle MCP Server 插件**地址，不是 41595 Web API。
- `outputRoot`：默认 `output/`，不会覆盖历史商品记录中的原始输出路径。
- `storageMode`：公共默认 `copy`，保留本地主图/详情切片；设置为 `eagle` 则常规原图只归档 Eagle，不再复制整套源图到项目内。
- `ffmpegExecutablePath`、`ffprobeExecutablePath`：按需为本机现有 FFmpeg 设置路径，供 `ecom stitch-eagle` 直接读取 Eagle 原图拼接，优先级低于 `STITCH_FFMPEG` / `STITCH_FFPROBE`。
- `ocrPython`：可选，本项目 `runtime/ocr/.venv/Scripts/python.exe`；自行建立 OCR 环境时不需填写。

**已有 PC1** 使用 `chromeMode=shared` 与 `chromeAgentSettings`，可以继续维持，不自动迁移。`chromeMode=autoConnect` 是 Chrome 144+ 的可选授权模式，不是公共版默认值。

可选环境变量：`CHROME_CONNECTION_MODE`、`CHROME_MCP_ENTRY`、`ECOM_CHROME_DEBUG_PORT`、`EAGLE_MCP_URL`、`ECOM_OUTPUT_ROOT`、`ECOM_OCR_PYTHON`。

完整说明：[MCP 依赖](../docs/MCP-DEPENDENCIES.md) · [Windows 安装](../docs/INSTALL-WINDOWS.md)。
