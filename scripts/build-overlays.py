#!/usr/bin/env python3
"""Build small overlay files: aerodromes.json (OurAirports) and parks.geojson (Toronto Green Spaces).

Usage: python3 -I scripts/build-overlays.py <raw_dir> <out_dir>
"""
import csv, json, sys, os

RAW, OUT = sys.argv[1], sys.argv[2]
# City of Toronto bbox, expanded ~12 km so rings that reach into the city are kept.
BBOX = (-79.80, 43.47, -78.95, 43.97)
CITY_PARK = {"Park", "Open Green Space", "Civic Centre Square"}
OTHER = {"OTHER_TRCA", "OTHER_PROVINCIAL_FEDERAL"}


def r6(v):
    return round(v, 6)


def round_coords(c):
    if isinstance(c[0], (int, float)):
        return [r6(c[0]), r6(c[1])]
    return [round_coords(x) for x in c]


# ---- aerodromes ----
out = []
with open(os.path.join(RAW, "airports.csv"), newline="", encoding="utf-8") as f:
    for row in csv.DictReader(f):
        t = row["type"]
        if t == "closed" or t not in {"large_airport", "medium_airport", "small_airport", "heliport", "seaplane_base"}:
            continue
        lon, lat = float(row["longitude_deg"]), float(row["latitude_deg"])
        if not (BBOX[0] <= lon <= BBOX[2] and BBOX[1] <= lat <= BBOX[3]):
            continue
        kind = "heliport" if t == "heliport" else "seaplane" if t == "seaplane_base" else "airport"
        out.append({"ident": row["ident"], "name": row["name"], "type": kind, "lon": r6(lon), "lat": r6(lat)})
out.sort(key=lambda a: (a["type"], a["name"]))
with open(os.path.join(OUT, "aerodromes.json"), "w") as f:
    json.dump(out, f, separators=(",", ":"))
print(f"aerodromes: {len(out)} ({sum(a['type']=='heliport' for a in out)} heliports)")

# ---- parks ----
src = json.load(open(os.path.join(RAW, "green.geojson")))
feats = []
for ft in src["features"]:
    p = ft["properties"]
    cls = p.get("AREA_CLASS")
    kind = "city" if cls in CITY_PARK else "other" if cls in OTHER else None
    if not kind or not ft.get("geometry"):
        continue
    feats.append({
        "type": "Feature",
        "properties": {"name": (p.get("AREA_NAME") or "Unnamed").title(), "kind": kind, "class": cls},
        "geometry": {"type": ft["geometry"]["type"], "coordinates": round_coords(ft["geometry"]["coordinates"])},
    })
with open(os.path.join(OUT, "parks.geojson"), "w") as f:
    json.dump({"type": "FeatureCollection", "features": feats}, f, separators=(",", ":"))
print(f"parks: {len(feats)} ({sum(x['properties']['kind']=='city' for x in feats)} city)")
