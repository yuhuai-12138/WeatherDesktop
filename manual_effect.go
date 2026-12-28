package main

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"time"
)

// 天气桌面手动选择天气预览模式时，把所选效果写成一个极轻量的单向信号文件；
// 时间桌面读取它来同步卡片配色。时间桌面仍独立获取天气数据，不依赖天气桌面
// 进程或网络；切回「自动」时删除信号，联动随之解除。
type manualEffectSignal struct {
	Effect    string `json:"effect"`
	UpdatedAt int64  `json:"updatedAt"`
}

var manualEffectModes = map[string]bool{
	"clear": true, "cloudy": true, "fog": true,
	"light": true, "moderate": true, "heavy": true, "storm": true,
	"snow-light": true, "snow-moderate": true, "snow-heavy": true,
}

func manualEffectPath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = os.TempDir()
	}
	return filepath.Join(dir, "weather-desktop", "manual-effect.json")
}

// syncManualEffect 按当前配置写入或清除手动联动信号（启动与手动切换时调用）。
func syncManualEffect(cfg *ConfigStore) {
	if cfg == nil {
		return
	}
	writeManualEffect(cfg.get().Mode)
}

func writeManualEffect(mode string) {
	path := manualEffectPath()
	if mode == "" || mode == "auto" || !manualEffectModes[mode] {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			log.Printf("[manual-effect] remove failed: %v", err)
		}
		return
	}
	data, err := json.Marshal(manualEffectSignal{
		Effect:    mode,
		UpdatedAt: time.Now().UnixMilli(),
	})
	if err != nil {
		return
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return
	}
	if err := os.Rename(tmp, path); err != nil {
		log.Printf("[manual-effect] rename failed: %v", err)
	}
}
