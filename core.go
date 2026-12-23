package main

import (
	"encoding/json"
	"log"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

const refreshInterval = 10 * time.Minute

type Core struct {
	mu                sync.Mutex
	app               *application.App
	cfg               *ConfigStore
	overlay           application.Window
	panel             application.Window
	tray              *application.SystemTray
	weather           map[string]any
	lastWeatherFetch  int64
	embeddedInDesktop bool
}

func toMap(v any) map[string]any {
	raw, err := json.Marshal(v)
	if err != nil {
		return map[string]any{}
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return map[string]any{}
	}
	return out
}

func (c *Core) emit(name string, payload any) {
	c.app.Event.Emit(name, payload)
}

func (c *Core) state() map[string]any {
	cfg := c.cfg.get()
	c.mu.Lock()
	w := c.weather
	last := c.lastWeatherFetch
	c.mu.Unlock()
	return map[string]any{
		"config":           toMap(cfg),
		"weather":          w,
		"lastWeatherFetch": last,
	}
}

func (c *Core) overlayBounds() application.Rect {
	cfg := c.cfg.get()
	screens := c.app.Screen.GetAll()
	if !cfg.AllDisplays || len(screens) < 2 {
		sw, sh := primaryScreenSize()
		return application.Rect{
			X: 0, Y: 0,
			Width:  sw,
			Height: sh,
		}
	}
	minX, minY := screens[0].X, screens[0].Y
	maxX, maxY := screens[0].X+screens[0].Size.Width, screens[0].Y+screens[0].Size.Height
	for _, s := range screens[1:] {
		if s.X < minX {
			minX = s.X
		}
		if s.Y < minY {
			minY = s.Y
		}
		if s.X+s.Size.Width > maxX {
			maxX = s.X + s.Size.Width
		}
		if s.Y+s.Size.Height > maxY {
			maxY = s.Y + s.Size.Height
		}
	}
	return application.Rect{X: minX, Y: minY, Width: maxX - minX, Height: maxY - minY}
}

func (c *Core) applyDesktopOnly() {
	if c.overlay == nil {
		return
	}
	want := c.cfg.get().DesktopOnly
	if want && !c.embeddedInDesktop {
		sw, sh := primaryScreenSize()
		c.overlay.SetBounds(application.Rect{
			X: 0, Y: 0,
			Width:  sw,
			Height: sh,
		})
		c.overlay.SetAlwaysOnTop(false)
		if err := attachToDesktop(c.overlay.NativeWindow()); err != nil {
			log.Printf("[desktopOnly] attach failed: %v", err)
			c.overlay.SetAlwaysOnTop(true)
			c.cfg.set(map[string]any{"desktopOnly": false})
			c.emit("config:updated", toMap(c.cfg.get()))
			c.updateTray()
			return
		}
		c.embeddedInDesktop = true
	} else if !want && c.embeddedInDesktop {
		_ = detachFromDesktop(c.overlay.NativeWindow())
		c.embeddedInDesktop = false
		c.overlay.SetBounds(c.overlayBounds())
		c.overlay.SetAlwaysOnTop(true)
	} else if !want {
		c.overlay.SetAlwaysOnTop(true)
	}
}

func (c *Core) togglePanel(force *bool) {
	if c.panel == nil {
		return
	}
	show := !c.panel.IsVisible()
	if force != nil {
		show = *force
	}
	if show {
		c.panel.Show()
	} else {
		c.panel.Hide()
	}
	c.cfg.set(map[string]any{"panelVisible": show})
	c.emit("panel:visibility", show)
	c.updateTray()
}

func (c *Core) setConfig(patch map[string]any) map[string]any {
	cfg := c.cfg.set(patch)
	if v, ok := patch["autoStart"]; ok {
		enable, _ := v.(bool)
		if enable {
			if err := c.app.Autostart.Enable(); err != nil {
				log.Printf("[autostart] enable failed: %v", err)
			}
		} else {
			if err := c.app.Autostart.Disable(); err != nil {
				log.Printf("[autostart] disable failed: %v", err)
			}
		}
	}
	if _, ok := patch["allDisplays"]; ok {
		if !cfg.DesktopOnly && c.overlay != nil {
			c.overlay.SetBounds(c.overlayBounds())
		}
	}
	if _, ok := patch["desktopOnly"]; ok {
		c.applyDesktopOnly()
	}
	if _, ok := patch["panelVisible"]; ok {
		show := cfg.PanelVisible
		c.togglePanel(&show)
	}
	c.emit("config:updated", toMap(cfg))
	c.updateTray()
	return toMap(cfg)
}

func (c *Core) doRefreshWeather() map[string]any {
	cfg := c.cfg.get()
	loc := cfg.Location
	if loc == nil {
		found, err := autoLocate()
		if err != nil {
			state := map[string]any{
				"error": err.Error(), "effect": "clear", "intensity": 0,
				"effectLabel": "未定位", "weatherText": "未定位",
			}
			c.mu.Lock()
			c.weather = state
			c.mu.Unlock()
			c.emit("weather:updated", state)
			return state
		}
		loc = &found
		c.cfg.set(map[string]any{"location": toMap(found)})
	}
	c.mu.Lock()
	prev := c.weather
	c.mu.Unlock()
	state, err := refreshWeather(*loc, prev)
	if err != nil {
		state = map[string]any{"error": err.Error(), "effect": "clear", "effectLabel": "无效果", "weatherText": "天气获取失败"}
	}
	c.mu.Lock()
	c.weather = state
	if state["error"] == nil {
		c.lastWeatherFetch = time.Now().UnixMilli()
	}
	c.mu.Unlock()
	c.emit("weather:updated", state)
	c.updateTray()
	return state
}

func (c *Core) doAutoLocate() (map[string]any, error) {
	loc, err := autoLocate()
	if err != nil {
		return nil, err
	}
	c.cfg.set(map[string]any{"location": toMap(loc)})
	w := c.doRefreshWeather()
	c.updateTray()
	return w, nil
}

func (c *Core) doSetLocation(loc map[string]any) (map[string]any, error) {
	display := ""
	if d, ok := loc["display"].(string); ok {
		display = d
	}
	if display == "" {
		if n, ok := loc["name"].(string); ok {
			display = n
		}
	}
	admin1, _ := loc["admin1"].(string)
	country, _ := loc["country"].(string)
	lat, _ := loc["lat"].(float64)
	lon, _ := loc["lon"].(float64)
	selected := Location{
		Name: display, Lat: lat, Lon: lon,
		Admin1: admin1, Country: country, Auto: false,
	}
	c.cfg.set(map[string]any{"location": toMap(selected)})
	w := c.doRefreshWeather()
	c.updateTray()
	return w, nil
}

func (c *Core) startRefreshLoop() {
	go func() {
		ticker := time.NewTicker(refreshInterval)
		defer ticker.Stop()
		for range ticker.C {
			c.doRefreshWeather()
		}
	}()
}

func (c *Core) bindPanelMove() {
	if c.panel == nil {
		return
	}
	c.panel.OnWindowEvent(events.Common.WindowDidMove, func(e *application.WindowEvent) {
		b := c.panel.Bounds()
		c.cfg.set(map[string]any{"panelPos": toMap(b)})
	})
}

func (c *Core) updateTray() {
	if c.tray == nil {
		return
	}
	cfg := c.cfg.get()
	c.mu.Lock()
	w := c.weather
	c.mu.Unlock()

	title := "天气桌面 · 正在定位…"
	if w != nil {
		locName := "当前位置"
		if l, ok := w["location"].(map[string]any); ok {
			if n, ok := l["name"].(string); ok && n != "" {
				locName = n
			}
		}
		weatherText, _ := w["weatherText"].(string)
		if temp, ok := w["temperature"].(float64); ok {
			title = locName + " · " + weatherText + " " + formatTemp(temp) + "°C"
		} else {
			title = locName + " · " + weatherText
		}
	}
	c.tray.SetTooltip(title)

	menu := application.NewMenu()
	item := menu.Add(title)
	item.SetEnabled(false)
	show := c.panel != nil && c.panel.IsVisible()
	if show {
		menu.Add("隐藏控制面板").OnClick(func(_ *application.Context) { c.togglePanel(nil) })
	} else {
		menu.Add("显示控制面板").OnClick(func(_ *application.Context) { c.togglePanel(nil) })
	}
	menu.AddSeparator()

	effects := [][2]string{
		{"auto", "自动跟随天气"},
		{"clear", "晴朗"}, {"cloudy", "多云"}, {"fog", "雾气"},
		{"light", "小雨"}, {"moderate", "中雨"}, {"heavy", "大雨"}, {"storm", "雷雨"},
		{"snow-light", "小雪"}, {"snow-moderate", "中雪"}, {"snow-heavy", "大雪"},
	}
	sub := menu.AddSubmenu("桌面效果")
	for _, e := range effects {
		label := "   " + e[1]
		if cfg.Mode == e[0] {
			label = "● " + e[1]
		}
		mode := e[0]
		sub.Add(label).OnClick(func(_ *application.Context) { c.setConfig(map[string]any{"mode": mode}) })
	}
	menu.AddSeparator()
	menu.Add("立即刷新天气").OnClick(func(_ *application.Context) { c.doRefreshWeather() })
	menu.AddCheckbox("仅桌面显示（实验）", cfg.DesktopOnly).OnClick(func(ctx *application.Context) {
		c.setConfig(map[string]any{"desktopOnly": ctx.IsChecked()})
	})
	menu.AddCheckbox("开机自动启动", cfg.AutoStart).OnClick(func(ctx *application.Context) {
		c.setConfig(map[string]any{"autoStart": ctx.IsChecked()})
	})
	menu.AddSeparator()
	menu.Add("退出").OnClick(func(_ *application.Context) { c.app.Quit() })
	c.tray.SetMenu(menu)
}

func formatTemp(t float64) string {
	if t >= 0 {
		return itoa(int(t + 0.5))
	}
	return "-" + itoa(int(-t+0.5))
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [12]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
