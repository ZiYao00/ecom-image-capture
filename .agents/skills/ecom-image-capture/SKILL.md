---
name: ecom-image-capture
description: Use the existing Windows ecom-image-capture project for Tmall/Taobao product image capture, batch collection, Eagle archives and competitor detail images, verified detail-long stitching, offline detail previews, detail-copy OCR, and mobile detail sharing (详情页手机分享、手机看详情页、跨网络预览、详情切片打包、GIF预览ZIP). Recognize explicit aliases ecom-image-capture and 电商图片采集, and route natural-language tasks involving an actual product link, Eagle product/folder/selection, or local detail-slice directory. Do not treat general discussion, generic image downloads, or a filename alone as authorization to capture or publish.
---

# Ecom Image Capture

## Resolve the live project

Use the existing authorized Windows checkout; do not recreate its code or install a second runtime. Resolve the project via the current workspace or Local Workspace Router, using the user's specified computer/path. Verify host, project root and Git state; read `AGENTS.md` and the relevant sections of `docs/USER-GUIDE.md`. Follow project-native commands and current documentation. Never transfer private images, receipts, or credentials into a skill bundle.

## Route by intent

| Intent | Project entry |
|---|---|
| 采集天猫商品主图/详情图、采集竞品链接 | `ecom capture` with the full original supported URL |
| 批量采集、批量商品链接 | `ecom batch` with the current project preflight/apply contract |
| Eagle 商品归档、查缺图、恢复 | Read `docs/RECOVERY.md` and `docs/EAGLE-ARCHIVE-PLUGIN.md`; use the corresponding verified command |
| 拼接详情长图 | `ecom stitch-eagle` or `ecom stitch`; preserve original animations |
| 本地详情页浏览、Eagle 手机预览插件 | Read the preview section of `docs/USER-GUIDE.md`; use the existing canonical preview |
| 详情图文案提取、商品详情 OCR | `ecom ocr` with documented prerequisites |
| 手机看详情页、跨网络预览、手机分享包、GIF 分享 ZIP | `ecom share`, below |

In commands, `ecom` means `node scripts/ecom.mjs` or the project's `ecom.cmd`; do not assume global installation. Never use a capture, stitch or import command to fulfill a share-only task. For consultation or inspection only, do not modify files.

## Mobile detail sharing

1. Identify exactly one intended source. For a local folder use `share --dir "<absolute path>"`; for a known Eagle product use `share --product <productId>`; for a known Eagle detail folder use `share --eagle-folder <folderId>`; for explicitly requested current Eagle selection use `share --eagle-selected`. Never infer a stale selection or choose a competing version. Local sharing needs no Eagle or Chrome connection.
2. Run the same command with `--check`. Stop on missing files, mixed or ambiguous ordering, unsupported formats, conflicting Eagle selection, or unreachable library. Use `--name-order` only after the intended single-version natural order is established. Do not silently skip missing slices.
3. On successful preflight and a request to create a package, run the command without `--check`. Preserve source bytes (including GIF/animated WebP); generate only the standalone mobile HTML and verified ZIP in `output/mobile-share/`. Do not edit source files, Eagle contents, or the existing preview plugin. Use `--no-open` when the user requests packaging only or desktop access is unavailable.
4. Return the actual local ZIP path, slice/GIF counts, byte size and verification status. Default desktop launch selects the ZIP and opens https://hsk.oray.com/drop/; distinguish launch_requested from observed GUI success. If either launch fails, give the real ZIP path and upload URL. The user manually uploads the ZIP; never auto-upload, log in, create a public server, or claim the link is published. Platform retention/quota and phone access require actual user verification.

Examples: “详情页手机分享：这个切片文件夹 <路径>”, “把 Eagle 商品 <ID> 做成手机预览分享包”, “将 Eagle 当前选中的详情页打包，打开上传网页”. Explicit name/alias is optional when intent is clear and the host discovers this skill. If automatic discovery is absent, name the project and target PC explicitly and use the same project commands.

## Boundaries

Read the project rules before any capture, recovery, archive, or dependency operation. Respect current task authorization, preserve historical evidence, and never replay uncertain Eagle writes. Do not install dependencies, change unrelated settings, commit/push, or publish releases without the corresponding authorization. Report verified, failed and pending stages separately.
