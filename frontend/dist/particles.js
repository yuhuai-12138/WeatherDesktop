/* 天气桌面 · Canvas 粒子引擎（雨 / 雪 / 雾 / 闪电 / 玻璃水珠 / 光晕） */
(() => {
  const canvas = document.getElementById('scene');
  const ctx = canvas.getContext('2d', { alpha: true });

  let W = 0, H = 0, DPR = 1;
  let config = { density: 1, wind: 1, opacity: 1, mode: 'auto', halo: true, haloCorner: 'left' };
  let weather = null;
  let drops = [], flakes = [], beads = [], splashes = [], micro = [], rings = [], clouds = [];
  let haloClouds = [], haloCanvas = null, haloCtx = null;
  let cloudMask = null, cloudMaskCtx = null;
  let bolt = null, flash = 0;
  let rainLv = 0, snowLv = 0, beadLv = 0, fogLv = 0, flakeScale = 1;
  let last = performance.now(), elapsed = 0;

  // flake：雪花尺寸等级（小雪 < 中雪 < 大雪）
  // snow：粒子密度系数，与雨共用同一基数，密度与下雨时同一量级
  const EFFECTS = {
    clear:          { rain: 0,     snow: 0,    flake: 0,    fog: 0.05, bead: 0,     storm: false },
    // 多云介于晴朗与雾气之间，主体视觉是角落光晕被云层时不时完全遮住
    cloudy:         { rain: 0,     snow: 0,    flake: 0,    fog: 0.30, bead: 0,     storm: false },
    fog:            { rain: 0,     snow: 0,    flake: 0,    fog: 0.95, bead: 0.12,  storm: false },
    light:          { rain: 0.068, snow: 0,    flake: 0,    fog: 0.16, bead: 0.06,  storm: false },
    moderate:       { rain: 0.64,  snow: 0,    flake: 0,    fog: 0.22, bead: 0.55,  storm: false },
    heavy:          { rain: 1.70, snow: 0,    flake: 0,    fog: 0.44, bead: 1.445, storm: false },
    'snow-light':   { rain: 0,     snow: 0.56, flake: 0.34, fog: 0.11, bead: 0.04,  storm: false },
    'snow-moderate':{ rain: 0,     snow: 1.60, flake: 0.54, fog: 0.18, bead: 0.06,  storm: false }, // 100% ≈ 原大雪 100%
    'snow-heavy':   { rain: 0,     snow: 2.40, flake: 1.00, fog: 0.26, bead: 0.10,  storm: false }, // 100% ≈ 原大雪 150%
    snow:           { rain: 0,     snow: 1.60, flake: 0.54, fog: 0.18, bead: 0.06,  storm: false }, // 兼容旧配置的「落雪」
    storm:          { rain: 1.70, snow: 0,    flake: 0,    fog: 0.48, bead: 1.53,  storm: true  }
  };

  function makeSprite(size, draw) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    draw(c.getContext('2d'), size);
    return c;
  }

  // 玻璃上的水珠：上亮下暗的折射水体 + 表面张力亮环 + 镜面高光
  const beadSprite = makeSprite(96, (g, s) => {
    const cx = s / 2, cy = s / 2, r = s * 0.34;
    let gr = g.createRadialGradient(cx, cy + r * 0.18, r * 0.2, cx, cy, r * 1.5);
    gr.addColorStop(0, 'rgba(6,20,38,0.17)');
    gr.addColorStop(0.72, 'rgba(8,26,48,0.08)');
    gr.addColorStop(1, 'rgba(8,26,48,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, r * 1.5, 0, 7); g.fill();

    gr = g.createLinearGradient(0, cy - r, 0, cy + r);
    gr.addColorStop(0, 'rgba(226,244,255,0.30)');
    gr.addColorStop(0.45, 'rgba(120,178,220,0.08)');
    gr.addColorStop(1, 'rgba(12,38,66,0.40)');
    g.fillStyle = gr;
    g.beginPath(); g.ellipse(cx, cy, r, r * 1.06, 0, 0, 7); g.fill();

    g.strokeStyle = 'rgba(214,240,255,0.34)'; g.lineWidth = s * 0.014;
    g.beginPath(); g.ellipse(cx, cy, r * 0.96, r * 1.02, 0, 0, 7); g.stroke();
    g.strokeStyle = 'rgba(235,250,255,0.26)'; g.lineWidth = s * 0.02;
    g.beginPath(); g.ellipse(cx, cy + r * 0.12, r * 0.82, r * 0.88, 0, 0.15 * Math.PI, 0.85 * Math.PI); g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.62)';
    g.beginPath(); g.ellipse(cx - r * 0.32, cy - r * 0.38, r * 0.19, r * 0.11, -0.6, 0, 7); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.26)';
    g.beginPath(); g.ellipse(cx + r * 0.26, cy - r * 0.16, r * 0.08, r * 0.13, 0.4, 0, 7); g.fill();
  });

  // 细雪专用：核心更实、边缘更快衰减，缩小后依然清晰
  const dotSprite = makeSprite(32, (g, s) => {
    const c = s / 2;
    const gr = g.createRadialGradient(c, c, 0, c, c, c);
    gr.addColorStop(0, 'rgba(255,255,255,0.96)');
    gr.addColorStop(0.34, 'rgba(242,250,255,0.62)');
    gr.addColorStop(1, 'rgba(215,238,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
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

  // 光晕与云层的静态配置（resize 时重建，逐帧状态由 elapsed 驱动）
  function initHalo() {
    haloClouds = [];
    for (let i = 0; i < 3; i++) {
      haloClouds.push({
        p: Math.random(),
        speed: 0.016 + Math.random() * 0.017,
        y: -0.02 + Math.random() * 0.15,
        lobes: Array.from({ length: 5 }, (_, j) => ({
          x: (j - 2) * 0.036,
          y: (Math.random() - 0.5) * 0.045,
          rx: 0.042 + Math.random() * 0.035,
          ry: 0.021 + Math.random() * 0.026,
          opacity: 0.74 + Math.random() * 0.23
        }))
      });
    }
  }

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    drops = []; flakes = []; beads = []; splashes = []; micro = []; rings = []; clouds = [];
    const n = 6;
    for (let i = 0; i < n; i++) {
      clouds.push({
        x: (i / n) * W, y: H * (0.2 + Math.random() * 0.6),
        r: 260 + Math.random() * 260, vx: 6 + Math.random() * 12,
        alpha: 0.35 + Math.random() * 0.4
      });
    }
    initHalo();
    if (haloCanvas) { haloCanvas.width = W; haloCanvas.height = H; }
  }

  function currentEffect() {
    return config.mode === 'auto' ? (weather ? weather.effect : 'clear') : config.mode;
  }

  function targets() {
    const eff = currentEffect();
    let e = EFFECTS[eff] || EFFECTS.clear;
    // 多云的视觉主体就是角落光晕：关闭光晕时多云效果一并关闭，退化为晴朗
    if (eff === 'cloudy' && !config.halo) e = EFFECTS.clear;
    const wi = (config.mode === 'auto' && weather) ? (weather.intensity || 0.7) : 1;
    const boost = 0.55 + 0.45 * wi;
    const base = Math.max(110, Math.min(460, (W * H) / 7200));
    const d = Math.max(0.15, Math.min(2.2, config.density));
    return {
      rain: e.rain * boost * d,
      snow: e.snow * boost * d,
      fog: e.fog,
      bead: e.bead * d,
      flake: e.snow > 0 ? e.flake : flakeScale,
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

  // 六角结晶概率：按尺寸等级平方衰减；大雪（s≈1）额外减少三成
  function crystalChance(s) {
    const heavy = Math.max(0, Math.min(1, (s - 0.54) / 0.46));
    return 0.46 * (1 - 0.30 * heavy) * s * s;
  }

  // 雪花按等级缩放：大雪为基准尺寸，小雪/中雪按同一比例缩小
  function spawnFlake(randomY) {
    const depth = 0.25 + Math.random() * 0.75;
    const s = Math.max(0.2, flakeScale);
    return {
      x: Math.random() * W,
      y: randomY ? Math.random() * H : -20 - Math.random() * 60,
      depth,
      r: (1.7 + 4.5 * depth) * (0.8 + Math.random() * 0.4) * s,
      speed: (26 + 62 * depth) * (0.8 + Math.random() * 0.4) * (0.68 + 0.32 * s),
      swayAmp: (10 + 36 * depth) * s,
      swayFreq: 0.45 + Math.random() * 0.85,
      phase: Math.random() * Math.PI * 2,
      alpha: (0.32 + 0.55 * depth) * (0.82 + 0.18 * s),
      spin: (Math.random() - 0.5) * 0.9,
      angle: Math.random() * Math.PI * 2,
      crystal: depth > 0.72 && Math.random() < crystalChance(s)
    };
  }

  // 玻璃水珠状态机：凝聚（pinned）→ 受重力滑落 → 留下湿痕 → 吞并路径上的小水珠
  function spawnBead(randomY, x, y) {
    return {
      x: x == null ? Math.random() * W : x,
      y: y == null ? (randomY ? Math.random() * H : -20) : y,
      r: 1.6 + Math.random() * 2.4,
      rMax: 4.5 + Math.random() * 7,
      vy: 0,
      alpha: 0.38 + Math.random() * 0.38,
      hold: 0.5 + Math.random() * 3.2,
      pinned: true,
      trail: [],
      wobble: Math.random() * Math.PI * 2,
      life: 0,
      dead: false
    };
  }

  function syncCounts(t, dt) {
    const smooth = Math.min(1, dt * 1.7);
    rainLv += (Math.min(t.rain, 3.2) - rainLv) * smooth;
    snowLv += (Math.min(t.snow, 3.2) - snowLv) * smooth;
    flakeScale += (t.flake - flakeScale) * smooth;
    beadLv += (Math.min(t.bead, 2.6) - beadLv) * smooth;
    fogLv += (t.fog - fogLv) * smooth;

    const nRain = Math.round(t.base * rainLv);
    const nSnow = Math.round(t.base * snowLv); // 与雨共用基数
    const nBead = Math.round((28 + t.base * 0.12) * beadLv);

    while (drops.length < nRain) drops.push(spawnDrop(true));
    if (drops.length > nRain) drops.length = nRain;
    while (flakes.length < nSnow) flakes.push(spawnFlake(true));
    if (flakes.length > nSnow) flakes.length = nSnow;
    // 水珠不强制截断：撞击生成、滑落消失由状态机自行平衡，此处只补足基础数量
    while (beads.length < nBead) beads.push(spawnBead(true));
  }

  // ---------- 撞击：飞溅微滴 / 扩散环 / 新水珠 ----------
  function addRing(x, y, max, alpha) {
    if (rings.length < 80) rings.push({ x, y, r: 1, max, alpha, t: 0, dur: 0.3 + Math.random() * 0.24 });
  }

  function addMicro(x, y, n, power) {
    for (let i = 0; i < n && micro.length < 200; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = power * (0.35 + Math.random() * 0.85);
      micro.push({
        x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - power * 0.32,
        r: 0.6 + Math.random() * 1.1, t: 0, dur: 0.22 + Math.random() * 0.32
      });
    }
  }

  function impactAt(x, y) {
    if (beads.length < 150 && Math.random() < 0.7) beads.push(spawnBead(false, x, y));
    addRing(x, y, 10 + Math.random() * 16, 0.5);
    addMicro(x, y, 2 + Math.floor(Math.random() * 4), 60 + Math.random() * 80);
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
          const sx = d.x, sy = H - 4 - Math.random() * 34;
          splashes.push({ x: sx, y: sy, r: 1, max: 9 + Math.random() * 16, t: 0, dur: 0.3 + Math.random() * 0.28 });
          addRing(sx, sy, 12 + Math.random() * 18, 0.38);
          addMicro(sx, sy, 1 + Math.floor(Math.random() * 3), 40 + Math.random() * 65);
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
        // 小雪用实心细点，中雪/大雪用柔和光斑
        const sprite = flakeScale < 0.5 ? dotSprite : glowSprite;
        ctx.drawImage(sprite, f.x - size / 2, f.y - size / 2, size, size);
      }
    }
    ctx.globalAlpha = 1;
  }

  // 落地水花：双层椭圆波纹 + 中心亮斑
  function drawSplashes(dt) {
    for (let i = splashes.length - 1; i >= 0; i--) {
      const s = splashes[i];
      s.t += dt;
      if (s.t >= s.dur) { splashes.splice(i, 1); continue; }
      const p = s.t / s.dur;
      const e = 1 - Math.pow(1 - p, 2);
      const r = s.r + (s.max - s.r) * e;
      ctx.strokeStyle = `rgba(190,226,255,${(1 - p) * 0.30})`;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.ellipse(s.x, s.y, r, r * 0.28, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = `rgba(226,246,255,${(1 - p) * 0.18})`;
      ctx.beginPath(); ctx.ellipse(s.x, s.y, r * 0.55, r * 0.15, 0, 0, Math.PI * 2); ctx.stroke();
      if (p < 0.35) {
        ctx.fillStyle = `rgba(240,250,255,${(0.35 - p) * 0.55})`;
        ctx.beginPath(); ctx.ellipse(s.x, s.y, 2.2, 1, 0, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  // 雨滴击中玻璃时的扩散冲击环
  function drawRings(dt) {
    for (let i = rings.length - 1; i >= 0; i--) {
      const g = rings[i];
      g.t += dt;
      if (g.t >= g.dur) { rings.splice(i, 1); continue; }
      const p = g.t / g.dur, e = 1 - Math.pow(1 - p, 2);
      const r = g.r + (g.max - g.r) * e;
      ctx.strokeStyle = `rgba(216,242,255,${(1 - p) * g.alpha * 0.55})`;
      ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.ellipse(g.x, g.y, r, r * 0.88, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = `rgba(255,255,255,${(1 - p) * g.alpha * 0.22})`;
      ctx.beginPath(); ctx.ellipse(g.x, g.y, r * 0.6, r * 0.52, 0, 0, Math.PI * 2); ctx.stroke();
    }
  }

  // 撞击飞溅的微小水滴（带重力与拖尾）
  function drawMicro(dt) {
    for (let i = micro.length - 1; i >= 0; i--) {
      const m = micro[i];
      m.t += dt;
      if (m.t >= m.dur) { micro.splice(i, 1); continue; }
      const p = m.t / m.dur;
      m.vy += 780 * dt;
      m.x += m.vx * dt; m.y += m.vy * dt;
      const a = (1 - p) * 0.75;
      ctx.lineCap = 'round';
      ctx.strokeStyle = `rgba(220,242,255,${a * 0.55})`;
      ctx.lineWidth = m.r * 0.7;
      ctx.beginPath(); ctx.moveTo(m.x - m.vx * 0.012, m.y - m.vy * 0.012); ctx.lineTo(m.x, m.y); ctx.stroke();
      ctx.fillStyle = `rgba(248,253,255,${a})`;
      ctx.beginPath(); ctx.arc(m.x, m.y, m.r * 0.6, 0, Math.PI * 2); ctx.fill();
    }
  }

  function drawBeads(dt, windPx) {
    for (let i = beads.length - 1; i >= 0; i--) {
      const b = beads[i];
      if (b.dead) { beads.splice(i, 1); continue; }
      b.life += dt;

      if (b.pinned) {
        // 凝聚：水汽慢慢聚成水珠
        b.r = Math.min(b.rMax, b.r + dt * (0.55 + b.r * 0.16));
        b.hold -= dt;
        if (b.hold <= 0 || b.r >= b.rMax) {
          b.pinned = false;
          b.vy = 6 + b.r * 1.8;
          addRing(b.x, b.y, b.r * 2.4, 0.24);
        }
      } else {
        // 滑落：重力加速、轻微横向摆动，并吞并沿途静止的小水珠
        b.vy = Math.min(260, b.vy + (52 + b.r * 9) * dt);
        b.y += b.vy * dt;
        b.x += (Math.sin(b.life * 2.4 + b.wobble) * 4 + windPx * 0.012) * dt;
        if (!b.trail.length || b.y - b.trail[b.trail.length - 1].y > 3.5)
          b.trail.push({ x: b.x, y: b.y - b.r * 0.35, a: 1 });
        for (const o of beads) {
          if (o === b || o.dead || !o.pinned) continue;
          if (Math.abs(o.x - b.x) < (b.r + o.r) * 0.9 && Math.abs(o.y - b.y) < (b.r + o.r) * 1.2) {
            b.r = Math.min(b.rMax * 2.2, b.r + o.r * 0.5);
            b.vy += 8;
            o.dead = true;
          }
        }
      }

      for (let k = b.trail.length - 1; k >= 0; k--) {
        b.trail[k].a -= dt * 0.22;
        if (b.trail[k].a <= 0) b.trail.splice(k, 1);
      }
      if (b.y - b.r > H + 20) { beads.splice(i, 1); continue; }

      // 湿痕：渐隐细线 + 沿途残留的微小水点
      if (b.trail.length > 1) {
        ctx.lineCap = 'round';
        for (let k = 1; k < b.trail.length; k++) {
          const p0 = b.trail[k - 1], p1 = b.trail[k];
          ctx.strokeStyle = `rgba(198,230,252,${Math.min(0.16, p1.a * b.alpha * 0.14)})`;
          ctx.lineWidth = Math.max(0.7, b.r * 0.30 * p1.a);
          ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
        }
        ctx.fillStyle = 'rgba(232,248,255,0.20)';
        for (let k = 0; k < b.trail.length; k += 4) {
          const p = b.trail[k];
          ctx.globalAlpha = p.a * 0.5;
          ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(0.45, b.r * 0.12), 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = 1;
      }

      const size = b.r * 3.3;
      const stretch = b.pinned ? 1 : 1 + Math.min(0.35, b.vy / 700);
      ctx.globalAlpha = b.alpha;
      ctx.drawImage(beadSprite, b.x - size / 2, b.y - size * stretch / 2, size, size * stretch);
    }
    ctx.globalAlpha = 1;
  }

  function drawSnowGround(lv) {
    if (lv <= 0.02) return;
    const g = ctx.createLinearGradient(0, H - 90, 0, H);
    g.addColorStop(0, 'rgba(225,240,255,0)');
    g.addColorStop(1, `rgba(230,244,255,${Math.min(0.28, 0.20 * lv)})`);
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
    // 晴朗 / 多云留给角落光晕，不叠冷色暗角
    if (eff === 'clear' || eff === 'cloudy') return;
    const g = ctx.createRadialGradient(W / 2, H * 0.35, Math.min(W, H) * 0.25, W / 2, H / 2, Math.max(W, H) * 0.78);
    if (eff.startsWith('snow')) {
      g.addColorStop(0, 'rgba(215,235,255,0)');
      g.addColorStop(1, 'rgba(150,192,235,0.09)');
    } else {
      g.addColorStop(0, 'rgba(120,165,205,0)');
      g.addColorStop(1, 'rgba(45,82,122,0.11)');
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  // 柔焦椭圆鬼影（渐变边缘，无硬边）
  function drawGhostOval(cx, cy, rx, ry, angle, color, alpha) {
    haloCtx.save();
    haloCtx.translate(cx, cy);
    haloCtx.rotate(angle);
    haloCtx.scale(1, ry / rx);
    const g = haloCtx.createRadialGradient(0, 0, 0, 0, 0, rx);
    g.addColorStop(0, `rgba(${color},${alpha.toFixed(4)})`);
    g.addColorStop(0.52, `rgba(${color},${(alpha * 0.72).toFixed(4)})`);
    g.addColorStop(0.82, `rgba(${color},${(alpha * 0.34).toFixed(4)})`);
    g.addColorStop(1, `rgba(${color},0)`);
    haloCtx.fillStyle = g;
    haloCtx.fillRect(-rx, -rx, rx * 2, rx * 2);
    haloCtx.restore();
  }

  // 柔焦光圈（空心环，模拟镜头内部反射形成的大光环）
  function drawGhostRing(cx, cy, r, color, alpha) {
    const g = haloCtx.createRadialGradient(cx, cy, r * 0.58, cx, cy, r);
    g.addColorStop(0, `rgba(${color},0)`);
    g.addColorStop(0.45, `rgba(${color},${(alpha * 0.30).toFixed(4)})`);
    g.addColorStop(0.76, `rgba(${color},${alpha.toFixed(4)})`);
    g.addColorStop(0.92, `rgba(${color},${(alpha * 0.35).toFixed(4)})`);
    g.addColorStop(1, `rgba(${color},0)`);
    haloCtx.fillStyle = g;
    haloCtx.fillRect(cx - r, cy - r, r * 2, r * 2);
  }

  // 柔焦多边形鬼影（镜头光圈叶片形状）
  function drawGhostPoly(cx, cy, r, sides, angle, color, alpha) {
    haloCtx.save();
    haloCtx.translate(cx, cy);
    haloCtx.rotate(angle);
    haloCtx.shadowColor = `rgba(${color},${(alpha * 0.85).toFixed(4)})`;
    haloCtx.shadowBlur = r * 0.35;
    const g = haloCtx.createRadialGradient(0, 0, 0, 0, 0, r);
    g.addColorStop(0, `rgba(${color},${alpha.toFixed(4)})`);
    g.addColorStop(0.70, `rgba(${color},${(alpha * 0.62).toFixed(4)})`);
    g.addColorStop(1, `rgba(${color},${(alpha * 0.15).toFixed(4)})`);
    haloCtx.fillStyle = g;
    haloCtx.beginPath();
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2 + Math.PI / sides;
      const x = Math.cos(a) * r, y = Math.sin(a) * r;
      i ? haloCtx.lineTo(x, y) : haloCtx.moveTo(x, y);
    }
    haloCtx.closePath();
    haloCtx.fill();
    haloCtx.restore();
  }

  // 预烘焙连续散射场；沿程雾密度、云隙透光率和横向软边只合成一次。
  let scatterTexture;
  function getScatterTexture() {
    if (scatterTexture) return scatterTexture;
    const tile = document.createElement('canvas');
    tile.width = 384; tile.height = 192;
    const g = tile.getContext('2d');
    const img = g.createImageData(tile.width, tile.height);
    const lobes = [[-0.29, 0.12, 0.74], [-0.035, 0.065, 0.32], [0.16, 0.16, 0.89]];
    for (let iy = 0; iy < tile.height; iy++) {
      const y = iy / (tile.height - 1) * 2 - 1;
      for (let ix = 0; ix < tile.width; ix++) {
        const x = ix / (tile.width - 1);
        const spread = 0.57 + 0.48 * x;
        let light = 0;
        for (const [center, width, strength] of lobes) {
          const q = (y / spread - center) / width;
          light += strength * Math.exp(-0.5 * q * q);
        }
        const density = 0.75 + 0.15 * Math.sin(9 * x + 6 * y) + 0.10 * Math.cos(16 * x - 9 * y);
        const envelope = Math.sin(Math.PI * x) ** 2 * Math.exp(-3 * x);
        const i = (iy * tile.width + ix) * 4;
        img.data[i] = 255; img.data[i + 1] = 243; img.data[i + 2] = 220;
        img.data[i + 3] = 175 * light * density * envelope;
      }
    }
    g.putImageData(img, 0, 0);
    return (scatterTexture = tile);
  }

  // 镜头光晕：左上 / 右上角太阳（白天暖金橙）或月亮（夜间冷蓝）直射镜头的效果。
  // 包含大范围大气散射、白热核心、丁达尔散射光柱、镜头光环，以及沿
  // 「光源 → 屏幕中心」轴线分布的一串彩色鬼影光斑；光源小幅慢速晃动，
  // 光晕整体大小与亮度平滑呼吸；多云时被云层时不时遮住乃至完全消失。
  function drawHalo() {
    const eff = currentEffect();
    if (!config.halo || (eff !== 'clear' && eff !== 'cloudy')) return;

    const isDay = (weather && typeof weather.isDay === 'boolean')
      ? weather.isDay : (new Date().getHours() >= 6 && new Date().getHours() < 18);
    const right = config.haloCorner === 'right';
    const minDim = Math.min(W, H);

    // 光源贴近屏幕角落，小幅慢速漂移（约 1% 短边，避免晃动过大）
    const ox = (right ? W - minDim * 0.055 : minDim * 0.055)
      + Math.sin(elapsed * 0.17 + 0.4) * minDim * 0.009
      + Math.sin(elapsed * 0.29 + 1.8) * minDim * 0.003;
    const oy = minDim * 0.065
      + Math.sin(elapsed * 0.13 + 2.2) * minDim * 0.008
      + Math.sin(elapsed * 0.23 + 0.9) * minDim * 0.003;

    // 光晕大小缓慢变化（约 ±17%），亮度同步轻微呼吸
    const scale = 1 + 0.12 * Math.sin(elapsed * 0.21) + 0.05 * Math.sin(elapsed * 0.37 + 1.1);
    const breathe = eff === 'cloudy' ? 0.90 : 0.90 + 0.10 * Math.sin(elapsed * 0.26 + 0.6);
    const k = isDay ? 1 : 0.84;

    const c = isDay
      ? {
          core: '255,251,240', halo: '255,224,190', inner: '255,214,176', mid: '255,180,124', outer: '255,162,104',
          warm: '255,210,160', gold: '255,226,168', green: '236,236,196', cyan: '196,232,216'
        }
      : {
          core: '248,251,255', halo: '204,218,255', inner: '210,224,255', mid: '156,184,250', outer: '108,142,224',
          warm: '196,210,255', gold: '210,226,255', green: '184,236,236', cyan: '214,198,255'
        };

    if (!haloCanvas) {
      haloCanvas = document.createElement('canvas');
      haloCtx = haloCanvas.getContext('2d');
    }
    if (haloCanvas.width !== W || haloCanvas.height !== H) {
      haloCanvas.width = W; haloCanvas.height = H;
    }
    haloCtx.setTransform(1, 0, 0, 1, 0, 0);
    haloCtx.clearRect(0, 0, W, H);
    haloCtx.globalCompositeOperation = 'lighter';

    const glow = (x, y, rad, stops) => {
      const g = haloCtx.createRadialGradient(x, y, 0, x, y, rad);
      for (const [at, color] of stops) g.addColorStop(at, color);
      haloCtx.fillStyle = g;
      const x0 = Math.max(0, x - rad), y0 = Math.max(0, y - rad);
      const x1 = Math.min(W, x + rad), y1 = Math.min(H, y + rad);
      haloCtx.fillRect(x0, y0, x1 - x0, y1 - y0);
    };

    // 大范围暖色大气散射：把角落附近染成柔和的琥珀色氛围，边缘自然衰减
    const R = minDim * 1.15 * scale;
    glow(ox, oy, R, [
      [0,    `rgba(${c.mid},${(0.22 * k * breathe).toFixed(4)})`],
      [0.24, `rgba(${c.warm},${(0.12 * k * breathe).toFixed(4)})`],
      [0.55, `rgba(${c.outer},${(0.05 * k * breathe).toFixed(4)})`],
      [1,    `rgba(${c.outer},0)`]
    ]);

    // 光源 → 屏幕中心 的轴线，鬼影光斑与斜向光带都沿这条线排布
    const dx = W * 0.5 - ox, dy = H * 0.5 - oy;
    const axis = Math.atan2(dy, dx);
    const ux = Math.cos(axis), uy = Math.sin(axis);

    // 以角落外的 45° 轴为准，不再跟着太阳晃动或从太阳表面向外爆开。
    if (isDay) {
      const outside = minDim * 0.24;
      haloCtx.save();
      haloCtx.translate(right ? W + outside : -outside, -outside);
      haloCtx.scale(right ? -1 : 1, 1);
      haloCtx.rotate(Math.PI / 4);
      haloCtx.globalAlpha = eff === 'clear' ? 0.50 : 0.86;
      const width = minDim * 0.68;
      haloCtx.drawImage(getScatterTexture(), 0, -width * 0.53, minDim * 1.85, width);
      haloCtx.restore();
    }

    // 一串彩色鬼影：位置随光源移动与呼吸，亮度有各自轻微起伏
    const ghosts = [
      { t: 0.46, r: 0.070, type: 'ring', color: c.warm,  a: 0.10 },
      { t: 0.62, r: 0.030, type: 'oval', ratio: 0.60, color: c.gold,  a: 0.15 },
      { t: 0.80, r: 0.024, type: 'poly', sides: 6, color: c.gold,  a: 0.12 },
      { t: 0.98, r: 0.044, type: 'oval', ratio: 0.66, color: c.warm,  a: 0.14 },
      { t: 1.18, r: 0.020, type: 'oval', ratio: 0.55, color: c.cyan,  a: 0.10 },
      { t: 1.38, r: 0.026, type: 'poly', sides: 6, color: c.warm,  a: 0.09 }
    ];
    if (!isDay) ghosts.forEach((g, i) => {
      const dist = minDim * g.t * scale;
      const gx = ox + ux * dist, gy = oy + uy * dist;
      const alpha = g.a * k * breathe * (0.86 + 0.14 * Math.sin(elapsed * (0.25 + i * 0.04) + i * 1.7));
      const r = minDim * g.r * scale;
      if (g.type === 'ring') {
        drawGhostRing(gx, gy, r, g.color, alpha);
      } else if (g.type === 'poly') {
        drawGhostPoly(gx, gy, r, g.sides, axis + Math.sin(elapsed * 0.08 + i) * 0.08, g.color, alpha);
      } else {
        drawGhostOval(gx, gy, r, r * g.ratio, axis - Math.PI * 0.12, g.color, alpha);
      }
    });

    // 主体晕圈与镜头内反射光环
    glow(ox, oy, minDim * 0.38 * scale, [
      [0,    `rgba(${c.inner},${(0.40 * k * breathe).toFixed(4)})`],
      [0.26, `rgba(${c.mid},${(0.18 * k * breathe).toFixed(4)})`],
      [0.60, `rgba(${c.outer},${(0.055 * k * breathe).toFixed(4)})`],
      [1,    `rgba(${c.outer},0)`]
    ]);
    const ringR = minDim * 0.29 * scale;
    const ring = haloCtx.createRadialGradient(ox, oy, ringR * 0.70, ox, oy, ringR * 1.08);
    ring.addColorStop(0, `rgba(${c.warm},0)`);
    ring.addColorStop(0.55, `rgba(${c.warm},${(0.035 * k * breathe).toFixed(4)})`);
    ring.addColorStop(1, `rgba(${c.warm},0)`);
    if (!isDay) {
      haloCtx.fillStyle = ring;
      haloCtx.fillRect(ox - ringR * 1.1, oy - ringR * 1.1, ringR * 2.2, ringR * 2.2);
    }

    // 白热核心：明亮小光点 + 粉白内晕 + 橙红柔焦晕
    glow(ox, oy, minDim * 0.14 * scale, [
      [0,    `rgba(${c.core},${(0.72 * k * breathe).toFixed(4)})`],
      [0.14, `rgba(${c.halo},${(0.46 * k * breathe).toFixed(4)})`],
      [0.42, `rgba(${c.mid},${(0.17 * k * breathe).toFixed(4)})`],
      [1,    `rgba(${c.mid},0)`]
    ]);
    glow(ox, oy, minDim * 0.036 * scale, [
      [0,    `rgba(${c.core},${(0.90 * k * breathe).toFixed(4)})`],
      [0.40, `rgba(${c.core},${(0.52 * k * breathe).toFixed(4)})`],
      [1,    `rgba(${c.inner},0)`]
    ]);

    // 多云时飘过的云团切出柔和阴影，让遮挡更像真实的云层移动
    if (eff === 'cloudy') {
      if (!cloudMask) {
        cloudMask = document.createElement('canvas');
        cloudMaskCtx = cloudMask.getContext('2d');
      }
      if (cloudMask.width !== W || cloudMask.height !== H) {
        cloudMask.width = W; cloudMask.height = H;
      }
      cloudMaskCtx.clearRect(0, 0, W, H);
      const dir = right ? -1 : 1;
      for (const cl of haloClouds) {
        const drift = (cl.p + elapsed * cl.speed) % 1;
        // 离开光晕后淡出，再从画外进入，循环不会突然切换轮廓。
        const fade = Math.min(1, drift * 8, (1 - drift) * 8);
        const x = -0.20 + 0.66 * drift;
        for (const lobe of cl.lobes) {
          cloudMaskCtx.save();
          cloudMaskCtx.translate((right ? W : 0) + dir * minDim * (x + lobe.x), minDim * (cl.y + lobe.y + drift * 0.035));
          cloudMaskCtx.scale(minDim * lobe.rx, minDim * lobe.ry);
          const g = cloudMaskCtx.createRadialGradient(0, 0, 0, 0, 0, 1);
          g.addColorStop(0, `rgba(0,0,0,${lobe.opacity * fade})`);
          g.addColorStop(0.66, `rgba(0,0,0,${lobe.opacity * fade * 0.87})`);
          g.addColorStop(1, 'rgba(0,0,0,0)');
          cloudMaskCtx.fillStyle = g;
          cloudMaskCtx.fillRect(-1, -1, 2, 2);
          cloudMaskCtx.restore();
        }
      }
      // 合并全部云团后统一限制遮光量，重叠处也保留至少 55% 的原始光晕透明度。
      haloCtx.save();
      haloCtx.globalCompositeOperation = 'destination-out';
      haloCtx.globalAlpha = 0.45;
      haloCtx.drawImage(cloudMask, 0, 0);
      haloCtx.restore();
    }
    ctx.drawImage(haloCanvas, 0, 0, W, H);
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
    drawHalo();
    drawAmbient();
    if (drops.length) drawRain(dt, t, windPx);
    // 雨滴持续打在「玻璃」上：生成新水珠、冲击环与飞溅微滴
    if (rainLv > 0.05 && Math.random() < dt * rainLv * 3.2)
      impactAt(Math.random() * W, H * (0.1 + Math.random() * 0.8));
    if (flakes.length) drawSnow(dt, windPx);
    if (rings.length) drawRings(dt);
    if (splashes.length) drawSplashes(dt);
    if (micro.length) drawMicro(dt);
    drawSnowGround(snowLv);
    if (beads.length) drawBeads(dt, windPx);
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
