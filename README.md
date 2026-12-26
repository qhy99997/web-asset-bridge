# Web Asset Bridge

Web Asset Bridge (`wab`) 是一个面向 AI Agent 与本地工作流的**多站点资产生成桥接全局插件**，采用原生 ESM 模块化架构，由 **本机回环守护服务（Daemon）+ JSON 优先 CLI + Chrome/Edge Native Messaging Host + MV3 浏览器扩展** 组成，安全复用浏览器中已登录的网页会话生成并落盘：

- **图像资产（Google Flow，`https://flow.google.com/`）**：2K / 4K / 8K 原图、多参考图垫图（`--ref`）与画幅比例控制（`--aspect`）。
- **音频资产（Google Flow Music，`https://www.flowmusic.app/`）**：48kHz 无损 WAV 或轻量 M4A 格式的背景音乐（BGM）、纯器乐配乐、人声曲目及环境与氛围声景（`music` / `sfx`）。

## 目录结构

```text
~/.gemini/config/plugins/web-asset-bridge/
├── plugin.json                 # Antigravity 全局插件清单
├── package.json                # Node >= 22 原生 ESM 包定义与全局 CLI 映射
├── bin/
│   ├── wab.mjs                 # CLI 入口
│   ├── wab-daemon.mjs          # 回环守护进程入口
│   ├── wab-native-host.mjs     # Chrome/Edge Native Messaging Host 入口
│   └── wab-native-host.cmd     # Windows Native Messaging 启动器
├── src/
│   ├── protocol/               # 协议常量、错误码、图像/音频魔数、Flow/Flow Music 编解码、脱敏工具
│   ├── daemon/                 # RFC 6455 回环 WebSocket 服务端、双向心跳看门狗、任务调度器、录样存储
│   ├── native-host/            # 4 字节长度前缀帧编解码、自动配对/拉起处理器、HKCU 注册表管理
│   └── cli/                    # 参数解析、自动拉起客户端、setup/doctor/repair/generate 命令
├── extension/
│   ├── manifest.json           # 固定扩展 ID 的 MV3 清单（含 scripting 与 nativeMessaging 权限）
│   ├── shared/                 # 与 src/protocol 同步的浏览器端 ESM 协议模块
│   ├── adapters/               # Flow / Flow Music 站点适配器与标签页自愈工具
│   ├── background.js           # Service Worker：自动配对、即时握手、心跳超时自愈、网络层凭据捕获
│   ├── content-flow.js         # 隔离世界桥接与双向握手
│   ├── flow-driver.js          # Flow 主世界驱动（WebChannel 回放 + DOM 通道自动激活）
│   ├── flowmusic-driver.js     # Flow Music 主世界驱动
│   ├── main-world-hook.js      # 按需开启的脱敏协议校准录样脚本
│   └── popup.{html,css,js}     # 实时诊断、一键修复与折叠式高级抽屉面板
├── skills/web-asset-bridge/
│   └── SKILL.md                # Agent 操作规范
└── tests/                      # node --test 单元测试与集成测试套件
```

## 核心设计机制

### 1. 稳定连接与自动免密配对
- **固定扩展 ID**：`extension/manifest.json` 内置确定性公钥 `key`，固定扩展 ID 为 `gnmaddkocapmlbbkaaighpaaonkdilig`，扩展重载或升级不会丢失本地配置。
- **Native Messaging 自动同步与按需拉起**：执行 `wab setup` 自动在当前用户注册表（`HKCU`）为 Chrome 与 Edge 注册 `com.wab.bridge`（仅允许上述固定扩展 ID 访问）。浏览器启动或断连时，扩展自动获取最新 `host`/`port`/`token` 并在守护进程未运行时自动拉起；Popup 内同时保留折叠的手动填写表单供其他 Chromium 浏览器降级使用。
- **即时握手与双向心跳看门狗**：WebSocket 建连后立即发送 `ext:hello`（不阻塞在标签页检测上）；守护进程与扩展端均实现双向 Ping/Pong 超时断链自愈、`connecting` 卡死超时检测与 `chrome.alarms` 周期巡检。

### 2. 页面刷新与标签页自愈
- **重载免手动刷新**：通过 `scripting` 权限在扩展安装、重载及修复时向已打开的站点标签页幂等重注脚本。
- **网络层与页面层双路凭据捕获**：在 `background.js` 通过 `webRequest` 实时观测 Flow WebChannel `$httpHeaders` 与 Flow Music 同源 `Authorization` 头（仅保存在内存态 `chrome.storage.session`，绝不落盘或外传），捕获到新凭据后立即刷新并回推 `ext:status` 更新绿灯状态。
- **自动后台开页与休眠唤醒**：执行任务或运行 `wab repair` 时，若目标站点标签页未打开或已被浏览器内存休眠，自动在后台打开或重载唤醒。
- **Google Flow 通道分级诊断与 DOM 自动激活**：`wab doctor` 与弹窗明确区分「已登录」与「通道就绪」；当 WebChannel 返回空 `noop` 帧超过 15 秒时自动失效过期凭据；常规纯文本生图遇到通道尚未预热时，自动通过 Flow 项目页 DOM 提交本次真实 Prompt 顺带激活新鲜 `X-Server-Token` 供后续高速 API 复用（带 `--ref` 垫图任务若尚无通道凭据则明确提示，绝不漏传参考图）。

## 安装与快速开始

需要 Node.js `>= 22.0.0` 与 Chrome / Edge 浏览器。

```pwsh
# 1. 克隆到 Antigravity 全局插件目录
git clone https://github.com/qhy99997/web-asset-bridge.git "$env:USERPROFILE\.gemini\config\plugins\web-asset-bridge"
cd "$env:USERPROFILE\.gemini\config\plugins\web-asset-bridge"

# 2. 注册全局 wab CLI 命令
npm link

# 3. 初始化（注册 Native Messaging、拉起守护进程、打开扩展目录、复制兜底 Token）
wab setup --copy-token --open-extension-dir
```

在 Chrome / Edge 打开 `chrome://extensions`（或 `edge://extensions`），开启**开发者模式** → **加载已解压的扩展程序**，选择本仓库下的 `extension/` 目录，并确保已在浏览器中登录 Google Flow / Flow Music。

### 给 AI Agent 的自动配置步骤
1. 检查 `node -v`（需 `>= 22.0.0`），克隆仓库到 `~/.gemini/config/plugins/web-asset-bridge`。
2. 在插件目录执行 `npm link` 注册全局 `wab` 命令，随后执行 `wab setup --copy-token --open-extension-dir` 自动注册 Chrome/Edge Native Messaging 并启动回环守护进程。
3. 仅剩**人工操作**：引导用户在 Chrome/Edge 加载已解压扩展 `extension/`，并登录 `https://flow.google.com/` 与 `https://www.flowmusic.app/`；随后运行 `wab doctor` 验证连接与站点就绪状态，并在 Antigravity **Plugins** 页面启用 **Web Asset Bridge**。

## 常用命令

```pwsh
# 初始化（注册 Native Messaging、拉起守护进程、打开扩展目录、复制兜底 Token）
wab setup --copy-token --open-extension-dir

# 全链路体检（默认自动拉起守护进程并等待扩展连接）
wab doctor
wab doctor --site flow
wab doctor --site flowmusic

# 一键触发扩展自愈修复（重连、重注脚本、唤醒/后台打开站点标签页）
wab repair
wab repair --site flow

# 图像 / 音乐 / 环境音效生成
wab generate image --prompt "..." --aspect 16:9 --resolution 4k --timeout 240 --out .\out.jpg
wab generate music --prompt "..." --instrumental --duration 60 --format wav --out .\bgm.wav
wab generate sfx --prompt "..." --duration 30 --format wav --out .\ambience.wav

# 运行自动化测试套件
npm test
```

## 运行态文件与安全边界
- 用户运行态目录默认位于 `~/.web-asset-bridge/`（可通过 `WAB_HOME` 覆盖），包含 `config.json`（本地回环地址、端口、32 字节配对密钥）、`daemon.json`、`native-host/`、`captures/`、`logs/daemon.log`（5MB 自动轮转）与默认 `outputs/`。
- 守护进程严格绑定 `127.0.0.1`，所有接口均校验 Bearer Token，WebSocket 仅接受扩展来源，错误与录样均经三层幂等脱敏处理。
