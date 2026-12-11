// Pure geometry helpers. Coordinates are [lon, lat] in degrees, distances in metres.

export type LonLat = [number, number];

export const EARTH_R = 6371008.8;
const RAD = Math.PI / 180;

/** Great-circle distance in metres. */
export function haversine(a: LonLat, b: LonLat): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Initial bearing from a to b, degrees clockwise from north, 0..360. */
export function bearing(a: LonLat, b: LonLat): number {
  const φ1 = a[1] * RAD, φ2 = b[1] * RAD, Δλ = (b[0] - a[0]) * RAD;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** Point at a given distance and bearing from origin (spherical). */
export function destination(o: LonLat, distM: number, bearingDeg: number): LonLat {
  const δ = distM / EARTH_R, θ = bearingDeg * RAD;
  const φ1 = o[1] * RAD, λ1 = o[0] * RAD;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return [((λ2 / RAD + 540) % 360) - 180, φ2 / RAD];
}

/** Local equirectangular projection around a reference point: accurate to <0.1% over a city. */
export function makeLocal(ref: LonLat) {
  const kx = EARTH_R * RAD * Math.cos(ref[1] * RAD);
  const ky = EARTH_R * RAD;
  return {
    fwd: (p: LonLat): [number, number] => [(p[0] - ref[0]) * kx, (p[1] - ref[1]) * ky],
    inv: (x: number, y: number): LonLat => [ref[0] + x / kx, ref[1] + y / ky],
  };
}

export function lineLength(pts: LonLat[]): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += haversine(pts[i - 1], pts[i]);
  return d;
}

export interface Sample {
  lonlat: LonLat;
  /** distance along route from start, m */
  dist: number;
  /** altitude above takeoff, linearly interpolated between waypoints */
  alt: number;
  /** index of the leg this sample lies on */
  leg: number;
}

/**
 * Sample a polyline every `step` metres (always including every vertex).
 * `alts` gives the altitude at each vertex; samples interpolate linearly.
 */
export function sampleRoute(pts: LonLat[], alts: number[], step: number): Sample[] {
  const out: Sample[] = [];
  if (pts.length === 0) return out;
  let acc = 0;
  out.push({ lonlat: pts[0], dist: 0, alt: alts[0] ?? 0, leg: 0 });
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const len = haversine(a, b);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push({
        lonlat: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
        dist: acc + len * t,
        alt: (alts[i - 1] ?? 0) + ((alts[i] ?? 0) - (alts[i - 1] ?? 0)) * t,
        leg: i - 1,
      });
    }
    acc += len;
  }
  return out;
}

/** Ray-casting point-in-ring test on planar coordinates. */
export function pointInRing(x: number, y: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Point in polygon with holes. `poly` = [outer, ...holes]. */
export function pointInPolygon(x: number, y: number, poly: number[][][]): boolean {
  if (!poly.length || !pointInRing(x, y, poly[0])) return false;
  for (let h = 1; h < poly.length; h++) if (pointInRing(x, y, poly[h])) return false;
  return true;
}

export function distPointSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const L2 = dx * dx + dy * dy;
  let t = L2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / L2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Distance from point to polygon (0 if inside), planar. */
export function distPointPolygon(px: number, py: number, poly: number[][][]): number {
  if (pointInPolygon(px, py, poly)) return 0;
  let best = Infinity;
  for (const ring of poly)
    for (let i = 1; i < ring.length; i++) {
      const d = distPointSegment(px, py, ring[i - 1][0], ring[i - 1][1], ring[i][0], ring[i][1]);
      if (d < best) best = d;
    }
  return best;
}

/** Planar bounding box [minX, minY, maxX, maxY] of a polygon's outer ring. */
export function ringBBox(ring: number[][]): [number, number, number, number] {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const [x, y] of ring) {
    if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > d) d = y;
  }
  return [a, b, c, d];
}

/** Approximate circle polygon (for airport rings) in lon/lat. */
export function circle(center: LonLat, radiusM: number, steps = 64): LonLat[] {
  const ring: LonLat[] = [];
  for (let i = 0; i <= steps; i++) ring.push(destination(center, radiusM, (360 * i) / steps));
  return ring;
}

/** Web-mercator tile helpers */
export function lonLatToTile(lon: number, lat: number, z: number): [number, number] {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const r = lat * RAD;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return [x, y];
}

export function tileToLonLat(x: number, y: number, z: number): LonLat {
  const n = 2 ** z;
  const lon = (x / n) * 360 - 180;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) / RAD;
  return [lon, lat];
}
