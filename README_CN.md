# LockPin 标签页固定

固定 [Obsidian](https://obsidian.md) 中的重要标签页，防止误关闭，也避免打开其他笔记时覆盖已固定的页面。

[English](README.md)

## 功能

- 通过文件右键菜单、编辑器右键菜单或命令面板固定与解除固定。
- 固定标签页显示细线盾牌图标，点击即可解除固定。
- 隐藏固定标签页的关闭按钮，并阻止关闭操作。
- 从固定页面打开其他文件时，使用新标签页。
- 点击已固定的文件时跳转到已有标签页，减少重复打开。
- 重启后保留固定文件记录。
- 支持 Markdown 和 Kanban 看板，以及中英文界面。

## 运行要求

Obsidian 桌面版 1.9.14 及以上。此版本不支持移动端。看板功能需要另外安装 Kanban 插件。

## 安装

### 手动安装

1. 从[最新发布](https://github.com/shensmart/obsidian-lock-pin/releases/latest)下载 `main.js`、`manifest.json` 和 `styles.css`，或下载并解压 `lock-pin-<版本号>.zip`。
2. 将三个文件放入笔记库的 `.obsidian/plugins/lock-pin/` 目录。
3. 重启 Obsidian，在“设置 → 第三方插件”中启用 **LockPin**。

### 插件市场

打开 [LockPin 插件市场页面](https://community.obsidian.md/plugins/lock-pin)，选择 **Add to Obsidian**。应用内安装需要先通过自动审核；如果按钮尚不可用，请在审核期间使用手动安装。

## 使用

- 在文件列表中右键点击笔记，或在笔记编辑区打开右键菜单，选择“固定标签页”。
- 也可以运行命令“LockPin：切换固定状态”，并在快捷键设置中自行绑定按键。
- 固定后，标签页的关闭按钮替换为盾牌图标；点击盾牌、使用右键菜单或再次执行命令即可解除固定。
- 设置中可以选择界面语言，以及是否显示右键菜单和操作通知。

固定只保护标签页，不会禁止编辑、加密文件或限制文件访问。固定状态以文件路径记录，同一文件在其他标签页中也会被视为固定；重命名或删除文件后可能需要重新固定。

插件依赖 Obsidian 标签页界面并拦截打开、关闭操作。未来的 Obsidian 更新或其他标签页管理插件可能影响兼容性。

## 隐私

插件完全离线运行，不发送网络请求、不收集遥测数据，也不需要账号。设置和固定文件路径保存在本地 `data.json` 中，不读写笔记库以外的文件。

## 开发

```sh
npm ci
npm run build
npm test
```

构建会执行 TypeScript 检查并生成 `main.js`，之后需要重新加载插件。发布标签必须与 `manifest.json` 的版本号完全一致，例如 `0.0.2`，不加 `v` 前缀。GitHub Actions 会构建并发布插件文件和安装压缩包。

## 支持与许可

请在 [GitHub Issues](https://github.com/shensmart/obsidian-lock-pin/issues) 反馈问题。

Copyright (c) 2025 shensmart。采用 [MIT 许可证](LICENSE)。盾牌图标使用 Obsidian 内置的 Lucide 图标集。
