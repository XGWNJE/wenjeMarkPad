<div align="center">

<img src="icons/icon.svg" alt="MarkPad app icon" height="72">

# MarkPad

Turn your Chrome bookmarks bar into a clean, touch-friendly card pad on every new tab.

[![Version: 0.14.0](https://img.shields.io/badge/version-0.14.0-2da44e?style=flat-square)](manifest.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-2da44e?style=flat-square)](LICENSE)
[![Platform: Desktop Chrome](https://img.shields.io/badge/platform-Chrome-2563eb?style=flat-square)](#quick-start)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-8250df?style=flat-square)](manifest.json)
[![CI](https://github.com/XGWNJE/wenjeMarkPad/actions/workflows/ci.yml/badge.svg)](.github/workflows/ci.yml)
[![简体中文](https://img.shields.io/badge/lang-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-2563eb?style=flat-square)](README.md)

[Why MarkPad](#why-markpad) · [Features](#features) · [Quick Start](#quick-start) · [Shortcuts](#keyboard-shortcuts) · [Learn More](#learn-more)

</div>

![MarkPad dark mode: colorful flat icons, continuous rounded corners, persistent labels, and bottom Dock](assets/readme/markpad-dark-preview.png)

> Dark mode · Colorful flat icons (default 50% continuous corners, persistent labels, and bottom-centered frosted-glass Dock). Captured from the live UI using public sample bookmarks; theme, transparent card background, and icon matching can be switched independently.

<details>
<summary>View light mode and Icon Studio previews</summary>

![MarkPad light mode: colorful flat icons and continuous rounded corners](assets/readme/markpad-light-preview.png)

![Icon Studio: editing an icon and previewing background fill and scale](assets/readme/markpad-icon-studio.png)

</details>

## Why MarkPad

Once your Chrome bookmarks bar fills up, links spill into nested menus that break your flow—while the default new tab page sits mostly empty or cluttered with feeds you never asked for.

MarkPad replaces the new tab page with a grid of square cards. It supports **Chrome Sync mode** (with external overwrite protection and snapshots) as well as **Independent mode** (automatically enabled when a browser cannot access or align native bookmarks). With the lightweight Native Messaging host, multiple browsers on the same machine automatically share one unified config at `~/.markpad/markpad-config.json` without manual folder picking, alongside WebDAV / private GitHub Gist remote sync.

## Features

- **Dual-mode storage & unified local config**: In **Chrome Sync** mode, a sync guard distinguishes your edits from external Chrome sync changes and freezes the baseline with a one-click restore banner on batch overwrites. On browsers where native bookmarks cannot be accessed or aligned, MarkPad automatically disables bookmark sync and switches to **Independent** mode. After a one-time host registration, all browsers automatically create and reuse the unified config under `~/.markpad/` (no per-user profiles), backed by rolling snapshots, JSON import/export, and optional WebDAV / private GitHub Gist sync.
- **Single-tap open, built for mouse and touch**: Click or tap once to open a site (in the current tab or a background tab) or enter a folder. Short titles stay visible under every icon so you never have to guess.
- **Drag-and-drop and batch organizing**: Cards shift with spring physics as you drag; hover over a folder center for 180ms to absorb inside, hover over another bookmark center for 180ms to merge both into a new folder with a live 2×2 preview of its first 4 items (empty folders are pruned automatically), click a folder to open it in a centered frosted-glass overlay (with multi-level back navigation, inline title rename, and drag-out onto the desktop), or drag toward the left/right edges to open the move panel and delete zone. The bottom-centered frosted-glass Dock also lets you toggle organize mode for multi-select moves, in-folder reordering, and confirmed deletion.
- **One-click toolbar bookmarking**: Click the MarkPad icon in Chrome's toolbar to save the active web or local file page straight to the bookmarks bar of your active mode, with full-URL deduplication and instant badge feedback (`✓`, `=`, `!`, `?`).
- **Built-in flat icons & Icon Studio**: Includes 88 website identities and 3 folder icons as clean colorful flat SVGs, with a Settings toggle to switch between **Built-in First** and **Site Icons Only** (disabling auto-matching while keeping manually chosen icons). Unmatched sites fetch and cache icon bytes locally in the background, or you can upload PNG/APNG/GIF/JPG/WebP/SVG files and tune background fill and scale—kept intact across sync via URL/path fingerprints.
- **Light/dark themes & flexible layout**: Switch between light and dark themes or toggle transparent card backgrounds, and fine-tune card size, squircle corner percentage, spacing, font family, and Dock background opacity.

### Live Previews

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/readme/demo-card-grid.gif" alt="Card grid and hover tilt glow" width="100%" /><br />
      <sub><b>Card Grid & Hover Glow</b> · 32% squircle corners with tilt feedback</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/readme/demo-drag-organize.gif" alt="Drag reorder and folder drop" width="100%" /><br />
      <sub><b>Precision Drag & Drop</b> · Smooth neighbor shift, folder drop & move panel</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="assets/readme/demo-icon-studio.gif" alt="Icon Studio background and scale" width="100%" /><br />
      <sub><b>Icon Studio</b> · 88+ built-in flat SVGs, background fill & fluid scale</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/readme/demo-theme-layout.gif" alt="Light/dark themes and squircle layout" width="100%" /><br />
      <sub><b>Dual Themes & Layout</b> · Light/dark switch with live corner & size tuning</sub>
    </td>
  </tr>
</table>

## Quick Start

### Install the Extension

MarkPad uses native ES modules and CSS—**no Node.js, no build step, and no runtime dependencies** are required to run the extension:

1. Download and extract this repository, or run `git clone https://github.com/XGWNJE/wenjeMarkPad.git`.
2. Open `chrome://extensions/` in desktop Chrome and enable **Developer mode**.
3. Click **Load unpacked** and select the repository root containing [manifest.json](manifest.json).
4. Open a new tab to start using MarkPad. Pin it from Chrome's Extensions menu if you want quick toolbar bookmarking.
5. *(Optional, for multi-browser unified config)* Run `native-host/install.cmd` (Windows) or `node native-host/install.mjs` (macOS / Linux) once so all browsers automatically share `~/.markpad/markpad-config.json`.

> **Browser Compatibility**: Built for modern desktop Chrome and tested on Ego Lite (Chromium 154). Edge, Brave, and Vivaldi are expected to work; Opera, Firefox, and Safari are not currently supported. See [Browser Compatibility](docs/browser-compatibility.md) for details.

### Run Tests

Current version: `0.14.0` (defined in [manifest.json](manifest.json)). To run the automated behavior test suite locally (requires Node.js):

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

- **Guides** *(in Chinese)*: [Touch & Icon Guide](docs/touch-icon-guide.md) · [Brand & Visual Guide](docs/markpad-brand-visual-guide.md) · [Engineering Guide](docs/engineering-guide.md) · [Browser Compatibility](docs/browser-compatibility.md)
- **Project Layout**: Entry [index.html](index.html) / [main.js](main.js) · Background worker [background.js](background.js) · Core modules [core/](core/) · UI components [components/](components/) · Tests [tests/](tests/) · Agent rules [AGENTS.md](AGENTS.md)

## Acknowledgments & References

- [GSAP](https://gsap.com/): powers card hover, drag-reorder, and settle animations.
- [Lucide Icons](https://lucide.dev/): provides the UI line SVG icons (including icons derived from Feather Icons; see [vendor/lucide-LICENSE.txt](vendor/lucide-LICENSE.txt)).
