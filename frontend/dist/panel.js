/* 天气桌面 · 控制面板逻辑 */
(() => {
  const $ = id => document.getElementById(id);
  let config = null, weather = null;
  let toastTimer = null, searchTimer = null;

  const MODE_LABEL = {
    auto: '自动跟随天气', clear: '晴朗', fog: '雾气',
    light: '小雨', moderate: '中雨', heavy: '大雨', storm: '雷雨',
    'snow-light': '小雪', 'snow-moderate': '中雪', 'snow-heavy': '大雪',
    snow: '中雪'
  };

  function iconSVG(effect, isDay) {
    const cloud = `<path d="M17 40a10 10 0 0 1 1-19.9 13 13 0 0 1 24.6 3.2A9 9 0 0 1 47 40H17z"/>`;
    const sun = `<circle cx="32" cy="30" r="10"/><path d="M32 8v6M32 46v6M10 30h6M48 30h6M16 14l4 4M44 44l4 4M48 14l-4 4M20 44l-4 4"/>`;
    if (effect === 'clear') return `<svg viewBox="0 0 64 64">${isDay ? sun : `<path d="M41 14a16 16 0 1 0 9 29 13 13 0 0 1-9-29z"/>`}</svg>`;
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

  // ---------- 环境音效（Web Audio 合成，无外部音频） ----------
  class Ambience {
    constructor() { this.ctx = null; this.gain = null; this.filter = null; this.active = false; }
    ensure() {
      if (this.ctx) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      const len = this.ctx.sampleRate * 4;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99765 * b0 + white * 0.099046;
        b1 = 0.96300 * b1 + white * 0.2965164;
        b2 = 0.57000 * b2 + white * 1.0526913;
        data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.14;
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      this.filter = this.ctx.createBiquadFilter();
      this.filter.type = 'lowpass'; this.filter.frequency.value = 1400;
      this.gain = this.ctx.createGain(); this.gain.gain.value = 0;
      src.connect(this.filter).connect(this.gain).connect(this.ctx.destination);
      src.start();
      const lfo = this.ctx.createOscillator(); lfo.frequency.value = 0.08;
      const lfoGain = this.ctx.createGain(); lfoGain.gain.value = 0.012;
      lfo.connect(lfoGain).connect(this.gain.gain); lfo.start();
    }
    sync() {
      if (!this.active || !this.ctx) return;
      const eff = currentEffect();
      const vol = { clear: 0, fog: 0.015, light: 0.08, moderate: 0.14,
        heavy: 0.23, storm: 0.27, snow: 0.045,
        'snow-light': 0.028, 'snow-moderate': 0.045, 'snow-heavy': 0.075 }[eff] || 0.08;
      const freq = eff.startsWith('snow') || eff === 'fog' ? 520
        : (eff === 'heavy' || eff === 'storm' ? 2600 : 1500);
      this.gain.gain.setTargetAtTime(vol * (config.opacity || 1), this.ctx.currentTime, 0.5);
      this.filter.frequency.setTargetAtTime(freq, this.ctx.currentTime, 0.5);
    }
    set(on) {
      this.active = !!on;
      if (on) { this.ensure(); this.ctx.resume(); this.sync(); }
      else if (this.gain) this.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.2);
    }
  }
  const ambience = new Ambience();

  // ---------- render ----------
  function renderWeather() {
    if (!weather) return;
    const w = weather;
    $('city').textContent = w.location ? w.location.name : '当前位置';
    $('weather-text').textContent = w.weatherText || '—';
    const t = w.time ? w.time.slice(11, 16) : '';
    $('update-time').textContent = `${t || '--:--'} 更新`;
    $('temp').textContent = w.temperature != null ? Math.round(w.temperature) : '--';
    $('feels').textContent = w.apparentTemperature != null ? `体感 ${Math.round(w.apparentTemperature)}°C` : '';
    $('humidity').textContent = w.humidity != null ? `${Math.round(w.humidity)}%` : '--';
    $('windspeed').textContent = w.windSpeed != null ? `${w.windSpeed.toFixed(1)} km/h` : '--';
    $('precip').textContent = w.precipitation != null ? `${w.precipitation.toFixed(1)} mm` : '--';
    $('prob').textContent = w.precipProb != null ? `${Math.round(w.precipProb)}%` : '--';
    $('weather-icon').innerHTML = iconSVG(w.effect, w.isDay);
    const eff = currentEffect();
    $('hero').className = 'hero eff-' + eff;
    $('active-effect-text').textContent = `桌面氛围：${MODE_LABEL[eff] || eff}` +
      (config.mode === 'auto' ? ' · 自动跟随实时天气' : ' · 手动设定');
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
    $('val-density').textContent = Math.round(config.density * 100) + '%';
    $('val-wind').textContent = Math.round(config.wind * 100) + '%';
    $('val-opacity').textContent = Math.round(config.opacity * 100) + '%';
    ['sound', 'allDisplays', 'desktopOnly', 'autoStart'].forEach(k => {
      $(k).checked = !!config[k];
    });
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

    [['density', 'val-density'], ['wind', 'val-wind'], ['opacity', 'val-opacity']].forEach(([id, label]) => {
      $(id).addEventListener('input', e => {
        const v = parseFloat(e.target.value);
        $(label).textContent = Math.round(v * 100) + '%';
        window.wd.setConfig({ [id]: v }).then(c => { config = c; ambience.sync(); });
      });
    });

    ['sound', 'allDisplays', 'desktopOnly', 'autoStart'].forEach(k => {
      $(k).addEventListener('change', e => {
        const msg = k === 'desktopOnly'
          ? (e.target.checked ? '正在嵌入桌面层…' : '已恢复悬浮穿透模式')
          : (k === 'sound' ? (e.target.checked ? '环境音效已开启' : '环境音效已关闭') : null);
        update({ [k]: !!e.target.checked }, msg);
      });
    });

    $('btn-hide').addEventListener('click', () => window.wd.hidePanel());
    $('btn-quit').addEventListener('click', () => window.wd.quit());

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

  window.wd.getState().then(({ config: c, weather: w }) => {
    config = c; weather = w;
    renderConfig();
  });
  window.wd.on('config:updated', c => { config = c; renderConfig(); });
  window.wd.on('weather:updated', w => { weather = w; renderWeather(); });
  bind();
})();
