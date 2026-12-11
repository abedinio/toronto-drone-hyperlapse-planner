import { describe, it, expect } from 'vitest';
import { haversine, bearing, destination, sampleRoute, lineLength, pointInPolygon, distPointPolygon, makeLocal, circle, lonLatToTile, tileToLonLat, type LonLat } from '../src/geo';

const CN: LonLat = [-79.3871, 43.6426];
const CITY_HALL: LonLat = [-79.3841, 43.6534];

describe('geo', () => {
  it('haversine: CN Tower → City Hall ≈ 1.22 km', () => {
    expect(haversine(CN, CITY_HALL)).toBeGreaterThan(1180);
    expect(haversine(CN, CITY_HALL)).toBeLessThan(1260);
  });
  it('haversine: 1° of latitude ≈ 111.2 km', () => {
    expect(haversine([0, 0], [0, 1])).toBeCloseTo(111195, -1);
  });
  it('bearing: due north/east', () => {
    expect(bearing([0, 0], [0, 1])).toBeCloseTo(0, 5);
    expect(bearing([0, 0], [1, 0])).toBeCloseTo(90, 5);
  });
  it('destination round-trips with haversine and bearing', () => {
    const d = destination(CN, 5600, 37);
    expect(haversine(CN, d)).toBeCloseTo(5600, 0);
    expect(bearing(CN, d)).toBeCloseTo(37, 1);
  });
  it('local projection agrees with haversine within 0.1% over 10 km', () => {
    const L = makeLocal(CN);
    const far = destination(CN, 10000, 60);
    const [x, y] = L.fwd(far);
    expect(Math.hypot(x, y) / 10000).toBeCloseTo(1, 3);
    const back = L.inv(x, y);
    expect(haversine(back, far)).toBeLessThan(0.01);
  });
  it('sampleRoute covers every vertex, ends at total length and interpolates altitude', () => {
    const pts: LonLat[] = [CN, CITY_HALL, [-79.37, 43.66]];
    const s = sampleRoute(pts, [10, 50, 30], 25);
    expect(s[0].dist).toBe(0);
    expect(s[s.length - 1].dist).toBeCloseTo(lineLength(pts), 6);
    expect(s[s.length - 1].alt).toBe(30);
    const atVertex = s.find((x) => Math.abs(x.dist - haversine(CN, CITY_HALL)) < 1e-6)!;
    expect(atVertex.alt).toBeCloseTo(50, 6);
    for (let i = 1; i < s.length; i++) expect(s[i].dist - s[i - 1].dist).toBeLessThanOrEqual(25 + 1e-9);
    const mid = s.find((x) => x.leg === 0 && x.dist > 400 && x.dist < 800)!;
    expect(mid.alt).toBeGreaterThan(10);
    expect(mid.alt).toBeLessThan(50);
  });
  it('point in polygon with hole, and distance to polygon', () => {
    const sq = [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]];
    expect(pointInPolygon(2, 2, sq)).toBe(true);
    expect(pointInPolygon(5, 5, sq)).toBe(false); // in the hole
    expect(pointInPolygon(12, 5, sq)).toBe(false);
    expect(distPointPolygon(2, 2, sq)).toBe(0);
    expect(distPointPolygon(13, 14, sq)).toBeCloseTo(5, 9);
  });
  it('circle ring has the requested radius', () => {
    const ring = circle(CN, 1900, 32);
    expect(ring.length).toBe(33);
    for (const p of ring) expect(haversine(CN, p)).toBeCloseTo(1900, 0);
  });
  it('tile maths round-trips', () => {
    const [x, y] = lonLatToTile(CN[0], CN[1], 15);
    const back = tileToLonLat(x, y, 15);
    expect(back[0]).toBeCloseTo(CN[0], 9);
    expect(back[1]).toBeCloseTo(CN[1], 9);
  });
});
