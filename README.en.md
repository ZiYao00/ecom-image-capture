# ecom-image-capture

[中文 README](README.md) · [Windows setup](docs/INSTALL-WINDOWS.md) · [User guide (Chinese)](docs/USER-GUIDE.md)

A Windows-first command-line tool for supported Tmall product pages. It uses an installed Google Chrome, project-local Chrome DevTools MCP, the official Eagle MCP Server plugin, and Eagle's local Web API to capture, archive, and verify main and detail images. It preserves original animation files, supports industry folders, serial batch capture, detail-long JPEGs, an Eagle preview plugin, and optional OCR.

**Release status:** public beta candidate. The CLI version is in [package.json](package.json); the separate Eagle preview plugin version is in [manifest.json](eagle-plugin/manifest.json). Source branches and local packages are not formal GitHub Releases. Only supported HTTPS `detail.tmall.com/item.htm` URLs are accepted by the normal capture CLI.

## Requirements

- [Node.js](https://nodejs.org/) 24+; the unified capture, fingerprint index and historical-recovery workflow require Node 24+. Windows CI targets Node 24.
- [Google Chrome](https://www.google.com/chrome/) desktop application.
- Eagle 4.0 Build 12+ and the official [MCP Server plugin](https://community-cn.eagle.cool/plugin/mcp-server), enabled in your own asset library.
- Optional FFmpeg and FFprobe for automatic or manual long-image stitching; optional Python OCR for text extraction.

No author-specific workstation, shared browser service, external AI runtime, or CodexPro installation is required for the default project mode.

## Install and capture

Download the source ZIP or clone this repository to a writable local directory. Open PowerShell in the directory containing `package.json`:

```powershell
node scripts/ecom.mjs setup
.\ecom.cmd doctor
```

Setup installs the pinned project-local dependency when necessary, initializes missing local files without replacing existing config/records, launches managed Chrome, and checks Eagle MCP. Sign in to Tmall manually in the dedicated Chrome window and open the intended Eagle library. Follow any returned `nextActions`.

```powershell
.\ecom.cmd capture "<complete original Tmall product URL>"
.\ecom.cmd list
```

Replace the placeholder with the full original URL, including its parameters. A ready environment does not establish site login or successful capture.

To scan without Eagle import use `scan`. A UTF-8 text file with one URL per line or a JSON array of URL strings can be checked with `batch "urls.txt" --check`, then executed serially using `--apply`. Version 0.3.0 uses one exact-byte SHA-256 engine for both single and serial batch capture. The active library's local fingerprint index is initialized or incrementally refreshed before importing; verified existing assets are reused instead of uploaded again. Never replay a failed or uncertain import.

## Output and preview

The default `storageMode: "copy"` archives verified originals in Eagle and copies local main/detail images plus an offline HTML preview into the selected output directory. Optional `"eagle"` mode avoids redundant local image copies and uses the Eagle preview plugin; `export` copies verified existing files when needed. Both retain local receipts, indexes and mappings.

```powershell
node scripts/build-eagle-plugin.mjs
```

Install the generated `release/Eagle-Detail-Preview-<version>.eagleplugin` through Eagle's supported installation interface. This is a different plugin from the official MCP Server. Select detail images/a detail folder or a stitched image, then open the preview. The same canonical `eagle-plugin/index.html` also previews authorized local folders; absolute path loading is available in the Eagle Node-enabled host, with local sorting and manual ordering. See [Eagle preview and archive guide](docs/EAGLE-ARCHIVE-PLUGIN.md). Long images are generated from verified Eagle sources with FFmpeg; JPEGs are static, original GIF/animated WebP assets remain intact.

### Mobile detail sharing

Run `node scripts/ecom.mjs share --dir "<absolute detail folder>"`, `share --product <productId>`, `share --eagle-folder <folderId>`, or `share --eagle-selected`. Use `--check` for preflight or `--no-open` to generate the ZIP without launching Windows Explorer and the manual hosting page. The generated ZIP contains an independent responsive index.html and original image bytes, including animations; it is verified and saved in the ignored output/mobile-share directory. The command does not upload, modify sources, or alter Eagle. Eagle source identity and live readback are required; selected folders or items must identify one unambiguous detail folder. See the user guide for limits and recovery.

The project-scoped Agent Skill lives in `.agents/skills/ecom-image-capture/SKILL.md`. It routes capture, Eagle archive, stitching, OCR and mobile detail sharing to the same CLI. Native discovery depends on the host; the distributable skill does not install the project or enable automatic uploads.

The Skill covers capture, assets, processing, preview/share, quality/recovery and maintenance. Its machine-readable registry is checked against the actual CLI. Existing local images from Taobao, Tmall, JD and other sources can use supported format-based processing; this does not imply direct capture from those platforms' URLs. ChatGPT web must connect to the actual authorized Windows checkout.

## Local data and upgrades

New managed Chrome installations use `%LOCALAPPDATA%\EcomImageCapture\chrome-profile`, resolved for the current Windows user. Re-extracting newer source under a different folder can reuse that browser profile; website sessions may expire independently. Existing legacy project profiles are preserved by default. Explicit migration and custom paths are described in [local configuration](config/README.md).

Source updates do not synchronize product history, Eagle item IDs, or libraries. Preserve `config/local.json`, `data/`, relevant `output/` and recovery evidence. Never share credentials or private runtime data. Follow [installation and update instructions](docs/INSTALL-WINDOWS.md) before replacing a source directory.

## Documentation

- [User guide](docs/USER-GUIDE.md), [configuration](config/README.md), [MCP dependency contract](docs/MCP-DEPENDENCIES.md), [FFmpeg and OCR](docs/SHARED-RUNTIME.md)
- [Industry classification](docs/INDUSTRY-CLASSIFICATION.md), [Eagle archive and preview](docs/EAGLE-ARCHIVE-PLUGIN.md)
- [Agent instructions](AGENTS.md), [pipeline rules](docs/PIPELINE-RULES.md), [recovery](docs/RECOVERY.md)
- [Contributing](CONTRIBUTING.md), [Git collaboration](docs/GIT-COLLABORATION.md), [release gates](docs/GITHUB-RELEASE.md), [changelog](CHANGELOG.md), [security](SECURITY.md)

Normal capture and batch share the unified engine. Legacy V2/V3 receipt identifiers remain compatible for evidence-driven recovery, not engine selection. The old experimental setting no longer chooses an engine; browser-response acquisition is available only as a read-only diagnostic. The local 0.3.0 candidate is not a stable public release. Do not change a real asset library or delete historical receipts to resolve an uncertain import.

### Agent-assisted structured detail analysis

Use `ecom detail-analyze check` then `start --run <run> --product <ID>` or `--source <absolute static long image>`. Advance the same run with actual host visual proposals; verify status and the HTML/TXT/JSON output. No implicit capture or Eagle writes; independent human accuracy not yet measured. See [runtime guide](docs/SHARED-RUNTIME.md).
