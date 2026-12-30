package main

import (
	"encoding/json"
	"fmt"
	"log"
	"os"
	"os/exec"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

const refreshInterval = 5 * time.Minute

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

	// 窗口就绪信号：前端首帧绘制完成后上报。在此之前保持窗口隐藏，
	// 否则开机时 WebView2 未初始化、透明合成未生效，原生窗口先露出来
	// 就是一层白屏糊在壁纸上。overlay 重建（watchdog heal）时换新通道。
	readyMu        sync.Mutex
	overlayReadyCh chan struct{}
	panelReadyCh   chan struct{}

	// 白屏根治：记录当前 overlay 窗口的创建时间与连续 heal 失败次数。
	// 停电后冷启动 WebView2 可能远超 8 秒才就绪，旧逻辑超时兜底 Show
	// 会把原生白底糊在桌面上且 watchdog 永不修复；现在首帧未就绪绝不
	// Show，由 watchdog 检测"创建了但迟迟无首帧"并按退避间隔重建。
	overlayBornAt  time.Time
	overlayHeals   int
	lastHealAt     time.Time
}

// markOverlayReady / markPanelReady 由前端在首帧绘制完成后调用，
// 解除等待它的 Show 逻辑。重复调用安全（只关闭一次）。
func (c *Core) markOverlayReady() {
	c.readyMu.Lock()
	if ch := c.overlayReadyCh; ch != nil {
		select {
		case <-ch:
		default:
			close(ch)
		}
	}
	c.readyMu.Unlock()
}

func (c *Core) markPanelReady() {
	c.readyMu.Lock()
	if ch := c.panelReadyCh; ch != nil {
		select {
		case <-ch:
		default:
			close(ch)
		}
	}
	c.readyMu.Unlock()
}

// waitReady blocks until the window's first frame is painted or the timeout
// elapses. The timeout is a safety net for a renderer that never comes up
// (e.g. WebView2 runtime broken) — showing late beats showing never.
func waitReady(ch chan struct{}, timeout time.Duration) {
	if ch == nil {
		return
	}
	select {
	case <-ch:
	case <-time.After(timeout):
		log.Printf("[startup] window first-frame signal timed out, showing anyway")
	}
}

// overlayReady reports whether the CURRENT overlay window's frontend has
// painted its first frame. Used by the watchdog to detect a visible window
// whose renderer never painted (white-veil state after a hard power loss).
func (c *Core) overlayReady() bool {
	c.readyMu.Lock()
	ch := c.overlayReadyCh
	c.readyMu.Unlock()
	if ch == nil {
		return false
	}
	select {
	case <-ch:
		return true
	default:
		return false
	}
}

// overlayReadyWithin waits up to timeout for the first frame. It returns
// false on timeout WITHOUT any "show anyway" fallback — a missing weather
// effect is always preferable to a white veil covering the desktop.
func (c *Core) overlayReadyWithin(timeout time.Duration) bool {
	c.readyMu.Lock()
	ch := c.overlayReadyCh
	c.readyMu.Unlock()
	if ch == nil {
		return false
	}
	select {
	case <-ch:
		return true
	case <-time.After(timeout):
		return false
	}
}

// waitForWallpaperEngine waits for Wallpaper Engine's window to exist so its
// wallpaper is being rendered before the overlay is shown and embedded. On a
// fresh boot both apps start concurrently, so this polls until its window
// appears (bounded by max). When launched manually mid-session Wallpaper
// Engine is already running and this returns almost immediately — the old
// unconditional 2.5s sleep was the main cause of slow startups.
func (c *Core) waitForWallpaperEngine(max time.Duration) {
	deadline := time.Now().Add(max)
	for wallpaperEngineExe() == "" && time.Now().Before(deadline) {
		time.Sleep(250 * time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond)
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
	hwnd := c.overlay.NativeWindow()
	setNoActivate(hwnd)
	if want && !c.embeddedInDesktop {
		sw, sh := primaryScreenSize()
		c.overlay.SetBounds(application.Rect{
			X: 0, Y: 0,
			Width:  sw,
			Height: sh,
		})
		c.overlay.SetAlwaysOnTop(false)
		if err := attachToDesktop(hwnd); err != nil {
			log.Printf("[desktopOnly] attach failed: %v", err)
			c.overlay.SetAlwaysOnTop(true)
			c.cfg.set(map[string]any{"desktopOnly": false})
			c.emit("config:updated", toMap(c.cfg.get()))
			c.updateTray()
			refreshDesktop(hwnd)
			return
		}
		c.embeddedInDesktop = true
		// Wake the wallpaper layer after the layer switch, so live wallpapers
		// keep animating without the user having to click the desktop.
		refreshDesktop(hwnd)
	} else if !want && c.embeddedInDesktop {
		_ = detachFromDesktop(hwnd)
		c.embeddedInDesktop = false
		c.overlay.SetBounds(c.overlayBounds())
		c.overlay.SetAlwaysOnTop(true)
		refreshDesktop(hwnd)
	} else if !want {
		c.overlay.SetAlwaysOnTop(true)
	}
}

// resizePanel changes the panel window size (mode switching) while keeping
// its current top-left position, so the panel never jumps across screens.
func (c *Core) resizePanel(width, height int) {
	if c.panel == nil {
		return
	}
	b := c.panel.Bounds()
	c.panel.SetBounds(application.Rect{X: b.X, Y: b.Y, Width: width, Height: height})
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
	if _, ok := patch["panelOnTop"]; ok {
		if c.panel != nil {
			c.panel.SetAlwaysOnTop(cfg.PanelOnTop)
		}
	}
	if _, ok := patch["panelVisible"]; ok {
		show := cfg.PanelVisible
		c.togglePanel(&show)
	}
	if _, ok := patch["mode"]; ok {
		// 手动选择天气时同步给时间桌面，切回「自动」时解除联动
		writeManualEffect(cfg.Mode)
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
			c.mu.Lock()
			last := c.lastWeatherFetch
			state := map[string]any{
				"error": err.Error(), "effect": "clear", "intensity": 0,
				"effectLabel": "未定位", "weatherText": "未定位",
				"lastWeatherFetch": last,
			}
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
	// 把本机同步时间戳一并发给前端，手动刷新与自动刷新都会更新它
	state["lastWeatherFetch"] = c.lastWeatherFetch
	c.mu.Unlock()
	saveWeatherCache(c.cfg, state, c.lastWeatherFetch)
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

// startRefreshLoop keeps weather in sync every 5 minutes, measured from the
// last successful fetch rather than from process startup. Manual refreshes
// reset the countdown too, and a failed fetch or sleep/wake is retried
// promptly instead of waiting a full interval.
func (c *Core) startRefreshLoop() {
	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for range ticker.C {
			c.mu.Lock()
			last := c.lastWeatherFetch
			c.mu.Unlock()
			if last == 0 || time.Since(time.UnixMilli(last)) >= refreshInterval {
				c.doRefreshWeather()
			}
		}
	}()
}

const watchdogInterval = 3 * time.Second

// overlayReadyGrace 是窗口创建后等待前端首帧的宽限期；超过仍无首帧即判定
// 渲染器卡死（停电冷启动后 WebView2 起不来的典型表现），由 watchdog 重建。
const overlayReadyGrace = 20 * time.Second

// healBackoff 返回第 n 次连续无首帧重建之后的退避间隔：5s 起指数增长，
// 封顶 5 分钟。避免 WebView2 彻底坏掉时无限高频重建。
func healBackoff(n int) time.Duration {
	d := 5 * time.Second
	for i := 0; i < n && d < 5*time.Minute; i++ {
		d *= 2
	}
	if d > 5*time.Minute {
		d = 5 * time.Minute
	}
	return d
}

// startWallpaperGuardLoop 兜底 Wallpaper Engine 的开机暂停问题。
// Wallpaper Engine 的 playbackmaximized / playbackfullscreen 策略为 pause：
// 开机自启时多个程序同时拉起，全屏透明覆盖层或自启窗口一旦触发它，壁纸就
// 会停在未渲染/暂停画面，直到用户手动点桌面。它在启动后前 2 分钟每 5 秒
// 请求一次 -control play，之后每 30 秒在桌面为前台时检查一次。
func (c *Core) startWallpaperGuardLoop() {
	go func() {
		start := time.Now()
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		ticks := 0
		for range ticker.C {
			ticks++
			early := time.Since(start) < 2*time.Minute
			if !early && ticks%6 != 0 {
				continue
			}
			if wallpaperEngineExe() == "" {
				continue
			}
			if !early && !isDesktopForeground() {
				continue
			}
			wakeWallpaperEngine()
		}
	}()
}

// startDesktopFocusLoop watches whether the desktop itself is the foreground
// window and broadcasts the change, so the panel can mute the ambience sound
// while the user works inside other applications.
func (c *Core) startDesktopFocusLoop() {
	go func() {
		onDesktop := true
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for range ticker.C {
			v := isDesktopForeground()
			if v != onDesktop {
				onDesktop = v
				log.Printf("[desktop-focus] foreground=%q image=%q -> onDesktop=%v",
					foregroundWindowClass(), windowProcessImage(foregroundWindow()), v)
				c.emit("desktop:focus", v)
			}
		}
	}()
}

// startWatchdog keeps the weather overlay alive. A power loss, an Explorer
// restart, a display change or a crashed WebView2 renderer can destroy the
// native window while the Go process keeps running, which makes every effect
// silently disappear. Wails' Show() recreates the native window when its
// implementation was destroyed, so we can heal in place without a restart.
func (c *Core) startWatchdog() {
	go func() {
		ticker := time.NewTicker(watchdogInterval)
		defer ticker.Stop()
		failures := 0
		hidden := 0
		for range ticker.C {
			c.healPanelIfNeeded()
			if c.overlay == nil {
				continue
			}
			// 白屏根治：首帧未就绪绝不 Show，也不把白屏窗口留在桌面上。
			// 窗口创建超过宽限期仍无 first-frame（渲染器卡死，停电冷启动
			// 后的典型症状）→ 按退避节奏重建，直到渲染器真正画出来为止。
			if c.overlayReady() {
				c.overlayHeals = 0
			} else if time.Since(c.overlayBornAt) > overlayReadyGrace {
				if time.Since(c.lastHealAt) >= healBackoff(c.overlayHeals) {
					log.Printf("[watchdog] overlay has no first-frame after %v, heal #%d",
						time.Since(c.overlayBornAt).Round(time.Second), c.overlayHeals+1)
					c.healOverlay()
				}
				continue
			}
			if !isWindow(c.overlay.NativeWindow()) {
				log.Printf("[watchdog] overlay window lost, recreating")
				if c.healOverlay() {
					log.Printf("[watchdog] overlay restored")
					failures = 0
					hidden = 0
					continue
				}
				failures++
				if failures >= 2 {
					log.Printf("[watchdog] recreation failed, restarting app")
					c.restartApp()
					return
				}
				continue
			}
			if !windowVisible(c.overlay.NativeWindow()) {
				// 宽限期内前端可能还没画完首帧，此时 Show 同样会糊白屏；
				// 未就绪就保持隐藏，等下一轮 tick。
				if !c.overlayReady() {
					continue
				}
				hidden++
				log.Printf("[watchdog] overlay window hidden, showing")
				setNoActivate(c.overlay.NativeWindow())
				c.overlay.Show()
				if c.embeddedInDesktop {
					// Show() on a desktop-layer window can make Wallpaper Engine
					// pause; re-apply no-activate and wake the wallpaper layer.
					setNoActivate(c.overlay.NativeWindow())
					refreshDesktop(c.overlay.NativeWindow())
				}
				if hidden >= 3 {
					// Show() on a stale impl cannot bring it back; rebuild once.
					c.healOverlay()
					hidden = 0
				}
				continue
			}
			failures = 0
			hidden = 0
		}
	}()
}

// healOverlay creates a fresh overlay window when the old one vanished and
// re-applies the current layout and desktop embedding. Calling Show() on the
// stale Wails window is not enough: its impl still points at the dead HWND.
func (c *Core) healOverlay() bool {
	if c.overlay == nil {
		return false
	}
	c.app.Window.Remove(c.overlay.ID())
	c.embeddedInDesktop = false
	// 重建的窗口要重新等首帧就绪，换一个新信号通道；同步刷新创建时间与
	// heal 计数，供 watchdog 的无首帧退避逻辑使用。
	c.readyMu.Lock()
	c.overlayReadyCh = make(chan struct{})
	c.readyMu.Unlock()
	c.overlayHeals++
	c.lastHealAt = time.Now()
	c.overlayBornAt = time.Now()
	c.overlay = newOverlayWindow(c.app, c.overlayBounds())
	go func() {
		// 隐藏状态等待前端首帧，避免重建时的白屏闪烁。超时不再兜底 Show
		//（那正是停电后白纱的来源），保持隐藏交给 watchdog 继续退避重建。
		if !c.overlayReadyWithin(8 * time.Second) {
			log.Printf("[watchdog] healed overlay still has no first-frame, leaving hidden")
			return
		}
		c.overlay.Show()
		setNoActivate(c.overlay.NativeWindow())
		c.applyDesktopOnly()
	}()
	// The new frontend reads GetState() on load; re-emit shortly after so the
	// effect is restored even if the initial event was missed.
	go func() {
		time.Sleep(1200 * time.Millisecond)
		c.emit("config:updated", toMap(c.cfg.get()))
		c.mu.Lock()
		w := c.weather
		c.mu.Unlock()
		if w != nil {
			c.emit("weather:updated", w)
		}
	}()
	return isWindow(c.overlay.NativeWindow())
}

// healPanelIfNeeded restores the control panel when its native window died or
// got hidden unexpectedly while the config still says it should be visible.
func (c *Core) healPanelIfNeeded() {
	if c.panel == nil || !c.cfg.get().PanelVisible {
		return
	}
	if !isWindow(c.panel.NativeWindow()) {
		log.Printf("[watchdog] panel window lost, recreating")
		c.panel.Show()
		return
	}
	if !c.panel.IsVisible() {
		log.Printf("[watchdog] panel unexpectedly hidden, showing")
		c.panel.Show()
	}
}

// restartApp is the last resort when the WebView2 renderer is beyond repair.
// The replacement process waits briefly for this one to release the single
// instance lock before starting up normally.
func (c *Core) restartApp() {
	exe, err := os.Executable()
	if err != nil {
		log.Printf("[watchdog] resolve executable failed: %v", err)
		return
	}
	cmd := exec.Command(exe, "--watchdog-restart", "--parent="+fmt.Sprint(os.Getpid()))
	if err := cmd.Start(); err != nil {
		log.Printf("[watchdog] spawn replacement failed: %v", err)
		return
	}
	go func() { _ = cmd.Wait() }()
	c.app.Quit()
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
	menu.Add("重新载入桌面效果").OnClick(func(_ *application.Context) {
		c.healOverlay()
		c.doRefreshWeather()
	})
	menu.AddCheckbox("仅桌面显示（实验）", cfg.DesktopOnly).OnClick(func(ctx *application.Context) {
		c.setConfig(map[string]any{"desktopOnly": ctx.IsChecked()})
	})
	menu.AddCheckbox("天气卡总在最前", cfg.PanelOnTop).OnClick(func(ctx *application.Context) {
		c.setConfig(map[string]any{"panelOnTop": ctx.IsChecked()})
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
