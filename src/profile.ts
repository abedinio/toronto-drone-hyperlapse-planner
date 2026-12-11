// Height-profile computation: ground, building tops, flight altitude, conflicts.
import { type LonLat, type Sample, makeLocal, distPointPolygon, ringBBox } from './geo';

export interface Building {
  id: string | number;
  /** polygon rings in lon/lat: [outer, ...holes] */
  rings: LonLat[][];
  /** height above its own ground, m (null = missing) */
  height: number | null;
  /** elevation of building base above sea level, m (null = unknown → use DEM) */
  baseElev: number | null;
  estimated?: boolean;
  source?: string;
}

export interface ProfilePoint extends Sample {
  ground: number; // MSL
  obstacleTop: number; // MSL: max(ground, tallest building top within corridor)
  buildingId: string | number | null;
  flightMsl: number;
  agl: number;
  clearance: number; // flightMsl - obstacleTop
  conflict: boolean;
  /** tallest building top (MSL) within 61 m horizontally, or null */
  nearTop61: number | null;
}

export interface ProfileOptions {
  takeoffElev: number; // MSL of takeoff point ground
  margin: number; // required vertical clearance, m
  corridor: number; // lateral half-width, m: buildings closer than this count as under the route
  ground: (p: LonLat) => number; // DEM sampler, MSL
}

interface Prepared {
  b: Building;
  poly: number[][][];
  bbox: [number, number, number, number];
}

/** Pre-project buildings to local metres for fast distance queries. */
export function prepareBuildings(buildings: Building[], ref: LonLat) {
  const L = makeLocal(ref);
  const prepared: Prepared[] = buildings.map((b) => {
    const poly = b.rings.map((r) => r.map((p) => L.fwd(p)));
    return { b, poly, bbox: ringBBox(poly[0]) };
  });
  return { L, prepared };
}

export function computeProfile(samples: Sample[], buildings: Building[], o: ProfileOptions): ProfilePoint[] {
  if (!samples.length) return [];
  const { L, prepared } = prepareBuildings(buildings, samples[0].lonlat);
  const reach = Math.max(o.corridor, 61);
  return samples.map((s) => {
    const [x, y] = L.fwd(s.lonlat);
    const ground = o.ground(s.lonlat);
    let obstacleTop = ground;
    let buildingId: string | number | null = null;
    let nearTop61: number | null = null;
    for (const p of prepared) {
      const [a, b, c, d] = p.bbox;
      if (x < a - reach || x > c + reach || y < b - reach || y > d + reach) continue;
      if (p.b.height == null) continue;
      const dist = distPointPolygon(x, y, p.poly);
      if (dist > reach) continue;
      const base = p.b.baseElev ?? ground;
      const top = base + p.b.height;
      if (dist <= 61 && (nearTop61 == null || top > nearTop61)) nearTop61 = top;
      if (dist <= o.corridor && top > obstacleTop) {
        obstacleTop = top;
        buildingId = p.b.id;
      }
    }
    const flightMsl = o.takeoffElev + s.alt;
    const clearance = flightMsl - obstacleTop;
    return {
      ...s,
      ground,
      obstacleTop,
      buildingId,
      flightMsl,
      agl: flightMsl - ground,
      clearance,
      conflict: clearance < o.margin,
      nearTop61,
    };
  });
}

/** Lowest constant altitude (above takeoff) that clears every obstacle by `margin`. */
export function suggestConstantAltitude(profile: ProfilePoint[], takeoffElev: number, margin: number): number {
  let need = 0;
  for (const p of profile) need = Math.max(need, p.obstacleTop + margin - takeoffElev);
  return Math.ceil(need);
}

/**
 * Lowest altitude for each waypoint (above takeoff) so that every leg, flown as a
 * straight climb/descent between its two waypoints, clears obstacles by `margin`.
 * Greedy: each leg needs its own max; a waypoint takes the max of its adjacent legs.
 */
export function suggestPerWaypoint(profile: ProfilePoint[], nWaypoints: number, takeoffElev: number, margin: number): number[] {
  const legNeed = new Array(Math.max(0, nWaypoints - 1)).fill(0);
  for (const p of profile) {
    const need = p.obstacleTop + margin - takeoffElev;
    if (p.leg < legNeed.length) legNeed[p.leg] = Math.max(legNeed[p.leg], need);
  }
  const out: number[] = [];
  for (let i = 0; i < nWaypoints; i++) {
    const l = i > 0 ? legNeed[i - 1] : -Infinity;
    const r = i < legNeed.length ? legNeed[i] : -Infinity;
    out.push(Math.ceil(Math.max(0, l, r)));
  }
  return out;
}

/** Contiguous [startIdx, endIdx] runs of conflicting samples. */
export function conflictRuns(profile: ProfilePoint[]): [number, number][] {
  const runs: [number, number][] = [];
  let start = -1;
  profile.forEach((p, i) => {
    if (p.conflict && start < 0) start = i;
    if (!p.conflict && start >= 0) {
      runs.push([start, i - 1]);
      start = -1;
    }
  });
  if (start >= 0) runs.push([start, profile.length - 1]);
  return runs;
}
