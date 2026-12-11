# Toronto Drone Hyperlapse Route Planner

**Live site: https://abedinio.github.io/toronto-drone-hyperlapse-planner/**

Plan drone hyperlapse flights over the City of Toronto. Pick a start (A) and an end (B) on a
3D map of every building with its measured height, and the app tells you:

- the lowest altitude that clears every building along the route, with a safety margin
- whether the route touches Canadian drone rules (122 m AGL, airports/heliports, City parks, line of sight)
- how long the flight takes, how many photos it shoots, how long the final video is, and whether it fits one battery

It is a static site: no backend, no API keys. It works on a phone in the field.

> **Disclaimer: this app is a planning aid only.** Data can be wrong or out of date, and rules change.
> Always confirm with [NAV Drone](https://www.navcanada.ca/en/flight-planning/drone-flight-planning.aspx)
> and the [NRC Drone Site Selection Tool](https://nrc.canada.ca/en/drone-tool-2/) before flying.

| Route on the 3D map | Height profile | Rule checks | Hyperlapse |
|---|---|---|---|
| ![Route](docs/screenshots/02-route.png) | ![Profile](docs/screenshots/03-profile.png) | ![Rules](docs/screenshots/06-rules-full.png) | ![Hyperlapse](docs/screenshots/04-hyperlapse.png) |

![Desktop layout](docs/screenshots/12-desktop.png)

## Features

**Map**
- 3D buildings extruded from the City of Toronto 3D Massing data, coloured by height, with a legend. 2D/3D toggle.
- Tap a building (ⓘ mode) for its height, base elevation, roof elevation and source. Buildings with no height are grey and flagged.
- Toggle overlays: 5.6 km rings around airports, 1.9 km rings around heliports (hospital helipads included), City parks, terrain shading.
- Search by address or place (Photon / OpenStreetMap).

**Route planning**
- Tap to set A and B, add waypoints (inserted on the nearest leg), all draggable.
- Altitude per point, or one altitude for all. Altitudes are **above takeoff**, like the DJI Fly app shows; the app also reports AGL.
- Pilot pin (or "Pilot = my location"), with dashed lines and distances from the pilot to each point.
- Height profile along the route: ground, building tops, your flight line, the safety margin (default 15 m) and the legal ceiling. Conflicts are red on the chart, on the route line, on the 3D flight ribbon and on the buildings themselves.
- "Use lowest safe" sets the lowest constant altitude that clears everything; with waypoints it also suggests per-waypoint altitudes.

**Hyperlapse calculator**
- Speed, photo interval and output fps (defaults: 1.5 m/s, 1 photo every 2 s, 30 fps).
- Route length, flight time, photo count, final video length, total time including climb/descent and transit from/to the pilot.
- Battery check against 70% of rated flight time, with presets (DJI Mini 5 Pro standard/Plus, Mini 4 Pro, Mini 3 Pro, Air 3S, Mavic 3 Pro, custom).

**Rule checks** (red / yellow / green)
- Building and terrain clearance.
- Above 122 m AGL. The exception for flying up to 30 m above a building within 61 m horizontally is applied only for Advanced certificate holders.
- Within 5.6 km of an airport or 1.9 km of a heliport: NAV CANADA authorization may be needed (red for Basic operations).
- Takeoff/landing in a City park (red) or flying over one (yellow).
- Any point farther from the pilot than your VLOS limit (default 1000 m, slant distance).
- A reminder that much of Toronto is controlled airspace (Pearson, Billy Bishop).
- Settings for certificate (none/Basic/Advanced) and the under-250 g micro-drone category.

**Weather and sun** (More tab): Open-Meteo wind at your flight altitude by hour, plus sunrise, sunset, golden hour and civil twilight for any date.

**Save and export**: the whole route and settings live in the URL (bookmark or share it). Export to KML (absolute altitudes), CSV (lat, lon, altitude above takeoff, MSL and AGL) and Litchi Mission Hub CSV.

## How the numbers are worked out

- The route is sampled every few metres. At each sample the app reads ground elevation from the LiDAR terrain tiles and finds the tallest building within the corridor half-width (default 10 m) of the flight line.
- Building top (m above sea level) = the building's own base elevation + its height, both from the 3D Massing data.
- Takeoff elevation is the ground at the pilot pin, or at A if there's no pilot pin. Flight altitude above sea level = takeoff elevation + altitude above takeoff. AGL = that minus the ground under the drone. These differ a lot around Toronto's ravines and bluffs.
- A sample is a conflict when the flight is less than the safety margin above the obstacle top.

## Data sources and licences

| Data | Source | Date | Licence |
|---|---|---|---|
| Building footprints, heights, base elevations | [City of Toronto 3D Massing](https://open.toronto.ca/dataset/3d-massing/) (2026 shapefile) | published 2026-12-09 | [Open Government Licence – Toronto](https://open.toronto.ca/open-data-license/) |
| Ground elevation | [City of Toronto Triangular Irregular Network (TIN)](https://open.toronto.ca/dataset/triangular-irregular-network-tin/), from 2023 LiDAR, 2.5 m | published 2024-09-04 | Open Government Licence – Toronto |
| Ground elevation outside the city | [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Terrarium), loaded live | – | Various open licences, see [attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) |
| Airports and heliports | [OurAirports](https://ourairports.com/data/) `airports.csv` | downloaded 2026-12-11 | Public domain |
| City parks | [City of Toronto Green Spaces](https://open.toronto.ca/dataset/green-spaces/) (classes Park, Open Green Space, Civic Centre Square; TRCA and provincial/federal land shown as "other public land") | published 2026-11-24 | Open Government Licence – Toronto |
| Basemap | [OpenFreeMap](https://openfreemap.org/) "Liberty" style, © [OpenMapTiles](https://openmaptiles.org/), © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) | live | ODbL (data), BSD/CC-BY (style) |
| Search | [Photon](https://photon.komoot.io/) (komoot), OpenStreetMap data | live | ODbL |
| Wind | [Open-Meteo](https://open-meteo.com/) forecast API | live | CC BY 4.0 |

Known limitations:
- OurAirports may miss some hospital helipads, and it doesn't include controlled airspace boundaries. Always check NAV Drone.
- Notes on the 2026 3D Massing release: it stores about 11,000 complex buildings as thousands of tiny triangle slivers each. The build script merges each building's parts by height (stepped towers keep their steps). A small share of parts have no height (15 of about 1,700 along a 1 km downtown test route). They're shown grey and ignored in clearance checks.
- The map itself is drawn without terrain (buildings stand on a flat plane), but every calculation uses real ground elevation.
- Toronto Municipal Code Chapter 608 governs drones in City parks. Check the City's current rules and any permits.

## Setup

Requirements: Node 20+.

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests: geometry, profile, rules, hyperlapse maths, URL state, export
npm run build      # static site in dist/
```

The preprocessed data (`public/data/`) is committed, so you don't need to rebuild it to run the site.

### Rebuilding the data

Requirements: GDAL (with SpatiaLite), tippecanoe, the pmtiles CLI, Python 3 with numpy. On macOS:

```bash
brew install gdal tippecanoe pmtiles
npm run data            # everything (downloads ~400 MB into data-raw/, about 4 minutes)
bash scripts/build-all.sh buildings   # or one step: overlays | buildings | dem
```

| Script | Output |
|---|---|
| `scripts/build-all.sh` | Downloads the sources and runs every step |
| `scripts/build-overlays.py` | `aerodromes.json` (Toronto region), `parks.geojson` |
| ogr2ogr + tippecanoe (in `build-all.sh`) | `buildings.pmtiles`: vector tiles, zoom 13–15, full detail at z15 |
| `scripts/build-dem.py` | `dem.pmtiles`: terrarium-encoded elevation tiles, zoom 10–14 (~7 m pixels) |

### Screenshots

`scripts/screenshots-phone.mjs` and `scripts/screenshots-extra.mjs` drive a local Chrome through `npm run preview`:

```bash
npm run build && npx vite preview --port 4173 &
node scripts/screenshots-phone.mjs docs/screenshots && node scripts/screenshots-extra.mjs docs/screenshots
```

## Deployment

Every push to `main` runs the tests, builds the site and deploys it to GitHub Pages (`.github/workflows/deploy.yml`).
In the repository settings, set **Pages → Source** to **GitHub Actions**.

## Licence

Code: MIT (see `LICENSE`). Data: see the table above. Keep the attributions if you redistribute.
