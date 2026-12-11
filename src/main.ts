import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl';
import mlWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { Protocol } from 'pmtiles';
import { type LonLat, haversine, sampleRoute, lineLength, circle, makeLocal, distPointSegment, pointInPolygon } from './geo';
import { computeProfile, suggestConstantAltitude, suggestPerWaypoint, conflictRuns, type ProfilePoint } from './profile';
import { runRules, ringRadius, maxDistanceFromPilot, type Aerodrome, type ParkPoly, type RuleResult, type Level } from './rules';
import { hyperlapse, DRONE_PRESETS, fmtDuration } from './hyperlapse';
import { buildingsNear, groundSampler, loadAerodromes, loadParks, BUILDINGS_URL, DEM_URL, type GroundSampler } from './data';
import { encodeState, decodeState, type AppState } from './state';
import { toKml, toCsv, toLitchiCsv, download } from './export';
import { ProfileChart } from './chart';
import { fetchWind, sunTimes, todayToronto } from './weather';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const TORONTO: LonLat = [-79.3832, 43.6532];

// ---------- height colour ramp ----------
const RAMP: [number, string][] = [
  [0, '#e6edf3'], [10, '#bfd3e6'], [20, '#9ebcda'], [40, '#8c96c6'], [80, '#8c6bb1'], [150, '#6e3f96'], [250, '#3f1a5c'],
];
function legend() {
  const el = $('legend');
  el.innerHTML = `<div class="bar">${RAMP.map(([, c]) => `<i style="background:${c}"></i>`).join('')}</div>` +
    `<div class="lbl">${RAMP.map(([h], i) => `<span>${h}${i === RAMP.length - 1 ? '+' : ''}</span>`).join('')}</div>` +
    `<div>Building height (m)<i class="miss"></i>no data</div>`;
}

// ---------- state ----------
let state: AppState = decodeState(location.hash);
if (!state.s.date) state.s.date = todayToronto();
type Mode = 'a' | 'b' | 'wp' | 'pilot' | 'info';
let mode: Mode = 'a';
let aerodromes: Aerodrome[] = [];
let parks: ParkPoly[] = [];
let profile: ProfilePoint[] = [];
let ground: GroundSampler | null = null;
let takeoffElev = 0;
let rules: RuleResult[] = [];
let computeSeq = 0;

// ---------- map ----------
maplibregl.setWorkerUrl(mlWorkerUrl);
const protocol = new Protocol();
maplibregl.addProtocol('pmtiles', protocol.tile);

const map: MLMap = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: state.wps[0]?.lonlat ?? TORONTO,
  zoom: state.wps.length ? 15 : 14,
  pitch: 55,
  bearing: -17,
  maxPitch: 75,
  attributionControl: { compact: true },
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
const geolocate = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: false });
map.addControl(geolocate, 'bottom-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

const heightColor: maplibregl.ExpressionSpecification = [
  'case', ['<=', ['coalesce', ['get', 'h'], 0], 0], '#8a8a8a',
  ['interpolate', ['linear'], ['get', 'h'], ...RAMP.flatMap(([h, c]) => [h, c])],
];
const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

map.on('load', async () => {
  // Hide the basemap's own OSM buildings: we draw measured City data instead.
  for (const l of map.getStyle().layers) if (/building/i.test(l.id)) map.setLayoutProperty(l.id, 'visibility', 'none');
  const firstSymbol = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;

  map.addSource('buildings', { type: 'vector', url: 'pmtiles://' + new URL(BUILDINGS_URL, location.href).href });
  map.addSource('dem', { type: 'raster-dem', url: 'pmtiles://' + new URL(DEM_URL, location.href).href, encoding: 'terrarium', tileSize: 256 });
  map.addSource('parks', { type: 'geojson', data: empty });
  map.addSource('rings', { type: 'geojson', data: empty });
  map.addSource('route', { type: 'geojson', data: empty });
  map.addSource('conflicts', { type: 'geojson', data: empty });
  map.addSource('pilotlines', { type: 'geojson', data: empty });
  map.addSource('ribbon', { type: 'geojson', data: empty });

  map.addLayer({ id: 'hillshade', type: 'hillshade', source: 'dem', layout: { visibility: 'none' }, paint: { 'hillshade-exaggeration': 0.6 } }, firstSymbol);
  map.addLayer({ id: 'parks-fill', type: 'fill', source: 'parks', paint: { 'fill-color': ['match', ['get', 'kind'], 'city', '#2e9d52', '#c0a000'], 'fill-opacity': 0.28 } }, firstSymbol);
  map.addLayer({ id: 'parks-line', type: 'line', source: 'parks', paint: { 'line-color': ['match', ['get', 'kind'], 'city', '#1f7a3e', '#9a8000'], 'line-width': 1.2 } }, firstSymbol);
  map.addLayer({ id: 'rings-fill', type: 'fill', source: 'rings', paint: { 'fill-color': ['match', ['get', 'type'], 'heliport', '#e53935', '#f57c00'], 'fill-opacity': 0.07 } });
  map.addLayer({ id: 'rings-line', type: 'line', source: 'rings', paint: { 'line-color': ['match', ['get', 'type'], 'heliport', '#e53935', '#f57c00'], 'line-width': 1.6, 'line-dasharray': [3, 2] } });
  map.addLayer({ id: 'rings-label', type: 'symbol', source: 'rings', minzoom: 11,
    layout: { 'symbol-placement': 'line', 'text-field': ['concat', ['get', 'name'], ' · ', ['get', 'label']], 'text-size': 11, 'text-font': ['Noto Sans Regular'] },
    paint: { 'text-color': '#b34700', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });

  map.addLayer({ id: 'bldg-2d', type: 'fill', source: 'buildings', 'source-layer': 'buildings', layout: { visibility: 'none' },
    paint: { 'fill-color': heightColor, 'fill-opacity': 0.85, 'fill-outline-color': 'rgba(0,0,0,0.2)' } });
  map.addLayer({ id: 'bldg-3d', type: 'fill-extrusion', source: 'buildings', 'source-layer': 'buildings',
    paint: { 'fill-extrusion-color': heightColor, 'fill-extrusion-height': ['coalesce', ['get', 'h'], 0], 'fill-extrusion-opacity': 0.9, 'fill-extrusion-vertical-gradient': true } });
  map.addLayer({ id: 'bldg-conflict', type: 'fill-extrusion', source: 'buildings', 'source-layer': 'buildings', filter: ['in', ['get', 'id'], ['literal', []]],
    paint: { 'fill-extrusion-color': '#e53935', 'fill-extrusion-height': ['+', ['coalesce', ['get', 'h'], 0], 0.5], 'fill-extrusion-opacity': 0.95 } });

  map.addLayer({ id: 'ribbon', type: 'fill-extrusion', source: 'ribbon',
    paint: { 'fill-extrusion-color': ['case', ['get', 'conflict'], '#ff1744', '#00b0ff'], 'fill-extrusion-base': ['get', 'base'], 'fill-extrusion-height': ['get', 'top'], 'fill-extrusion-opacity': 0.95 } });
  map.addLayer({ id: 'pilotlines', type: 'line', source: 'pilotlines', paint: { 'line-color': '#111', 'line-width': 1.5, 'line-dasharray': [2, 2], 'line-opacity': 0.7 } });
  map.addLayer({ id: 'pilotlines-label', type: 'symbol', source: 'pilotlines',
    layout: { 'symbol-placement': 'line-center', 'text-field': ['get', 'label'], 'text-size': 12, 'text-font': ['Noto Sans Bold'] },
    paint: { 'text-color': '#111', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
  map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 8 } });
  map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#1f7aec', 'line-width': 5 } });
  map.addLayer({ id: 'conflicts', type: 'line', source: 'conflicts', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#e53935', 'line-width': 7 } });

  try {
    const [a, p] = await Promise.all([loadAerodromes(), loadParks()]);
    aerodromes = a;
    parks = p.parks;
    (map.getSource('parks') as GeoJSONSource).setData(p.geojson);
    (map.getSource('rings') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: aerodromes.map((d) => ({
        type: 'Feature',
        properties: { name: d.name, type: d.type === 'heliport' ? 'heliport' : 'airport', label: d.type === 'heliport' ? '1.9 km' : '5.6 km' },
        geometry: { type: 'Polygon', coordinates: [circle([d.lon, d.lat], ringRadius(d))] },
      })),
    });
  } catch (e) {
    console.error('overlay load failed', e);
  }
  applyLayerToggles();
  refreshAll();
});

// ---------- markers ----------
let markers: maplibregl.Marker[] = [];
let pilotMarker: maplibregl.Marker | null = null;
const hoverMarker = new maplibregl.Marker({ element: Object.assign(document.createElement('div'), { className: 'hoverdot' }) });

function pinEl(cls: string, label: string) {
  // MapLibre sets `transform` on the marker element, so the rotated teardrop lives in a child.
  const el = document.createElement('div');
  el.className = 'pinwrap';
  el.innerHTML = `<div class="pin ${cls}"><span>${label}</span></div>`;
  return el;
}
const wpLabel = (i: number, n: number) => (i === 0 ? 'A' : i === n - 1 && n > 1 ? 'B' : String(i));
const wpClass = (i: number, n: number) => (i === 0 ? 'a' : i === n - 1 && n > 1 ? 'b' : 'w');

function renderMarkers() {
  markers.forEach((m) => m.remove());
  const n = state.wps.length;
  markers = state.wps.map((w, i) => {
    const m = new maplibregl.Marker({ element: pinEl(wpClass(i, n), wpLabel(i, n)), draggable: true, anchor: 'bottom' })
      .setLngLat(w.lonlat)
      .addTo(map);
    m.on('drag', () => { const ll = m.getLngLat(); state.wps[i].lonlat = [ll.lng, ll.lat]; drawRouteLine(); });
    m.on('dragend', () => refreshAll());
    return m;
  });
  pilotMarker?.remove();
  pilotMarker = null;
  if (state.pilot) {
    pilotMarker = new maplibregl.Marker({ element: pinEl('pilot', 'P'), draggable: true, anchor: 'bottom' }).setLngLat(state.pilot).addTo(map);
    pilotMarker.on('drag', () => { const ll = pilotMarker!.getLngLat(); state.pilot = [ll.lng, ll.lat]; drawPilotLines(); });
    pilotMarker.on('dragend', () => refreshAll());
  }
}

// ---------- modes & clicks ----------
const hints: Record<Mode, string> = {
  a: 'Tap the map to set start A',
  b: 'Tap the map to set end B',
  wp: 'Tap to add a waypoint (inserted on the nearest leg)',
  pilot: 'Tap where you will stand (takeoff)',
  info: 'Tap a building for its height · drag pins to adjust',
};
function setMode(m: Mode) {
  mode = m;
  document.querySelectorAll<HTMLButtonElement>('#tools button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
  $('hint').textContent = hints[m];
  clearTimeout(hintTimer);
  if (m === 'info') hintTimer = window.setTimeout(() => ($('hint').textContent = ''), 4000);
}
let hintTimer = 0;
document.querySelectorAll<HTMLButtonElement>('#tools button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode as Mode)));

function defaultAlt() { return Number(($('altAll') as HTMLInputElement).value) || state.wps[0]?.alt || 60; }

map.on('click', (e) => {
  const ll: LonLat = [e.lngLat.lng, e.lngLat.lat];
  if (mode === 'info') return showBuildingPopup(e);
  if (mode === 'pilot') { state.pilot = ll; setMode(state.wps.length < 2 ? (state.wps.length ? 'b' : 'a') : 'info'); }
  else if (mode === 'a') {
    if (state.wps.length) state.wps[0].lonlat = ll; else state.wps.push({ lonlat: ll, alt: defaultAlt() });
    setMode(state.wps.length < 2 ? 'b' : 'info');
  } else if (mode === 'b') {
    if (state.wps.length >= 2) state.wps[state.wps.length - 1].lonlat = ll;
    else if (state.wps.length === 1) state.wps.push({ lonlat: ll, alt: state.wps[0].alt });
    else { state.wps.push({ lonlat: ll, alt: defaultAlt() }); setMode('b'); renderMarkers(); return refreshAll(); }
    setMode('info');
  } else if (mode === 'wp') {
    if (state.wps.length < 2) { state.wps.push({ lonlat: ll, alt: defaultAlt() }); }
    else state.wps.splice(bestInsertIndex(ll), 0, { lonlat: ll, alt: defaultAlt() });
  }
  renderMarkers();
  refreshAll();
});

function bestInsertIndex(p: LonLat): number {
  const L = makeLocal(p);
  let best = 1, bd = Infinity;
  for (let i = 1; i < state.wps.length; i++) {
    const a = L.fwd(state.wps[i - 1].lonlat), b = L.fwd(state.wps[i].lonlat);
    const d = distPointSegment(0, 0, a[0], a[1], b[0], b[1]);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

async function showBuildingPopup(e: maplibregl.MapMouseEvent) {
  const pad = 4;
  const box: [maplibregl.PointLike, maplibregl.PointLike] = [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]];
  const hit = map.getLayer('bldg-3d') ? map.queryRenderedFeatures(box, { layers: ['bldg-3d', 'bldg-2d'] })[0] : undefined;
  let p: { id: number | string; h: number | null; b: number | null } | null = null;
  if (hit) {
    const q = hit.properties as { id: number; h: number; b: number };
    p = { id: q.id, h: q.h > 0 ? q.h : null, b: q.b ?? null };
  } else {
    // Fallback: look the tapped ground point up in the building tiles directly.
    const ll: LonLat = [e.lngLat.lng, e.lngLat.lat];
    const L = makeLocal(ll);
    const found = (await buildingsNear([ll], 1)).filter((bd) => pointInPolygon(0, 0, bd.rings.map((r) => r.map((q) => L.fwd(q)))));
    found.sort((x, y) => (y.height ?? 0) - (x.height ?? 0));
    if (found[0]) p = { id: found[0].id, h: found[0].height, b: found[0].baseElev };
  }
  if (!p) return;
  const h = p.h != null ? `${p.h.toFixed(1)} m` : '<span style="color:#e53935">missing</span>';
  const roof = p.h != null && p.b != null ? p.b + p.h : null;
  new maplibregl.Popup({ closeButton: true, maxWidth: '260px' })
    .setLngLat(e.lngLat)
    .setHTML(`<b>Building #${p.id}</b><br>Height: <b>${h}</b><br>Base elevation: ${p.b != null ? p.b.toFixed(1) : '?'} m ASL<br>Roof: ${roof != null ? roof.toFixed(1) + ' m ASL' : '?'}<br>` +
      (takeoffElev && roof != null ? `Roof vs takeoff: ${(roof - takeoffElev).toFixed(0)} m<br>` : '') +
      `<small>Source: City of Toronto 3D Massing 2026 (measured)</small>`)
    .addTo(map);
}

// ---------- drawing ----------
function drawRouteLine() {
  const src = map.getSource('route') as GeoJSONSource | undefined;
  src?.setData({ type: 'FeatureCollection', features: state.wps.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: state.wps.map((w) => w.lonlat) } }] : [] });
  drawPilotLines();
}

function drawPilotLines() {
  const src = map.getSource('pilotlines') as GeoJSONSource | undefined;
  if (!src) return;
  const p = state.pilot;
  src.setData({
    type: 'FeatureCollection',
    features: p ? state.wps.map((w, i) => ({
      type: 'Feature',
      properties: { label: `${wpLabel(i, state.wps.length)}: ${fmtDist(haversine(p, w.lonlat))}` },
      geometry: { type: 'LineString', coordinates: [p, w.lonlat] },
    })) : [],
  });
}

const fmtDist = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);

function drawConflicts() {
  const runs = conflictRuns(profile);
  (map.getSource('conflicts') as GeoJSONSource | undefined)?.setData({
    type: 'FeatureCollection',
    features: runs.map(([a, b]) => ({
      type: 'Feature', properties: {},
      geometry: { type: 'LineString', coordinates: profile.slice(Math.max(0, a - 1), b + 2).map((p) => p.lonlat) },
    })),
  });
  drawRibbon();
  const ids = [...new Set(profile.filter((p) => p.conflict && p.buildingId != null).map((p) => p.buildingId))];
  if (map.getLayer('bldg-conflict')) map.setFilter('bldg-conflict', ['in', ['get', 'id'], ['literal', ids]]);
}

/** Flight path as a thin extruded ribbon at its height above local ground (the map has no terrain). */
function drawRibbon() {
  const src = map.getSource('ribbon') as GeoJSONSource | undefined;
  if (!src) return;
  if (profile.length < 2) return src.setData(empty);
  const L = makeLocal(profile[0].lonlat);
  const stride = Math.max(1, Math.ceil(profile.length / 500));
  const half = 2.5;
  const feats: GeoJSON.Feature[] = [];
  for (let i = stride; i < profile.length + stride - 1; i += stride) {
    const a = profile[i - stride], b = profile[Math.min(i, profile.length - 1)];
    const [ax, ay] = L.fwd(a.lonlat), [bx, by] = L.fwd(b.lonlat);
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const nx = (-(by - ay) / len) * half, ny = ((bx - ax) / len) * half;
    const ring = [L.inv(ax + nx, ay + ny), L.inv(bx + nx, by + ny), L.inv(bx - nx, by - ny), L.inv(ax - nx, ay - ny), L.inv(ax + nx, ay + ny)];
    const agl = Math.max(0, (a.agl + b.agl) / 2);
    feats.push({ type: 'Feature', properties: { base: Math.max(0, agl - 1.5), top: agl + 1.5, conflict: a.conflict || b.conflict }, geometry: { type: 'Polygon', coordinates: [ring] } });
  }
  src.setData({ type: 'FeatureCollection', features: feats });
}

// ---------- compute ----------
let timer = 0;
function refreshAll() {
  history.replaceState(null, '', '#' + encodeState(state));
  renderMarkersIfNeeded();
  drawRouteLine();
  renderRouteTab();
  clearTimeout(timer);
  timer = window.setTimeout(compute, 120);
}
function renderMarkersIfNeeded() {
  if (markers.length !== state.wps.length || !!pilotMarker !== !!state.pilot) renderMarkers();
}

async function compute() {
  const seq = ++computeSeq;
  if (state.wps.length < 2) {
    profile = []; rules = []; render();
    return;
  }
  const pts = state.wps.map((w) => w.lonlat);
  const alts = state.wps.map((w) => w.alt);
  const len = lineLength(pts);
  const step = Math.max(3, len / 1200);
  const samples = sampleRoute(pts, alts, step);
  const takeoff = state.pilot ?? pts[0];
  try {
    $('profileNote').textContent = 'Loading buildings and terrain…';
    const [blds, gs] = await Promise.all([
      buildingsNear(pts, Math.max(61, state.s.corridor) + 5),
      groundSampler([...samples.map((s) => s.lonlat), takeoff, ...pts]),
    ]);
    if (seq !== computeSeq) return;
    ground = gs;
    takeoffElev = gs(takeoff);
    profile = computeProfile(samples, blds, { takeoffElev, margin: state.s.margin, corridor: state.s.corridor, ground: gs });
    rules = runRules({ profile, waypoints: pts, pilot: state.pilot, aerodromes, parks, certificate: state.s.cert, micro: state.s.micro, vlosM: state.s.vlos }, state.s.margin);
    const fb = gs.fallbackShare();
    const missing = blds.filter((b) => b.height == null).length;
    $('profileNote').textContent =
      `${blds.length.toLocaleString()} building parts loaded near the route; obstacles count within ${state.s.corridor} m of the flight line. Takeoff ground ${takeoffElev.toFixed(1)} m ASL.` +
      (missing ? ` ${missing} parts have no height (ignored, shown grey).` : '') +
      (fb > 0.01 ? ` ⚠ ${Math.round(fb * 100)}% of ground samples use coarse global terrain (outside City LiDAR).` : '');
  } catch (e) {
    console.error(e);
    $('profileNote').textContent = `Could not load data: ${(e as Error).message}`;
    profile = []; rules = [];
  }
  render();
}

function render() {
  drawConflicts();
  renderRouteTab();
  chart.set(profile.length ? { profile, takeoffElev, margin: state.s.margin, cert: state.s.cert } : null);
  renderHyper();
  renderRules();
}

// ---------- route tab ----------
function renderRouteTab() {
  const n = state.wps.length;
  const len = n > 1 ? lineLength(state.wps.map((w) => w.lonlat)) : 0;
  const conflicts = profile.filter((p) => p.conflict).length;
  const sug = profile.length ? suggestConstantAltitude(profile, takeoffElev, state.s.margin) : null;
  const maxAgl = profile.length ? Math.max(...profile.map((p) => p.agl)) : null;
  $('summary').innerHTML = [
    ['Length', n > 1 ? fmtDist(len) : '–', ''],
    ['Lowest safe', sug != null ? `${sug} m` : '–', ''],
    ['Max AGL', maxAgl != null ? `${Math.round(maxAgl)} m` : '–', maxAgl != null && maxAgl > 122 ? 'bad' : ''],
    ['Conflicts', profile.length ? String(conflicts) : '–', conflicts ? 'bad' : ''],
  ].map(([k, v, c]) => `<div class="${c}"><b>${v}</b><span>${k}</span></div>`).join('');

  const note = $('suggestNote');
  if (sug != null) {
    const per = suggestPerWaypoint(profile, n, takeoffElev, state.s.margin);
    const sugAgl = Math.max(...profile.map((p) => takeoffElev + sug - p.ground));
    note.innerHTML = `Lowest constant altitude clearing everything by ${state.s.margin} m: <b>${sug} m</b> above takeoff (max ${Math.round(sugAgl)} m AGL)` +
      (sugAgl > 122 ? ' <b style="color:var(--red)">exceeds 122 m AGL</b>' : '') +
      (n > 2 ? `. Per-waypoint: ${per.join(' / ')} m <a href="#" id="applyPer">apply</a>` : '');
    $('applyPer')?.addEventListener('click', (ev) => { ev.preventDefault(); per.forEach((a, i) => (state.wps[i].alt = a)); refreshAll(); });
  } else note.textContent = n < 2 ? 'Tap the map to set A, then B.' : '';

  const list = $('wplist');
  list.innerHTML = '';
  state.wps.forEach((w, i) => {
    const li = document.createElement('li');
    const d = state.pilot ? ` · ${fmtDist(haversine(state.pilot, w.lonlat))} from pilot` : '';
    li.innerHTML = `<span class="tag ${wpClass(i, n)}">${wpLabel(i, n)}</span>
      <small>${w.lonlat[1].toFixed(5)}, ${w.lonlat[0].toFixed(5)}${d}</small>
      <input type="number" min="0" max="500" step="1" value="${w.alt}" aria-label="Altitude ${wpLabel(i, n)}" inputmode="decimal" />
      <button title="Remove" aria-label="Remove ${wpLabel(i, n)}">✕</button>`;
    li.querySelector('input')!.addEventListener('change', (ev) => { w.alt = Number((ev.target as HTMLInputElement).value) || 0; refreshAll(); });
    li.querySelector('button')!.addEventListener('click', () => { state.wps.splice(i, 1); renderMarkers(); refreshAll(); });
    list.appendChild(li);
  });

  const pi = $('pilotInfo');
  if (profile.length) {
    const ctx = { profile, waypoints: state.wps.map((w) => w.lonlat), pilot: state.pilot, aerodromes, parks, certificate: state.s.cert, micro: state.s.micro, vlosM: state.s.vlos };
    pi.textContent = state.pilot
      ? `Pilot: farthest point on route is ${fmtDist(maxDistanceFromPilot(ctx))} away (slant), VLOS limit ${fmtDist(state.s.vlos)}.`
      : 'No pilot pin: takeoff and distances are measured from A. Use "Pilot" to set where you stand.';
  } else pi.textContent = '';
}

$('altAll').addEventListener('change', () => {
  const v = Number(($('altAll') as HTMLInputElement).value) || 0;
  state.wps.forEach((w) => (w.alt = v));
  refreshAll();
});
$('suggestBtn').addEventListener('click', () => {
  if (!profile.length) return;
  const v = suggestConstantAltitude(profile, takeoffElev, state.s.margin);
  ($('altAll') as HTMLInputElement).value = String(v);
  state.wps.forEach((w) => (w.alt = v));
  refreshAll();
});
$('reverseBtn').addEventListener('click', () => { state.wps.reverse(); renderMarkers(); refreshAll(); });
$('clearBtn').addEventListener('click', () => { state.wps = []; state.pilot = null; renderMarkers(); setMode('a'); refreshAll(); });
$('locateBtn').addEventListener('click', () => {
  navigator.geolocation.getCurrentPosition(
    (pos) => { state.pilot = [pos.coords.longitude, pos.coords.latitude]; renderMarkers(); refreshAll(); },
    (err) => alert(`Location unavailable: ${err.message}`),
    { enableHighAccuracy: true, timeout: 15000 },
  );
});

// ---------- export ----------
const exportPts = () => state.wps.map((w) => ({ lonlat: w.lonlat, alt: w.alt }));
$('shareBtn').addEventListener('click', async () => {
  const url = location.href;
  if (navigator.share) { try { await navigator.share({ title: 'Drone hyperlapse route', url }); return; } catch { /* fall through */ } }
  await navigator.clipboard?.writeText(url);
  ($('shareBtn') as HTMLButtonElement).textContent = 'Copied ✓';
  setTimeout(() => (($('shareBtn') as HTMLButtonElement).textContent = 'Copy link'), 1500);
});
$('kmlBtn').addEventListener('click', () => state.wps.length > 1 && download('hyperlapse-route.kml', toKml('Hyperlapse route', exportPts(), takeoffElev, state.pilot), 'application/vnd.google-earth.kml+xml'));
$('csvBtn').addEventListener('click', () => state.wps.length > 1 && ground && download('hyperlapse-route.csv', toCsv(exportPts(), ground, takeoffElev), 'text/csv'));
$('litchiBtn').addEventListener('click', () => state.wps.length > 1 && download('hyperlapse-litchi.csv', toLitchiCsv(exportPts(), state.s.speed, state.s.interval), 'text/csv'));

// ---------- hyperlapse ----------
const sel = $('drone') as HTMLSelectElement;
sel.innerHTML = DRONE_PRESETS.map((d) => `<option value="${d.id}">${d.name}</option>`).join('');
function renderHyper() {
  const out = $('hyperOut');
  if (state.wps.length < 2) { out.innerHTML = '<div><dt>Set A and B to calculate.</dt></div>'; $('badgeHyper').className = ''; return; }
  const pts = state.wps.map((w) => w.lonlat);
  const len = lineLength(pts);
  const pilot = state.pilot ?? pts[0];
  const maxAlt = Math.max(...state.wps.map((w) => w.alt));
  const r = hyperlapse({
    routeLengthM: len, speedMs: state.s.speed, intervalS: state.s.interval, fps: state.s.fps, ratedMin: state.s.ratedMin,
    transitM: haversine(pilot, pts[0]) + haversine(pts[pts.length - 1], pilot), verticalM: 2 * maxAlt,
  });
  const cls = r.status;
  out.innerHTML = [
    ['Route length', fmtDist(len)],
    ['Hyperlapse flight', fmtDuration(r.flightTimeS)],
    ['Photos', r.photos.toLocaleString()],
    ['Final video', `${r.videoS.toFixed(1)} s @ ${state.s.fps} fps`],
    ['Total incl. transit', fmtDuration(r.totalS)],
    ['Battery budget (70%)', fmtDuration(r.usableS)],
  ].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('') +
    `<div class="${cls}" style="grid-column:1/-1"><dt>Battery</dt><dd>${cls === 'ok' ? '✓ Fits one battery' : cls === 'tight' ? '⚠ Tight: over 70% of rated time' : '✕ Needs more than one battery'} · ${Math.round(r.batteryFraction * 100)}% of rated</dd></div>`;
  $('badgeHyper').className = cls === 'ok' ? 'green' : cls === 'tight' ? 'yellow' : 'red';
}

// ---------- rules ----------
function renderRules() {
  const ul = $('rules');
  if (!rules.length) { ul.innerHTML = '<li class="green"><b>No route yet</b><p>Set A and B to run the checks.</p></li>'; $('badgeRules').className = ''; $('badgeProfile').className = ''; return; }
  ul.innerHTML = rules.map((r) => `<li class="${r.level}"><b>${r.level === 'red' ? '✕' : r.level === 'yellow' ? '!' : '✓'} ${r.title}</b><p>${r.detail}${r.link ? ` <a href="${r.link.href}" target="_blank" rel="noopener">${r.link.text} ↗</a>` : ''}</p></li>`).join('');
  const worst: Level = rules.some((r) => r.level === 'red') ? 'red' : rules.some((r) => r.level === 'yellow') ? 'yellow' : 'green';
  $('badgeRules').className = worst;
  $('badgeProfile').className = profile.some((p) => p.conflict) ? 'red' : 'green';
}

// ---------- chart ----------
const chart = new ProfileChart($('chart') as HTMLCanvasElement, $('tip'), (i) => {
  if (i < 0 || !profile[i]) hoverMarker.remove();
  else hoverMarker.setLngLat(profile[i].lonlat).addTo(map);
});

// ---------- settings inputs ----------
const bind = (id: string, key: keyof AppState['s'], num = true) => {
  const el = $(id) as HTMLInputElement;
  const v = state.s[key];
  if (el.type === 'checkbox') el.checked = Boolean(v); else el.value = String(v);
  el.addEventListener('change', () => {
    (state.s as unknown as Record<string, unknown>)[key] = el.type === 'checkbox' ? el.checked : num ? Number(el.value) : el.value;
    refreshAll();
  });
};
bind('margin', 'margin'); bind('corridor', 'corridor'); bind('speed', 'speed'); bind('interval', 'interval'); bind('fps', 'fps');
bind('ratedMin', 'ratedMin'); bind('cert', 'cert', false); bind('micro', 'micro'); bind('vlos', 'vlos'); bind('date', 'date', false);
sel.value = state.s.drone;
sel.addEventListener('change', () => {
  const d = DRONE_PRESETS.find((x) => x.id === sel.value)!;
  state.s.drone = d.id;
  if (d.id !== 'custom') { state.s.ratedMin = d.ratedMin; state.s.micro = d.weightG < 250; }
  ($('ratedMin') as HTMLInputElement).value = String(state.s.ratedMin);
  ($('micro') as HTMLInputElement).checked = state.s.micro;
  refreshAll();
});
if (state.wps.length) ($('altAll') as HTMLInputElement).value = String(state.wps[0].alt);

// ---------- weather & sun ----------
function renderSun() {
  const p = state.wps[0]?.lonlat ?? TORONTO;
  const t = sunTimes(p, state.s.date || todayToronto());
  $('sun').innerHTML = [
    ['Sunrise', t.sunrise], ['Golden hour ends', t.goldenMorningEnd], ['Golden hour starts', t.goldenEveningStart], ['Sunset', t.sunset],
    ['Civil dawn', t.civilDawn], ['Civil dusk', t.civilDusk],
  ].map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('');
}
$('date').addEventListener('change', renderSun);
$('wxBtn').addEventListener('click', async () => {
  const p = state.wps[0]?.lonlat ?? TORONTO;
  const agl = profile.length ? profile.reduce((s, x) => s + x.agl, 0) / profile.length : state.wps[0]?.alt ?? 60;
  $('wx').innerHTML = '<p class="muted">Loading forecast…</p>';
  try {
    const hrs = await fetchWind(p, state.s.date || todayToronto(), agl);
    $('wx').innerHTML = `<p class="muted">Wind at ~${Math.round(agl)} m AGL (interpolated from Open-Meteo 10/80/120 m). Red = over 8 m/s, close to the Mini's 10.7 m/s limit.</p>
      <table><tr><th>Time</th><th>Wind @alt</th><th>Gust 10 m</th><th>From</th></tr>${hrs
        .filter((_, i) => i >= 5 && i <= 21)
        .map((h) => `<tr class="${h.speedAtAlt > 8 || h.gust10 > 10.7 ? 'windy' : ''}"><td>${h.time}</td><td>${h.speedAtAlt.toFixed(1)} m/s</td><td>${h.gust10.toFixed(1)}</td><td>${compass(h.dir)}</td></tr>`)
        .join('')}</table>`;
  } catch (e) {
    $('wx').innerHTML = `<p class="muted">Forecast unavailable: ${(e as Error).message} (Open-Meteo covers about 16 days ahead).</p>`;
  }
});
const compass = (d: number) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(d / 45) % 8];

// ---------- tabs & sheet ----------
const sheet = $('sheet');
document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    document.querySelectorAll<HTMLElement>('.tab').forEach((t) => (t.hidden = t.id !== `tab-${b.dataset.tab}`));
    if (sheet.classList.contains('min')) { sheet.className = 'half'; }
    if (b.dataset.tab === 'profile') requestAnimationFrame(() => chart.draw());
    if (b.dataset.tab === 'more') renderSun();
  }),
);
const sizes = ['min', 'half', 'full'];
$('grip').addEventListener('click', () => { sheet.className = sizes[(sizes.indexOf(sheet.className) + 1) % 3]; requestAnimationFrame(() => chart.draw()); });
let dragY: number | null = null;
$('grip').addEventListener('pointerdown', (e) => (dragY = e.clientY));
window.addEventListener('pointerup', (e) => {
  if (dragY == null) return;
  const dy = e.clientY - dragY; dragY = null;
  if (Math.abs(dy) < 30) return;
  const i = sizes.indexOf(sheet.className);
  sheet.className = sizes[Math.max(0, Math.min(2, i + (dy < 0 ? 1 : -1)))];
  requestAnimationFrame(() => chart.draw());
});

// ---------- map controls ----------
let is3d = true;
$('toggle3d').addEventListener('click', () => {
  is3d = !is3d;
  $('toggle3d').textContent = is3d ? '2D' : '3D';
  map.setLayoutProperty('bldg-3d', 'visibility', is3d && layerOn('buildings') ? 'visible' : 'none');
  map.setLayoutProperty('bldg-conflict', 'visibility', is3d ? 'visible' : 'none');
  map.setLayoutProperty('bldg-2d', 'visibility', !is3d && layerOn('buildings') ? 'visible' : 'none');
  map.easeTo({ pitch: is3d ? 55 : 0, bearing: is3d ? -17 : 0, duration: 600 });
});
$('layersBtn').addEventListener('click', () => {
  const l = $('layers'); l.hidden = !l.hidden;
  $('layersBtn').setAttribute('aria-expanded', String(!l.hidden));
});
const layerOn = (k: string) => (document.querySelector(`#layers input[data-layer="${k}"]`) as HTMLInputElement).checked;
function applyLayerToggles() {
  if (!map.getLayer('bldg-3d')) return;
  const vis = (b: boolean) => (b ? 'visible' : 'none');
  map.setFilter('rings-fill', layerOn('airports') && layerOn('heliports') ? null : ['==', ['get', 'type'], layerOn('airports') ? 'airport' : layerOn('heliports') ? 'heliport' : '__none']);
  map.setFilter('rings-line', map.getFilter('rings-fill') ?? null);
  map.setFilter('rings-label', map.getFilter('rings-fill') ?? null);
  for (const id of ['parks-fill', 'parks-line']) map.setLayoutProperty(id, 'visibility', vis(layerOn('parks')));
  map.setLayoutProperty('hillshade', 'visibility', vis(layerOn('hillshade')));
  map.setLayoutProperty('bldg-3d', 'visibility', vis(layerOn('buildings') && is3d));
  map.setLayoutProperty('bldg-2d', 'visibility', vis(layerOn('buildings') && !is3d));
}
document.querySelectorAll('#layers input').forEach((i) => i.addEventListener('change', applyLayerToggles));

// ---------- search (Photon / OSM, no key) ----------
const q = $('q') as HTMLInputElement;
const results = $('results');
let searchTimer = 0;
async function search(text: string) {
  if (text.trim().length < 3) { results.hidden = true; return; }
  const u = new URL('https://photon.komoot.io/api/');
  u.search = new URLSearchParams({ q: text, limit: '6', lat: '43.70', lon: '-79.40', bbox: '-79.80,43.50,-79.00,43.95', lang: 'en' }).toString();
  try {
    const r = await fetch(u);
    const j = await r.json();
    results.innerHTML = '';
    for (const f of j.features as GeoJSON.Feature<GeoJSON.Point>[]) {
      const p = f.properties as Record<string, string>;
      const li = document.createElement('li');
      li.tabIndex = 0;
      li.innerHTML = `${p.name ?? [p.housenumber, p.street].filter(Boolean).join(' ')}<small>${[p.street && p.name ? p.street : '', p.district, p.city].filter(Boolean).join(', ')}</small>`;
      const go = () => {
        map.flyTo({ center: f.geometry.coordinates as LonLat, zoom: 16.5 });
        results.hidden = true; q.blur();
      };
      li.addEventListener('click', go);
      li.addEventListener('keydown', (e) => e.key === 'Enter' && go());
      results.appendChild(li);
    }
    results.hidden = !results.children.length;
  } catch { results.hidden = true; }
}
q.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = window.setTimeout(() => search(q.value), 300); });
$('search').addEventListener('submit', (e) => { e.preventDefault(); search(q.value); });
document.addEventListener('click', (e) => { if (!$('search').contains(e.target as Node)) results.hidden = true; });

window.addEventListener('hashchange', () => {
  const s = decodeState(location.hash);
  if (encodeState(s) !== encodeState(state)) { state = s; renderMarkers(); refreshAll(); }
});

legend();
(window as unknown as { __map: MLMap }).__map = map; // handy for debugging in the console
setMode(state.wps.length >= 2 ? 'info' : state.wps.length ? 'b' : 'a');
renderMarkers();
renderSun();
