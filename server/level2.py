"""3D Radar: NEXRAD Level II volumes and Cartesian 3D grids built from them.

Level II comes from NSF Unidata's public archive of NOAA NEXRAD data on AWS (no key). The user
approved this non-EDEX feed for the 3D Radar perspective only, and the container must turn it on
with RADAR3D=1. Where Level II has nothing (TDWRs, or the archive lags), the six lowest Level III
tilts from EDEX stand in. Terrain comes from EDEX's topography dataset.

Read-only: files are downloaded, decoded and cached; nothing is ever written back.
"""
import bz2, datetime as dt, math, os, re, struct, threading, time, urllib.parse, urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
import edex

ENABLED = os.environ.get("RADAR3D", "").strip().lower() in ("1", "true", "yes", "on")
BUCKET = "https://unidata-nexrad-level2.s3.amazonaws.com"
# The same volumes as they are scanned, in chunks of a few radials to a tilt: KTLX/<1-999>/<start>-<n>-<S|I|E>.
CHUNKS = "https://unidata-nexrad-level2-chunks.s3.amazonaws.com"
REALTIME = os.environ.get("RADAR3D_REALTIME", "1").strip().lower() not in ("0", "false", "no", "off")
UA = {"User-Agent": "web-cave-gateway"}
L2_MB = int(os.environ.get("RADAR3D_CACHE_MB", "800"))
RE = 6371000.0
KE = RE * 4 / 3          # 4/3 effective earth radius for beam paths
BEAM = 0.95              # WSR-88D half-power beam width, degrees
KT = 1.94384

# Fields on the grid: value = lo + (code - 2) * step; code 0 is "no beam", 1 "sampled, nothing there".
FIELDS = {
    "REF": {"name": "Reflectivity", "unit": "dBZ", "lo": -32.0, "step": 0.5, "l3": (153,), "tdwr": (180,)},
    "VEL": {"name": "Velocity", "unit": "kt", "lo": -126.0, "step": 1.0, "l3": (154, 99), "tdwr": (182,), "single": True},
    "SW": {"name": "Spectrum Width", "unit": "kt", "lo": 0.0, "step": 0.25, "l3": (), "tdwr": (), "single": True},
    "ZDR": {"name": "Differential Reflectivity", "unit": "dB", "lo": -8.0, "step": 0.0625, "l3": (159,), "tdwr": ()},
    "RHO": {"name": "Correlation Coefficient", "unit": "", "lo": 0.2, "step": 0.0034, "l3": (161,), "tdwr": ()},
    "KDP": {"name": "Specific Differential Phase", "unit": "deg/km", "lo": -2.0, "step": 0.05, "l3": (163,), "tdwr": ()},
}


TDWR = {x["id"] for x in __import__("json").loads((Path(__file__).parent / "tdwr_sites.json").read_text())}


def is_tdwr(icao):
    return icao.lower() in TDWR


# ---------------------------------------------------------------- the archive
_NAME = re.compile(r"([A-Z]{4})(\d{8})_(\d{6})(_V\d\d)?$")


def key_ms(key):
    m = _NAME.search(key.rsplit("/", 1)[-1])
    if not m:
        return None
    return int(dt.datetime.strptime(m.group(2) + m.group(3), "%Y%m%d%H%M%S").replace(tzinfo=dt.timezone.utc).timestamp() * 1000)


def _list(prefix, base=BUCKET, folders=False):
    """Keys under a prefix, or with folders=True the next level of "folders" (common prefixes)."""
    keys, token = [], None
    while True:
        q = {"list-type": "2", "prefix": prefix, "max-keys": "1000", **({"delimiter": "/"} if folders else {}), **({"continuation-token": token} if token else {})}
        with urllib.request.urlopen(urllib.request.Request(f"{base}/?{urllib.parse.urlencode(q)}", headers=UA), timeout=20) as r:
            root = ET.fromstring(r.read())
        ns = root.tag.split("}")[0] + "}" if root.tag.startswith("{") else ""
        if folders:
            keys += [c.findtext(f"{ns}Prefix") for c in root.findall(f"{ns}CommonPrefixes")]
        else:
            keys += [c.findtext(f"{ns}Key") for c in root.findall(f"{ns}Contents")]
        t = root.findtext(f"{ns}NextContinuationToken")
        if not t:
            return keys
        token = t


def archive(icao, hours=4, end_ms=None):
    """Level II volumes for a site over the hours before end_ms (default now): [(start ms, key)], oldest first."""
    icao = icao.upper()
    if end_ms is not None:   # whole hours, so a loop's frames share one listing
        end_ms = int(-(-end_ms // 3600000) * 3600000)

    def go():
        end = dt.datetime.fromtimestamp(end_ms / 1000, dt.timezone.utc) if end_ms else dt.datetime.now(dt.timezone.utc)
        days = sorted({(end - dt.timedelta(hours=h)).strftime("%Y/%m/%d") for h in (0, hours)})
        lo, hi = end.timestamp() * 1000 - hours * 3600e3, end.timestamp() * 1000
        out = []
        for d in days:
            for k in _list(f"{d}/{icao}/"):
                if k.endswith("_MDM"):   # metadata-only files
                    continue
                ms = key_ms(k)
                if ms and lo < ms <= hi:
                    out.append((ms, k))
        return sorted(set(out))
    old = end_ms and end_ms < time.time() * 1000 - 3 * 3600e3
    return edex.cache.get(("l2list", icao, hours, end_ms), 3600 if old else 60, go)


_CHUNK = re.compile(r"/(\d+)/(\d{8})-(\d{6})-(\d{3})-([SIE])$")


def newest_numbers(nums, count=2):
    """The newest volume numbers: they run 1-999 and wrap, so the newest sits just before the widest gap."""
    nums = sorted(set(nums))
    if len(nums) <= count:
        return nums
    gaps = [((nums[(i + 1) % len(nums)] - x) % 999, i) for i, x in enumerate(nums)]
    i = max(gaps)[1]
    return [nums[(i - k) % len(nums)] for k in range(count - 1, -1, -1)]


def chunk_volumes(icao):
    """The newest volumes in the real-time chunks bucket: [(start ms, [chunk keys in order], complete)], oldest first."""
    icao = icao.upper()

    def go():
        nums = [int(p.rstrip("/").rsplit("/", 1)[-1]) for p in _list(f"{icao}/", CHUNKS, folders=True) if p.rstrip("/").rsplit("/", 1)[-1].isdigit()]
        out = []
        for n in newest_numbers(nums):
            ks = [(m, k) for k in _list(f"{icao}/{n}/", CHUNKS) if (m := _CHUNK.search(k))]
            if not ks or not any(m.group(5) == "S" for m, _ in ks):
                continue
            # A volume number is reused every few days: keep the newest start time's chunks.
            start = max(m.group(2) + m.group(3) for m, _ in ks)
            ks = sorted((int(m.group(4)), k, m.group(5)) for m, k in ks if m.group(2) + m.group(3) == start)
            t = int(dt.datetime.strptime(start, "%Y%m%d%H%M%S").replace(tzinfo=dt.timezone.utc).timestamp() * 1000)
            out.append((t, [k for _, k, _ in ks], ks[-1][2] == "E"))
        return sorted(out)
    return edex.cache.get(("l2chunks", icao), 20, go)


_chunk_bytes = {}
_chunk_lock = threading.Lock()


def chunk_volume(icao, t, want):
    """A volume assembled from its chunks so far (the S chunk carries the Archive II header). Partial when the scan
    is still going: its unfinished top tilt is dropped. Returns (Volume, chunk count, complete) or None."""
    vol = next((v for v in chunk_volumes(icao) if v[0] == t), None)
    if not vol:
        return None
    _, keys, done = vol
    k = ("chunkvol", icao.upper(), t, len(keys), tuple(sorted(want)))
    with _vlock:
        if k in _vols:
            return _vols[k][1], len(keys), done
    def get(key):
        with _chunk_lock:
            b = _chunk_bytes.get(key)
        if b is None:
            with urllib.request.urlopen(urllib.request.Request(f"{CHUNKS}/{urllib.parse.quote(key)}", headers=UA), timeout=30) as r:
                b = r.read()
            with _chunk_lock:
                _chunk_bytes[key] = b
                # Keep a few volumes' worth (each 2-20 MB in 50-100 chunks).
                while len(_chunk_bytes) > 400:
                    _chunk_bytes.pop(next(iter(_chunk_bytes)))
        return b
    # Chunks are small, so fetch them side by side.
    with ThreadPoolExecutor(8) as ex:
        parts = list(ex.map(get, keys))
    v = decode(b"".join(parts), want, icao.upper())
    if not done:
        full = lambda s: len(s.az) * s.az_res >= 340
        v.sweeps = [s for s in v.sweeps if full(s)]
    v.src, v.partial = "l2", not done
    with _vlock:
        _vols[k] = (time.time(), v)
        for old in sorted(_vols, key=lambda x: _vols[x][0])[:-3]:
            _vols.pop(old, None)
    return v, len(keys), done


_dl_lock = threading.Lock()


def raw_file(key, cache):
    d = cache / "l2"
    d.mkdir(exist_ok=True)
    f = d / key.rsplit("/", 1)[-1]
    if f.exists():
        f.touch()
        return f
    with urllib.request.urlopen(urllib.request.Request(f"{BUCKET}/{urllib.parse.quote(key)}", headers=UA), timeout=60) as r:
        b = r.read()
    tmp = f.with_suffix(f".{time.time_ns()}.tmp")
    tmp.write_bytes(b)
    tmp.replace(f)
    with _dl_lock:
        fs = sorted((x for x in d.iterdir() if not x.name.endswith(".tmp")), key=lambda x: x.stat().st_atime)
        total = sum(x.stat().st_size for x in fs)
        for x in fs:
            if total < L2_MB * 1_000_000:
                break
            total -= x.stat().st_size
            x.unlink(missing_ok=True)
    return f


# ---------------------------------------------------------------- Archive II decoding
class Moment:
    """One field on one sweep: raw codes, value = raw * a + b; raw 0 is below threshold, 1 range folded."""
    __slots__ = ("data", "a", "b", "first", "gate")

    def __init__(self, data, a, b, first, gate):
        self.data, self.a, self.b, self.first, self.gate = data, a, b, first, gate

    def values(self, idx_r, idx_g):
        """Values at (radial, gate) indices: NaN where not sampled, -inf where nothing was there."""
        ng = self.data.shape[1]
        ok = (idx_g >= 0) & (idx_g < ng) & (idx_r >= 0)
        raw = np.zeros(idx_g.shape, np.int32)
        raw[ok] = self.data[idx_r[ok], idx_g[ok]]
        v = (raw * self.a + self.b).astype("f4")
        v[raw == 0] = -np.inf
        v[(raw == 1) | ~ok] = np.nan
        return v


class Sweep:
    def __init__(self, elev, t, az, moments, az_res=1.0, nyq=0.0):
        self.elev, self.t, self.az, self.m, self.az_res = elev, t, az, moments, az_res
        self.nyq = nyq   # Nyquist velocity (kt), 0 when unknown
        self._lut = None

    def radial_lut(self):
        """Nearest radial for each 0.1 degree of azimuth; -1 in gaps."""
        if self._lut is None:
            o = np.argsort(self.az)
            a = self.az[o]
            grid = np.arange(3600) / 10.0
            ext = np.concatenate([a - 360, a, a + 360])
            oo = np.concatenate([o, o, o])
            i = np.clip(np.searchsorted(ext, grid), 1, len(ext) - 1)
            left, right = ext[i - 1], ext[i]
            pick = np.where(grid - left <= right - grid, i - 1, i)
            gap = np.abs(ext[pick] - grid)
            self._lut = np.where(gap <= self.az_res * 0.75 + 0.05, oo[pick], -1).astype(np.int32)
        return self._lut


class Volume:
    def __init__(self, icao, lat, lon, height, vcp, t, sweeps, src):
        self.icao, self.lat, self.lon, self.height, self.vcp, self.t, self.sweeps, self.src = icao, lat, lon, height, vcp, t, sweeps, src
        self.partial = False   # a real-time volume whose scan is still going

    def for_field(self, f):
        """One sweep per elevation angle that has the field, lowest first. Where an angle repeats
        (split cuts, SAILS), the sweep with the longest range wins, then the latest."""
        have = sorted((s for s in self.sweeps if f in s.m), key=lambda s: s.elev)
        groups = []
        for s in have:
            if groups and abs(s.elev - groups[-1][0].elev) < 0.2:
                groups[-1].append(s)
            else:
                groups.append([s])
        return [max(g, key=lambda s: (s.m[f].data.shape[1] * s.m[f].gate, s.t)) for g in groups]


_HDR31 = struct.Struct(">4sIHHfBBHBBBBfBBH")
_MOM = struct.Struct(">4sIHHHHhBBff")
L2_NAMES = {b"REF": "REF", b"VEL": "VEL", b"SW ": "SW", b"ZDR": "ZDR", b"PHI": "PHI", b"RHO": "RHO"}


def records(raw):
    """The LDM records of an Archive II file, bzip2 blocks decompressed."""
    pos = 24
    while pos + 4 <= len(raw):
        n = abs(struct.unpack(">i", raw[pos:pos + 4])[0])
        if n == 0:
            break
        blk = raw[pos + 4:pos + 4 + n]
        pos += 4 + n
        yield bz2.decompress(blk) if blk[:3] == b"BZh" else blk


def decode(raw, want, icao=""):
    """Archive II bytes -> Volume holding only the wanted moments (REF, VEL, SW, ZDR, PHI, RHO)."""
    want_b = {k for k, v in L2_NAMES.items() if v in want}
    rad = {}   # elevation number -> list of (az, elev, t, {name: (raw, scale, offset, first, gate)})
    site = {"lat": None, "lon": None, "h": 0.0, "vcp": 0}
    t0 = None
    nyq = {}
    for rec in records(raw):
        p = 0
        while p + 28 <= len(rec):
            size, typ = struct.unpack(">HxB", rec[p + 12:p + 16])
            if typ != 31:
                p += 2432
                continue
            end = p + 12 + size * 2
            b = p + 28
            (_, ms, jd, _, az, _, _, _, azres, _, eln, _, el, _, _, nblk) = _HDR31.unpack_from(rec, b)
            t = (jd - 1) * 86400000 + ms
            t0 = t if t0 is None else min(t0, t)
            ptrs = struct.unpack_from(f">{min(nblk, 10)}I", rec, b + _HDR31.size)
            moms = {}
            for q in ptrs:
                o = b + q
                kind, name = rec[o:o + 1], rec[o + 1:o + 4]
                if kind == b"R" and name == b"VOL" and site["lat"] is None:
                    la, lo = struct.unpack_from(">ff", rec, o + 8)
                    hh, fh = struct.unpack_from(">hH", rec, o + 16)
                    site.update(lat=la, lon=lo, h=float(hh + fh), vcp=struct.unpack_from(">H", rec, o + 40)[0])
                elif kind == b"R" and name == b"RAD":
                    nyq[eln] = nyq.get(eln, 0) or struct.unpack_from(">h", rec, o + 16)[0] / 100 * KT
                elif kind == b"D" and name in want_b:
                    _, _, ng, first, gate, _, _, _, ws, sc, off = _MOM.unpack_from(rec, o)
                    dt_ = ">u2" if ws == 16 else "u1"
                    moms[L2_NAMES[name]] = (np.frombuffer(rec, dt_, ng, o + _MOM.size), sc, off, first, gate)
            rad.setdefault(eln, []).append((az, el, t, moms, 0.5 if azres == 1 else 1.0))
            p = end
    sweeps = []
    for eln, rs in sorted(rad.items()):
        az = np.array([r[0] for r in rs], "f4")
        el = float(np.median([r[1] for r in rs]))
        ms = {}
        for name in {k for r in rs for k in r[3]}:
            have = [r[3].get(name) for r in rs]
            ref = next(x for x in have if x is not None)
            ng = max(len(x[0]) for x in have if x is not None)
            d = np.zeros((len(rs), ng), np.uint16 if ref[0].dtype.itemsize == 2 else np.uint8)
            for i, x in enumerate(have):
                if x is not None:
                    d[i, :len(x[0])] = x[0]
            sc, off = ref[1] or 1.0, ref[2]
            k = KT if name in ("VEL", "SW") else 1.0
            ms[name] = Moment(d, k / sc, -off * k / sc, float(ref[3]), float(ref[4]))
        if "PHI" in ms and "KDP" in want:
            ms["KDP"] = kdp(ms["PHI"], ms.get("RHO"))
        sweeps.append(Sweep(el, min(r[2] for r in rs), az, ms, rs[0][4], nyq.get(eln, 0.0)))
    if site["lat"] is None:
        raise KeyError("Level II file has no site record")
    if "VEL" in want:
        dealias(sweeps)
    return Volume(icao, site["lat"], site["lon"], site["h"], site["vcp"], t0 or 0, sweeps, "l2")


# ---------------------------------------------------------------- velocity dealiasing
def _vel(sw):
    m = sw.m["VEL"]
    return m.values(*np.indices(m.data.shape))   # float32


def wind_profile(sweeps, dz=500.0, top=20000.0, rng=None, vels=None):
    """Horizontal wind (u, v kt) in height bins above the antenna, fitted to the folded radial velocities.

    The cost 1 - cos(pi (observed - model) / Nyquist) is the same for any number of folds, so the fit needs no
    unfolding (a "torus" VAD). Sweeps with different Nyquist velocities and elevations pin down the answer.
    A coarse search, then a fine one; bins without enough echo are filled from the bins around them.
    Returns (heights m, u, v), or None when there is too little velocity data.
    """
    rng = rng or np.random.default_rng(0)
    pts = []
    for sw in sweeps:
        if "VEL" not in sw.m or sw.nyq <= 0:
            continue
        m, v = sw.m["VEL"], vels[id(sw)] if vels else _vel(sw)
        ok = np.isfinite(v)
        if ok.sum() < 50:
            continue
        ri, gi = np.nonzero(ok)
        if len(ri) > 30000:   # plenty for a profile
            keep = rng.choice(len(ri), 30000, replace=False)
            ri, gi = ri[keep], gi[keep]
        r = m.first + gi * m.gate
        h = beam_height(r, sw.elev)
        ce = math.cos(math.radians(sw.elev))
        az = np.radians(sw.az[ri])
        pts.append(np.column_stack([h, np.sin(az) * ce, np.cos(az) * ce, v[ri, gi], np.full(len(ri), sw.nyq)]))
    if not pts:
        return None
    P = np.concatenate(pts)
    P = P[np.argsort(P[:, 0])]
    zs = np.arange(dz / 2, top, dz)
    edges = np.searchsorted(P[:, 0], np.concatenate([zs - dz / 2, [top]]))
    us, vs = np.full(len(zs), np.nan), np.full(len(zs), np.nan)
    coarse = np.arange(-120, 121, 5.0)
    CU, CV = (x.ravel() for x in np.meshgrid(coarse, coarse))
    fine = np.arange(-5, 5.1, 1.0)
    FU, FV = (x.ravel() for x in np.meshgrid(fine, fine))
    for k, z in enumerate(zs):
        sel = P[edges[k]:edges[k + 1]]
        # Too few or all one side of the radar: no reliable fit.
        if len(sel) < 300 or np.hypot(sel[:, 1].mean(), sel[:, 2].mean()) > 0.8:
            continue
        if len(sel) > 1200:
            sel = sel[rng.choice(len(sel), 1200, replace=False)]

        def cost(U, V, sel=sel):
            model = np.outer(sel[:, 1], U) + np.outer(sel[:, 2], V)
            c = (1 - np.cos(np.pi * (sel[:, 3:4] - model) / sel[:, 4:5])).sum(0)
            return c + 1e-3 * len(sel) * np.hypot(U, V) / 100   # a slight preference for lighter winds

        c = cost(CU, CV, sel[:400])
        b = int(np.argmin(c))
        U, V = CU[b] + FU, CV[b] + FV
        c = cost(U, V)
        b = int(np.argmin(c))
        us[k], vs[k] = U[b], V[b]
    good = np.isfinite(us)
    if good.sum() < 2:
        return None
    # Reject single-bin jumps, then fill gaps.
    for a in (us, vs):
        m = a.copy()
        for k in range(1, len(a) - 1):
            w = [x for x in a[k - 1:k + 2] if np.isfinite(x)]
            if len(w) == 3:
                m[k] = sorted(w)[1]
        a[:] = m
    us = np.interp(zs, zs[good], us[good])
    vs = np.interp(zs, zs[good], vs[good])
    return zs, us, vs


def _box_mean(v, ok, k=2):
    """Mean of valid neighbours within +/-k radials (wrapping) and gates."""
    a = np.where(ok, v, 0.0)
    n = ok.astype("f8")
    a = sum(np.roll(a, i, 0) for i in range(-k, k + 1))
    n = sum(np.roll(n, i, 0) for i in range(-k, k + 1))
    ca = np.cumsum(np.pad(a, ((0, 0), (k + 1, k))), 1)
    cn = np.cumsum(np.pad(n, ((0, 0), (k + 1, k))), 1)
    s = ca[:, 2 * k + 1:] - ca[:, :-2 * k - 1]
    c = cn[:, 2 * k + 1:] - cn[:, :-2 * k - 1]
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(c >= 3, s / np.maximum(c, 1), np.nan)


def dealias(sweeps):
    """Unfold Level II velocities in place: toward the volume's wind profile, then toward their neighbours.

    Each gate moves by whole multiples of twice the Nyquist velocity. Storm-scale winds that differ from the
    environment by more than the Nyquist velocity (the strongest mesocyclones) can still be left folded.
    """
    vels = {id(sw): _vel(sw) for sw in sweeps if "VEL" in sw.m and sw.nyq > 0}
    prof = wind_profile(sweeps, vels=vels)
    if prof is None:
        return False
    zs, us, vs = prof
    for sw in sweeps:
        if id(sw) not in vels:
            continue
        m, v = sw.m["VEL"], vels[id(sw)]
        ok = np.isfinite(v)
        h = beam_height(m.first + np.arange(v.shape[1]) * m.gate, sw.elev)
        ce = math.cos(math.radians(sw.elev))
        az = np.radians(sw.az)[:, None]
        ref = (np.sin(az) * np.interp(h, zs, us)[None, :] + np.cos(az) * np.interp(h, zs, vs)[None, :]) * ce
        two = 2 * sw.nyq
        with np.errstate(invalid="ignore"):
            out = np.where(ok, v + two * np.round((ref - v) / two), v)
        for _ in range(1):
            mean = _box_mean(out, ok)
            fix = ok & np.isfinite(mean) & (np.abs(out - mean) > sw.nyq)
            out[fix] += two * np.round((mean[fix] - out[fix]) / two)
        # Re-code: 0.5 kt steps about code 2000 (0 and 1 keep their meanings).
        raw = np.zeros(v.shape, np.uint16)
        raw[ok] = np.clip(np.round(out[ok] / 0.5) + 2000, 2, 65535).astype(np.uint16)
        raw[np.isnan(v) & (m.data[:, :v.shape[1]] == 1)] = 1
        sw.m["VEL"] = Moment(raw, 0.5, -1000.0, m.first, m.gate)
    return True


def kdp(phi, rho, km=2.0):
    """Specific differential phase (deg/km) from differential phase: half the least-squares slope
    over a moving window of about 2 km, only where CC > 0.9 (rain or hail, not noise)."""
    v = phi.values(*np.indices(phi.data.shape))
    ok = np.isfinite(v)
    if rho is not None and rho.data.shape == phi.data.shape:
        cc = rho.values(*np.indices(rho.data.shape))
        ok &= np.nan_to_num(cc, nan=0, neginf=0) > 0.9
    w = max(3, int(round(km * 1000 / phi.gate)) | 1)
    x = np.arange(v.shape[1], dtype="f8")[None, :] * phi.gate / 1000
    y = np.where(ok, v, 0.0)
    wt = ok.astype("f8")

    def box(a):
        c = np.cumsum(np.pad(a, ((0, 0), (w // 2 + 1, w // 2))), axis=1)
        return c[:, w:] - c[:, :-w]
    sw, sx, sy, sxx, sxy = box(wt), box(wt * x), box(wt * y), box(wt * x * x), box(wt * x * y)
    den = sw * sxx - sx * sx
    with np.errstate(invalid="ignore", divide="ignore"):
        slope = np.where((sw >= w * 0.6) & (den > 0), (sw * sxy - sx * sy) / den, np.nan)
    k = np.clip(slope / 2, -1.95, 10.5)
    # Codes as for Level II: 0 sampled but nothing to measure, 1 not sampled.
    q = np.where(ok & np.isfinite(k), np.rint((k + 2.0) / 0.05) + 2, 0)
    q[np.isnan(v)] = 1
    return Moment(q.astype(np.uint8), 0.05, -2.1, phi.first, phi.gate)


_vols = {}
_vlock = threading.Lock()


def l2_volume(key, want, cache):
    """Decoded volume, kept briefly in memory (loops and field changes reuse it)."""
    k = (key, tuple(sorted(want)))
    with _vlock:
        if k in _vols:
            return _vols[k][1]
    v = decode(raw_file(key, cache).read_bytes(), want, key.rsplit("/", 1)[-1][:4])
    with _vlock:
        _vols[k] = (time.time(), v)
        for old in sorted(_vols, key=lambda x: _vols[x][0])[:-3]:   # per worker process
            _vols.pop(old, None)
    return v


# ---------------------------------------------------------------- EDEX Level III fallback
def edex_times(icao):
    code = 180 if is_tdwr(icao) else 153
    lv = sorted(edex.levels("radar", icao, str(code)), key=lambda l: float(str(l).replace("TILT", "")))
    if not lv:
        return []
    return sorted({edex.ref_ms(t) for t in edex.times("radar", icao, str(code), str(lv[0]))})


def edex_volume(icao, field, t, decode_rec):
    """The lowest Level III tilts EDEX holds for this volume as a Volume (about 6 for NEXRAD)."""
    codes = FIELDS[field]["tdwr" if is_tdwr(icao) else "l3"]
    if not codes:
        raise KeyError(f"EDEX has no {FIELDS[field]['name'].lower()} tilts for {icao.upper()}")
    sweeps, info = [], None
    for code in codes:
        for lv in edex.levels("radar", icao, str(code)):
            ts = [edex.ref_ms(x) for x in edex.times("radar", icao, str(code), str(lv))]
            near = [x for x in ts if t - 60e3 <= x <= t + 420e3]
            if not near:
                continue
            got = decode_rec(icao, code, float(str(lv).replace("TILT", "")), min(near))
            if got is None:
                continue
            h, az, data, rec = got
            info = info or (h["lat"], h["lon"], float(rec.getElevation() or 0) * 0.3048, h["vcp"])
            first = h["first"]
            raw = data.reshape(h["nr"], h["ng"]).astype(np.int32)
            # Level III codes below "first" are below threshold (0) or range folded (1).
            code_arr = np.where(raw >= first, raw - first + 2, np.where(raw == 1, 1, 0)).astype(np.uint16)
            m = Moment(code_arr, h["scale"], h["offset"] + (first - 2) * h["scale"], h["gate"] / 2, float(h["gate"]))
            sweeps.append(Sweep(h["elev"], min(near), np.asarray(az, "f4"), {field: m}, 360 / max(1, h["nr"])))
    if not sweeps:
        raise KeyError(f"EDEX has no {icao.upper()} tilts near that time")
    return Volume(icao, info[0], info[1], info[2], info[3], min(s.t for s in sweeps), sweeps, "edex")


# ---------------------------------------------------------------- 3D gridding
def ae_inverse(x, y, lat0, lon0):
    """Azimuthal equidistant (sphere) metres -> lon, lat degrees."""
    p0, l0 = math.radians(lat0), math.radians(lon0)
    rho = np.hypot(x, y)
    c = rho / RE
    with np.errstate(invalid="ignore", divide="ignore"):
        lat = np.arcsin(np.cos(c) * math.sin(p0) + np.where(rho > 0, y * np.sin(c) * math.cos(p0) / rho, 0))
    lon = l0 + np.arctan2(x * np.sin(c), rho * math.cos(p0) * np.cos(c) - y * math.sin(p0) * np.sin(c))
    return np.degrees(lon), np.degrees(lat)


def dist_az(lat1, lon1, lat2, lon2):
    """Great-circle distance (m) and bearing (deg) from point 1 to arrays of points 2."""
    p1, p2 = math.radians(lat1), np.radians(lat2)
    dl = np.radians(lon2) - math.radians(lon1)
    a = np.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * np.cos(p2) * np.sin(dl / 2) ** 2
    d = 2 * RE * np.arcsin(np.sqrt(np.clip(a, 0, 1)))
    b = np.degrees(np.arctan2(np.sin(dl) * np.cos(p2), math.cos(p1) * np.sin(p2) - math.sin(p1) * np.cos(p2) * np.cos(dl)))
    return d, b % 360


def beam_geom(s, h):
    """Ground distance s and height h above the antenna (m) -> elevation angle (deg), slant range (m)."""
    phi = s / KE
    dx = (KE + h) * np.sin(phi)
    dy = (KE + h) * np.cos(phi) - KE
    return np.degrees(np.arctan2(dy, dx)), np.hypot(dx, dy)


def beam_height(r, e):
    """Height of the beam centre above the antenna (m) at slant range r and elevation e."""
    return np.sqrt(r * r + KE * KE + 2 * r * KE * np.sin(np.radians(e))) - KE


def grid_one(vol, field, lon, lat, zs):
    """One radar onto the grid columns (lon, lat arrays) at heights zs (m MSL).
    Returns values (nz, ...) float32 (NaN: no beam, -inf: sampled but nothing) and slant range."""
    sw = vol.for_field(field)
    shape = (len(zs),) + lon.shape
    if not sw:
        return np.full(shape, np.nan, "f4"), np.full(shape, np.inf, "f4")
    s, az = dist_az(vol.lat, vol.lon, lat, lon)
    els = np.array([x.elev for x in sw])
    h = (np.asarray(zs, "f8") - vol.height).reshape((-1,) + (1,) * lon.ndim)
    e, r = beam_geom(np.broadcast_to(s, shape), h)
    e, r = e.astype("f4"), r.astype("f4")
    azb = np.broadcast_to((np.rint(az * 10).astype(np.int32) % 3600), shape)
    out = np.full(shape, np.nan, "f4")
    hi = np.searchsorted(els, e)               # first sweep at or above
    half = BEAM / 2

    def at(k, mask):
        x = sw[k]
        m = x.m[field]
        ri = x.radial_lut()[azb[mask]]
        gi = np.rint((r[mask] - m.first) / m.gate).astype(np.int64) + 0
        gi[(r[mask] < m.first - m.gate / 2)] = -1
        return m.values(ri, gi)

    nearest = field != "REF"
    for k in range(len(sw) + 1):
        sel = hi == k
        if not sel.any():
            continue
        if k == 0 or k == len(sw):
            j = 0 if k == 0 else len(sw) - 1
            sel &= np.abs(e - els[j]) <= half
            if sel.any():
                out[sel] = at(j, sel)
            continue
        a, b = at(k - 1, sel), at(k, sel)
        t = (e[sel] - els[k - 1]) / max(1e-6, els[k] - els[k - 1])
        if not nearest:
            aa = np.where(np.isneginf(a), -15.0, a)
            bb = np.where(np.isneginf(b), -15.0, b)
            v = aa + (bb - aa) * t
            v = np.where(v <= -14.5, -np.inf, v)
            # One side unsampled: the other side within half a beam width of it.
            v = np.where(np.isnan(a), np.where(t >= 0.5, b, np.nan), v)
            v = np.where(np.isnan(b), np.where(t < 0.5, a, np.nan), v)
            both_clear = np.isneginf(a) & np.isneginf(b)
            v[both_clear] = -np.inf
        else:
            v = np.where(t < 0.5, a, b)
            v = np.where(np.isnan(v), np.where(t < 0.5, b, a), v)
        out[sel] = v
    return out, np.where(np.isnan(out), np.inf, r).astype("f4")


def quantize(v, field):
    f = FIELDS[field]
    q = np.clip(np.rint((v - f["lo"]) / f["step"]), 0, 253) + 2
    q = np.where(np.isneginf(v), 1, np.where(np.isnan(v), 0, q))
    return q.astype(np.uint8)


def build(vols, field, lat0, lon0, km, n, nz, ztop):
    """Several radars onto one n x n x nz grid centred on (lat0, lon0), km wide, 0..ztop m MSL.
    Where radars overlap, each cell takes the radar whose beam is nearest (the sharpest sample)."""
    half = km * 500.0
    c = (np.arange(n) + 0.5) / n * 2 * half - half
    xx, yy = np.meshgrid(c, c)
    lon, lat = ae_inverse(xx, yy, lat0, lon0)
    zs = (np.arange(nz) + 0.5) * ztop / nz
    out = np.empty((nz, n, n), np.uint8)
    # A slab of levels at a time keeps the working arrays (several per radar) to a quarter or less.
    for z0 in range(0, nz, 16):
        zz = zs[z0:z0 + 16]
        best_v = np.full((len(zz), n, n), np.nan, "f4")
        best_r = np.full((len(zz), n, n), np.inf, "f4")
        for v in vols:
            val, rng = grid_one(v, field, lon, lat, zz)
            take = rng < best_r
            best_v[take], best_r[take] = val[take], rng[take]
        out[z0:z0 + 16] = quantize(best_v, field)
    return out


def resample(a, glon, glat, lat0, lon0, km, n):
    """A model field (2D, with its 2D lon and lat) onto the box's n x n ground grid, nearest cell.
    Model grids here are conformal and smooth, so a cell's neighbours are found by walking the grid from a first guess."""
    half = km * 500.0
    c = (np.arange(n) + 0.5) / n * 2 * half - half
    xx, yy = np.meshgrid(c, c)
    lon, lat = ae_inverse(xx, yy, lat0, lon0)
    # Local linear fit of grid index against lon/lat round the box: fine for the few hundred km a box spans.
    near = np.argmin((glat - lat0) ** 2 + ((glon - lon0) * np.cos(np.radians(lat0))) ** 2)
    i0, j0 = np.unravel_index(near, glat.shape)
    i1, j1 = min(i0 + 1, glat.shape[0] - 1), min(j0 + 1, glat.shape[1] - 1)
    i0, j0 = i1 - 1, j1 - 1
    # d(lon, lat) per index step in i (rows) and j (columns), inverted to give index per degree.
    J = np.array([[glon[i1, j0] - glon[i0, j0], glon[i0, j1] - glon[i0, j0]], [glat[i1, j0] - glat[i0, j0], glat[i0, j1] - glat[i0, j0]]])
    inv = np.linalg.inv(J)
    di = inv[0, 0] * (lon - glon[i0, j0]) + inv[0, 1] * (lat - glat[i0, j0])
    dj = inv[1, 0] * (lon - glon[i0, j0]) + inv[1, 1] * (lat - glat[i0, j0])
    ii, jj = np.rint(i0 + di).astype(int), np.rint(j0 + dj).astype(int)
    # Two corrective steps with the exact coordinates where the first guess landed.
    for _ in range(2):
        ok = (ii >= 0) & (jj >= 0) & (ii < glat.shape[0]) & (jj < glat.shape[1])
        ic, jc = np.clip(ii, 0, glat.shape[0] - 1), np.clip(jj, 0, glat.shape[1] - 1)
        ii = np.where(ok, np.rint(ic + inv[0, 0] * (lon - glon[ic, jc]) + inv[0, 1] * (lat - glat[ic, jc])), ii).astype(int)
        jj = np.where(ok, np.rint(jc + inv[1, 0] * (lon - glon[ic, jc]) + inv[1, 1] * (lat - glat[ic, jc])), jj).astype(int)
    ok = (ii >= 0) & (jj >= 0) & (ii < glat.shape[0]) & (jj < glat.shape[1])
    out = np.full((n, n), np.nan, "f4")
    out[ok] = a[ii[ok], jj[ok]]
    return out


def terrain(lat0, lon0, km, n):
    """Ground height (m) on the same grid, from EDEX's 30 arc-second topography."""
    from shapely.geometry import box
    half = km * 500.0
    c = (np.arange(n) + 0.5) / n * 2 * half - half
    xx, yy = np.meshgrid(c, c)
    lon, lat = ae_inverse(xx, yy, lat0, lon0)
    r = edex.dal().newDataRequest("topo")
    r.addIdentifier("group", "/")
    r.addIdentifier("dataset", "full")
    r.setEnvelope(box(float(lon.min()) - .05, float(lat.min()) - .05, float(lon.max()) + .05, float(lat.max()) + .05))
    g = edex.dal().getGridData(r, [])
    if not g:
        raise KeyError("EDEX returned no topography")
    a = np.asarray(g[0].getRawData(), "f4")
    glon, glat = g[0].getLatLonCoords()
    x0, x1, y0, y1 = glon[0, 0], glon[0, -1], glat[0, 0], glat[-1, 0]
    i = np.clip(np.rint((lat - y0) / (y1 - y0) * (a.shape[0] - 1)), 0, a.shape[0] - 1).astype(int)
    j = np.clip(np.rint((lon - x0) / (x1 - x0) * (a.shape[1] - 1)), 0, a.shape[1] - 1).astype(int)
    out = a[i, j]
    return np.nan_to_num(out, nan=0.0).clip(-100, 9000).astype("<i2")
