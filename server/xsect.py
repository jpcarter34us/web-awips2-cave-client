"""Vertical cross sections: sample every pressure level of a model along a line.

A bounding box round a long diagonal is mostly wasted data, so the line is cut
into short segments and each gets its own small box.
"""
import math
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from pyproj import Geod, Proj
from shapely.geometry import box
import edex

R = 6371229.0
GEOD = Geod(a=R, b=R)
WANT = ("T", "RH", "GH", "uW", "vW", "PVV")


def proj_for(crs):
    p = {k.lower(): v for k, v in crs["params"].items()}
    n, r = crs["name"].lower(), p.get("semi_major", R)
    lo, la = p.get("central_meridian", 0), p.get("latitude_of_origin", 0)
    tail = f" +R={r} +k={p.get('scale_factor', 1)} +x_0={p.get('false_easting', 0)} +y_0={p.get('false_northing', 0)}"
    if "lambert_conformal" in n:
        a = p.get("standard_parallel_1", la)
        return Proj(f"+proj=lcc +lat_0={la} +lat_1={a} +lat_2={p.get('standard_parallel_2', a)} +lon_0={lo}" + tail)
    if "stereographic_north" in n or "polar" in n:
        return Proj(f"+proj=stere +lat_0=90 +lat_ts={p.get('standard_parallel_1', 60)} +lon_0={lo}" + tail)
    if "equidistant_cyl" in n:
        return Proj(f"+proj=eqc +lat_ts={p.get('standard_parallel_1', 0)} +lon_0={lo}" + tail)
    if "mercator" in n:
        return Proj(f"+proj=merc +lat_ts={p.get('standard_parallel_1', la)} +lon_0={lo}" + tail)
    raise KeyError(f"cross sections do not support projection {crs['name']}")


def bilinear(a, i, j):
    """Sample at fractional column i, row j; NaN outside or beside missing data."""
    ny, nx = a.shape
    # Tolerate rounding exactly on the edge.
    i = np.where(np.abs(i - np.round(i)) < 1e-6, np.round(i), i)
    j = np.where(np.abs(j - np.round(j)) < 1e-6, np.round(j), j)
    ok = (i >= 0) & (j >= 0) & (i <= nx - 1) & (j <= ny - 1)
    i0 = np.clip(np.floor(i), 0, max(nx - 2, 0)).astype(int)
    j0 = np.clip(np.floor(j), 0, max(ny - 2, 0)).astype(int)
    i1, j1 = np.minimum(i0 + 1, nx - 1), np.minimum(j0 + 1, ny - 1)
    fi, fj = np.clip(i - i0, 0, 1), np.clip(j - j0, 0, 1)
    out = (a[j0, i0] * (1 - fi) + a[j0, i1] * fi) * (1 - fj) + (a[j1, i0] * (1 - fi) + a[j1, i1] * fi) * fj
    return np.where(ok, out, np.nan)


def mb(level):
    return float(str(level)[:-2])


def spacing(model, lat, lon):
    def go():
        l = next((x for x in edex.levels("grid", model, "T") if str(x) == "500.0MB"), None)
        if l is None:
            raise KeyError(f"{model} has no 500 mb temperature")
        t = edex.times("grid", model, "T", "500.0MB")[-1]
        for d in (0.3, 1.5):
            gs = edex.dal().getGridData(edex.request("grid", model, ("T",), (l,), box(lon - d, lat - d, lon + d, lat + d)), [t])
            if gs:
                g = edex.grid_geometry(gs[0])
                return (g["extent"][2] - g["extent"][0]) / g["nx"]
        raise KeyError("the middle of this line is outside the model domain")
    return edex.cache.get(("dx", model, round(lat), round(lon)), 86400, go)


def build(model, lat1, lon1, lat2, lon2, ref, fcst, pack):
    az, _, length = GEOD.inv(lon1, lat1, lon2, lat2)
    if not 20e3 <= length <= 9000e3:
        raise KeyError("draw a line between 20 and 9000 km long")
    mid = GEOD.fwd(lon1, lat1, az, length / 2)
    dx = spacing(model, mid[1], mid[0])
    n = int(min(220, max(60, length / dx)))
    d = np.linspace(0, length, n)
    lon, lat, _ = GEOD.fwd(np.full(n, lon1), np.full(n, lat1), np.full(n, az), d)
    avail = set(edex.params("grid", model))
    params = [p for p in WANT if p in avail]
    # A long diagonal would cross thin levels nobody plots; stop at 100 mb.
    lv = sorted((l for l in edex.levels("grid", model, "T") if str(l).endswith("MB") and "_" not in str(l) and 100 <= mb(l) <= 1050), key=mb, reverse=True)
    if len(lv) < 3:
        raise KeyError(f"{model} has too few pressure levels for a cross section")
    t = edex.find_time(edex.times("grid", model, "T", "500.0MB"), ref, fcst)
    sfc = [l for l in edex.levels("grid", model, "P") if str(l) == "0.0SFC"] if "P" in avail else []
    out = {p: np.full((len(lv), n), np.nan) for p in params}
    ps = np.full(n, np.nan)
    rot = {}
    k = int(min(10, max(1, math.ceil(length / (70 * dx)))))
    pad = max(0.12, 2.5 * dx / 111e3)

    def part(idx):
        la, lo = lat[idx], lon[idx]
        c = max(0.2, math.cos(math.radians(float(np.abs(la).max()))))
        env = box(lo.min() - pad / c, la.min() - pad, lo.max() + pad / c, la.max() + pad)
        got = []
        for ps_, ls in ((params, lv), (("P",), sfc)):
            if ls:
                try:
                    got += edex.dal().getGridData(edex.request("grid", model, ps_, ls, env), [t])
                except Exception:
                    edex.reset()
                    if ls is lv:
                        raise
        return idx, got
    with ThreadPoolExecutor(4) as ex:
        for idx, got in ex.map(part, np.array_split(np.arange(n), k)):
            for g in got:
                geo = edex.grid_geometry(g)
                pr = proj_for(geo["crs"])
                x, y = pr(lon[idx], lat[idx])
                x0, y0, x1, y1 = geo["extent"]
                i = (np.asarray(x) - x0) / (x1 - x0) * geo["nx"] - .5
                j = (y1 - np.asarray(y)) / (y1 - y0) * geo["ny"] - .5
                a = np.asarray(g.getRawData(), dtype=float)
                a = np.where(np.isfinite(a) & (np.abs(a) < 9e5), a, np.nan)
                v, name = bilinear(a, i, j), str(g.getParameter())
                if str(g.getLevel()) == "0.0SFC" and name == "P":
                    ps[idx] = v / 100
                    continue
                q = next((m for m, l in enumerate(lv) if str(l) == str(g.getLevel())), None)
                if q is None or name not in out:
                    continue
                out[name][q, idx] = v
                key = int(idx[0])
                if key not in rot:
                    xn, yn = pr(lon[idx], lat[idx] + .02)
                    rot[key] = (idx, np.arctan2(np.asarray(xn) - x, np.asarray(yn) - y))
    if not np.isfinite(out["T"]).any():
        raise KeyError("no data along this line (outside the model domain, or not in yet)")
    if "uW" in out and "vW" in out:          # grid-relative to true
        for idx, a in rot.values():
            u, v = out["uW"][:, idx].copy(), out["vW"][:, idx].copy()
            out["uW"][:, idx], out["vW"][:, idx] = u * np.cos(a) - v * np.sin(a), u * np.sin(a) + v * np.cos(a)
    h = {"model": model, "ref": ref, "fcst": fcst, "n": n, "levels": [mb(l) for l in lv], "fields": params, "length": length, "dx": dx}
    f4 = lambda a: np.asarray(a, dtype="<f4")
    return pack(h, f4(lon), f4(lat), f4(ps), *[f4(out[p]) for p in params])
