"""Text products: EDEX's text database (by AFOS ID), and optionally the NWS public API for WFO products.

EDEX keeps text in its text database (what CAVE's Text Workstation reads), reached with a
TextDBRequest. On Unidata's server that holds the national centres' products (SPC, WPC, NHC,
CPC, AWC, SDM) but not local WFO products. Those can come from api.weather.gov instead, which
the user approved as an opt-in source (off by default in the browser; NWS_API=0 turns it off here).
"""
import datetime as dt, json, os, re, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from dynamicserialize.dstypes.com.raytheon.uf.common.dataplugin.text.dbsrv.TextDBRequest import TextDBRequest
from dynamicserialize.dstypes.com.raytheon.uf.common.message.Message import Message
from dynamicserialize.dstypes.com.raytheon.uf.common.message.Header import Header
from dynamicserialize.dstypes.com.raytheon.uf.common.message.Property import Property
import edex

AFOS = re.compile(r"^[A-Z0-9]{4,9}$")
WMO = re.compile(r"^([A-Z]{4}\d{2})\s+([A-Z]{4})\s+(\d{2})(\d{2})(\d{2})(?:\s+([A-Z]{3}))?\s*$", re.M)


def _n(prefix, k=5):
    return [f"{prefix}{i}" for i in range(1, k + 1)]


# The national products this EDEX carries, grouped as a browser tree. Each entry: (key, name, AFOS IDs);
# entries with several IDs (numbered watches, storm advisories) list every ID's latest products together.
CATALOG = [
    ("Storm Prediction Center", [
        ("SWOMCD", "Mesoscale Discussions", ["SWOMCD"]),
        ("SEL", "Watches", [f"SEL{i}" for i in range(10)]),
        ("WWP", "Watch probabilities", [f"WWP{i}" for i in range(10)]),
        ("SAW", "Aviation watch notifications", [f"SAW{i}" for i in range(10)]),
        ("SWODY1", "Day 1 Convective Outlook", ["SWODY1"]),
        ("SWODY2", "Day 2 Convective Outlook", ["SWODY2"]),
        ("SWODY3", "Day 3 Convective Outlook", ["SWODY3"]),
        ("SWOD48", "Day 4-8 Convective Outlook", ["SWOD48"]),
        ("PTSDY1", "Day 1 outlook points", ["PTSDY1"]),
        ("PFWFD1", "Day 1 Fire Weather Outlook points", ["PFWFD1"]),
        ("PFWF38", "Day 3-8 Fire Weather Outlook points", ["PFWF38"]),
    ]),
    ("Weather Prediction Center", [
        ("FFGMPD", "Mesoscale Precipitation Discussions", ["FFGMPD"]),
        ("PMDSPD", "Short Range Forecast Discussion", ["PMDSPD"]),
        ("PMDEPD", "Extended Forecast Discussion", ["PMDEPD"]),
        ("QPFERD", "Excessive Rainfall Discussion", ["QPFERD"]),
        ("QPFHSD", "Heavy Snow and Icing Discussion", ["QPFHSD"]),
        ("SCCNS", "Storm Summaries", _n("SCCNS", 5)),
        ("PMDAK", "Alaska Extended Discussion", ["PMDAK"]),
        ("PMDHI", "Hawaii Extended Discussion", ["PMDHI"]),
        ("PMDCA", "Tropical Discussion (International Desks)", ["PMDCA"]),
        ("PMDSA", "South America Discussion", ["PMDSA"]),
    ]),
    ("National Hurricane Center", [
        ("TWOAT", "Atlantic Tropical Weather Outlook", ["TWOAT"]),
        ("TWOEP", "East Pacific Tropical Weather Outlook", ["TWOEP"]),
        ("TWOCP", "Central Pacific Tropical Weather Outlook", ["TWOCP"]),
        ("TWDAT", "Atlantic Tropical Weather Discussion", ["TWDAT"]),
        ("TWDEP", "East Pacific Tropical Weather Discussion", ["TWDEP"]),
        ("TCPAT", "Atlantic public advisories", _n("TCPAT")),
        ("TCDAT", "Atlantic forecast discussions", _n("TCDAT")),
        ("TCMAT", "Atlantic forecast/advisories", _n("TCMAT")),
        ("TCPEP", "East Pacific public advisories", _n("TCPEP")),
        ("TCDEP", "East Pacific forecast discussions", _n("TCDEP")),
        ("TCMEP", "East Pacific forecast/advisories", _n("TCMEP")),
    ]),
    ("Climate Prediction Center", [
        ("PMDTHR", "US Hazards Outlook", ["PMDTHR"]),
        ("PMDMRD", "6-10 and 8-14 Day Outlook Discussion", ["PMDMRD"]),
        ("PMD30D", "Monthly Outlook Discussion", ["PMD30D"]),
        ("PMD90D", "Seasonal Outlook Discussion", ["PMD90D"]),
        ("PMDHCO", "Hawaii Seasonal Discussion", ["PMDHCO"]),
    ]),
    ("Aviation Weather Center", [
        ("SIGC", "Convective SIGMETs, central", ["SIGC"]),
        ("SIGE", "Convective SIGMETs, east", ["SIGE"]),
        ("SIGW", "Convective SIGMETs, west", ["SIGW"]),
    ]),
    ("NCEP Central Operations", [
        ("ADASDM", "Senior Duty Meteorologist notices", ["ADASDM"]),
        ("PNSWSH", "NWS service change notices", ["PNSWSH"]),
    ]),
]
ENTRIES = {k: ids for _, items in CATALOG for k, _, ids in items}


def catalog():
    return [{"group": g, "items": [{"key": k, "name": n, "ids": ids} for k, n, ids in items]} for g, items in CATALOG]


def _ask(cmd):
    """Every version EDEX holds for an AFOS command (newest first), as raw product text."""
    h = Header()
    h.setProperties([Property("VIEW", "text"), Property("OP", "GET"), Property("SUBOP", "PROD"), Property("AFOSCMD", cmd)])
    m = Message()
    m.setHeader(h)
    r = TextDBRequest()
    r.setMessage(m)
    try:
        out = edex.thrift().sendRequest(r)
    except Exception:
        edex.reset()
        out = edex.thrift().sendRequest(r)
    hd = out.getHeader() if out else None
    return [p.getValue() for p in (hd.getProperties() or []) if p.getName() == "STDOUT" and p.getValue()] if hd else []


def issued(text, now=None):
    """Issue time (ms) from the WMO heading's ddhhmm: the latest such time not after now (plus an hour of slack)."""
    m = WMO.search(text[:300])
    if not m:
        return None
    d, hh, mm = int(m.group(3)), int(m.group(4)), int(m.group(5))
    now = now or dt.datetime.now(dt.UTC)
    y, mo = now.year, now.month
    for _ in range(3):
        try:
            t = dt.datetime(y, mo, d, hh, mm, tzinfo=dt.UTC)
            if t <= now + dt.timedelta(hours=1):
                return int(t.timestamp() * 1000)
        except ValueError:
            pass
        y, mo = (y, mo - 1) if mo > 1 else (y - 1, 12)
    return None


def _product(text, afos):
    text = text.replace("\x1e", "").replace("\r", "").strip("\x01\x03\n ")
    m = WMO.search(text[:300])
    return {"afos": afos, "wmo": m.group(1) if m else "", "office": m.group(2) if m else "", "issued": issued(text), "text": text}


def edex_products(key, n=20):
    """Versions of a catalog entry or a typed AFOS ID, newest first."""
    key = key.strip().upper()
    ids = ENTRIES.get(key)
    if ids is None:
        if not AFOS.match(key):
            raise KeyError("an AFOS ID is 4 to 9 letters and digits, like SWOMCD or OUNAFDOUN")
        ids = [key]
    with ThreadPoolExecutor(min(4, len(ids))) as ex:
        got = list(ex.map(lambda a: [_product(t, a) for t in _ask("ALL:" + a)], ids))
    out = [p for ps in got for p in ps]
    seen, uniq = set(), []
    for p in sorted(out, key=lambda p: p["issued"] or 0, reverse=True):
        sig = (p["afos"], p["issued"], p["text"][:200])
        if sig not in seen:
            seen.add(sig)
            uniq.append(p)
    return uniq[:n]


# ---------------------------------------------------------------- NWS public API (opt-in)
NWS = "https://api.weather.gov"
UA = {"User-Agent": "web-cave-gateway (AWIPS-style viewer)", "Accept": "application/ld+json"}
TYPE = re.compile(r"^[A-Z0-9]{3}$")
OFFICE = re.compile(r"^[A-Z]{3,4}$")
UUID = re.compile(r"^[0-9a-f-]{36}$")
# WFO product types offered in the browser (any 3-character type can still be asked for).
WFO_TYPES = [("AFD", "Area Forecast Discussion"), ("HWO", "Hazardous Weather Outlook"), ("SPS", "Special Weather Statement"),
             ("LSR", "Local Storm Report"), ("PNS", "Public Information Statement"), ("NOW", "Short Term Forecast"),
             ("ZFP", "Zone Forecast Product"), ("RWR", "Regional Weather Roundup"), ("RTP", "Max/Min Temperature and Precip"),
             ("CLI", "Daily Climate Report"), ("FWF", "Fire Weather Forecast"), ("TOR", "Tornado Warning"),
             ("SVR", "Severe Thunderstorm Warning"), ("SVS", "Severe Weather Statement"), ("FFW", "Flash Flood Warning"),
             ("FFS", "Flash Flood Statement"), ("FLW", "Flood Warning"), ("WSW", "Winter Weather Message"),
             ("NPW", "Non-Precipitation Warning"), ("CFW", "Coastal Flood Message"), ("FFA", "Flood Watch")]


def nws_enabled():
    return os.environ.get("NWS_API", "1") != "0"


def _nws(path):
    if not nws_enabled():
        raise PermissionError("the NWS API source is turned off on this gateway (NWS_API=0)")
    with urllib.request.urlopen(urllib.request.Request(NWS + path, headers=UA), timeout=20) as r:
        return json.loads(r.read())


def _ms(iso):
    return int(dt.datetime.fromisoformat(iso).timestamp() * 1000) if iso else None


def nws_list(ptype, office, n=30):
    ptype, office = ptype.upper(), office.upper()
    if not TYPE.match(ptype) or not OFFICE.match(office):
        raise KeyError("product type is 3 characters and office 3 or 4 letters")
    office = office[1:] if len(office) == 4 and office[0] in "KP" else office
    g = _nws(f"/products/types/{ptype}/locations/{urllib.parse.quote(office)}").get("@graph", [])
    return [{"id": p["id"], "issued": _ms(p.get("issuanceTime")), "office": p.get("issuingOffice", ""), "wmo": p.get("wmoCollectiveId", ""),
             "name": p.get("productName", "")} for p in g[:n]]


def nws_product(pid):
    if not UUID.match(pid):
        raise KeyError("not an NWS product id")
    p = _nws(f"/products/{pid}")
    return {"id": pid, "issued": _ms(p.get("issuanceTime")), "office": p.get("issuingOffice", ""), "wmo": p.get("wmoCollectiveId", ""),
            "afos": p.get("productCode", ""), "text": re.sub(r"^000\s*\n", "", (p.get("productText") or "").replace("\r", "").strip())}


def nws_offices(ptype):
    ptype = ptype.upper()
    if not TYPE.match(ptype):
        raise KeyError("product type is 3 characters")
    d = _nws(f"/products/types/{ptype}/locations").get("locations", {})
    return sorted([[k, v or k] for k, v in d.items()], key=lambda x: x[0])
