<div align="center">

<img src="icons/icon.svg" alt="MarkPad 应用图标" height="72">

# MarkPad

把 Chrome 书签栏变成顺手的方形卡片面板，鼠标和触控都能直接打开与整理。

[![版本：0.19.0](https://img.shields.io/badge/version-0.19.0-2da44e?style=flat-square)](manifest.json)
[![协议：MIT](https://img.shields.io/badge/license-MIT-2da44e?style=flat-square)](LICENSE)
[![平台：桌面版 Chrome](https://img.shields.io/badge/platform-Chrome-2563eb?style=flat-square)](#快速开始)
[![扩展格式：Manifest V3](https://img.shields.io/badge/Manifest-V3-8250df?style=flat-square)](manifest.json)
[![CI](https://github.com/XGWNJE/wenjeMarkPad/actions/workflows/ci.yml/badge.svg)](.github/workflows/ci.yml)
[![English](https://img.shields.io/badge/lang-English-2563eb?style=flat-square)](README.en.md)

[为什么做它](#为什么做它) · [核心体验](#核心体验) · [快速开始](#快速开始) · [快捷键](#快捷键) · [了解更多](#了解更多)

</div>

![MarkPad 动态主图：高频书签卡片、悬停微倾、拖拽排序与居中毛玻璃文件夹浮层](assets/readme/markpad-hero.gif)

> 深色模式 · 彩色扁平图标（默认 50% 连续圆角、常显标题与底部居中毛玻璃 Dock 栏）。按当前界面 1:1 制作，演示悬停微倾、拖拽让位排序与居中毛玻璃文件夹浮层；浅深主题、卡片透明底色与图标匹配策略可分别切换。

<details>
<summary>查看浅色界面、图标工坊与设置面板预览</summary>

![MarkPad 浅色界面：50% 连续圆角、2×2 文件夹缩略图与居中毛玻璃 Dock](assets/readme/markpad-light-preview.png)

![图标工坊：编辑图标、预览背景融合与缩放效果](assets/readme/markpad-icon-studio.png)

![外观设置：浅深主题、图标策略、卡片底色、尺寸与连续圆角调节](assets/readme/markpad-settings-panel.png)

![数据与同步设置：独立保存 / Chrome 同步切换、云端同步与本机统一配置](assets/readme/markpad-sync-panel.png)

</details>

## 为什么做它

平时攒了一堆常用网站，Chrome 顶部书签栏一长就折叠，层层点菜单又打断节奏；而每次新建标签页，往往只看到一片空白或无关推荐。

MarkPad 直接接管新标签页，把你的书签铺成大卡片。支持**跟 Chrome 同步**（带外部同步覆盖防护与历史快照）和**独立书签模式**（遇到无法调用或对齐原生书签的浏览器会自动关闭同步并改用独立配置）；同时支持通过本机配置桥接自动管理预设路径 `~/.markpad/` 中的统一配置文件，让多个浏览器无需手动选文件夹即可自动沿用同一份配置，并支持 WebDAV / GitHub 私有 Gist 远程同步。

## 核心体验

- **双模式存储与自动统一配置**：默认采用「独立保存」模式，书签保存在扩展内部不受 Chrome 账号同步与跨浏览器环境干扰；切换为「跟 Chrome 同步」时，由护盾自动区分本地操作与 Chrome 外部同步变更，遇到批量改删或覆盖风险即冻结基线并弹窗提示还原（无法调用或对齐原生书签的浏览器会自动锁定「独立配置」）。通过一次性注册的本机配置桥接，多个浏览器会自动读写预设路径 `~/.markpad/markpad-config.json`（不创建多用户配置），新浏览器装上即自动沿用统一配置，并支持自动内部快照、JSON 导入导出及 WebDAV / GitHub 私有 Gist 远程同步。
- **即点即开，鼠标触控都顺手**：普通模式点击或轻触一次直接打开（支持当前页或后台新标签页），整理模式切换选中；卡片下方始终显示短标题，无需悬停盲猜。
- **拖拽与批量整理**：鼠标拖动时邻卡以物理弹簧阻尼自动让位，停在文件夹中央 180ms 即可松手吸入移入；将普通书签拖到另一张书签中央停留 180ms 可直接合并创建新文件夹并展示前 4 项 2×2 缩略图（移空或删空后自动清理空文件夹）；点击文件夹可在屏幕中央毛玻璃浮层中展开（支持多级返回、点标题重命名及将卡片拖出面板落回桌面）；拖向左右两侧边缘呼出移动面板和确认删除区。底部居中毛玻璃 Dock 栏也支持一键进入整理模式，进行多选移动、同目录排序与确认删除。
- **工具栏一键收藏**：点击 Chrome 工具栏上的 MarkPad 图标，直接把当前网页或本地文件页添加到当前模式对应的书签栏；按完整 URL 查重，并用 `✓` / `=` / `!` / `?` 徽标给出即时反馈。
- **内置扁平图标与图标工坊**：内置 88 类网站与 3 类文件夹彩色扁平 SVG 图标，支持在设置中切换「优先内置」或「仅网站图标」（关闭自动匹配时保留已手动挑选的图标）；未命中时后台按需抓取网站图标并把字节缓存在本地；也支持上传 PNG/APNG/GIF/JPG/WebP/SVG 或复制提示词生成后自定义背景与缩放，图标配置随 URL / 路径双重指纹保留。
- **浅深主题与精细排版**：提供浅色／深色双主题与卡片「默认底色 / 无底色透明」切换，可无级调节卡片尺寸、连续圆角比例、间距、字体与底栏背景透明度，在窄窗和触屏下自动适应。
- **10 种主流语言本地化**：自动跟随浏览器语言（回退英文），并可在「设置 → 操作」中随时手动切换简体中文、繁體中文、English、日本語、한국어、Español、Français、Deutsch、Português (Brasil) 与 Русский。

## 快速开始

### 安装扩展

MarkPad 采用原生 JavaScript 模块与 CSS，**无需 Node.js、无需构建步骤、无需安装运行时依赖**，直接加载即可使用：

1. 下载并解压本仓库，或运行 `git clone https://github.com/XGWNJE/wenjeMarkPad.git`。
2. 在桌面版 Chrome 地址栏打开 `chrome://extensions/`，开启右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择包含 [manifest.json](manifest.json) 的仓库根目录。
4. 打开新标签页即可使用；如需工具栏一键收藏，在扩展菜单（拼图图标）中将 MarkPad 固定。
5. 如需让同一台电脑上的多个浏览器自动共用 `~/.markpad/markpad-config.json` 统一配置，运行一次 `native-host/install.cmd`（Windows）或 `node native-host/install.mjs`（macOS / Linux）即可，无需在扩展内手动选择文件夹。

> **浏览器兼容性**：主要面向最新桌面版 Chrome，已在 Ego Lite（Chromium 154）实测主要功能；Edge、Brave、Vivaldi 预计兼容，Opera、Firefox、Safari 当前不兼容。详情见[浏览器兼容性说明](docs/browser-compatibility.md)。

### 运行测试

当前版本：`0.19.0`，以 [manifest.json](manifest.json) 为准。如需让 AI Agent 整理书签、查重体检、补充图标或微调精细外观，可参考 [MarkPad MCP 指南](docs/mcp-guide.md)。如需运行本地自动化行为测试（需 Node.js）：

```bash
npm test
```

推送到 GitHub 或提交 PR 时，[CI 工作流](.github/workflows/ci.yml) 会在 Node 24 上执行同一命令。

## 快捷键

在新标签页内使用（输入框聚焦时不触发全局快捷键）：

| 按键 | 操作 |
| --- | --- |
| `N` / `Shift+N` | 在当前文件夹新建书签／文件夹 |
| `Backspace` / `Alt+←` | 返回上级文件夹（第一层时收起文件夹浮层） |
| 方向键 / `Enter` / `Space` | 移动焦点；打开卡片或整理时切换选择 |
| `F2` / `Delete` | 重命名聚焦卡片；删除当前聚焦或已选项目（均先确认） |
| 菜单键 / `Shift+F10` | 打开聚焦卡片的操作菜单 |
| `Ctrl+点击` / `⌘+点击` | 切换卡片选中状态以多选（整理时 `Ctrl+A` / `⌘A` 全选） |
| `=` / `+` / `-` | 放大／缩小卡片 |
| `Escape` | 关闭弹层或退出整理 |

## 权限与数据

| 权限声明 | 用途 |
| --- | --- |
| `bookmarks` | 读取、创建、修改、移动和删除 Chrome 原生书签。 |
| `storage` | 在本机保存自定义图标、网站图标字节缓存与显示偏好。 |
| `tabs` | 在当前页或后台新标签页打开书签；点击工具栏图标时读取当前页标题与地址。 |
| `nativeMessaging` | 可选连接本机配置桥接（`com.wenje.markpad`），在预设路径 `~/.markpad/` 自动创建并读写跨浏览器统一配置。 |
| `<all_urls>` | 仅在后台按需抓取 HTTP(S) 书签网站的图标声明与图片字节。 |

所有外观设置、内部快照与图标缓存默认均留在本地（网站图标在首次获取后缓存字节，后续展示不再访问原网站）。仅在你主动启用 WebDAV 或 GitHub 私有 Gist 同步时才会连接你指定的远端服务，且所有备份与快照均自动剔除认证密钥与 Token。

## 了解更多

- **专题文档**：[触控与图标说明](docs/touch-icon-guide.md) · [品牌与视觉规范](docs/markpad-brand-visual-guide.md) · [工程指南](docs/engineering-guide.md) · [浏览器兼容性](docs/browser-compatibility.md)
- **仓库结构**：页面入口 [index.html](index.html) / [main.js](main.js) · 后台入口 [background.js](background.js) · 核心逻辑 [core/](core/) · 界面组件 [components/](components/) · 测试套件 [tests/](tests/) · 协作规范 [AGENTS.md](AGENTS.md)

## 致谢与引用来源

- [GSAP](https://gsap.com/)：驱动卡片悬停、拖拽让位与落位动效。
- [Lucide Icons](https://lucide.dev/)：提供界面线性 SVG 图标（含部分衍生自 Feather Icons 的图标，许可见 [vendor/lucide-LICENSE.txt](vendor/lucide-LICENSE.txt)）。
