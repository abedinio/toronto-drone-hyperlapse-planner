// Route export: KML, plain CSV, Litchi mission CSV.
import { type LonLat, bearing } from './geo';

export interface ExportPoint { lonlat: LonLat; alt: number /* m above takeoff */ }

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

/** KML with altitudes converted to absolute (MSL) using the takeoff ground elevation. */
export function toKml(name: string, pts: ExportPoint[], takeoffElev: number, pilot: LonLat | null): string {
  const coords = pts.map((p) => `${p.lonlat[0].toFixed(7)},${p.lonlat[1].toFixed(7)},${(takeoffElev + p.alt).toFixed(1)}`).join(' ');
  const marks = pts
    .map((p, i) => {
      const label = i === 0 ? 'A' : i === pts.length - 1 ? 'B' : `WP${i}`;
      return `<Placemark><name>${label} (${p.alt.toFixed(0)} m above takeoff)</name><Point><altitudeMode>absolute</altitudeMode><coordinates>${p.lonlat[0].toFixed(7)},${p.lonlat[1].toFixed(7)},${(takeoffElev + p.alt).toFixed(1)}</coordinates></Point></Placemark>`;
    })
    .join('\n');
  const pilotMark = pilot
    ? `<Placemark><name>Pilot</name><Point><coordinates>${pilot[0].toFixed(7)},${pilot[1].toFixed(7)},0</coordinates></Point></Placemark>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(name)}</name>
<Style id="route"><LineStyle><color>ff0080ff</color><width>4</width></LineStyle></Style>
<Placemark><name>${esc(name)}</name><styleUrl>#route</styleUrl><LineString><altitudeMode>absolute</altitudeMode><coordinates>${coords}</coordinates></LineString></Placemark>
${marks}
${pilotMark}
</Document></kml>
`;
}

export function toCsv(pts: ExportPoint[], groundAt: (p: LonLat) => number, takeoffElev: number): string {
  const rows = ['lat,lon,altitude_above_takeoff_m,altitude_msl_m,altitude_agl_m'];
  for (const p of pts) {
    const msl = takeoffElev + p.alt;
    rows.push([p.lonlat[1].toFixed(7), p.lonlat[0].toFixed(7), p.alt.toFixed(1), msl.toFixed(1), (msl - groundAt(p.lonlat)).toFixed(1)].join(','));
  }
  return rows.join('\n') + '\n';
}

export const LITCHI_HEADER = [
  'latitude', 'longitude', 'altitude(m)', 'heading(deg)', 'curvesize(m)', 'rotationdir', 'gimbalmode', 'gimbalpitchangle',
  ...Array.from({ length: 15 }, (_, i) => [`actiontype${i + 1}`, `actionparam${i + 1}`]).flat(),
  'altitudemode', 'speed(m/s)', 'poi_latitude', 'poi_longitude', 'poi_altitude(m)', 'poi_altitudemode',
  'photo_timeinterval', 'photo_distinterval',
].join(',');

/**
 * Litchi Mission Hub CSV. Altitudes are relative to takeoff (altitudemode 0).
 * Heading points along the route; photos are taken every `intervalS` seconds.
 */
export function toLitchiCsv(pts: ExportPoint[], speedMs: number, intervalS: number, gimbalPitch = -15): string {
  const rows = [LITCHI_HEADER];
  pts.forEach((p, i) => {
    const next = pts[i + 1] ?? pts[i - 1];
    let hdg = next ? bearing(p.lonlat, next.lonlat) : 0;
    if (!pts[i + 1] && pts[i - 1]) hdg = bearing(pts[i - 1].lonlat, p.lonlat);
    const actions = Array.from({ length: 15 }, () => '-1,0').join(',');
    rows.push([
      p.lonlat[1].toFixed(7), p.lonlat[0].toFixed(7), p.alt.toFixed(1), hdg.toFixed(1), '0', '0', '2', String(gimbalPitch),
      actions, '0', speedMs.toFixed(1), '0', '0', '0', '0', intervalS.toFixed(1), '-1',
    ].join(','));
  });
  return rows.join('\n') + '\n';
}

export function download(filename: string, text: string, mime: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
