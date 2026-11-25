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
    import derive, edex
    out = HERE / "cache" / "warnings.json"
    out.parent.mkdir(exist_ok=True)
    while True:
        try:
            derive.refresh_warnings(lambda: save(derive, out))
            save(derive, out)
        except Exception as e:
            edex.reset()
            print("hazard refresh failed:", str(e)[:120], flush=True)
        time.sleep(60)


def save(derive, out):
    tmp = out.with_suffix(".tmp")
    tmp.write_text(json.dumps({**derive.warnings(), "time": int(time.time() * 1000)}))
    tmp.replace(out)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8765"))
    (HERE / "cache" / "warnings.json").unlink(missing_ok=True)
    p = mp.get_context("spawn").Process(target=hazards, daemon=True)
    p.start()
    # Bound to this machine only: the gateway has no authentication.
    uvicorn.run("main:app", host=os.environ.get("BIND", "127.0.0.1"), port=port, workers=int(os.environ.get("WORKERS", "4")), app_dir=str(HERE))
