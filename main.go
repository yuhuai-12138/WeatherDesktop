package main

import (
	"embed"
	"log"
	"os"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

//go:embed all:frontend/dist
var assets embed.FS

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

func main() {
	// A watchdog restart waits for the previous instance to release the
	// single-instance lock before it starts up normally.
	restarting := false
	for _, a := range os.Args[1:] {
		if a == "--watchdog-restart" {
			restarting = true
		}
	}
	if restarting {
		time.Sleep(1 * time.Second)
	}

	store := newConfigStore()
	cfg := store.get()

	core := &Core{cfg: store}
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
			AdditionalBrowserArgs: []string{"--no-sandbox"},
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
		AlwaysOnTop:    true,
		DisableResize:  true,
		Windows: application.WindowsWindow{
			DisableFramelessWindowDecorations: true,
			HiddenOnTaskbar:                   true,
		},
		URL: "/panel.html",
	})
	core.bindPanelMove()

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
	go func() {
		// Windows are created when app.Run() starts; apply visibility and
		// desktop embedding only after their native handles exist.
		time.Sleep(400 * time.Millisecond)
		core.overlay.Show()
		setNoActivate(core.overlay.NativeWindow())
		if cfg.PanelVisible {
			core.panel.Show()
		} else {
			core.panel.Hide()
		}
		// A WebView2 impl may not be ready at 400ms; a second Show() avoids the
		// startup race where the overlay exists but stays hidden. Keep every
		// Show() before desktop embedding so nothing re-triggers Wallpaper
		// Engine's full-screen pause after refreshDesktop() wakes it.
		time.Sleep(900 * time.Millisecond)
		core.overlay.Show()
		setNoActivate(core.overlay.NativeWindow())
		core.applyDesktopOnly()
		core.doRefreshWeather()
	}()

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
