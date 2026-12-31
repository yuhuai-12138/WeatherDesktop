package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

var httpClient = &http.Client{Timeout: 12 * time.Second}

// directClient 完全不走系统代理的直连客户端。用户环境变量里设置了本地
// 代理（如 Clash）时，Go 默认会强制继承 HTTP_PROXY/HTTPS_PROXY；实测该
// 代理对 open-meteo 的 TLS 握手几乎必然超时，而直连稳定秒回。fetchJSONWith
// 遇到传输层失败时用这个客户端直连重试一次，两种网络环境都能工作。
var directClient = &http.Client{
	Timeout: 12 * time.Second,
	Transport: &http.Transport{
		Proxy:                 nil,
		TLSHandshakeTimeout:   10 * time.Second,
		IdleConnTimeout:       90 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	},
}

// ipClient 强制走 IPv4 查询 IP 归属地：国内移动 / 联通的 IPv6 出口常被统一
// 归到北京骨干网，而同一网络的 IPv4 出口能定位到真实城市（实测可相差上千公里）。
var ipClient = &http.Client{
	Timeout: 12 * time.Second,
	Transport: &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext(ctx, "tcp4", addr)
		},
	},
}

func fetchJSON(target string, out any) error {
	return fetchJSONWith(httpClient, target, out)
}

func fetchJSONWith(client *http.Client, target string, out any) error {
	err := fetchJSONOnce(client, target, out)
	// 传输层失败且当前走的是默认（可能带代理的）客户端时，直连重试一次：
	// 本地代理软件未运行 / 节点对目标域名 TLS 握手异常时，直连往往能成功。
	if err != nil && client != directClient && client != ipClient {
		if retryErr := fetchJSONOnce(directClient, target, out); retryErr == nil {
			log.Printf("[weather] proxy request failed (%v), direct retry succeeded", err)
			return nil
		} else {
			// 两条路都失败：返回合并诊断，用户能同时看到代理与直连的失败原因
			return fmt.Errorf("%w；直连重试也失败: %w", err, retryErr)
		}
	}
	return err
}

func fetchJSONOnce(client *http.Client, target string, out any) error {
	req, err := http.NewRequest(http.MethodGet, target, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "WeatherDesktop/1.0")
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		// 剥掉 *url.Error 外壳，否则错误信息带完整 URL（含全部请求参数），
		// 会被 toast 原样显示成一大段英文参数串
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return err
	}
	return json.Unmarshal(body, out)
}

var wmoText = map[int]string{
	0: "晴", 1: "大部晴朗", 2: "多云", 3: "阴",
	45: "雾", 48: "雾凇",
	51: "毛毛雨", 53: "小毛雨", 55: "浓毛雨",
	56: "冻毛毛雨", 57: "强冻毛毛雨",
	61: "小雨", 63: "中雨", 65: "大雨",
	66: "冻雨", 67: "强冻雨",
	71: "小雪", 73: "中雪", 75: "大雪", 77: "米雪",
	80: "小阵雨", 81: "中阵雨", 82: "强阵雨",
	85: "小阵雪", 86: "强阵雪",
	95: "雷阵雨", 96: "雷阵雨伴冰雹", 99: "强雷暴伴冰雹",
}

var effectLabel = map[string]string{
	"clear": "晴朗", "cloudy": "多云", "fog": "雾气", "light": "小雨", "moderate": "中雨",
	"heavy": "大雨", "storm": "雷雨",
	"snow-light": "小雪", "snow-moderate": "中雪", "snow-heavy": "大雪",
	"snow": "中雪", // 兼容旧配置中的「落雪」
}

func num(v any) float64 {
	if f, ok := v.(float64); ok {
		return f
	}
	return 0
}

func str(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func containsInt(list []int, v int) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// isHaze 判断「霾」，与手机天气 App 的显示习惯保持一致：
// 只有能见度真正变差时才显示霾——PM2.5 再高，只要天空通透
// （能见度 ≥ 3km）就按阴天 / 多云正常显示，否则重度污染的晴天
// 也会被误报成雾霾；湿度高时的低能见度是雾，交给 WMO 雾码处理。
func isHaze(current map[string]any) (bool, float64) {
	visibility := num(current["visibility"])
	humidity := num(current["relative_humidity_2m"])
	aqi := num(current["us_aqi"])
	if visibility <= 0 {
		return false, 0
	}
	switch {
	case visibility < 1000 && humidity >= 85:
		// 高湿 + 极低能见度是雾，不是霾
		return false, 0
	case visibility < 3000 && humidity < 85:
		return true, math.Min(0.9, 0.65+(3000-visibility)/4000)
	case aqi >= 200 && visibility < 5000 && humidity < 85:
		// 重度污染且能见度明显受影响时也按霾显示
		return true, 0.8
	}
	return false, 0
}

func mapWeatherToEffect(current map[string]any) map[string]any {
	code := int(num(current["weather_code"]))
	precip := num(current["precipitation"])
	effect := "clear"
	intensity := 0.0

	switch {
	case containsInt([]int{95, 96, 99}, code):
		effect, intensity = "storm", 1
	case containsInt([]int{71, 73, 75, 77, 85, 86}, code):
		// 三级雪：WMO 代码为主，结合实时降雪量（cm/h）升级
		snowfall := num(current["snowfall"])
		switch {
		case code == 75 || code == 86 || snowfall >= 2.5:
			effect, intensity = "snow-heavy", 1
		case code == 73 || snowfall >= 0.8:
			effect, intensity = "snow-moderate", 0.78
		default:
			effect, intensity = "snow-light", 0.58
		}
	case containsInt([]int{51, 53, 55, 56, 57}, code):
		effect = "light"
		idx := []int{51, 53, 55, 56, 57}
		for i, c := range idx {
			if c == code {
				intensity = 0.32 + float64(i%3)*0.1
				break
			}
		}
	case containsInt([]int{61, 63, 65, 66, 67, 80, 81, 82}, code):
		fallback := 1.2
		if containsInt([]int{65, 82, 67}, code) {
			fallback = 10
		} else if containsInt([]int{63, 81, 66}, code) {
			fallback = 4
		}
		mmh := precip
		if mmh <= 0 {
			mmh = fallback
		}
		if mmh >= 7.5 || containsInt([]int{65, 82, 67}, code) {
			effect = "heavy"
		} else if mmh >= 2.5 || containsInt([]int{63, 81, 66}, code) {
			effect = "moderate"
		} else {
			effect = "light"
		}
		intensity = math.Min(1, math.Max(0.35, mmh/9))
	case containsInt([]int{2, 3}, code):
		// 多云 / 阴：介于晴朗与雾气之间，配合角落光晕被云层偶尔遮住的效果
		effect, intensity = "cloudy", 0.5
	case containsInt([]int{45, 48}, code):
		effect, intensity = "fog", 0.65
	}

	// 非降水天气下，颗粒物超标即识别为雾霾（优先于阴/多云，不影响雨雪）
	haze, hazeIntensity := false, 0.0
	if effect == "clear" || effect == "cloudy" || effect == "fog" {
		haze, hazeIntensity = isHaze(current)
		if haze {
			effect, intensity = "fog", math.Max(intensity, hazeIntensity)
		}
	}

	text, ok := wmoText[code]
	if !ok {
		text = "未知天气"
	}
	label := effectLabel[effect]
	if haze {
		text = "雾霾"
		label = "雾霾"
	}
	return map[string]any{
		"effect":      effect,
		"intensity":   intensity,
		"effectLabel": label,
		"weatherText": text,
		"code":        code,
	}
}

func hasCJK(s string) bool {
	for _, r := range s {
		if r >= 0x4e00 && r <= 0x9fff {
			return true
		}
	}
	return false
}

// ipFix 统一不同 IP 定位服务的字段差异
type ipFix struct {
	lat, lon     float64
	region, city string
	country      string
	org          string
}

// ipwho.is 在国内移动 IPv4 出口上能解析到真实地级市，作为首选定位源；
// 必须通过 ipClient 走 IPv4，避免 IPv6 骨干出口被误判成北京。
func locateIPWhoIs() (ipFix, error) {
	var d map[string]any
	if err := fetchJSONWith(ipClient, "https://ipwho.is/", &d); err != nil {
		return ipFix{}, err
	}
	if ok, _ := d["success"].(bool); !ok {
		return ipFix{}, errors.New("ipwho.is 定位失败")
	}
	var org string
	if conn, ok := d["connection"].(map[string]any); ok {
		org = str(conn["org"])
	}
	fix := ipFix{
		lat: num(d["latitude"]), lon: num(d["longitude"]),
		region: str(d["region"]), city: str(d["city"]),
		country: str(d["country"]), org: org,
	}
	if fix.country == "China" || str(d["country_code"]) == "CN" {
		fix.country = "中国"
	}
	return fix, nil
}

// locateIPInfo 是第二个 IPv4 定位源，用于与 ipwho.is 交叉核对，
// 防止单一 IP 库把运营商出口统一归到北京。
func locateIPInfo() (ipFix, error) {
	var d map[string]any
	if err := fetchJSONWith(ipClient, "https://ipinfo.io/json", &d); err != nil {
		return ipFix{}, err
	}
	parts := strings.Split(str(d["loc"]), ",")
	if len(parts) != 2 {
		return ipFix{}, errors.New("ipinfo.io 未返回坐标")
	}
	lat, err1 := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
	lon, err2 := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
	if err1 != nil || err2 != nil || (lat == 0 && lon == 0) {
		return ipFix{}, errors.New("ipinfo.io 坐标无效")
	}
	country := str(d["country"])
	if country == "CN" || country == "China" {
		country = "中国"
	}
	return ipFix{
		lat: lat, lon: lon,
		region: str(d["region"]), city: str(d["city"]),
		country: country, org: str(d["org"]),
	}, nil
}

// locateFreeIPAPI 是 HTTPS 兜底定位源（同样强制 IPv4）。ip-api.com 免费版
// 不支持 HTTPS（明文请求会暴露用户出口 IP，返回坐标也可被篡改），不再使用。
// 该库对国内移动出口的省级归属偶有偏差，因此仅在前两源都不可用时启用。
func locateFreeIPAPI() (ipFix, error) {
	var d map[string]any
	if err := fetchJSONWith(ipClient, "https://freeipapi.com/api/json", &d); err != nil {
		return ipFix{}, err
	}
	fix := ipFix{
		lat: num(d["latitude"]), lon: num(d["longitude"]),
		region: str(d["regionName"]), city: str(d["cityName"]),
		country: str(d["countryName"]),
	}
	if fix.country == "China" || str(d["countryCode"]) == "CN" {
		fix.country = "中国"
	}
	if fix.lat == 0 && fix.lon == 0 {
		return ipFix{}, errors.New("freeipapi.com 未返回坐标")
	}
	return fix, nil
}

// isBackboneBeijing 识别「基础电信运营商骨干出口被统一算到北京」这类典型误判
func isBackboneBeijing(f ipFix) bool {
	if !strings.Contains(f.city, "Beijing") && !strings.Contains(f.city, "北京") {
		return false
	}
	org := strings.ToLower(f.org)
	return strings.Contains(org, "china mobile") || strings.Contains(org, "china unicom") || strings.Contains(org, "china telecom")
}

// pickIPFix 对多源 IP 定位结果做一致性校验：距离接近即互相印证；
// 明显冲突时排除运营商北京骨干网误判，否则采信首选源。
func pickIPFix(list []ipFix) ipFix {
	if len(list) == 1 {
		return list[0]
	}
	a, b := list[0], list[1]
	if math.Hypot(a.lat-b.lat, a.lon-b.lon) < 1.5 {
		return a
	}
	if isBackboneBeijing(a) && !isBackboneBeijing(b) {
		return b
	}
	return a
}

// reverseDistrict 用原始 IP 坐标逆地理编码到「区 / 县」一级。
// BigDataCloud 的 client 接口无需 API Key，返回中文 administrative 层级；
// 中国市辖区 / 县的 adminLevel 为 6，比 locality 字段更稳定（后者偶尔到街道）。
// reverseChineseCity 在 IP 源只返回英文地名且 Open-Meteo 地理编码未命中时，
// 用坐标补全中文「省 · 市」名称，避免面板显示 Jiangxi Sheng · Nanchang。
func reverseChineseCity(lat, lon float64) string {
	u := fmt.Sprintf("https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=%v&longitude=%v&localityLanguage=zh", lat, lon)
	var d map[string]any
	if err := fetchJSON(u, &d); err != nil {
		return ""
	}
	prov, city := str(d["principalSubdivision"]), str(d["city"])
	if !hasCJK(city) {
		city = str(d["locality"])
	}
	parts := nonEmpty(prov, city)
	name := strings.Join(parts, " · ")
	if !hasCJK(name) {
		return ""
	}
	return name
}

func reverseDistrict(lat, lon float64) string {
	u := fmt.Sprintf("https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=%v&longitude=%v&localityLanguage=zh", lat, lon)
	var d map[string]any
	if err := fetchJSON(u, &d); err != nil {
		return ""
	}
	info, _ := d["localityInfo"].(map[string]any)
	admin, _ := info["administrative"].([]any)
	for _, item := range admin {
		r, ok := item.(map[string]any)
		if !ok {
			continue
		}
		if int(num(r["adminLevel"])) == 6 {
			if name := str(r["name"]); hasCJK(name) {
				return name
			}
		}
	}
	locality := str(d["locality"])
	if !hasCJK(locality) {
		return ""
	}
	// 街道 / 乡镇不算区级，避免显示过细的地址
	if strings.HasSuffix(locality, "街道") || strings.HasSuffix(locality, "镇") || strings.HasSuffix(locality, "乡") {
		return ""
	}
	return locality
}

func autoLocate() (Location, error) {
	// 并行查询两个 IPv4 定位源做交叉核对，任一成功即可继续
	results := make([]struct {
		fix ipFix
		err error
	}, 2)
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		results[0].fix, results[0].err = locateIPWhoIs()
	}()
	go func() {
		defer wg.Done()
		results[1].fix, results[1].err = locateIPInfo()
	}()
	wg.Wait()

	var fixes []ipFix
	var errs []string
	for _, r := range results {
		if r.err != nil {
			errs = append(errs, r.err.Error())
			continue
		}
		if r.fix.lat == 0 || r.fix.lon == 0 {
			errs = append(errs, "定位服务未返回坐标")
			continue
		}
		fixes = append(fixes, r.fix)
	}
	if len(fixes) == 0 {
		if f, err := locateFreeIPAPI(); err == nil && f.lat != 0 && f.lon != 0 {
			fixes = append(fixes, f)
		} else if err != nil {
			errs = append(errs, err.Error())
		} else {
			errs = append(errs, "兜底定位服务未返回坐标")
		}
	}
	if len(fixes) == 0 {
		return Location{}, fmt.Errorf("无法自动定位：%s", strings.Join(errs, "；"))
	}
	fix := pickIPFix(fixes)

	lat, lon := fix.lat, fix.lon
	region, city := fix.region, fix.city
	name := strings.Join(nonEmpty(region, city), " · ")
	if name == "" {
		name = fix.country
	}
	if name == "" {
		name = "当前位置"
	}
	regionName := region

	dist := func(r map[string]any) float64 {
		return math.Hypot(num(r["latitude"])-lat, num(r["longitude"])-lon)
	}
	for _, q := range nonEmpty(city, region) {
		u := "https://geocoding-api.open-meteo.com/v1/search?name=" + url.QueryEscape(q) +
			"&count=20&language=zh&format=json"
		var res map[string]any
		if err := fetchJSON(u, &res); err != nil {
			continue
		}
		results, _ := res["results"].([]any)
		var best map[string]any
		bestDist := math.MaxFloat64
		for _, item := range results {
			r, ok := item.(map[string]any)
			if !ok {
				continue
			}
			if d := dist(r); d < 1.2 && d < bestDist {
				best, bestDist = r, d
			}
		}
		if best == nil {
			continue
		}
		hitName, admin1, admin2 := str(best["name"]), str(best["admin1"]), str(best["admin2"])
		cityName := hitName
		if hasCJK(admin2) && (strings.HasSuffix(admin2, "市") || !hasCJK(cityName)) {
			cityName = admin2
		}
		prov := ""
		if hasCJK(admin1) {
			prov = admin1
			regionName = admin1
		}
		parts := nonEmpty(prov, cityName)
		seen := map[string]bool{}
		uniq := []string{}
		for _, p := range parts {
			if !seen[p] {
				seen[p] = true
				uniq = append(uniq, p)
			}
		}
		if len(uniq) > 0 {
			name = strings.Join(uniq, " · ")
		} else {
			name = hitName
		}
		// 用命中的城市中心坐标请求天气，比运营商出口坐标更准确
		if blat, blon := num(best["latitude"]), num(best["longitude"]); blat != 0 && blon != 0 {
			lat, lon = blat, blon
		}
		break
	}

	if !hasCJK(name) {
		if cn := reverseChineseCity(lat, lon); cn != "" {
			name = cn
		}
	}

	// 市级定位之后再精确到区：逆地理编码使用 IP 原始坐标，
	// 而不是 geocoding 命中的城市中心坐标（后者会把所有人都算到市中心所在区）。
	if district := reverseDistrict(fix.lat, fix.lon); district != "" && !strings.Contains(name, district) {
		name = strings.Join(nonEmpty(name, district), " · ")
	}

	return Location{
		Name: name, Lat: lat, Lon: lon,
		Admin1: regionName, Country: fix.country, Auto: true,
	}, nil
}

func nonEmpty(items ...string) []string {
	out := []string{}
	for _, s := range items {
		if s != "" {
			out = append(out, s)
		}
	}
	return out
}

func searchCity(query string) ([]map[string]any, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		return []map[string]any{}, nil
	}
	u := "https://geocoding-api.open-meteo.com/v1/search?name=" + url.QueryEscape(q) +
		"&count=8&language=zh&format=json"
	var data map[string]any
	if err := fetchJSON(u, &data); err != nil {
		return nil, err
	}
	results, _ := data["results"].([]any)
	out := make([]map[string]any, 0, len(results))
	for _, item := range results {
		r, ok := item.(map[string]any)
		if !ok {
			continue
		}
		country, admin1, name := str(r["country"]), str(r["admin1"]), str(r["name"])
		seen := map[string]bool{}
		parts := []string{}
		for _, p := range nonEmpty(country, admin1, name) {
			if !seen[p] {
				seen[p] = true
				parts = append(parts, p)
			}
		}
		out = append(out, map[string]any{
			"name":    name,
			"admin1":  admin1,
			"country": country,
			"lat":     num(r["latitude"]),
			"lon":     num(r["longitude"]),
			"display": strings.Join(parts, " · "),
		})
	}
	return out, nil
}

func slotAmount(precips []any, i int) float64 {
	if i < len(precips) {
		return num(precips[i])
	}
	return 0
}

func slotProb(probs []any, i int) float64 {
	if i < len(probs) {
		return num(probs[i])
	}
	return 0
}

// rainETA describes the next precipitation event:
//   - start  : not raining now, first rain within 24h (with its type)
//   - change : raining now, when it turns into another kind of rain/snow
//   - stop   : raining now, when it stops
//   - steady : raining now with no change within 24h
//
// Times are the local wall-clock strings from timezone=auto, parsed in the
// same format on both sides so a plain subtraction is enough.
func rainETA(data map[string]any, currentTime string) any {
	if len(currentTime) < 16 {
		return nil
	}
	cur, err := time.Parse("2006-01-02T15:04", currentTime[:16])
	if err != nil {
		return nil
	}
	hourly, _ := data["hourly"].(map[string]any)
	if hourly == nil {
		return nil
	}
	times, _ := hourly["time"].([]any)
	precips, _ := hourly["precipitation"].([]any)
	probs, _ := hourly["precipitation_probability"].([]any)
	codes, _ := hourly["weather_code"].([]any)

	minutes := func(i int) (int, bool) {
		if i >= len(times) {
			return 0, false
		}
		ts := str(times[i])
		if len(ts) < 16 {
			return 0, false
		}
		t, err := time.Parse("2006-01-02T15:04", ts[:16])
		if err != nil {
			return 0, false
		}
		d := t.Sub(cur)
		if d < 0 || d > 24*time.Hour {
			return 0, false
		}
		return int(d.Minutes()), true
	}
	raining := func(i int) bool {
		a, p := slotAmount(precips, i), slotProb(probs, i)
		return a > 0.05 || (p >= 60 && a > 0)
	}

	// Use the real-time observation to decide whether it is raining right now.
	nowLabel := ""
	if current, ok := data["current"].(map[string]any); ok {
		code := int(num(current["weather_code"]))
		amount := num(current["precipitation"])
		if amount > 0.05 || (code >= 51 && code <= 99) {
			if text, ok := wmoText[code]; ok && code >= 51 && code <= 99 {
				nowLabel = text
			} else {
				nowLabel = rainLabel(-1, nil, amount)
			}
		}
	}

	if nowLabel != "" {
		// It is raining: report the next change of rain type or the moment it stops.
		for i := range times {
			m, ok := minutes(i)
			if !ok {
				continue
			}
			if !raining(i) {
				return map[string]any{"kind": "stop", "minutes": m, "from": nowLabel}
			}
			next := rainLabel(i, codes, slotAmount(precips, i))
			if next != nowLabel {
				return map[string]any{"kind": "change", "minutes": m, "from": nowLabel, "to": next}
			}
		}
		return map[string]any{"kind": "steady", "from": nowLabel}
	}

	for i := range times {
		m, ok := minutes(i)
		if !ok || !raining(i) {
			continue
		}
		return map[string]any{
			"kind":        "start",
			"minutes":     m,
			"amount":      slotAmount(precips, i),
			"probability": slotProb(probs, i),
			"label":       rainLabel(i, codes, slotAmount(precips, i)),
		}
	}
	return nil
}

// rainLabel names the expected precipitation type so the ETA hint states what
// kind of rain/snow is coming, not just "下雨".
func rainLabel(i int, codes []any, amount float64) string {
	if i < len(codes) {
		code := int(num(codes[i]))
		if text, ok := wmoText[code]; ok {
			// Only precipitation codes carry a meaningful type label.
			if code >= 51 && code <= 99 {
				return text
			}
		}
	}
	switch {
	case amount >= 7.5:
		return "大雨"
	case amount >= 2.5:
		return "中雨"
	case amount >= 0.5:
		return "小雨"
	default:
		return "毛毛雨"
	}
}

func refreshWeather(loc Location, previous map[string]any) (map[string]any, error) {
	u := fmt.Sprintf("https://api.open-meteo.com/v1/forecast?latitude=%v&longitude=%v"+
		"&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,rain,snowfall,"+
		"weather_code,wind_speed_10m,wind_direction_10m,is_day,cloud_cover,visibility"+
		"&hourly=precipitation_probability,precipitation,weather_code&forecast_days=2&timezone=auto", loc.Lat, loc.Lon)
	var data map[string]any
	if err := fetchJSON(u, &data); err != nil {
		base := map[string]any{"effect": "clear", "intensity": 0, "effectLabel": "无效果", "weatherText": "天气获取失败"}
		if previous != nil {
			base = previous
		}
		base["location"] = loc
		base["error"] = "天气更新失败：" + err.Error()
		base["updatedAt"] = time.Now().UnixMilli()
		return base, nil
	}
	current, _ := data["current"].(map[string]any)
	if current == nil {
		current = map[string]any{}
	}
	// 主预报接口不提供 PM2.5/PM10，从同源空气质量接口补齐以识别雾霾；
	// 该接口失败时不影响主天气刷新，只是退回原来的 WMO 判定。
	aqiURL := fmt.Sprintf("https://air-quality-api.open-meteo.com/v1/air-quality?latitude=%v&longitude=%v"+
		"&current=pm2_5,pm10,us_aqi&timezone=auto", loc.Lat, loc.Lon)
	var aqiData map[string]any
	if err := fetchJSON(aqiURL, &aqiData); err == nil {
		if aq, ok := aqiData["current"].(map[string]any); ok {
			current["pm2_5"] = aq["pm2_5"]
			current["pm10"] = aq["pm10"]
			current["us_aqi"] = aq["us_aqi"]
		}
	}
	mapped := mapWeatherToEffect(current)
	hourly, _ := data["hourly"].(map[string]any)
	var precipProb any = nil
	timeStr := str(current["time"])
	if len(timeStr) >= 13 && timeStr[10] == 'T' {
		if hour, err := strconv.Atoi(timeStr[11:13]); err == nil && hourly != nil {
			if probs, ok := hourly["precipitation_probability"].([]any); ok && hour < len(probs) {
				precipProb = num(probs[hour])
			}
		}
	}
	mapped["location"] = loc
	mapped["temperature"] = current["temperature_2m"]
	mapped["apparentTemperature"] = current["apparent_temperature"]
	mapped["humidity"] = current["relative_humidity_2m"]
	mapped["precipitation"] = current["precipitation"]
	mapped["snowfall"] = current["snowfall"]
	mapped["windSpeed"] = current["wind_speed_10m"]
	mapped["windDirection"] = current["wind_direction_10m"]
	mapped["cloudCover"] = current["cloud_cover"]
	mapped["visibility"] = current["visibility"]
	mapped["pm25"] = current["pm2_5"]
	mapped["pm10"] = current["pm10"]
	mapped["usAqi"] = current["us_aqi"]
	mapped["isDay"] = num(current["is_day"]) != 0
	mapped["precipProb"] = precipProb
	mapped["rainETA"] = rainETA(data, timeStr)
	mapped["time"] = timeStr
	mapped["updatedAt"] = time.Now().UnixMilli()
	mapped["error"] = nil
	return mapped, nil
}

var errNoLocation = errors.New("未设置地区")
