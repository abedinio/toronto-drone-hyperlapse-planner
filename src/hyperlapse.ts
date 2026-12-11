// Hyperlapse timing and battery math. Pure functions, unit tested.

export interface DronePreset {
  id: string;
  name: string;
  /** manufacturer-rated max flight time, minutes (no wind, ideal conditions) */
  ratedMin: number;
  /** takeoff weight in grams with this battery */
  weightG: number;
}

/**
 * Manufacturer-rated figures. Real-world time is lower, hence the 70% planning factor.
 * Verify against your own aircraft; values change with firmware and battery health.
 */
export const DRONE_PRESETS: DronePreset[] = [
  { id: 'mini5pro', name: 'DJI Mini 5 Pro (standard battery)', ratedMin: 36, weightG: 249 },
  { id: 'mini5pro-plus', name: 'DJI Mini 5 Pro (Plus battery)', ratedMin: 52, weightG: 290 },
  { id: 'mini4pro', name: 'DJI Mini 4 Pro (standard battery)', ratedMin: 34, weightG: 249 },
  { id: 'mini4pro-plus', name: 'DJI Mini 4 Pro (Plus battery)', ratedMin: 45, weightG: 290 },
  { id: 'mini3pro', name: 'DJI Mini 3 Pro (standard battery)', ratedMin: 34, weightG: 249 },
  { id: 'air3s', name: 'DJI Air 3S', ratedMin: 45, weightG: 724 },
  { id: 'mavic3pro', name: 'DJI Mavic 3 Pro', ratedMin: 43, weightG: 958 },
  { id: 'custom', name: 'Custom', ratedMin: 30, weightG: 249 },
];

export const USABLE_FRACTION = 0.7;

export interface HyperlapseInput {
  routeLengthM: number;
  speedMs: number;
  intervalS: number;
  fps: number;
  ratedMin: number;
  /** extra metres of transit (pilot → start, end → pilot), flown at transitSpeed */
  transitM?: number;
  /** vertical metres to climb + descend in total */
  verticalM?: number;
  transitSpeedMs?: number;
  verticalSpeedMs?: number;
}

export interface HyperlapseResult {
  flightTimeS: number;
  photos: number;
  videoS: number;
  overheadS: number;
  totalS: number;
  usableS: number;
  batteryFraction: number;
  status: 'ok' | 'tight' | 'over';
}

export function hyperlapse(i: HyperlapseInput): HyperlapseResult {
  const speed = Math.max(0.01, i.speedMs);
  const interval = Math.max(0.1, i.intervalS);
  const fps = Math.max(1, i.fps);
  const flightTimeS = i.routeLengthM / speed;
  // a photo at t=0 and then one every interval
  const photos = i.routeLengthM > 0 ? Math.floor(flightTimeS / interval) + 1 : 0;
  const videoS = photos / fps;
  const overheadS =
    (i.transitM ?? 0) / (i.transitSpeedMs ?? 8) + (i.verticalM ?? 0) / (i.verticalSpeedMs ?? 3);
  const totalS = flightTimeS + overheadS;
  const usableS = i.ratedMin * 60 * USABLE_FRACTION;
  const batteryFraction = totalS / (i.ratedMin * 60);
  const status = totalS <= usableS ? 'ok' : batteryFraction <= 0.85 ? 'tight' : 'over';
  return { flightTimeS, photos, videoS, overheadS, totalS, usableS, batteryFraction, status };
}

/** Speed needed so the finished clip lasts `targetVideoS` seconds over a route. */
export function speedForVideoLength(routeLengthM: number, intervalS: number, fps: number, targetVideoS: number): number {
  const photos = targetVideoS * fps;
  const flightS = Math.max(1, photos - 1) * intervalS;
  return routeLengthM / flightS;
}

export function fmtDuration(s: number): string {
  if (!isFinite(s)) return '–';
  const m = Math.floor(s / 60);
  const r = Math.round(s - m * 60);
  if (m === 0) return `${r}s`;
  return `${m}m ${String(r).padStart(2, '0')}s`;
}
