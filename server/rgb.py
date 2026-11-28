"""Multi-channel GOES ABI RGB composites, built from EDEX satellite channels.

Each recipe names the channels it needs and turns them (plus the solar zenith angle) into
red, green and blue in 0..1. Channels come at different resolutions (0.5, 1 and 2 km) on the
same ABI fixed grid, so each is nearest-sampled onto one target grid before combining.
"""
from concurrent.futures import ThreadPoolExecutor
import math
import numpy as np
import pyproj
import edex

VIS = ("CH-01", "CH-02", "CH-03", "CH-04", "CH-05", "CH-06")


def ch(n):
    return {1: "CH-01-0.47um", 2: "CH-02-0.64um", 3: "CH-03-0.87um", 5: "CH-05-1.61um", 6: "CH-06-2.25um", 7: "CH-07-3.90um",
            8: "CH-08-6.19um", 10: "CH-10-7.34um", 11: "CH-11-8.50um", 12: "CH-12-9.61um", 13: "CH-13-10.35um",
            14: "CH-14-11.20um", 15: "CH-15-12.30um"}[n]


def st(x, lo, hi, gamma=1.0):
    """Linear stretch lo..hi to 0..1 (lo may be above hi to invert), then gamma."""
    v = np.clip((x - lo) / (hi - lo), 0, 1)
    return v if gamma == 1 else v ** (1 / gamma)


def _day_weight(sza):
    # Full daytime colour up to 80 degrees, blending to the night image by 89.
    return np.clip((89 - sza) / 9, 0, 1)


def geocolor(c, sza):
    """True colour by day, IR clouds and low cloud/fog over a dark background by night.

    Red is the 0.64 um channel where EDEX has it (Meso sectors); on CONUS EDEX cannot return that
    0.5 km record, so red is approximated from the blue and veggie channels.
    """
    b, n = c[ch(1)], c[ch(3)]
    r = c.get(ch(2))
    if r is None:
        r = 0.55 * b + 0.45 * n
    g = 0.45 * r + 0.1 * n + 0.45 * b          # synthetic green
    mu = np.clip(np.cos(np.radians(np.minimum(sza, 89))), 0.12, 1)
    day = [np.clip(x / mu, 0, 1.2) for x in (r, g, b)]
    day = [np.clip(x, 0, 1) ** (1 / 2.0) for x in day]   # brighten mid-tones
    t13, t07 = c[ch(13)], c[ch(7)]
    cloud = st(t13, 285, 205, 1.3)
    fog = st(t13 - t07, 0.5, 5.0) * (t13 > 255)
    base = (0.02, 0.035, 0.09)
    night = [base[i] + (1 - base[i]) * cloud for i in range(3)]
    fogc = (0.42, 0.62, 0.85)
    night = [x * (1 - fog * (1 - cloud)) + fogc[i] * fog * (1 - cloud) for i, x in enumerate(night)]
    w = _day_weight(sza)
    return [w * d + (1 - w) * nn for d, nn in zip(day, night)]


def airmass(c, _):
    return [st(c[ch(8)] - c[ch(10)], -26.2, 0.6), st(c[ch(12)] - c[ch(13)], -43.2, 6.7), st(c[ch(8)], 243.9, 208.5)]


def night_micro(c, _):
    return [st(c[ch(15)] - c[ch(13)], -6.7, 2.6), st(c[ch(13)] - c[ch(7)], -3.1, 5.2), st(c[ch(13)], 243.6, 292.6)]


def day_cloud_phase(c, _):
    return [st(c[ch(13)], 280.65, 219.65), st(c[ch(2)], 0, 0.78), st(c[ch(5)], 0.01, 0.59)]


def fire_temp(c, _):
    return [st(c[ch(7)], 273, 333, 0.4), st(c[ch(6)], 0, 0.5), st(c[ch(5)], 0, 0.75)]


def dust(c, _):
    return [st(c[ch(15)] - c[ch(13)], -6.7, 2.6), st(c[ch(14)] - c[ch(11)], -0.5, 20, 2.5), st(c[ch(13)], 261.2, 288.7)]


# name -> (required channels, optional channels, function)
RECIPES = {
    "geocolor": ((1, 3, 7, 13), (2,), geocolor),
    "airmass": ((8, 10, 12, 13), (), airmass),
    "nightmicro": ((7, 13, 15), (), night_micro),
    "daycloudphase": ((2, 5, 13), (), day_cloud_phase),
    "firetemp": ((5, 6, 7), (), fire_temp),
    "dust": ((11, 13, 14, 15), (), dust),
}


def times(sector, name):
    """Scans every required channel already has: channels of one scan reach EDEX minutes apart."""
    need = RECIPES[name][0]
    lists = [edex.times("satellite", sector, ch(n)) for n in need]
    have = [{edex.ref_ms(t) // 60000 for t in ts} for ts in lists[1:]]
    return [t for t in lists[0] if all(edex.ref_ms(t) // 60000 in h for h in have)]


def _fetch(sector, param, ref):
    ts = edex.times("satellite", sector, param)
    t = edex.find_time(ts, ref)
    if abs(edex.ref_ms(t) - ref) > 120_000:
        raise KeyError(f"{param} has no scan at this time")
    gs = edex.dal().getGridData(edex.request("satellite", sector, (param,)), [t])
    if not gs:
        raise KeyError(f"EDEX returned no {param}")
    a = np.asarray(gs[0].getRawData(), dtype="f4")
    vis = param.startswith(VIS)
    a[~np.isfinite(a) | ((a > 2) if vis else ((a > 400) | (a < 100)))] = np.nan
    return a, edex.grid_geometry(gs[0])


def _sza(geo, shape, t_ms):
    """Solar zenith angle (degrees) for each target pixel, from a coarse grid."""
    p = geo["crs"]["params"]
    proj = pyproj.Proj(proj="geos", h=p["orbital_height"], lon_0=p["central_meridian"], a=geo["crs"]["a"],
                       b=p.get("semi_minor", 6356752.31414), sweep="x")
    ny, nx = shape
    k = 4
    x0, y0, x1, y1 = geo["extent"]
    xs = x0 + (np.arange(0, nx, k) + .5) * (x1 - x0) / nx
    ys = y1 - (np.arange(0, ny, k) + .5) * (y1 - y0) / ny
    X, Y = np.meshgrid(xs, ys)
    lon, lat = proj(X, Y, inverse=True)
    lon, lat = np.where(np.abs(lon) > 360, np.nan, lon), np.where(np.abs(lat) > 90, np.nan, lat)
    # NOAA low-precision solar position.
    d = (t_ms / 86400000.0) - 10957.5           # days since J2000.0
    g = math.radians((357.529 + 0.98560028 * d) % 360)
    q = (280.459 + 0.98564736 * d) % 360
    L = math.radians(q + 1.915 * math.sin(g) + 0.020 * math.sin(2 * g))
    e = math.radians(23.439 - 0.00000036 * d)
    dec = math.asin(math.sin(e) * math.sin(L))
    ra = math.degrees(math.atan2(math.cos(e) * math.sin(L), math.cos(L)))
    gmst = (280.46061837 + 360.98564736629 * d) % 360
    ha = np.radians(gmst + lon - ra)
    la = np.radians(lat)
    cz = np.sin(la) * math.sin(dec) + np.cos(la) * math.cos(dec) * np.cos(ha)
    z = np.degrees(np.arccos(np.clip(cz, -1, 1)))
    z = np.where(np.isfinite(z), z, 180)
    return z[np.minimum(np.arange(ny) // k, z.shape[0] - 1)][:, np.minimum(np.arange(nx) // k, z.shape[1] - 1)]


def composite(sector, name, ref, maxdim):
    need, opt, fn = RECIPES[name]
    params = [ch(n) for n in need] + [ch(n) for n in opt if ch(n) in edex.params("satellite", sector)]
    with ThreadPoolExecutor(len(params)) as ex:
        futs = {p: ex.submit(_fetch, sector, p, ref) for p in params}
        got = {}
        for p, f in futs.items():
            try:
                got[p] = f.result()
            except Exception:
                if p in [ch(n) for n in need]:
                    raise
    geo = next(iter(got.values()))[1]
    big = max(max(a.shape) for a, _ in got.values())
    s = max(1, -(-big // maxdim))
    ref_a = max((a for a, _ in got.values()), key=lambda a: a.size)
    ny, nx = ref_a.shape[0] // s, ref_a.shape[1] // s
    c = {}
    for p, (a, g) in got.items():
        if [round(v) for v in g["extent"]] != [round(v) for v in geo["extent"]]:
            raise KeyError(f"{p} covers a different area than the other channels")
        ri = ((np.arange(ny) + .5) * a.shape[0] / ny).astype(int)
        ci = ((np.arange(nx) + .5) * a.shape[1] / nx).astype(int)
        c[p] = a[ri][:, ci]
    sza = _sza(geo, (ny, nx), ref) if fn is geocolor else None
    rgb = fn(c, sza)
    ok = np.ones((ny, nx), bool)
    for p in [ch(n) for n in need]:
        ok &= np.isfinite(c[p])
    out = np.zeros((ny, nx, 4), "u1")
    for i, v in enumerate(rgb):
        out[..., i] = np.rint(np.nan_to_num(np.clip(v, 0, 1)) * 255)
    out[..., 3] = ok * 255
    return out, {**geo, "nx": nx, "ny": ny}
