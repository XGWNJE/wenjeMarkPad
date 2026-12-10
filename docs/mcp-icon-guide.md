# MarkPad 图标 MCP 接入指南

如果你的书签里有不少小众网站、内部系统或私有服务，MarkPad 内置图标库还没覆盖到，不用再一张张手动画图上传——把仓库自带的 **MarkPad 图标 MCP 服务** 接进你的 AI Agent（Antigravity、Claude Desktop、Cursor、Codex 等），就能让它自动帮你：

1. 扫描哪些书签还没有内置或自定义图标；
2. 按照 MarkPad 的扁平矢量规范生成（或调整）SVG 图标；
3. 经过内置安全清理器校验后，直接写入 MarkPad 本机统一配置文件；
4. 切回浏览器新标签页，图标自动同步刷新。

---

## 1. 前置准备

1. 本机已安装 **Node.js 18+**。
2. 已拉取或下载本仓库到本地（记下 `mcp/server.mjs` 的绝对路径）。
3. 在 MarkPad 设置 →「数据与同步」中连接**本机统一配置**（默认配置文件位于 `~/.markpad/markpad-config.json`；如果你自定义了目录，可通过环境变量 `MARKPAD_CONFIG_DIR` 指定）。

> [!NOTE]
> MCP 服务与浏览器扩展之间通过本机统一配置文件 `~/.markpad/markpad-config.json` 协作，无需开放任何公网端口，所有数据都在你自己的电脑上。

---

## 2. 接入配置（复制到你的 Agent 客户端）

在你的 MCP 客户端配置文件中加入以下配置，把 `args` 里的路径换成你本地仓库中 `mcp/server.mjs` 的实际绝对路径：

```json
{
  "mcpServers": {
    "markpad-icons": {
      "command": "node",
      "args": ["/path/to/wenjeMarkPad/mcp/server.mjs"]
    }
  }
}
```

Windows 路径示例（注意使用正斜杠 `/` 或双反斜杠 `\\`）：

```json
{
  "mcpServers": {
    "markpad-icons": {
      "command": "node",
      "args": ["C:/Users/你的用户名/wenjeMarkPad/mcp/server.mjs"]
    }
  }
}
```

---

## 3. 提供的工具与能力

| 工具名 | 作用 |
| --- | --- |
| `list_uncovered_bookmarks` | 扫描 `markpad-config.json`，列出还没被内置图标或自定义图标覆盖的书签（可选包含文件夹） |
| `get_icon_design_spec` | 获取 MarkPad 扁平图标的画布尺寸、比例、底色、提示词与参考 SVG |
| `validate_svg_icon` | 调用 MarkPad 内置 `IconSanitizer` 校验并清理生成的 SVG |
| `apply_bookmark_icon` | 将单枚 SVG / 图片 data URL / 内置图标 ID 写入本机配置 |
| `apply_bookmark_icons_batch` | 批量写入多枚图标到本机配置 |

---

## 4. 推荐对 Agent 说的话

接好 MCP 后，直接在对话里对 Agent 说：

> 「用 `markpad-icons` 扫描我还没有图标的书签，按 MarkPad 的扁平设计规范为它们逐个生成干净的 SVG 图标，校验通过后直接写入我的 MarkPad 配置。」

写入完成后，切回 Chrome 打开或聚焦 MarkPad 新标签页，同步机制会自动检测到配置更新并刷新对应卡片图标。

---

## 5. 安全与回滚

- **安全校验**：所有传入的 SVG 都会经过 [IconSanitizer.js](../core/icons/IconSanitizer.js) 过滤脚本、事件属性、外链与危险 URL，校验不通过会直接拒绝写入。
- **自动快照**：每次通过 MCP 写入图标前，都会自动在 `~/.markpad/snapshots/` 下保留一份写入前的配置快照（最多保留最近 10 份），并在 MarkPad「数据与同步 → 快照恢复」中随时回退。
