#!/usr/bin/env python3
"""Rasterize the City of Toronto 2023 LiDAR TIN into terrarium-encoded PNG tiles (PMTiles).

Pipeline: TIN polygons (MTM10) --gdal_rasterize--> 2.5 m grid --gdalwarp--> Web Mercator grid
aligned to zoom-14 tiles --numpy--> terrarium RGBA PNG tiles --sqlite--> MBTiles --pmtiles--> PMTiles.
Lower zooms (10-13) are built by 2x2 averaging of the elevation grid (never of encoded RGB).

Usage: python3 -I scripts/build-dem.py <tin.shp> <work_dir> <out.pmtiles>
Requires: GDAL CLI, numpy, pmtiles CLI.
"""
import math, os, sqlite3, struct, subprocess, sys, zlib
import numpy as np

SHP, WORK, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
MAXZ, MINZ = 14, 10
BBOX = (-79.64, 43.58, -79.11, 43.86)  # City of Toronto
R = 6378137.0
ORIGIN = math.pi * R
os.makedirs(WORK, exist_ok=True)


def run(*a):
    print("+", " ".join(a), flush=True)
    subprocess.run(a, check=True)


def tile_xy(lon, lat, z):
    n = 2 ** z
    x = (lon + 180) / 360 * n
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    return int(x), int(y)


# 1. rasterize the TIN at 2.5 m in its native CRS
fine = os.path.join(WORK, "dem_mtm.tif")
if not os.path.exists(fine):
    run("gdal_rasterize", "-a", "Avg_Elev", "-tr", "2.5", "2.5", "-a_nodata", "-9999", "-ot", "Float32",
        "-co", "COMPRESS=DEFLATE", "-co", "TILED=YES", "-co", "BIGTIFF=YES", SHP, fine)

# 2. warp to Web Mercator on the exact z14 pixel grid
x0, y0 = tile_xy(BBOX[0], BBOX[3], MAXZ)
x1, y1 = tile_xy(BBOX[2], BBOX[1], MAXZ)
x1 += 1; y1 += 1
res = 2 * ORIGIN / (256 * 2 ** MAXZ)
te = (-ORIGIN + x0 * 256 * res, ORIGIN - y1 * 256 * res, -ORIGIN + x1 * 256 * res, ORIGIN - y0 * 256 * res)
raw = os.path.join(WORK, "dem_3857.bil")
run("gdalwarp", "-overwrite", "-t_srs", "EPSG:3857", "-te", *map(str, te), "-tr", str(res), str(res),
    "-r", "average", "-dstnodata", "-9999", "-ot", "Float32", "-of", "ENVI", fine, raw)
W, H = (x1 - x0) * 256, (y1 - y0) * 256
grid = np.fromfile(raw, dtype="<f4").reshape(H, W)
grid[grid < -1000] = np.nan
print(f"grid {W}x{H}, elev {np.nanmin(grid):.1f}..{np.nanmax(grid):.1f} m, coverage {np.isfinite(grid).mean():.1%}")


# 3. encode tiles
def png(rgba):
    h, w, _ = rgba.shape
    raw = b"".join(b"\x00" + rgba[j].tobytes() for j in range(h))
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) + \
        chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def terrarium(e):
    ok = np.isfinite(e)
    v = np.where(ok, np.round(e * 10) / 10 + 32768, 0)  # 0.1 m precision keeps tiles small
    r = np.floor(v / 256)
    g = np.floor(v - r * 256)
    b = np.floor((v - np.floor(v)) * 256)
    a = np.where(ok, 255, 0)
    return np.dstack([r, g, b, a]).astype(np.uint8)


mb = os.path.join(WORK, "dem.mbtiles")
if os.path.exists(mb):
    os.remove(mb)
db = sqlite3.connect(mb)
db.execute("CREATE TABLE metadata (name TEXT, value TEXT)")
db.execute("CREATE TABLE tiles (zoom_level INT, tile_column INT, tile_row INT, tile_data BLOB)")
meta = {"name": "toronto-dem", "format": "png", "type": "baselayer", "minzoom": str(MINZ), "maxzoom": str(MAXZ),
        "bounds": ",".join(map(str, BBOX)), "encoding": "terrarium",
        "attribution": "City of Toronto 2023 LiDAR TIN (OGL-Toronto)"}
db.executemany("INSERT INTO metadata VALUES (?,?)", meta.items())

g, gx0, gy0 = grid, x0, y0
n_tiles = 0
for z in range(MAXZ, MINZ - 1, -1):
    th, tw = g.shape[0] // 256, g.shape[1] // 256
    for j in range(th):
        for i in range(tw):
            t = g[j * 256:(j + 1) * 256, i * 256:(i + 1) * 256]
            if not np.isfinite(t).any():
                continue
            x, y = gx0 + i, gy0 + j
            db.execute("INSERT INTO tiles VALUES (?,?,?,?)", (z, x, (2 ** z - 1) - y, png(terrarium(t))))
            n_tiles += 1
    if z == MINZ:
        break
    # pad to even tile alignment, then 2x2 nan-mean downsample
    pl, pt = gx0 % 2, gy0 % 2
    g = np.pad(g, ((pt * 256, 0), (pl * 256, 0)), constant_values=np.nan)
    gx0 -= pl; gy0 -= pt
    if (g.shape[1] // 256) % 2:
        g = np.pad(g, ((0, 0), (0, 256)), constant_values=np.nan)
    if (g.shape[0] // 256) % 2:
        g = np.pad(g, ((0, 256), (0, 0)), constant_values=np.nan)
    with np.errstate(all="ignore"):
        g = np.nanmean(g.reshape(g.shape[0] // 2, 2, g.shape[1] // 2, 2), axis=(1, 3))
    gx0 //= 2; gy0 //= 2
db.commit(); db.close()
print(f"wrote {n_tiles} DEM tiles")
run("pmtiles", "convert", mb, OUT)
