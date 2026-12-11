// Wind forecast (Open-Meteo, no key) and sun times (SunCalc, offline).
import * as SunCalc from 'suncalc';
import type { LonLat } from './geo';

export interface WindHour { time: string; speedAtAlt: number; gust10: number; dir: number }

/** Interpolate wind speed at `agl` metres from the 10/80/120 m model levels (log-ish, clamped). */
export function windAtHeight(agl: number, w10: number, w80: number, w120: number): number {
  if (agl <= 10) return w10;
  if (agl <= 80) return w10 + ((w80 - w10) * (agl - 10)) / 70;
  if (agl <= 120) return w80 + ((w120 - w80) * (agl - 80)) / 40;
  return w120;
}

export async function fetchWind(p: LonLat, date: string, agl: number): Promise<WindHour[]> {
  const u = new URL('https://api.open-meteo.com/v1/forecast');
  u.search = new URLSearchParams({
    latitude: p[1].toFixed(4),
    longitude: p[0].toFixed(4),
    hourly: 'wind_speed_10m,wind_speed_80m,wind_speed_120m,wind_direction_120m,wind_gusts_10m',
    wind_speed_unit: 'ms',
    timezone: 'America/Toronto',
    start_date: date,
    end_date: date,
  }).toString();
  const r = await fetch(u);
  if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.reason ?? `Open-Meteo ${r.status}`);
  const j = await r.json();
  const h = j.hourly;
  return h.time.map((t: string, i: number) => ({
    time: t.slice(11, 16),
    speedAtAlt: windAtHeight(agl, h.wind_speed_10m[i], h.wind_speed_80m[i], h.wind_speed_120m[i]),
    gust10: h.wind_gusts_10m[i],
    dir: h.wind_direction_120m[i],
  }));
}

export function sunTimes(p: LonLat, date: string) {
  const d = new Date(`${date}T12:00:00`);
  const t = SunCalc.getTimes(d, p[1], p[0]);
  const fmt = (x: Date | null) => (!x ? "–" : (isNaN(+x) ? '–' : x.toLocaleTimeString('en-CA', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: "America/Toronto" })));
  return {
    sunrise: fmt(t.sunrise),
    goldenMorningEnd: fmt(t.goldenHourEnd),
    goldenEveningStart: fmt(t.goldenHour),
    sunset: fmt(t.sunset),
    civilDawn: fmt(t.dawn),
    civilDusk: fmt(t.dusk),
  };
}

export function todayToronto(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
}
