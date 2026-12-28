"""Launcher: several gateway workers plus one hazards process.

EDEX responses are decoded in pure Python, which holds the GIL for seconds at a
time. Separate processes keep light requests (times, maps) responsive.
Frames are shared between workers through the disk cache.
"""
import json, multiprocessing as mp, os, sys, time
from pathlib import Path
import uvicorn

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))


def hazards():
    """Keep each EDEX server's active hazards in cache/warnings[-tag].json: the default always, others while used."""
    import derive, edex
    cache = HERE / "cache"
    cache.mkdir(exist_ok=True)
    while True:
        hosts = [edex.DEFAULT]
        for f in (cache / "active").glob("*.host") if (cache / "active").exists() else []:
            if time.time() - f.stat().st_mtime < 1800:   # a browser used it in the last 30 minutes
                hosts.append(f.read_text().strip())
            else:
                f.unlink(missing_ok=True)
        for h in dict.fromkeys(hosts):
            with edex.using(h):
                out = cache / f"warnings{edex.tag()}.json"
                try:
                    derive.refresh_warnings(lambda: save(derive, out))
                    save(derive, out)
                except Exception as e:
                    edex.reset()
                    print(f"hazard refresh failed ({h}):", str(e)[:120], flush=True)
        time.sleep(60)


def save(derive, out):
    tmp = out.with_suffix(".tmp")
    tmp.write_text(json.dumps({**derive.warnings(), "time": int(time.time() * 1000)}))
    tmp.replace(out)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8765"))
    for f in (HERE / "cache").glob("warnings*.json"):
        f.unlink(missing_ok=True)
    p = mp.get_context("spawn").Process(target=hazards, daemon=True)
    p.start()
    # Bound to this machine only: the gateway has no authentication.
    uvicorn.run("main:app", host=os.environ.get("BIND", "127.0.0.1"), port=port, workers=int(os.environ.get("WORKERS", "4")), app_dir=str(HERE))
