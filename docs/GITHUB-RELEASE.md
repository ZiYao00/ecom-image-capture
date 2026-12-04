# GitHub 发行与正式版验收

[返回首页](../README.md) · [部署指南](INSTALL-WINDOWS.md) · [Git 协作](GIT-COLLABORATION.md)

## 1. 版本与发布边界

- 共享代码基线是 GitHub 仓库 main；具体状态以实际远端 SHA 为准。功能分支推送、PR 合并、GitHub Release 是不同事件。
- CLI 版本以 [package.json](../package.json) 为准，当前本地候选 0.3.0（既有远端发行 0.2.0-beta.8 不变）；独立 Eagle 手机预览插件版本以 [manifest.json](../eagle-plugin/manifest.json) 为准，当前 0.3.0。不要将插件版本当成 CLI 版本，也不自动升级版本号或发布标签。
- 现有源码及本机构建包属于公开测试候选。完整发行门槛未通过时只称候选/RC，不宣称正式稳定版。使用 [CHANGELOG](../CHANGELOG.md) 记录变更，日期验收记录只证明当时所测版本及范围。
- 0.3.0 统一精确字节采集，Node 24+，保留 copy 存储和 project 浏览器默认配置；索引自动维护，旧实验开关不再切换引擎。浏览器响应仅保留显式只读诊断。此本地候选不等于远端正式 Release。

## 2. 公开文件与本机数据

| 路径 | 用途 | Git/公开源码 ZIP |
|---|---|---|
| scripts/、tests/、docs/、eagle-plugin/ 等 | 受控源码、测试、当前文档与插件源码 | 仅白名单文件 |
| config/local.example.json | 默认配置模板 | 纳入 |
| config/local.json | 本机模式、路径、Eagle/Chrome 设置 | 不纳入 |
| `%LOCALAPPDATA%\EcomImageCapture` | 外置 Chrome 登录资料及实例状态 | 不纳入 |
| runtime/、node_modules/ | 旧 Profile（若存在）、日志、恢复证据、可重建依赖 | 不纳入 |
| data/、output/ | 真实登记、回执、映射、素材、交付及恢复证据 | 不纳入 |
| Eagle 素材库 | 用户的实体资产与库信息 | 不纳入 |
| release/ | 本地候选包和独立验收目录 | 不纳入源码 ZIP/Git |

`.gitignore` 和 `scripts/public-files.mjs` 共用受控发布原则，新增公开文档或脚本同时维护相关白名单。发布前运行 audit-public，并独立检查实际归档成员、内容与私有数据排除。安装及源码不得硬编码作者的用户名、个人盘符或外部项目路径。

## 3. 发行包构建及独立验证

在干净源码上执行：

```powershell
node --test tests/*.test.mjs
node scripts/capture.mjs --self-test
node scripts/audit-public.mjs
node scripts/package.mjs --tag <版本标记>
```

版本标记替换为本次唯一标识；package 输出是真实 ZIP、文件数、路径、SHA-256。独立 ZIP 工具验证 CRC、成员清单及隐私排除。不要覆盖已有不明来源的候选包或用 TAR 改名为 ZIP。

将 ZIP 解压到与开发源码不同的干净目录，执行固定依赖安装和独立验证：

```powershell
npm ci --ignore-scripts --no-audit --no-fund
node --test tests/*.test.mjs
node scripts/capture.mjs --self-test
node scripts/audit-public.mjs
node scripts/setup.mjs --check
node scripts/build-eagle-plugin.mjs
```

所有公开 JS 脚本执行 node --check；构建出的 .eagleplugin 应核对 ZIP 结构、manifest、HTML、logo 及版本。构建不等于原生 Eagle 安装。不要在同一活动库上并行跑多个工作目录的采集。

## 4. 正式发行闸门（逐项记录）

| 验收项 | 通过标准 |
|---|---|
| 源码 | 工作树干净；公开文件、文档命令/链接、版本说明与源码一致 |
| 自动回归 | 完整 Node 测试、解析自测、公开审核、JS 语法检查通过；区分跳过与失败 |
| 独立 ZIP | CRC、白名单、干净目录固定依赖安装、全量测试和 setup --check 通过 |
| 插件构建 | 不依赖已有 release 文件，可重建对应 manifest 版本的插件包 |
| 浏览器生命周期 | Windows 本机实例归属、首选端口冲突、关闭与重启、跨目录复用、旧 Profile 兼容 |
| 跨设备与真实采集 | 在独立机器按安装指南，正常登录、真实新商品、实际 Eagle 实体/分类/映射/回执；按 copy/eagle 模式检查交付，验证长图及动态素材与重复情况 |
| 原生插件窗口 | 真实 Eagle 4.x 中从目录、切片和长图加载，检查动图、缩放、上下页与定位；模拟浏览器不能替代 |
| GitHub CI | 实际核验目标提交对应的 Windows Node 24 作业结果；当前工作流在 main/master push 或 PR 上触发，功能分支 push 本身不证明 CI 运行 |
| 发行决策 | 确认以上状态、版本标签、源码 SHA、ZIP 和插件包 SHA-256；另行授权合并/Release |

## 5. 历史候选验收与仍待事项

浏览器生命周期整改的上一候选基线 75da46e（2026-12-02/03）：开发工作树 322/322 自动测试、153/153 公开文件审计；真实 Windows 端口 9222 冲突时避让 9223、复用正确实例、正常关闭后重启成功；独立 ZIP 安装及测试 318 通过、4 跳过、0 失败。2026-12-03 PC2 用户确认新外置浏览器登录，旧 Profile 退役后 Chrome/Eagle MCP 再次通过。上述仅为该基线与本机记录，不代替后续文档版本或正式发行测试。

2026-12-03 文档标准化工作树本机全量回归 325/325、公开文件审计 155/155（包含文档链接、默认模板与 CLI 帮助一致性检查）。独立 ZIP、插件构建及最终提交的实际结果单独记录，不以本机测试替代。

仍待单独完成：新 Profile 下真实商品端到端采集、PC1 shared 实际连接/独立机器验证、目标提交 CI、原生 Eagle 插件现场完整验收。未完成项不得标为通过；不因文档整改自动合并 main 或发布 Release。开发、安装验收与真实采集分别记录。
