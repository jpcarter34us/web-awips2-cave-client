"""Gateway settings: webcave.conf (key=value lines) with environment variable overrides.

The file is the repository's webcave.conf, or the path in WEBCAVE_CONF. An environment variable
named like the key in upper case (ENABLE_MULTIPLE_EDEX_ENDPOINTS, EDEX_HOST, ...) wins over the file.

Several EDEX servers: with enable_multiple_edex_endpoints=yes, each browser picks one of the servers
listed here (a cookie remembers it). Off (the default), everything uses edex_host, as before.
"""
import os, re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOSTPORT = re.compile(r"^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::(\d{1,5}))?$")


def parse(text):
    """key=value lines; # starts a comment; later keys win."""
    out = {}
    for line in text.splitlines():
        line = line.split("#", 1)[0].strip()
        if "=" in line:
            k, v = line.split("=", 1)
            out[k.strip().lower()] = v.strip()
    return out


def truthy(v):
    return str(v).strip().lower() in ("1", "yes", "true", "on", "y")


def valid_host(h):
    """A host name or address with an optional port, nothing else (no paths, users or schemes)."""
    m = HOSTPORT.match(h or "")
    return bool(m) and (not m.group(1) or 0 < int(m.group(1)) < 65536)


class Settings:
    def __init__(self, text="", env=None):
        env = os.environ if env is None else env
        self.file = parse(text)
        self.env = env
        self.default_host = self.get("edex_host", "edex-cloud.unidata.ucar.edu")
        self.multi = truthy(self.get("enable_multiple_edex_endpoints", "no"))
        self.custom = self.multi and truthy(self.get("allow_custom_edex", "no"))
        self.servers = self._servers()

    def get(self, key, default=None):
        v = self.env.get(key.upper())
        return v if v not in (None, "") else self.file.get(key, default)

    def _servers(self):
        """[{id, label, host}], the default server first. Only meaningful when multi is on."""
        out = [{"id": "default", "label": self.get("edex_label", self.default_host), "host": self.default_host}]
        items = [(k[len("edex_server."):], v) for k, v in self.file.items() if k.startswith("edex_server.")]
        # EDEX_SERVERS="Label|host; Label 2|host2:9581" adds servers from the environment (e.g. Docker).
        for i, part in enumerate(p for p in (self.env.get("EDEX_SERVERS") or "").split(";") if p.strip()):
            items.append((f"env{i + 1}", part.strip()))
        for sid, v in items:
            label, _, host = v.rpartition("|")
            label, host, sid = (label or host).strip(), host.strip(), re.sub(r"[^a-z0-9_-]", "", sid.lower())
            if not sid or not valid_host(host):
                print(f"webcave.conf: ignoring EDEX server {sid or '?'} ({host!r} is not a host[:port])", flush=True)
                continue
            if any(s["host"] == host or s["id"] == sid for s in out):
                continue
            out.append({"id": sid, "label": label, "host": host})
        return out

    def resolve(self, choice):
        """The EDEX host a browser's choice names, or None for the default (unknown choices also get the default)."""
        if not self.multi or not choice:
            return None
        for s in self.servers:
            if s["id"] == choice:
                return s["host"]
        if self.custom and choice.startswith("host:") and valid_host(choice[5:]):
            return choice[5:]
        return None

    def describe(self, host):
        s = next((s for s in self.servers if s["host"] == host), None)
        return s or {"id": "host:" + host, "label": host, "host": host, "custom": True}


def load():
    path = Path(os.environ.get("WEBCAVE_CONF") or ROOT / "webcave.conf")
    try:
        text = path.read_text()
    except OSError:
        text = ""
    return Settings(text)


S = load()
