# ecom-image-capture｜天猫商品图片采集

[English](README.en.md) · [Windows 安装指南](docs/INSTALL-WINDOWS.md) · [完整用户手册](docs/USER-GUIDE.md)

面向 Windows 的电商图片采集 CLI。使用电脑上已有的 Chrome 浏览商品页面，通过 Eagle 官方 MCP 归档主图、详情图和原始动图；支持按商品和行业整理素材、详情长图拼接及手机式连续预览。普通用户和 AI Agent 使用同一套命令。

> 当前是公开测试候选源码：主程序版本以 [package.json](package.json) 为准，Ecom 详情页手机预览插件版本以 [manifest.json](eagle-plugin/manifest.json) 为准。两者独立版本化。源码推送不等于正式 Release。本项目适配天猫 `https://detail.tmall.com/item.htm` 商品链接，不承诺所有淘宝链接、其他平台或所有商品页面均可采集。

## 主要功能

| 功能 | 当前能力 |
|---|---|
| 商品采集 | 单商品、UTF-8 文本/JSON 链接清单的串行批量采集；保留原始 URL 和任务回执 |
| Eagle 归档 | 自动建立行业、商品、主图/详情页目录；真实素材回读核验，支持已存在原图复用 |
| 长图 | 完整归档后自动尝试生成 750px 宽详情 JPEG；原图、动图、长图均按精确字节复用，需要 FFmpeg/FFprobe |
| 手机预览 | Eagle 插件查看详情切片/长图，缩放、同类目上一页/下一页、定位商品；本地 HTML 预览 |
| 详情页手机分享 | `ecom share` 将本地切片或已核验 Eagle 详情切片封装为原图 ZIP，打开上传页面，用户自行上传 |
| 存储 | 默认 Eagle + 本地副本；可选 Eagle-only 模式，按需导出 |
| 文案 | 可选本地 OCR，分别输出主图、详情文案；`ecom detail-analyze` 支持 Agent 辅助语义分屏、层级与重复分析（[使用说明](docs/SHARED-RUNTIME.md#5-agent-辅助智能详情页解析)） |
| 恢复 | 统一精确字节 SHA-256 去重及安全恢复，保留历史回执 |

## 快速开始

### 1. 准备软件

- [Node.js](https://nodejs.org/) 24+（统一采集、指纹索引与历史恢复）。
- [Google Chrome](https://www.google.com/chrome/) 桌面版。
- Eagle 4.0 Build 12+ 和其官方 [MCP Server 插件](https://community-cn.eagle.cool/plugin/mcp-server)。打开自己的 Eagle 素材库并启动 MCP 服务。

FFmpeg/FFprobe（详情长图）和 Python OCR（文案）为可选依赖；想完整生成长图时应提前配置 FFmpeg。无需作者的 AI-Runtime、共享 Chrome Agent、CodexPro 或其他项目。

### 2. 下载及初始化

从仓库下载源码 ZIP 或 Git 克隆到任意本机可写目录，解压后在包含 `package.json` 的目录打开 PowerShell：

```powershell
node scripts/ecom.mjs setup
```

首次会安装锁定版本的项目内 Chrome MCP、创建缺少的本机配置和登记、启动专用 Chrome 并检查 Eagle。按返回的 `nextActions` 完成缺项。Node 尚未安装时参考[安装指南](docs/INSTALL-WINDOWS.md)。

### 3. 登录并采集

在新打开的专用 Chrome 中自行登录天猫，保持浏览器开启；在 Eagle 中打开目标素材库并启用官方 MCP Server。

```powershell
.\ecom.cmd doctor
.\ecom.cmd capture "<完整原始天猫商品链接>"
```

把占位文字替换为真实完整链接（保留原始参数和 SKU）。`doctor=ready` 表示依赖可用，不代表已登录或已完成商品采集；以本次回执和当前实物验收为准。

## 图片保存到哪里

Eagle 实体分类：

```text
电商平台批量采集/
  一级行业/
    商品ID/
      主图/
      详情页/
      Tmall-商品ID-detail-long-750w.jpg
```

长图可按高度分成多个文件；无法确定行业时进入「待分类」。默认 `storageMode: "copy"` 同时在项目 `output/商品ID/` 保存本地切片和 `detail/HTML.html`；设为 `"eagle"` 则仅常规归档到 Eagle，不重复复制原图，可按需 `export`。两种模式都保留 `data/` 中的本机登记、回执和映射。

新安装的专用浏览器资料默认在 `%LOCALAPPDATA%\EcomImageCapture\chrome-profile`，按 Windows 当前用户解析，不依赖源码存放盘符。旧用户默认保留旧 Profile，可显式切换；共享和授权连接为高级选项。详见[本机配置](config/README.md)。

## 日常操作

| 命令（项目根目录） | 用途 |
|---|---|
| `.\ecom.cmd help` | 查看全部实际命令和参数 |
| `.\ecom.cmd doctor` | 环境诊断 |
| `.\ecom.cmd browser start` | 启动/复用专用 Chrome（project 模式） |
| `.\ecom.cmd scan "<完整URL>"` | 扫描页面，不导入 Eagle |
| `.\ecom.cmd capture "<完整URL>"` | 正式采集一个新商品 |
| `.\ecom.cmd batch "urls.txt" --check` | 批量预检 |
| `.\ecom.cmd list` | 查看本机采集登记 |

0.3.0 起日常只有一套采集引擎，自动初始化与增量刷新当前库指纹索引，不需要选择版本或实验开关。使用预检通过的同一清单执行 `batch "urls.txt" --apply`。失败或已有回执时不要再次执行正式采集；先阅读[异常恢复指南](docs/RECOVERY.md)。

### Eagle 手机预览插件

```powershell
node scripts/build-eagle-plugin.mjs
```

生成 `release/Eagle-Detail-Preview-<插件版本>.eagleplugin`，通过 Eagle 正常安装入口安装。选中详情目录/切片或长图后打开插件，可连续浏览、缩放、定位；外部文件夹或图片支持本地预览、路径读取（Eagle 原生窗口）及手动排序。唯一源码/浏览器预览入口为 `eagle-plugin/index.html`。[插件操作及兼容边界](docs/EAGLE-ARCHIVE-PLUGIN.md)另有说明。此插件不同于 Eagle 官方 MCP Server，二者用途不同。

### Agent Skill

项目内 Skill：`.agents/skills/ecom-image-capture/SKILL.md`，统一路由商品采集、Eagle、拼接、OCR 与详情页手机分享。显式名称 `ecom-image-capture` 或 `电商图片采集`；也可按自然语言调用。具体触发示例、安装边界见[用户手册 §8](docs/USER-GUIDE.md)。

Skill 按六大能力域路由，并通过 `tests/skill-capabilities.test.mjs` 检查实际 CLI 与能力索引一致性。多平台已有素材处理与商品 URL 直接采集分开登记；网页端版本使用已授权的 Windows 连接，不能用云端替代本机。

## 文档导航

| 阅读对象 | 文档 |
|---|---|
| 新用户 | [部署安装与升级](docs/INSTALL-WINDOWS.md)、[完整操作手册](docs/USER-GUIDE.md)、[本机配置](config/README.md) |
| 素材整理 | [Eagle 归档与手机预览](docs/EAGLE-ARCHIVE-PLUGIN.md)、[行业分类](docs/INDUSTRY-CLASSIFICATION.md)、[FFmpeg/OCR](docs/SHARED-RUNTIME.md) |
| AI Agent / 维护者 | [AGENTS 执行规则](AGENTS.md)、[采集与交付契约](docs/PIPELINE-RULES.md)、[故障恢复](docs/RECOVERY.md)、[MCP 依赖](docs/MCP-DEPENDENCIES.md) |
| 开发与发行 | [贡献指南](CONTRIBUTING.md)、[Git 协作](docs/GIT-COLLABORATION.md)、[发行验收](docs/GITHUB-RELEASE.md)、[变更记录](CHANGELOG.md)、[安全说明](SECURITY.md) |

## 更新与数据安全

升级源码时保留本机 `config/local.json`、`data/`、有效输出及恢复证据，勿直接删除旧项目重装。浏览器外置 Profile 可跨新版源码目录复用，但商品回执、Eagle 库、素材映射不会自动同步。登录资料、密钥、真实商品、运行数据和依赖均不进入公开源码包。

完整使用和异常处理见用户手册；真实新商品、不同电脑、原生 Eagle 插件窗口与 CI 须按发行规范分别验收。不要把本机模拟测试或 MCP 就绪等同于正式稳定发布。
