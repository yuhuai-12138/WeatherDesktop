package main

import (
	"embed"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

//go:embed all:frontend/dist
var assets embed.FS

// cleanStaleAutostart removes leftover Run-key entries that still point at an
// old copy of the app (e.g. a downloaded WeatherDesktop-2.0.x.exe), which made
// an outdated version start on login instead of the current build. Our own
// entry is re-written right after by Autostart.Enable().
func cleanStaleAutostart() {
	self, err := os.Executable()
	if err != nil {
		return
	}
	self = strings.ToLower(self)
	const runKey = `Software\Microsoft\Windows\CurrentVersion\Run`
	k, err := registry.OpenKey(registry.CURRENT_USER, runKey,
		registry.QUERY_VALUE|registry.ENUMERATE_SUB_KEYS|registry.SET_VALUE)
	if err != nil {
		return
	}
	defer k.Close()
	names, err := k.ReadValueNames(-1)
	if err != nil {
		return
	}
	for _, name := range names {
		val, _, err := k.GetStringValue(name)
		if err != nil {
			continue
		}
		// 从命令串里提取 exe 路径：兼容带引号与带参数两种形式
		exe := strings.TrimSpace(val)
		if strings.HasPrefix(exe, "\"") {
			if end := strings.Index(exe[1:], "\""); end >= 0 {
				exe = exe[1 : 1+end]
			}
		} else if i := strings.LastIndex(strings.ToLower(exe), ".exe"); i >= 0 {
			exe = exe[:i+4]
		}
		low := strings.ToLower(exe)
		if low == self || low == "" {
			continue
		}
		base := low
		if i := strings.LastIndexByte(base, '\\'); i >= 0 {
			base = base[i+1:]
		}
		// 匹配 exe 名，或整条命令串（旧 Electron 版的启动器叫 electron.exe，
		// 但命令串里带着旧项目路径 weather-desktop）
		isWeather := strings.Contains(base, "weatherdesktop") ||
			strings.Contains(base, "weather-desktop") ||
			strings.Contains(base, "weather_desktop") ||
			strings.Contains(strings.ToLower(val), "weatherdesktop") ||
			strings.Contains(strings.ToLower(val), "weather-desktop")
		if isWeather {
			if err := k.DeleteValue(name); err == nil {
				log.Printf("[autostart] removed stale entry %q -> %s", name, val)
			}
		}
	}
}

func init() {
	application.RegisterEvent[map[string]any]("config:updated")
	application.RegisterEvent[map[string]any]("weather:updated")
	application.RegisterEvent[bool]("panel:visibility")
	application.RegisterEvent[bool]("desktop:focus")
}

// newOverlayWindow creates the transparent, click-through weather layer. It is
// also used by the watchdog to recreate the layer after Explorer or WebView2
// destroys the native window.
func newOverlayWindow(app *application.App, bounds application.Rect) application.Window {
	return app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:              "overlay",
		Title:             "WeatherDesktop Overlay",
		X:                 bounds.X,
		Y:                 bounds.Y,
		Width:             bounds.Width,
		Height:            bounds.Height,
		Frameless:         true,
		BackgroundType:    application.BackgroundTypeTransparent,
		// 关键：隐藏创建。透明合成要等 WebView2 初始化后才生效，开机时若
		// 立即显示，原生窗口就是一层白屏糊住壁纸。前端首帧画完后上报
		// OverlayReady，才在这里等待信号后 Show。
		Hidden:            true,
		IgnoreMouseEvents: true,
		AlwaysOnTop:       true,
		DisableResize:     true,
		Windows: application.WindowsWindow{
			DisableFramelessWindowDecorations: true,
			HiddenOnTaskbar:                   true,
		},
		URL: "/overlay.html",
	})
}

func waitForParentExit(pid int, timeout time.Duration) {
	if pid <= 0 {
		return
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil || h == 0 {
		return
	}
	defer windows.CloseHandle(h)
	_, _ = windows.WaitForSingleObject(h, uint32(timeout.Milliseconds()))
}

func main() {
	// A watchdog restart waits for the previous instance to fully exit —
	// including releasing the WebView2 user-data folder — before starting up.
	// The old fixed 1s delay raced the predecessor's teardown and the
	// replacement occasionally failed to create its WebView2 environment,
	// which showed up as "one-click restart sometimes never starts".
	restarting := false
	parentPID := 0
	for _, a := range os.Args[1:] {
		if a == "--watchdog-restart" {
			restarting = true
		} else if p, ok := strings.CutPrefix(a, "--parent="); ok {
			if v, err := strconv.Atoi(p); err == nil {
				parentPID = v
			}
		}
	}
	if restarting {
		waitForParentExit(parentPID, 10*time.Second)
		time.Sleep(300 * time.Millisecond)
	}

	store := newConfigStore()
	cfg := store.get()
	// 若上次退出时处于手动天气模式，重启后继续向时间桌面同步该配色
	syncManualEffect(store)
	// 旧版本 exe 残留的自启条目会在登录时把老程序拉起来，先清掉，
	// 再由下面的 Autostart.Enable() 用当前 exe 路径重写
	cleanStaleAutostart()

	core := &Core{cfg: store,
		overlayReadyCh: make(chan struct{}),
		panelReadyCh:   make(chan struct{})}
	// 冷启动断网时先展示上一次成功同步的天气，避免卡片与特效全空
	core.weather, core.lastWeatherFetch = loadWeatherCache(store)
	showPanel := true

	// A watchdog replacement must not be swallowed by the single-instance
	// handshake (the old process may still be shutting down). Regular launches
	// keep the single-instance behaviour that toggles the control panel.
	var singleInstance *application.SingleInstanceOptions
	if !restarting {
		singleInstance = &application.SingleInstanceOptions{
			UniqueID: "com.yuhuai.weatherdesktop",
			OnSecondInstanceLaunch: func(_ application.SecondInstanceData) {
				core.togglePanel(&showPanel)
			},
		}
	}

	app := application.New(application.Options{
		Name:        "WeatherDesktop",
		Description: "根据所在地区实时天气为桌面营造雨雪氛围",
		// Some Windows setups (notably sandboxed / managed environments) kill the
		// WebView2 renderer at startup. The app only loads embedded local assets,
		// so disabling the Chromium sandbox is safe here and avoids a blank window.
		Windows: application.WindowsOptions{
			AdditionalBrowserArgs: []string{
				"--no-sandbox",
				// 环境音靠 Web Audio 合成， WebView2 默认的自动播放策略会在
				// 无用户手势时把 AudioContext 挂起（resume 被静默拒绝），
				// 导致环境音永远无声。桌面氛围程序不是网页，直接解除限制。
				"--autoplay-policy=no-user-gesture-required",
			},
		},
		Services: []application.Service{
			application.NewService(&AppService{core: core}),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		SingleInstance: singleInstance,
	})
	core.app = app

	// ScreenManager is populated after app.Run() starts; use Win32 metrics for
	// the initial bounds, then sync multi-display layout from the main loop.
	screenW, screenH := primaryScreenSize()
	bounds := application.Rect{X: 0, Y: 0, Width: screenW, Height: screenH}

	core.overlay = newOverlayWindow(app, bounds)

	panelW, panelH := 344, 748
	panelX, panelY := screenW-panelW-24, 22
	if cfg.PanelPos != nil && cfg.PanelPos.Width > 0 {
		panelX = max(0, min(cfg.PanelPos.X, screenW-panelW))
		panelY = max(0, min(cfg.PanelPos.Y, screenH-panelH))
	}
	core.panel = app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:           "panel",
		Title:          "天气桌面 · 控制面板",
		X:              panelX,
		Y:              panelY,
		Width:          panelW,
		Height:         panelH,
		Frameless:      true,
		BackgroundType: application.BackgroundTypeTransparent,
		Hidden:         true,
		AlwaysOnTop:    true,
		DisableResize:  true,
		Windows: application.WindowsWindow{
			DisableFramelessWindowDecorations: true,
			HiddenOnTaskbar:                   true,
		},
		URL: "/panel.html",
	})
	core.bindPanelMove()
	// 天气卡总在最前：默认置顶；关闭时退化为普通窗口，只留在桌面上
	if !cfg.PanelOnTop {
		core.panel.SetAlwaysOnTop(false)
	}

	icon, err := assets.ReadFile("frontend/dist/icon.png")
	if err == nil {
		core.tray = app.SystemTray.New().SetIcon(icon)
		core.tray.SetTooltip("天气桌面 · Weather Desktop")
		core.tray.OnClick(func() { core.togglePanel(nil) })
		core.tray.OnDoubleClick(func() { core.togglePanel(nil) })
		core.updateTray()
	}

	if err := app.GlobalShortcut.Register("CmdOrCtrl+Shift+W", func() {
		core.togglePanel(nil)
	}); err != nil {
		log.Printf("[shortcut] register failed: %v", err)
	}

	if cfg.AutoStart {
		if err := app.Autostart.Enable(); err != nil {
			log.Printf("[autostart] enable failed: %v", err)
		}
	}

	core.startRefreshLoop()
	core.startWatchdog()
	core.startDesktopFocusLoop()
	core.startWallpaperGuardLoop()
	core.overlayBornAt = time.Now()
	// 天气刷新不等窗口就绪：立即并行拉取。就绪的前端直接收事件，
	// 未就绪的前端初始化时会通过 GetState 拿到已落库的最新结果
	go func() {
		if core.weather != nil {
			cached := make(map[string]any, len(core.weather)+1)
			for k, v := range core.weather {
				cached[k] = v
			}
			cached["lastWeatherFetch"] = core.lastWeatherFetch
			core.emit("weather:updated", cached)
		}
		core.doRefreshWeather()
	}()
	go func() {
		// Windows are created hidden; show each one only after its frontend
		// reports the first painted frame. 旧版在超时后无条件 Show，停电后
		// 冷启动 WebView2 可能远超 8 秒，结果原生白底糊住壁纸且无人修复。
		// 现在超时不显示：保持隐藏并交给 watchdog 按退避节奏重建，宁可
		// 晚一些有效果，也绝不让白纱蒙住整个桌面。
		overlayShown := false
		if core.overlayReadyWithin(8 * time.Second) {
			// 开机时 Wallpaper Engine 同时自启，等它的壁纸窗口出现并渲染
			// 后再显示覆盖层并嵌入桌面，避免触发暂停策略；手动启动时它
			// 早已在运行，几乎不用等（旧版固定睡 2.5s 是启动慢的主因）。
			core.waitForWallpaperEngine(3 * time.Second)
			core.overlay.Show()
			setNoActivate(core.overlay.NativeWindow())
			overlayShown = true
		} else {
			log.Printf("[startup] overlay first-frame not ready in 8s, leaving hidden for watchdog heal")
		}
		if cfg.PanelVisible {
			waitReady(core.panelReadyCh, 8*time.Second)
			core.panel.Show()
		}
		// 嵌入桌面层放在所有 Show() 之后，避免重新触发 Wallpaper Engine
		// 的全屏暂停策略；未就绪时交给 watchdog 重建后补做。
		if overlayShown {
			core.applyDesktopOnly()
		}
	}()

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
