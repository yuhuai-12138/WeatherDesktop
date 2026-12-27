package main

type AppService struct {
	core *Core
}

func (s *AppService) GetState() map[string]any {
	return s.core.state()
}

func (s *AppService) SetConfig(patch map[string]any) map[string]any {
	return s.core.setConfig(patch)
}

func (s *AppService) HidePanel() {
	show := false
	s.core.togglePanel(&show)
}

func (s *AppService) Quit() {
	s.core.app.Quit()
}

// Restart 一键重启：复用 watchdog 的替换进程机制，跳过单实例握手，
// 常用于天气层首帧未就绪时手动重新拉起，无需重新登录或手动开程序。
func (s *AppService) Restart() {
	s.core.restartApp()
}

// ResizePanel lets the frontend switch the panel between full, collapsed,
// simple (weather card only) and mini-icon layouts without losing position.
func (s *AppService) ResizePanel(width, height int) {
	s.core.resizePanel(width, height)
}

func (s *AppService) RefreshWeather() map[string]any {
	return s.core.doRefreshWeather()
}

func (s *AppService) AutoLocate() (map[string]any, error) {
	return s.core.doAutoLocate()
}

func (s *AppService) SearchCity(query string) ([]map[string]any, error) {
	return searchCity(query)
}

func (s *AppService) SetLocation(loc map[string]any) (map[string]any, error) {
	return s.core.doSetLocation(loc)
}

// OverlayReady / PanelReady 由前端在首帧绘制完成后调用。窗口在此之前
// 保持隐藏，避免开机时 WebView2 未就绪导致原生窗口白屏抢占壁纸。
func (s *AppService) OverlayReady() {
	s.core.markOverlayReady()
}

func (s *AppService) PanelReady() {
	s.core.markPanelReady()
}
