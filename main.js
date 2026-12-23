const { app, BrowserWindow, ipcMain, Tray, Menu, screen, nativeImage, globalShortcut } = require('electron');
const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');

const APP_NAME = '天气桌面 · Weather Desktop';
const CONFIG_FILE = path.join(app.getPath('userData'), 'config.json');
const REFRESH_MS = 10 * 60 * 1000;
const ICON_PATH = path.join(__dirname, 'assets', 'icon.png');

const DEFAULT_CONFIG = {
  location: null,
  mode: 'auto',
  density: 1.0,
  wind: 1.0,
  opacity: 1.0,
  sound: false,
  desktopOnly: false,
  allDisplays: false,
  autoStart: false,
  panelVisible: true,
  panelPos: null
};

let config = { ...DEFAULT_CONFIG };
let overlayWin = null;
let panelWin = null;
let tray = null;
let weatherState = null;
let refreshTimer = null;
let embeddedInDesktop = false;
let lastWeatherFetch = 0;

// ---------- utils ----------
function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      config = { ...DEFAULT_CONFIG, ...raw };
    }
  } catch (e) {
    console.warn('[config] load failed:', e.message);
  }
}

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
  } catch (e) {
    console.warn('[config] save failed:', e.message);
  }
}

async function fetchJSON(url, timeout = 10000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      headers: { 'User-Agent': 'WeatherDesktop/1.0', 'Accept': 'application/json' }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function broadcast(channel, payload) {
  for (const win of [overlayWin, panelWin]) {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

function getOverlayBounds() {
  const displays = screen.getAllDisplays();
  if (!config.allDisplays || displays.length < 2) {
    return screen.getPrimaryDisplay().bounds;
  }
  const minX = Math.min(...displays.map(d => d.bounds.x));
  const minY = Math.min(...displays.map(d => d.bounds.y));
  const maxX = Math.max(...displays.map(d => d.bounds.x + d.bounds.width));
  const maxY = Math.max(...displays.map(d => d.bounds.y + d.bounds.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

// ---------- weather mapping ----------
const WMO_TEXT = {
  0: '晴', 1: '大部晴朗', 2: '多云', 3: '阴',
  45: '雾', 48: '雾凇',
  51: '毛毛雨', 53: '小毛雨', 55: '浓毛雨',
  56: '冻毛毛雨', 57: '强冻毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨',
  66: '冻雨', 67: '强冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '米雪',
  80: '小阵雨', 81: '中阵雨', 82: '强阵雨',
  85: '小阵雪', 86: '强阵雪',
  95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷暴伴冰雹'
};

const EFFECT_LABEL = {
  clear: '晴朗', fog: '雾气', light: '小雨', moderate: '中雨',
  heavy: '大雨', snow: '落雪', storm: '雷雨'
};

function mapWeatherToEffect(current) {
  const code = current.weather_code ?? 0;
  const precip = current.precipitation ?? 0;
  let effect = 'clear';
  let intensity = 0;

  if ([95, 96, 99].includes(code)) {
    effect = 'storm'; intensity = 1;
  } else if ([71, 73, 75, 77, 85, 86].includes(code)) {
    effect = 'snow';
    intensity = (code === 75 || code === 86) ? 1 : (code === 73 ? 0.78 : 0.58);
  } else if ([51, 53, 55, 56, 57].includes(code)) {
    effect = 'light';
    intensity = 0.32 + ([51, 53, 55, 56, 57].indexOf(code) % 3) * 0.1;
  } else if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) {
    const fallback = (code === 65 || code === 82 || code === 67) ? 10
      : (code === 63 || code === 81 || code === 66) ? 4 : 1.2;
    const mmh = precip > 0 ? precip : fallback;
    effect = (mmh >= 7.5 || [65, 82, 67].includes(code)) ? 'heavy'
      : (mmh >= 2.5 || [63, 81, 66].includes(code)) ? 'moderate' : 'light';
    intensity = Math.min(1, Math.max(0.35, mmh / 9));
  } else if ([45, 48].includes(code)) {
    effect = 'fog'; intensity = 0.65;
  }

  return {
    effect,
    intensity,
    effectLabel: EFFECT_LABEL[effect],
    weatherText: WMO_TEXT[code] || '未知天气',
    code
  };
}

async function autoLocate() {
  let geo;
  try {
    geo = await fetchJSON('http://ip-api.com/json/?lang=zh-CN', 8000);
    if (geo.status !== 'success') throw new Error(geo.message || '定位失败');
  } catch (err) {
    throw new Error('无法自动定位：' + err.message);
  }
  let name = [geo.regionName, geo.city].filter(Boolean).join(' · ') || geo.country || '当前位置';
  const dist = r => Math.hypot(r.latitude - geo.lat, r.longitude - geo.lon);
  try {
    const queries = [geo.city, geo.regionName].filter(Boolean);
    for (const q of queries) {
      const res = await fetchJSON(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=20&language=zh&format=json`, 7000);
      const hit = (res.results || []).filter(r => dist(r) < 1.2).sort((a, b) => dist(a) - dist(b))[0];
      if (hit) {
        const cjk = s => /[\u4e00-\u9fff]/.test(s || '');
        const city = cjk(hit.name) ? hit.name : (cjk(hit.admin2) ? hit.admin2 : hit.name);
        const prov = cjk(hit.admin1) ? hit.admin1 : (geo.regionName || '');
        name = [...new Set([prov, city].filter(Boolean))].join(' · ') || hit.name;
        break;
      }
    }
  } catch (_) { /* 中文名解析失败时保留 IP 库名称 */ }
  return {
    name, lat: geo.lat, lon: geo.lon,
    admin1: geo.regionName, country: geo.country, auto: true
  };
}

async function refreshWeather() {
  if (!config.location) {
    try {
      config.location = await autoLocate();
      saveConfig();
    } catch (err) {
      weatherState = { error: err.message, effect: 'clear', intensity: 0, effectLabel: '未定位', weatherText: '未定位' };
      broadcast('weather:updated', weatherState);
      return weatherState;
    }
  }
  const loc = config.location;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}` +
    `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,rain,snowfall,` +
    `weather_code,wind_speed_10m,wind_direction_10m,is_day,cloud_cover` +
    `&hourly=precipitation_probability&forecast_days=1&timezone=auto`;
  try {
    const data = await fetchJSON(url, 12000);
    const c = data.current || {};
    const mapped = mapWeatherToEffect(c);
    const hourIdx = (c.time || '').indexOf('T') >= 0 ? parseInt(c.time.slice(11, 13), 10) : -1;
    const precipProb = hourIdx >= 0 && data.hourly ? (data.hourly.precipitation_probability || [])[hourIdx] : null;
    weatherState = {
      ...mapped,
      location: loc,
      temperature: c.temperature_2m,
      apparentTemperature: c.apparent_temperature,
      humidity: c.relative_humidity_2m,
      precipitation: c.precipitation,
      snowfall: c.snowfall,
      windSpeed: c.wind_speed_10m,
      windDirection: c.wind_direction_10m,
      cloudCover: c.cloud_cover,
      isDay: c.is_day !== 0,
      precipProb,
      time: c.time,
      updatedAt: Date.now(),
      error: null
    };
    lastWeatherFetch = Date.now();
  } catch (err) {
    weatherState = {
      ...(weatherState || { effect: 'clear', intensity: 0, effectLabel: '无效果', weatherText: '天气获取失败' }),
      location: loc,
      error: '天气更新失败：' + err.message,
      updatedAt: Date.now()
    };
  }
  broadcast('weather:updated', weatherState);
  return weatherState;
}

function startRefreshLoop() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(refreshWeather, REFRESH_MS);
}

// ---------- desktop (WorkerW) embedding ----------
function getHwndString(win) {
  const buf = win.getNativeWindowHandle();
  return buf.length === 8 ? buf.readBigUInt64LE(0).toString() : buf.readUInt32LE(0).toString();
}

function runDesktopEmbed(hwnd, attach) {
  return new Promise((resolve, reject) => {
    const script = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WdDesk {
  [DllImport("user32.dll")] public static extern IntPtr FindWindow(string c, string n);
  [DllImport("user32.dll")] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr c, string cn, string n);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetParent(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  public static IntPtr GetWorker() {
    IntPtr progman = FindWindow("Progman", null);
    if (progman != IntPtr.Zero) SendMessage(progman, 0x052C, IntPtr.Zero, IntPtr.Zero);
    IntPtr worker = IntPtr.Zero;
    EnumWindows((h, l) => {
      IntPtr def = FindWindowEx(h, IntPtr.Zero, "SHELLDLL_DefView", null);
      if (def != IntPtr.Zero) {
        IntPtr w = FindWindowEx(IntPtr.Zero, h, "WorkerW", null);
        if (w != IntPtr.Zero) worker = w;
      }
      return true;
    }, IntPtr.Zero);
    return worker != IntPtr.Zero ? worker : progman;
  }
}
"@
$h = [IntPtr]::new(${hwnd})
if ('${attach}' -eq '1') {
  $t = [WdDesk]::GetWorker()
  if ($t -eq [IntPtr]::Zero) { throw 'WorkerW not found' }
  [WdDesk]::SetParent($h, $t) | Out-Null
  Write-Output 'attached'
} else {
  [WdDesk]::SetParent($h, [IntPtr]::Zero) | Out-Null
  Write-Output 'detached'
}`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 12000 }, (err, stdout) => {
      if (err) reject(new Error(err.message));
      else resolve(stdout.trim());
    });
  });
}

async function applyDesktopOnly() {
  if (!overlayWin || overlayWin.isDestroyed()) return;
  const want = !!config.desktopOnly;
  try {
    if (want && !embeddedInDesktop) {
      const b = screen.getPrimaryDisplay().bounds;
      overlayWin.setBounds({ x: 0, y: 0, width: b.width, height: b.height });
      overlayWin.setAlwaysOnTop(false);
      await runDesktopEmbed(getHwndString(overlayWin), true);
      embeddedInDesktop = true;
    } else if (!want && embeddedInDesktop) {
      await runDesktopEmbed(getHwndString(overlayWin), false);
      embeddedInDesktop = false;
      const b = getOverlayBounds();
      overlayWin.setBounds(b);
      overlayWin.setAlwaysOnTop(true);
    } else if (!want) {
      overlayWin.setAlwaysOnTop(true);
    }
  } catch (err) {
    console.warn('[desktopOnly] failed:', err.message);
    if (embeddedInDesktop) {
      try { await runDesktopEmbed(getHwndString(overlayWin), false); } catch (_) {}
      embeddedInDesktop = false;
    }
    overlayWin.setAlwaysOnTop(true);
    config.desktopOnly = false;
    saveConfig();
    broadcast('config:updated', config);
  }
}

// ---------- windows ----------
function createOverlay() {
  const b = getOverlayBounds();
  overlayWin = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    transparent: true, frame: false, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true, focusable: false,
    hasShadow: false, type: 'toolbar',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  overlayWin.loadFile(path.join(__dirname, 'renderer', 'overlay.html'));
  overlayWin.setIgnoreMouseEvents(true, { forward: true });
  overlayWin.webContents.on('did-finish-load', () => {
    broadcast('config:updated', config);
    broadcast('weather:updated', weatherState);
  });
  applyDesktopOnly();
}

function createPanel() {
  const b = screen.getPrimaryDisplay().bounds;
  const pos = config.panelPos || { x: b.x + b.width - 368, y: b.y + 22 };
  panelWin = new BrowserWindow({
    width: 344, height: 748,
    x: Math.max(b.x, Math.min(pos.x, b.x + b.width - 344)),
    y: Math.max(b.y, Math.min(pos.y, b.y + b.height - 748)),
    transparent: true, frame: false, resizable: false,
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  panelWin.loadFile(path.join(__dirname, 'renderer', 'panel.html'));
  panelWin.webContents.on('did-finish-load', () => {
    broadcast('config:updated', config);
    broadcast('weather:updated', weatherState);
  });
  panelWin.on('move', () => {
    if (!panelWin || panelWin.isDestroyed()) return;
    config.panelPos = panelWin.getBounds();
    saveConfig();
  });
  panelWin.on('closed', () => { panelWin = null; });
  if (!config.panelVisible) panelWin.hide();
}

function togglePanel(force) {
  if (!panelWin || panelWin.isDestroyed()) return;
  const show = typeof force === 'boolean' ? force : !panelWin.isVisible();
  if (show) panelWin.show(); else panelWin.hide();
  config.panelVisible = show;
  saveConfig();
  broadcast('panel:visibility', show);
}

function createTray() {
  const icon = nativeImage.createFromPath(ICON_PATH).resize({ width: 32, height: 32 });
  tray = new Tray(icon);
  tray.setToolTip(APP_NAME);
  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray) return;
  const effects = [
    ['auto', '自动跟随天气'], ['light', '小雨'], ['moderate', '中雨'],
    ['heavy', '大雨'], ['snow', '落雪'], ['storm', '雷雨'], ['fog', '雾气'], ['clear', '晴朗']
  ];
  const isVisible = panelWin && !panelWin.isDestroyed() && panelWin.isVisible();
  const menu = Menu.buildFromTemplate([
    { label: (weatherState ? weatherState.location?.name : '正在定位…') +
        (weatherState ? `  ·  ${weatherState.weatherText} ${weatherState.temperature ?? ''}°C` : ''), enabled: false },
    { label: isVisible ? '隐藏控制面板' : '显示控制面板', click: () => togglePanel() },
    { type: 'separator' },
    { label: '桌面效果', submenu: effects.map(([id, label]) => ({
      label: (config.mode === id ? '● ' : '   ') + label,
      click: () => setConfig({ mode: id })
    })) },
    { type: 'separator' },
    { label: '立即刷新天气', click: () => refreshWeather() },
    { label: '仅桌面显示（实验）', type: 'checkbox', checked: !!config.desktopOnly,
      click: (item) => setConfig({ desktopOnly: item.checked }) },
    { label: '开机自动启动', type: 'checkbox', checked: !!config.autoStart,
      click: (item) => setConfig({ autoStart: item.checked }) },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() }
  ]);
  tray.setContextMenu(menu);
}

async function setConfig(patch) {
  const prev = { ...config };
  config = { ...config, ...patch };
  saveConfig();

  if ('autoStart' in patch) {
    try { app.setLoginItemSettings({ openAtLogin: !!config.autoStart, args: app.isPackaged ? [] : [app.getAppPath()] }); }
    catch (e) { console.warn('[autostart]', e.message); }
  }
  if ('allDisplays' in patch || ('desktopOnly' in patch && config.desktopOnly)) {
    if (overlayWin && !overlayWin.isDestroyed()) {
      if (!config.desktopOnly) overlayWin.setBounds(getOverlayBounds());
    }
  }
  if ('desktopOnly' in patch) await applyDesktopOnly();
  if ('panelVisible' in patch) togglePanel(!!config.panelVisible);

  broadcast('config:updated', config);
  updateTrayMenu();
  return config;
}

// ---------- IPC ----------
function setupIPC() {
  ipcMain.handle('app:state', () => ({ config, weather: weatherState, lastWeatherFetch }));
  ipcMain.handle('app:set-config', (_, patch) => setConfig(patch || {}));
  ipcMain.handle('app:hide-panel', () => togglePanel(false));
  ipcMain.handle('app:quit', () => app.quit());
  ipcMain.handle('weather:refresh', () => refreshWeather());
  ipcMain.handle('weather:auto-locate', async () => {
    config.location = await autoLocate();
    saveConfig();
    const w = await refreshWeather();
    updateTrayMenu();
    return w;
  });
  ipcMain.handle('weather:search-city', async (_, query) => {
    const q = String(query || '').trim();
    if (!q) return [];
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&language=zh&format=json`;
    const data = await fetchJSON(url, 8000);
    return (data.results || []).map(r => ({
      name: r.name, admin1: r.admin1 || '', country: r.country || '',
      lat: r.latitude, lon: r.longitude,
      display: [r.country, r.admin1, r.name].filter((v, i, a) => v && a.indexOf(v) === i).join(' · ')
    }));
  });
  ipcMain.handle('weather:set-location', async (_, loc) => {
    config.location = { name: loc.display || loc.name, lat: loc.lat, lon: loc.lon,
      admin1: loc.admin1 || '', country: loc.country || '', auto: false };
    saveConfig();
    const w = await refreshWeather();
    updateTrayMenu();
    return w;
  });
}

// ---------- app lifecycle ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => togglePanel(true));
  app.whenReady().then(async () => {
    loadConfig();
    setupIPC();
    try { app.setLoginItemSettings({ openAtLogin: !!config.autoStart, args: app.isPackaged ? [] : [app.getAppPath()] }); } catch (_) {}
    createOverlay();
    createPanel();
    createTray();
    globalShortcut.register('CommandOrControl+Shift+W', () => togglePanel());
    await refreshWeather();
    startRefreshLoop();
    screen.on('display-metrics-changed', () => {
      if (overlayWin && !overlayWin.isDestroyed() && !embeddedInDesktop) {
        overlayWin.setBounds(getOverlayBounds());
      }
    });
  });
}

app.on('window-all-closed', () => { /* 托盘常驻 */ });
app.on('before-quit', () => {
  if (refreshTimer) clearInterval(refreshTimer);
  globalShortcut.unregisterAll();
});
