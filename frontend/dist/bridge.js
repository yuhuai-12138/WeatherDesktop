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

// 首帧就绪上报：等 load（deferred 脚本执行完）后再等两帧合成器落地，
// 才通知后端 Show 窗口。这是开机白屏（WebView2 未就绪时原生窗口白底
// 抢占壁纸）的根治手段，页面按文件名上报各自的事件。
addEventListener("load", () => {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const page = location.pathname.replace(/^.*\//, "");
    if (page === "overlay.html") invoke("OverlayReady");
    else if (page === "panel.html") invoke("PanelReady");
  }));
});
