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
