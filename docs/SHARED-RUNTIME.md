# 可选共享 FFmpeg、FFprobe 与 OCR 运行时

基本图片采集要求 Windows、Node、Chrome MCP 与 Eagle MCP。OCR 为按需能力；新商品完整归档后会尝试自动生成详情长图，自动和手动拼接都需要 FFmpeg/FFprobe。缺少可选依赖不阻断基本图片采集，后处理完成度须单独报告。

## 1. 不复制原图的 Eagle 直读拼接

`node scripts/ecom.mjs stitch-eagle <商品ID> [宽度] [--date YYYY-MM-DD] [--check]`

程序直接读取 Eagle 当前库的已分类图片路径、SHA-256、尺寸和序号；使用本机 FFmpeg 进行拼接，仅将结果导入 Eagle 商品 ID 根目录。**无须先用 `ecom export` 导出整套原图。**

> JPEG 长图只能使用动画素材的静态帧。GIF/动画 WebP 仍在 Eagle 中保留原文件与连续预览。

## 2. FFmpeg 路径优先级

在被 Git 忽略的 `config/local.json` 中按需设置：

```json
{
  "ffmpegExecutablePath": "C:/your-tools/ffmpeg/bin/ffmpeg.exe",
  "ffprobeExecutablePath": "C:/your-tools/ffmpeg/bin/ffprobe.exe"
}
```

优先级：环境变量 `STITCH_FFMPEG` / `STITCH_FFPROBE` > 本机配置中的路径 > 系统 PATH。普通 JPEG/GIF 的拼接可用旧版 FFmpeg，但部分 **动画 WebP** 需要 FFmpeg 9 或经实际验证的其他支持版本。

Eagle 内置 FFmpeg 插件属于 Eagle 管理的依赖；不要通过直接覆盖其目录来升级。Agent 直接使用本机独立 FFmpeg，既支持新格式又避免影响其他 Eagle 插件。

## 3. OCR 可选运行时

共享图像工具环境检查使用 `SHARED_PYTHON` > `sharedPython`；OCR 执行使用 `ECOM_OCR_PYTHON` > `ocrPython` > 项目 `runtime/ocr/.venv/Scripts/python.exe`（已有 shared 模式兼容旧路径）。二者不是同一配置。不存在时按 [安装指南](INSTALL-WINDOWS.md) 选择可选 OCR 安装流程，不使 OCR 依赖阻止正常图片采集。

## 4. 核验

```powershell
node scripts/ecom.mjs doctor
node scripts/ecom.mjs archive <商品ID> --check
node scripts/ecom.mjs stitch-eagle <商品ID> --check
node --test tests/*.test.mjs
```

真实导入必须通过 Eagle 回读实体文件、宽高、SHA-256、目标文件夹关联；如 Eagle 返回 ID 但缺少实体文件，保留状态并停止自动重复提交。

## 5. Agent 辅助智能详情页解析

新增统一入口 `ecom detail-analyze`。复用配置好的隔离 OCR Python（与旧 OCR 相同优先级），`check` 实际检查 RapidOCR、ONNX Runtime、OpenCV、Pillow、NumPy；缺失时停止该能力，不影响采集，不自动安装。

```powershell
node scripts/ecom.mjs detail-analyze check
node scripts/ecom.mjs detail-analyze start --run analysis-001 --product <商品ID>
# 或 --source "<明确的绝对路径静态长图>"（不同时指定 product）
node scripts/ecom.mjs detail-analyze advance --run analysis-001
node scripts/ecom.mjs detail-analyze status --run analysis-001
```

1. start 只读核验唯一已存在长图；商品模式核验实时 Eagle 成员、原回执和物理哈希，支持已证明的同库重命名。不得自动采集、重拼或导入。显式静态图片输入不依赖 Eagle。
2. 返回 segmentation_provider_required 时，实际看 overview 与重叠窗口；按 segmentation-proposal-template.json 在返回 proposal 路径创建来源绑定提案（schema=1，实际 provider，商品ID/SHA，原图 y/lo/hi/reason）。按独立版式模块，不按固定高度。advance 执行安全校准、无损裁切和 OCR。
3. 返回 copy_provider_required 时，查看 request.json、PROVIDER-GUIDE.md、proposal-template.json、evidence/ocr-index.txt、原始分屏及标框图。按视觉阅读顺序、文案层级、卖点强调/描述归组，原 OCR ID 恰好归属一次；纠错或补录只根据可见证据，疑点保留，重复文字按每次出现角色判断。创建返回路径的 semantic-proposals.json，advance 同一 run。
4. candidate_complete 表示 Agent 辅助报告完成；返回 report/repeat_review 路径，含完整/核心 TXT、结构化 JSON、HTML 和原始证据。实际状态与哈希验证后交付，不把人工准确率未测说成达标。status 只读；若中断或 batch_in_progress，先回读同一 run，不重新提交。已完成同 run 短路；跨 run 精确身份复用分屏/OCR，语义提案保持本 run。
5. 批量：`detail-analyze batch --manifest <项目内JSON> --batch-action start|advance|status`，清单 schema=1、items 每项 run 与 product 或绝对 source。串行失败隔离，整批/单 run 互斥；每件仍需真实宿主视觉提案。历史 run（旧运行脚本仍在本机时）可直接 status/advance；新运行与旧运行不要混在一份清单。新运行数据在 runtime/detail-analysis，报告 output/detail-analysis/pilot/<run>，原候选及旧 OCR 不改。禁止把用户图片、输出与回执收入源码包。

本机可用阶段，不宣称无人值守 VLM 或独立人工准确率通过。人工盲标与公开发行验收后置；报告会标注 human_verified=false。缺少视觉能力时停在 provider_required，不伪造提案。
