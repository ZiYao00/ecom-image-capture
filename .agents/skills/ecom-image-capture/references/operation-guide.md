# Operation guide

Use this file to select and execute an intent route. The machine-readable [capabilities.json](capabilities.json) records the supported CLI dispatcher and explicit user-facing helper/GUI/maintenance entrypoints. The live project owns all detailed procedures; paths below are relative to the **live Windows project root**, not files bundled in this Skill.

## 1. Host entry and evidence

Local Agent: resolve the project with its authorized local filesystem/terminal. ChatGPT web: discover the connected CodexPro connector (or another authorized local bridge), open the actual requested Windows project, verify host name and Git status, then load `AGENTS.md` using the bridge. Read current help (`node scripts/ecom.mjs help`); read only the matching project guide. Call remote Windows commands through the verified bridge, never run them in the cloud as a substitute. Do not infer connector availability from a previous chat, blindly switch PCs or repeat uncertain writes. If a separate private chatgpt-web profile exists, use it for host mappings; otherwise use explicit user target or Local Workspace Router. Return Windows paths as text, not invented sandbox links. When the bridge cannot access the actual data, report the limitation.

## 2. Select by intent, not keyword alone

| Intent and data | Default route | Live project documentation |
|---|---|---|
| 新天猫商品链接 | doctor, inspect existing receipt/state, capture full URL once if eligible | docs/PIPELINE-RULES.md |
| 多个链接、批量采集 | batch <file> --check, then same list --apply if authorized | docs/PIPELINE-RULES.md |
| 仅扫描页面 | scan full supported URL; no Eagle import, may start browser | docs/PIPELINE-RULES.md |
| 刚才执行到哪里 | batch-status / read durable receipt and journal; never restart | docs/RECOVERY.md |
| 商品列表/导出 | list / export for verified existing product, no recapture | docs/USER-GUIDE.md |
| 归档/分类 | archive --check, industry --check/--list; change only authorized scope | docs/EAGLE-ARCHIVE-PLUGIN.md; docs/INDUSTRY-CLASSIFICATION.md |
| 已有商品长图 | check sources; stitch (local product), stitch-eagle --check, finish after archive check | docs/SHARED-RUNTIME.md; docs/EAGLE-ARCHIVE-PLUGIN.md |
| 本地独立切片拼接 | node scripts/stitch-detail.mjs --dir <folder>; verify source order, choose new output, FFmpeg required | docs/SHARED-RUNTIME.md |
| 智能详情解析/语义分屏/文案层级 | detail-analyze check → start → host visual proposals → advance/status | docs/SHARED-RUNTIME.md §5 |
| 详情文案/OCR | ocr <ID>; Eagle-only export first if needed; arbitrary directory OCR not claimed | docs/USER-GUIDE.md; docs/SHARED-RUNTIME.md |
| 本地/Eagle预览 | use canonical eagle-plugin/index.html; for registered offline product use html <ID> | docs/USER-GUIDE.md; docs/EAGLE-ARCHIVE-PLUGIN.md |
| 跨网络手机分享/ZIP | share source --check then pack; manual upload only | docs/USER-GUIDE.md §5.1 |
| 历史缺图/失败/去重 | verify-live --check or recover --check; use evidence-based recovery branch | docs/RECOVERY.md |
| 环境无法使用 | doctor, browser status, read-only MCP probe as needed | docs/INSTALL-WINDOWS.md; docs/MCP-DEPENDENCIES.md |
| 部署/更新/打包/发布 | setup --check, build-eagle-plugin.mjs, package.mjs or Git SOP only by scope | docs/INSTALL-WINDOWS.md; docs/GIT-COLLABORATION.md; docs/GITHUB-RELEASE.md |

The index includes all registered CLI commands, including compatibility aliases and specialist maintenance routes. These are discoverable but **not all routine automatic actions**. Use recover as the normal historical recovery entry, not legacy V2/new-engine switches or low-level v3 commands. Check exact option ordering in live help and docs. `--check` is not universally filesystem-read-only: recover may refresh local index, and scan can start/navigate the browser. Report these effects; avoid mutating checks when user asks for pure read-only inspection. Only make authorized scoped changes; do not perform all-library migration, source unlink, full index rebuild, installs, Git commit/push or release as a side effect of a normal task.

## 3. Platform/source matrix

| Source | Supported behavior | Boundary |
|---|---|---|
| Live Tmall URL | supported syntactic gate; actual site/login/collection still needs live verification | HTTPS detail.tmall.com/item.htm with 8-16 digit ID |
| Live Taobao / JD / other URL | do not claim direct capture from current baseline | no conversion or fabricated fallback; inspect actual route if updated |
| Local Taobao/Tmall/JD/other slices | format-based preview, share, documented local stitching | choose exactly intended directory and ordering; keep originals |
| Existing Eagle detail assets | actual mapped product or exact supported folder/selection, preview/share/export/stitch per command | verify membership, active library, physical bytes; no general claim that all platform-specific navigation works |
| Existing product OCR | documented product-based input | no claim of generic folder OCR; use separate supported tool if needed |

A successful local share does not prove platform collection. Static source checks are not real platform E2E. If no supported URL route exists, state that source can still be processed if the user already provides local/Eagle material; never silently scrape with an unrelated tool.

## 3.1 Intelligent detail analysis

Use `detail-analyze check`; existing verified Eagle product or an explicit static absolute long-image path only. Use a unique stable run ID, `start --run <run> --product <ID>` or `--source <image>`. Inspect returned `request` and actual overview/windows; fill D2-agent-proposals.json from the template with real semantic anchors and allowed intervals, product and source SHA. `advance --run <run>` performs D3/OCR and returns copy-provider request; read request, PROVIDER-GUIDE.md, template, actual annotated screens and OCR index; provide exact-once original line coverage, visual role/group/order, corrections only with visible evidence, uncertain IDs and repeated role decisions. Advance again; verify `status --run <run>`, report path and source/pixel integrity. Do not claim independent accuracy. Missing/multiple/changed source or absent vision stops the affected stage. Batch uses a project-local schema=1 JSON {items:[{run,product} or {run,source}]} and --batch-action start/advance/status; repeat same run, inspect status before retry; do not mix legacy and new generations. The old `ocr` route is unchanged. No additional model/service or manual review is required to generate an Agent-assisted report; independent audit is optional/deferred.

## 4. Preview / share distinctions

Use local preview for same-computer browsing, native Eagle preview for supported current-library navigation, and share for a portable mobile ZIP. The preview plugin uses a single canonical HTML; don't build another GUI or modify its assets for a share-only request. Local path reading requires Node-enabled native host; ordinary browsers use a picker/drop. The existing source's order may be different from filename order; fail closed on ambiguity.

## 5. Compound tasks and failures

For “采集→拼长图→手机分享”, verify the capture platform and fresh/existing product state, execute only necessary stages in order, verify original detail slots before downstream packaging. Normal capture may already create the long image; don't duplicate it. A static long image cannot substitute for original GIF slices in share. On interrupted/unknown capture, read durable receipts and locks before any next operation. Distinguish empty selection, ambiguous multiple folders, missing local file, offline MCP, unsupported URL, and platform publishing limit. Do not change unrelated services or permissions to force success.

## 6. Usage examples

- “电商图片采集：这个完整天猫链接” → capture if eligible.
- “把这些京东切片拼接成长图：<local folder>” → documented local stitch; no JD URL capture.
- “详情页手机分享：<local folder>” → share --dir; preflight, pack, open Drop.
- “Eagle 当前选中的详情页做分享包” → share --eagle-selected; empty/ambiguous selection stops.
- “刚才采集到哪了” → batch-status; do not restart.
- “这个商品没有长图” → inspect archive, finish only if authorized and complete.
- “检查这个商品缺图，先不修复” → verification, not capture or apply.
- “检查项目为什么打不开” → diagnosis, not install or upgrade.
- “这个详情页分享功能怎样用” → explain; no local execution unless requested.
- An isolated URL, path or project name without a clear operation is not blanket permission to write or publish.

## 7. Maintenance invariant

When a public CLI command or supported user-facing route changes, update capabilities.json, relevant Skill metadata and live documentation together. The project coverage test compares the CLI dispatcher with the registry, checks document/script paths and platform guard, and rejects missing/extra commands. Do not remove a registry entry while its CLI remains supported; mark old aliases as compatibility. The installed web ZIP is a distribution of this source, not another authority; check the live checkout before use.
