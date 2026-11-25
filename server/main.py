"""Web-AWIPS gateway: EDEX Thrift -> JSON and compact binary for the browser.

Read-only by design: nothing here can write to EDEX or send a product.
"""
import hashlib, json, os, struct, time
from pathlib import Path
import numpy as np
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from shapely.geometry import box
from dynamicserialize.dstypes.com.raytheon.uf.common.dataplugin.radar.request import GetRadarDataRecordRequest
import edex
import derive

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / "cache"
CACHE.mkdir(exist_ok=True)
MAX_CACHE = int(os.environ.get("CACHE_MB", "1500")) * 1_000_000
app = FastAPI(title="Web-AWIPS gateway")
app.add_middleware(GZipMiddleware, minimum_size=2000, compresslevel=1)


@app.exception_handler(Exception)
async def on_error(_: Request, e: Exception):
    missing = isinstance(e, KeyError)
    msg = str(e.args[0]) if e.args else str(e)
    if "exception thrown:" in msg:
        msg = msg.split("exception thrown:")[-1]
    return JSONResponse({"error": msg.strip().split("\n")[0][:300] or type(e).__name__}, 404 if missing else 502)


def prune():
    fs = sorted(CACHE.glob("*.bin"), key=lambda f: f.stat().st_atime)
    total = sum(f.stat().st_size for f in fs)
    for f in fs:
        if total < MAX_CACHE:
            break
        total -= f.stat().st_size
        f.unlink(missing_ok=True)


prune()
_writes = 0


def cached_bin(key, fn):
    """Frames never change once decoded, so they are kept on disk."""
    global _writes
    f = CACHE / (hashlib.sha1(repr(key).encode()).hexdigest() + ".bin")

    def load():
        if f.exists():
            f.touch()
            return f.read_bytes()
        b = fn()
        tmp = f.with_suffix(f".{time.time_ns()}.tmp")
        tmp.write_bytes(b)
        tmp.replace(f)
        return b
    # The short TTL only collapses concurrent duplicate requests.
    b = edex.cache.get(("bin", key), 5, load)
    edex.cache.d.pop(("bin", key), None)
    _writes += 1
    if _writes % 200 == 0:
        prune()
    return Response(b, media_type="application/octet-stream", headers={"Cache-Control": "public, max-age=86400"})


def pack(header, *arrays):
    h = json.dumps(header, separators=(",", ":"), allow_nan=False).encode()
    h += b" " * ((4 - (len(h) % 4)) % 4)
    out = [struct.pack("<I", len(h)), h]
    for a in arrays:
        b = np.ascontiguousarray(a).tobytes()
        out += [b, b"\0" * ((4 - len(b) % 4) % 4)]
    return b"".join(out)


def quantize(a, header):
    """float grid -> uint16 with scale/offset; 65535 is missing."""
    a = np.asarray(a, dtype="<f4")
    bad = ~np.isfinite(a) | (np.abs(a) > 9e5) | (a <= -9998)
    if header.get("kind") == "sat":
        # Fill values in GOES tiles are a unique maximum around 4096 counts.
        bad |= a > (400 if header["unit"] == "K" else 4000)
    ok = a[~bad]
    lo, hi = (float(ok.min()), float(ok.max())) if ok.size else (0.0, 0.0)
    scale = (hi - lo) / 65000 or 1.0
    q = np.where(bad, 65535, np.rint((np.where(bad, lo, a) - lo) / scale)).astype("<u2")
    header.update(scale=scale, offset=lo, min=lo, max=hi, empty=not ok.size)
    return pack(header, q)


def decimate(a, geo, maxdim):
    """Subsample, adjusting the extent so cell centres stay exact."""
    ny, nx = a.shape
    s = max(1, -(-max(nx, ny) // maxdim))
    if s == 1:
        return a, geo
    x0, y0, x1, y1 = geo["extent"]
    dx, dy = (x1 - x0) / nx, (y1 - y0) / ny
    b = a[s // 2::s, s // 2::s]
    n2, m2 = b.shape
    left, top = x0 + (s // 2 + .5) * dx - s * dx / 2, y1 - (s // 2 + .5) * dy + s * dy / 2
    return b, {**geo, "nx": m2, "ny": n2, "extent": [left, top - n2 * s * dy, left + m2 * s * dx, top]}


@app.get("/api/status")
def status():
    t = time.time()
    try:
        n = edex.cache.get("types", 60, lambda: list(edex.dal().getSupportedDatatypes()))
        return {"ok": True, "host": edex.HOST, "types": [str(x) for x in n], "ms": int((time.time() - t) * 1000), "now": int(time.time() * 1000)}
    except Exception as e:
        return {"ok": False, "host": edex.HOST, "error": str(e)[:200], "now": int(time.time() * 1000)}


# ---------------------------------------------------------------- grids
@app.get("/api/grid/models")
def grid_models():
    return edex.locations("grid")


@app.get("/api/grid/params")
def grid_params(model: str):
    return edex.params("grid", model)


@app.get("/api/grid/levels")
def grid_levels(model: str, param: str):
    return [str(x) for x in edex.levels("grid", model, param)]


@app.get("/api/grid/times")
def grid_times(model: str, param: str, level: str):
    return [[edex.ref_ms(t), edex.fcst_s(t)] for t in edex.times("grid", model, param, level)]


@app.get("/api/grid/data")
def grid_data(model: str, param: str, level: str, ref: int, fcst: int, maxdim: int = Query(1200, le=4000, ge=16)):
    def go():
        t = edex.find_time(edex.times("grid", model, param, level), ref, fcst)
        r = edex.request("grid", model, (param,), (edex.level("grid", model, param, level),))
        gs = edex.dal().getGridData(r, [t])
        if not gs:
            raise KeyError("EDEX returned no grid")
        a, geo = decimate(gs[0].getRawData(), edex.grid_geometry(gs[0]), maxdim)
        return quantize(a, {"kind": "grid", "unit": str(gs[0].getUnit()), **geo})
    return cached_bin(("grid", edex.HOST, model, param, level, ref, fcst, maxdim), go)


# ---------------------------------------------------------------- satellite
@app.get("/api/sat/sectors")
def sat_sectors():
    return edex.locations("satellite")


@app.get("/api/sat/params")
def sat_params(sector: str):
    return edex.params("satellite", sector)


@app.get("/api/sat/times")
def sat_times(sector: str, param: str):
    return [[edex.ref_ms(t), 0] for t in edex.times("satellite", sector, param)]


@app.get("/api/sat/data")
def sat_data(sector: str, param: str, ref: int, maxdim: int = Query(2500, le=4000, ge=16)):
    def go():
        t = edex.find_time(edex.times("satellite", sector, param), ref)
        gs = edex.dal().getGridData(edex.request("satellite", sector, (param,)), [t])
        if not gs:
            raise KeyError("EDEX returned no image")
        a, geo = decimate(gs[0].getRawData(), edex.grid_geometry(gs[0]), maxdim)
        return quantize(a, {"kind": "sat", "unit": str(gs[0].getUnit()), **geo})
    return cached_bin(("sat", edex.HOST, sector, param, ref, maxdim), go)


# ---------------------------------------------------------------- radar
@app.get("/api/radar/sites")
def radar_sites():
    return edex.cache.get("radarsites", 86400, lambda: derive.radar_sites(CACHE))


@app.get("/api/radar/tilts")
def radar_tilts(icao: str, code: str):
    return sorted((float(str(l).replace("TILT", "")) for l in edex.levels("radar", icao, code)))


@app.get("/api/radar/times")
def radar_times(icao: str, code: str, tilt: float):
    return [[edex.ref_ms(t), 0] for t in edex.times("radar", icao, code, f"{tilt:.1f}TILT")]


@app.get("/api/radar/data")
def radar_data(icao: str, code: int, tilt: float, ref: int):
    def go():
        q = GetRadarDataRecordRequest()
        q.setRadarId(icao)
        q.setProductCode(code)
        q.setPrimaryElevationAngle(tilt)
        q.setTimeRange(edex.timerange(ref - 1000, ref + 1000))
        recs = edex.thrift().sendRequest(q).getData()
        if not recs:
            raise KeyError("EDEX returned no radar record")
        return derive.pack_radar(recs[0], icao, code, pack)
    return cached_bin(("radar4", edex.HOST, icao, code, tilt, ref), go)


# ---------------------------------------------------------------- points
@app.get("/api/obs")
def obs(t: int):
    t = t // 300000 * 300000
    return edex.cache.get(("obs", t), 120, lambda: derive.obs(t))


@app.get("/api/warnings")
def warnings():
    # Written by the hazards process in run.py; partial until complete is true.
    f = CACHE / "warnings.json"
    if not f.exists():
        return {"complete": False, "items": []}
    w = json.loads(f.read_text())
    n = time.time() * 1000
    w["items"] = [x for x in w["items"] if x["end"] > n]
    return w


@app.get("/api/warnings/text")
def warning_text(ref: int, office: str, etn: str, phensig: str):
    return edex.cache.get(("wtext", ref, office, etn, phensig), 600, lambda: derive.warning_text(ref, office, etn, phensig))


# ---------------------------------------------------------------- soundings
@app.get("/api/raob/stations")
def raob_stations():
    return edex.cache.get("raobst", 1800, derive.raob_stations)


@app.get("/api/raob/times")
def raob_times(station: str):
    return sorted({edex.ref_ms(t) for t in edex.times("bufrua", station, "staName")})


@app.get("/api/raob/data")
def raob(station: str, ref: int):
    return edex.cache.get(("raob", station, ref), 300, lambda: derive.raob(station, ref))


@app.get("/api/modelsounding")
def model_sounding(model: str, lat: float, lon: float, ref: int = 0, fcst: int = 0):
    k = ("ms", model, round(lat, 2), round(lon, 2), ref, fcst)
    return edex.cache.get(k, 1800, lambda: derive.model_sounding(model, lat, lon, ref, fcst))


# ---------------------------------------------------------------- maps
@app.get("/api/maps/{name}")
def maps(name: str):
    if name not in derive.MAPS:
        raise HTTPException(404, "unknown map")
    f = edex.cache.get(("map", name), 1e9, lambda: derive.map_file(name, CACHE))
    return FileResponse(f, media_type="application/json", headers={"Cache-Control": "public, max-age=86400"})


DIST = ROOT.parent / "web" / "dist"
if DIST.exists():
    app.mount("/", StaticFiles(directory=DIST, html=True))
