#!/usr/bin/env bash
# Download open data and build the compact files the site loads from public/data/.
# Requires: curl, unzip, python3 + numpy, GDAL CLI (ogr2ogr, gdal_rasterize, gdalwarp), tippecanoe, pmtiles.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RAW="$ROOT/data-raw"
OUT="$ROOT/public/data"
mkdir -p "$RAW" "$OUT"

CKAN=https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset
MASSING_URL="$CKAN/387b2e3b-2a76-4199-8b3b-0b7d22e2ec10/resource/41b2075d-1aad-4b17-9f61-7bf2de404cd8/download/3dmassingshapefile_2026_wgs84.zip"
GREEN_URL="$CKAN/9a284a84-b9ff-484b-9e30-82f22c1780b9/resource/7a26629c-b642-4093-b33c-a5a21e4f3d22/download/green-spaces-4326.geojson"
TIN_URL="$CKAN/4ab91af6-6b08-4318-aee0-87f163891e53/resource/6877e492-e416-4ce0-bff1-37ffbcc53409/download/triangular-irregular-network.zip"
AIRPORTS_URL=https://davidmegginson.github.io/ourairports-data/airports.csv

fetch() { [ -s "$RAW/$1" ] || { echo "downloading $1"; curl -fsSL --retry 3 -o "$RAW/$1" "$2"; }; }
fetch massing.zip "$MASSING_URL"
fetch green.geojson "$GREEN_URL"
fetch tin.zip "$TIN_URL"
fetch airports.csv "$AIRPORTS_URL"
[ -d "$RAW/massing" ] || unzip -oq "$RAW/massing.zip" -d "$RAW/massing"
[ -d "$RAW/tin" ] || unzip -oq "$RAW/tin.zip" -d "$RAW/tin"

# Optional argument: overlays | buildings | dem (default: all)
STEP="${1:-all}"
run() { [ "$STEP" = all ] || [ "$STEP" = "$1" ]; }

# 1. overlays
run overlays && python3 -I "$ROOT/scripts/build-overlays.py" "$RAW" "$OUT"

# 2. buildings → vector PMTiles (layer "buildings": id, h = height m, b = base elevation m ASL)
if run buildings; then
SHP=$(ls "$RAW"/massing/*.shp | head -1)
LAYER=$(basename "$SHP" .shp)
# The 2026 release stores ~11k complex buildings as thousands of tiny (often zero-area) triangle
# slivers each. Merge the parts of each building that share a height and base elevation, so
# stepped towers keep their steps but the tiles stay small. Degenerate slivers vanish in the union.
ogr2ogr -f GeoJSONSeq -t_srs EPSG:4326 -lco COORDINATE_PRECISION=7 -dim XY -nlt PROMOTE_TO_MULTI \
  -dialect SQLite -sql "SELECT ST_Union(ST_MakeValid(geometry)) AS geometry, buildingid AS id, ROUND(bldgheight,1) AS h, ROUND(baseelev,1) AS b FROM \"$LAYER\" GROUP BY buildingid, ROUND(bldgheight,1), ROUND(baseelev,1)" \
  "$RAW/buildings.geojsonl" "$SHP"
tippecanoe -f -o "$OUT/buildings.pmtiles" -l buildings -Z13 -z15 \
  --drop-smallest-as-needed --no-tiny-polygon-reduction-at-maximum-zoom --simplify-only-low-zooms \
  --attribution='<a href="https://open.toronto.ca/dataset/3d-massing/">City of Toronto 3D Massing 2026</a>' \
  "$RAW/buildings.geojsonl"
fi

# 3. ground elevation → terrarium PMTiles
run dem && python3 -I "$ROOT/scripts/build-dem.py" "$RAW/tin/2023_TIN.shp" "$RAW/dem-work" "$OUT/dem.pmtiles"

ls -lh "$OUT"
