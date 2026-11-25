# Web CAVE

A browser version of the AWIPS CAVE D2D perspective. All UI runs in the browser (WebGL2); a small read-only Python
gateway translates EDEX's Thrift protocol into JSON and compact binary.

Not operational, and not affiliated with NOAA, NWS or NSF Unidata. Use weather.gov for official warnings.

## Run

    ./start.sh            # then open http://localhost:8765

Needs Python 3.11+ and Node 20+. Development: run `.venv/bin/python server/run.py` and `npm --prefix web run dev`
(http://localhost:5199). Tests: `npm --prefix web test`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `EDEX_HOST` | `edex-cloud.unidata.ucar.edu` | EDEX server to use |
| `PORT` / `BIND` | `8765` / `127.0.0.1` | Listen address. There is no login, so do not expose it as is |
| `WORKERS` | `4` | Gateway processes |
| `CACHE_MB` | `1500` | Disk cache for decoded frames (`server/cache`) |

## Layout

| Path | Contents |
| --- | --- |
| `server/run.py` | Launcher: gateway workers plus the hazards process |
| `server/edex.py` | python-awips wrapper: gzip, timeouts, caching, CRS parsing |
| `server/derive.py` | Radar records, obs, hazards, soundings, map geometry |
| `server/main.py` | HTTP API |
| `web/src/proj.ts`, `geom.ts`, `gl.ts` | Projections, meshes and contours, WebGL |
| `web/src/resources.ts`, `style.ts` | Products and their style rules |
| `web/src/display.ts` | Map pane: panels, loop, time matching, legends, input |
| `web/src/thermo.ts`, `sounding.ts` | Sounding analysis and NSHARP-style window |
| `web/src/warngen.ts` | Practice WarnGen. Text only; nothing can be transmitted |

## EDEX behaviour worth knowing (checked 2026-11-25)

- python-awips does not request gzip, but EDEX supports it. The gateway does: a full MRMS grid drops from 98 MB to 2 MB.
- Lambert and polar model winds are grid-relative. They are rotated to true north here.
- The data access API's radar geometry has no usable azimuths, so radar uses `GetRadarDataRecordRequest`.
- A `Point` envelope on grids returns nothing. Model soundings use a small box and pick the nearest cell.
- NAM12 and NAM40 stopped updating on 2026-11-03. Data over 36 hours old is labelled `[OLD DATA]`.
- Failing inside the public server: 0.5 km GOES CONUS channel 2, MRMS 0.5 km grids, shear and helicity fields for most
  models (missing `gridslice` module), and `radar_spatial`. Radar sites come from `server/nexrad_sites.json` (Iowa
  Environmental Mesonet).

Colormaps come from NSF Unidata AWIPS (MIT); see `THIRD_PARTY_LICENSE_AWIPS.txt`.
