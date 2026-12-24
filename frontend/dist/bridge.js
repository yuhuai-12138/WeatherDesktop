/* WeatherDesktop · Wails v3 bridge (drop-in replacement for Electron preload) */
import { Call, Events } from "./runtime.js";

const SERVICE = "main.AppService.";
const invoke = (method, ...args) => Call.ByName(SERVICE + method, ...args);

window.wd = {
  getState: () => invoke("GetState"),
  setConfig: (patch) => invoke("SetConfig", patch),
  hidePanel: () => invoke("HidePanel"),
  quit: () => invoke("Quit"),
  refreshWeather: () => invoke("RefreshWeather"),
  searchCity: (q) => invoke("SearchCity", q),
  setLocation: (loc) => invoke("SetLocation", loc),
  autoLocate: () => invoke("AutoLocate"),
  resizePanel: (width, height) => invoke("ResizePanel", width, height),
  on: (channel, cb) => Events.On(channel, (event) => cb(event.data)),
};
