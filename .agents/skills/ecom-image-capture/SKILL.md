---
name: ecom-image-capture
description: Use the existing Windows ecom-image-capture project for e-commerce image workflows across 淘宝、天猫、京东 and other platforms' existing local/Eagle assets. Route product-link capture only to verified supported URL entrypoints; do not assume all platforms support direct capture. Recognize ecom-image-capture, 电商图片采集, 竞品采集, 批量采集, 采集进度, Eagle 归档/缺图/原图导出/行业分类, 详情长图拼接, OCR 文案提取, 智能详情页解析/语义分屏/逐屏文案层级/重复角标, 本地切片预览, 详情页手机分享/手机看详情页/跨网络预览/GIF分享ZIP, 采集恢复, and project setup/diagnosis/maintenance. Use when the user asks to perform or inspect these concrete project workflows; do not capture, modify, or publish merely because a link, filename, or topic is mentioned.
---

# Ecom Image Capture

Use this Skill as the single intent router for the existing project, not a second capture or processing engine.

## Resolve the live project and host

- Use the current authorized Windows checkout or Local Workspace Router; honor the user's PC, path, and scope. Verify actual host, project root, Git state and current CLI help. Read project `AGENTS.md` and only the authoritative documents required for this task.
- For ChatGPT web, use the connected Windows workspace bridge (CodexPro where available); follow the host section in [operation guide](references/operation-guide.md). If an optional private `references/chatgpt-web.md` is supplied in the web distribution, read it for PC mappings. A cloud sandbox is not the user's Windows computer. Without verified access, report the narrow blocker instead of claiming execution.
- Use `ecom` as shorthand for `node scripts/ecom.mjs` or the project's `ecom.cmd`, not an assumed global command.
- Read [capability index](references/capabilities.json) for actual commands, source/platform constraints, documentation, permissions and status. Read [operation guide](references/operation-guide.md) for routing and gates. Reconcile with the live checkout; the live supported dispatcher and project rules win over a stale package. Do not invent a command, use a legacy alias as a separate engine, or assume a helper works for arbitrary input.

## Route the task

| Domain | Typical user intent | Primary route |
|---|---|---|
| Capture | 采集商品/竞品、批量链接、扫描、采集到哪了 | capture / batch / scan / batch-status |
| Assets | Eagle 归档、商品列表、导出原图、分类 | list / archive --check / export / industry |
| Processing | 拼详情长图、补长图、提取详情文案 | stitch / stitch-eagle / finish / ocr / detail-analyze |
| Preview and share | 本地/Eagle预览、手机看详情、分享ZIP | canonical plugin/HTML / share |
| Quality and recovery | 缺图、历史失败、原图复用、核验、修复 | verify-live --check / recover --check; documented evidence branch |
| Maintenance | 环境检查、安装、浏览器、插件、发行、跨机同步 | doctor / setup --check / browser status / documented maintenance entry |

Identify the requested intent, data source, platform, and whether it is inspection or authorized mutation. Explicit specialist/project selection takes precedence over generic routing. For compound tasks, follow actual stage prerequisites and skip already completed work; never capture again merely to stitch/export/share. If an existing product is incomplete or has uncertain writes, inspect/recover before new mutations. Do not run every command in the index.

## Platform and source boundary

- A live product URL, an existing product record, a verified Eagle folder/item, and a local image folder are different inputs.
- Current direct capture gate is HTTPS `detail.tmall.com/item.htm` with a valid ID. Preserve the full original URL/SKU parameters. Reject unsupported direct URLs before browser/Eagle actions; do not rewrite a JD or Taobao URL into Tmall.
- Local slice preview, documented local stitching and share ZIP are platform-independent; use the existing material from 淘宝、天猫、京东 or other sources. Native Eagle navigation depends on the actual folder/order map and plugin support. Current native special name patterns are Tmall/Taobao; do not claim verified JD native navigation or direct capture.
- Check live implementation and user-provided evidence if platform capabilities change.

## Intelligent detail analysis

For semantic screens or structured per-screen copy, use `detail-analyze check`, then `detail-analyze start --run <stable-id> --product <ID>` or `--source <absolute-static-image>`. Read actual request, overview and overlapping image windows; write a source-bound D2 proposal at the returned path. Advance the same run; read actual screen images, OCR index and proposal template; submit a visual-grounded copy proposal, then advance and verify status. See docs/SHARED-RUNTIME.md and the operation guide. Do not invent a provider or auto-label missing evidence, call a second capture, or treat provider_required/in_progress as completion. This route is Agent-assisted; independent accuracy remains unmeasured. Use existing completed run status rather than rerunning OCR. Legacy `ocr` remains unchanged.

## Mobile detail sharing

1. Use one intended source: `share --dir "<absolute folder>"`, `share --product <ID>`, `share --eagle-folder <folderId>`, or explicitly requested `share --eagle-selected`. Local share does not require Chrome or Eagle.
2. Run with `--check`. Stop on ambiguity, mixed versions, incomplete order, missing input or unreachable library. `--name-order` only after reviewing the intended single-version order.
3. If the user requested a package and preflight passes, run without `--check`. Original GIF/WebP bytes stay intact; output a unique verified ZIP containing responsive HTML under `output/mobile-share/`. `--no-open` skips desktop launch.
4. Return the actual Windows ZIP path, counts, size, hash verification and launch status. Default opens Explorer and https://hsk.oray.com/drop/; distinguish launch requested from GUI observed. User manually uploads. Never auto-upload, log in, open a public tunnel, or claim a published link. Do not alter sources, Eagle, receipts or existing plugin.

## Safety and acceptance

For inspection/discussion, choose read-only routes; preflight modes that update a local cache must be disclosed. For recovery, migration, index rebuilding, dependency installs, source closeout, Git actions and release, follow the actual project SOP and require corresponding authorization. Never replay an uncertain Eagle write. Use previous results as evidence, not approval. Report actual machine, command/result, verified outputs and remaining gaps. A returned process exit or ready state is not real capture, GUI, or public-host acceptance.
