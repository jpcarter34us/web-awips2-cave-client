"""SPC and WPC products that EDEX does not carry, from NOAA's public services.

The user approved these feeds (SPC outlooks and mesoscale discussions, WPC coded
surface fronts). Everything else still comes from EDEX. Read-only, cached briefly.
"""
import datetime as dt, json, re, urllib.request
import edex

UA = {"User-Agent": "web-cave-gateway"}
SPC = "https://www.spc.noaa.gov/products/outlook/day{day}otlk_{kind}.lyr.geojson"
MD = ("https://mapservices.weather.noaa.gov/vector/rest/services/outlooks/spc_mesoscale_discussion/"
      "MapServer/0/query?where=1%3D1&outFields=name,folderpath,popupinfo,idp_filedate&f=geojson")
CODSUS = "https://www.wpc.ncep.noaa.gov/discussions/codsus_hr"
KINDS = {1: {"cat", "torn", "wind", "hail", "sigtorn", "sigwind", "sighail"},
         2: {"cat", "torn", "wind", "hail", "prob", "sigprob"}, 3: {"cat", "prob", "sigprob"}}


def fetch(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=20) as r:
        return r.read()


def rings(geom):
    """GeoJSON (Multi)Polygon or GeometryCollection -> list of outer and inner rings."""
    if not geom:
        return []
    t = geom.get("type")
    if t == "GeometryCollection":
        return [r for g in geom.get("geometries", []) for r in rings(g)]
    polys = [geom["coordinates"]] if t == "Polygon" else geom["coordinates"] if t == "MultiPolygon" else []
    return [[[round(x, 3), round(y, 3)] for x, y, *_ in ring] for p in polys for ring in p]


def iso_ms(s):
    try:
        return int(dt.datetime.fromisoformat(s).timestamp() * 1000)
    except (TypeError, ValueError):
        return 0


def spc_outlook(day, kind):
    if kind not in KINDS.get(day, ()):
        raise KeyError(f"SPC has no day {day} {kind} outlook")

    def go():
        d = json.loads(fetch(SPC.format(day=day, kind=kind)))
        feats, meta = [], {}
        for f in d.get("features", []):
            p = f.get("properties", {})
            meta = meta or {"issue": iso_ms(p.get("ISSUE_ISO")), "valid": iso_ms(p.get("VALID_ISO")),
                            "expire": iso_ms(p.get("EXPIRE_ISO")), "forecaster": p.get("FORECASTER", "")}
            r = rings(f.get("geometry"))
            if r:
                feats.append({"label": p.get("LABEL", ""), "label2": p.get("LABEL2", ""), "stroke": p.get("stroke", "#ffffff"),
                              "fill": p.get("fill", "#888888"), "rings": r})
        return {**meta, "day": day, "kind": kind, "features": feats}
    return edex.cache.get(("spc", day, kind), 300, go)


def spc_md():
    def go():
        d = json.loads(fetch(MD))
        out = []
        for f in d.get("features", []):
            p = f.get("properties", {})
            r = rings(f.get("geometry"))
            if r:
                link = re.search(r'href="([^"]+)"', p.get("popupinfo") or "")
                out.append({"name": p.get("name", "MD"), "info": re.sub(r"<[^>]+>", " ", p.get("folderpath") or "").strip(),
                            "link": link.group(1) if link else "", "rings": r})
        return {"items": out}
    return edex.cache.get(("spcmd",), 180, go)


FRONTS = {"COLD", "WARM", "STNRY", "OCFNT", "TROF", "DRYLINE", "SQLN"}


def _pos(s):
    """Coded position: 7 digits are tenths (4580714 = 45.8N 71.4W), shorter ones whole degrees."""
    if len(s) >= 7:
        lat, lon = int(s[:3]) / 10, int(s[3:]) / 10
    else:
        lat, lon = int(s[:2]), int(s[2:])
    return [round(-lon if lon <= 180 else 360 - lon, 2), lat]


def parse_codsus(text, now=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    valid, out, cur = 0, {"highs": [], "lows": [], "fronts": []}, None
    toks = text.split()
    for i, t in enumerate(toks):
        if t == "VALID" and i + 1 < len(toks):
            m = re.match(r"(\d\d)(\d\d)(\d\d)Z", toks[i + 1])   # MMDDHHZ
            if m:
                mon, day, hr = (int(x) for x in m.groups())
                yr = now.year - (1 if mon > now.month + 1 else 0)   # December bulletin read in January
                valid = int(dt.datetime(yr, mon, day, hr, tzinfo=dt.timezone.utc).timestamp() * 1000)
            cur = None
        elif t in ("HIGHS", "LOWS"):
            cur = [t, []]
            out["highs" if t == "HIGHS" else "lows"].append(cur[1])
        elif t in FRONTS:
            cur = [t, []]
            out["fronts"].append({"type": t, "pts": cur[1]})
        elif cur and t.isdigit():
            cur[1].append(t)
        elif t.startswith("$$"):
            break
        else:
            cur = None if not t.isdigit() else cur
    centers = lambda groups: [{"p": int(g[k]), "lon": _pos(g[k + 1])[0], "lat": _pos(g[k + 1])[1]}
                              for g in groups for k in range(0, len(g) - 1, 2)]
    out["highs"], out["lows"] = centers(out["highs"]), centers(out["lows"])
    out["fronts"] = [{"type": f["type"], "pts": [_pos(s) for s in f["pts"]]} for f in out["fronts"] if len(f["pts"]) > 1]
    return {"valid": valid, **out}


def wpc_fronts():
    return edex.cache.get(("wpcfronts",), 600, lambda: parse_codsus(fetch(CODSUS).decode("latin-1")))
