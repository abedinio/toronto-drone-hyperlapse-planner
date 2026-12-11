// Canvas height-profile chart. Heights are shown relative to takeoff (what the drone app displays).
import type { ProfilePoint } from './profile';
import { ceilingMsl, type Certificate } from './rules';

export interface ChartData {
  profile: ProfilePoint[];
  takeoffElev: number;
  margin: number;
  cert: Certificate;
}

const C = {
  ground: '#8d6e4f',
  building: '#9aa3ad',
  margin: '#e8a33d',
  flight: '#1f7aec',
  conflict: '#e53935',
  ceiling: '#b14bd1',
  grid: 'rgba(127,127,127,0.25)',
  text: getComputedStyle(document.documentElement).getPropertyValue('--fg') || '#222',
};

export class ProfileChart {
  private ctx: CanvasRenderingContext2D;
  private data: ChartData | null = null;
  private hover = -1;
  private geom = { l: 44, r: 10, t: 10, b: 24, w: 0, h: 0, xMax: 1, yMin: 0, yMax: 1 };

  constructor(private canvas: HTMLCanvasElement, private tip: HTMLElement, private onHover: (i: number) => void) {
    this.ctx = canvas.getContext('2d')!;
    new ResizeObserver(() => this.draw()).observe(canvas);
    const move = (e: PointerEvent) => {
      if (!this.data?.profile.length) return;
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const d = ((x - this.geom.l) / this.geom.w) * this.geom.xMax;
      const pr = this.data.profile;
      let best = 0;
      for (let i = 0; i < pr.length; i++) if (Math.abs(pr[i].dist - d) < Math.abs(pr[best].dist - d)) best = i;
      this.hover = best;
      this.draw();
      this.onHover(best);
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerdown', move);
    canvas.addEventListener('pointerleave', () => { this.hover = -1; this.draw(); this.onHover(-1); });
  }

  set(data: ChartData | null) { this.data = data; this.hover = -1; this.draw(); }

  draw() {
    const cv = this.canvas, dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    cv.width = W * dpr; cv.height = H * dpr;
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    C.text = getComputedStyle(document.documentElement).getPropertyValue('--fg').trim() || '#222';
    const d = this.data;
    if (!d || d.profile.length < 2) {
      ctx.fillStyle = C.text; ctx.font = '13px system-ui'; ctx.textAlign = 'center';
      ctx.fillText('Set A and B on the map to see the height profile', W / 2, H / 2);
      this.tip.hidden = true;
      return;
    }
    const pr = d.profile, T = d.takeoffElev;
    const g = this.geom;
    g.w = W - g.l - g.r; g.h = H - g.t - g.b;
    g.xMax = pr[pr.length - 1].dist || 1;
    let lo = Infinity, hi = -Infinity;
    for (const p of pr) {
      lo = Math.min(lo, p.ground - T);
      hi = Math.max(hi, p.flightMsl - T, p.obstacleTop + d.margin - T);
    }
    lo = Math.floor((lo - 5) / 10) * 10; hi = Math.ceil((hi + 10) / 10) * 10;
    g.yMin = lo; g.yMax = hi;
    const X = (m: number) => g.l + (m / g.xMax) * g.w;
    const Y = (h: number) => g.t + g.h - ((h - lo) / (hi - lo)) * g.h;

    // grid + axes
    ctx.font = '11px system-ui'; ctx.fillStyle = C.text; ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
    const ystep = niceStep((hi - lo) / 5);
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let v = Math.ceil(lo / ystep) * ystep; v <= hi; v += ystep) {
      ctx.beginPath(); ctx.moveTo(g.l, Y(v)); ctx.lineTo(W - g.r, Y(v)); ctx.stroke();
      ctx.fillText(`${v} m`, g.l - 4, Y(v));
    }
    const xstep = niceStep(g.xMax / 5);
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let v = 0; v <= g.xMax; v += xstep) ctx.fillText(v >= 1000 ? `${(v / 1000).toFixed(1)} km` : `${v} m`, X(v), H - g.b + 6);

    const area = (top: (p: ProfilePoint) => number, base: (p: ProfilePoint) => number, color: string) => {
      ctx.beginPath();
      pr.forEach((p, i) => (i ? ctx.lineTo(X(p.dist), Y(top(p))) : ctx.moveTo(X(p.dist), Y(top(p)))));
      for (let i = pr.length - 1; i >= 0; i--) ctx.lineTo(X(pr[i].dist), Y(base(pr[i])));
      ctx.closePath(); ctx.fillStyle = color; ctx.fill();
    };
    area((p) => p.obstacleTop - T, (p) => p.ground - T, C.building);
    area((p) => p.ground - T, () => lo, C.ground);

    const line = (f: (p: ProfilePoint) => number, color: string, dash: number[] = [], w = 1.5) => {
      ctx.beginPath(); ctx.setLineDash(dash); ctx.strokeStyle = color; ctx.lineWidth = w;
      pr.forEach((p, i) => (i ? ctx.lineTo(X(p.dist), Y(f(p))) : ctx.moveTo(X(p.dist), Y(f(p)))));
      ctx.stroke(); ctx.setLineDash([]);
    };
    line((p) => p.obstacleTop + d.margin - T, C.margin, [5, 4]);
    line((p) => ceilingMsl(p, d.cert) - T, C.ceiling, [2, 4]);

    // flight line, red where in conflict
    ctx.lineWidth = 3;
    for (let i = 1; i < pr.length; i++) {
      ctx.strokeStyle = pr[i].conflict || pr[i - 1].conflict ? C.conflict : C.flight;
      ctx.beginPath(); ctx.moveTo(X(pr[i - 1].dist), Y(pr[i - 1].flightMsl - T)); ctx.lineTo(X(pr[i].dist), Y(pr[i].flightMsl - T)); ctx.stroke();
    }
    // conflict shading
    ctx.fillStyle = 'rgba(229,57,53,0.12)';
    for (let i = 1; i < pr.length; i++) if (pr[i].conflict) ctx.fillRect(X(pr[i - 1].dist), g.t, X(pr[i].dist) - X(pr[i - 1].dist), g.h);

    // hover
    if (this.hover >= 0) {
      const p = pr[this.hover];
      ctx.strokeStyle = C.text; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(X(p.dist), g.t); ctx.lineTo(X(p.dist), g.t + g.h); ctx.stroke();
      this.tip.hidden = false;
      this.tip.innerHTML =
        `<b>${Math.round(p.dist)} m</b> · flight ${Math.round(p.flightMsl - T)} m (AGL ${Math.round(p.agl)})<br>` +
        `ground ${Math.round(p.ground - T)} · top ${Math.round(p.obstacleTop - T)} · clearance <b style="color:${p.conflict ? C.conflict : 'inherit'}">${Math.round(p.clearance)} m</b>`;
      const left = Math.min(W - this.tip.offsetWidth - 4, Math.max(4, X(p.dist) - this.tip.offsetWidth / 2));
      this.tip.style.left = `${left}px`;
    } else this.tip.hidden = true;
  }
}

function niceStep(raw: number): number {
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
  const n = raw / p;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p;
}
