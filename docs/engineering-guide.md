# MarkPad 工程指南

本文描述当前代码职责、数据边界与验证方法。用户操作见 [README](../README.md)，协作入口见 [AGENTS.md](../AGENTS.md)。

## 文件职责

| 位置 | 职责 |
| --- | --- |
| `manifest.json` | 名称、安装版本、固定公钥 `key`、权限、新标签页与后台入口 |
| `index.html` / `main.js` / `theme-init.js` | 页面结构、组件装配与全局交互、首次绘制前的主题初始化 |
| `core/BookmarkStore.js` | Chrome 书签读写、树与子项查询、图标数据和缓存 |
| `core/sync/*` | 双模式书签树、书签能力探测、防覆盖护盾、预设路径统一配置、WebDAV/Gist 远程同步与 `SyncManager` |
| `native-host/*` | 零依赖 Node Native Messaging 宿主（`com.wenje.markpad`）与一次性注册脚本 |
| `mcp/*` | 零依赖 MarkPad 全业务 MCP 服务（书签管理与体检、图标生成直写、全部偏好读写、快照恢复） |
| `components/SyncUI.js` | 底栏同步状态按钮、快捷浮层、警示条与「数据与同步」设置页签 |
| `core/QuickBookmark.js` / `background.js` | Chrome 工具栏点击收藏、按地址去重与标签页结果反馈 |
| `core/Router.js` / `core/EventBus.js` | 文件夹导航与浏览器历史、组件间事件通信 |
| `core/i18n.js` / `_locales/*` | 10 种主流语言本地化词典加载、占位符替换、时间格式化与即时切换 |
| `core/IconLibrary.js` | 应用 UI 的线性 SVG 图标，包括默认文件夹图标 |
| `core/icons/` / `background.js` | 书签图标解析、上传处理、安全清理及网站声明抓取 |
| `components/BookmarkGrid.js` / `FolderOverlay.js` / `BookmarkCard.js` | 主桌面网格、居中悬浮文件夹展开层、选择、排序及单卡片交互 |
| `components/GridDragController.js` / `components/DragFloatingCard.js` / `core/DragOrder.js` / `core/SpringPhysics.js` | Pointer Events 拖拽会话、真实悬浮卡片、物理弹簧补位与固定插槽命中 |
| `core/DropTargetGeometry.js` | 拖拽侧栏当前可见矩形与圆角命中 |
| `core/MenuInteraction.js` | 临时菜单登记、关闭与键盘焦点；`ActionMenu.js` 提供共用动作菜单 |
| `components/Toolbar.js` | 底部居中毛玻璃 Dock 栏、整理操作条与按内容折叠的操作 |
| `components/EditDialog.js` / `MoveDialog.js` / `DeleteDialog.js` | 新建与重命名、批量移动和排序、确认删除与失败重试 |
| `components/IconStudio.js` / `SettingsPanel.js` | 图标工坊、主题与外观偏好 |
| `components/CardEffects.js` | 卡片指针动画与句柄清理 |
| `components/CardNavigation.js` | 网页直接打开、重复操作防护与文件夹动效清理 |
| `css/` / `icons/` / `assets/` | 样式、应用图标、展示资源；样式分工见[视觉规范](markpad-brand-visual-guide.md#样式维护) |
| `vendor/` / `scripts/vendor-gsap.mjs` | 内置 GSAP、生成脚本与 UI 图标许可 |
| `.github/workflows/` / `tests/` / `docs/` | CI 工作流、Node 行为测试与当前专题文档 |

## 书签与事件

- `BookmarkStore` 封装书签读写与树查询，默认采用独立保存模式（`independent`，持久化于 `chrome.storage.local`），也可切换为跟 Chrome 同步模式（`chrome.bookmarks`）；根文件夹 ID 通过 `getRootFolderIds()` 动态解析。
- 工具栏快速收藏由后台顶层同步注册的 `chrome.action.onClicked` 触发，不设置 popup。使用点击事件携带的标题与完整 URL，支持 HTTP(S) 和本地文件页面，跳转中的页面提示等待；不查询或切换其他标签页。
- `QuickBookmark` 使用实时书签树中第一个可写的 `bookmarks-bar` 根文件夹，旧版 Chrome 缺少 `folderType` 时按根目录顺序兼容，不猜固定 ID。完整 URL（包括查询与片段）在所有目录中查重，并按 URL 合并并发写入；已有书签只提示，不修改名称或位置。
- 收藏结果以当前标签页的徽标与悬停标题显示：`✓` 已添加、`=` 已存在、`!` 失败、`?` 不支持或正在跳转。导航清除结果，迟到完成不覆盖新页面；提示失败不重试书签写入。后台快速收藏直接调用 `chrome.bookmarks`，页面通过既有书签事件更新网格。
- 组件业务动作通过 `EventBus` 通信。底栏 `+` 按钮直接打开「新建书签」弹窗（新建文件夹统一通过拖拽两张书签合并创建），快捷键 `N` 同样发出 `toolbar:newBookmark`；网格监听 `navigate` 更新内容，移空或删空的非根目录文件夹自动清理。
- 普通模式点击／轻触卡片直接打开（文件夹在屏幕中央悬浮毛玻璃面板中展开）；整理模式切换选择。底部居中毛玻璃 Dock 栏提供新建、整理、同步、设置平铺入口；整理动作按实际可用宽度折叠，不按固定视口断点切换。悬浮文件夹打开时，底栏浮在遮罩上方并将新建、整理、删除等操作指向当前展开的文件夹。
- `card:requestDelete` 由 `DeleteDialog` 确认后调用网格删除；文件夹信息读取成功后才能确认，并展示当前名称与子项数量。批量删除、移动逐项等待，失败只保留未完成项目供重试。移动面板可选当前目录，并指定最前、最后或某项之前。
- 名称保存和移动提交期间禁用重复确认，状态与错误显示在弹窗固定底部；失败保留当前输入或目标，可直接重试。
- 网格只包含书签；空目录显示状态，读取失败清空旧卡片并提供重试。进入整理会结束残留落位动画，卡片随即可以选择。
- 排序使用 Chrome 移除源节点前的插槽索引，不自行二次补偿。原地移动不写入；正在保存的移动只关联自身事件，API 完成后核对实际顺序与文件夹数量。
- 网格按书签 ID 复用卡片，移除时调用 `destroy()`；导航只提交最后一次请求。书签事件使旧读取缓存失效，读取失败不显示旧目录卡片。
- `BookmarkCard` 先同步解析自定义和内置图标，再在挂载且可见后解析网站图标。完整显示规则见[图标来源](touch-icon-guide.md#图标来源)。

## 网站图标与缓存

- `SiteIconResolver.js` 向后台请求候选，再逐个下载图标字节并校验可解码。`background.js` 仅接受本扩展 `index.html` 发出的 HTTP(S) 请求（发现与下载两个端点共用同一校验），调用 `SiteIconDiscovery.js` 抓取网页与 Manifest；每个请求最多等待 8 秒，单个图标不超过 256 KB。
- 网页和 Manifest 只在后台抓取，避免响应头预加载信息进入新标签页；不得为消除日志放宽扩展安全策略。
- 下载端点与发现端点共用同一信任边界，允许内网地址以支持局域网书签；返回内容只作为受限图片渲染，不进入页面脚本，因此没有回传通道，而且必须是可解码的图片才会写入缓存。
- 缓存保存图标字节（data URL），不保存第三方地址：卡片显示不再发起网络请求，网站图标地址失效也不会留下破图。
- 网页读不到时仍尝试同源 `/favicon.ico`。一次没取到图标不会永久记成无图标，而是写入带退避时间的失败记录：网络不可达或图片在卡片里渲染失败从 2 分钟起、每个候选都拿到字节但不可解码从 6 小时起，逐次加倍、上限 24 小时，到期后由卡片自动重新解析。后台通信异常向上抛出，不写入任何缓存。
- 卡片菜单的「重新获取网站图标」清除该地址缓存、作废仍在进行的旧解析并立即重新解析；图片在卡片里解码失败时保留常显标题并清除坏图（不留破图），并把该地址降级为带退避的失败记录，避免每个新标签页重复下载同一份坏数据。
- 缓存按序列化字符数限制体积（约 2M 字符），超限时优先淘汰最久未使用的图标字节，其次才是体积很小的失败记录；写入超限时按半预算重试一次。同一批解析合并为一次写入，页面隐藏或卸载时立即落盘；写入失败会在控制台记录原因。
- 网站图标背景和缩放按书签 ID 保存，不复制为自定义图标。
- 网站 SVG 以受限图片元素加载。自定义 SVG 保存前经过 `IconSanitizer.js`，过滤脚本、嵌入对象、事件、外链及危险 URL；具体上传规则见[图标工坊](touch-icon-guide.md#图标工坊)。
- 内置图标目录在 `BuiltinIconCatalog.js`，资产位于 `assets/bookmark-icons/flat`；扁平 SVG 经过现有清理器，通过图片元素加载。自动匹配只使用名称，多品牌名称优先靠前的词，同位置优先长词；可在设置中关闭自动匹配以直接使用网站图标。自定义上传与手动选择的内置图标始终优先。

## 本地存储

以下外观与打开偏好保存在 `localStorage`。改变存储键或数据形状时必须提供迁移方案。

| 键 | 内容 |
| --- | --- |
| `themeMode` | `light` / `dark` |
| `useBuiltinIcons` | `on` / `off`，默认 `on`（优先内置图标匹配） |
| `cardTransparent` | `off` / `on`，默认 `off`（无底色透明卡片样式） |
| `cardSize` / `cardRadiusPercent` | 卡片尺寸（无级）；圆角为卡片边长的百分比，改尺寸不改圆角 |
| `cardGap` | 卡片间距；页面四周留白由 `--grid-page-margin` 令牌固定 |
| `cardFontFamily` | 全局字体选择 |
| `cardTitleSize` / `cardTitleTracking` | 卡片标题字号与字距 |
| `headerOpacity` | 底栏背景强度 |
| `openMode` | `new` / `current`，默认在当前页打开 |
| `language` | `auto`（默认，跟随浏览器）或 10 种受支持语言代码之一，纳入配置同步与备份 |

页面背景直接使用主题底色。已有 `backgroundEffect` / `backgroundEffectStrength` / `gridPageMargin` 值保留在本地，不再读取或写入；其他外观与图标偏好继续使用原键。

图标数据优先写入 `chrome.storage.local`。自定义图标和网站图标背景读取时合并已有 `localStorage` 数据，同键内容以 Chrome 存储为准；网站图标缓存只以 `chrome.storage.local` 为准，初始化会清除 `localStorage` 里的同名镜像，避免过期副本把已淘汰或已清除的条目合并回来。

| 键 | 索引与内容 |
| --- | --- |
| `custom_icon_cache` | 书签 ID → 上传图标及显示元数据，或 `{ kind: 'builtin', iconId, scale }` 内置选择 |
| `site_icon_cache_v3` | 完整书签 URL → 本地图标字节，或带退避时间的失败记录 |
| `site_icon_background_cache_v1` | 书签 ID → 网站图标背景与缩放 |

只保存远程地址的 `site_icon_cache_v2` 在初始化时清除，由可见卡片重新解析一次；`site_icon_cache_v3` 不再镜像到 `localStorage`。

## 运行资源与动画

- 扩展直接加载原生 JavaScript 模块，不需要构建或运行时 npm 依赖。
- `theme-init.js` 是 `<head>` 内同步执行的经典脚本，必须早于 `css/main.css` 和 `main.js`，以便首次绘制前写入 `<html data-theme>`。配色由 CSS 令牌控制。
- `vendor/gsap.min.js` 使用经典 `<script>` 在 `main.js` 前加载。模块通过 `vendor/gsap.js` 读取 `globalThis.gsap`；UMD 文件不能直接作为模块导入。不要内联脚本或放宽 MV3 安全策略。
- GSAP 仅为开发依赖。升级后在仓库根目录执行 `npm ci` 和 `npm run vendor:gsap` 生成两个 vendor 文件，禁止手改生成物。
- `CardEffects.attach()` 以根卡片为键管理句柄，仅在 `.card-surface` 上执行轻微倾斜、磁吸和缩放。触摸、宽度 ≤768px 及系统减少动效时停用；`BookmarkCard.destroy()` 通过 `detach()` 释放句柄、事件、观察器和计时器。
- `CardNavigation` 打开网页不播放卡片或页面转场，也不等待视觉计时器。后台新标签页立即提交且保留 `active:false`，当前页取得来源标签 ID 后立即更新该标签；API 等待期间防止重复打开，失败、销毁和页面恢复会清理忙状态。文件夹打开反馈使用 `.card-surface`，不修改根卡片位移；内容入场仅在新数据提交且目录改变时播放，失焦、隐藏和减少动效会跳过视觉等待。
- `GridDragController` 独占根卡片位移，拖动与落位期间暂停悬停。鼠标左键移动超过 5px 后由 `BookmarkCard` 通过 Pointer Events 发起拖拽（阻断浏览器原生拖拽与系统残影），`DragFloatingCard` 克隆真实卡片 1:1 紧跟光标并呈现按下 `0.95` → 浮起 `1.06` 缩放与抬升阴影；邻卡让位采用帧率无关的物理弹簧积分器（`SpringPhysics.js`，`damping: 18`、`stiffness: 170`、`mass: 0.9`），目标空位仅在排序态显示与 `.card-surface` 连续圆角对齐的虚线占位框（`pickup` 原位不显示多余框），松手写入 Chrome 并播放弹簧落位或吸入动效；系统减少动效时直接落位。
- 文件夹左右边缘与普通卡片采用相同插入规则，中央停留 180ms 后显示「移入文件夹」；普通书签中央（24%–76%）停留 180ms 后显示「松手创建文件夹」，松手在目标位置创建「新建文件夹」并移入两项（拖动文件夹时不触发合并）。经过目标中心区时锁定目标原位且保留已让位邻卡不回弹；取消、松手、失焦和页面隐藏统一结束会话并清理侧栏、占位、浮卡与临时高亮。
- 移动与删除侧栏沿窗口边缘居中悬浮，与底栏和窗口保持留白；目录随内容收缩，超高时内部滚动。面板显示的留存缓冲仅用于保持展开，实际松手必须命中当前可见矩形与圆角；删除侧栏进入确认弹窗后才删除。
- 设置为居中模态弹窗，隐藏时使用 `inert` 与 `aria-hidden`，同步入口的 `aria-expanded`；分类页签通过 `hidden` 隔离非当前内容。主题与打开方式同步按钮 `aria-pressed`。卡片操作菜单使用单一可 Tab 聚焦项，方向键、Home 与 End 在菜单内导航，Escape 返回源卡焦点，Tab 关闭菜单并继续页面导航。
- `MenuInteraction` 统一登记当前临时菜单并释放外部监听。设置和卡片菜单互斥，弹窗、导航、拖拽、外部滚动及页面失焦会关闭菜单；内部滚动不会关闭，外部操作保留原生点击和焦点。模态弹窗优先接管键盘，使用 `role="dialog"` 与 `aria-modal` 表明状态。
- 页面通过 `body` 的 `--color-bg` 使用静态主题底色，不创建背景 Canvas、WebGL 上下文或持续背景渲染循环。`SettingsPanel` 仅同步主题与外观偏好；卡片悬停与拖拽动画按交互触发。

## 验证

仓库根目录执行 `npm test` 可运行全部 Node 行为测试，无需安装开发依赖。推送到 GitHub 或提交合并请求时，`.github/workflows/ci.yml` 在 Node 24 上执行同一命令。按修改范围也可选择以下命令。

| 范围 | 命令 |
| --- | --- |
| 底栏与卡片菜单 | `node --test tests/toolbar-menu.test.mjs tests/context-menu.test.mjs` |
| 设置分页与菜单协调 | `node --test tests/settings-tabs.test.mjs tests/menu-interaction.test.mjs tests/interaction-binding.test.mjs` |
| 新建、编辑、批量移动和删除 | `node --test tests/grid-create-actions.test.mjs tests/edit-title-dialog.test.mjs tests/move-dialog-state.test.mjs tests/delete-dialog-state.test.mjs` |
| 工具栏快速收藏与后台通信 | `node --test tests/quick-bookmark.test.mjs tests/site-icon-background.test.mjs` |
| 排序、文件夹与导航 | `node --test tests/drag-order.test.mjs tests/grid-drag-state.test.mjs tests/grid-drag-controller.test.mjs` |
| 版本信息 | `node --test tests/version-system.test.mjs` |
| 卡片动画与文字 | `node --test tests/card-effects.test.mjs tests/card-text-reveal.test.mjs tests/card-icon-state.test.mjs` |
| 网页直接打开与文件夹动效 | `node --test tests/card-navigation.test.mjs` |
| 主题、静态背景与偏好兼容 | `node --test tests/theme-mode.test.mjs tests/background-effect.test.mjs` |
| 图标解析与上传 | `node --test tests/icon-sanitizer.test.mjs tests/icon-library-provider.test.mjs tests/icon-resolver.test.mjs tests/icon-component-integration.test.mjs tests/bitmap-icon-upload.test.mjs` |
| 图标背景与网站图标 | `node --test tests/icon-background.test.mjs tests/site-icon-resolver.test.mjs tests/site-icon-background.test.mjs` |
| JS 语法 | `node --check <修改的文件>` |
| Git 空白 | `git diff --check` |

截图复现可运行 `node scripts/preview-readme.mjs`，访问 `http://127.0.0.1:4179/`；它只注入公开示例，禁止书签写入与网页跳转。

静态检查还包括：清单 JSON 与实际权限、改动 CSS 的括号、文档中的路径与锚点、UTF-8 无 BOM、替换字符与疑似乱码。文档须与当前实现一致，不保留变更经过或废弃方案。

触控、弹窗、拖拽、图标和 Chrome API 改动需要重新加载扩展后做运行态验证。开始视觉检查或较长链路前，先让用户选择执行人；优先使用真实 Chrome session。写入或删除真实书签前说明风险，选择只读检查、测试数据或用户确认的隔离方案。

## 版本策略

- 每轮完成有意义的更新时，Agent 自动升版，无需逐次确认；同一批未升版改动按最高影响合并升一次，重复提交或推送不重复升版。
- 不兼容变更升 `major`；新增功能或显著体验升级升 `minor`；修复、优化、实质性文档或展示素材更新升 `patch`。升 `major` / `minor` 时较低位归零。
- 纯排版、错别字、注释、协作规则和无行为变化的内部整理不单独升版。
- 以 `manifest.json` 为版本来源，同步 README 当前版本与徽章，运行 `node --test tests/version-system.test.mjs`。

## 文件卫生

- `.gitattributes` 将文本固定为 LF，图片为 binary；中文文件使用 UTF-8 无 BOM。
- `.gitignore` 忽略依赖、本机 Agent 状态目录和日志；不提交运行态或凭据。
