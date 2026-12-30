/* 天气桌面 · Canvas 粒子引擎（雨 / 玻璃附着水珠 / 雪 / 雾 / 雷雨白闪 / 光晕） */
(() => {
  const canvas = document.getElementById('scene');
  const ctx = canvas.getContext('2d', { alpha: true });

  let W = 0, H = 0, DPR = 1;
  let config = { density: 1, wind: 1, opacity: 1, mode: 'auto', halo: true, haloCorner: 'left' };
  let weather = null;
  let drops = [], flakes = [], beads = [], wetTrails = [], clouds = [];
  let haloClouds = [], haloCanvas = null, haloCtx = null;
  let cloudMask = null, cloudMaskCtx = null;
  let flash = 0;
  let rainLv = 0, snowLv = 0, beadLv = 0, fogLv = 0, flakeScale = 1;
  let last = performance.now(), elapsed = 0;

  // flake：雪花尺寸等级（小雪 < 中雪 < 大雪）
  // snow：粒子密度系数，与雨共用同一基数，密度与下雨时同一量级
  // bead：玻璃附着水珠密度；只附着、原地变小消失，不滑落不留雨痕
  const EFFECTS = {
    clear:          { rain: 0,     snow: 0,    flake: 0,    fog: 0.05, bead: 0,    storm: false },
    // 多云介于晴朗与雾气之间，主体视觉是角落光晕被云层时不时完全遮住
    cloudy:         { rain: 0,     snow: 0,    flake: 0,    fog: 0.30, bead: 0,    storm: false },
    // 雾霾/雾气只有低空柔雾，不生成任何雨滴或附着水珠
    fog:            { rain: 0,     snow: 0,    flake: 0,    fog: 0.95, bead: 0,    storm: false },
    light:          { rain: 0.055, snow: 0,    flake: 0,    fog: 0.16, bead: 0.30, storm: false },
    moderate:       { rain: 0.52,  snow: 0,    flake: 0,    fog: 0.22, bead: 0.78, storm: false },
    heavy:          { rain: 1.35,  snow: 0,    flake: 0,    fog: 0.44, bead: 1.35, storm: false },
    'snow-light':   { rain: 0,     snow: 0.56, flake: 0.34, fog: 0.11, bead: 0,    storm: false },
    'snow-moderate':{ rain: 0,     snow: 1.60, flake: 0.54, fog: 0.18, bead: 0,    storm: false }, // 100% ≈ 原大雪 100%
    'snow-heavy':   { rain: 0,     snow: 2.40, flake: 1.00, fog: 0.26, bead: 0,    storm: false }, // 100% ≈ 原大雪 150%
    snow:           { rain: 0,     snow: 1.60, flake: 0.54, fog: 0.18, bead: 0,    storm: false }, // 兼容旧配置的「落雪」
    storm:          { rain: 1.35,  snow: 0,    flake: 0,    fog: 0.48, bead: 1.55, storm: true  }
  };

  function makeSprite(size, draw) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    draw(c.getContext('2d'), size);
    return c;
  }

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

  // 附着水珠：略不规则的有机轮廓 + 柔和通透玻璃折射（不再是规整正圆）
  const beadSprite = makeSprite(96, (g, s) => {
    const cx = s / 2, cy = s / 2, r = s * 0.34;
    // 上缘略收、下缘稍饱满，左右轻微软硬不对称，模拟表面张力附着形态
    const beadPath = () => {
      g.beginPath();
      g.moveTo(cx - r * 0.06, cy - r * 1.06);
      g.bezierCurveTo(cx + r * 0.52, cy - r * 1.08, cx + r * 0.98, cy - r * 0.56, cx + r * 0.96, cy - r * 0.02);
      g.bezierCurveTo(cx + r * 1.06, cy + r * 0.52, cx + r * 0.62, cy + r * 1.08, cx + r * 0.02, cy + r * 1.12);
      g.bezierCurveTo(cx - r * 0.66, cy + r * 1.10, cx - r * 1.04, cy + r * 0.56, cx - r * 0.94, cy + r * 0.02);
      g.bezierCurveTo(cx - r * 0.98, cy - r * 0.54, cx - r * 0.58, cy - r * 1.04, cx - r * 0.06, cy - r * 1.06);
      g.closePath();
    };
    let gr = g.createRadialGradient(cx - r * 0.06, cy + r * 0.18, r * 0.14, cx, cy, r * 1.42);
    gr.addColorStop(0, 'rgba(4,14,28,0.20)');
    gr.addColorStop(0.68, 'rgba(6,22,42,0.08)');
    gr.addColorStop(1, 'rgba(6,22,42,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, r * 1.42, 0, 7); g.fill();

    gr = g.createLinearGradient(0, cy - r, 0, cy + r);
    gr.addColorStop(0, 'rgba(232,247,255,0.50)');
    gr.addColorStop(0.42, 'rgba(134,188,226,0.11)');
    gr.addColorStop(0.82, 'rgba(16,44,74,0.40)');
    gr.addColorStop(1, 'rgba(8,30,56,0.56)');
    g.fillStyle = gr; beadPath(); g.fill();

    g.strokeStyle = 'rgba(224,243,255,0.44)'; g.lineWidth = s * 0.013;
    beadPath(); g.stroke();
    g.strokeStyle = 'rgba(238,250,255,0.34)'; g.lineWidth = s * 0.017;
    g.beginPath(); g.ellipse(cx - r * 0.05, cy + r * 0.14, r * 0.78, r * 0.84, 0.12, 0.15 * Math.PI, 0.85 * Math.PI); g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.76)';
    g.beginPath(); g.ellipse(cx - r * 0.30, cy - r * 0.36, r * 0.17, r * 0.10, -0.6, 0, 7); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.32)';
    g.beginPath(); g.ellipse(cx + r * 0.26, cy - r * 0.14, r * 0.07, r * 0.11, 0.4, 0, 7); g.fill();
  });

  // 摊薄水膜：水珠扩张变淡时铺开的柔光薄层
  const filmSprite = makeSprite(96, (g, s) => {
    const c = s / 2;
    const gr = g.createRadialGradient(c, c, 0, c, c, c);
    gr.addColorStop(0, 'rgba(206,234,255,0.16)');
    gr.addColorStop(0.62, 'rgba(178,218,248,0.07)');
    gr.addColorStop(1, 'rgba(178,218,248,0)');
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
    drops = []; flakes = []; beads = []; wetTrails = []; clouds = [];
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
      bead: e.bead * boost * d,
      fog: e.fog,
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
      // 空中雨丝：细而短促，自然下落，不在屏幕停留
      len: (12 + 26 * depth) * (0.78 + Math.random() * 0.44),
      speed: (480 + 560 * depth) * (0.86 + Math.random() * 0.28),
      alpha: 0.14 + 0.28 * depth,
      w: 0.55 + 0.65 * depth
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

  // 附着水珠的消散过程：均匀蒸发 / 边缘先化 / 分裂成小珠 / 摊成薄水膜 / 阶梯收缩 / 少量短距下滑留淡痕
  const BEAD_MODES = ['evaporate', 'rim', 'split', 'thin', 'pulse', 'slide'];
  const SUB_MODES = ['evaporate', 'rim', 'thin'];

  function smoothstep(x) {
    const v = Math.max(0, Math.min(1, x));
    return v * v * (3 - 2 * v);
  }

  function spawnBead(randomY, x, y, opt) {
    const o = opt || {};
    const r0 = o.r0 != null ? o.r0 : (1.4 + Math.pow(Math.random(), 1.6) * 3.2);
    // 只有较大的水珠才可能分裂或短距下滑，小水珠一律原地收干
    let mode = o.mode;
    if (!mode) {
      if (r0 >= 2.4 && Math.random() < 0.16) mode = 'slide';
      else if (r0 >= 2.8) mode = BEAD_MODES[Math.floor(Math.random() * 5)];
      else mode = ['evaporate', 'rim', 'thin', 'pulse'][Math.floor(Math.random() * 4)];
    }
    return {
      x: x == null ? Math.random() * W : x,
      y: y == null ? (randomY ? Math.random() * H : H * Math.random()) : y,
      r0,
      r: r0 * 0.25,
      alpha0: o.alpha0 != null ? o.alpha0 : (0.64 + Math.random() * 0.28),
      mode,
      // 先短暂凝聚长大，再进入缩小消散
      grow: o.grow != null ? o.grow : (0.35 + Math.random() * 0.95),
      dur: o.dur != null ? o.dur : (2.4 + Math.random() * 3.4),
      t: 0,
      p: 0,
      didSplit: false,
      // 少量下滑水珠的粘滑状态与淡痕
      hold: 0.25 + Math.random() * 1.1,
      slip: 0,
      moving: false,
      vy: 0,
      moved: 0,
      maxMove: 35 + Math.random() * 95,
      lastTrailY: 0,
      squash: 0.84 + Math.random() * 0.30,
      aspect: 0.80 + Math.random() * 0.36,
      tilt: (Math.random() - 0.5) * 0.46,
      phase: Math.random() * Math.PI * 2,
      dead: false
    };
  }

  function syncCounts(t, dt) {
    const smooth = Math.min(1, dt * 1.7);
    rainLv += (Math.min(t.rain, 3.2) - rainLv) * smooth;
    snowLv += (Math.min(t.snow, 3.2) - snowLv) * smooth;
    beadLv += (Math.min(t.bead, 2.6) - beadLv) * smooth;
    flakeScale += (t.flake - flakeScale) * smooth;
    fogLv += (t.fog - fogLv) * smooth;

    const nRain = Math.round(t.base * rainLv);
    const nSnow = Math.round(t.base * snowLv); // 与雨共用基数
    const nBead = Math.round((40 + t.base * 0.20) * beadLv);

    while (drops.length < nRain) drops.push(spawnDrop(true));
    if (drops.length > nRain) drops.length = nRain;
    while (flakes.length < nSnow) flakes.push(spawnFlake(true));
    if (flakes.length > nSnow) flakes.length = nSnow;
    // 切到非降水天气时立即清掉附着水珠与淡痕，不留残留
    if (t.bead <= 0.001) { beads.length = 0; wetTrails.length = 0; }
    const maxBead = Math.round(nBead * 1.4);
    if (beads.length > maxBead) beads.length = maxBead;
    while (beads.length < nBead) beads.push(spawnBead(true));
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
    // 雨滴偶尔附着在玻璃上，随后缩小消失（仅少数大水珠短距下滑并留淡痕）
    if (rainLv > 0.04 && drops.length && beads.length < 240 && Math.random() < dt * rainLv * 6) {
      const d = drops[(Math.random() * drops.length) | 0];
      beads.push(spawnBead(false, d.x, d.y));
    }
  }

  // 淡痕：宽度与水珠直径相当，尾部渐收成细尖，低对比透明水膜，约 1.6 秒自然干掉
  function updateWetTrails(dt) {
    for (let i = wetTrails.length - 1; i >= 0; i--) {
      wetTrails[i].a -= dt * 0.38;
      if (wetTrails[i].a <= 0) wetTrails.splice(i, 1);
    }
  }

  function drawWetTrails() {
    ctx.lineCap = 'round';
    for (const s of wetTrails) {
      const life = Math.max(0, s.a / 0.62);
      // 头部与水珠同宽，向尾部收窄；干涸时宽度保持更久，只缓慢变细
      const taper = 0.07 + 0.93 * Math.pow(s.frac, 1.15);
      const w = Math.max(0.4, s.w * taper * (0.78 + 0.22 * life));
      // 透明水膜主体：几乎无色的暗底，靠两侧极淡的折射高光体现湿润感
      ctx.strokeStyle = `rgba(14,36,62,${(s.a * 0.13).toFixed(3)})`;
      ctx.lineWidth = w;
      ctx.beginPath(); ctx.moveTo(s.x0, s.y0); ctx.lineTo(s.x1, s.y1); ctx.stroke();
      ctx.strokeStyle = `rgba(222,242,255,${(s.a * 0.20).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.3, w * 0.36);
      ctx.beginPath(); ctx.moveTo(s.x0 - w * 0.22, s.y0); ctx.lineTo(s.x1 - w * 0.22, s.y1); ctx.stroke();
      ctx.strokeStyle = `rgba(10,28,50,${(s.a * 0.14).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.3, w * 0.20);
      ctx.beginPath(); ctx.moveTo(s.x0 + w * 0.30, s.y0); ctx.lineTo(s.x1 + w * 0.30, s.y1); ctx.stroke();
    }
  }

  // 附着水珠的消散状态机：绝大多数原地收干，少数大水珠粘滑短距下滑后继续收干
  function updateBeads(dt) {
    for (let i = beads.length - 1; i >= 0; i--) {
      const b = beads[i];
      b.t += dt;
      if (b.t < b.grow) {
        const q = b.t / b.grow;
        b.r = b.r0 * (0.25 + 0.75 * smoothstep(q));
        b.p = 0;
        continue;
      }
      if (b.mode === 'slide') {
        b.hold -= dt;
        if (b.hold > 0) { b.p = 0; continue; }
        b.slip -= dt;
        if (b.slip <= 0) {
          b.moving = !b.moving;
          b.slip = b.moving ? (0.08 + Math.random() * 0.20) : (0.05 + Math.random() * 0.18);
        }
        const target = b.moving ? (18 + b.r * 7) : 0;
        b.vy += (target - b.vy) * Math.min(1, dt * 9);
        const dy = b.vy * dt;
        const px = b.x, py = b.y;
        b.x += Math.sin(b.t * 2.8 + b.phase) * 1.4 * dt;
        b.y += dy;
        b.moved += dy;
        if (b.moved - b.lastTrailY > 2.2) {
          b.lastTrailY = b.moved;
          if (wetTrails.length > 480) wetTrails.splice(0, wetTrails.length - 480);
          wetTrails.push({
            x0: px, y0: py, x1: b.x, y1: b.y - b.r * 0.4,
            a: 0.62, w: Math.max(1.8, b.r * 2.85), frac: Math.min(1, b.moved / b.maxMove)
          });
        }
        if (b.moved >= b.maxMove) {
          // 滑够距离后停下，转为均匀蒸发收干
          b.mode = 'evaporate';
          b.grow = 0;
          b.t = 0;
          b.dur = 1.2 + Math.random() * 1.4;
          b.r = b.r0 * 0.92;
          b.p = 0;
        }
        continue;
      }
      const p = Math.min(1, (b.t - b.grow) / b.dur);
      b.p = p;
      let k = 1;

      if (b.mode === 'evaporate') {
        // 均匀蒸发：圆润地一点点收小
        k = 1 - smoothstep(p) * 0.96;
      } else if (b.mode === 'rim') {
        // 边缘先化开：外圈先淡，中心留一颗亮核最后收掉
        k = 1 - Math.pow(p, 0.85) * 0.92;
      } else if (b.mode === 'thin') {
        // 摊成薄水膜：先略微铺开，再整体淡出
        k = 1 + 0.26 * Math.sin(p * Math.PI) - 0.42 * p * p;
      } else if (b.mode === 'pulse') {
        // 阶梯收缩：停一下、缩一点，分三段收干
        if (p < 0.30) k = 1 - 0.20 * smoothstep(p / 0.30);
        else if (p < 0.62) k = 0.80 - 0.26 * smoothstep((p - 0.30) / 0.32);
        else k = 0.54 * (1 - smoothstep((p - 0.62) / 0.38));
      } else if (b.mode === 'split') {
        // 分裂：中途分成 2~3 颗更小的水珠，各自再缩小消失
        if (!b.didSplit && p >= 0.30) {
          b.didSplit = true;
          const n = 2 + (Math.random() < 0.35 ? 1 : 0);
          const base = b.r * 0.56;
          for (let j = 0; j < n; j++) {
            const a = (j / n) * Math.PI * 2 + Math.random() * 0.9;
            const dist = b.r * (0.55 + Math.random() * 0.45);
            beads.push(spawnBead(false, b.x + Math.cos(a) * dist, b.y + Math.sin(a) * dist, {
              r0: base * (0.75 + Math.random() * 0.4),
              alpha0: b.alpha0 * 0.9,
              mode: SUB_MODES[Math.floor(Math.random() * SUB_MODES.length)],
              grow: 0.10,
              dur: 0.9 + Math.random() * 1.5
            }));
          }
          beads.splice(i, 1);
          continue;
        }
        k = 1 - 0.32 * p;
      }

      b.r = Math.max(0.05, b.r0 * k);
      if (p >= 1) beads.splice(i, 1);
    }
  }

  function drawBeads() {
    for (const b of beads) {
      const p = b.p;
      let alpha = b.alpha0;
      const size = b.r * 2.94; // beadSprite 内水珠半径约占 0.34*s
      const stretch = b.squash;

      if (b.mode === 'evaporate') {
        alpha *= Math.pow(1 - p, 1.25);
      } else if (b.mode === 'rim') {
        alpha *= Math.pow(1 - p, 1.8);
      } else if (b.mode === 'thin') {
        alpha *= Math.pow(1 - p, 1.6);
        const film = size * (1.5 + 0.9 * p);
        ctx.globalAlpha = b.alpha0 * 0.55 * (1 - p);
        ctx.drawImage(filmSprite, b.x - film / 2, b.y - film / 2, film, film);
      } else if (b.mode === 'pulse') {
        alpha *= (1 - p) * (0.88 + 0.12 * Math.sin(p * Math.PI * 8));
      } else if (b.mode === 'split') {
        alpha *= Math.pow(1 - p, 0.9);
      } else if (b.mode === 'slide') {
        alpha *= 0.95; // 下滑阶段保持饱满，停下滑后转为蒸发收干
      }

      if (alpha <= 0.005 || b.r <= 0.08) continue;
      ctx.globalAlpha = Math.min(1, alpha);
      const bw = size * b.aspect, bh = size * stretch;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.tilt);
      ctx.drawImage(beadSprite, -bw / 2, -bh / 2, bw, bh);
      ctx.restore();

      if (b.mode === 'rim') {
        // 边缘化开后仍保留的亮核，随进度一起收小
        const core = Math.max(0.6, b.r * 2.2 * (1 - 0.6 * p));
        ctx.globalAlpha = Math.min(1, b.alpha0 * (0.22 + 0.45 * p) * (1 - p));
        ctx.drawImage(dotSprite, b.x - core / 2, b.y - core / 2, core, core);
      } else if (b.mode === 'split' && !b.didSplit) {
        // 分裂前泛起轻微双凸
        const lobe = size * 0.62, off = b.r * 0.30;
        ctx.globalAlpha = Math.min(1, alpha * 0.45);
        ctx.drawImage(beadSprite, b.x - off - lobe / 2, b.y - lobe / 2, lobe, lobe);
        ctx.drawImage(beadSprite, b.x + off - lobe / 2, b.y - lobe / 2, lobe, lobe);
      }
    }
    ctx.globalAlpha = 1;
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

  function drawSnowGround(lv) {
    if (lv <= 0.02) return;
    const g = ctx.createLinearGradient(0, H - 90, 0, H);
    g.addColorStop(0, 'rgba(225,240,255,0)');
    g.addColorStop(1, `rgba(230,244,255,${Math.min(0.28, 0.20 * lv)})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, H - 90, W, 90);
  }

  // 雷雨只保留整屏白闪（天光骤亮），不再绘制雷电光束特效
  function drawLightning(dt, t) {
    if (!t.storm) { flash = 0; return; }
    if (flash > 0) {
      ctx.fillStyle = `rgba(190,222,255,${flash * 0.32})`;
      ctx.fillRect(0, 0, W, H);
      flash = Math.max(0, flash - dt * 1.6);
    }
    if (Math.random() < dt * 0.055) flash = 0.85;
    else if (Math.random() < dt * 0.06) flash = 0.32;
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
    updateWetTrails(dt);
    drawWetTrails();
    if (beads.length) { updateBeads(dt); drawBeads(); }
    if (flakes.length) drawSnow(dt, windPx);
    drawSnowGround(snowLv);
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
