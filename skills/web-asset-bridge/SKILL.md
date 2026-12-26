---
name: web-asset-bridge
description: Use when generating high-resolution 2K/4K/8K images with Google Flow (--ref reference images, --aspect ratio) or generating 48kHz WAV/M4A background music, instrumental soundtracks, vocal songs, and ambient/atmospheric sound effects (music/sfx) with Google Flow Music via the global Web Asset Bridge CLI (wab). Covers auto-starting wab doctor (--site flow|flowmusic, readySites, flow_channel), wab repair self-healing, image and audio generation parameters, WAV vs M4A selection, structured JSON/metadata parsing, and human-in-the-loop recovery for auth, captcha, quota, and post-submit failures.
---

# Web Asset Bridge (`wab`) 图像与音频生成操作规范

通过全局 `wab` 命令行工具调用本机守护进程（默认监听 `127.0.0.1:18923`）与 Chrome/Edge MV3 扩展，在复用用户已登录浏览器会话的前提下，直接生成并落盘：

- **图像（Google Flow，`https://flow.google.com/`）**：2K（默认）、4K（`5440×3060` 级）或 8K（`10880×6120` 级）原图，支持多参考图垫图（`--ref`）与画幅控制（`--aspect`）。
- **音乐与环境音效（Google Flow Music，`https://www.flowmusic.app/`）**：48kHz 无损 WAV（默认）或轻量 M4A 格式的背景音乐（BGM）、纯器乐配乐、人声曲目以及环境与氛围声景（`music` / `sfx`）。

> **全局插件与环境调用说明**：
> - 本插件安装于 `%USERPROFILE%\.gemini\config\plugins\web-asset-bridge`（或 `~/.gemini/config/plugins/web-asset-bridge`）。
> - 若当前终端会话尚未刷新 `PATH` 导致无法直接识别 `wab`，可在 Windows PowerShell 中直接调用：
>   `& "$env:APPDATA\fnm\aliases\default\wab.cmd" <args>` 或 `node "$env:USERPROFILE\.gemini\config\plugins\web-asset-bridge\bin\wab.mjs" <args>`。
> - 如需重新注册全局 `wab` 命令，在全局插件目录执行 `npm link`。

---

## 1. 工具定位与适用场景

- **图像生成（`wab generate image`）**：概念图、UI 背景、壁纸、贴图底图、多参考图风格迁移/改图（`--ref`），以及需要严格画幅比例（`1:1`、`9:16`、`16:9`、`3:4`、`4:3`）与 `sha256` 校验和的视觉资产。
- **音乐与环境音效生成（`wab generate music` / `wab generate sfx`）**：
  - 适合数秒至数分钟级的 **48kHz 背景音乐（BGM）、纯器乐配乐、带歌词曲目，以及环境与氛围声景**（如雨声、林间风声、城镇环境底噪、洞穴回响）。
  - **能力边界**：Google Flow Music 不适合 0.2~1 秒级的极短离散游戏 UI 点击/受击/打击音效。遇到此类极短瞬态音效需求时，应向用户说明站点能力边界，不要用长环境音频替代或反复重跑。

---

## 2. 前置就绪检查与自动修复

执行生成任务前，先运行环境体检。`wab doctor` 默认会自动拉起未运行的守护进程并等待扩展连接：

```pwsh
# 全站点检查（自动拉起守护进程；任一站点就绪即返回 ok: true，readySites 列出可用站点）
wab doctor

# 仅检查指定站点
wab doctor --site flow
wab doctor --site flowmusic

# 一键自愈修复（重连守护进程、重注内容脚本、自动后台打开/唤醒缺失或休眠的站点标签页）
wab repair
wab repair --site flow

# 查看运行状态与 Native Messaging 注册状态
wab status
```

判定就绪要点：
- 读取 JSON 返回中的 **`readySites`** 数组（例如 `["flow", "flowmusic"]`），确认目标站点在列表中；
- Google Flow 与 Flow Music 状态相互独立，单站点未就绪不影响另一站点；
- 针对 Google Flow，`sites.flow` 会区分 **`authReady`**（登录态）与 **`channelReady`**（WebChannel 通道凭据热态）：
  - 当 `authReady: true` 且 `channelReady: false` 时，常规纯文本生图会在首次生成时自动通过 Flow 项目页 DOM 提交本次真实 Prompt 顺带激活通道凭据（不额外消耗额度），随后自动切入高速 API 通道；
  - 若需直接执行带 `--ref` 的垫图任务且 `channelReady: false`，应先跑一次不带 `--ref` 的常规文生图或在 Flow 页面手动生成一次以激活通道；
- 若处于命令退出即回收后台子进程的受限沙箱环境，可直接以常驻后台方式启动守护进程入口：
  `node "$env:USERPROFILE\.gemini\config\plugins\web-asset-bridge\bin\wab-daemon.mjs"`。

---

## 3. 图像生成命令与参数规范（Google Flow）

### 3.1 2K 文生图与画幅控制（`--aspect`）

默认输出 2K 原图。`--aspect`（兼容 `--aspect-ratio`）支持 5 种标准比例：`1:1`、`9:16`、`16:9`、`3:4`、`4:3`。若当前未打开 Flow 标签页，扩展会自动在后台打开工作区。

```pwsh
wab generate image `
  --prompt "A sunlit coastal clocktower overlooking calm turquoise sea, crisp architectural details, watercolor storybook illustration" `
  --aspect 16:9 `
  --out .\assets\clocktower_2k.jpg
```

### 3.2 本地参考图垫图与改图（`--ref`）

支持重复传入多个 `--ref <本地文件路径>`，CLI 会解析为绝对路径并校验文件存在性：

```pwsh
wab generate image `
  --prompt "Keep the character silhouette and brass lantern from the references, repaint in warm sunset lighting, 3:4 vertical portrait composition" `
  --ref .\refs\character_sheet.png `
  --ref .\refs\lantern_prop.jpg `
  --aspect 3:4 `
  --out .\assets\character_sunset.jpg
```

画幅控制要点：
- 纯文生图通过 Flow 图像默认设置接口精确生效，避免在 `--prompt` 中写入与 `--aspect` 冲突的构图方向词；
- 带 `--ref` 且需要改变画幅时，同时传入 `--aspect <目标比例>` 并在 `--prompt` 中显式写出目标画幅比例与横竖构图。

### 3.3 4K 与 8K 原生重塑（`--resolution` / `--res`）

`--resolution`（简写 `--res`）支持 `1k`、`2k`（默认）、`4k`（`5440×3060` 级）、`8k`（`10880×6120` 级）。选择 `4k` 或 `8k` 时自动提交异步重塑并在下载后校验真实像素长边门禁（4K >= 3000px，8K >= 6000px）：

```pwsh
wab generate image `
  --prompt "Ancient stone observatory on a misty mountain ridge at dawn, ultra-fine stonework and golden rim light" `
  --aspect 16:9 `
  --resolution 4k `
  --timeout 240 `
  --out .\assets\observatory_4k.jpg
```

### 3.4 批量出图、项目覆盖、异步轮询与 `--out` 路径规则

- **批量出图（`--count 1..8`）**：按次连续提交生成，开启 4K/8K 时按张数放大 `--timeout`（上限 `1800` 秒）；
- **临时项目覆盖（`--project <projectId>`）**：定向到指定 Flow 项目（支持纯 UUID 或 `projects/<uuid>`）；
- **异步提交与查询（`--async` + `wab job <id>` / `wab jobs`）**：立即返回 `jobId` 并支持轮询；
- **`--out` 输出路径规则（图像与音频通用）**：
  - 省略 `--out`：写入 `~/.web-asset-bridge/outputs/<YYYY-MM-DD>/<jobId>/<01>.<ext>`；
  - 指定目录：写入 `<out>/<jobId>-01.<ext>`、`<out>/<jobId>-02.<ext>`；
  - 指定带扩展名的文件路径：`--count 1` 直接写入该路径，`--count > 1` 自动追加 `-01`、`-02`。

---

## 4. 音乐与环境音效生成命令规范（Google Flow Music）

### 4.1 命令示例

```pwsh
# 纯器乐背景音乐（无损 48kHz WAV）
wab generate music `
  --prompt "Cozy acoustic village theme with warm lute, soft wooden flute, and light pizzicato strings, steady gentle tempo" `
  --instrumental `
  --duration 60 `
  --format wav `
  --timeout 240 `
  --out .\audio\village_bgm.wav

# 带歌词的人声曲目（轻量 M4A）
wab generate music `
  --prompt "Dreamy indie synth-pop ballad with warm analog pads and clear gentle vocal" `
  --no-instrumental `
  --lyrics "[Verse]\nNeon rain upon the glass\n[Chorus]\nHold the moment as it passes" `
  --format m4a `
  --timeout 240 `
  --out .\audio\neon_rain.m4a

# 环境与氛围声景（sfx 默认纯非人声，不接受 --lyrics）
wab generate sfx `
  --prompt "Calm rainy cobblestone street at night, steady soft rain on awnings, distant gentle wind, no music, no voices" `
  --duration 30 `
  --format wav `
  --timeout 240 `
  --out .\audio\rainy_street.wav
```

### 4.2 音频参数约束与格式选型

| 参数 | 约束与用法说明 |
| :--- | :--- |
| `--prompt <text>` | 必填，描述曲风/声景、配器或声源、情绪与节奏。 |
| `--instrumental` / `--no-instrumental` | 互斥开关。`--instrumental` 不可与 `--lyrics` 同用；`sfx` 默认纯非人声。 |
| `--lyrics <text>` | 仅 `wab generate music` 支持；`sfx` 传入会返回 `INVALID_ARGS`。 |
| `--duration <sec>` | 兼容 `--duration-sec`；范围 `3..300` 秒。 |
| `--format <wav\|m4a>` | 默认 `wav`（48kHz 无损 PCM，适合引擎导入与混音）；`m4a` 为轻量格式，适合快速试听。 |
| `--count <1..4>` | 整数 `1..4`，默认 `1`。 |
| `--conversation <uuid>` | 复用已有会话继续迭代变体，同会话并发任务自动串行加锁。 |

CLI 对音频生成不支持 `--seed`（上游返回的只读种子会透传在 `metadata.clips[].seed`）。

---

## 5. 输出解析与交付验收

`wab` 始终向标准输出打印结构化 JSON。同步成功时退出码为 `0` 且顶层 `"ok": true`。

- **图像验收**：核对 `artifacts[].path`、`width`、`height`、`sha256` 及 `metadata.upscaled` / `aspectRatioApplied` / `domAutoWarmupUsed`。交付前必须使用图像查看工具抽查原图构图、分辨率与细节完整性，不可仅凭退出码 `0` 判定合格。
- **音频验收**：核对 `artifacts[].path`、`mimeType`、`durationSec`、`sampleRate`、`channels`、`sha256` 与 `metadata.conversationId`，并向用户汇报产物路径、时长与会话 ID。

---

## 6. 结构化错误码与人工协同恢复

| 错误码 | 默认是否可重试 | 推荐处理与人工协同动作 |
| :--- | :--- | :--- |
| `EXTENSION_OFFLINE` | 可重试 | 确认 Chrome/Edge 已打开并加载了全局 `extension/` 目录；先运行 `wab setup` 检查 Native Messaging 注册状态，或在扩展弹窗点击 **「一键修复与重连」**，再运行 `wab doctor`。 |
| `TAB_NOT_READY` | 不可自动重试 | 先尝试运行 `wab repair --site <site>` 自动重注脚本与唤醒标签页；若仍失败，请用户在对应页面刷新等待 1 秒后复核。 |
| `FLOW_TAB_NOT_READY` | 不可自动重试 | 先尝试运行 `wab repair --site flow`；若为带 `--ref` 垫图任务提示通道尚未预热，先跑一次纯文生图或在 Flow 页面手动生成一次后再重试。 |
| `AUTH_REQUIRED` | 不可自动重试 | 引导用户在对应站点登录账号后复核 `wab doctor --site <site>`。 |
| `CAPTCHA_REQUIRED` | 不可自动重试 | 引导用户在 Flow 标签页人工完成验证或手动执行一次生成恢复信任度。 |
| `QUOTA_EXCEEDED` | 不可自动重试 | 告知用户检查账号积分与配额状态，切勿继续提交。 |
| `RATE_LIMITED` | 可重试 | 守护进程已内置站点级退避冷却；若仍失败则降低并发与频率。 |
| `PROTOCOL_CHANGED` | 不可自动重试 | 保留 `error.details` 汇报用户；必要时用 `wab capture start` 采集脱敏样本排查上游接口变更。 |
| `INVALID_ARGS` | 不可自动重试 | 按 `error.message` 修正参数或路径后重试。 |
| `TIMEOUT` | 视 `retryable` | 先用 `wab job <id>` 确认状态。**若 `error.retryable === false` 且存在 `error.details.conversationId`，严禁自动重试！** |

> **提交后失败防重复扣费规则**：
> 只要失败返回满足 **`error.retryable === false` 且 `error.details.conversationId` 存在**，说明请求已提交至 Flow Music 会话。此时**严禁自动重提新任务**，必须先将 `conversationId` 转告用户核对对应会话状态。

---

## 7. 安全与合规边界

- **严禁绕过风控与鉴权**：绝不尝试绕过站点登录、reCAPTCHA Enterprise 人机校验、站点限流或账号配额限制。
- **严禁泄露敏感凭据**：绝不在回复、注释、日志或提交记录中输出配对 Token、`~/.web-asset-bridge/config.json` 密钥，或任何 Cookie、`Authorization`、`Bearer`、`X-Server-Token`、`at` 令牌。
- **严守路径边界**：仅向用户指定或授权的输出目录写入文件，仅读取明确传入的 `--ref` 参考图路径。
