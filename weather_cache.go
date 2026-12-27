package main

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"time"
)

// 天气快照缓存：开机断网或接口临时不可用时，先用上一次成功同步的
// 天气数据填充卡片与桌面特效，避免冷启动时温度、天气、特效全部空白。
type weatherCache struct {
	State      map[string]any `json:"state"`
	LastFetch  int64          `json:"lastFetch"`
	LocationID string         `json:"locationId"`
}

func weatherCachePath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = os.TempDir()
	}
	return filepath.Join(dir, "weather-desktop", "weather-cache.json")
}

func locationKey(loc *Location) string {
	if loc == nil {
		return ""
	}
	return loc.Name
}

func loadWeatherCache(cfg *ConfigStore) (map[string]any, int64) {
	raw, err := os.ReadFile(weatherCachePath())
	if err != nil {
		return nil, 0
	}
	var c weatherCache
	if err := json.Unmarshal(raw, &c); err != nil || len(c.State) == 0 {
		return nil, 0
	}
	// 缓存超过 24 小时就不再当作有效天气展示，避免长期离线显示过期数据
	if c.LastFetch > 0 && time.Since(time.UnixMilli(c.LastFetch)) > 24*time.Hour {
		return nil, 0
	}
	// 用户手动切换过城市时，不用旧城市的缓存兜底
	if cfg != nil && c.LocationID != "" && locationKey(cfg.get().Location) != c.LocationID {
		return nil, 0
	}
	c.State["error"] = nil
	c.State["offline"] = true
	return c.State, c.LastFetch
}

func saveWeatherCache(cfg *ConfigStore, state map[string]any, lastFetch int64) {
	if state == nil || state["error"] != nil || lastFetch <= 0 {
		return
	}
	var locID string
	if cfg != nil {
		locID = locationKey(cfg.get().Location)
	}
	data, err := json.Marshal(weatherCache{
		State:      state,
		LastFetch:  lastFetch,
		LocationID: locID,
	})
	if err != nil {
		return
	}
	path := weatherCachePath()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return
	}
	if err := os.Rename(tmp, path); err != nil {
		log.Printf("[weather-cache] rename failed: %v", err)
	}
}
