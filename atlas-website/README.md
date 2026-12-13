# Trader Atlas 官网与使用指南

[官网](https://yunkoo.net/) 展示 Windows 与 macOS 桌面客户端。[使用指南](https://yunkoo.net/guide/) 共 11 章、44 步，包含操作练习、搜索、平台切换和进度恢复。两站共用岁差组合标志、导航、图标、字体和颜色。

## 本地预览

在仓库根目录执行 `node atlas-website/server.mjs`，打开 [官网](http://127.0.0.1:4175/) 或 [指南](http://127.0.0.1:4175/guide/)。修改服务端模块或资源清单后重启预览。用 `ATLAS_WEBSITE_PORT` 可更换端口。

检查可发布的静态文件时执行以下命令。

```sh
node atlas-website/build.mjs
node atlas-website/server.mjs --dist
```

构建先校验输入、实拍图尺寸和 SHA-256，再生成首页并写入 `atlas-website/dist/`。资源范围见 `public-files.mjs`。本地构建不会部署。首页使用站点根路径，需通过 HTTP 服务打开。

## 页面与演示数据

- `render-home.mjs` 组装首页模板、九项功能、七个软件预览页签及安装包链接。品牌资源在 `atlas-docs-site/assets/precession.svg` 和两站的 `assets/favicon.svg`。
- `stage.mjs` 和 `stage.js` 提供首页工作台。可直接访问 [示例详情](http://127.0.0.1:4175/?stage=detail&record=0#hero-stage)。左右键切换筛选和随记，上下键选择记录，Esc 返回。示例来自 `demo-data.mjs`，搜索词和筛选状态只保留在内存中。
- 演示与实拍均使用 Yunkoo 和 `atlas-docs-site/assets/yunkoo.jpg`。这是客户端保存的 128 × 128 JPEG。保持原文件，避免从截图截取、放大或重新编码头像。演示记录、图表和笔记全为虚构数据。
- 首屏保留白色与蓝紫色双行标题。悬停或用方向键移动聚焦框，右上角按钮可暂停打字和文字聚焦。系统开启减少动态效果时保留清晰的完整标题。
- Liquid Ether 只在首屏可见、指针精细且允许动态效果时延迟加载，停留 1.8 秒后恢复自动流动。流体覆盖到演示窗口上沿，不透明度为 0.32。色板从共享样式读取，传入着色器前统一为 sRGB。Three.js 及许可随站点提供。指南正文保持静态。
- 首页功能区支持暂停、方向键、Home 与 End。
- 下载区保留最近核实的三条安装包直链。接近下载区时查询公开版本，只有更高的正式版本且 Windows 和两种 Mac 架构的七项文件完整时才一起切换。更新静态版本号前核对 GitHub Release 的实际文件。

## 更新实拍

客户端有改动时先在仓库根目录执行 `pnpm build:app`，然后执行以下命令。

```sh
node atlas-website/capture-showcase.mjs
node atlas-website/capture-share.mjs
node atlas-website/build.mjs
```

采集程序在 `test-results/website-showcase-*` 下创建隔离的用户目录与资料库，核对路径和构建身份后导入演示样例。八张截图直接来自 1440 × 960 窗口的三倍像素输出，保存到 `atlas-docs-site/assets/product/showcase/`。同一张示例图表也用于互动详情。分享图由实拍日志和品牌素材生成。

更新实拍后核对 `atlas-docs-site/product-shot.js` 的取景坐标和图片缓存版本。复查隔离演示库时可运行 `node atlas-website/open-showcase.mjs test-results/website-showcase-目录后缀`，参数使用本次采集创建的目录。详见[使用指南维护说明](../atlas-docs-site/README.md)。

## 验证

启动构建预览后，在另一个终端执行以下命令。浏览器测试可通过 `ATLAS_WEBSITE_BASE_URL` 指定本地地址，验证结果保存在 `test-results/`。

```sh
node --test scripts/fixtures/website-build.test.mjs scripts/fixtures/website-fluid.test.mjs
node atlas-website/verify-runtime.mjs
node atlas-website/verify-polish.mjs
node atlas-docs-site/verify.mjs --browser
```
