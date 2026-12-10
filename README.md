# Antigravity Snow ❄️🎅

为 **Google Antigravity** 桌面端打造的**实时降雪、上下文积雪、圣诞老人清雪动画**与**顶部悬浮 Token 胶囊**增强插件（零外部依赖，支持 Windows & macOS；下雪特效与悬浮胶囊相互独立，可单独或组合安装）。

Data-driven snowfall, context-window snowdrift, Santa sleigh compaction animation, and a floating token status badge for **Google Antigravity** desktop app (zero dependencies, Windows & macOS; modular & independently installable).

---

## ✨ 模块与特性 / Modules & Features

### 模块 A：下雪特效与圣诞老人清雪（`snow`）
1. **输出速度驱动降雪（Streaming-Driven Snowfall）**
   - 实时读取当前会话及活跃子代理的生成速度，雪花密度随 `tok/s` 平滑变化，下落节奏轻柔自然。
   - 空闲时微雪轻飘，模型高速输出时大雪纷飞。
2. **上下文窗口积雪（Context-Window Snowdrift）**
   - 输入框顶部边缘会随当前会话的上下文窗口占用率（`0% ~ 100%`）逐渐堆叠出随机起伏的自然雪坡，自动贴合输入框圆角。
   - 自适应浅色 / 暗色主题配色，随窗口尺寸按比例柔和缩放，不遮挡消息内容。
3. **圣诞老人雪橇清雪动画（Santa Sleigh Compaction Animation）**
   - 当执行 `/compact` 或触发自动上下文压缩时，圣诞老人与红鼻驯鹿会拉着雪橇从左向右驰过输入框顶部，扬起雪雾并将积雪扫薄至压缩后的新高度。

### 模块 B：顶部悬浮 Token 胶囊（`badge`，可独立安装）
- **实时用量一览**：位于顶部栏右侧，自适应浅色 / 暗色主题，实时展示：
  - 当前上下文窗口占用与占比（如 `142.5K/512K (27.8%)`），并随占用率切换状态圆点颜色
  - 本轮 `缓存命中(命中率) / 非缓存输入 / 输出`（缓存命中率精确到 1 位小数，如 `138.2K(97.0%) / 4.3K / 1.6K`）
  - 压缩完成后状态自动更新为 `~XXK/512K (X.X%) · 已压缩`
- **顶栏智能避让**：自动避让右侧边栏及顶栏右侧功能按钮，窗口缩放或展开面板时不遮挡原生控件。
- **双击快捷压缩**：连续点击两次胶囊即可快捷填入并发送 `/compact`。

### 通用设计
- **轻量与独立维护**：窗口隐藏时自动暂停渲染；零 npm 依赖，纯 Node.js 增量修补 `app.asar`；`snow` 与 `badge` 各自使用独立注入标记，支持单独安装、更新与无损卸载。

---

## 🚀 安装与卸载 / Install & Uninstall

前置要求 / Prerequisites:
- **Node.js >= 18**
- **Google Antigravity** 桌面客户端（Windows / macOS）
- *(可选)* 若客户端 Electron 内置 Node 不含 `node:sqlite`，主进程会自动回退调用系统 `python` / `python3` 只读查询本地 SQLite。

### 安装 / Install

```bash
git clone https://github.com/czhovo/antigravity-snow.git
cd antigravity-snow

# 同时安装下雪特效 + 悬浮胶囊（默认）
node install.js

# 仅安装下雪特效（不含悬浮胶囊）
node install.js --snow-only

# 仅安装悬浮胶囊（不含下雪特效）
node install.js --badge-only
```

- **Windows**：双击 `install.bat` 默认安装全部模块（也可命令行传 `--snow-only` 或 `--badge-only`）。
- **macOS**：双击 `install.command`（自动更新 `Info.plist` 中的 `ElectronAsarIntegrity` 并执行本地 ad-hoc `codesign` 重签名）。
- 如安装目录不在默认位置，可手动指定：
  ```bash
  node install.js --install-dir "D:\Antigravity"
  ```

### 卸载 / Uninstall

```bash
# 全部卸载
node install.js --uninstall

# 仅卸载下雪特效（保留悬浮胶囊）
node install.js --uninstall --snow-only

# 仅卸载悬浮胶囊（保留下雪特效）
node install.js --uninstall --badge-only
```

- **Windows**：双击 `uninstall.bat`
- **macOS**：双击 `uninstall.command`

卸载时仅精准移除 `antigravity-snow` 的注入代码块，不会破坏您已安装的其他补丁。

---

## 🎅 预览圣诞老人动画 / Preview Animation

安装并重启 Antigravity 后，可在任意会话中执行 `/compact` 体验清雪动画；或打开开发者工具（DevTools Console）运行：

```js
window.__agTestSantaSleigh()
```

即可立即预览圣诞老人驯鹿雪橇扫雪动画。

---

## 📁 项目结构 / Structure

- `install.js` — 跨平台自动探测、校验、模块化安装与卸载入口（支持 `--snow-only` / `--badge-only` 及 Windows & macOS 重签名）
- `src/asar_patcher.js` — 零依赖纯 Node.js 原生 `app.asar` 增量修补与完整性校验引擎
- `src/main_patch.js` — 下雪模块主进程补丁（`ag-snow-telemetry:read` / `updated`）
- `src/snow_runtime.js` — 下雪模块渲染进程运行时（Canvas 降雪、积雪与圣诞老人雪橇动画）
- `src/badge_main_patch.js` — 悬浮胶囊模块主进程补丁（`ag-badge-status:read` / `updated`）
- `src/badge_runtime.js` — 悬浮胶囊模块渲染进程运行时（实时用量展示、缓存命中率、顶栏避让与双击 `/compact`）

---

## 📄 License

[MIT](./LICENSE)
