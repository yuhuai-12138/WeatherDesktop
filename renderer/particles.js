/* 天气桌面 · Canvas 粒子引擎（雨 / 雪 / 雾 / 闪电 / 玻璃水珠） */
(() => {
  const canvas = document.getElementById('scene');
  const ctx = canvas.getContext('2d', { alpha: true });

  let W = 0, H = 0, DPR = 1;
  let config = { density: 1, wind: 1, opacity: 1, mode: 'auto' };
  let weather = null;
  let drops = [], flakes = [], beads = [], splashes = [], clouds = [];
  let bolt = null, flash = 0;
  let rainLv = 0, snowLv = 0, beadLv = 0, fogLv = 0;
  let last = performance.now(), elapsed = 0;

  const EFFECTS = {
    clear:    { rain: 0,    snow: 0,    fog: 0.05, bead: 0,    storm: false },
    fog:      { rain: 0,    snow: 0,    fog: 0.95, bead: 0.12, storm: false },
    light:    { rain: 0.068, snow: 0,   fog: 0.16, bead: 0.06,  storm: false },
    moderate: { rain: 0.64,  snow: 0,   fog: 0.22, bead: 0.55,  storm: false },
    heavy:    { rain: 1.70,  snow: 0,   fog: 0.44, bead: 1.445, storm: false },
    snow:     { rain: 0,     snow: 0.80,fog: 0.18, bead: 0.08,  storm: false },
    storm:    { rain: 1.70,  snow: 0,   fog: 0.48, bead: 1.53,  storm: true  }
  };

  function makeSprite(size, draw) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    draw(c.getContext('2d'), size);
    return c;
  }

  const beadSprite = makeSprite(72, (g, s) => {
    const cx = s / 2, cy = s / 2, r = s * 0.36;
    let gr = g.createRadialGradient(cx, cy + 2, r * 0.25, cx, cy + 2, r * 1.35);
    gr.addColorStop(0, 'rgba(10,30,55,0.10)');
    gr.addColorStop(1, 'rgba(10,30,55,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(cx, cy + 2, r * 1.35, 0, 7); g.fill();
    gr = g.createRadialGradient(cx - r * 0.25, cy - r * 0.32, r * 0.05, cx, cy, r);
    gr.addColorStop(0, 'rgba(238,249,255,0.50)');
    gr.addColorStop(0.55, 'rgba(150,205,240,0.16)');
    gr.addColorStop(0.84, 'rgba(205,235,255,0.34)');
    gr.addColorStop(1, 'rgba(240,250,255,0.06)');
    g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, r, 0, 7); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.78)';
    g.beginPath(); g.ellipse(cx - r * 0.28, cy - r * 0.34, r * 0.17, r * 0.10, -0.6, 0, 7); g.fill();
  });

  const glowSprite = makeSprite(64, (g, s) => {
    const c = s / 2;
    const gr = g.createRadialGradient(c, c, 0, c, c, c);
    gr.addColorStop(0, 'rgba(255,255,255,0.80)');
    gr.addColorStop(0.28, 'rgba(238,248,255,0.52)');
    gr.addColorStop(0.68, 'rgba(210,234,255,0.18)');
    gr.addColorStop(1, 'rgba(210,234,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
  });

  const crystalSprite = makeSprite(96, (g, s) => {
    const c = s / 2, R = s * 0.38;
    const gr = g.createRadialGradient(c, c, 0, c, c, R * 1.3);
    gr.addColorStop(0, 'rgba(255,255,255,0.45)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
    g.strokeStyle = 'rgba(255,255,255,0.82)';
    g.lineWidth = 1.6; g.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      const x = c + Math.cos(a) * R, y = c + Math.sin(a) * R;
      g.beginPath(); g.moveTo(c, c); g.lineTo(x, y); g.stroke();
      for (const t of [0.55, 0.8]) {
        const px = c + Math.cos(a) * R * t, py = c + Math.sin(a) * R * t;
        for (const d of [-1, 1]) {
          const ba = a + d * 0.72, bl = R * 0.22;
          g.beginPath(); g.moveTo(px, py);
          g.lineTo(px + Math.cos(ba) * bl, py + Math.sin(ba) * bl); g.stroke();
        }
      }
    }
  });

  const fogSprite = makeSprite(256, (g, s) => {
    const c = s / 2;
    const gr = g.createRadialGradient(c, c, 0, c, c, c);
    gr.addColorStop(0, 'rgba(198,218,238,0.24)');
    gr.addColorStop(0.55, 'rgba(180,206,232,0.10)');
    gr.addColorStop(1, 'rgba(180,206,232,0)');
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
  });

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    drops = []; flakes = []; beads = []; splashes = []; clouds = [];
    const n = 6;
    for (let i = 0; i < n; i++) {
      clouds.push({
        x: (i / n) * W, y: H * (0.2 + Math.random() * 0.6),
        r: 260 + Math.random() * 260, vx: 6 + Math.random() * 12,
        alpha: 0.35 + Math.random() * 0.4
      });
    }
  }

  function currentEffect() {
    return config.mode === 'auto' ? (weather ? weather.effect : 'clear') : config.mode;
  }

  function targets() {
    const e = EFFECTS[currentEffect()] || EFFECTS.clear;
    const wi = (config.mode === 'auto' && weather) ? (weather.intensity || 0.7) : 1;
    const boost = 0.55 + 0.45 * wi;
    const base = Math.max(110, Math.min(460, (W * H) / 7200));
    const d = Math.max(0.15, Math.min(2.2, config.density));
    return {
      rain: e.rain * boost * d,
      snow: e.snow * boost * d,
      fog: e.fog,
      bead: e.bead * d,
      storm: e.storm,
      base,
      wind: Math.max(0, Math.min(2.5, config.wind))
    };
  }

  function spawnDrop(randomY) {
    const depth = 0.28 + Math.random() * 0.72;
    return {
      x: Math.random() * (W + 260) - 130,
      y: randomY ? Math.random() * H : -30 - Math.random() * 140,
      depth,
      len: (18 + 46 * depth) * (0.8 + Math.random() * 0.45),
      speed: (520 + 680 * depth) * (0.86 + Math.random() * 0.28),
      alpha: 0.20 + 0.42 * depth,
      w: 0.75 + 1.4 * depth
    };
  }

  function spawnFlake(randomY) {
    const depth = 0.25 + Math.random() * 0.75;
    return {
      x: Math.random() * W,
      y: randomY ? Math.random() * H : -20 - Math.random() * 60,
      depth,
      r: (1.7 + 4.5 * depth) * (0.8 + Math.random() * 0.4),
      speed: (26 + 62 * depth) * (0.8 + Math.random() * 0.4),
      swayAmp: 10 + 36 * depth,
      swayFreq: 0.45 + Math.random() * 0.85,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.32 + 0.55 * depth,
      spin: (Math.random() - 0.5) * 0.9,
      angle: Math.random() * Math.PI * 2,
      crystal: depth > 0.72 && Math.random() < 0.46
    };
  }

  function spawnBead(randomY) {
    return {
      x: Math.random() * W,
      y: randomY ? Math.random() * H : -20,
      r: 3 + Math.random() * 6.5,
      vy: 1.5 + Math.random() * 7,
      alpha: 0.35 + Math.random() * 0.45,
      hold: Math.random() * 1.5,
      trail: 0
    };
  }

  function syncCounts(t, dt) {
    const smooth = Math.min(1, dt * 1.7);
    rainLv += (Math.min(t.rain, 3.2) - rainLv) * smooth;
    snowLv += (Math.min(t.snow, 1.5) - snowLv) * smooth;
    beadLv += (Math.min(t.bead, 2.6) - beadLv) * smooth;
    fogLv += (t.fog - fogLv) * smooth;

    const nRain = Math.round(t.base * rainLv);
    const nSnow = Math.round(t.base * 0.78 * snowLv);
    const nBead = Math.round((28 + t.base * 0.12) * beadLv);

    while (drops.length < nRain) drops.push(spawnDrop(true));
    if (drops.length > nRain) drops.length = nRain;
    while (flakes.length < nSnow) flakes.push(spawnFlake(true));
    if (flakes.length > nSnow) flakes.length = nSnow;
    while (beads.length < nBead) beads.push(spawnBead(true));
    if (beads.length > nBead) beads.length = nBead;
  }

  function makeBolt() {
    const startX = W * (0.15 + Math.random() * 0.7);
    const pts = [{ x: startX, y: -10 }];
    let x = startX, y = -10;
    while (y < H * (0.45 + Math.random() * 0.4)) {
      y += 24 + Math.random() * 34;
      x += (Math.random() - 0.5) * 52;
      pts.push({ x, y });
    }
    const branches = [];
    for (let i = 2; i < pts.length - 2; i++) {
      if (Math.random() < 0.24) {
        const p = pts[i];
        const b = [{ x: p.x, y: p.y }];
        let bx = p.x, by = p.y;
        for (let k = 0; k < 3 + Math.floor(Math.random() * 3); k++) {
          bx += (Math.random() < 0.5 ? -1 : 1) * (14 + Math.random() * 28);
          by += 18 + Math.random() * 26;
          b.push({ x: bx, y: by });
        }
        branches.push(b);
      }
    }
    return { pts, branches, dur: 0.42 + Math.random() * 0.25, t: 0 };
  }

  function drawFog(dt, lv) {
    if (lv <= 0.01) return;
    for (const c of clouds) {
      c.x += c.vx * dt;
      if (c.x - c.r > W + 60) c.x = -c.r - 60;
      ctx.globalAlpha = c.alpha * lv;
      const size = c.r * 2;
      ctx.drawImage(fogSprite, c.x - c.r, c.y - c.r, size, size);
    }
    ctx.globalAlpha = 1;
  }

  function drawRain(dt, t, windPx) {
    for (const d of drops) {
      d.y += d.speed * dt;
      d.x += windPx * d.depth * dt;
      if (d.y - d.len > H + 30) {
        if (splashes.length < 90 && Math.random() < 0.22) {
          splashes.push({ x: d.x, y: H - 4 - Math.random() * 34,
            r: 1, max: 9 + Math.random() * 16, t: 0, dur: 0.3 + Math.random() * 0.28 });
        }
        Object.assign(d, spawnDrop(false));
        d.x = Math.random() * (W + 260) - 130;
      }
      if (d.x > W + 160) d.x -= W + 300;
      if (d.x < -160) d.x += W + 300;

      const ratio = windPx / d.speed;
      const x2 = d.x - d.len * ratio;
      const y2 = d.y - d.len;
      const bright = 1 + flash * 1.4;
      ctx.lineCap = 'round';
      ctx.strokeStyle = `rgba(178,218,250,${Math.min(0.6, d.alpha * 0.5 * bright)})`;
      ctx.lineWidth = d.w;
      ctx.beginPath(); ctx.moveTo(x2, y2); ctx.lineTo(d.x, d.y); ctx.stroke();
      ctx.strokeStyle = `rgba(228,244,255,${Math.min(0.85, d.alpha * bright)})`;
      ctx.lineWidth = d.w * 0.8;
      const hx = d.x - (d.x - x2) * 0.42, hy = d.y - (d.y - y2) * 0.42;
      ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(d.x, d.y); ctx.stroke();
    }
  }

  function drawSnow(dt, windPx) {
    for (const f of flakes) {
      f.y += f.speed * dt;
      f.x += (windPx * 0.32 * f.depth + Math.sin(elapsed * f.swayFreq + f.phase) * f.swayAmp) * dt;
      f.angle += f.spin * dt;
      if (f.y - f.r > H + 12) {
        Object.assign(f, spawnFlake(false));
        f.x = Math.random() * W;
      }
      if (f.x > W + 30) f.x = -30;
      if (f.x < -30) f.x = W + 30;
      ctx.globalAlpha = f.alpha;
      const size = f.r * (f.crystal ? 11 : 7.2);
      if (f.crystal) {
        ctx.save();
        ctx.translate(f.x, f.y); ctx.rotate(f.angle);
        ctx.drawImage(crystalSprite, -size / 2, -size / 2, size, size);
        ctx.restore();
      } else {
        ctx.drawImage(glowSprite, f.x - size / 2, f.y - size / 2, size, size);
      }
    }
    ctx.globalAlpha = 1;
  }

  function drawSplashes(dt) {
    for (let i = splashes.length - 1; i >= 0; i--) {
      const s = splashes[i];
      s.t += dt;
      if (s.t >= s.dur) { splashes.splice(i, 1); continue; }
      const p = s.t / s.dur;
      const r = s.r + (s.max - s.r) * p;
      ctx.strokeStyle = `rgba(190,226,255,${(1 - p) * 0.34})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(s.x, s.y, r, r * 0.28, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  function drawBeads(dt) {
    for (const b of beads) {
      if (b.hold > 0) b.hold -= dt;
      else {
        b.y += b.vy * dt;
        b.trail += b.vy * dt;
      }
      if (b.y - b.r > H + 20) Object.assign(b, spawnBead(false));
      if (b.trail > 8) {
        ctx.strokeStyle = `rgba(195,228,250,${b.alpha * 0.10})`;
        ctx.lineWidth = b.r * 0.36;
        ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(b.x, b.y - b.r * 0.4); ctx.lineTo(b.x, b.y - b.trail); ctx.stroke();
      }
      const size = b.r * 3.2;
      ctx.globalAlpha = b.alpha;
      ctx.drawImage(beadSprite, b.x - size / 2, b.y - size / 2, size, size);
    }
    ctx.globalAlpha = 1;
  }

  function drawSnowGround(lv) {
    if (lv <= 0.02) return;
    const g = ctx.createLinearGradient(0, H - 90, 0, H);
    g.addColorStop(0, 'rgba(225,240,255,0)');
    g.addColorStop(1, `rgba(230,244,255,${0.20 * lv})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, H - 90, W, 90);
  }

  function drawLightning(dt, t) {
    if (!t.storm) { bolt = null; flash = 0; return; }
    if (bolt) {
      bolt.t += dt;
      const a = bolt.t < 0.09 ? 1 : (bolt.t < 0.2 ? 0.25 : (bolt.t < 0.3 ? 0.75 : Math.max(0, 1 - (bolt.t - 0.3) / (bolt.dur - 0.3))));
      if (bolt.t >= bolt.dur) bolt = null;
      else {
        ctx.save();
        ctx.shadowColor = 'rgba(170,215,255,0.95)';
        ctx.shadowBlur = 24;
        ctx.strokeStyle = `rgba(232,246,255,${a * 0.9})`;
        ctx.lineWidth = 2.4; ctx.lineJoin = 'round';
        for (const path of [bolt.pts, ...bolt.branches]) {
          ctx.beginPath();
          path.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    if (flash > 0) {
      ctx.fillStyle = `rgba(190,222,255,${flash * 0.32})`;
      ctx.fillRect(0, 0, W, H);
      flash = Math.max(0, flash - dt * 1.6);
    }
    if (t.storm) {
      if (!bolt && Math.random() < dt * 0.055) { bolt = makeBolt(); flash = 0.85; }
      else if (!bolt && Math.random() < dt * 0.06) { flash = 0.32; }
    }
  }

  function drawAmbient() {
    const eff = currentEffect();
    if (eff === 'clear') return;
    const g = ctx.createRadialGradient(W / 2, H * 0.35, Math.min(W, H) * 0.25, W / 2, H / 2, Math.max(W, H) * 0.78);
    if (eff === 'snow') {
      g.addColorStop(0, 'rgba(215,235,255,0)');
      g.addColorStop(1, 'rgba(150,192,235,0.09)');
    } else {
      g.addColorStop(0, 'rgba(120,165,205,0)');
      g.addColorStop(1, 'rgba(45,82,122,0.11)');
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  function frame(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    last = now; elapsed += dt;
    const t = targets();
    syncCounts(t, dt);
    ctx.clearRect(0, 0, W, H);

    const weatherWind = (config.mode === 'auto' && weather && weather.windSpeed)
      ? Math.min(1.4, 0.55 + weather.windSpeed / 34) : 0.85;
    const windPx = 95 * t.wind * weatherWind;

    drawFog(dt, fogLv);
    drawAmbient();
    if (drops.length) drawRain(dt, t, windPx);
    if (flakes.length) drawSnow(dt, windPx);
    if (splashes.length) drawSplashes(dt);
    drawSnowGround(snowLv);
    if (beads.length) drawBeads(dt);
    drawLightning(dt, t);

    requestAnimationFrame(frame);
  }

  function applyConfig() {
    canvas.style.opacity = String(Math.max(0.05, Math.min(1, config.opacity)));
  }

  window.addEventListener('resize', resize);
  window.wd.getState().then(({ config: c, weather: w }) => {
    config = c; weather = w; applyConfig();
  });
  window.wd.on('config:updated', c => { config = c; applyConfig(); });
  window.wd.on('weather:updated', w => { weather = w; });

  resize();
  applyConfig();
  requestAnimationFrame(frame);
})();
