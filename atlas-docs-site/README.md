# Trader Atlas 使用指南

官网在 `/guide/` 提供 11 章、44 步练习。内容对应 Windows 和 macOS 桌面客户端。正文、习题和搜索词在 `content.js`，示例数值与默认按键在 `data.js`。共用导航、字体和图标由 `site-shell.js` 及共享样式提供。实拍图通过 `product-shot.js` 展示，素材更新参见[官网说明](../atlas-website/README.md)。

## 预览与验证

在仓库根目录执行以下命令，页面入口为 [本地指南](http://127.0.0.1:4175/guide/)。

```sh
node atlas-website/server.mjs
```

在另一个终端执行内容检查，或者加上 `--browser` 同时在全新的 Chromium 浏览器上下文里验证全部章节。默认检查 1440 × 900 和 960 × 640 两档窗口，覆盖插图加载、搜索、练习、答错后重试、历史导航、刷新恢复、回看、重置与平台切换。

```sh
node atlas-docs-site/verify.mjs
node atlas-docs-site/verify.mjs --browser
```

可用 `ATLAS_WEBSITE_BASE_URL` 指向另一个本地预览地址。若要检查构建成品，请先运行 `node atlas-website/build.mjs`，再以 `node atlas-website/server.mjs --dist` 启动预览。

## 交互与兼容

- 使用 `/guide/?lesson=quick-notes` 这类链接直达章节。更改标题时保留章节 ID，官网入口和旧书签都依赖它。
- 使用 Ctrl + K 或 ⌘ + K 搜索章节。空格可分开多个关键词。方向键选择结果，Enter 打开，Esc 关闭。练习选项可用键盘操作。
- 学习进度和练习填写内容仅保存在当前浏览器的 `atlas-teaching-progress-v1`。禁用存储时仍能完成本次练习。回看不扣除完成数，重置需要再次确认。练习不连接桌面端资料库。
- 更新说明时应对照 `src/config/default-profile.json`、`src/lib/settingsNav.ts`、对应客户端表单与页面。课内数值只为说明功能，截图仅使用隔离示例。
