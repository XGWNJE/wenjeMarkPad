<div align="center">

<img src="icons/icon.svg" alt="MarkPad app icon" height="72">

# MarkPad

Turn Chrome's new tab page into a clean, tactile bookmark card pad—focused on display, with built-in AI MCP management, deep icon customization, and self-directed backups.

[![Version: 0.21.3](https://img.shields.io/badge/version-0.21.3-2da44e?style=flat-square)](manifest.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-2da44e?style=flat-square)](LICENSE)
[![Platform: Desktop Chrome](https://img.shields.io/badge/platform-Chrome-2563eb?style=flat-square)](#quick-start)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-8250df?style=flat-square)](manifest.json)
[![CI](https://github.com/XGWNJE/wenjeMarkPad/actions/workflows/ci.yml/badge.svg)](.github/workflows/ci.yml)
[![简体中文](https://img.shields.io/badge/lang-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-2563eb?style=flat-square)](README.md)

[Core Capabilities](#core-capabilities) · [MCP Management](#4-manage-bookmarks-via-mcp) · [Self-Directed Backup](#5-self-directed-backup--sync) · [Quick Start](#quick-start) · [Shortcuts](#keyboard-shortcuts)

</div>

![MarkPad animated hero: dark and light theme switch, 50% continuous squircle card grid, persistent labels, and bottom-centered frosted-glass Dock](assets/readme/markpad-hero.gif)

> Once your Chrome bookmarks bar fills up, links spill into nested menus that break your flow—while the default new tab page sits empty or cluttered with feeds you never asked for. MarkPad takes over the new tab page and lays out your everyday sites as crisp square cards ready for both mouse and touch.

## Core Capabilities

### 1. Focused Bookmark Display

- **Open at a glance**: Short titles stay visible under every icon so you never have to hover and guess. Click or tap once to open a site in the current tab or a background tab.
- **Continuous corners & dual themes**: Built around the restrained Lumen Index palette—neutral dark gray and warm-white light themes, default 50% native `squircle` continuous corners, and a bottom-centered frosted-glass Dock.
- **Fine-grained layout controls**: Switch between soft-gray plates and transparent card backgrounds, and smoothly tune card size, corner percentage, spacing, typography, and Dock opacity—adapting naturally to narrow windows and touch screens.

### 2. Refined, Tactile Interaction

![Refined interaction: 3D hover tilt, spring-damped drag reorder, 180ms hold-to-merge folders, centered frosted-glass overlay, and edge move/delete zones](assets/readme/markpad-interaction.gif)

- **Spring physics & drag-to-merge**: Cards respond to pointers with subtle 3D tilt and magnetic lift. Dragging shifts neighbors aside with damped spring physics; pause 180ms over another bookmark's center to merge both into a folder with a live 2×2 preview (or hold 180ms over a folder to absorb inside; empty folders are pruned automatically).
- **Centered frosted-glass folder overlay**: Opening a folder gently blurs and recedes the desktop while expanding a centered glass panel—with multi-level breadcrumbs, inline title renaming, and drag-out back onto the desktop.
- **Edge drop zones & batch organize**: Drag toward the left or right edge to reveal the folder move panel and confirmed delete zone, or toggle organize mode from the Dock for multi-select moves, sorting, and confirmed deletion.

### 3. Deep Icon Customization

![Deep icon customization: 99 built-in colorful flat SVG icons plus Icon Studio uploads, background blending, and scale tuning](assets/readme/markpad-icon-studio.gif)

- **99 built-in colorful flat vector icons**: Covers 94 popular websites and 5 folder types, with a one-click toggle between **Built-in First** and **Site Icons Only** (manually chosen icons are always preserved). Unmatched sites fetch and cache icon bytes locally in the background.
- **Full-control Icon Studio**: Upload PNG, APNG, GIF, JPG, WebP, or sanitized SVG files (scripts and external links are stripped automatically), pick between raw, auto soft-gray, or solid custom backgrounds, and dial in exact content scale—persisted reliably across sync via dual URL and path fingerprints.

### 4. Manage Bookmarks via MCP

![MCP bookmark management: AI Agent auditing duplicates, organizing folders, generating sanitized flat SVG icons, with edit-lock capsule and live refresh](assets/readme/markpad-mcp.gif)

- **Built-in full-lifecycle MCP server**: Connect [`mcp/server.mjs`](mcp/server.mjs) to Antigravity, Claude Desktop, Cursor, or Codex to manage your entire MarkPad setup in natural language through **26 tools** (see the [MarkPad MCP Guide](docs/mcp-guide.md), *in Chinese*).
- **Audit, organize, generate icons & tune preferences**: Detect duplicate URLs and empty folders, run atomic batch reorganizations, scan uncovered sites and write sanitized flat SVG icons directly, and adjust all 12 appearance and typography preferences.
- **Edit lock & automatic snapshots**: Active MCP writes acquire a lock file and display a lock capsule in the browser UI to prevent conflicting edits (opening bookmarks and browsing folders stay uninterrupted). Every write snapshots your config first and refreshes the tab automatically on unlock.

### 5. Self-Directed Backup & Sync

![Self-directed backup and sync: Independent mode vs Chrome Sync Guard, unified local config, WebDAV and private GitHub Gist sync, and selective rolling snapshot restore](assets/readme/markpad-backup-sync.gif)

- **Dual storage modes with Sync Guard**: Defaults to **Independent** mode so your bookmarks stay safely inside the extension, isolated from Chrome account sync mishaps. When switched to **Chrome Sync**, a sync guard distinguishes local edits from external sync changes and freezes the baseline with a one-click restore banner if a batch overwrite occurs (browsers that cannot align native bookmarks lock to Independent mode automatically).
- **Unified local config & bring-your-own cloud**: Register the lightweight Native Messaging host once and every browser on the same machine automatically shares `~/.markpad/markpad-config.json`. Across devices, opt into WebDAV, private GitHub Gist sync, or plain JSON import/export—all backups strip passwords and tokens automatically.
- **Rolling disk snapshots**: Up to 10 automatic snapshots are kept under `~/.markpad/snapshots/` before writes and restores, with module-level recovery for bookmarks, preferences, or icons individually.

## More Everyday Details

- **One-click toolbar bookmarking**: Click MarkPad's toolbar icon to save the active web or local file page straight into your current mode's bookmarks bar, with full-URL deduplication and instant badge feedback (`✓`, `=`, `!`, `?`).
- **10-language localization**: Follows your browser language automatically (falling back to English), or switch anytime between English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português (Brasil), and Русский.
- **Full keyboard workflow**: Navigate, create, rename, step back out of folders, multi-select, and zoom cards without leaving the keyboard.
- **Native Manifest V3, zero build**: Pure ES modules and CSS—no Node.js runtime, no bundler, no third-party tracking; icon caches and snapshots stay local by default.

## Quick Start

### Install the Extension

MarkPad requires **no Node.js, no build step, and no runtime dependencies** to run as an extension:

1. Download and extract this repository, or run `git clone https://github.com/XGWNJE/wenjeMarkPad.git`.
2. Open `chrome://extensions/` in desktop Chrome and enable **Developer mode**.
3. Click **Load unpacked** and select the repository root containing [manifest.json](manifest.json).
4. Open a new tab to start using MarkPad. Pin it from Chrome's Extensions menu if you want quick toolbar bookmarking.
5. *(Optional, for multi-browser unified config)* Run `native-host/install.cmd` (Windows) or `node native-host/install.mjs` (macOS / Linux) once so all browsers automatically share `~/.markpad/markpad-config.json`.

> **Browser Compatibility**: Built for modern desktop Chrome and tested on Ego Lite (Chromium 154). Edge, Brave, and Vivaldi are expected to work; Opera, Firefox, and Safari are not currently supported. See [Browser Compatibility](docs/browser-compatibility.md) for details.

### Run Tests

Current version: `0.21.3` (defined in [manifest.json](manifest.json)). See the [MarkPad MCP Guide](docs/mcp-guide.md) to let your AI Agent organize bookmarks, audit duplicates, generate icons, and manage snapshots. To run the automated test suite locally (requires Node.js):

```bash
npm test
```

The [CI workflow](.github/workflows/ci.yml) runs the same command on Node 24 for every push and pull request.

## Keyboard Shortcuts

Available on the new tab page (disabled while typing inside input fields):

| Key | Action |
| --- | --- |
| `N` / `Shift+N` | Create a new bookmark / folder in the current directory |
| `Backspace` / `Alt+←` | Go back to the parent folder (or close the folder overlay) |
| Arrow keys / `Enter` / `Space` | Move focus; open card or toggle selection in organize mode |
| `F2` / `Delete` | Rename focused card; delete focused or selected items (with confirmation) |
| Context Menu / `Shift+F10` | Open the action menu for the focused card |
| `Ctrl+Click` / `⌘+Click` | Toggle multi-selection (`Ctrl+A` / `⌘A` selects all in organize mode) |
| `=` / `+` / `-` | Zoom cards in / out |
| `Escape` | Close overlays or exit organize mode |

## Permissions and Data

| Permission | Purpose |
| --- | --- |
| `bookmarks` | Read, create, edit, move, and delete native Chrome bookmarks. |
| `storage` | Store custom icons, cached site icon bytes, and display preferences locally. |
| `tabs` | Open bookmarks in the current or background tab; read the active tab's title and URL when clicking the toolbar icon. |
| `nativeMessaging` | Optionally connect to the local config host (`com.wenje.markpad`) to auto-manage the unified config under `~/.markpad/`. |
| `<all_urls>` | Fetch site icon declarations and image bytes in the background for HTTP(S) bookmarks on demand. |

All preferences, internal snapshots, and icon caches stay on your device by default (site icons are cached as local image bytes after the first fetch, so normal browsing makes no external network requests). Remote connections happen only if you explicitly configure WebDAV or private GitHub Gist sync, and all backups and snapshots strip auth passwords and tokens automatically.

## Learn More

- **Guides** *(in Chinese)*: [MarkPad MCP Guide](docs/mcp-guide.md) · [Touch & Icon Guide](docs/touch-icon-guide.md) · [Brand & Visual Guide](docs/markpad-brand-visual-guide.md) · [Engineering Guide](docs/engineering-guide.md) · [Browser Compatibility](docs/browser-compatibility.md)
- **Project Layout**: Entry [index.html](index.html) / [main.js](main.js) · Background worker [background.js](background.js) · MCP server [mcp/](mcp/) · Core modules [core/](core/) · UI components [components/](components/) · Tests [tests/](tests/) · Agent rules [AGENTS.md](AGENTS.md)

## Acknowledgments & References

- [GSAP](https://gsap.com/): powers card hover, drag-reorder, and settle animations.
- [Lucide Icons](https://lucide.dev/): provides the UI line SVG icons (including icons derived from Feather Icons; see [vendor/lucide-LICENSE.txt](vendor/lucide-LICENSE.txt)).
