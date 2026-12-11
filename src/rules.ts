// Rule checks for a planned route. Planning aid only: not legal advice.
import { type LonLat, haversine, makeLocal, pointInPolygon } from './geo';
import type { ProfilePoint } from './profile';

export type Level = 'green' | 'yellow' | 'red';
export type Certificate = 'none' | 'basic' | 'advanced';

export interface RuleResult {
  id: string;
  level: Level;
  title: string;
  detail: string;
  link?: { href: string; text: string };
}

export interface Aerodrome {
  ident: string;
  name: string;
  type: 'airport' | 'heliport' | 'seaplane';
  lon: number;
  lat: number;
}

export interface ParkPoly {
  name: string;
  /** 'city' = City park (no-drone zone); 'other' = other public land worth a heads-up */
  kind: 'city' | 'other';
  rings: LonLat[][];
}

export interface RuleContext {
  profile: ProfilePoint[];
  waypoints: LonLat[];
  pilot: LonLat | null;
  aerodromes: Aerodrome[];
  parks: ParkPoly[];
  certificate: Certificate;
  micro: boolean; // under 250 g
  vlosM: number;
}

export const AIRPORT_RING_M = 5600;
export const HELIPORT_RING_M = 1900;
export const MAX_AGL = 122;
export const NAV_DRONE = { href: 'https://www.navcanada.ca/en/flight-planning/drone-flight-planning.aspx', text: 'NAV Drone' };
export const NRC_TOOL = { href: 'https://nrc.canada.ca/en/drone-tool-2/', text: 'NRC Drone Site Selection Tool' };

export function ringRadius(a: Aerodrome): number {
  return a.type === 'heliport' ? HELIPORT_RING_M : AIRPORT_RING_M;
}

/** Max permitted MSL at a profile point, honouring the building exception when allowed. */
export function ceilingMsl(p: ProfilePoint, certificate: Certificate): number {
  const base = p.ground + MAX_AGL;
  if (certificate === 'advanced' && p.nearTop61 != null) return Math.max(base, p.nearTop61 + 30);
  return base;
}

export function checkAltitude(ctx: RuleContext): RuleResult {
  const { profile, certificate } = ctx;
  let worst = -Infinity, worstAgl = 0, usedException = false;
  for (const p of profile) {
    const excess = p.flightMsl - (p.ground + MAX_AGL);
    const over = p.flightMsl - ceilingMsl(p, certificate);
    if (excess > 0 && over <= 0) usedException = true;
    if (over > worst) { worst = over; worstAgl = p.agl; }
  }
  const maxAgl = Math.max(...profile.map((p) => p.agl));
  if (worst > 0)
    return {
      id: 'alt', level: 'red', title: `Above ${MAX_AGL} m AGL`,
      detail: `Reaches ${maxAgl.toFixed(0)} m AGL (worst point ${worstAgl.toFixed(0)} m). ` +
        (certificate === 'advanced'
          ? 'Exceeds both 122 m AGL and the 30 m-above-a-building-within-61 m exception.'
          : 'The 30 m-above-a-building exception needs an Advanced certificate, so 122 m AGL is your limit.'),
    };
  if (usedException)
    return { id: 'alt', level: 'yellow', title: 'Uses the building exception',
      detail: `Above 122 m AGL (max ${maxAgl.toFixed(0)} m) but within 30 m above a building that is within 61 m horizontally. Advanced operations only.` };
  if (maxAgl > MAX_AGL - 10)
    return { id: 'alt', level: 'yellow', title: 'Close to 122 m AGL', detail: `Max ${maxAgl.toFixed(0)} m AGL. Little room for GPS/barometer drift.` };
  return { id: 'alt', level: 'green', title: 'Below 122 m AGL', detail: `Max ${maxAgl.toFixed(0)} m AGL along the route.` };
}

/** Aerodromes whose ring touches the route (any sample, waypoint or pilot spot). */
export function aerodromeHits(ctx: RuleContext): { a: Aerodrome; dist: number }[] {
  const pts: LonLat[] = [...ctx.profile.map((p) => p.lonlat), ...ctx.waypoints];
  if (ctx.pilot) pts.push(ctx.pilot);
  const hits: { a: Aerodrome; dist: number }[] = [];
  for (const a of ctx.aerodromes) {
    const c: LonLat = [a.lon, a.lat];
    let d = Infinity;
    for (const p of pts) d = Math.min(d, haversine(c, p));
    if (d <= ringRadius(a)) hits.push({ a, dist: d });
  }
  return hits.sort((x, y) => x.dist - y.dist);
}

export function checkAerodromes(ctx: RuleContext): RuleResult {
  const hits = aerodromeHits(ctx);
  if (!hits.length)
    return { id: 'aero', level: 'green', title: 'Clear of airport/heliport rings',
      detail: 'Outside 5.6 km of airports and 1.9 km of heliports in the dataset. Controlled airspace can still extend further: check NAV Drone.', link: NAV_DRONE };
  const list = hits.slice(0, 4).map((h) => `${h.a.name} (${h.a.ident}, ${(h.dist / 1000).toFixed(1)} km)`).join('; ');
  const level: Level = ctx.certificate === 'basic' ? 'red' : 'yellow';
  const who =
    ctx.certificate === 'basic'
      ? 'Basic operations must stay 5.6 km from airports and 1.9 km from heliports.'
      : ctx.micro && ctx.certificate === 'none'
        ? 'Transport Canada asks micro-drone pilots to stay clear of these areas; NAV CANADA authorization may be needed.'
        : 'NAV CANADA authorization may be needed (Advanced certificate).';
  return { id: 'aero', level, title: `Within ${hits.length} airport/heliport ring${hits.length > 1 ? 's' : ''}`, detail: `${list}. ${who}`, link: NAV_DRONE };
}

function parksContaining(parks: ParkPoly[], p: LonLat) {
  const L = makeLocal(p);
  return parks.filter((pk) => pointInPolygon(0, 0, pk.rings.map((r) => r.map((q) => L.fwd(q)))));
}

export function checkParks(ctx: RuleContext): RuleResult[] {
  const out: RuleResult[] = [];
  const ends: [string, LonLat | null][] = [
    ['Takeoff (pilot)', ctx.pilot],
    ['Start A', ctx.waypoints[0] ?? null],
    ['End B', ctx.waypoints[ctx.waypoints.length - 1] ?? null],
  ];
  const endHits = new Set<string>();
  for (const [label, p] of ends) {
    if (!p) continue;
    for (const pk of parksContaining(ctx.parks.filter((x) => x.kind === 'city'), p)) endHits.add(`${label}: ${pk.name}`);
  }
  if (endHits.size)
    out.push({ id: 'park-end', level: 'red', title: 'Takeoff/landing in a City park',
      detail: `${[...endHits].join('; ')}. City of Toronto parks are no-drone zones for recreational flying (Municipal Code Ch. 608).` });

  const over = new Map<string, ParkPoly>();
  const step = Math.max(1, Math.floor(ctx.profile.length / 400));
  for (let i = 0; i < ctx.profile.length; i += step)
    for (const pk of parksContaining(ctx.parks, ctx.profile[i].lonlat)) over.set(pk.name + pk.kind, pk);
  const city = [...over.values()].filter((p) => p.kind === 'city');
  const other = [...over.values()].filter((p) => p.kind === 'other');
  if (city.length)
    out.push({ id: 'park-over', level: 'yellow', title: `Flies over ${city.length} City park${city.length > 1 ? 's' : ''}`,
      detail: `${city.slice(0, 5).map((p) => p.name).join(', ')}${city.length > 5 ? '…' : ''}. City parks are no-drone zones for recreational flying; overflight may also be restricted.` });
  if (other.length)
    out.push({ id: 'park-other', level: 'yellow', title: 'Crosses other public land',
      detail: `${other.slice(0, 4).map((p) => p.name).join(', ')}. TRCA, provincial or federal land (e.g. Rouge National Urban Park) may have its own drone rules.` });
  if (!out.length) out.push({ id: 'park', level: 'green', title: 'No City parks', detail: 'Takeoff, landing and route are outside City park boundaries.' });
  return out;
}

export function maxDistanceFromPilot(ctx: RuleContext): number {
  const pilot = ctx.pilot ?? ctx.waypoints[0];
  if (!pilot) return 0;
  let m = 0;
  for (const p of ctx.profile) {
    const h = haversine(pilot, p.lonlat);
    // slant range: include the height above the pilot
    const d = Math.hypot(h, p.agl);
    if (d > m) m = d;
  }
  return m;
}

export function checkVlos(ctx: RuleContext): RuleResult {
  const d = maxDistanceFromPilot(ctx);
  const note = ctx.pilot ? '' : ' (no pilot pin, measured from A)';
  if (d > ctx.vlosM)
    return { id: 'vlos', level: 'yellow', title: 'Beyond your VLOS limit',
      detail: `Up to ${Math.round(d)} m from the pilot${note}, over your ${ctx.vlosM} m limit. You must keep the drone in visual line of sight; consider a visual observer or a closer pilot spot.` };
  return { id: 'vlos', level: 'green', title: 'Within VLOS limit', detail: `Max ${Math.round(d)} m slant distance from the pilot${note}.` };
}

export function checkConflicts(ctx: RuleContext, margin: number): RuleResult {
  const n = ctx.profile.filter((p) => p.conflict).length;
  if (n)
    return { id: 'clear', level: 'red', title: 'Building/terrain clearance',
      detail: `${n} of ${ctx.profile.length} sampled points are less than ${margin} m above a building or the ground.` };
  return { id: 'clear', level: 'green', title: 'Clears buildings', detail: `At least ${margin} m above every building and the ground along the route.` };
}

export function runRules(ctx: RuleContext, margin: number): RuleResult[] {
  if (!ctx.profile.length) return [];
  const results = [checkConflicts(ctx, margin), checkAltitude(ctx), checkAerodromes(ctx), ...checkParks(ctx), checkVlos(ctx)];
  if (ctx.certificate === 'none' && !ctx.micro)
    results.unshift({ id: 'cert', level: 'red', title: 'Certificate required',
      detail: 'Drones of 250 g or more need registration and at least a Basic pilot certificate.' });
  if (ctx.certificate === 'basic' || ctx.certificate === 'none')
    results.push({ id: 'airspace', level: 'yellow', title: 'Check controlled airspace',
      detail: ctx.certificate === 'basic'
        ? 'Basic operations are not allowed in controlled airspace. Much of Toronto is controlled (Pearson, Billy Bishop). Confirm in NAV Drone.'
        : 'Much of Toronto sits under controlled airspace (Pearson, Billy Bishop). Confirm in NAV Drone and the NRC tool before flying.',
      link: NAV_DRONE });
  const order: Record<Level, number> = { red: 0, yellow: 1, green: 2 };
  return results.sort((a, b) => order[a.level] - order[b.level]);
}
