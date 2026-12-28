"""Datatype-specific decoding: radar records, obs, warnings, soundings, maps."""
import json, math, struct, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
from shapely.geometry import box
import edex

now = lambda: int(time.time() * 1000)


# ---------------------------------------------------------------- radar
def radar_sites(cache):
    """EDEX's radar_spatial factory errors server-side, so site positions come
    from bundled lists, limited to the radars this EDEX actually carries.
    TDWR positions were read from each site's own EDEX radar records."""
    here = Path(__file__).parent
    pos = {x["id"][-3:]: x for x in json.loads((here / "nexrad_sites.json").read_text())}
    tdwr = {x["id"]: x for x in json.loads((here / "tdwr_sites.json").read_text())}
    out = []
    for i in edex.locations("radar"):
        if i in tdwr:
            out.append({**tdwr[i], "tdwr": True})
            continue
        x = pos.get(i[-3:])
        if x and (i[0] in "kpr" or i == "tjua"):
            out.append({**x, "id": i})
    return out


def _halffloat(v):  # NEXRAD ICD 16-bit float used by digital VIL
    v &= 0xFFFF
    s, e, f = v >> 15, (v >> 10) & 31, v & 1023
    x = (2 ** (e - 16)) * (1 + f / 1024) if e else 2 * f / 1024
    return -x if s else x


def pack_radar(rec, icao, code, pack):
    h, ang, data = radar_arrays(rec, icao, code)
    return pack(h, ang, data) if ang is not None else pack(h, data)


def radar_arrays(rec, icao, code):
    """A Level III record -> (header, radial angles or None for raster products, level bytes)."""
    parts = {h.getName(): h for h in rec.getHdf5Data()}
    if "Data" not in parts:
        raise KeyError("record has no image data")
    d = parts["Data"]
    data = np.asarray(d.retrieveDataObject()).astype(np.int8).view(np.uint8)
    sizes = [int(x) for x in d.getSizes()]
    th = [int(x) & 0xFFFF for x in parts["Thresholds"].retrieveDataObject()]
    sgn = lambda v: v - 65536 if v > 32767 else v
    f32 = lambda i: struct.unpack(">f", struct.pack(">HH", th[i], th[i + 1]))[0]
    lut = None   # level -> physical value for non-linear products
    scale, offset, first = 0.5, -33.0, 2
    if code in (159, 161, 163, 167, 168, 170, 172, 173, 174, 175, 176):  # float scale/offset
        s, o = f32(0), f32(2)
        scale, offset, first = 1 / (s or 1), -o / (s or 1), 2 if code in (159, 161, 163) else 1
    elif code == 134:
        ls, lo, start, gs, go = _halffloat(th[0]), _halffloat(th[1]), th[2], _halffloat(th[3]), _halffloat(th[4])
        lut = [None, None] + [((i - lo) / ls if i < start else math.exp((i - go) / gs)) for i in range(2, 256)]
    elif code == 135:
        lut = [None, None] + [(i & 127) / 1 - 2 for i in range(2, 256)]
    elif code in (165, 177):
        scale, offset, first = 1.0, 0.0, 10
    elif code in (153, 154, 94, 99, 32, 155, 182, 195, 180, 186):  # tenths
        mn, inc = sgn(th[0]) / 10, sgn(th[1]) / 10
        scale, offset, first = inc, mn - 2 * inc, 2
    else:  # 16-level products: threshold table
        lut = []
        for v in th:
            x = (v & 255) * (0.1 if v & 0x1000 else 0.05 if v & 0x2000 else 1)
            lut.append(None if v & 0x8000 else (-x if v & 0x0100 else x))
    ms_to_kt = code in (154, 99, 182)
    k = 1.94384 if ms_to_kt else 1
    unit = {153: "dBZ", 180: "dBZ", 186: "dBZ", 182: "kt", 94: "dBZ", 195: "dBZ", 32: "dBZ", 37: "dBZ", 154: "kt", 99: "kt", 56: "kt", 159: "dB",
            163: "deg/km", 134: "kg/m2", 135: "kft", 155: "m/s", 170: "in", 172: "in"}.get(code, "")
    if code in (170, 172, 173):   # hundredths of an inch
        scale, offset = scale / 100, offset / 100
    h = {"kind": "radar", "icao": icao, "code": code, "lat": float(rec.getLatitude()), "lon": float(rec.getLongitude()),
         "elev": float(rec.getTrueElevationAngle()), "vcp": int(rec.getVolumeCoveragePattern()),
         "scale": scale * k, "offset": offset * k, "first": first, "lut": lut, "unit": unit}
    if "Angles" in parts:
        ang = np.asarray(parts["Angles"].retrieveDataObject(), dtype="<f4")
        nr, ng = sizes if sizes[0] == ang.size else sizes[::-1]
        gate = {153: 250, 154: 250, 155: 250, 159: 250, 161: 250, 163: 250, 165: 250, 177: 250, 176: 250, 170: 250,
                172: 250, 173: 250, 180: 150, 182: 150, 186: 300, 94: 1000, 99: 250, 32: 1000, 56: 1000, 134: 1000, 135: 1000}.get(code, 1000)
        h.update(mode="radial", nr=int(nr), ng=int(ng), gate=gate)
        return h, ang, data
    n = sizes[0]
    h.update(mode="raster", nr=sizes[0], ng=sizes[1], gate=1000 if n > 300 else 4000)
    return h, None, data


# ---------------------------------------------------------------- surface obs
def _num(x, p):
    try:
        v = x.getNumber(p)
        return None if v is None or v <= -9998 or not math.isfinite(v) else round(float(v), 2)
    except Exception:
        return None


def obs(t):
    ps = ("stationName", "timeObs", "temperature", "dewpoint", "windDir", "windSpeed", "windGust", "seaLevelPress",
          "visibility", "rawMETAR")
    r = edex.request("obs", params=ps, env=box(-170, 5, -50, 72))
    best = {}
    for x in edex.dal().getGeometryData(r, edex.timerange(t - 70 * 60000, t + 1000)):
        p = x.getGeometry()
        if p is None or "temperature" not in x.getParameters():
            continue
        s, tm = str(x.getString("stationName")), int(x.getNumber("timeObs"))
        if s in best and best[s]["t"] >= tm:
            continue
        slp = _num(x, "seaLevelPress")
        best[s] = {"id": s, "t": tm, "lon": round(p.x, 3), "lat": round(p.y, 3), "temp": _num(x, "temperature"),
                   "dew": _num(x, "dewpoint"), "wd": _num(x, "windDir"), "ws": _num(x, "windSpeed"),
                   "wg": _num(x, "windGust"), "slp": slp and slp / 100, "vis": _num(x, "visibility"),
                   "raw": str(x.getString("rawMETAR")).strip() if "rawMETAR" in x.getParameters() else ""}
    return list(best.values())


# ---------------------------------------------------------------- warnings
WP = ("phensig", "act", "etn", "issuetime", "starttime", "endtime", "xxxid", "vtecstr", "ugczones")


_W = {}   # EDEX host -> {"rec": DataTime string -> records, "time": -> fetch time, "complete": bool}


def _ws():
    return _W.setdefault(edex.host(), {"rec": {}, "time": {}, "complete": False})


def _pack_rings(g):
    """Rings as JSON text. Nested float lists cost gigabytes over thousands of
    zone segments, and the same zone outline recurs in many products."""
    if g is None or g.is_empty:
        return ""
    import shapely
    n = shapely.get_num_coordinates(g)
    if n > 150:      # zone outlines; storm-based polygons are far smaller
        g = g.simplify(0.01)
    t = json.dumps(rings(g), separators=(",", ":"))
    return sys.intern(t)


def _fetch_warn(ts):
    try:
        got = {str(t): [] for t in ts}
        for x in edex.dal().getGeometryData(edex.request("warning", params=WP), ts):
            s = lambda p: str(x.getString(p)) if p in x.getParameters() else ""
            g = x.getGeometry()
            try:
                issue, st, en = (int(float(s(p))) for p in ("issuetime", "starttime", "endtime"))
            except ValueError:
                continue
            got.setdefault(str(x.getDataTime()), []).append(
                {"office": s("xxxid"), "phensig": s("phensig"), "etn": s("etn"), "act": s("act"), "issue": issue, "start": st,
                 "end": en, "ref": edex.ref_ms(x.getDataTime()), "vtec": s("vtecstr"), "ugc": s("ugczones"),
                 "rings": _pack_rings(g)})
        return got
    except Exception:
        edex.reset()
        return {}     # retried on the next refresh


def refresh_warnings(progress=lambda: None):
    st = _ws()
    _wrec, _wtime = st["rec"], st["time"]
    n = now()
    ts = edex.dal().getAvailableTimes(edex.request("warning", params=("phensig",)), False)
    pick = {str(t): t for t in ts if int(t.getValidPeriod().getEndInMillis()) > n - 600000}
    # Re-read times whose segments may still be arriving.
    def stale(k, t):
        age = n - _wtime.get(k, 0)
        ref = edex.ref_ms(t)
        return k not in _wrec or (abs(n - ref) < 600000) or (ref > n and age > 900000)
    need = sorted((t for k, t in pick.items() if stale(k, t)), key=lambda t: abs(n - edex.ref_ms(t)))
    with ThreadPoolExecutor(8) as ex:
        for got in ex.map(_fetch_warn, [need[i:i + 30] for i in range(0, len(need), 30)]):
            _wrec.update(got)
            _wtime.update({k: n for k in got})
            if not st["complete"]:
                progress()
    for k in [k for k in _wrec if k not in pick]:
        del _wrec[k]
    st["complete"] = True


def warnings():
    n = now()
    best = {}
    st = _ws()
    for rec in (r for v in list(st["rec"].values()) for r in v):
        k = (rec["office"], rec["phensig"], rec["etn"])
        best.setdefault(k, []).append(rec)
    out = []
    for rs in best.values():
        # Products split one event into segments, each with its own UGC list.
        last = {}
        for r in sorted(rs, key=lambda r: r["issue"]):
            last[r["ugc"]] = r
        newest = max(r["issue"] for r in rs)
        out += [{**r, "rings": json.loads(r["rings"])} for r in last.values() if r["issue"] == newest and r["phensig"] and r["act"] not in ("CAN", "EXP", "UPG")
                and r["end"] > n and r["rings"]]
    return {"complete": st["complete"], "items": out}


def warning_text(ref, office, etn, phensig):
    r = edex.request("warning", params=("rawmessage", "xxxid", "etn", "phensig"))
    ts = [t for t in edex.dal().getAvailableTimes(r, False) if edex.ref_ms(t) == ref]
    for x in edex.dal().getGeometryData(r, ts):
        if (str(x.getString("xxxid")), str(x.getString("etn")), str(x.getString("phensig"))) == (office, etn, phensig):
            return {"text": str(x.getString("rawmessage")).replace("\r", "").replace("\x01", "").replace("\x03", "").strip()}
    raise KeyError("text not found")


# ---------------------------------------------------------------- soundings
def raob_stations():
    n = now()
    r = edex.request("bufrua", params=("staName", "staElev"))
    seen = {}
    for x in edex.dal().getGeometryData(r, edex.timerange(n - 14 * 3600000, n)):
        p = x.getGeometry()
        if p is not None and not (p.x == 0 and p.y == 0):
            seen[str(x.getLocationName())] = {"id": str(x.getLocationName()), "name": str(x.getString("staName")).strip(),
                                              "lat": round(p.y, 3), "lon": round(p.x, 3)}
    return list(seen.values())


def raob(station, ref):
    r = edex.request("bufrua", station, ("prMan", "htMan", "tpMan", "tdMan", "wdMan", "wsMan", "prSigT", "tpSigT", "tdSigT",
                                         "htSigW", "wdSigW", "wsSigW", "staElev", "staName", "sfcPressure"))
    ts = [t for t in edex.times("bufrua", station, "staName") if edex.ref_ms(t) == ref]
    th, wind, elev, name, pos = {}, [], None, station, None
    hts = {}
    for x in edex.dal().getGeometryData(r, ts):
        P = x.getParameters()
        g = x.getGeometry()
        pos = pos or (g and [g.x, g.y])
        if "staElev" in P:
            elev = _num(x, "staElev") if elev is None else elev
        if "staName" in P:
            name = str(x.getString("staName")).strip() or name
        if "prMan" in P:
            p = _num(x, "prMan")
            if not p:
                continue
            T, Td, h = _num(x, "tpMan"), _num(x, "tdMan"), _num(x, "htMan")
            p /= 100
            if T and T > 150:
                th[round(p, 1)] = [p, T - 273.15, Td - 273.15 if Td and Td > 100 else None]
            if h is not None:
                hts[p] = h
            wd, ws = _num(x, "wdMan"), _num(x, "wsMan")
            if wd is not None and ws is not None:
                wind.append([p, h, wd, ws * 1.94384])
        elif "prSigT" in P:
            p, T, Td = _num(x, "prSigT"), _num(x, "tpSigT"), _num(x, "tdSigT")
            if p and T and T > 150:
                th.setdefault(round(p / 100, 1), [p / 100, T - 273.15, Td - 273.15 if Td and Td > 100 else None])
        elif "htSigW" in P:
            h, wd, ws = _num(x, "htSigW"), _num(x, "wdSigW"), _num(x, "wsSigW")
            if h is not None and wd is not None and ws is not None:
                wind.append([None, h, wd, ws * 1.94384])
    lv = sorted(th.values(), reverse=True)
    # 1000 mb and friends are reported even when below ground.
    man = [w[0] for w in wind if w[0]]
    if lv and len(lv) > 3:
        sfc = max((p for p, h in hts.items() if elev is not None and abs(h - elev) < 3), default=None)
        if sfc:
            lv = [l for l in lv if l[0] <= sfc + .05]
    if not lv:
        # EDEX keeps a record for every launch, but now and then the report in it has no levels at all.
        raise KeyError("this launch's report is empty in EDEX" + (" (winds only)" if wind else ""))
    if len(lv) < 2:
        raise KeyError("this launch's report has only one temperature level")
    # Hypsometric heights from the surface so every level has one.
    z = [elev or 0.0]
    for a, b in zip(lv, lv[1:]):
        tv = lambda l: (l[1] + 273.15) * (1 + 0.61 * _w(l[2], l[0]))
        z.append(z[-1] + 29.2712 * (tv(a) + tv(b)) / 2 * math.log(a[0] / b[0]))
    ps = np.log([l[0] for l in lv])
    pts = sorted({round(w[1] if w[1] is not None else float(np.interp(-math.log(w[0]), -ps, z)), 0):
                  (-w[3] * math.sin(math.radians(w[2])), -w[3] * math.cos(math.radians(w[2]))) for w in wind}.items())
    pts = [q for q in pts if q[0] >= z[0] - 5]
    out = []
    for l, h in zip(lv, z):
        u = v = None
        if pts and h <= pts[-1][0] + 1:
            u = float(np.interp(h, [q[0] for q in pts], [q[1][0] for q in pts]))
            v = float(np.interp(h, [q[0] for q in pts], [q[1][1] for q in pts]))
        out.append({"p": round(l[0], 1), "z": round(h, 1), "t": round(l[1], 2), "td": None if l[2] is None else round(l[2], 2),
                    "u": u, "v": v})
    # Partial: the balloon stopped early (or the report was cut short) below 300 mb.
    top = lv[-1][0]
    return {"title": f"{name} RAOB", "ref": ref, "fcst": 0, "lon": pos and pos[0], "lat": pos and pos[1], "levels": out,
            "partial": bool(top > 300), "top": round(top, 1)}


MAN_LEVELS = (1000, 925, 850, 700, 500, 400, 300, 250, 200, 150, 100)
STD_HT = {1000: 110, 925: 760, 850: 1460, 700: 3010, 500: 5570, 400: 7180, 300: 9160, 250: 10360, 200: 11790, 150: 13610, 100: 16180}


def raob_plot(t):
    """Mandatory-level RAOB data for every station launched within 3 h of synoptic time t (ms)."""
    r = edex.request("bufrua", params=("prMan", "htMan", "tpMan", "tdMan", "wdMan", "wsMan"))
    names = {s["id"]: s["name"] for s in edex.cache.get("raobst", 1800, raob_stations)}
    launches = {}   # station -> {launch ms: {"pos": .., "lv": {}}}
    for x in edex.dal().getGeometryData(r, edex.timerange(t - 3 * 3600000, t + 3 * 3600000)):
        if "prMan" not in x.getParameters():
            continue
        p, g = _num(x, "prMan"), x.getGeometry()
        if not p or g is None or (g.x == 0 and g.y == 0):
            continue
        mb = int(round(p / 100))
        if mb not in MAN_LEVELS:
            continue
        s, tm = str(x.getLocationName()), edex.ref_ms(x.getDataTime())
        L = launches.setdefault(s, {}).setdefault(tm, {"pos": (round(g.x, 3), round(g.y, 3)), "lv": {}})
        T, Td, h, wd, ws = (_num(x, k) for k in ("tpMan", "tdMan", "htMan", "wdMan", "wsMan"))
        T = round(T - 273.15, 1) if T and T > 150 else None
        Td = round(Td - 273.15, 1) if T is not None and Td and Td > 100 else None
        if h is not None and abs(h - STD_HT[mb]) > 300 + STD_HT[mb] * .15:
            h = None   # garbled height (seen: 19990 m at 250 mb)
        kt = round(ws * 1.94384) if ws is not None and wd is not None else None
        if T is None and kt is None:
            continue   # below ground or missing
        L["lv"][str(mb)] = [h, T, Td, wd if kt is not None else None, kt]
    out = []
    for s, by in launches.items():
        tm, L = min(by.items(), key=lambda kv: abs(kv[0] - t))
        if L["lv"]:
            out.append({"id": s, "name": names.get(s, ""), "t": tm, "lon": L["pos"][0], "lat": L["pos"][1], "lv": L["lv"]})
    return {"t": t, "stations": out}


def _w(td, p):
    if td is None:
        return 0.0
    e = 6.112 * math.exp(17.67 * td / (td + 243.5))
    return 0.622 * e / max(1, p - e)


CLOUD_MODELS = ("RAP13", "GFS1p0")


def cloud_tile(lat0, lon0, valid, size=2.0):
    """Model temperature and height profiles over a size-degree tile, from the run valid nearest `valid`.

    Used to turn an infrared brightness temperature into an estimated cloud-top height: the client
    finds where the profile at the sampled point reaches that temperature. Tries RAP first, then
    the global GFS outside RAP's domain.
    """
    err = "no model covers this point"
    for model in CLOUD_MODELS:
        try:
            lv = [l for l in edex.levels("grid", model, "T") if str(l).endswith("MB") and "_" not in str(l)
                  and 70 <= float(str(l)[:-2]) <= 1050]
            if not lv:
                continue
            ts = edex.times("grid", model, "T", str(min(lv, key=lambda l: abs(float(str(l)[:-2]) - 500))))
            near = [t for t in ts if abs(edex.ref_ms(t) + edex.fcst_s(t) * 1000 - valid) <= 90 * 60e3]
            if not near:
                err = f"no {model} run valid near this time"
                continue
            # Newest run, then the forecast closest to the satellite time.
            t = max(near, key=lambda t: (edex.ref_ms(t), -abs(edex.ref_ms(t) + edex.fcst_s(t) * 1000 - valid)))
            m = 0.25
            r = edex.request("grid", model, ("T", "GH"), lv, box(lon0 - m, lat0 - m, lon0 + size + m, lat0 + size + m))
            gs = edex.dal().getGridData(r, [t])
            if not gs:
                continue
            lo, la = (np.asarray(a, dtype="f8") for a in gs[0].getLatLonCoords())
            P = {}
            for g in gs:
                p_ = float(str(g.getLevel())[:-2])
                a = np.asarray(g.getRawData(), dtype="f8").ravel()
                a[~np.isfinite(a) | (np.abs(a) > 9e5)] = np.nan
                P.setdefault(p_, {})[str(g.getParameter())] = a
            ps = sorted((p_ for p_ in P if {"T", "GH"} <= P[p_].keys()), reverse=True)
            if len(ps) < 5:
                continue
            rnd = lambda a, n: [None if not math.isfinite(x) else round(float(x), n) for x in a]
            # Surface pressure (hPa), so levels below the ground (extrapolated by the model) are left out.
            ps0 = None
            try:
                l0 = next((l for l in edex.levels("grid", model, "P") if str(l) == "0.0SFC"), None)
                if l0:
                    s0 = edex.dal().getGridData(edex.request("grid", model, ("P",), [l0], box(lon0 - m, lat0 - m, lon0 + size + m, lat0 + size + m)), [t])
                    if s0 and np.asarray(s0[0].getRawData()).size == lo.size:
                        ps0 = rnd(np.asarray(s0[0].getRawData(), dtype="f8").ravel() / 100, 1)
            except Exception:
                edex.reset()
            return {"model": model, "ref": edex.ref_ms(t), "fcst": edex.fcst_s(t), "lat": rnd(la.ravel(), 3), "lon": rnd(lo.ravel(), 3), "ps": ps0,
                    "p": ps, "t": [rnd(P[p_]["T"], 1) for p_ in ps], "z": [rnd(P[p_]["GH"], 0) for p_ in ps]}
        except Exception as e:   # outside this model's grid, or EDEX hiccup: try the next model
            err = f"{model}: {e}"
            edex.reset()
    raise KeyError(err)


def model_sounding(model, lat, lon, ref, fcst, valid=0):
    """Model profile at a point. valid (ms) picks the run and forecast hour nearest that time instead (the newest run
    when two are as near), within 90 minutes."""
    lv = [l for l in edex.levels("grid", model, "T") if str(l).endswith("MB") and "_" not in str(l)
          and 100 <= float(str(l)[:-2]) <= 1050]
    if not lv:
        raise KeyError(f"{model} has no pressure-level temperature")
    anylev = min(lv, key=lambda l: abs(float(str(l)[:-2]) - 500))
    ts = edex.times("grid", model, "T", str(anylev))
    refs = sorted({edex.ref_ms(t) for t in ts})
    if valid:
        gap, _, t = min((abs(edex.ref_ms(x) + edex.fcst_s(x) * 1000 - valid), -edex.ref_ms(x), x) for x in ts)
        if gap > 5400e3:
            raise KeyError(f"EDEX has no {model} run valid near that time")
        ref, fcst = edex.ref_ms(t), edex.fcst_s(t)
    else:
        if not ref:
            ref = next((r for r in reversed(refs) if any(edex.ref_ms(t) == r and edex.fcst_s(t) == fcst for t in ts)), refs[-1])
        t = edex.find_time(ts, ref, fcst)

    def get(d, ps, levels):
        r = edex.request("grid", model, ps, levels, box(lon - d, lat - d, lon + d, lat + d))
        return edex.dal().getGridData(r, [t])
    for d in (0.2, 0.6, 1.5):     # widen for coarse models; a Point envelope returns nothing
        gs = get(d, ("T", "RH", "uW", "vW", "GH"), lv)
        if gs:
            break
    if not gs:
        raise KeyError("point is outside the model domain")
    lo, la = gs[0].getLatLonCoords()
    i = np.unravel_index(np.argmin((np.asarray(la) - lat) ** 2 + ((np.asarray(lo) - lon) * math.cos(math.radians(lat))) ** 2), np.asarray(la).shape)
    # Model u/v are grid-relative: rotate by the local bearing of grid north.
    lo_, la_ = np.asarray(lo), np.asarray(la)
    r0 = max(i[0] - 1, 0)
    r1 = min(r0 + 1, la_.shape[0] - 1)
    north = 0.0 if r0 == r1 else math.atan2((lo_[r0, i[1]] - lo_[r1, i[1]]) * math.cos(math.radians(lat)), la_[r0, i[1]] - la_[r1, i[1]])

    def rot(d):
        if "uW" in d and "vW" in d:
            u, v = d["uW"], d["vW"]
            d["uW"], d["vW"] = u * math.cos(north) + v * math.sin(north), -u * math.sin(north) + v * math.cos(north)
    P = {}
    for g in gs:
        v = float(g.getRawData()[i])
        if math.isfinite(v) and abs(v) < 9e5:
            P.setdefault(float(str(g.getLevel())[:-2]), {})[str(g.getParameter())] = v
    for d_ in P.values():
        rot(d_)
    psfc = None
    sfc = {}
    try:
        av = edex.params("grid", model)
        l0 = next((l for l in edex.levels("grid", model, "P") if str(l) == "0.0SFC"), None) if "P" in av else None
        if l0:
            s = get(d, ("P", "GH"), [l0])
            for g in s:
                sfc[str(g.getParameter())] = float(g.getRawData()[i])
        psfc = sfc.get("P", 0) / 100 or None
        l2 = [l for l in edex.levels("grid", model, "T") if str(l) == "2.0FHAG"]
        l10 = [l for l in edex.levels("grid", model, "uW") if str(l) == "10.0FHAG"]
        if l2:
            for g in get(d, ("T", "RH", "DpT"), l2):
                sfc[str(g.getParameter())] = float(g.getRawData()[i])
        if l10:
            for g in get(d, ("uW", "vW"), l10):
                sfc[str(g.getParameter())] = float(g.getRawData()[i])
            rot(sfc)
    except Exception:
        edex.reset()

    def dew(T, rh):
        e = max(rh, 0.5) / 100 * 6.112 * math.exp(17.67 * T / (T + 243.5))
        return 243.5 * math.log(e / 6.112) / (17.67 - math.log(e / 6.112))
    out = []
    for p in sorted(P, reverse=True):
        q = P[p]
        if not {"T", "GH"} <= q.keys() or (psfc and p >= psfc):
            continue
        T = q["T"] - 273.15
        out.append({"p": p, "z": q["GH"], "t": T, "td": dew(T, q["RH"]) if "RH" in q else None,
                    "u": q["uW"] * 1.94384 if "uW" in q else None, "v": q["vW"] * 1.94384 if "vW" in q else None})
    if psfc and "T" in sfc and out:
        T = sfc["T"] - 273.15
        td = sfc["DpT"] - 273.15 if "DpT" in sfc else dew(T, sfc["RH"]) if "RH" in sfc else out[0]["td"]
        z0 = out[0]["z"] - 29.27 * (T + 273.15) * math.log(psfc / out[0]["p"])
        out.insert(0, {"p": psfc, "z": z0, "t": T, "td": min(td, T), "u": sfc["uW"] * 1.94384 if "uW" in sfc else out[0]["u"],
                       "v": sfc["vW"] * 1.94384 if "vW" in sfc else out[0]["v"]})
    if len(out) < 5:
        raise KeyError("not enough levels in this profile")
    valid = [t2 for t2 in ts if edex.ref_ms(t2) == ref]
    return {"title": f"{model} {lat:.2f},{lon:.2f}", "ref": ref, "fcst": fcst, "lat": float(np.asarray(la)[i]),
            "lon": float(np.asarray(lo)[i]), "levels": out, "fcsts": [edex.fcst_s(x) for x in valid]}


# ---------------------------------------------------------------- maps
MAPS = {  # name: (table, geometry column, attributes[, (filter column, value)])
    "world": ("world", "the_geom_0_064", ("name",)),
    "states": ("states", "the_geom_0_004", ("state", "name")),
    "county": ("county", "the_geom_0_004", ("countyname", "state", "cwa", "fips", "time_zone")),
    "cwa": ("cwa", "the_geom_0_004", ("wfo", "citystate")),
    "interstate": ("interstate", "the_geom_0_004", ("name",)),
    "ushwy": ("highway", "the_geom_0_004", ("hwy_symbol",), ("hwy_type", "U")),  # US highways from the road network
    "sthwy": ("highway", "the_geom_0_004", ("hwy_symbol",), ("hwy_type", "S")),  # state highways
    "lake": ("lake", "the_geom_0_004", ("name",)),
    "rfc": ("rfc", "the_geom_0_016", ("site_id",)),
    "artcc": ("artcc", "the_geom_0_016", ("artcc",)),
    "city": ("city", "the_geom", ("name", "st", "population", "warngenlev")),
}


def rings(g):
    if g is None or g.is_empty:
        return []
    r5 = lambda cs: [[round(c[0], 4), round(c[1], 4)] for c in cs]
    t = g.geom_type
    if t == "Polygon":
        return [r5(g.exterior.coords)] + [r5(i.coords) for i in g.interiors]
    if t in ("LineString", "LinearRing"):
        return [r5(g.coords)]
    if t == "Point":
        return [[[round(g.x, 4), round(g.y, 4)]]]
    return [x for s in g.geoms for x in rings(s)]


def map_file(name, cache):
    f = cache / f"map_{name}.json"
    if f.exists():
        return f
    table, geom, attrs, *flt = MAPS[name]
    if flt:  # only the rows whose filter column has the value, e.g. hwy_type U
        r = edex.request("maps", flt[0][1], params=attrs, table="mapdata." + table, geomField=geom, locationField=flt[0][0])
    else:
        r = edex.request("maps", params=attrs, table="mapdata." + table, geomField=geom)
    feats = []
    for x in edex.dal().getGeometryData(r, []):
        rs = rings(x.getGeometry())
        if not rs:
            continue
        feats.append({"r": rs, "p": {a: str(x.getString(a)) for a in attrs if a in x.getParameters()}})
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps(feats, separators=(",", ":")))
    tmp.replace(f)
    return f


def wfos(cache):
    """Forecast offices with a centre and width, from the CWA boundaries."""
    box_, city = {}, {}
    for f in json.loads(map_file("cwa", cache).read_text()):
        w = f["p"].get("wfo", "").strip()[-3:]
        if len(w) != 3 or not f["r"]:
            continue
        city[w] = f["p"].get("citystate", "").strip()
        box_.setdefault(w, []).extend(f["r"])
    out = []
    for w, rs in box_.items():
        xs, ys = [p[0] for r in rs for p in r], [p[1] for r in rs for p in r]
        if max(xs) - min(xs) > 180:           # Aleutians cross the date line
            xs = [x - 360 if x > 0 else x for x in xs]
        lon, lat = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
        km = max((max(xs) - min(xs)) * 111 * math.cos(math.radians(lat)), (max(ys) - min(ys)) * 111 / 0.62)
        out.append({"id": w, "name": city[w], "lon": round(lon if lon > -180 else lon + 360, 3), "lat": round(lat, 3), "km": round(min(4000, max(300, km * 1.5)))})
    return sorted(out, key=lambda x: x["id"])


def vwp(icao, hours=2.0, t=0):
    """VAD Wind Profile (product 48) for the last few volumes.

    EDEX stores the RPG's VAD table in the record's ProductVals map: one entry per
    altitude (hundreds of feet MSL) with direction, speed and RMS error.
    """
    from dynamicserialize import DynamicSerializationManager as D
    from dynamicserialize.dstypes.com.raytheon.uf.common.dataplugin.radar.request import GetRadarDataRecordRequest
    now = int(time.time() * 1000)
    if t:   # the profiles up to t (and a scan after it)
        now = min(now, t + 600e3)
    q = GetRadarDataRecordRequest()
    q.setRadarId(icao)
    q.setProductCode(48)
    q.setPrimaryElevationAngle(0.0)
    q.setTimeRange(edex.timerange(int(now - hours * 3600e3), int(now)))
    recs = edex.thrift().sendRequest(q).getData() or []
    dsm, out = D.DynamicSerializationManager(), []
    for rec in recs:
        parts = {h.getName(): h for h in rec.getHdf5Data()}
        if "ProductVals" not in parts:
            continue
        raw = np.asarray(parts["ProductVals"].retrieveDataObject()).astype(np.int8).tobytes()
        try:
            vals = dsm.deserializeBytes(raw).get("VAD_TYPE", {})
        except Exception:
            continue
        num = lambda v: float(v) if v not in (None, "") else None
        levels = []
        for k, v in vals.items():
            if not str(k).isdigit():
                continue
            levels.append({"h": int(k) * 100, "dir": num(v.get("VAD_DIR")), "spd": num(v.get("VAD_SPD")), "rms": num(v.get("VAD_RMS")),
                           "elev": num(v.get("VAD_ELEV")), "srng": num(v.get("VAD_SRNG"))})
        t = int(rec.getDataTime().getRefTime().getTime())
        out.append({"t": t, "levels": sorted((l for l in levels if l["dir"] is not None and l["spd"] is not None), key=lambda l: l["h"])})
    out.sort(key=lambda x: x["t"])
    return {"icao": icao, "lat": float(recs[-1].getLatitude()) if recs else None, "lon": float(recs[-1].getLongitude()) if recs else None, "times": out}


def sti(icao, hours=1.5):
    """Storm Tracking Information (product 58) for recent volumes.

    EDEX keeps the RPG's storm table in ProductVals["STI_TYPE"]: per storm ID the current
    position (azimuth deg, range nm from the radar), motion (direction it comes FROM, kt),
    forecast positions at 15/30/45/60 min and the forecast error (nm). Values may be "NO DATA".
    """
    from dynamicserialize import DynamicSerializationManager as D
    from dynamicserialize.dstypes.com.raytheon.uf.common.dataplugin.radar.request import GetRadarDataRecordRequest
    now = int(time.time() * 1000)
    q = GetRadarDataRecordRequest()
    q.setRadarId(icao)
    q.setProductCode(58)
    q.setPrimaryElevationAngle(0.0)
    q.setTimeRange(edex.timerange(now - int(hours * 3600e3), now))
    recs = edex.thrift().sendRequest(q).getData() or []
    dsm, vols = D.DynamicSerializationManager(), []

    def num(v):
        try:
            return float(v)
        except (TypeError, ValueError):
            return None
    for rec in recs:
        parts = {h.getName(): h for h in rec.getHdf5Data()}
        if "ProductVals" not in parts:
            continue
        raw = np.asarray(parts["ProductVals"].retrieveDataObject()).astype(np.int8).tobytes()
        try:
            table = dsm.deserializeBytes(raw).get("STI_TYPE", {}) or {}
        except Exception:
            continue
        storms = []
        for sid, v in table.items():
            az, rng = num(v.get("STI_AZIMUTH_DIRECTION")), num(v.get("STI_AZIMUTH_RANGE"))
            if az is None or rng is None:
                continue
            fc = []
            for m in (15, 30, 45, 60):
                a, r = num(v.get(f"STI_FORECAST_{m}_DIRECTION")), num(v.get(f"STI_FORECAST_{m}_RANGE"))
                if a is not None and r is not None:
                    fc.append([m, a, r])
            storms.append({"id": str(sid), "az": az, "rng": rng, "dir": num(v.get("STI_MOVEMENT_DIRECTION")),
                           "spd": num(v.get("STI_MOVEMENT_SPEED")), "fc": fc,
                           "err": num(v.get("STI_ERROR_FCST")), "errMean": num(v.get("STI_ERROR_MEAN"))})
        vols.append({"t": int(rec.getDataTime().getRefTime().getTime()), "storms": sorted(storms, key=lambda s: s["id"])})
    vols.sort(key=lambda x: x["t"])
    lat = float(recs[-1].getLatitude()) if recs else None
    lon = float(recs[-1].getLongitude()) if recs else None
    return {"icao": icao, "lat": lat, "lon": lon, "vols": vols}
