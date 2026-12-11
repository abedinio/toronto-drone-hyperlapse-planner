// Browser-side data access: building tiles + DEM from PMTiles, static GeoJSON overlays.
import { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { type LonLat, lonLatToTile, makeLocal } from './geo';
import type { Building } from './profile';
import type { Aerodrome, ParkPoly } from './rules';

const BASE = import.meta.env.BASE_URL + 'data/';
export const BUILDINGS_URL = BASE + 'buildings.pmtiles';
export const DEM_URL = BASE + 'dem.pmtiles';
export const BUILDING_Z = 15;
export const DEM_Z = 14;
export const BUILDING_SOURCES: Record<number, string> = {
  0: 'City of Toronto 3D Massing (2026)',
};

export const buildingsPm = new PMTiles(BUILDINGS_URL);
export const demPm = new PMTiles(DEM_URL);

// ---------- buildings ----------
const tileCache = new Map<string, Promise<Building[]>>();

async function loadBuildingTile(x: number, y: number): Promise<Building[]> {
  const res = await buildingsPm.getZxy(BUILDING_Z, x, y);
  if (!res?.data) return [];
  const vt = new VectorTile(new PbfReader(new Uint8Array(res.data)));
  const layer = vt.layers['buildings'];
  if (!layer) return [];
  const out: Building[] = [];
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    const gj = f.toGeoJSON(x, y, BUILDING_Z);
    const p = f.properties as Record<string, number>;
    const polys: LonLat[][][] =
      gj.geometry.type === 'Polygon' ? [gj.geometry.coordinates as LonLat[][]]
      : gj.geometry.type === 'MultiPolygon' ? (gj.geometry.coordinates as LonLat[][][]) : [];
    for (const rings of polys)
      out.push({
        id: p.id,
        rings,
        height: p.h > 0 ? p.h : null,
        baseElev: p.b ?? null,
        source: BUILDING_SOURCES[p.s ?? 0],
      });
  }
  return out;
}

/** All building parts within `bufferM` of the route. */
export async function buildingsNear(route: LonLat[], bufferM: number): Promise<Building[]> {
  if (!route.length) return [];
  const L = makeLocal(route[0]);
  const xs = route.map((p) => L.fwd(p));
  const [lo, la] = [Math.min(...xs.map((p) => p[0])) - bufferM, Math.min(...xs.map((p) => p[1])) - bufferM];
  const [hi, ha] = [Math.max(...xs.map((p) => p[0])) + bufferM, Math.max(...xs.map((p) => p[1])) + bufferM];
  const sw = L.inv(lo, la), ne = L.inv(hi, ha);
  const [x0, y1] = lonLatToTile(sw[0], sw[1], BUILDING_Z).map(Math.floor);
  const [x1, y0] = lonLatToTile(ne[0], ne[1], BUILDING_Z).map(Math.floor);
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) throw new Error('Route area too large (max ~15 km).');
  // Only fetch tiles near the polyline, not the whole bbox.
  const want: [number, number][] = [];
  const tileM = 40075016 * Math.cos((route[0][1] * Math.PI) / 180) / 2 ** BUILDING_Z;
  const pad = bufferM + tileM;
  for (let x = x0; x <= x1; x++)
    for (let y = y0; y <= y1; y++) {
      const c = L.fwd(tileCenter(x, y));
      if (distToPolyline(c, xs) <= pad) want.push([x, y]);
    }
  const lists = await Promise.all(
    want.map(([x, y]) => {
      const k = `${x}/${y}`;
      if (!tileCache.has(k)) tileCache.set(k, loadBuildingTile(x, y).catch(() => []));
      return tileCache.get(k)!;
    }),
  );
  return lists.flat();
}

function tileCenter(x: number, y: number): LonLat {
  const n = 2 ** BUILDING_Z;
  const lon = ((x + 0.5) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI;
  return [lon, lat];
}

function distToPolyline(p: [number, number], line: [number, number][]): number {
  if (line.length === 1) return Math.hypot(p[0] - line[0][0], p[1] - line[0][1]);
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], [bx, by] = line[i];
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L2)) : 0;
    best = Math.min(best, Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy));
  }
  return best;
}

// ---------- DEM (terrarium-encoded PNG tiles) ----------
interface DemTile { w: number; h: number; px: Uint8ClampedArray }
const demCache = new Map<string, Promise<DemTile | null>>();
const AWS_TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';

async function decodePng(buf: ArrayBuffer | Blob): Promise<DemTile> {
  const blob = buf instanceof Blob ? buf : new Blob([buf], { type: 'image/png' });
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  return { w: bmp.width, h: bmp.height, px: ctx.getImageData(0, 0, bmp.width, bmp.height).data };
}

function loadDem(kind: 'city' | 'aws', x: number, y: number): Promise<DemTile | null> {
  const k = `${kind}/${x}/${y}`;
  if (!demCache.has(k)) {
    const p = (async () => {
      if (kind === 'city') {
        const r = await demPm.getZxy(DEM_Z, x, y);
        return r?.data ? decodePng(r.data) : null;
      }
      const r = await fetch(`${AWS_TERRARIUM}/${DEM_Z}/${x}/${y}.png`);
      return r.ok ? decodePng(await r.blob()) : null;
    })().catch(() => null);
    demCache.set(k, p);
  }
  return demCache.get(k)!;
}

function readPx(t: DemTile, i: number, j: number): number | null {
  i = Math.max(0, Math.min(t.w - 1, i));
  j = Math.max(0, Math.min(t.h - 1, j));
  const o = (j * t.w + i) * 4;
  if (t.px[o + 3] < 255) return null; // transparent = no data
  return t.px[o] * 256 + t.px[o + 1] + t.px[o + 2] / 256 - 32768;
}

function bilinear(t: DemTile, fx: number, fy: number): number | null {
  const x = fx * t.w - 0.5, y = fy * t.h - 0.5;
  const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j;
  const a = readPx(t, i, j), b = readPx(t, i + 1, j), c = readPx(t, i, j + 1), d = readPx(t, i + 1, j + 1);
  if (a == null || b == null || c == null || d == null) return a ?? b ?? c ?? d;
  return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
}

export interface GroundSampler {
  (p: LonLat): number;
  /** fraction of samples that fell back to the coarse global DEM */
  fallbackShare: () => number;
}

/** Pre-load DEM tiles for the given points, then return a synchronous sampler. */
export async function groundSampler(points: LonLat[]): Promise<GroundSampler> {
  const keys = new Set<string>();
  for (const p of points) {
    const [x, y] = lonLatToTile(p[0], p[1], DEM_Z).map(Math.floor);
    keys.add(`${x}/${y}`);
  }
  const city = new Map<string, DemTile | null>();
  const aws = new Map<string, DemTile | null>();
  await Promise.all(
    [...keys].map(async (k) => {
      const [x, y] = k.split('/').map(Number);
      const t = await loadDem('city', x, y);
      city.set(k, t);
      aws.set(k, await loadDem('aws', x, y)); // always load: needed where city tile has holes
    }),
  );
  let total = 0, fb = 0;
  const f = ((p: LonLat) => {
    const [tx, ty] = lonLatToTile(p[0], p[1], DEM_Z);
    const x = Math.floor(tx), y = Math.floor(ty), k = `${x}/${y}`;
    total++;
    const c = city.get(k);
    const v = c ? bilinear(c, tx - x, ty - y) : null;
    if (v != null) return v;
    fb++;
    const a = aws.get(k);
    return (a && bilinear(a, tx - x, ty - y)) ?? 76; // 76 m ≈ Lake Ontario level
  }) as GroundSampler;
  f.fallbackShare = () => (total ? fb / total : 0);
  return f;
}

// ---------- overlays ----------
export async function loadAerodromes(): Promise<Aerodrome[]> {
  const r = await fetch(BASE + 'aerodromes.json');
  return r.ok ? r.json() : [];
}

export async function loadParks(): Promise<{ geojson: GeoJSON.FeatureCollection; parks: ParkPoly[] }> {
  const r = await fetch(BASE + 'parks.geojson');
  const geojson = (await r.json()) as GeoJSON.FeatureCollection;
  const parks: ParkPoly[] = [];
  for (const f of geojson.features) {
    const g = f.geometry;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const rings of polys)
      parks.push({ name: String(f.properties?.name ?? 'Park'), kind: f.properties?.kind === 'city' ? 'city' : 'other', rings: rings as LonLat[][] });
  }
  return { geojson, parks };
}
