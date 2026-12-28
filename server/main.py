"""Web-AWIPS gateway: EDEX Thrift -> JSON and compact binary for the browser.

Read-only by design: nothing here can write to EDEX or send a product.
"""
import hashlib, json, math, os, struct, time, urllib.parse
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
import xsect
import noaa
import level2
import textprod
import config as conf
from concurrent.futures import ThreadPoolExecutor
from collections import OrderedDict
import threading
import rgb

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / "cache"
CACHE.mkdir(exist_ok=True)
MAX_CACHE = int(os.environ.get("CACHE_MB", "1500")) * 1_000_000
app = FastAPI(title="Web-AWIPS gateway")
app.add_middleware(GZipMiddleware, minimum_size=2000, compresslevel=1)
COOKIE = "webcave_edex"
_seen = {}


def _cookie(headers):
    for k, v in headers:
        if k == b"cookie":
            for part in v.decode("latin-1").split(";"):
                n, _, val = part.strip().partition("=")
                if n == COOKIE:
                    return urllib.parse.unquote(val)
    return None


def mark_active(h):
    """Tell the hazards process (run.py) a browser is using server h, so it keeps that server's warnings fresh."""
    if h == edex.DEFAULT or time.time() - _seen.get(h, 0) < 60:
        return
    _seen[h] = time.time()
    d = CACHE / "active"
    d.mkdir(exist_ok=True)
    (d / (edex.tag(h).lstrip("-") + ".host")).write_text(h)


class EdexChoice:
    """With several EDEX servers enabled, each request uses the one its browser picked (a cookie)."""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not conf.S.multi:
            return await self.app(scope, receive, send)
        h = conf.S.resolve(_cookie(scope.get("headers", [])))
        if h:
            mark_active(h)

        async def vary(msg):   # browser caches must not hand one server's answer to another
            if msg["type"] == "http.response.start" and scope.get("path", "").startswith("/api/"):
                msg.setdefault("headers", []).append((b"vary", b"Cookie"))
            await send(msg)
        tok = edex._cur.set(h)
        try:
            await self.app(scope, receive, vary)
        finally:
            edex._cur.reset(tok)


app.add_middleware(EdexChoice)


@app.exception_handler(Exception)
async def on_error(_: Request, e: Exception):
    missing = isinstance(e, KeyError)
    msg = str(e.args[0]) if e.args else str(e)
    if "exception thrown:" in msg:
        msg = msg.split("exception thrown:")[-1]
    code = 404 if missing else 403 if isinstance(e, PermissionError) else 502
    return JSONResponse({"error": msg.strip().split("\n")[0][:300] or type(e).__name__}, code)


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
# Each worker process has its own metadata cache; a purge stamps this file so all of them drop it.
PURGED = CACHE / "purged.stamp"
_seen_purge = PURGED.stat().st_mtime if PURGED.exists() else 0.0


@app.middleware("http")
async def follow_purge(request: Request, call_next):
    global _seen_purge
    try:
        m = PURGED.stat().st_mtime
    except FileNotFoundError:
        m = 0.0
    if m > _seen_purge:
        _seen_purge = m
        with edex.cache.g:
            edex.cache.d.clear()
    return await call_next(request)


def cache_stats():
    fs = list(CACHE.glob("*.bin"))
    return {"files": len(fs), "mb": round(sum(f.stat().st_size for f in fs) / 1e6, 1), "limit_mb": MAX_CACHE // 1_000_000}


@app.get("/api/cache")
def cache_info():
    return cache_stats()


@app.post("/api/cache/purge")
def cache_purge():
    """Drop decoded frames and cached EDEX metadata. Shared by everyone using this gateway."""
    for f in CACHE.glob("*.bin"):
        f.unlink(missing_ok=True)
    for f in CACHE.glob("*.tmp"):
        f.unlink(missing_ok=True)
    PURGED.write_text(str(time.time()))
    return cache_stats()


def cached_bin(key, fn):
    """Frames never change once decoded, so they are kept on disk."""
    global _writes
    key = (edex.host(), key)   # frames from different EDEX servers never share a file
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
    edex.cache.d.pop((edex.host(), ("bin", key)), None)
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


@app.get("/api/edex/servers")
def edex_servers():
    """The EDEX servers browsers may pick from (only when enable_multiple_edex_endpoints is on) and the one in use."""
    S, h = conf.S, edex.host()
    if not S.multi:
        return {"multi": False, "custom": False, "current": {"id": "default", "label": S.get("edex_label", h), "host": h}, "servers": []}
    return {"multi": True, "custom": S.custom, "current": S.describe(h), "servers": S.servers}


def _probe(h):
    t = time.time()
    with edex.using(h):
        try:
            n = list(edex.dal().getSupportedDatatypes())   # not cached: the time is the server's real answer time
            return {"ok": True, "ms": int((time.time() - t) * 1000), "types": len(n)}
        except Exception as e:
            return {"ok": False, "error": str(e)[:160]}


@app.get("/api/edex/probe")
def edex_probe(id: str):
    """Is a listed (or, if allowed, typed) server answering? Waits at most 8 s."""
    h = conf.S.resolve(id) or (edex.DEFAULT if id == "default" else None)
    if not conf.S.multi or not h:
        raise KeyError("not one of this gateway's EDEX servers")
    ex = ThreadPoolExecutor(1)
    try:
        return ex.submit(_probe, h).result(timeout=8)
    except TimeoutError:
        return {"ok": False, "error": "no answer within 8 s"}
    finally:
        ex.shutdown(wait=False)


@app.post("/api/edex/select")
def edex_select(id: str):
    """Pick this browser's EDEX server (a cookie the middleware reads); "default" goes back to the gateway's own."""
    S = conf.S
    if not S.multi:
        raise PermissionError("this gateway uses one EDEX server (enable_multiple_edex_endpoints=no)")
    h = edex.DEFAULT if id == "default" else S.resolve(id)
    if not h:
        raise KeyError("not one of this gateway's EDEX servers" + ("" if S.custom else " (typing a host is turned off)"))
    r = JSONResponse({"ok": True, "current": S.describe(h)})
    if id == "default":
        r.delete_cookie(COOKIE, path="/")
    else:
        r.set_cookie(COOKIE, urllib.parse.quote(id, safe=""), max_age=400 * 86400, path="/", samesite="lax", httponly=True)
    return r


def _label():
    h = edex.host()
    return conf.S.describe(h)["label"] if conf.S.multi else conf.S.get("edex_label", h)


@app.get("/api/status")
def status():
    t = time.time()
    try:
        n = edex.cache.get("types", 60, lambda: list(edex.dal().getSupportedDatatypes()))
        return {"ok": True, "host": edex.host(), "label": _label(), "multi": conf.S.multi, "types": [str(x) for x in n], "ms": int((time.time() - t) * 1000), "now": int(time.time() * 1000)}
    except Exception as e:
        return {"ok": False, "host": edex.host(), "label": _label(), "multi": conf.S.multi, "error": str(e)[:200], "now": int(time.time() * 1000)}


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
    return cached_bin(("grid", edex.host(), model, param, level, ref, fcst, maxdim), go)


# Precipitation type. Model PTyp (AWIPS, from the CRAIN/CSNOW/CICEP/CFRZR flags) and the MRMS surface
# precip flag become classes 1-7; each class has 32 shades, so the browser value is class*32 + shade.
PT_MODEL = {79: 1, 89: 2, 80: 3, 71: 4, 47: 5, 183: 6, 184: 6, 185: 6, 186: 6, 187: 6, 188: 6}
# MRMS: 1 warm stratiform rain, 3 snow, 6 convective, 7 rain with hail, 10 cold stratiform, 91/96 tropical.
PT_MRMS = {1: (1, 12), 10: (1, 12), 91: (1, 16), 6: (1, 28), 96: (1, 28), 3: (2, 18), 7: (7, 24)}


def _grid_at(model, param, levels, ref, fcst):
    for lv in levels:
        if param in edex.params("grid", model) and lv in [str(x) for x in edex.levels("grid", model, param)]:
            t = edex.find_time(edex.times("grid", model, param, lv), ref, fcst)
            if edex.ref_ms(t) != ref or edex.fcst_s(t) != fcst:
                return None
            gs = edex.dal().getGridData(edex.request("grid", model, (param,), (edex.level("grid", model, param, lv),)), [t])
            return gs[0] if gs else None
    return None


def _ptype(model, ref, fcst, shade, levels=("0.0FH", "0.0SFC")):
    """Precipitation type as class*32 + shade (NaN: none) and its grid."""
    mrms = model.startswith("MRMS")
    g = _grid_at(model, "PrecipType" if mrms else "PTyp", list(levels), ref, fcst)
    if g is None:
        raise KeyError("EDEX has no precipitation type at this time")
    a = np.nan_to_num(np.asarray(g.getRawData(), dtype="f4"), nan=0).round().astype(int)
    cls = np.zeros(a.shape, "i4")
    bins = np.full(a.shape, 20, "i4")
    for code, v in (PT_MRMS if mrms else PT_MODEL).items():
        k = a == code
        if mrms:
            cls[k], bins[k] = v
        else:
            cls[k] = v
    shaded = False
    if shade and not mrms:
        z = None
        for zp in ("CXR", "REFC"):   # shading is optional: either can be missing for this hour
            try:
                z = z or _grid_at(model, zp, ["0.0EA"], ref, fcst)
            except KeyError:
                pass
        if z is not None:
            zz = np.asarray(z.getRawData(), dtype="f4")
            if zz.shape == a.shape:
                bins = np.where(np.isfinite(zz), np.clip((zz - 5) / 50 * 31, 0, 31), 4).astype("i4")
                shaded = True
    return np.where(cls > 0, cls * 32 + bins, np.nan).astype("f4"), g, shaded


@app.get("/api/grid/ptype")
def grid_ptype(model: str, ref: int, fcst: int = 0, shade: int = 1, maxdim: int = Query(2200, le=4000, ge=16)):
    def go():
        out, g, shaded = _ptype(model, ref, fcst, shade)
        o, geo = decimate(out, edex.grid_geometry(g), maxdim)
        b = quantize(o, {"kind": "grid", "unit": "", "shaded": shaded, **geo})
        return b
    return cached_bin(("ptype", 1, edex.host(), model, ref, fcst, shade, maxdim), go)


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
    return cached_bin(("sat", edex.host(), sector, param, ref, maxdim), go)


@app.get("/api/sat/rgb/times")
def sat_rgb_times(sector: str, rgb_name: str = Query(..., alias="rgb")):
    if rgb_name not in rgb.RECIPES:
        raise KeyError("unknown RGB")
    return [[edex.ref_ms(t), 0] for t in rgb.times(sector, rgb_name)]


@app.get("/api/sat/rgb/data")
def sat_rgb_data(sector: str, ref: int, rgb_name: str = Query(..., alias="rgb"), maxdim: int = Query(2000, le=4000, ge=16)):
    """RGBA bytes on the satellite's own grid; alpha 0 where a channel is missing."""
    if rgb_name not in rgb.RECIPES:
        raise KeyError("unknown RGB")
    def go():
        a, geo = rgb.composite(sector, rgb_name, ref, maxdim)
        return pack({"kind": "rgb", **geo}, a)
    return cached_bin(("rgb", 1, edex.host(), sector, rgb_name, ref, maxdim), go)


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


@app.get("/api/radar/sti")
def radar_sti(icao: str):
    """Storm tracks (STI) for the last 90 minutes of volumes."""
    return edex.cache.get(("sti", icao), 60, lambda: derive.sti(icao))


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
    return cached_bin(("radar4", edex.host(), icao, code, tilt, ref), go)


# ---------------------------------------------------------------- 3D radar (RADAR3D=1 only)
@app.get("/api/config")
def config():
    """Features this container has turned on."""
    return {"radar3d": level2.ENABLED}


def _r3d():
    if not level2.ENABLED:
        raise HTTPException(404, "3D Radar is not enabled on this server (RADAR3D=1)")


def _l3_record(icao, code, tilt, ref):
    q = GetRadarDataRecordRequest()
    q.setRadarId(icao)
    q.setProductCode(code)
    q.setPrimaryElevationAngle(tilt)
    q.setTimeRange(edex.timerange(ref - 1000, ref + 1000))
    recs = edex.thrift().sendRequest(q).getData()
    if not recs:
        return None
    h, ang, data = derive.radar_arrays(recs[0], icao, code)
    return (h, ang, data, recs[0]) if ang is not None else None


def _r3d_times(icao, end=None):
    """Volume times for a site: Level II over the 4 hours before end (default now), else EDEX's.
    Live, the newest volumes come from the real-time chunks before the archive has them."""
    if not level2.is_tdwr(icao):
        try:
            ts = [t for t, _ in level2.archive(icao, end_ms=end)]
            if end is None and level2.REALTIME:
                try:
                    last = ts[-1] if ts else 0
                    # A scan in progress shows once it has about a tilt (the first few chunks are metadata and part of one).
                    ts += [t for t, k, done in level2.chunk_volumes(icao) if t > last + 60e3 and (done or len(k) >= 8)]
                except Exception:
                    pass
            if ts:
                return "l2", ts
        except Exception:
            pass
    return "edex", [t for t in level2.edex_times(icao) if not end or t <= end]


def _live(icao):
    """Real-time volumes still being scanned: {start ms: chunk count}."""
    if not level2.REALTIME or level2.is_tdwr(icao):
        return {}
    try:
        return {t: len(k) for t, k, done in level2.chunk_volumes(icao) if not done}
    except Exception:
        return {}


@app.get("/api/r3d/times")
def r3d_times(icao: str, end: int = 0):
    """Volume times; end (ms) lists the 4 hours before a past time (case review)."""
    _r3d()
    src, ts = edex.cache.get(("r3dtimes", icao, end), 20 if not end else 60, lambda: _r3d_times(icao, end or None))
    if end:
        ts = [t for t in ts if t <= end + 60e3]
    return {"src": src, "times": ts, "partial": [] if end else [t for t in _live(icao) if t in ts]}


def _r3d_vol(icao, field, t):
    """The volume for one radar nearest before t (within 12 minutes): Level II, else EDEX tilts."""
    end = None if t > time.time() * 1000 - 3 * 3600e3 else t + 900e3
    src, ts = edex.cache.get(("r3dtimes", icao, end), 20 if end is None else 60, lambda: _r3d_times(icao, end))
    near = [x for x in ts if t - 720e3 <= x <= t + 90e3]
    if not near:
        return None
    best = min(near, key=lambda x: abs(x - t))
    if src == "l2":
        key = dict(level2.archive(icao, end_ms=end)).get(best)
        if key is None:   # only in the real-time chunks so far
            want = {"PHI", "RHO", "KDP"} if field == "KDP" else {field}
            r = level2.chunk_volume(icao, best, want)
            return r[0] if r else None
        want = {"PHI", "RHO", "KDP"} if field == "KDP" else {field}
        return level2.l2_volume(key, want, CACHE)
    return level2.edex_volume(icao, field, best, _l3_record)


@app.get("/api/r3d/volume")
def r3d_volume(sites: str, t: int, field: str = "REF", lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=180),
               km: int = Query(240, ge=40, le=800), n: int = Query(256, ge=32, le=400), nz: int = Query(64, ge=8, le=128), ztop: int = Query(16000, ge=4000, le=24000)):
    """Radar sites (comma separated, first is the main one) onto one 3D grid: uint8 codes, z rows bottom up."""
    _r3d()
    if field not in level2.FIELDS:
        raise KeyError("unknown 3D radar field")
    ids = [s.strip().lower() for s in sites.split(",") if s.strip()][:8]
    if level2.FIELDS[field].get("single"):
        ids = ids[:1]
    lat, lon = round(lat, 3), round(lon, 3)

    def go():
        vols, used, why = [], [], []

        def one(i):
            try:
                return _r3d_vol(i, field, t), None
            except KeyError as e:
                return None, str(e.args[0]) if e.args else str(e)
        # Downloads and bzip2 run outside the GIL, so the radars load side by side.
        with ThreadPoolExecutor(min(4, len(ids))) as ex:
            got = list(ex.map(one, ids))
        for i, (v, err) in zip(ids, got):
            if err:
                why.append(err)
            if v is not None:
                vols.append(v)
                used.append({"id": i, "lat": v.lat, "lon": v.lon, "h": v.height, "t": v.t, "src": v.src, "vcp": v.vcp,
                             "elevs": [round(s.elev, 2) for s in v.for_field(field)], **({"partial": True} if v.partial else {})})
        if not vols:
            raise KeyError(why[0] if why else "No radar volume near that time")
        q = level2.build(vols, field, lat, lon, km, n, nz, ztop)
        f = level2.FIELDS[field]
        return pack({"kind": "vol", "field": field, "name": f["name"], "unit": f["unit"], "lo": f["lo"], "step": f["step"],
                     "lat": lat, "lon": lon, "km": km, "n": n, "nz": nz, "ztop": ztop, "radars": used}, q)
    key = ("r3d", 2, edex.host(), tuple(ids), t, field, lat, lon, km, n, nz, ztop)   # 2: velocity dealiased
    if time.time() * 1000 - t > 30 * 60e3:
        return cached_bin(key, go)
    # Scans in progress: a new grid each time more chunks arrive.
    live = tuple(sorted((i, *kv) for i in ids for kv in _live(i).items() if t - 720e3 <= kv[0] <= t + 90e3))   # the scans this frame uses
    # Neighbouring radars' volumes for a recent time may still be arriving; scans in progress change every minute.
    return Response(_recent_grid(key + live, go), media_type="application/octet-stream", headers={"Cache-Control": "no-cache" if live else "max-age=60"})


_grids, _grid_lock = OrderedDict(), threading.Lock()


def _recent_grid(key, go, ttl=120, keep=16):
    """Recent 3D grids (3-9 MB each) in their own small cache, not the shared one that holds 1500 entries."""
    with _grid_lock:
        hit = _grids.get(key)
        if hit and time.time() - hit[0] < ttl:
            _grids.move_to_end(key)
            return hit[1]
    b = go()
    with _grid_lock:
        _grids[key] = (time.time(), b)
        while len(_grids) > keep:
            _grids.popitem(last=False)
    return b


@app.get("/api/r3d/terrain")
def r3d_terrain(lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=180), km: int = Query(240, ge=40, le=800), n: int = Query(256, ge=32, le=512)):
    _r3d()
    lat, lon = round(lat, 3), round(lon, 3)
    return cached_bin(("r3dterr", 1, edex.host(), lat, lon, km, n), lambda: pack({"kind": "terrain", "lat": lat, "lon": lon, "km": km, "n": n}, level2.terrain(lat, lon, km, n)))


@app.get("/api/r3d/ptype")
def r3d_ptype(model: str, t: int, lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=180), km: int = Query(240, ge=40, le=800), n: int = Query(224, ge=32, le=512)):
    """A model's precipitation type on the 3D box's ground grid, from the run and hour valid nearest t (not F00, which has
    no precipitation flags). Values are class*32 + shade as for /api/grid/ptype; 0 is none."""
    _r3d()
    if model not in ("RAP13", "HRRR", "NAM12", "GFS20"):
        raise HTTPException(400, "unknown model")
    lat, lon, t = round(lat, 3), round(lon, 3), round(t / 900e3) * 900000

    def go():
        lv = next((l for l in ("0.0FH", "0.0SFC") if l in [str(x) for x in edex.levels("grid", model, "PTyp")]), None)
        ts = [x for x in edex.times("grid", model, "PTyp", lv)] if lv else []
        ts = [x for x in ts if edex.fcst_s(x) > 0]
        if not ts:
            raise KeyError(f"EDEX has no {model} precipitation type")
        gap, _, best = min((abs(edex.ref_ms(x) + edex.fcst_s(x) * 1000 - t), -edex.ref_ms(x), x) for x in ts)
        if gap > 5400e3:
            raise KeyError(f"EDEX has no {model} precipitation type valid near that time")
        ref, fcst = edex.ref_ms(best), edex.fcst_s(best)
        a, g, shaded = _ptype(model, ref, fcst, 1, (lv,))
        glon, glat = (np.asarray(x, "f8") for x in g.getLatLonCoords())
        q = np.nan_to_num(level2.resample(a, glon, glat, lat, lon, km, n), nan=0).astype(np.uint8)
        return pack({"kind": "ptype", "model": model, "ref": ref, "fcst": fcst, "shaded": shaded, "n": n}, q)
    return cached_bin(("r3dpt", 1, edex.host(), model, t, lat, lon, km, n), go)


# ---------------------------------------------------------------- points
@app.get("/api/radar/vwp")
def radar_vwp(icao: str, t: int = 0):
    """t (ms): the profiles of the hour before that time instead of the last two hours."""
    t = t // 300000 * 300000 if t and t < time.time() * 1000 - 600e3 else 0
    return edex.cache.get(("vwp", icao, t), 60 if not t else 600, lambda: derive.vwp(icao, 1.0 if t else 2.0, t))


# SPC and WPC products EDEX lacks come from NOAA's public services (see noaa.py).
@app.get("/api/spc/outlook")
def spc_outlook(day: int = Query(1, ge=1, le=3), kind: str = "cat"):
    return noaa.spc_outlook(day, kind)


@app.get("/api/spc/md")
def spc_md():
    return noaa.spc_md()


@app.get("/api/wpc/fronts")
def wpc_fronts():
    return noaa.wpc_fronts()


@app.get("/api/obs")
def obs(t: int):
    t = t // 300000 * 300000
    return edex.cache.get(("obs", t), 120, lambda: derive.obs(t))


@app.get("/api/warnings")
def warnings():
    # Written by the hazards process in run.py; partial until complete is true.
    f = CACHE / f"warnings{edex.tag()}.json"
    if not f.exists():
        mark_active(edex.host())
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


@app.get("/api/raob/plot")
def raob_plot(t: int):
    t = t // 21600000 * 21600000   # synoptic hours
    return edex.cache.get(("raobplot", t), 600, lambda: derive.raob_plot(t))


@app.get("/api/raob/data")
def raob(station: str, ref: int):
    return edex.cache.get(("raob", station, ref), 300, lambda: derive.raob(station, ref))


@app.get("/api/cloudtile")
def cloud_tile(lat: float, lon: float, valid: int):
    """Model T/height profiles for a 2-degree tile, for IR cloud-top heights (see derive.cloud_tile)."""
    la, lo, v = math.floor(lat / 2) * 2, math.floor(lon / 2) * 2, round(valid / 3600e3) * 3600000
    return edex.cache.get(("ct", edex.host(), la, lo, v), 1800, lambda: derive.cloud_tile(la, lo, v))


@app.get("/api/modelsounding")
def model_sounding(model: str, lat: float, lon: float, ref: int = 0, fcst: int = 0, valid: int = 0):
    """valid (ms): the run and forecast hour valid nearest that time, rather than ref and fcst."""
    valid = round(valid / 1800e3) * 1800000 if valid else 0
    k = ("ms", model, round(lat, 2), round(lon, 2), ref, fcst, valid)
    return edex.cache.get(k, 1800, lambda: derive.model_sounding(model, lat, lon, ref, fcst, valid))


@app.get("/api/text/catalog")
def text_catalog():
    """The national centres' products in EDEX's text database, and the WFO types the NWS API source offers."""
    return {"edex": textprod.catalog(), "nws": {"enabled": textprod.nws_enabled(), "types": textprod.WFO_TYPES}}


@app.get("/api/text/edex")
def text_edex(id: str, n: int = Query(20, ge=1, le=60)):
    """Versions of a catalog entry or any AFOS ID from EDEX's text database, newest first."""
    out = edex.cache.get(("text", id.upper(), n), 45, lambda: textprod.edex_products(id, n))
    if not out:
        raise KeyError(f"EDEX has no {id.upper()} products")
    return JSONResponse(out, headers={"Cache-Control": "max-age=30"})


@app.get("/api/text/nws/list")
def text_nws_list(type: str, office: str):
    """WFO products from the NWS public API (opt-in in the browser): the latest of a type for an office."""
    return JSONResponse(edex.cache.get(("nwsl", type.upper(), office.upper()), 60, lambda: textprod.nws_list(type, office)), headers={"Cache-Control": "max-age=60"})


@app.get("/api/text/nws/product")
def text_nws_product(id: str):
    return JSONResponse(edex.cache.get(("nwsp", id), 3600, lambda: textprod.nws_product(id)), headers={"Cache-Control": "max-age=3600"})


@app.get("/api/text/nws/offices")
def text_nws_offices(type: str):
    return edex.cache.get(("nwso", type.upper()), 3600, lambda: textprod.nws_offices(type))


@app.get("/api/xsect/sfc")
def cross_section_sfc(model: str, lat1: float, lon1: float, lat2: float, lon2: float, ref: int, fcst: int = 0):
    """A surface analysis (RTMA) sampled along the line: temperature, dewpoint, wind, gust, RH, visibility, sky, pressure."""
    a = [round(x, 2) for x in (lat1, lon1, lat2, lon2)]
    key = ("xsfc1", edex.host(), model, *a, ref, fcst)
    go = lambda: xsect.build_sfc(model, *a, ref, fcst, pack)
    if time.time() * 1000 - ref > 3 * 3600e3:
        return cached_bin(key, go)
    return Response(edex.cache.get(key, 600, go), media_type="application/octet-stream", headers={"Cache-Control": "max-age=300"})


@app.get("/api/xsect")
def cross_section(model: str, lat1: float, lon1: float, lat2: float, lon2: float, ref: int, fcst: int):
    a = [round(x, 2) for x in (lat1, lon1, lat2, lon2)]
    key = ("xs1", edex.host(), model, *a, ref, fcst)
    go = lambda: xsect.build(model, *a, ref, fcst, pack)
    if time.time() * 1000 - ref > 5 * 3600e3:
        return cached_bin(key, go)
    # Recent runs may still be arriving, so a gap must not be kept for good.
    return Response(edex.cache.get(key, 600, go), media_type="application/octet-stream", headers={"Cache-Control": "max-age=300"})


@app.get("/api/wfos")
def wfos():
    return edex.cache.get(("wfos",), 1e9, lambda: derive.wfos(CACHE))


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
