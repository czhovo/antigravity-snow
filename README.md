# Antigravity Snow ❄️🎅

为 **Google Antigravity** 桌面端打造的**数据驱动降雪、上下文积雪与圣诞老人清雪动画**增强补丁（零外部依赖，支持 Windows & macOS）。

Data-driven snowfall, context-window snowdrift, and instant Santa sleigh compaction animation for **Google Antigravity** desktop app (zero dependencies, Windows & macOS).

---

## ✨ 功能特性 / Features

1. **流式速度驱动降雪（Streaming-Driven Snowfall）**
   - 实时读取当前会话 `gen_metadata` 遥测数据，在 `0 ~ 500 tok/s` 区间内将雪花密度（`16 ~ 420` 片）与下落速度（`1.0x ~ 2.5x`）双线性联动。
   - 空闲时轻雪微飘，高速输出（如 `300+ tok/s`）时大雪疾落。
2. **上下文窗口积雪（Context-Window Snowdrift）**
   - 输入框顶部边缘会随当前会话上下文窗口占用率（`0% ~ 100%`）平滑堆叠起伏积雪，自动贴合输入框圆角弧度。
   - 自适应浅色 / 暗色主题配色，按窗口高度比例柔和缩放，不遮挡消息内容。
3. **0ms 圣诞老人驯鹿雪橇清雪（Instant Santa Sleigh Compaction Animation）**
   - 直接读取输入框右下角原生上下文窗口指示器（`Context window XX% full`），无论是手动执行 `/compact` 还是触发自动压缩，完成的瞬间（**0ms 延迟**）即刻派出圣诞老人与红鼻驯鹿拉雪橇从左向右疾驰扫过输入框顶部、扬起雪雾并将积雪瞬间扫薄。
   - 同时保留主进程 `transcript.jsonl` `CHECKPOINT` 事件监听作为兜底。
4. **轻量低占用（Adaptive FPS & Zero Dependencies）**
   - 自适应帧率上限：雪橇动画期间 `60fps`、模型输出时 `30fps`、空闲 `24fps`，窗口隐藏时自动暂停。
   - 零 npm 依赖，纯 Node.js 原生增量修补 `app.asar`，使用独立签名块注入，可与其它前端补丁安全共存且支持无损卸载。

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
node install.js
```

- **Windows**：也可直接双击 `install.bat`。
- **macOS**：也可直接双击 `install.command`（自动更新 `Info.plist` 中的 `ElectronAsarIntegrity` 并执行本地 ad-hoc `codesign` 重签名）。
- 如安装目录不在默认位置，可手动指定：
  ```bash
  node install.js --install-dir "D:\Antigravity"
  ```

### 卸载 / Uninstall

```bash
node install.js --uninstall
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

- `install.js` — 跨平台自动探测、校验、安装与卸载入口（支持 Windows & macOS 重签名）
- `src/asar_patcher.js` — 零依赖纯 Node.js 原生 `app.asar` 增量修补与完整性校验引擎
- `src/main_patch.js` — 主进程 `dist/utils.js` 遥测 IPC（`ag-snow-telemetry:read` / `updated`）与文件监听补丁
- `src/snow_runtime.js` — 渲染进程 `dist/preload.js` Canvas 降雪、积雪与圣诞老人雪橇动画运行时

---

## 📄 License

[MIT](./LICENSE)
