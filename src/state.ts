// App state and its compact URL-hash encoding (bookmarkable, shareable).
import type { LonLat } from './geo';
import type { Certificate } from './rules';

export interface Waypoint { lonlat: LonLat; alt: number }

export interface Settings {
  margin: number;
  corridor: number;
  speed: number;
  interval: number;
  fps: number;
  drone: string;
  ratedMin: number;
  cert: Certificate;
  micro: boolean;
  vlos: number;
  date: string; // YYYY-MM-DD for weather/sun
}

export interface AppState {
  wps: Waypoint[];
  pilot: LonLat | null;
  s: Settings;
}

export const DEFAULTS: Settings = {
  margin: 15,
  corridor: 10,
  speed: 1.5,
  interval: 2,
  fps: 30,
  drone: 'mini5pro',
  ratedMin: 36,
  cert: 'none',
  micro: true,
  vlos: 1000,
  date: '',
};

const f5 = (n: number) => String(Math.round(n * 1e5) / 1e5);
const certCode: Record<Certificate, string> = { none: 'n', basic: 'b', advanced: 'a' };

export function encodeState(st: AppState): string {
  const q = new URLSearchParams();
  if (st.wps.length) q.set('r', st.wps.map((w) => `${f5(w.lonlat[1])},${f5(w.lonlat[0])},${Math.round(w.alt * 10) / 10}`).join(';'));
  if (st.pilot) q.set('p', `${f5(st.pilot[1])},${f5(st.pilot[0])}`);
  const d = DEFAULTS, s = st.s;
  const put = (k: string, v: string | number | boolean, dv: string | number | boolean) => { if (v !== dv) q.set(k, String(v)); };
  put('m', s.margin, d.margin);
  put('c', s.corridor, d.corridor);
  put('v', s.speed, d.speed);
  put('i', s.interval, d.interval);
  put('f', s.fps, d.fps);
  put('d', s.drone, d.drone);
  put('t', s.ratedMin, d.ratedMin);
  put('cert', certCode[s.cert], certCode[d.cert]);
  put('micro', s.micro ? 1 : 0, d.micro ? 1 : 0);
  put('los', s.vlos, d.vlos);
  if (s.date) q.set('date', s.date);
  return q.toString();
}

export function decodeState(hash: string): AppState {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const num = (k: string, dv: number) => {
    const v = parseFloat(q.get(k) ?? '');
    return isFinite(v) ? v : dv;
  };
  const wps: Waypoint[] = [];
  for (const part of (q.get('r') ?? '').split(';')) {
    const [lat, lon, alt] = part.split(',').map(Number);
    if (isFinite(lat) && isFinite(lon)) wps.push({ lonlat: [lon, lat], alt: isFinite(alt) ? alt : 60 });
  }
  let pilot: LonLat | null = null;
  const p = (q.get('p') ?? '').split(',').map(Number);
  if (p.length === 2 && p.every(isFinite)) pilot = [p[1], p[0]];
  const cert = ({ n: 'none', b: 'basic', a: 'advanced' } as const)[q.get('cert') as 'n' | 'b' | 'a'] ?? DEFAULTS.cert;
  return {
    wps,
    pilot,
    s: {
      margin: num('m', DEFAULTS.margin),
      corridor: num('c', DEFAULTS.corridor),
      speed: num('v', DEFAULTS.speed),
      interval: num('i', DEFAULTS.interval),
      fps: num('f', DEFAULTS.fps),
      drone: q.get('d') ?? DEFAULTS.drone,
      ratedMin: num('t', DEFAULTS.ratedMin),
      cert,
      micro: q.has('micro') ? q.get('micro') === '1' : DEFAULTS.micro,
      vlos: num('los', DEFAULTS.vlos),
      date: q.get('date') ?? '',
    },
  };
}
