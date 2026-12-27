/* 天气桌面 · 控制面板逻辑 */
(() => {
  const $ = id => document.getElementById(id);
  let config = null, weather = null, lastSync = 0;
  let toastTimer = null, searchTimer = null;

  // ---------- 面板形态：normal 完整 / collapsed 收起设置区块 / simple 只留天气卡 / mini 迷你天气图标 ----------
  // 各形态对应的面板窗口尺寸；simple 只保留天气卡，mini 只保留可拖动的天气图标球。
  const MODE_SIZE = { normal: [344, 748], collapsed: [344, 336], simple: [344, 265], mini: [60, 60] };
  let uiMode = 'normal';
  let simpleTimer = null;
  // 前台是否停留在桌面（Go 侧每秒检测 Progman/WorkerW 后广播，只有桌面时环境音出声）
  let onDesktop = true;

  function applyModeSize() {
    const [w, h] = MODE_SIZE[uiMode] || MODE_SIZE.normal;
    if (uiMode === 'simple') {
      // simple 形态窗口高度不再写死：按天气卡实际渲染高度设置窗口大小
      //（物理像素 = CSS 像素 × devicePixelRatio）。写死的值在卡片内容变化
      // 或 DPI 缩放下会留出一段透明空区，叠在下方其他卡片上看起来就像
      // 天气卡下面"多了一块"。等一帧让布局生效后再测量。
      requestAnimationFrame(() => {
        const hero = document.getElementById('hero');
        const realH = hero
          ? Math.round(hero.getBoundingClientRect().height * (window.devicePixelRatio || 1))
          : h;
        try { window.wd.resizePanel(w, realH); } catch (e) { /* 旧后端无此方法时保持原尺寸 */ }
      });
      return;
    }
    try { window.wd.resizePanel(w, h); } catch (e) { /* 旧后端无此方法时保持原尺寸 */ }
  }

  function setMode(mode) {
    if (!MODE_SIZE[mode]) return;
    uiMode = mode;
    document.body.dataset.mode = mode;
    clearTimeout(simpleTimer);
    // 收起设置区块后 5 秒内没有任何操作，就进一步简化成只有天气卡
    if (mode === 'collapsed') {
      simpleTimer = setTimeout(() => setMode('simple'), 5000);
    }
    if (mode === 'mini' && weather) {
      $('mini-icon').innerHTML = iconSVG(currentEffect(), weather.isDay);
    }
    // 简化形态去掉面板底框：applyPanelOpacity 写的是内联样式，优先级高于 CSS，
    // 所以进出 simple 形态时在这里显式切换
    const panelEl = document.querySelector('.panel');
    if (panelEl) {
      if (mode === 'simple') {
        panelEl.style.background = 'transparent';
        panelEl.style.borderColor = 'transparent';
        panelEl.style.boxShadow = 'none';
        panelEl.style.backdropFilter = 'none';
      } else {
        applyPanelOpacity(config ? config.panelOpacity : 1);
      }
    }
    applyModeSize();
  }

  // 收起状态下的任何点击都算「有操作」，重置 5 秒简化倒计时
  function resetSimpleTimer() {
    if (uiMode !== 'collapsed') return;
    clearTimeout(simpleTimer);
    simpleTimer = setTimeout(() => setMode('simple'), 5000);
  }

  const MODE_LABEL = {
    auto: '自动跟随天气', clear: '晴朗', cloudy: '多云', fog: '雾气',
    light: '小雨', moderate: '中雨', heavy: '大雨', storm: '雷雨',
    'snow-light': '小雪', 'snow-moderate': '中雪', 'snow-heavy': '大雪',
    snow: '中雪'
  };

  function iconSVG(effect, isDay) {
    const cloud = `<path d="M17 40a10 10 0 0 1 1-19.9 13 13 0 0 1 24.6 3.2A9 9 0 0 1 47 40H17z"/>`;
    const sun = `<circle cx="32" cy="30" r="10"/><path d="M32 8v6M32 46v6M10 30h6M48 30h6M16 14l4 4M44 44l4 4M48 14l-4 4M20 44l-4 4"/>`;
    if (effect === 'clear') return `<svg viewBox="0 0 64 64">${isDay ? sun : `<path d="M41 14a16 16 0 1 0 9 29 13 13 0 0 1-9-29z"/>`}</svg>`;
    if (effect === 'cloudy') return `<svg viewBox="0 0 64 64">${isDay
      ? `<circle cx="24" cy="23" r="9"/><path d="M24 7v5M11 23h5M7 12l3.5 3.5M41 12l-3.5 3.5"/>`
      : `<path d="M33 9a13 13 0 1 0 7 24 11 11 0 0 1-7-24z"/>`}${cloud}</svg>`;
    if (effect === 'fog') return `<svg viewBox="0 0 64 64">${cloud}<path d="M14 47h36M20 53h28M28 59h20"/></svg>`;
    if (effect.startsWith('snow')) {
      const lv = effect === 'snow-light' ? 1 : (effect === 'snow-heavy' ? 3 : 2);
      const marks = lv === 1
        ? '<path d="M28 48v6M25 51h6M41 52v5M38.5 54.5h5"/>'
        : lv === 3
          ? '<path d="M20 46v10M15 51h10M16.5 47.5l7 7M27.5 47.5l-7 7M43 46v10M38 51h10M39.5 47.5l7 7M50.5 47.5l-7 7M32 55v5M29.5 57.5h5"/>'
          : '<path d="M23 48v8M19 52h8M20.5 49.5l5 5M25.5 49.5l-5 5M41 48v8M37 52h8M38.5 49.5l5 5M43.5 49.5l-5 5"/>';
      return `<svg viewBox="0 0 64 64">${cloud}${marks}</svg>`;
    }
    if (effect === 'storm' || effect === 'heavy') return `<svg viewBox="0 0 64 64">${cloud}<path d="M34 43l-6 10h7l-4 9 12-14h-7l5-5z"/></svg>`;
    if (effect === 'moderate') return `<svg viewBox="0 0 64 64">${cloud}<path d="M22 46l-3 9M34 46l-3 9M46 46l-3 9"/></svg>`;
    if (effect === 'light') return `<svg viewBox="0 0 64 64">${cloud}<path d="M25 46l-2 7M40 46l-2 7"/></svg>`;
    return `<svg viewBox="0 0 64 64">${cloud}</svg>`;
  }

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function currentEffect() {
    return config.mode === 'auto' ? (weather ? weather.effect : 'clear') : config.mode;
  }

  // 只调整面板玻璃本身的透明度，文字内容保持清晰可读
  function applyPanelOpacity(v) {
    const a = Math.max(0.2, Math.min(1, Number(v) || 1));
    const p = document.querySelector('.panel');
    if (!p) return;
    p.style.background = `linear-gradient(158deg, rgba(24,38,58,${(0.90 * a).toFixed(3)}), rgba(13,22,36,${(0.93 * a).toFixed(3)}))`;
    p.style.borderColor = `rgba(255,255,255,${(0.13 * a).toFixed(3)})`;
    p.style.boxShadow = `0 24px 64px rgba(0,0,0,${(0.46 * a).toFixed(3)}), inset 0 1px 0 rgba(255,255,255,${(0.10 * a).toFixed(3)})`;
    p.style.backdropFilter = `blur(${(28 * a).toFixed(1)}px) saturate(140%)`;
  }

  // ---------- 环境音效（Web Audio 实时合成，无外部音频） ----------
  // 按真实雨声的物理构成建模：真实雨声不是离散的「啪啪」声，而是亿万颗
  // 雨滴叠加成的连续宽带声 + 大量细碎的表面溅击。分三层：
  //   1) 雨幕主体：白噪 → 450Hz 高通（切掉低频，低频=风声感）→ 5~7kHz 低通
  //   2) 溅击层：高速细碎带通脉冲（雨点打在 surfaces 上的嗒嗒融合体）
  //   3) 低频隆隆雷声（雷雨专属）
  // 没有任何粉噪/低频残留——那是一切「风声」感的来源。
  class Ambience {
    constructor() {
      this.ctx = null; this.master = null; this.bed = null; this.bedLP = null;
      this.timer = null; this.thunderTimer = null;
      this.active = false; this.rain = 0; this.snow = 0; this.storm = false;
    }
    // WebView2 遵循浏览器自动播放策略：没有用户手势时 AudioContext 会停在
    // suspended 状态，resume() 的 Promise 会被静默拒绝 → 永远无声。
    // 因此：任何手势都尝试唤醒 + 每秒重试，直到 ctx 真正 running。
    wake() {
      if (!this.ctx || this.ctx.state === 'running') return;
      this.ctx.resume().then(() => this.sync()).catch(() => {});
    }
    installWakeHooks() {
      ['pointerdown', 'click', 'keydown', 'touchstart'].forEach(ev =>
        document.addEventListener(ev, () => this.wake(), { passive: true }));
      window.addEventListener('focus', () => this.wake());
      setInterval(() => {
        if (this.active) this.wake();
      }, 1000);
    }
    ensure() {
      if (this.ctx) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0;
      this.master.connect(this.ctx.destination);
      // 雨幕主体：6 秒白噪循环
      const len = Math.floor(this.ctx.sampleRate * 6);
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      const src = this.ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      // 高通 500Hz：切掉低频（风声/轰鸣的来源）
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass'; hp.frequency.value = 500; hp.Q.value = 0.7;
      // 低通：柔和版把高频收敛到 ~3.5kHz，声音发「绵」不发「刺」
      this.bedLP = this.ctx.createBiquadFilter();
      this.bedLP.type = 'lowpass'; this.bedLP.frequency.value = 3500; this.bedLP.Q.value = 0.6;
      this.bed = this.ctx.createGain(); this.bed.gain.value = 0;
      src.connect(hp).connect(this.bedLP).connect(this.bed).connect(this.master);
      src.start(0, Math.random() * 5);
      const walk = () => {
        if (!this.ctx) return;
        const t = this.ctx.currentTime;
        // 柔和版：游走范围收窄到 2.8~3.8kHz，起伏更细微
        const target = (this.rain > 0 ? 2800 : 800) + Math.random() * 1000;
        this.bedLP.frequency.setTargetAtTime(target, t, 2.2);
        setTimeout(walk, 3200 + Math.random() * 2600);
      };
      walk();
    }
    // 溅击：一颗雨点打在表面上的细碎「嗒」——极短带通噪声，音量小、
    // 数量大，融合成真实雨声里那层「噼里啪啦」的质感
    splat(loud) {
      const c = this.ctx, t = c.currentTime;
      const cn = Math.max(1, Math.floor(c.sampleRate * (0.004 + Math.random() * 0.006)));
      const b = c.createBuffer(1, cn, c.sampleRate);
      const d = b.getChannelData(0);
      for (let i = 0; i < cn; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / cn);
      const s = c.createBufferSource(); s.buffer = b;
      const bp = c.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1000 + Math.random() * 2400;
      bp.Q.value = 1.3;
      const g = c.createGain();
      g.gain.value = (loud ? 0.10 : 0.055) * (0.4 + Math.random() * 0.7);
      s.connect(bp).connect(g).connect(this.master);
      s.start(t); s.stop(t + cn / c.sampleRate + 0.01);
    }
    // 低频隆隆雷声：布朗噪声 + 由亮到闷的滤波扫频 + 慢包络
    thunder() {
      const c = this.ctx, t = c.currentTime;
      const dur = 1.8 + Math.random() * 2.2;
      const n = Math.floor(c.sampleRate * dur);
      const b = c.createBuffer(1, n, c.sampleRate);
      const d = b.getChannelData(0);
      let lp = 0;
      for (let i = 0; i < n; i++) {
        lp = 0.985 * lp + (Math.random() * 2 - 1) * 0.06;
        d[i] = lp;
      }
      const s = c.createBufferSource(); s.buffer = b;
      const f = c.createBiquadFilter(); f.type = 'lowpass';
      f.frequency.setValueAtTime(240, t);
      f.frequency.exponentialRampToValueAtTime(70, t + dur);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.85, t + 0.09);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(f).connect(g).connect(this.master);
      s.start(t); s.stop(t + dur + 0.02);
    }
    // 40ms 调度节拍：溅击层泊松式随机撒点
    startLoop() {
      if (this.timer) return;
      this.timer = setInterval(() => {
        if (!this.active || !this.ctx || this.ctx.state !== 'running') return;
        // 溅击速率随雨量拉开：小雨 ~5/s、中雨 ~14/s、大雨 ~27/s、雷雨 ~36/s
        const expected = (2.5 + this.rain * 34) * 0.04;
        let count = Math.floor(expected);
        if (Math.random() < expected - count) count++;
        for (let i = 0; i < count; i++) this.splat(this.rain > 0.6);
      }, 40);
      this.thunderTimer = setInterval(() => {
        if (this.active && this.storm && this.ctx && this.ctx.state === 'running' && Math.random() < 0.55) this.thunder();
      }, 5000);
    }
    stopLoop() {
      clearInterval(this.timer); this.timer = null;
      clearInterval(this.thunderTimer); this.thunderTimer = null;
    }
    sync() {
      if (!this.active || !this.ctx) return;
      const eff = currentEffect();
      const t = this.ctx.currentTime;
      this.rain = { clear: 0, cloudy: 0, fog: 0, 'snow-light': 0, 'snow-moderate': 0, 'snow-heavy': 0, snow: 0,
        light: 0.22, moderate: 0.5, heavy: 0.85, storm: 1 }[eff] || 0;
      this.snow = { 'snow-light': 0.4, 'snow-moderate': 0.7, 'snow-heavy': 1 }[eff] || 0;
      this.storm = eff === 'storm';
      // 音量独立于特效透明度：默认 0.8，可 0（静音）到 1.5（放大）
      const k = typeof config.volume === 'number' ? Math.max(0, Math.min(1.5, config.volume)) : 0.8;
      // 只有停留在桌面（前台是桌面层 / 壁纸引擎 / 本程序）时才出声
      const on = onDesktop && (this.rain > 0 || this.snow > 0);
      // 拉大雨量间的响度动态：小雨 0.13 → 中雨 0.36 → 大雨 0.58 → 雷雨 0.67
      this.master.gain.setTargetAtTime(
        on ? (0.05 + 0.62 * this.rain + 0.04 * this.snow) * k : 0, t, 0.7);
      this.bed.gain.setTargetAtTime(on ? (0.20 + 0.34 * this.rain) * k : 0.26 * k, t, 0.7);
    }
    set(on) {
      this.active = !!on;
      if (on) {
        this.ensure(); this.wake(); this.sync(); this.startLoop();
      } else {
        if (this.master && this.ctx) this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.2);
        this.stopLoop();
      }
    }
  }
  const ambience = new Ambience();
  ambience.installWakeHooks();

  // ---------- render ----------
  // lastWeatherFetch 是 Go 端最后一次成功同步的本机毫秒时间戳
  function syncStamp(w) {
    if (!w) return lastSync;
    if (typeof w.lastWeatherFetch === 'number' && w.lastWeatherFetch > 0) return w.lastWeatherFetch;
    if (!w.error && typeof w.updatedAt === 'number' && w.updatedAt > 0) return w.updatedAt;
    return lastSync;
  }

  function fmtClock(ms) {
    const d = new Date(ms);
    return [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map(n => String(n).padStart(2, '0')).join(':');
  }

  function renderSyncStatus() {
    const el = $('status');
    if (!el) return;
    if (!lastSync) { el.textContent = '每 5 分钟自动同步天气'; return; }
    const left = Math.max(0, Math.ceil((lastSync + 5 * 60 * 1000 - Date.now()) / 1000));
    if (left === 0) { el.textContent = '正在同步天气…'; return; }
    const m = Math.floor(left / 60), s = left % 60;
    el.textContent = `每 5 分钟自动同步 · 约 ${m} 分 ${String(s).padStart(2, '0')} 秒后刷新`;
  }

  function renderWeather() {
    if (!weather) return;
    const w = weather;
    $('city').textContent = w.location ? w.location.name : '当前位置';
    $('weather-text').textContent = w.weatherText || '—';
    // 显示本机实际同步时间（精确到秒），手动刷新与自动刷新都会改变它
    const stamp = syncStamp(w);
    if (stamp > 0) lastSync = stamp;
    $('update-time').textContent = stamp > 0 ? `${fmtClock(stamp)} 更新` : '--:--:-- 更新';
    renderSyncStatus();
    // 未下雨：预计多久后下什么雨；正在下雨：何时转成另一种雨或何时停
    let etaText = '';
    const eta = w.rainETA;
    if (eta && typeof eta === 'object') {
      const dur = (m) => m < 60 ? `${m} 分钟` :
        (m % 60 >= 30 ? `${Math.floor(m / 60)} 小时半` : `${Math.floor(m / 60)} 小时`);
      if (eta.kind === 'stop' && typeof eta.minutes === 'number') {
        etaText = ` · 预计 ${dur(eta.minutes)}后雨停`;
      } else if (eta.kind === 'change' && typeof eta.minutes === 'number') {
        etaText = ` · 预计 ${dur(eta.minutes)}后转为${eta.to || '另一种雨'}`;
      } else if (eta.kind === 'steady') {
        etaText = ' · 24 小时内雨势不变';
      } else if (eta.kind === 'start' && typeof eta.minutes === 'number') {
        etaText = ` · 预计 ${dur(eta.minutes)}后下${eta.label || '雨'}`;
      }
    }
    $('rain-eta').textContent = etaText;
    $('temp').textContent = w.temperature != null ? Math.round(w.temperature) : '--';
    $('feels').textContent = w.apparentTemperature != null ? `体感 ${Math.round(w.apparentTemperature)}°C` : '';
    $('humidity').textContent = w.humidity != null ? `${Math.round(w.humidity)}%` : '--';
    $('windspeed').textContent = w.windSpeed != null ? `${w.windSpeed.toFixed(1)} km/h` : '--';
    $('precip').textContent = w.precipitation != null ? `${w.precipitation.toFixed(1)} mm` : '--';
    $('prob').textContent = w.precipProb != null ? `${Math.round(w.precipProb)}%` : '--';
    $('weather-icon').innerHTML = iconSVG(w.effect, w.isDay);
    if (uiMode === 'mini') $('mini-icon').innerHTML = iconSVG(w.effect, w.isDay);
    const eff = currentEffect();
    $('hero').className = 'hero eff-' + eff;
    $('active-effect-text').textContent = `桌面氛围：${MODE_LABEL[eff] || eff}` +
      (config.mode === 'auto' ? ' · 自动跟随实时天气' : ' · 手动设定');
    // 天气文案变化会改变卡片高度，simple 形态下让窗口跟着贴齐卡片
    if (uiMode === 'simple') applyModeSize();
    if (w.error) toast(w.error);
  }

  function renderConfig() {
    if (!config) return;
    document.querySelectorAll('.mode-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.mode === config.mode));
    $('mode-hint').textContent = config.mode === 'auto' ? '自动跟随实时天气' : '手动预览模式';
    $('density').value = config.density;
    $('wind').value = config.wind;
    $('opacity').value = config.opacity;
    $('panelOpacity').value = config.panelOpacity || 1;
    $('volume').value = typeof config.volume === 'number' ? config.volume : 0.8;
    $('val-density').textContent = Math.round(config.density * 100) + '%';
    $('val-wind').textContent = Math.round(config.wind * 100) + '%';
    $('val-opacity').textContent = Math.round(config.opacity * 100) + '%';
    $('val-panel-opacity').textContent = Math.round((config.panelOpacity || 1) * 100) + '%';
    $('val-volume').textContent = Math.round((typeof config.volume === 'number' ? config.volume : 0.8) * 100) + '%';
    applyPanelOpacity(config.panelOpacity);
    ['sound', 'allDisplays', 'desktopOnly', 'panelOnTop', 'autoStart', 'halo'].forEach(k => {
      $(k).checked = !!config[k];
    });
    document.querySelectorAll('.corner-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.corner === (config.haloCorner || 'left')));
    ambience.set(!!config.sound);
    renderWeather();
  }

  async function update(patch, msg) {
    try {
      config = await window.wd.setConfig(patch);
      renderConfig();
      if (msg) toast(msg);
    } catch (e) { toast('设置失败：' + e.message); }
  }

  // ---------- bind ----------
  function bind() {
    document.querySelectorAll('.mode-btn').forEach(btn => {
      btn.addEventListener('click', () => update({ mode: btn.dataset.mode }));
    });

    [['density', 'val-density'], ['wind', 'val-wind'], ['opacity', 'val-opacity'],
      ['panelOpacity', 'val-panel-opacity'], ['volume', 'val-volume']].forEach(([id, label]) => {
      $(id).addEventListener('input', e => {
        const v = parseFloat(e.target.value);
        $(label).textContent = Math.round(v * 100) + '%';
        if (id === 'panelOpacity') applyPanelOpacity(v);
        window.wd.setConfig({ [id]: v }).then(c => { config = c; ambience.sync(); });
      });
    });

    ['sound', 'allDisplays', 'desktopOnly', 'panelOnTop', 'autoStart', 'halo'].forEach(k => {
      $(k).addEventListener('change', e => {
        let msg = null;
        if (k === 'panelOnTop') msg = e.target.checked ? '天气卡已置顶，显示在其他应用之上' : '天气卡不再置顶，只留在桌面';
        else if (k === 'desktopOnly') msg = e.target.checked ? '正在嵌入桌面层…' : '已恢复悬浮穿透模式';
        else if (k === 'sound') msg = e.target.checked ? '环境音效已开启' : '环境音效已关闭';
        else if (k === 'halo') msg = e.target.checked ? '镜头光晕已开启' : '镜头光晕已关闭（多云效果同时关闭）';
        update({ [k]: !!e.target.checked }, msg);
      });
    });

    document.querySelectorAll('.corner-btn').forEach(btn => {
      btn.addEventListener('click', () => update({ haloCorner: btn.dataset.corner }));
    });

    $('btn-hide').addEventListener('click', () => window.wd.hidePanel());
    $('btn-restart').addEventListener('click', () => {
      toast('正在重启天气桌面…');
      window.wd.restart();
    });
    $('btn-quit').addEventListener('click', () => window.wd.quit());

    // 设置按钮：展开 ⇄ 收起设置区块（收起后 5 秒无操作会自动简化）
    $('btn-settings').addEventListener('click', () => {
      if (uiMode === 'normal') setMode('collapsed');
      else setMode('normal');
    });
    // 最小化按钮：只留下可拖动的天气图标，点击图标退出最小化
    $('btn-min').addEventListener('click', () => setMode('mini'));
    $('mini-ball').addEventListener('click', () => {
      if (uiMode === 'mini') setMode('normal');
    });
    // 简化形态下点击天气卡，恢复被简化掉的部分（回到收起状态）
    $('hero').addEventListener('click', () => {
      if (uiMode === 'simple') setMode('collapsed');
    });
    document.addEventListener('pointerdown', resetSimpleTimer, true);

    $('btn-refresh').addEventListener('click', async () => {
      const btn = $('btn-refresh');
      btn.classList.add('spinning');
      try {
        weather = await window.wd.refreshWeather();
        renderWeather();
        toast('天气已更新');
      } catch (e) { toast('刷新失败：' + e.message); }
      finally { btn.classList.remove('spinning'); }
    });

    $('btn-locate').addEventListener('click', async () => {
      toast('正在定位所在地区…');
      try {
        weather = await window.wd.autoLocate();
        config = (await window.wd.getState()).config;
        renderWeather();
        toast('已定位：' + (weather.location ? weather.location.name : '当前位置'));
      } catch (e) { toast(e.message); }
    });

    const input = $('city-search');
    const results = $('search-results');
    input.addEventListener('input', () => {
      clearTimeout(searchTimer);
      const q = input.value.trim();
      if (!q) { results.innerHTML = ''; return; }
      searchTimer = setTimeout(async () => {
        try {
          const list = await window.wd.searchCity(q);
          if (!list.length) { results.innerHTML = '<div class="result-item">未找到匹配城市</div>'; return; }
          results.innerHTML = '';
          list.forEach(item => {
            const div = document.createElement('div');
            div.className = 'result-item';
            div.textContent = item.display;
            div.addEventListener('click', async () => {
              results.innerHTML = ''; input.value = '';
              weather = await window.wd.setLocation(item);
              config = (await window.wd.getState()).config;
              renderWeather();
              toast('已切换地区：' + item.display);
            });
            results.appendChild(div);
          });
        } catch (e) { results.innerHTML = '<div class="result-item">搜索失败，请检查网络</div>'; }
      }, 320);
    });
  }

  window.wd.getState().then(({ config: c, weather: w, lastWeatherFetch }) => {
    config = c; weather = w;
    if (typeof lastWeatherFetch === 'number' && lastWeatherFetch > 0) lastSync = lastWeatherFetch;
    renderConfig();
  });
  window.wd.on('config:updated', c => { config = c; renderConfig(); });
  window.wd.on('weather:updated', w => { weather = w; renderWeather(); ambience.sync(); });
  window.wd.on('desktop:focus', v => { onDesktop = !!v; ambience.sync(); });
  bind();
  setInterval(renderSyncStatus, 1000);
})();
