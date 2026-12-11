import { describe, it, expect } from 'vitest';
import { destination, sampleRoute, circle, type LonLat } from '../src/geo';
import { computeProfile, suggestConstantAltitude, suggestPerWaypoint, conflictRuns, type Building } from '../src/profile';
import { runRules, checkAltitude, checkAerodromes, checkParks, checkVlos, type RuleContext } from '../src/rules';
import { encodeState, decodeState, DEFAULTS } from '../src/state';
import { toLitchiCsv, toCsv, toKml, LITCHI_HEADER } from '../src/export';

const A: LonLat = [-79.40, 43.70];
const B = destination(A, 1000, 90); // 1 km east
/** square building of side `s` metres centred `along` metres east of A */
function box(id: number, along: number, s: number, height: number, baseElev: number | null = 100): Building {
  const c = destination(A, along, 90);
  const ring = [-1, 1].flatMap((dy, k) => (k ? [[1, dy], [-1, dy]] : [[-1, dy], [1, dy]])).map(([dx, dy]) =>
    destination(destination(c, (dx * s) / 2, 90), (dy * s) / 2, 0));
  ring.push(ring[0]);
  return { id, rings: [ring], height, baseElev };
}
const flat = () => 100;

function profileFor(alts: number[], blds: Building[], pts: LonLat[] = [A, B]) {
  return computeProfile(sampleRoute(pts, alts, 5), blds, { takeoffElev: 100, margin: 15, corridor: 10, ground: flat });
}

describe('profile', () => {
  it('finds a building conflict and the lowest safe altitude', () => {
    const blds = [box(1, 500, 30, 80)];
    const p = profileFor([60, 60], blds);
    expect(p.some((x) => x.conflict)).toBe(true);
    expect(p.find((x) => x.conflict)!.buildingId).toBe(1);
    expect(suggestConstantAltitude(p, 100, 15)).toBe(95);
    const ok = profileFor([95, 95], blds);
    expect(ok.some((x) => x.conflict)).toBe(false);
    expect(conflictRuns(p).length).toBe(1);
  });
  it('buildings outside the corridor do not conflict', () => {
    const off = box(2, 500, 10, 200);
    off.rings = [off.rings[0].map((q) => destination(q, 40, 0))];
    const p = profileFor([30, 30], [off]);
    expect(p.some((x) => x.conflict)).toBe(false);
    expect(p.some((x) => x.nearTop61 != null)).toBe(true); // but within 61 m for the exception
  });
  it('missing height is ignored; null base uses ground', () => {
    const p = profileFor([30, 30], [{ ...box(3, 500, 30, 0), height: null }, box(4, 200, 30, 10, null)]);
    expect(p.every((x) => x.buildingId !== 3)).toBe(true);
    expect(Math.max(...p.map((x) => x.obstacleTop))).toBeCloseTo(110, 6);
  });
  it('per-waypoint suggestion clears each leg', () => {
    const mid = destination(A, 500, 90);
    const pts = [A, mid, B];
    const blds = [box(5, 250, 20, 100), box(6, 750, 20, 20)];
    const per = suggestPerWaypoint(profileFor([0, 0, 0], blds, pts), 3, 100, 15);
    expect(per).toEqual([115, 115, 35]);
    expect(profileFor(per, blds, pts).some((x) => x.conflict)).toBe(false);
  });
});

function ctx(over: Partial<RuleContext> = {}, alt = 60): RuleContext {
  return {
    profile: profileFor([alt, alt], []),
    waypoints: [A, B],
    pilot: A,
    aerodromes: [],
    parks: [],
    certificate: 'none',
    micro: true,
    vlosM: 1000,
    ...over,
  };
}

describe('rules', () => {
  it('altitude: green below, red above 122 m AGL', () => {
    expect(checkAltitude(ctx({}, 100)).level).toBe('green');
    expect(checkAltitude(ctx({}, 115)).level).toBe('yellow');
    expect(checkAltitude(ctx({}, 130)).level).toBe('red');
  });
  it('building exception only for Advanced certificate', () => {
    const tall = box(9, 500, 40, 120);
    tall.rings = [tall.rings[0].map((q) => destination(q, 40, 0))]; // 20 m beside the route
    const prof = profileFor([140, 140], [tall]);
    const base = { ...ctx(), profile: prof };
    expect(checkAltitude({ ...base, certificate: 'none' }).level).toBe('red');
    expect(checkAltitude({ ...base, certificate: 'advanced' }).level).toBe('red'); // most of route not near building
    // short route right beside the building
    const s = destination(A, 490, 90), e = destination(A, 510, 90);
    const prof2 = computeProfile(sampleRoute([s, e], [140, 140], 2), [tall], { takeoffElev: 100, margin: 15, corridor: 10, ground: flat });
    expect(checkAltitude({ ...base, profile: prof2, certificate: 'advanced' }).level).toBe('yellow');
    expect(checkAltitude({ ...base, profile: prof2, certificate: 'basic' }).level).toBe('red');
  });
  it('aerodrome rings: heliport 1.9 km, airport 5.6 km', () => {
    const heli = { ident: 'H', name: 'Hospital', type: 'heliport' as const, ...ll(destination(B, 1800, 90)) };
    const farHeli = { ...heli, ...ll(destination(B, 2100, 90)) };
    const apt = { ident: 'APT', name: 'Airport', type: 'airport' as const, ...ll(destination(A, 5000, 270)) };
    expect(checkAerodromes(ctx({ aerodromes: [farHeli] })).level).toBe('green');
    expect(checkAerodromes(ctx({ aerodromes: [heli] })).level).toBe('yellow');
    expect(checkAerodromes(ctx({ aerodromes: [apt] })).level).toBe('yellow');
    expect(checkAerodromes(ctx({ aerodromes: [apt], certificate: 'basic', micro: false })).level).toBe('red');
  });
  it('parks: takeoff inside is red, overflight yellow', () => {
    const park = { name: 'Test Park', kind: 'city' as const, rings: [circle(destination(A, 500, 90), 100)] };
    expect(checkParks(ctx({ parks: [park] }))[0].level).toBe('yellow');
    const atA = { ...park, rings: [circle(A, 50)] };
    expect(checkParks(ctx({ parks: [atA] })).some((r) => r.level === 'red')).toBe(true);
    expect(checkParks(ctx())[0].level).toBe('green');
  });
  it('VLOS uses slant distance from the pilot', () => {
    expect(checkVlos(ctx()).level).toBe('yellow'); // 1 km route + 60 m up > 1000 m slant
    expect(checkVlos(ctx({ vlosM: 1100 })).level).toBe('green');
    expect(checkVlos(ctx({ pilot: destination(A, 500, 90) })).level).toBe('green');
  });
  it('runRules sorts red first and flags certificate for heavy drones', () => {
    const r = runRules(ctx({ micro: false }, 130), 15);
    expect(r[0].level).toBe('red');
    expect(r.some((x) => x.id === 'cert')).toBe(true);
  });
});

describe('state & export', () => {
  it('URL state round-trips', () => {
    const st = { wps: [{ lonlat: A, alt: 60 }, { lonlat: B, alt: 75.5 }], pilot: A, s: { ...DEFAULTS, margin: 20, vlos: 800, date: '2026-12-20' } };
    const back = decodeState('#' + encodeState(st));
    expect(back.wps.length).toBe(2);
    expect(back.wps[1].alt).toBe(75.5);
    expect(back.wps[1].lonlat[0]).toBeCloseTo(B[0], 5);
    expect(back.pilot![1]).toBeCloseTo(A[1], 5);
    expect(back.s).toEqual(st.s);
  });
  it('defaults are omitted from the URL', () => {
    expect(encodeState({ wps: [], pilot: null, s: DEFAULTS })).toBe('');
  });
  it('Litchi CSV has the right column count', () => {
    const csv = toLitchiCsv([{ lonlat: A, alt: 60 }, { lonlat: B, alt: 60 }], 1.5, 2).trim().split('\n');
    const n = LITCHI_HEADER.split(',').length;
    expect(n).toBe(46);
    for (const row of csv) expect(row.split(',').length).toBe(n);
    expect(csv[1].split(',')[3]).toBe('90.0'); // heading east
  });
  it('CSV and KML contain altitudes', () => {
    const csv = toCsv([{ lonlat: A, alt: 60 }], () => 95, 100);
    expect(csv.split('\n')[1]).toBe('43.7000000,-79.4000000,60.0,160.0,65.0');
    expect(toKml('t', [{ lonlat: A, alt: 60 }, { lonlat: B, alt: 60 }], 100, null)).toContain('-79.4000000,43.7000000,160.0');
  });
});

function ll(p: LonLat) { return { lon: p[0], lat: p[1] }; }
