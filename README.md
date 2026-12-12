<div align="center">

<img src="icons/icon.svg" alt="MarkPad 应用图标" height="72">

# MarkPad

把 Chrome 新标签页变成顺手、克制的书签卡片面板——专注展示，支持 AI MCP 管理、图标深度定制与数据自助备份。

[![版本：0.21.2](https://img.shields.io/badge/version-0.21.2-2da44e?style=flat-square)](manifest.json)
[![协议：MIT](https://img.shields.io/badge/license-MIT-2da44e?style=flat-square)](LICENSE)
[![平台：桌面版 Chrome](https://img.shields.io/badge/platform-Chrome-2563eb?style=flat-square)](#快速开始)
[![扩展格式：Manifest V3](https://img.shields.io/badge/Manifest-V3-8250df?style=flat-square)](manifest.json)
[![CI](https://github.com/XGWNJE/wenjeMarkPad/actions/workflows/ci.yml/badge.svg)](.github/workflows/ci.yml)
[![English](https://img.shields.io/badge/lang-English-2563eb?style=flat-square)](README.en.md)

[核心能力](#核心能力) · [MCP 管理](#4-mcp-接口管理书签) · [数据备份](#5-数据自助选择备份与同步) · [快速开始](#快速开始) · [快捷键](#快捷键)

</div>

![MarkPad 动态主图：深浅主题切换、50% 连续圆角卡片墙、常显短标题与居中毛玻璃 Dock 栏](assets/readme/markpad-hero.gif)

> 平时攒了一堆常用网站，Chrome 顶部书签栏一长就折叠，层层点菜单又打断节奏；而每次新建标签页，往往只看到一片空白或无关推荐。MarkPad 直接接管新标签页，把你的常用入口铺成一眼可见的方形卡片面板，鼠标和触控都能直接打开与整理。

## 核心能力

### 1. 专注书签展示

- **开页即达的秩序感**：卡片下方始终显示短标题，无需悬停盲猜；点击或轻触一次即可在当前页或后台新标签页打开。
- **连续圆角与浅深双主题**：遵循 Lumen Index 视觉语言，提供中性深灰与温白浅色两套主题、50% 原生 `squircle` 连续圆角与底部居中毛玻璃 Dock 栏。
- **精细排版随手可调**：支持切换「柔灰底板 / 无底色透明」卡片风格，无级调节卡片尺寸、连续圆角比例、间距、字体字号与底栏透明度，在窄窗与触屏下自适应排布。

### 2. 细腻优雅的交互

![细腻优雅的交互：悬停 3D 微倾、弹簧阻尼拖拽让位、停留 180ms 合并建夹、居中毛玻璃浮层与左右边缘操作区](assets/readme/markpad-interaction.gif)

- **物理手感与合并建夹**：悬停时卡片轻倾并带柔和磁吸反馈；拖动卡片时邻卡按物理弹簧阻尼自然让位，停在另一张书签中央 180ms 即可合并创建带 2×2 缩略图的文件夹（停在文件夹中央 180ms 即可吸入移入，移空或删空后自动清理空夹）。
- **居中毛玻璃文件夹浮层**：点击文件夹后主桌面柔焦微缩退后，悬浮面板居中展开，支持多级面包屑返回、点击标题内联重命名以及将卡片拖出面板落回桌面。
- **边缘投放与批量整理**：拖动卡片至左右边缘自动呼出目录移动面板与确认删除区；底部 Dock 栏也支持一键进入整理模式，进行多选移动、同目录排序与确认删除。

### 3. 图标深度定制

![图标深度定制：内置 99 枚彩色扁平 SVG 图标切换，以及图标工坊自定义上传、背景融合与无级缩放](assets/readme/markpad-icon-studio.gif)

- **内置 99 枚彩色扁平矢量图标**：覆盖 94 类高频网站与 5 类常用文件夹，支持在设置中一键切换「优先内置」或「仅网站图标」（关闭自动匹配时依然保留已手动挑选的图标）；未命中网站会在后台按需抓取图标并本地缓存字节。
- **图标工坊全自由度微调**：支持上传 PNG / APNG / GIF / JPG / WebP / SVG（所有 SVG 均经安全清理剥离脚本与外链），自由切换原图、智能柔灰或定制纯色背景并无级调节缩放比例；图标绑定 URL 与路径双重指纹，同步不丢配置。

### 4. MCP 接口管理书签

![MCP 接口管理书签：AI Agent 调用内置 markpad MCP 工具体检查重、批量归类建夹、补齐扁平图标，互斥锁护航自动刷新](assets/readme/markpad-mcp.gif)

- **仓库内置全业务 MCP 服务**：只需将 [`mcp/server.mjs`](mcp/server.mjs) 接入 Antigravity、Claude Desktop、Cursor 或 Codex，即可通过 **26 个工具**用自然语言直接管理整个书签库（接入步骤见 [MarkPad MCP 指南](docs/mcp-guide.md)）。
- **体检、归类、生图与调参一气呵成**：支持全盘查重与空夹体检、单次原子批量建夹与移动、扫描无图标站点按规范生成合规扁平 SVG 并直写，以及读写全部 12 项外观与排版偏好。
- **编辑互斥锁与自动快照**：MCP 写入期间自动加锁，浏览器面板浮现锁态提示胶囊防止双向冲突（正常点击打开书签和浏览文件夹不受影响）；写入前自动留存磁盘快照，解锁后标签页无感刷新。

### 5. 数据自助选择备份与同步

![数据自助选择备份与同步：独立保存与 Chrome 同步护盾切换、本机统一配置、WebDAV / GitHub 私有 Gist 云端同步与滚动快照按模块回滚](assets/readme/markpad-backup-sync.gif)

- **双模式存储与同步护盾**：默认采用「独立保存」模式，将书签保存在扩展内部，彻底避开 Chrome 账号异常同步干扰；切回「跟 Chrome 同步」时，护盾自动区分本地操作与外部同步变更，遇到批量改删风险即冻结基线并弹窗提示一键还原（无法对齐原生书签的浏览器会自动锁定独立模式）。
- **本机统一配置与自助云端同步**：注册一次轻量本机桥接后，同一台电脑上的多个浏览器自动读写 `~/.markpad/markpad-config.json` 共享同一份配置；跨设备支持 WebDAV、GitHub 私有 Gist 远程同步及纯 JSON 导入导出，且所有备份自动剔除认证密钥与 Token。
- **自动滚动历史快照**：所有关键写入与恢复前均在 `~/.markpad/snapshots/` 自动留存快照（最多保留最近 10 份），支持按模块（书签 / 偏好 / 图标）精准回滚。

## 更多贴心细节

- **工具栏一键查重收藏**：点击 Chrome 工具栏上的 MarkPad 图标，直接把当前网页或本地文件页收入当前模式对应的书签栏，按完整 URL 查重并用 `✓` / `=` / `!` / `?` 徽标即时反馈。
- **10 种主流语言本地化**：自动跟随浏览器语言（回退英文），也可在设置中随时切换简体中文、繁體中文、English、日本語、한국어、Español、Français、Deutsch、Português (Brasil) 与 Русский。
- **全键盘快捷键支持**：从新建、重命名、返回上级到多选全选与缩放卡片，离开鼠标也能顺手操作。
- **Manifest V3 原生零构建**：纯原生 JavaScript 模块与 CSS，无 Node.js 运行时依赖、无第三方追踪，所有图标缓存与本地快照默认留在你的设备上。

## 快速开始

### 安装扩展

MarkPad 无需构建步骤、无需安装运行时依赖，直接加载仓库即可使用：

1. 下载并解压本仓库，或运行 `git clone https://github.com/XGWNJE/wenjeMarkPad.git`。
2. 在桌面版 Chrome 地址栏打开 `chrome://extensions/`，开启右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择包含 [manifest.json](manifest.json) 的仓库根目录。
4. 打开新标签页即可使用；如需工具栏一键收藏，在扩展菜单（拼图图标）中固定 MarkPad。
5. *（可选，多浏览器统一配置）* 运行一次 `native-host/install.cmd`（Windows）或 `node native-host/install.mjs`（macOS / Linux），即可自动共用 `~/.markpad/markpad-config.json`。

> **浏览器兼容性**：主要面向最新桌面版 Chrome，已在 Ego Lite（Chromium 154）实测主要功能；Edge、Brave、Vivaldi 预计兼容，Opera、Firefox、Safari 当前不兼容。详情见[浏览器兼容性说明](docs/browser-compatibility.md)。

### 运行测试

当前版本：`0.21.2`，以 [manifest.json](manifest.json) 为准。如需让 AI Agent 整理书签或生成图标，请参考 [MarkPad MCP 指南](docs/mcp-guide.md)。运行本地自动化测试（需 Node.js）：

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

- **专题文档**：[MarkPad MCP 指南](docs/mcp-guide.md) · [触控与图标说明](docs/touch-icon-guide.md) · [品牌与视觉规范](docs/markpad-brand-visual-guide.md) · [工程指南](docs/engineering-guide.md) · [浏览器兼容性](docs/browser-compatibility.md)
- **仓库结构**：页面入口 [index.html](index.html) / [main.js](main.js) · 后台入口 [background.js](background.js) · MCP 服务 [mcp/](mcp/) · 核心逻辑 [core/](core/) · 界面组件 [components/](components/) · 测试套件 [tests/](tests/) · 协作规范 [AGENTS.md](AGENTS.md)

## 致谢与引用来源

- [GSAP](https://gsap.com/)：驱动卡片悬停、拖拽让位与落位动效。
- [Lucide Icons](https://lucide.dev/)：提供界面线性 SVG 图标（含部分衍生自 Feather Icons 的图标，许可见 [vendor/lucide-LICENSE.txt](vendor/lucide-LICENSE.txt)）。
