package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
)

type Location struct {
	Name    string  `json:"name"`
	Lat     float64 `json:"lat"`
	Lon     float64 `json:"lon"`
	Admin1  string  `json:"admin1,omitempty"`
	Country string  `json:"country,omitempty"`
	Auto    bool    `json:"auto,omitempty"`
}

type PanelPos struct {
	X      int `json:"x"`
	Y      int `json:"y"`
	Width  int `json:"width"`
	Height int `json:"height"`
}

type Config struct {
	Location      *Location `json:"location"`
	Mode          string    `json:"mode"`
	Density       float64   `json:"density"`
	Wind          float64   `json:"wind"`
	Opacity       float64   `json:"opacity"`
	PanelOpacity  float64   `json:"panelOpacity"`
	Halo          bool      `json:"halo"`
	HaloCorner    string    `json:"haloCorner"`
	Sound         bool      `json:"sound"`
	Volume        float64   `json:"volume"`
	DesktopOnly   bool      `json:"desktopOnly"`
	AllDisplays   bool      `json:"allDisplays"`
	AutoStart     bool      `json:"autoStart"`
	PanelVisible  bool      `json:"panelVisible"`
	PanelOnTop    bool      `json:"panelOnTop"`
	PanelPos      *PanelPos `json:"panelPos"`
}

func defaultConfig() Config {
	return Config{
		Mode:          "auto",
		Density:       1.0,
		Wind:          1.0,
		Opacity:       1.0,
		PanelOpacity:  1.0,
		Volume:        0.8,
		Halo:          true,
		PanelOnTop:    true,
		HaloCorner:    "left",
		PanelVisible:  true,
	}
}

// ConfigStore keeps the same JSON file as the Electron version so existing
// user settings carry over seamlessly.
type ConfigStore struct {
	mu   sync.Mutex
	path string
	data Config
}

func newConfigStore() *ConfigStore {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = os.TempDir()
	}
	s := &ConfigStore{
		path: filepath.Join(dir, "weather-desktop", "config.json"),
		data: defaultConfig(),
	}
	s.load()
	return s
}

func (s *ConfigStore) load() {
	raw, err := os.ReadFile(s.path)
	if err != nil {
		return
	}
	var cfg Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return
	}
	def := defaultConfig()
	if cfg.Mode == "" {
		cfg.Mode = def.Mode
	}
	if cfg.Density == 0 {
		cfg.Density = def.Density
	}
	if cfg.Wind == 0 {
		cfg.Wind = def.Wind
	}
	if cfg.Opacity == 0 {
		cfg.Opacity = def.Opacity
	}
	if cfg.PanelOpacity == 0 {
		cfg.PanelOpacity = def.PanelOpacity
	}
	// 布尔 / 字符串新字段：只有配置里显式写过才用配置值，否则给默认值
	// （避免旧配置文件升级后 bool 零值把光晕默认关掉）；旧版 tyndall / tyndallCorner 平滑迁移。
	var keys map[string]json.RawMessage
	_ = json.Unmarshal(raw, &keys)
	// 音量：0 是合法值（静音），所以只在配置里没写过这个键时才用默认值
	if _, ok := keys["volume"]; !ok {
		cfg.Volume = def.Volume
	}
	if _, ok := keys["halo"]; !ok {
		if legacy, ok := keys["tyndall"]; ok {
			_ = json.Unmarshal(legacy, &cfg.Halo)
		} else {
			cfg.Halo = def.Halo
		}
	}
	if _, ok := keys["haloCorner"]; !ok {
		if legacy, ok := keys["tyndallCorner"]; ok {
			_ = json.Unmarshal(legacy, &cfg.HaloCorner)
		} else {
			cfg.HaloCorner = def.HaloCorner
		}
	}
	if cfg.HaloCorner != "right" {
		cfg.HaloCorner = "left"
	}
	// panelOnTop（天气卡总在最前）：旧配置没写过这个键时保持默认开启，
	// 避免 bool 零值把已有用户的置顶行为悄悄关掉。
	if _, ok := keys["panelOnTop"]; !ok {
		cfg.PanelOnTop = def.PanelOnTop
	}
	s.data = cfg
}

func (s *ConfigStore) get() Config {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data
}

func (s *ConfigStore) set(patch map[string]any) Config {
	s.mu.Lock()
	defer s.mu.Unlock()
	raw, err := json.Marshal(s.data)
	if err == nil {
		var m map[string]any
		if json.Unmarshal(raw, &m) == nil {
			for k, v := range patch {
				if v == nil {
					delete(m, k)
				} else {
					m[k] = v
				}
			}
			if merged, err := json.Marshal(m); err == nil {
				var cfg Config
				if json.Unmarshal(merged, &cfg) == nil {
					s.data = cfg
				}
			}
		}
	}
	_ = s.saveLocked()
	return s.data
}

func (s *ConfigStore) saveLocked() error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.path, raw, 0o644)
}

func (s *ConfigStore) save() {
	s.mu.Lock()
	defer s.mu.Unlock()
	_ = s.saveLocked()
}
