// The bench scene: sky, terrain, pad and the lander, drawn from one telemetry sample.
// The camera zooms with altitude so the lander is visible high up and the touchdown is close.

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

export class Scene {
  constructor(canvas) {
    this.c = canvas;
    this.ctx = canvas.getContext("2d");
    const r = rng(7);
    this.stars = Array.from({ length: 160 }, () => ({ x: r(), y: r(), s: r() * 1.3 + 0.2, a: r() * 0.6 + 0.2 }));
    this.rocks = Array.from({ length: 90 }, () => ({ x: (r() - 0.5) * 2400, w: 4 + r() * 22, h: 1 + r() * 7 }));
    this.trail = [];
    this.cam = { x: 0, scale: 1 };
    this.fit();
    new ResizeObserver(() => this.fit()).observe(canvas);
  }

  fit() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const { width, height } = this.c.getBoundingClientRect();
    this.w = width; this.h = height;
    this.c.width = Math.round(width * dpr); this.c.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.last) this.draw(this.last.s, this.last.opts);
  }

  reset() { this.trail = []; this.cam = { x: 0, scale: 1 }; }

  draw(s, opts = {}) {
    this.last = { s, opts };
    const { ctx, w, h } = this;
    const ground = h - 54;
    if (!s) s = { x: -120, y: 800, theta_deg: 0, thrust: 0, torque_cmd: 0, wind: 0 };

    // camera: fit altitude + some sky; follow the lander sideways, drift towards the pad low down
    const span = Math.max(36, s.y * 1.25 + 30);
    const target = Math.min(9, Math.max(0.42, (ground - 30) / span));
    this.cam.scale += (target - this.cam.scale) * (opts.snap ? 1 : 0.15);
    const k = this.cam.scale;
    const camTarget = s.x * Math.min(1, s.y / 80) + s.x * 0.35 * (1 - Math.min(1, s.y / 80));
    this.cam.x += (camTarget - this.cam.x) * (opts.snap ? 1 : 0.15);
    const X = (x) => w / 2 + (x - this.cam.x) * k;
    const Y = (y) => ground - y * k;

    // sky
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, "#04060c"); sky.addColorStop(0.75, "#0a1424"); sky.addColorStop(1, "#13233b");
    ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);
    for (const st of this.stars) {
      ctx.globalAlpha = st.a; ctx.fillStyle = "#cfe0ff";
      ctx.fillRect(((st.x * w - this.cam.x * 0.02 * k) % w + w) % w, st.y * (ground - 20), st.s, st.s);
    }
    ctx.globalAlpha = 1;
    // a far planet for depth
    ctx.fillStyle = "#1c2c4a"; ctx.beginPath(); ctx.arc(w * 0.82, h * 0.2, 34, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#04060c"; ctx.beginPath(); ctx.arc(w * 0.82 + 12, h * 0.2 - 6, 31, 0, Math.PI * 2); ctx.fill();

    // ground
    const g = ctx.createLinearGradient(0, ground, 0, h);
    g.addColorStop(0, "#2a2f3a"); g.addColorStop(1, "#151820");
    ctx.fillStyle = g; ctx.fillRect(0, ground, w, h - ground);
    ctx.fillStyle = "#3a404d";
    for (const r of this.rocks) {
      const rx = X(r.x); if (rx < -60 || rx > w + 60) continue;
      ctx.beginPath(); ctx.ellipse(rx, ground + 1, r.w * Math.min(k, 3) / 2, r.h * Math.min(k, 3) / 2, 0, Math.PI, 0); ctx.fill();
    }
    ctx.fillStyle = "#4b5263"; ctx.fillRect(0, ground, w, 1.5);

    // pad with lights
    const half = opts.padHalf || 12;
    ctx.fillStyle = "#59606f"; ctx.fillRect(X(-half), ground - 3, half * 2 * k, 5);
    ctx.fillStyle = "#e6ebf3"; ctx.fillRect(X(-half), ground - 3, half * 2 * k, 1.2);
    const blink = (Math.floor(performance.now() / 500) % 2) ? "#ff8a3d" : "#7a3d14";
    for (const sx of [-half, half]) { ctx.fillStyle = blink; ctx.beginPath(); ctx.arc(X(sx), ground - 5, 2.4, 0, Math.PI * 2); ctx.fill(); }
    ctx.strokeStyle = "#ffffff22"; ctx.setLineDash([4, 6]);
    ctx.beginPath(); ctx.moveTo(X(0), ground - 4); ctx.lineTo(X(0), 0); ctx.stroke(); ctx.setLineDash([]);

    // trail
    if (opts.trail !== false) {
      const last = this.trail[this.trail.length - 1];
      if (!last || Math.hypot(last.x - s.x, last.y - s.y) > 0.6) this.trail.push({ x: s.x, y: s.y });
      if (this.trail.length > 800) this.trail.shift();
      ctx.strokeStyle = "#35d0ba55"; ctx.lineWidth = 1.5; ctx.beginPath();
      this.trail.forEach((p, i) => (i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y))));
      ctx.stroke(); ctx.lineWidth = 1;
    }

    // the lander: real size is ~4 m; never smaller than 22 px so it stays readable high up
    const px = Math.max(30, 4.2 * k);
    const lx = X(s.x), ly = Y(s.y);
    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate((s.theta_deg || 0) * Math.PI / 180);
    const u = px / 4.2;
    // flame
    const thrust = Math.max(0, (s.thrust || 0) / 7000);
    if (thrust > 0.01) {
      const flick = 0.85 + Math.random() * 0.3;
      const len = (1.2 + thrust * 4.8) * u * flick;
      const fg = ctx.createLinearGradient(0, 0.4 * u, 0, 0.4 * u + len);
      fg.addColorStop(0, "#fff4d6"); fg.addColorStop(0.25, "#ffb366"); fg.addColorStop(1, "#ff5a1f00");
      ctx.fillStyle = fg;
      ctx.beginPath(); ctx.moveTo(-0.45 * u, 0.4 * u); ctx.quadraticCurveTo(0, 0.4 * u + len * 1.15, 0.45 * u, 0.4 * u); ctx.fill();
      ctx.globalAlpha = 0.25 * thrust; ctx.fillStyle = "#ff8a3d";
      ctx.beginPath(); ctx.arc(0, 0.6 * u, 2.2 * u, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1;
    }
    // rcs puffs
    const tq = s.torque_cmd || 0;
    if (Math.abs(tq) > 0.15) {
      ctx.fillStyle = "#dbeafe"; ctx.globalAlpha = Math.min(0.8, Math.abs(tq));
      const side = tq > 0 ? -1 : 1;
      ctx.beginPath(); ctx.arc(side * 1.55 * u, -1.9 * u, 0.32 * u, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
    }
    // legs
    ctx.strokeStyle = "#aeb8c8"; ctx.lineWidth = Math.max(1.2, 0.16 * u); ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(-0.9 * u, -0.6 * u); ctx.lineTo(-1.9 * u, 0.55 * u); ctx.moveTo(0.9 * u, -0.6 * u); ctx.lineTo(1.9 * u, 0.55 * u); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-2.3 * u, 0.55 * u); ctx.lineTo(-1.5 * u, 0.55 * u); ctx.moveTo(1.5 * u, 0.55 * u); ctx.lineTo(2.3 * u, 0.55 * u); ctx.stroke();
    // engine bell
    ctx.fillStyle = "#6b7383";
    ctx.beginPath(); ctx.moveTo(-0.3 * u, -0.4 * u); ctx.lineTo(0.3 * u, -0.4 * u); ctx.lineTo(0.5 * u, 0.42 * u); ctx.lineTo(-0.5 * u, 0.42 * u); ctx.fill();
    // body
    const bg = ctx.createLinearGradient(-1.3 * u, 0, 1.3 * u, 0);
    bg.addColorStop(0, "#d9dfe8"); bg.addColorStop(1, "#8d97a8");
    ctx.fillStyle = bg;
    ctx.beginPath(); ctx.roundRect(-1.3 * u, -1.5 * u, 2.6 * u, 1.15 * u, 0.25 * u); ctx.fill();
    ctx.fillStyle = "#c9a227";
    ctx.beginPath(); ctx.roundRect(-1.0 * u, -0.45 * u, 2.0 * u, 0.22 * u, 0.08 * u); ctx.fill();
    // cabin
    ctx.fillStyle = "#e6ebf3";
    ctx.beginPath(); ctx.moveTo(-0.85 * u, -1.5 * u); ctx.lineTo(-0.55 * u, -2.35 * u); ctx.lineTo(0.55 * u, -2.35 * u); ctx.lineTo(0.85 * u, -1.5 * u); ctx.fill();
    ctx.fillStyle = "#35d0ba"; ctx.beginPath(); ctx.roundRect(-0.35 * u, -2.12 * u, 0.7 * u, 0.42 * u, 0.1 * u); ctx.fill();
    ctx.restore();

    // shadow
    if (s.y < 120) {
      ctx.fillStyle = `rgba(0,0,0,${0.45 * (1 - s.y / 120)})`;
      ctx.beginPath(); ctx.ellipse(lx, ground + 1, px * 0.55, 3, 0, 0, Math.PI * 2); ctx.fill();
    }

    // wind arrow
    const wind = s.wind || 0;
    ctx.fillStyle = "#8a96a8"; ctx.font = "11px ui-monospace, monospace"; ctx.textAlign = "right";
    ctx.fillText(`wind ${wind >= 0 ? "→" : "←"} ${Math.abs(wind).toFixed(1)} m/s`, w - 14, 22);
    // scale bar
    const meters = [1, 2, 5, 10, 20, 50, 100, 200].find((m) => m * k > 50) || 500;
    ctx.strokeStyle = "#8a96a8"; ctx.beginPath(); ctx.moveTo(w - 14 - meters * k, h - 18); ctx.lineTo(w - 14, h - 18); ctx.stroke();
    ctx.fillText(`${meters} m`, w - 14, h - 24);
    ctx.textAlign = "left";
  }
}
