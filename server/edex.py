"""Thin, thread-safe wrapper over python-awips.

ThriftClient keeps one HTTP connection, so every worker thread owns its own
client. Slow metadata calls go through a small TTL cache with per-key locks, so
several panes asking for the same thing cause only one EDEX request.
"""
import contextlib, contextvars, gzip, hashlib, http.client, os, re, threading, time, datetime as dt
from concurrent.futures import ThreadPoolExecutor
from awips import ThriftClient
from awips.dataaccess import ThriftClientRouter
from dynamicserialize.dstypes.com.raytheon.uf.common.dataaccess.impl import DefaultDataRequest
from dynamicserialize.dstypes.com.raytheon.uf.common.dataplugin.level import Level
from dynamicserialize.dstypes.com.raytheon.uf.common.time import TimeRange

import config

# The EDEX server for the current request: the gateway default, or the one a browser picked when
# several are enabled (set per request by main.py's middleware; worker threads inherit it, below).
DEFAULT = config.S.default_host
_cur = contextvars.ContextVar("edex_host", default=None)
_local = threading.local()


def host():
    return _cur.get() or DEFAULT


def __getattr__(name):
    if name == "HOST":   # edex.HOST still reads as the current request's server
        return host()
    raise AttributeError(name)


@contextlib.contextmanager
def using(h):
    """Run a block against EDEX server h (None: the default)."""
    tok = _cur.set(h)
    try:
        yield
    finally:
        _cur.reset(tok)


def tag(h=None):
    """A short file-name-safe tag for a server: empty for the default, so single-server files keep their names."""
    h = h or host()
    return "" if h == DEFAULT else "-" + hashlib.sha1(h.encode()).hexdigest()[:10]


def _addr(h):
    """python-awips takes "host" (port 9581) or "host:port/services" for another port."""
    return f"{h}/services" if ":" in h else h


# Threads started for one request work for that request's server: pass the caller's context along.
_submit = ThreadPoolExecutor.submit


def _submit_ctx(self, fn, /, *args, **kwargs):
    return _submit(self, contextvars.copy_context().run, fn, *args, **kwargs)


ThreadPoolExecutor.submit = _submit_ctx


def _send(self, request, uri="/thrift"):
    """ThriftClient.sendRequest with gzip and a timeout.

    python-awips never asks for compression although EDEX supports it. A full
    MRMS grid is 98 MB raw and about 2 MB compressed.
    """
    dsm = self._ThriftClient__dsm
    body = dsm.serializeObject(request)
    old = self._ThriftClient__httpConn
    conn = http.client.HTTPConnection(old.host, old.port, timeout=90)
    try:
        conn.request("POST", self._ThriftClient__uri + uri, body, {"Accept-Encoding": "gzip"})
        r = conn.getresponse()
        if r.status != 200:
            raise ThriftClient.ThriftRequestException(f"EDEX returned HTTP {r.status}")
        data = r.read()
        if r.getheader("Content-Encoding") == "gzip":
            data = gzip.decompress(data)
    finally:
        conn.close()
    out = dsm.deserializeBytes(data)
    if hasattr(out, "getException"):
        raise ThriftClient.ThriftRequestException(out.getException())
    return out


ThriftClient.ThriftClient.sendRequest = _send


def _conns():
    if not hasattr(_local, "c"):
        _local.c = {}
    return _local.c


def dal():
    c, h = _conns(), host()
    if ("router", h) not in c:
        r = ThriftClientRouter.ThriftClientRouter(_addr(h))
        r.setLazyLoadGridLatLon(True)
        c[("router", h)] = r
    return c[("router", h)]


def thrift():
    c, h = _conns(), host()
    if ("client", h) not in c:
        c[("client", h)] = ThriftClient.ThriftClient(_addr(h))
    return c[("client", h)]


def reset():
    """Drop this thread's connections to the current server, so a dead socket is not reused."""
    c, h = _conns(), host()
    for a in ("router", "client"):
        c.pop((a, h), None)


class Cache:
    def __init__(self):
        self.d, self.locks, self.g = {}, {}, threading.Lock()

    def get(self, key, ttl, fn):
        key = (host(), key)   # every entry belongs to one EDEX server
        with self.g:
            lock = self.locks.setdefault(key, threading.Lock())
        with lock:
            hit = self.d.get(key)
            if hit and time.time() - hit[0] < ttl:
                return hit[1]
            try:
                v = fn()
            except Exception:
                reset()
                raise
            self.d[key] = (time.time(), v)
            if len(self.d) > 1500:
                with self.g:
                    for k in sorted(self.d, key=lambda k: self.d[k][0])[:500]:
                        self.d.pop(k, None)
                        self.locks.pop(k, None)
            return v


cache = Cache()


def request(datatype, loc=None, params=(), levels=(), env=None, **ids):
    r = dal().newDataRequest(datatype)
    if loc:
        r.setLocationNames(loc)
    if params:
        r.setParameters(*params)
    if levels:
        r.setLevels(*levels)
    if env is not None:
        r.setEnvelope(env)
    for k, v in ids.items():
        r.addIdentifier(k, v)
    return r


def locations(datatype):
    return cache.get(("loc", datatype), 3600, lambda: sorted(
        str(x) for x in dal().getAvailableLocationNames(request(datatype))))


def params(datatype, loc):
    return cache.get(("par", datatype, loc), 900, lambda: sorted(
        str(x) for x in dal().getAvailableParameters(request(datatype, loc))))


def levels(datatype, loc, param):
    return cache.get(("lev", datatype, loc, param), 300, lambda: list(
        dal().getAvailableLevels(request(datatype, loc, (param,)))))


def level(datatype, loc, param, name):
    for l in levels(datatype, loc, param):
        if str(l) == name:
            return l
    raise KeyError(f"level {name} not available for {loc}/{param}")


def times(datatype, loc, param, lev=None):
    def go():
        lv = (level(datatype, loc, param, lev),) if lev else ()
        return sorted(dal().getAvailableTimes(request(datatype, loc, (param,), lv), False),
                      key=lambda t: (ref_ms(t), fcst_s(t)))
    return cache.get(("t", datatype, loc, param, lev), 45, go)


def ref_ms(t):
    return int(t.getRefTime().getTime())


def fcst_s(t):
    return int(t.getFcstTime() or 0)


def find_time(ts, ref, fcst=0):
    for t in ts:
        if ref_ms(t) == ref and fcst_s(t) == fcst:
            return t
    raise KeyError("time is no longer available on EDEX")


def utc(ms):
    return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).replace(tzinfo=None)


def timerange(a_ms, b_ms):
    return TimeRange(utc(a_ms), utc(b_ms))


def parse_wkt(w):
    """CRS WKT -> {name, params} for the browser's projection code."""
    m = re.search(r'PROJECTION\["([^"]+)"', w)
    p = {k.lower(): float(v) for k, v in re.findall(r'PARAMETER\["([^"]+)",\s*(-?[\d.]+(?:[eE][-+]?\d+)?)\]', w)}
    sph = re.search(r'SPHEROID\["[^"]*",\s*([\d.]+),\s*([\d.]+)', w)
    return {"name": m.group(1) if m else "LatLon", "params": p,
            "a": float(sph.group(1)) if sph else 6371229.0,
            "rf": float(sph.group(2)) if sph else 0.0}


def grid_geometry(g):
    q = g._PyGridData__latLonDelegate._request
    e = q.getEnvelope()
    return {"crs": parse_wkt(q.getCrsWkt()), "nx": int(q.getNx()), "ny": int(q.getNy()),
            "extent": [float(e.getMinX()), float(e.getMinY()), float(e.getMaxX()), float(e.getMaxY())]}
