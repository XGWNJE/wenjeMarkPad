# MarkPad 全业务 MCP 接入指南

MarkPad 将高频操作留在宽屏极简设置中，把批量整理书签、书签查重体检、图标生成与直写、字体与透明度等精细调节，以及历史快照恢复全部接入了仓库自带的 **MarkPad MCP 服务（`markpad`）**。

只需将 `mcp/server.mjs` 接入你的 AI Agent（Antigravity、Claude Desktop、Cursor、Codex 等），即可直接通过自然语言管理你的整个 MarkPad。

---

## 1. 前置准备

1. 本机已安装 **Node.js 18+**。
2. 已拉取或下载本仓库到本地（记下 `mcp/server.mjs` 的绝对路径）。
3. 在 MarkPad 设置 →「数据与同步」中连接**本机统一配置**（默认配置文件位于 `~/.markpad/markpad-config.json`；若自定义目录，可通过环境变量 `MARKPAD_CONFIG_DIR` 指定）。

> [!NOTE]
> MCP 服务与浏览器扩展之间通过本机统一配置文件 `~/.markpad/markpad-config.json` 协作，所有数据都在你自己的电脑上，写入后切回 Chrome 新标签页即可自动同步刷新。

---

## 2. 接入配置（复制到你的 Agent 客户端）

```json
{
  "mcpServers": {
    "markpad": {
      "command": "node",
      "args": ["/path/to/wenjeMarkPad/mcp/server.mjs"]
    }
  }
}
```

Windows 路径示例（建议使用正斜杠 `/`）：

```json
{
  "mcpServers": {
    "markpad": {
      "command": "node",
      "args": ["C:/Users/你的用户名/wenjeMarkPad/mcp/server.mjs"]
    }
  }
}
```

---

## 3. 提供的 5 大模块与工具列表

### 模块 1：书签与文件夹管理

| 工具名 | 作用 |
| --- | --- |
| `list_bookmarks` | 读取书签树或指定文件夹下的子节点与统计信息 |
| `search_bookmarks` | 按标题或网址搜索书签与文件夹 |
| `create_bookmark` | 在指定文件夹下新建书签 |
| `create_folder` | 在指定文件夹下新建子文件夹 |
| `update_bookmark` | 修改书签或文件夹的名称或网址 |
| `move_bookmark` | 移动书签或文件夹到指定目录或排序位置 |
| `delete_bookmark` | 删除指定书签或文件夹并清理关联图标 |
| `batch_organize_bookmarks` | 单次原子批量执行建夹、移动、改名、删除 |

### 模块 2：书签体检与归类建议

| 工具名 | 作用 |
| --- | --- |
| `audit_bookmarks` | 查找重复 URL、空文件夹、域名分布 Top20，并生成根目录书签的自动分组建议 |

### 模块 3：图标全生命周期管理

| 工具名 | 作用 |
| --- | --- |
| `list_uncovered_bookmarks` | 扫描未被内置图标或自定义图标覆盖的书签 |
| `get_icon_design_spec` | 获取 MarkPad 扁平图标生成规范、提示词模板与参考 SVG |
| `validate_svg_icon` | 使用 [IconSanitizer.js](../core/icons/IconSanitizer.js) 校验与清理生成的 SVG |
| `apply_bookmark_icon` | 将 SVG、base64 图片或内置图标 ID 写入本机配置 |
| `apply_bookmark_icons_batch` | 批量写入多枚图标 |
| `set_site_icon_background` | 设置指定书签网站图标的背景模式（`raw` / `auto` / `solid`）与缩放比例 |
| `remove_custom_icon` | 清除自定义图标，恢复默认匹配 |

### 模块 4：全部 12 项外观与行为偏好读写

| 工具名 | 作用 |
| --- | --- |
| `get_preferences` | 读取主题、字体、字号、字距、底栏透明度等全部 12 项偏好 |
| `update_preferences` | 修改任意外观与行为参数（包括设置 UI 已精简的字体、字号、字距、底栏透明度） |

### 模块 5：快照与云端备份恢复

| 工具名 | 作用 |
| --- | --- |
| `list_snapshots` | 列出 `~/.markpad/snapshots/` 下的磁盘备份快照与摘要 |
| `create_snapshot` | 立即创建一份磁盘快照 |
| `restore_snapshot` | 按模块（书签 / 偏好 / 图标）从指定快照恢复 |
| `backup_to_github_gist` | 将当前最新配置（书签、偏好、图标）备份到 GitHub 私有 Gist（复用 `gh` 登录态或 `GITHUB_TOKEN`） |
| `restore_from_github_gist` | 从 GitHub 私有 Gist 拉取备份并恢复到本地配置（恢复前自动留存本地快照） |

---

## 4. 推荐对 Agent 说的话

- **全盘体检与自动整理**：
  > 「用 `markpad` 对我的书签库做一次体检，列出重复书签和空文件夹，按你的归类建议批量整理一下。」
- **补齐缺失图标**：
  > 「用 `markpad` 扫描我还没有图标的书签，按 MarkPad 扁平规范生成干净的 SVG 图标并写入配置。」
- **精细调整文字与底栏**：
  > 「用 `markpad` 把卡片标题字号调到 15px、字距调为 2、字体换为思源黑体，底栏透明度设为 88%。」
- **随时回滚**：
  > 「用 `markpad` 列出最近的磁盘快照，帮我恢复到上一个版本。」

---

## 5. 互斥锁、安全与回滚机制

- **编辑互斥锁（`mcp-edit.lock`）**：MCP 执行任意写操作期间会自动加锁（多步连续编辑也可先调用 `begin_edit_session`、结束后调用 `end_edit_session`）。锁定期间浏览器扩展 UI 会显示提示胶囊并禁止新建、整理、拖拽、重命名、删除、编辑图标与修改设置，防止双向冲突；**正常点击打开书签、展开和浏览文件夹完全不受影响**。解锁后页面自动拉取最新结果并恢复编辑。
- **自动快照**：所有写入操作（书签调整、图标写入、偏好修改、恢复前）都会先在 `~/.markpad/snapshots/` 自动留存一份当前配置快照（最多保留最近 10 份）。
- **SVG 安全过滤**：所有写入的 SVG 均强制经过 [IconSanitizer.js](../core/icons/IconSanitizer.js) 清理脚本、事件属性与外链，拒绝不安全内容。
