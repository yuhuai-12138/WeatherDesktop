# 天气桌面 · WeatherDesktop

根据**你所在地区的实时天气**，为 Windows 桌面营造匹配的雨、雪、雾、雷等氛围效果。雨幕与雪花铺在桌面上，鼠标完全穿透，不影响任何日常操作。

> 📦 另有 **[Wails v3 轻量重构版](https://github.com/yuhuai-12138/WeatherDesktop/tree/wails-v3)**（`wails-v3` 分支 / [v2.0.0 Release](https://github.com/yuhuai-12138/WeatherDesktop/releases/tag/v2.0.0)）：Go + 系统 WebView2，单文件 exe 仅 12 MB。本 `main` 分支保留 Electron 初版。

![控制面板](previews/控制面板.png)

| 大雨效果 | 落雪效果 |
| :---: | :---: |
| ![大雨](previews/大雨效果.png) | ![落雪](previews/落雪效果.png) |

---

## ✨ 主要特性

- **真实天气驱动**：自动 IP 定位 → 解析中文城市名 → 拉取 Open-Meteo 实时天气，每 10 分钟自动同步一次
- **丰富的天气氛围**：小雨、中雨、大雨、落雪、雷雨、雾气、晴朗，效果随天气码与降水量自动切换，也可在面板中手动预览
- **桌面级融合**：全屏透明窗口 + 鼠标穿透（WS_EX_TRANSPARENT）+ 不抢焦点，不拦截点击、不出现在 Alt+Tab
- **细腻的粒子表现**：分层雨线、玻璃水珠与滑落水痕、底部涟漪、景深雪花与六角结晶、薄积雪光晕、雾团、分叉闪电
- **玻璃拟态控制面板**：城市搜索、效果切换、密度/风力/透明度调节、环境音效、多屏覆盖、开机自启
- **托盘常驻 + 快捷键**：随时收起面板，从托盘或 `Ctrl + Shift + W` 呼出

---

## 🌦 天气与效果对照

自动模式下，程序依据 [WMO 天气代码](https://open-meteo.com/en/docs) 与当前降水量（mm/h）映射桌面效果：

| 桌面效果 | 触发天气 | WMO 代码 | 说明 |
| --- | --- | --- | --- |
| **晴朗** | 晴、多云、阴 | 0–3 | 无粒子 |
| **雾气** | 雾、雾凇 | 45, 48 | 缓慢漂移的柔和雾团 |
| **小雨** | 毛毛雨、小雨、小阵雨 | 51–57, 61, 80 | 稀疏细雨与少量玻璃水珠（基准密度 20%） |
| **中雨** | 中雨、中阵雨、冻雨 | 63, 66, 81 | 中等密度雨幕与水花涟漪 |
| **大雨** | 大雨、强阵雨、强冻雨，或降水量 ≥ 7.5 mm/h | 65, 67, 82 | 密集长雨线、风偏与浓雨雾（基准密度 170%，**不含落雷**） |
| **落雪** | 小雪、中雪、大雪、米雪、阵雪 | 71–77, 85, 86 | 景深雪花、六角结晶、底部积雪光晕 |
| **雷雨** | 雷阵雨、雷暴、冰雹 | 95, 96, 99 | 暴雨 + 随机分叉闪电与全屏闪光（**仅此模式落雷**） |

> 雨量基准说明：滑块「粒子密度」为 100% 时，小雨的表现相当于原先 20% 密度，大雨相当于原先 170% 密度（雨线与玻璃水珠同步缩放）。

---

## 📦 下载可运行程序（推荐）

前往 [Releases](https://github.com/yuhuai-12138/WeatherDesktop/releases/latest) 下载 Windows 64 位 exe：

| 文件 | 说明 |
| --- | --- |
| `WeatherDesktop-1.0.0-Portable.exe` | **免安装单文件版**，双击即可运行，无需安装 Node.js 或任何依赖 |
| `WeatherDesktop-1.0.0-Setup.exe` | 安装版，可自定义安装目录，自动创建桌面与开始菜单快捷方式 |

> 程序未做代码签名，首次运行时 Windows SmartScreen 可能提示「未知发布者」，点击「更多信息 → 仍要运行」即可。

---

## 🚀 从源码运行 / 自行构建

### 环境要求

- Windows 10 / 11
- [Node.js](https://nodejs.org/) 18+（含 npm）

### 源码运行

```bash
git clone ssh://git@ssh.github.com:443/yuhuai-12138/WeatherDesktop.git
cd WeatherDesktop
npm install
npm start
```

也可以直接双击项目根目录的 **`start.bat`**：若尚未安装依赖，它会自动执行 `npm install` 然后启动程序。

> 若本机 `github.com:22` 端口可直连，也可以用 `git@github.com:yuhuai-12138/WeatherDesktop.git`；仓库的 `origin` 已默认指向 `ssh.github.com:443`，以便在 22 端口受限的网络下走 HTTPS 端口的 SSH。

### 构建 exe

```bash
npm run dist
```

使用 electron-builder 生成 `dist/WeatherDesktop-1.0.0-Portable.exe` 与 `dist/WeatherDesktop-1.0.0-Setup.exe`。

---

## 🎛 使用说明

### 控制面板

| 区域 | 功能 |
| --- | --- |
| 顶部工具栏 | 自动定位当前地区、立即刷新天气、收起到托盘 |
| 天气主卡 | 城市、温度、体感、湿度、风速、降水量、降水概率与当前生效的桌面氛围 |
| 桌面效果 | 八选一：自动 / 晴朗 / 小雨 / 中雨 / 大雨 / 落雪 / 雷雨 / 雾气；手动选择仅作预览，切回「自动」即恢复跟随天气 |
| 切换地区 | 输入城市名搜索（支持中文与英文），点击结果切换并保存 |
| 粒子密度 | 0.2× – 2.0×，控制雨滴、雪花与玻璃水珠数量 |
| 风力度 | 0× – 2.2×，控制雨雪的横向飘移角度；自动模式还会叠加实时风速 |
| 整体透明度 | 0.15 – 1.0，降低透明度可让雨雪更含蓄 |
| 环境音效 | Web Audio 实时合成雨声/风声（无外部音频文件），音量与滤波随天气和透明度变化 |
| 覆盖所有显示器 | 多屏环境下将雨幕铺满全部屏幕（默认仅主显示器） |
| 仅桌面显示（实验） | 将粒子窗口嵌入 Windows 桌面 WorkerW 层，只在桌面可见、不覆盖应用窗口；若系统环境不支持会自动回退到悬浮穿透模式 |
| 开机自动启动 | 通过 Windows 登录项设置自启 |

### 托盘与快捷键

- **托盘图标**：显示/隐藏面板、快速切换效果、刷新天气、仅桌面显示、开机自启、退出
- **`Ctrl + Shift + W`**：呼出 / 收起控制面板

---

## ⚙️ 配置与隐私

首次运行后，配置保存在：

```
%APPDATA%\weather-desktop\config.json
```

主要字段：

```json
{
  "location": { "name": "江西 · 南昌市", "lat": 28.6742, "lon": 115.91, "auto": true },
  "mode": "auto",
  "density": 1,
  "wind": 1,
  "opacity": 1,
  "sound": false,
  "allDisplays": false,
  "desktopOnly": false,
  "autoStart": false,
  "panelVisible": true,
  "panelPos": { "x": 1466, "y": 64, "width": 345, "height": 724 }
}
```

**数据来源与隐私**：定位使用 `ip-api.com`，中文城市名解析与实时天气使用 Open-Meteo（无需 API Key）。程序不要求登录、不上传个人文件、不收集遥测数据；仅将所选坐标与界面偏好保存在本机。

---

## 📁 项目结构

```
WeatherDesktop/
├── main.js                  # Electron 主进程：双窗口、鼠标穿透、托盘、天气抓取、配置持久化、WorkerW 嵌入
├── preload.js               # contextBridge 安全桥接
├── package.json             # 项目元信息与启动脚本
├── start.bat                # Windows 一键启动脚本
├── assets/
│   └── icon.png             # 托盘图标
├── renderer/
│   ├── overlay.html         # 全屏透明粒子层
│   ├── particles.js         # Canvas 粒子引擎（雨/雪/雾/闪电/玻璃水珠）
│   ├── panel.html           # 控制面板结构
│   ├── panel.js             # 面板交互、天气展示、Web Audio 环境音
│   └── style.css            # 玻璃拟态样式
└── previews/                # 效果预览图
```

---

## 🛠 技术实现

- **双窗口架构**：`overlayWin` 为全屏透明、无焦点、`alwaysOnTop` 的粒子层，通过 `setIgnoreMouseEvents(true, { forward: true })` 实现鼠标穿透；`panelWin` 为独立可拖动的控制面板，二者通过 IPC 共享配置与天气状态。
- **粒子引擎**：Canvas 2D + `devicePixelRatio` 适配；雨滴/雪花/水珠/雾团均使用离屏预渲染 sprite 以保证性能；基于 `deltaTime` 的时间步长更新，效果切换时粒子数量平滑过渡而非突变。
- **天气映射**：WMO 天气码分类 + 实时降水量决定强度，`weather.intensity` 参与自动模式下的密度加权。
- **仅桌面模式**：通过 PowerShell 调用 `user32.dll` 将叠加窗口 `SetParent` 到 Explorer 的 `WorkerW` 层；失败时自动恢复为悬浮穿透模式。
- **环境音效**：粉红噪声缓冲 + 低通滤波 + 缓慢 LFO 调制，按天气效果映射音量与截止频率。

---

## 🎨 自定义

- **调整各效果密度**：编辑 `renderer/particles.js` 顶部的 `EFFECTS` 表，`rain` / `snow` / `bead` / `fog` 分别对应雨线、雪花、玻璃水珠、雾气系数，`storm: true` 表示开启落雷。
- **调整雨滴/雪花外观**：修改 `spawnDrop()`、`spawnFlake()` 及对应的 `makeSprite()` 预渲染函数。
- **修改面板配色**：编辑 `renderer/style.css` 中的 `:root` 变量与 `.hero.eff-*` 渐变。

修改后重启程序（或按 `Ctrl + Shift + W` 收起面板后从托盘退出再启动）即可生效。

---

## ❓ 常见问题

**Q：为什么没有雨/雪？**
A：默认「自动」模式跟随真实天气。当地天气为晴或多云时不会显示粒子；可在面板中选择「小雨 / 中雨 / 大雨 / 落雪」手动预览。

**Q：自动定位的城市不准确？**
A：IP 定位只能定位到运营商大致区域。点击面板「切换地区」搜索城市，或点击左上角定位图标重新定位。

**Q：全屏游戏时雨会盖在游戏画面上吗？**
A：默认悬浮穿透模式会覆盖在所有窗口之上（但不影响操作）。若希望雨雪只出现在桌面，打开面板中的「仅桌面显示（实验）」。部分全屏独占游戏可能仍会遮住桌面层。

**Q：修改代码后如何生效？**
A：退出托盘中的程序后重新运行 `start.bat`（或 `npm start`）。

---

## 📄 许可

本项目仅供个人学习与桌面美化使用，天气数据由 [Open-Meteo](https://open-meteo.com/) 提供。
