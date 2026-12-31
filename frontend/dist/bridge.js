/* WeatherDesktop · Wails v3 bridge (drop-in replacement for Electron preload) */
import { Call, Events } from "./runtime.js";

const SERVICE = "main.AppService.";
const invoke = (method, ...args) => Call.ByName(SERVICE + method, ...args);

window.wd = {
  getState: () => invoke("GetState"),
  setConfig: (patch) => invoke("SetConfig", patch),
  hidePanel: () => invoke("HidePanel"),
  quit: () => invoke("Quit"),
  restart: () => invoke("Restart"),
  refreshWeather: () => invoke("RefreshWeather"),
  searchCity: (q) => invoke("SearchCity", q),
  setLocation: (loc) => invoke("SetLocation", loc),
  autoLocate: () => invoke("AutoLocate"),
  resizePanel: (width, height) => invoke("ResizePanel", width, height),
  on: (channel, cb) => Events.On(channel, (event) => cb(event.data)),
};

// 首帧就绪上报：通知后端页面已加载、可以 Show 窗口。这是开机白屏
// （WebView2 未就绪时原生窗口白底抢占壁纸）的根治手段，页面按文件名上报。
// 注意不能依赖 rAF：窗口处于 Hidden 状态时 Chromium 会暂停动画帧回调，
// 永远等不到两帧落地 → 就绪信号死锁 → watchdog 反复重建。改为 load 时
// 若不可见直接上报（页面已加载、合成器就绪），可见后再报已不可见时补报。
addEventListener("load", () => {
  const page = location.pathname.replace(/^.*\//, "");
  const signal = () => {
    if (page === "overlay.html") invoke("OverlayReady");
    else if (page === "panel.html") invoke("PanelReady");
  };
  if (document.visibilityState === "visible") {
    // 可见时等两帧合成器落地，避免过早 Show 露出白底
    requestAnimationFrame(() => requestAnimationFrame(signal));
  } else {
    // 隐藏窗口 rAF 被暂停，直接上报；保险起见变为可见时再补报一次
    signal();
    document.addEventListener("visibilitychange", signal, { once: true });
  }
});
