# 天气桌面 · WeatherDesktop（Wails v3 轻量版）

根据**你所在地区的实时天气**，为 Windows 桌面营造匹配的雨、雪、雾、雷等氛围效果。雨幕与雪花铺在桌面上，鼠标完全穿透，不影响任何日常操作。

> 仓库**主分支为 `wails-v3`**：用 **Wails v3 + 系统 WebView2** 对原 Electron 版（`main` 分支、v1.0.0，仅作历史归档）做的**轻量重构**。前端 HTML / CSS / JS（含 Canvas 粒子引擎）几乎原样复用，主进程由 Node.js 改为 Go。

---

## 🪶 为什么要重构

Electron 为了一个桌面特效打包了整个 Chromium，而本项目只用到「透明穿透窗口 + Canvas 2D + 托盘」。改用系统自带 WebView2 后：

| 指标                 | Electron 版 (v1.0.0)             | Wails v3 版 (v2.0.0)                                       |
| ------------------ | ------------------------------- | --------------------------------------------------------- |
| 运行时                | 自带 Chromium + Node.js           | 系统 WebView2 Runtime（Win11 自带）                             |
| 单文件 exe 体积         | 106 MB（Portable）/ 116 MB（Setup） | **12 MB**                                                 |
| 前端构建步骤             | 无                               | 无（静态资源直接嵌入）                                               |
| 用户需安装              | 无（开发需 Node.js）                  | 无需安装任何运行时；开发需 Go 1.26+                                    |
| 前端代码复用             | —                               | **约 95%**（`particles.js` / `panel.js` / `style.css` 原样保留） |
| 常驻私有内存（实测双窗口 + 粒子） | ~397 MB                         | ~440 MB（含 7 个 WebView2 子进程）                               |

> 结论：**分发体积缩小约 9 倍**，但 WebView2 与 Chromium 一样是多进程浏览器内核，内存占用处于同一量级。若追求极致内存，可考虑 Win32 分层窗口 + Direct2D 方案（需重写粒子引擎）。

---

## ✨ 主要特性

- **真实天气驱动**：自动 IP 定位 → 解析中文「省 · 市 · 区」名称 → 拉取 Open-Meteo 实时天气，每 5 分钟自动同步一次；天气卡会标注未来 24 小时内预计多久后下雨**以及降雨类型**（小雨 / 中雨 / 大雨 / 阵雨 / 雷阵雨 / 雪等，无降雨预测则不显示）；**正在下雨时自动改为提示何时转成另一种雨或何时停雨**（24 小时内无变化则显示雨势不变），本机同步时间（精确到秒）单独显示在天气类型下方，底部显示距下次自动同步的倒计时
- **丰富的天气氛围**：晴朗、多云、雾气、小雨 / 中雨 / 大雨、小雪 / 中雪 / 大雪、雷雨，效果随天气码与降水量自动切换，也可在面板中手动预览
- **镜头光晕**：晴朗 / 多云时在屏幕角落呈现太阳 / 月亮直射镜头的光晕效果，**白天暖金橙（白热核心带粉白内晕）、夜间冷蓝**；包含大范围大气散射、斜向细长光带、镜头内反射光环，以及沿「光源 → 屏幕中心」轴线分布的一串彩色鬼影光斑（金黄、黄绿、青绿、橙红六边形光圈）；光源仅缓慢小幅晃动、光晕大小与亮度平滑呼吸变化；可选左上角或右上角、可一键开关；多云时飘过的云层会让光晕时不时变淡甚至完全消失，关闭光晕时多云效果一并关闭
- **按种类分组的效果面板**：一个种类占一行（自动 / 晴雾 / 雨 / 雪），行内按等级细分
- **桌面级融合**：全屏透明窗口 + `IgnoreMouseEvents`（底层 `WS_EX_LAYERED | WS_EX_TRANSPARENT`）+ 不抢焦点，不拦截点击、不出现在 Alt+Tab
- **兼容动态壁纸**：「仅桌面显示」直接复用壁纸引擎已存在的 WorkerW 宿主层，不触发 Explorer 重建桌面层，切换后主动刷新桌面并通知桌面已激活，Wallpaper Engine 等动态壁纸不会暂停、无需点击桌面恢复
- **细腻的粒子表现**：角落镜头光晕（大气散射、斜向光带、彩色鬼影光斑）与云层遮挡、分层雨线、玻璃水珠凝聚与滑落湿痕、雨滴撞击飞溅与冲击环、落地双层涟漪、分级雪花与六角结晶、薄积雪光晕、雾团、分叉闪电
- **玻璃拟态控制面板**：按住顶栏空白区域即可拖动（位置自动保存）、城市搜索、效果切换、光晕开关与角落选择、密度/风力/天气效果透明度/面板透明度调节、环境音效、多屏覆盖、仅桌面显示、开机自启
- **托盘常驻 + 快捷键**：随时收起面板，从托盘或 `Ctrl + Shift + W` 呼出
- **特效层自愈**：断电唤醒、资源管理器重启、显示器切换或 WebView2 渲染进程崩溃导致特效窗口消失或意外隐藏时，后台每 3 秒自检（同时检查窗口句柄与可见性）并在数秒内自动重建特效层与控制面板；重建失败会自动重启进程，也可在托盘点「重新载入桌面效果」手动恢复

---

## 🌦 天气与效果对照

自动模式下，程序依据 [WMO 天气代码](https://open-meteo.com/en/docs) 与当前降水量（mm/h）映射桌面效果：

| 桌面效果   | 触发天气                       | WMO 代码        | 说明                               |
| ------ | -------------------------- | ------------- | -------------------------------- |
| **晴朗** | 晴、大部晴朗                       | 0, 1          | 无粒子，角落呈现镜头光晕（光带与彩色鬼影光斑，若已开启） |
| **多云** | 多云、阴                       | 2, 3          | 镜头光晕被飘过的云层时不时遮住、有时会完全消失 + 轻微雾团；关闭光晕时本效果一并关闭 |
| **雾气** | 雾、雾凇                       | 45, 48        | 缓慢漂移的柔和雾团                        |
| **小雨** | 毛毛雨、小雨、小阵雨                 | 51–57, 61, 80 | 稀疏细雨与少量玻璃水珠（基准密度 20%）            |
| **中雨** | 中雨、中阵雨、冻雨                  | 63, 66, 81    | 中等密度雨幕与水花涟漪                      |
| **大雨** | 大雨、强阵雨、强冻雨，或降水量 ≥ 7.5 mm/h | 65, 67, 82    | 密集长雨线、风偏与浓雨雾（基准密度 170%，**不含落雷**） |
| **小雪** | 小雪、米雪、小阵雪，或降雪量 &lt; 0.8 cm/h | 71, 77, 85   | 细碎小雪点（尺寸 34%）、低密度飘落，雪感最轻      |
| **中雪** | 中雪，或降雪量 ≥ 0.8 cm/h        | 73           | 中等雪花（尺寸 54%）、密度约与大雨相当、景深摇摆与少量六角结晶 |
| **大雪** | 大雪、强阵雪，或降雪量 ≥ 2.5 cm/h   | 75, 86       | 基准尺寸大雪花（100%）、密度为大雨的约 1.4 倍、六角结晶（出现概率下调 30%）与底部积雪光晕 |
| **雷雨** | 雷阵雨、雷暴、冰雹                  | 95, 96, 99   | 暴雨 + 随机分叉闪电与全屏闪光（**仅此模式落雷**）   |

> 滑块「粒子密度」为 100% 时，小雨的表现相当于原先 20% 密度，大雨相当于原先 170% 密度。
> 雪与雨共用同一粒子基数，三级雪的雪花尺寸按同一比例分级缩小（大雪为基准）。密度滑块 100% 时，中雪相当于原大雪 100%、大雪相当于原大雪 150%。

---

## 📦 运行程序

前往 [Releases](https://github.com/yuhuai-12138/WeatherDesktop/releases) 下载**最新版本**的 `WeatherDesktop-<版本>.exe`（首个 Wails v3 版为 `v2.0.0`），双击即可运行。每次功能提交都会自动发布一个新版本，无需手动构建上传。

**环境要求**：Windows 10 / 11 且已安装 **WebView2 Runtime**（Windows 11 与较新的 Windows 10 默认自带；若缺失，可从微软官网下载 Evergreen Bootstrapper）。不需要 Node.js，也不需要 Go。

> 程序未做代码签名，首次运行时 Windows SmartScreen 可能提示「未知发布者」，点击「更多信息 → 仍要运行」即可。

---

## 🚀 从源码构建

### 环境要求

- [Go](https://go.dev/dl/) 1.26+（含 CGO 可用的 C 编译器，Wails v3 Windows 依赖）
- Wails v3 CLI：`go install github.com/wailsapp/wails/v3/cmd/wails3@v3.2.0-nightly.20261216`
- 系统 WebView2 Runtime

### 构建命令

```bash
git clone -b wails-v3 ssh://git@ssh.github.com:443/yuhuai-12138/WeatherDesktop.git
cd WeatherDesktop
wails3 build
```

产物：`bin/weather-desktop-wails.exe`（约 12 MB，前端资源通过 `//go:embed` 直接嵌入 exe，无外部依赖文件）。

本仓库**不使用 Vite / npm**：`build/Taskfile.yml` 中的 `build:frontend` 已改为静态资源模式，`frontend/dist/` 即最终前端，由 Wails 资源服务器直接提供。因此 `wails3 build` 不会触发前端依赖安装。

### 国内网络加速

```bash
export GOPROXY="https://goproxy.cn,direct"
```

---

## 🔁 自动提交与发版

**约定：每完成一个功能，就提交一次代码并自动发布一个新的 Release。** 这条链路已配置好，无需手工打包或上传 exe。

### 一键使用

```bash
# 在主分支 wails-v3 上完成功能修改后
./scripts/release.sh "feat: 新增 XX 效果"
```

Windows PowerShell：

```powershell
.\scripts\release.ps1 -Message "feat: 新增 XX 效果"
```

脚本会依次完成：

1. 拉取最新 tag，取 `v<major>.<minor>.<patch>` 并 **patch +1**（例如 `v2.0.0` → `v2.0.1`）
2. 把新版本同步写入 `build/config.yml` 与 `build/windows/info.json`（exe 的文件版本 / 产品版本与 Release 一致）
3. `git add -A` → `git commit -m "<消息> (vX.Y.Z)"` → `git push origin HEAD:wails-v3`

### 推送之后发生了什么

`.github/workflows/auto-release.yml` 在 `windows-latest` 上自动执行：

| 步骤  | 内容                                                                                                       |
| --- | -------------------------------------------------------------------------------------------------------- |
| 环境  | 按 `go.mod` 安装 Go 1.26+，按 `go.mod` 中的版本安装 `wails3` CLI                                                    |
| 版本号 | 读取 `build/config.yml` 的 `info.version`；若该 tag 已存在则自动递增 patch 兜底                                          |
| 构建  | `wails3 build`（`-tags production`、生成 `.syso`、内嵌 `frontend/dist`），产出 `bin/weather-desktop-wails.exe`      |
| 发布  | 重命名为 `WeatherDesktop-<版本>.exe`，`gh release create` 创建 tag 与 Release，`--generate-notes` 自动汇总本次提交说明并上传 exe |

细节：

- 工作流使用 `GITHUB_TOKEN`（`contents: write`），不需要额外配置密钥；创建的 tag 不会再触发自身（触发条件限定为主分支 `wails-v3`）。
- 纯 Markdown 文档改动不会触发发版；修改 `.github/workflows/**` 或 `scripts/**` 本身会触发，用于验证自动化链路。
- 也可以在 Actions 页面手动 **Run workflow**，并填入版本号覆盖（如 `2.1.0`）。
- **`wails-v3` 已是仓库默认分支（主分支）**；`main` 为冻结的 Electron 初版（v1.0.0）历史归档，不参与自动发版。

查看进度：

```bash
gh run watch "$(gh run list --workflow=auto-release.yml --limit=1 --json databaseId --jq '.[0].databaseId')"
```

---

## 🏗 技术栈与架构

| 层级    | 技术                                                                                                   |
| ----- | ---------------------------------------------------------------------------------------------------- |
| 桌面框架  | **Wails v3**（Go 后端 + 系统 WebView2）                                                                    |
| 主进程逻辑 | Go 标准库（`net/http`、`encoding/json`、`embed`、`log/slog`）+ `golang.org/x/sys/windows`                    |
| 前后端通信 | Wails 绑定服务（`AppService`）+ 类型化事件（`config:updated` / `weather:updated` / `panel:visibility`）           |
| 渲染    | 原生 HTML / CSS3（`backdrop-filter` 玻璃拟态）+ **Canvas 2D** 粒子引擎 + Web Audio API                           |
| 窗口能力  | `BackgroundTypeTransparent`、`IgnoreMouseEvents`、`AlwaysOnTop`、`HiddenOnTaskbar`、系统托盘、全局快捷键、单实例锁、开机自启 |
| 资源服务  | `application.AssetFileServerFS` + `//go:embed all:frontend/dist`                                     |
| 打包    | `wails3 build`（Go 链接 `-w -s -H windowsgui`，内嵌 `icon.ico` 与版本信息）                                      |

### 双窗口 + 服务架构

```
┌────────────────────── Go 主进程 ──────────────────────┐
│ ConfigStore   Weather(autoLocate / refresh / WMO 映射)  │
│ Core(窗口管理 / 托盘 / 事件 / 自启 / 桌面嵌入)          │
│ AppService  ← Wails 绑定，供前端调用                    │
└───────▲────────────────────────────▲──────────────────┘
        │ Call.ByName / Events       │ Call.ByName / Events
┌───────┴───────────┐        ┌──────┴──────────────────┐
│ overlay.html      │        │ panel.html              │
│ Canvas 2D 粒子层  │        │ 玻璃拟态控制面板       │
│ 透明 + 鼠标穿透   │        │ 可拖动 / 可收起         │
└───────────────────┘        └─────────────────────────┘
```

`frontend/dist/bridge.js` 是一个**替换 Electron preload 的薄适配层**：把 `window.wd.*` 调用转成 `Call.ByName("main.AppService.X")`，把 `window.wd.on(...)` 转成 `Events.On(...)`。因此 `panel.js` 与 `particles.js` 无需任何修改即可复用。

### 关于 `--no-sandbox`

部分 Windows 环境（受托管 / 沙箱化 / 特定企业策略）会在启动时杀掉 WebView2 渲染进程，日志表现为：

```
webview2: process failed (kind=1); recovery attempt 1 of 3
```

此时窗口只剩纯黑背景。本项目只加载**内嵌的本地静态资源**，不导航到任何外部网页，因此在 `application.Options.Windows.AdditionalBrowserArgs` 加入 `--no-sandbox` 规避该问题，是安全且必要的。若你的环境 WebView2 正常，可以移除该参数。

> 不要换成 `--single-process`：实测在双窗口场景下会导致面板窗口不渲染。

---

## 📁 项目结构

```
weather-desktop-wails/
├── main.go                  # 入口：App 配置、双窗口、托盘、快捷键、启动时序
├── core.go                  # 状态中心：配置补丁、天气刷新、托盘菜单、事件广播
├── service.go               # AppService：暴露给前端的 Wails 绑定方法
├── config.go                # ConfigStore：%APPDATA%/weather-desktop/config.json
├── weather.go              # IP 定位、区级逆地理编码、Open-Meteo、WMO 映射、降雨 ETA
├── desktop.go              # Win32 互操作：屏幕尺寸、WorkerW 桌面嵌入
├── go.mod / go.sum
├── .github/workflows/
│   └── auto-release.yml      # push 后自动构建 + 打 tag + 发 Release
├── scripts/
│   ├── release.sh           # 一键 bump 版本 / commit / push（bash）
│   └── release.ps1           # 同上（Windows PowerShell）
├── build/
│   ├── config.yml           # 产品元信息（版本号，随每次发版递增）
│   ├── Taskfile.yml          # 前端构建任务（静态模式）
│   └── windows/              # icon.ico、info.json、manifest、Taskfile
├── frontend/dist/            # 最终前端（go:embed 嵌入）
│   ├── index.html            # 资源服务器根路径占位
│   ├── overlay.html          # 全屏透明粒子层
│   ├── particles.js         # Canvas 2D 粒子引擎（雨/雪/雾/闪电/水珠/镜头光晕）
│   ├── panel.html           # 控制面板结构
│   ├── panel.js              # 面板交互、天气展示、Web Audio 环境音
│   ├── style.css             # 玻璃拟态样式
│   ├── bridge.js             # window.wd → Wails Call/Events 适配层
│   ├── runtime.js           # wails3 generate runtime 产物
│   └── icon.png              # 托盘图标
└── Taskfile.yml             # wails3 task 入口
```

---

## 🎛 使用说明

### 控制面板

| 区域        | 功能                                        |
| --------- | ----------------------------------------- |
| 顶部工具栏     | 按住**空白区域**拖动面板（位置自动记忆）、自动定位当前地区、立即刷新天气、收起到托盘 |
| 天气主卡      | 城市（精确到区）、温度、体感、湿度、风速、降水量、降水概率、当前生效的桌面氛围，以及**预计多久后下什么雨**；若当前正在下雨，则改为**何时转成另一种雨 / 何时停雨**（由实况 `weather_code` 与逐小时预报推算）；本机同步时间（精确到秒）单独显示在天气类型下一行 |
| 桌面效果      | 按种类分四行：自动（跟随实时天气）／晴雾（晴朗、多云、雾气）／雨（小雨、中雨、大雨、雷雨）／雪（小雪、中雪、大雪） |
| 镜头光晕     | 开启/关闭光晕开关 + 光源角落选择（左上角 / 右上角）；白天暖金橙、夜间冷蓝，带斜向光带与彩色鬼影光斑，大小缓慢变化，多云时偶尔被云遮住乃至消失；关闭时多云效果一并关闭 |
| 切换地区      | 输入城市名搜索（支持中文与英文），点击结果切换并保存                |
| 粒子密度      | 0.2× – 2.0×，控制雨滴、雪花与玻璃水珠数量                |
| 风力度       | 0× – 2.2×，控制雨雪的横向飘移角度                     |
| 天气效果透明度  | 0.15 – 1.0，控制桌面粒子层的不透明度           |
| 控制面板透明度  | 0.2 – 1.0，只调整面板玻璃背景/边框/模糊，文字保持清晰 |
| 环境音效      | Web Audio 实时合成，按真实雨声物理构成建模：连续雨幕主体（450Hz+ 高通，无任何风声/轰鸣）+ 细碎溅击层，雷雨附低频雷声；响度随雨量拉开动态；音量可调（0–150%）；只有停留在桌面且开启音效时才出声 |
| 覆盖所有显示器   | 多屏环境下将雨幕铺满全部屏幕                            |
| 仅桌面显示（实验） | 将粒子窗口嵌入 Windows 桌面 WorkerW 层，只在桌面可见       |
| 开机自动启动    | 通过 Wails Autostart 插件设置登录项                |

### 托盘与快捷键

- **托盘图标**：显示/隐藏面板、快速切换效果、刷新天气、重新载入桌面效果、仅桌面显示、开机自启、退出
- **`Ctrl + Shift + W`**：呼出 / 收起控制面板

---

## ⚙️ 配置与隐私

配置保存在 `%APPDATA%\weather-desktop\config.json`（与 Electron 版**完全兼容**，可直接沿用）：

```json
{
  "location": { "name": "江西 · 南昌市 · 红谷滩区", "lat": 28.68396, "lon": 115.85306, "admin1": "江西", "country": "中国", "auto": true },
  "mode": "auto",
  "density": 1,
  "wind": 1,
  "opacity": 1,
  "panelOpacity": 1,
  "halo": true,
  "haloCorner": "left",
  "sound": false,
  "allDisplays": false,
  "desktopOnly": false,
  "autoStart": false,
  "panelVisible": true,
  "panelPos": { "x": 852, "y": 243, "width": 344, "height": 748 }
}
```

**数据来源与隐私**：定位并行查询 `ipwho.is` 与 `ipinfo.io` 交叉核对，失败时回退 `freeipapi.com`（均走 HTTPS，不用明文 HTTP 的定位服务）；中文城市名解析与实时天气使用 Open-Meteo，区级名称由 BigDataCloud 逆地理编码补全（均无需 API Key）。程序不要求登录、不上传个人文件、不收集遥测数据。

> 国内移动 / 联通网络常出现 **IPv6 与 IPv4 出口地理归属不一致**：IPv6 出口（如 `2409:8...`）往往被 IP 库统一算到北京骨干网，而同一网络的 IPv4 出口能定位到真实城市。因此定位请求**强制走 IPv4**（`ipClient`），并对多源结果做一致性校验、排除「基础电信运营商 + 北京」这类典型误判；再用命中的城市中心坐标请求天气。**市级定位之后**再用运营商出口的原始坐标逆地理编码到区（如 `江西 · 南昌市 · 红谷滩区`），避免把所有人算到市中心所在的区。降雨提示来自 Open-Meteo 未来 24 小时的逐小时降水量与概率。

---

## 🎨 自定义

- **调整各效果密度**：编辑 `frontend/dist/particles.js` 顶部的 `EFFECTS` 表，`rain` / `snow` / `flake` / `bead` / `fog` 分别对应雨线、雪花数量、雪花尺寸等级、玻璃水珠、雾气系数，`storm: true` 表示开启落雷。雪与雨共用同一粒子基数（`t.base`）。
- **调整镜头光晕**：`initHalo()` 控制多云时的云团参数；`drawHalo()` 里配置白天/夜间色系、大气散射与粉白核心、斜向光带、`ghosts` 鬼影光斑串（位置 `t`、半径 `r`、形状与颜色）、光源晃动幅度（`0.009` / `0.008`）和大小呼吸幅度（`scale`）；`cloudOcclusion(t)` 控制多云时光晕完全消失的频率与过渡；开关与角落来自配置项 `halo` / `haloCorner`（旧配置中的 `tyndall` / `tyndallCorner` 会自动迁移）。
- **调整雨滴/雪花外观**：修改 `spawnDrop()`、`spawnFlake()` 及对应的 sprite 预渲染函数；六角结晶出现概率由 `crystalChance(s)` 控制（按尺寸等级平方衰减，大雪额外打七折）；雨滴击屏的凝聚 / 滑落 / 吞并 / 飞溅逻辑在 `spawnBead()`、`drawBeads()`、`impactAt()`、`drawRings()`、`drawMicro()`。
- **修改面板配色**：编辑 `frontend/dist/style.css` 中的 `:root` 变量与 `.hero.eff-*` 渐变。
- **新增后端能力**：在 `service.go` 的 `AppService` 上加方法，前端通过 `window.wd` 扩展调用；`wails3 generate bindings` 可重新生成类型化绑定。

修改后执行 `wails3 build` 重新构建即可。

---

## ❓ 常见问题

**Q：窗口是黑的 / 面板空白？**  
A：WebView2 渲染进程沙箱异常。确认 `main.go` 中保留了 `AdditionalBrowserArgs: []string{"--no-sandbox"}`，并已安装 WebView2 Runtime。

**Q：为什么没有雨/雪？**  
A：默认「自动」模式跟随真实天气。当地天气为晴朗或多云时没有雨/雪粒子（只显示角落镜头光晕；多云时可能暂时被云层完全遮住）；可在面板中手动预览。若一直看不到光晕，检查「镜头光晕」开关是否开启。

**Q：自动定位的地区不准确？**  
A：IP 定位只能定位到运营商大致区域（某些 IP 库会把骨干出口统一归到北京），程序已优先选用更准的定位源，并在市级之后用出口坐标逆地理编码精确到区。仍不准确时，点击面板「切换地区」搜索城市，或点击左上角准星图标重新定位。

**Q：突然所有天气氛围都不显示了，是断电还是出 bug？**  
A：通常是**特效层原生窗口被销毁**（断电唤醒、资源管理器重启、分辨率/显示器变化、WebView2 渲染进程崩溃都可能触发），而 Go 进程仍在后台运行，所以看起来"什么都没有"。v2.0.8 起程序每 3 秒自检窗口句柄，一旦消失会在数秒内自动重建特效层，面板意外隐藏时也会自动恢复；两次重建失败则自动重启进程。若想立刻恢复，可在托盘点击「重新载入桌面效果」，或按 `Ctrl + Shift + W` 呼出面板后切换一次效果；实在不行重启程序即可，配置不会丢失。

**Q：开启或取消「仅桌面显示」时动态壁纸会暂停吗？**  
A：不会。旧实现每次切换都向 `Progman` 发 `0x052C` 让 Explorer 重建 WorkerW，并把特效层挂到 `Progman` 上，导致 Wallpaper Engine 等挂在桌面层的壁纸窗口被判定为桌面不可见而暂停渲染，需要点击桌面才能恢复。现在改为复用已存在的全屏 WorkerW（与壁纸窗口同层）、不再重建桌面层；同时给透明的特效窗口加上 `WS_EX_NOACTIVATE`（与 WorkerW、壁纸窗口一致），避免全屏覆盖层抢占前台焦点触发 Wallpaper Engine 的「全屏/最大化窗口暂停」；切换完成后刷新桌面、发送激活通知，并在桌面处于活动状态时通过 Wallpaper Engine 官方 `-control play` 命令唤醒渲染。若仍遇到极端情况下的暂停，托盘「重新载入桌面效果」可立即刷新。

**Q：全屏游戏时雨会盖在游戏画面上吗？**   
A：默认悬浮穿透模式会覆盖在所有窗口之上（但不影响操作）。若希望雨雪只出现在桌面，打开「仅桌面显示（实验）」。

---

## 📄 许可

本项目仅供个人学习与桌面美化使用，天气数据由 [Open-Meteo](https://open-meteo.com/) 提供。
