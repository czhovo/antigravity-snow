# Antigravity Snow ❄️🎅

为 **Google Antigravity** 桌面端打造的**数据驱动降雪、上下文积雪、圣诞老人清雪动画**与**顶部悬浮 Token 胶囊**增强套件（零外部依赖，支持 Windows & macOS；下雪特效与悬浮胶囊完全解耦，可独立安装或组合使用）。

Data-driven snowfall, context-window snowdrift, instant Santa sleigh compaction animation, and a standalone floating token status badge for **Google Antigravity** desktop app (zero dependencies, Windows & macOS; modular & independently installable).

---

## ✨ 模块与特性 / Modules & Features

### 模块 A：数据驱动下雪与圣诞老人清雪（`snow`）
1. **流式速度驱动降雪（Streaming-Driven Snowfall）**
   - 实时读取当前会话 `gen_metadata`（及活跃子代理）遥测数据，在 `0 ~ 1000 tok/s` 区间内将雪花密度（`10 ~ 494` 片）与下落速度（`1.0x ~ 4.0x`）双线性联动。
   - 空闲时轻雪微飘，高速输出（如 `300+ tok/s`）时大雪疾落。
2. **上下文窗口积雪（Context-Window Snowdrift）**
   - 输入框顶部边缘会随当前会话上下文窗口占用率（`0% ~ 100%`）平滑堆叠起伏积雪，自动贴合输入框圆角弧度。
   - 自适应浅色 / 暗色主题配色，按窗口高度比例柔和缩放，不遮挡消息内容。
3. **0ms 圣诞老人驯鹿雪橇清雪（Instant Santa Sleigh Compaction Animation）**
   - 直接读取输入框右下角原生上下文窗口指示器（`Context window XX% full`），无论是手动执行 `/compact` 还是触发自动压缩，完成的瞬间（**0ms 延迟**）即刻派出圣诞老人与红鼻驯鹿拉雪橇从左向右疾驰扫过输入框顶部、扬起雪雾并将积雪瞬间扫薄。
   - 同时保留主进程 `transcript.jsonl` `CHECKPOINT` 事件监听作为兜底。

### 模块 B：顶部悬浮 Token 胶囊（`badge`，相对独立）
- **固定宽度不抖动**：顶部右侧固定宽度胶囊（自适应浅色 / 暗色主题），展示：
  - 当前上下文窗口占用与占比（如 `142.5K/512K (27.8%)`）
  - 本轮 `缓存命中(命中率) / 非缓存输入 / 输出`（如 `138.2K(97%) / 4.3K / 1.6K`）
- **压缩 0ms 瞬时同步**：仅在压缩完成瞬间同步更新为 `~XXK/512K (X.X%) · 已压缩`，其余时间完全独立读取本地 `gen_metadata` / `transcript.jsonl`，不与上下文圆环同步。
- **双击快捷压缩**：点击两次胶囊即可一键填入并发送 `/compact`。

### 通用设计
- **自适应帧率与零依赖**：雪橇动画 `60fps`、输出时 `30fps`、空闲 `24fps`，窗口隐藏自动暂停；零 npm 依赖，纯 Node.js 原生增量修补 `app.asar`。
- **独立签名块**：`snow` 与 `badge` 各自使用独立注入标记，互不干扰，支持单独安装、单独更新与无损单独卸载。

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
- `src/badge_runtime.js` — 悬浮胶囊模块渲染进程运行时（固定宽度胶囊、缓存命中率、压缩 0ms 同步与双击 `/compact`）

---

## 📄 License

[MIT](./LICENSE)
