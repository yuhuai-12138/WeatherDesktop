package main

import (
	"embed"
	"log"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

//go:embed all:frontend/dist
var assets embed.FS

func init() {
	application.RegisterEvent[map[string]any]("config:updated")
	application.RegisterEvent[map[string]any]("weather:updated")
	application.RegisterEvent[bool]("panel:visibility")
}

func main() {
	store := newConfigStore()
	cfg := store.get()

	core := &Core{cfg: store}
	showPanel := true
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
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: "com.yuhuai.weatherdesktop",
			OnSecondInstanceLaunch: func(_ application.SecondInstanceData) {
				core.togglePanel(&showPanel)
			},
		},
	})
	core.app = app

	// ScreenManager is populated after app.Run() starts; use Win32 metrics for
	// the initial bounds, then sync multi-display layout from the main loop.
	screenW, screenH := primaryScreenSize()
	bounds := application.Rect{X: 0, Y: 0, Width: screenW, Height: screenH}

	core.overlay = app.Window.NewWithOptions(application.WebviewWindowOptions{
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
	go func() {
		// Windows are created when app.Run() starts; apply visibility and
		// desktop embedding only after their native handles exist.
		time.Sleep(400 * time.Millisecond)
		core.overlay.Show()
		if cfg.PanelVisible {
			core.panel.Show()
		} else {
			core.panel.Hide()
		}
		core.applyDesktopOnly()
		core.doRefreshWeather()
	}()

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
