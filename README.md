# Web CAVE

A browser version of the AWIPS CAVE D2D perspective. All UI runs in the browser (WebGL2); a small read-only Python
gateway translates EDEX's Thrift protocol into JSON and compact binary.

Not operational, and not affiliated with NOAA, NWS or NSF Unidata. Use weather.gov for official warnings.

## Run

    ./start.sh            # then open http://localhost:8765

Needs Python 3.11+ and Node 20+. Development: run `.venv/bin/python server/run.py` and `npm --prefix web run dev`
(http://localhost:5199). Tests: `npm --prefix web test` and `.venv/bin/python -m unittest server/test_level2.py`. For the 3D Radar perspective, start the gateway with `RADAR3D=1`.

### Docker

    docker compose up -d --build      # then open http://localhost:8765
    docker compose logs -f
    docker compose down               # add -v to drop the frame cache too

Settings go in `.env` (see `.env.example`): `EDEX_HOST`, `WEB_CAVE_BIND`, `WEB_CAVE_PORT`, `WORKERS`, `CACHE_MB`, `MEM_LIMIT`, and `RADAR3D` with its `RADAR3D_*` options. The
container runs as a non-root user with a read-only filesystem and is published on this machine only
unless `WEB_CAVE_BIND=0.0.0.0` is set. It has no login or HTTPS, so open it only on a network you trust.

Ubuntu 18.04 (or any docker-compose v1 host): use `legacy/ubuntu-18.04`, see its README.

| Variable | Default | Purpose |
| --- | --- | --- |
| `EDEX_HOST` | `edex-cloud.unidata.ucar.edu` | EDEX server to use |
| `PORT` / `BIND` | `8765` / `127.0.0.1` | Listen address. There is no login, so do not expose it as is |
| `WORKERS` | `4` | Gateway processes |
| `CACHE_MB` | `1500` | Disk cache for decoded frames (`server/cache`) |
| `RADAR3D` | `0` | `1` turns on the 3D Radar perspective, which downloads NEXRAD Level II from AWS (see below) |
| `RADAR3D_CACHE_MB` | `800` | Disk cache for downloaded Level II volumes (`server/cache/l2`) |
| `RADAR3D_REALTIME` | `1` | `0` waits for whole volumes in the archive instead of showing scans in progress |

File > Cache can purge the gateway's cache. Anyone who can reach the gateway can do that, which only slows loading for a while.

## Using it

- **Time match basis** (Options > Time Match Basis, or right-click a legend): the product whose times make the loop
  frames; every other product shows its nearest time. Automatic uses the first product loaded, as CAVE does.
- **File menu**: Clear All Panes (every pane, window and tool), Reload All Products, Procedures (save and load the
  whole display, all five panes, with import and export to a file), Restore Last Session (saved every 15 s, optionally at
  startup), Cache (browser and gateway frame cache), Reset CAVE (defaults; keeps preferences and procedures).
- **Lightning**: Satellite > GOES-East/West GLM Lightning. **Terminal radar**: Radar > TDWR, Up/Down steps elevations.
- **Surface analysis**: Surface > MSLP analyses, MSLP and 1000-500 mb thickness, and RTMA fields.
- **SPC and WPC**: Surface > SPC (Day 1-3 outlooks, mesoscale discussions, watches) and Surface > WPC (surface fronts and
  pressure centers, QPF, probability of exceeding flash flood guidance).
- **VAD Wind Profile**: in each WSR-88D's radar menu. Time-height barbs coloured by RMS error; hover for values.
- **NSHARP**: follows the main loop's frame time (Follow loop). Click the sounding, then Left/Right step it on its own.
  Hover the Skew-T for T, Td, RH, height and wind at that pressure. Untick Hodograph to hide it (remembered).
  - **Interactive hodograph** (on by default): hover for the wind under the cursor and the nearest point of the trace
    (height AGL, pressure, wind, storm-relative wind), marked on the Skew-T at that height; hovering the Skew-T marks
    that level on the hodograph. Wheel or pinch zooms, drag pans, double-click (double tap) resets. Click (long press on
    touch) to set the storm motion: the table adds 0-1 and 0-3 km SRH for it; click RM or LM to snap to them, or Reset
    storm motion. Heights 1, 3, 6 and 9 km are marked on the trace.
  - **More sample values** (off by default) adds what the background lines read at the cursor (θ, θw and saturation
    mixing ratio) and, at that level, mixing ratio, wet-bulb, θ and θe, and the lifted (MU or ML) parcel's temperature
    and its difference from the environment.
  **Chart...** sets the temperature range and the top and bottom pressure (height); the choice is kept, and
  **Default view** returns to -40 to 50°C, 1050 to 100 mb.
- **Colour tables**: Options → Color Tables switches between Modern (default: smooth reflectivity, velocity and water
  vapor tables) and Classic AWIPS. Products whose table you picked by hand keep it. All tables stay in Image Properties.
- **Home point**: Preferences → Home view can centre on the office or on any point (typed, picked on the map, or the
  current view) with its own width. Home and startup go there.
- **My location as home** (off by default): Preferences → Location or View → Use My Location as Home. Home (the ⌂ Home
  button, H, the scale list and startup) then centres on where the device is, from the browser's location service, at
  the home point's width (520 km otherwise), and a My Location marker with its accuracy ring is drawn on every pane.
  View → Refresh My Location (or the button in Preferences) asks again and moves there. The last fix is kept in the
  browser so startup is instant, then refreshed quietly; turning the option off clears it. The browser asks for
  permission the first time and only shares location with secure pages, so open WebCAVE over HTTPS (or on localhost);
  a phone on `http://<lan-ip>:8765` gets a message saying so instead.
- **Wind display**: each wind product's legend menu → Wind Display offers barbs, arrows or streamlines; Options → Wind
  Display sets what new wind products use. Procedures keep the choice.
- **Cross section readout and units**: the hover readout stays on the point under the cursor and updates when the section
  steps to another time (Follow map time, the arrows or the loop); it clears while a frame loads. **Temp** in the model
  section bar shows temperature and dewpoint in °C or °F (image, contours, colour range and readout); the choice is kept.
  **Units** (model and radar bars) sets distance in miles (default), km or nm and height in kft (default) or km: the
  section length, the height axes, the radar distance ticks, Top and nearby-radar list, and the readout (ft or m,
  distance from the radar, nearest beam height). Switching the height unit keeps about the same radar Top.
- **Cross section window**: **Window** in the cross section bar picks where it sits: **Docked** under the map (default),
  **Floating** (a movable, resizable panel over the map; its ✕ closes the section) or **Separate window** (its own browser
  window, e.g. on another monitor; closing that window docks the section again). The choice is kept. If the browser blocks
  the popup, the section floats instead and a message says to allow popups for the site.
- **Text Products** (toolbar **Text**, or Tools → Text Products...): browse product text the way CAVE's text workstation
  does. **National (EDEX)** lists what this EDEX's text database holds, grouped by centre: SPC mesoscale discussions,
  watches, watch probabilities, Day 1-3 and 4-8 outlooks and fire weather points; WPC short-range and extended
  discussions, MPDs, excessive rainfall and heavy snow discussions, storm summaries and the Alaska/Hawaii/international
  desks; NHC outlooks, discussions and advisories; CPC outlook discussions; AWC convective SIGMETs; SDM notices. Type any
  AFOS ID (SWODY1, SEL5, TCPAT2...) in the box to get it directly. **Versions** lists the issues EDEX holds, newest first,
  with their age; **Auto-update** (on) checks every minute and marks new issues **NEW**, following the newest only if you
  were reading the newest. Find in text highlights matches (Enter steps through them); A−/A+ size the text; Copy copies it.
  Unidata's EDEX has no local WFO products (AFD, HWO, LSR, SPS, ZFP...). **WFO products from the NWS API** (the checkbox in
  the window, or Options → WFO Text Products from NWS API; **off by default**) adds a **WFO (NWS API)** tab that gets them
  from api.weather.gov through the gateway: pick an office (your home office first) and a product type. Each product says
  which source it came from.
- **Cities in cross section labels**: the **Cities** box in the cross section bar (off by default; the choice is kept)
  adds latitude/longitude and the most populous nearby place (WarnGen's city list) under each distance label for
  model, RTMA and radar sections, and puts "12 mi NE of Wichita, KS" in the hover readout.
- **RTMA cross section**: Source → RTMA (surface analysis). RTMA has no levels, so the section is a set of strips along
  the line sharing the distance axis: temperature and dewpoint, wind speed and gusts (with barbs), relative humidity,
  visibility, sky cover, surface pressure and elevation; **Show** picks the strips (kept). It opens on the newest
  analysis hour and steps hour by hour like other sections; the readout lists every field at the cursor.
- **Radar cross section**: Radar → any WSR-88D → Radar Cross Section, or Source → Radar tilts in the cross section bar.
  Products: reflectivity, velocity, ZDR, CC, KDP and hydrometeor class (TDWR: reflectivity and velocity). Uses each
  tilt's latest sweep at the frame time, along the same baselines as model sections. Display is Interpolated (between beam
  centres; velocity and dual-pol do not blend into empty beams, and HC takes the nearer beam) or Beam by beam (each tilt one
  beam wide), with optional beam paths. EDEX has only the lowest Level 3 tilts (often 0.5° to about 3°; velocity often
  only three), so tall storms near the radar are cut off above the top beam.
- **Zoom in the Skew-T and cross sections**: the mouse wheel zooms about the cursor and dragging pans. Click
  **⬚ Box zoom** in the Skew-T or cross section bar to make dragging draw a box (marquee) to zoom to instead; click it
  again to go back to panning. Shift-drag always does the other one. Double-click (or Reset zoom) goes back to the full
  plot. The Skew-T grid and pressure labels get finer as you zoom. The cursor is a hand when dragging pans and a
  crosshair when it draws a box. Zoom is on by default; turn it off in CAVE → Preferences → Display, which also has the
  box-or-pan setting, or Options → Zoom in Skew-T / Cross Section.
- **IR cloud-top height**: with sampling on, the clean longwave IR channels (10.3, 11.2 and 12.3 um) also show an
  estimated cloud-top height, e.g. "cloud top ~26 kft / 361 mb (RAP13 F01)". The gateway sends the RAP temperature and
  height profiles (the 1-degree GFS outside RAP's domain) for a 2-degree tile from the run valid nearest the image; the
  height is where the profile, going up from the ground, first reaches the brightness temperature. Colder than the
  tropopause reads as an overshooting top; within 1.5 K of the lowest level above ground reads as clear or fog/low cloud.
  Hold the cursor still for a moment to fetch a tile (a few seconds, then cached). It is an estimate: thin cirrus reads
  too low, and in warm, moist air a low cloud can read higher than it is. Turn it off in Preferences → Display or
  Options → IR Cloud-Top Height in Sample.
- **Phones and tablets**: on iOS and Android touch screens one finger pans, a pinch zooms (also in the Skew-T and cross
  sections), a tap clicks (storms, sites), a double tap pins a sample readout at that spot (double tap again to unpin; a
  tap moves it), a long press opens the map menu (on a legend, its product menu) and a quick two-finger tap zooms out. In
  the Skew-T and cross sections a double tap resets the zoom. Phones start with the side panes hidden (CAVE → Side panes
  shows them). CAVE → Preferences → Mobile and touch shows the detected device and turns gestures, the double-tap action
  (pin a sample, zoom in or nothing) and the phone side-pane default on or off. iPads report themselves as Macs, so an
  iPad is recognised by its touch points.
  **Side pane drawer** (Preferences → Mobile and touch → "Side panes slide out from a Panes button in mobile layout",
  off by default): in mobile layout a **Panes** tab on the left edge of the map slides the four side panes out over the
  map instead of squeezing it, with a **Hide ✕** button at the top. Tapping a pane swaps it into the main pane and hides
  the drawer a moment later; tapping the dimmed map, Escape or CAVE → Side panes also hides it. The desktop layout is
  unchanged.
  **Mobile layout** (View → Mobile Layout, or Preferences → Mobile and touch) is Automatic by default: phones and any
  window under 600 px wide or 500 px tall use a compact layout; On forces it everywhere and Off never uses it. The compact layout: the menus scroll sideways on one row,
  the toolbar keeps only previous / loop / next, the frame time and Sample, and **⋯** shows the rest (scale, Clear, load
  mode, frame count, layouts, Image, WarnGen, NSHARP, Browser, Cross Section). The status bar drops the server name.
  **Centre crosshair sampling**: in the mobile layout, turning Sample on fixes a crosshair at the centre of the map with
  the sample readout as a tooltip under it. Pan and pinch to move the map beneath it; the status bar shows the
  crosshair's lat/lon. Turn it off with "Sample at a fixed centre crosshair in mobile layout" in Preferences → Mobile
  and touch (on by default), and sampling follows your finger or pointer as usual.
- **Load log**: click the loading readout in the status bar (it reads "Load log" when idle). It lists each product in
  each pane with how many of its frames have loaded, are waiting or failed (hover for the errors), and every request to
  the gateway: queued, loading, done or failed, with time queued, load time and size. Filter to Pending or Failed, Pause
  to read it, Clear finished to empty it.
- **Storm tracks (STI)**: each WSR-88D's radar menu → Storm Tracks (STI), or Z + Storm Tracks. Shows each cell the
  radar tracks: past positions (dots, from earlier volumes), the current cell with its ID, and the path ahead with a cross
  every 15 minutes, solid where the RPG forecast it and dashed where extrapolated from the cell's motion to 60 minutes.
  Hover a storm for its position, motion and forecast error (no need to turn sampling on). Click a storm to outline its
  path corridor (narrow, normal or wide, widening along the track like a WarnGen polygon) and list every place in it from
  WarnGen's location list, cities down to small townships, with arrival times at the current motion. Click it again or
  close the window to clear. Click a place in the list to centre on it. This is the radar's automated tracking, not a
  warning.
- **Satellite**: every sector EDEX has (GOES-East/West CONUS, Meso 1 and 2, Full Disk, Alaska and Puerto Rico regional,
  Arctic and Antarctic composites). Each GOES sector has quick IR/visible/water vapor items, all 16 ABI channels and the
  derived products EDEX holds for it. **GeoColor** and **RGBs** (Airmass, Nighttime Microphysics, Day Cloud Phase on Meso,
  Fire Temperature, Dust) are built by the gateway from several channels (`server/rgb.py`). GeoColor is true colour by
  day (synthetic green) blending by solar zenith angle into IR clouds and low cloud/fog over a dark background at night.
  EDEX cannot return the 0.5 km red channel for CONUS, so CONUS GeoColor approximates red from the blue and veggie bands.
  Each CONUS RGB frame needs several full-resolution channels, so the first loop takes a minute or two; frames are cached.
- **Precipitation type**: each model's Precip and Moisture menu (HRRR, RAP, NAM 12/40, GFS 20 km, HiResW), Surface →
  Precipitation Type, and MRMS → Precipitation (observed surface precip flag). Classes are rain, snow, sleet, freezing
  rain, rain/snow and mixes with ice, built from AWIPS `PTyp` (the categorical CRAIN/CSNOW/CICEP/CFRZR flags). Each is
  shaded by the model's composite reflectivity where it has one (not GFS or NAM 40). Model loops start at F01: the
  analysis carries no precipitation flags. Sampling names the type.
- **Panel layouts**: View → Panel Layout, the map right-click menu or the toolbar: 1, 1x2, 2x2, 2x3, 3x3, 4x4 and 6x6. The
  radar menu has a six-panel Z/V/ZDR/CC/KDP/HC preset.
- **Warning fill**: a warnings product's legend menu → Polygon Fill (none, light, medium, heavy); Options → Warning Fill
  sets the default. Larger areas are filled first, so a warning inside a watch keeps its colour.
- **Line style**: the legend menu of any line product (contours, streamlines, map outlines, range rings, hazard
  polygons, SPC outlooks and MDs) → Line Style: Default, Solid, Dashed, Long Dashed, Dotted, Dash Dot, Dash Dot Dot or
  Long Dash Dot, each with a sample. Default keeps the product's own (contours dash negative values); patterns grow with
  Line Width. Procedures save the style and width.
- **Hazard numbers and text**: Preferences → Watches, warnings and advisories (or the Options menu).
  - "Show the watch / warning / advisory number in samples" (off by default) adds the event number, e.g.
    "TSA Severe Thunderstorm Warning #414", to samples and the warnings list. SPC watches show as SPC.
  - "Double-click a hazard while sampling to open its text" (on by default): with Sample on, double-click (double tap on
    touch, or anywhere in centre-crosshair mode) inside a polygon to open its text product. Where several overlap it opens
    the most urgent (warnings, then watches, then advisories; the smallest area first) and says how many there are.
- **Radar VCP**: radar legends show the volume coverage pattern and mode (e.g. "VCP212 Precip", "VCP35 Clear Air"), and a
  badge beside the colour bar repeats it; hover the badge for the pattern's description.
- **US and State Highways**: Maps → US Highways and Maps → State Highways draw those routes from EDEX's road network
  (`mapdata.highway` rows with `hwy_type` U or S). State highways are dense (about 114,000 segments, ~10 MB), so they
  suit regional and local scales. The first load of each takes a few seconds to a minute; the gateway then keeps it on
  disk. Colour, width and line style are in each layer's legend menu (Show Map Legends).
- **Site layers**: Maps → RAOB Sites and WSR-88D Sites. Click a RAOB ring for its sounding, or a radar diamond for its
  0.5° base reflectivity (centred in a single panel, or loaded into the clicked panel of a multi-panel layout). Where a
  RAOB shares a radar's site, a small menu asks which.
- **RAOB Station Plots** (Upper Air menu): 00Z/12Z mandatory levels 1000-100 mb from EDEX (`bufrua`), plotted as
  temperature, dewpoint depression, coded height and wind. Optional RAP or GFS height (and temperature or
  isotach) analyses load with them. Sample a station for its values.

### 3D Radar perspective (`RADAR3D=1`)

CAVE > Perspective > 3D Radar swaps the D2D work area for a 3D view of radar volumes, in the spirit of the NWS AWIPS 3D
radar extension and GR2Analyst. It is off unless the container sets `RADAR3D=1`. Then the menu offers it, and the D2D map
menu gains **View in 3D Radar**, which opens the nearest radar centred on the clicked point.

- **Data**: full NEXRAD Level II volumes (every tilt, up to 19.5°) from NSF Unidata's public archive of NOAA data on
  AWS (`unidata-nexrad-level2`). A volume appears there about 1-2 minutes after the scan ends. Live, the newest volume
  comes sooner from the real-time chunks bucket (`unidata-nexrad-level2-chunks`) while it is still being scanned: the
  legend says "scan in progress" with the tilts so far, and it fills in as tilts arrive (`RADAR3D_REALTIME=0` turns
  this off). Where there is no Level II, as for TDWRs, the lowest Level III tilts from EDEX stand in (about six for a NEXRAD, three for a TDWR), so storm
  tops may be cut off. The legend says which source each frame used.
- **Gridding**: the gateway decodes the volume, then fills a 3D grid (the box width by up to 20 km tall) by
  interpolating between the tilts above and below each point, using 4/3-earth beam paths. Cells above the top tilt or
  below the lowest beam stay empty rather than being invented. **Neighbouring radars** (up to four) merge into the same
  grid: each cell takes the radar whose beam is nearest it. Low levels near one radar come from that radar, and the
  levels its top tilt cannot reach come from the others. Velocity and spectrum width are never merged, because each
  radar measures motion toward or away from itself.
- **Products**: reflectivity, velocity, storm-relative velocity, spectrum width, ZDR, CC and KDP. KDP is computed from
  the differential phase (half the slope over about 2 km where CC > 0.9).
- **Velocity dealiasing**: Level II velocities fold at the radar's Nyquist velocity (about 50 kt on the low tilts), and
  the archive does not unfold them. The gateway fits the volume's wind profile in 500 m layers with a cost that ignores
  folding, unfolds each gate toward that profile, then toward its neighbours. Storm-scale winds that differ from the
  environment by more than the Nyquist velocity, such as the strongest mesocyclones, can still be left folded.
- **View**: the volume is ray-marched in WebGL2 over EDEX's 30-arc-second terrain, with state, county, interstate and
  other map lines draped on it. The settings panel (☰ Settings) sets:
  - the visible value range and opacity (higher values are more solid; for CC, lower; for velocity, faster);
  - up to three solid surfaces (e.g. 30, 50, 60 dBZ) and lighting;
  - vertical stretch (1-8×), box width (120-480 km), top, grid quality and frame count;
  - a horizontal slice (CAPPI) and west-east and south-north slices;
  - map layers, including city names on the terrain (biggest first, spaced out), and distance and height units (shared
    with D2D cross sections);
  - **My location** (under Maps): a blue pin at the device's location, as D2D's Use My Location (it follows that
    setting until changed here; the browser asks first, and only shares it with HTTPS or localhost pages). **Centre on
    me** moves the box there with the nearest radar. Sample adds the distance and direction from you, and the legend
    says when you are outside the box. The location is refreshed every five minutes while shown.
- **Controls**: drag to orbit; right-drag or Shift-drag to pan; wheel or pinch to zoom; double-click (or R) resets.
  Top looks straight down.
- **Sample** (S) shows the value under the cursor with its height above sea level and ground, position, the nearest
  radar's range and beam elevation, and which tilts the point lies between.
- **Cross Section** (X): click two points on the ground. A vertical slice appears in the 3D view, and a panel below
  plots distance against height with a hover readout, marked in the 3D view as a dashed line up from the ground.
  - **Move the line** to sample nearby: drag its end handles or its middle one in the 3D view, or use the panel's
    buttons (shift left or right of A→B, slide toward A or B, turn 5°) with a step of 0.5-10 in the distance unit.
    Keys: Shift+arrows shift and slide, `[` and `]` turn.
  - **Product**: the panel's selector plots any product on the section ("Same as 3D" by default), loading it for the
    frame on screen when it differs from the 3D view's.
- **Storm tools** (settings panel):
  - **0 °C and −20 °C levels** are drawn as rings round the box and dashed lines on cross sections. They come from the
    RAP13 sounding at the box centre. EDEX keeps only recent runs, so for past cases type them in.
  - **Ground map**: base reflectivity, composite reflectivity, 18 dBZ echo top, 50 dBZ echo top, VIL or MESH, draped on
    the terrain and computed in the browser from the reflectivity grid. Base reflectivity is each column's lowest
    sampled value, which is the lowest tilt's near enough (Sample gives its height). **Precip type (RAP or HRRR)** drapes
    the model's precipitation type instead (rain, snow, sleet, freezing rain and mixes, shaded by the model's
    reflectivity as in D2D), from the run valid nearest the frame (not F00, which has no precipitation flags); the
    gateway resamples it onto the box. Echo tops are interpolated toward the level above. VIL follows
    Greene and Clark (1972), with reflectivity capped at 56 dBZ. MESH (Maximum Expected Size of Hail) follows Witt et al.
    (1998) using the two levels.
  - **Sample** adds the column under the cursor: maximum reflectivity, 18 and 50 dBZ tops, how far the 50 dBZ top
    reaches above the −20 °C level, VIL and MESH.
  - **Cell tracks**: cells of 40 dBZ or more in composite reflectivity, split where one area holds several cores, are
    followed through the loop. The strongest (50 dBZ or VIL 20 kg/m²) show their past path and 15-60 minute
    extrapolation. A table lists their peak reflectivity, tops, VIL, MESH and motion; click a row to centre on that cell.
    The tracks are this view's own, not the RPG's STI.
  - **Storm motion** for storm-relative velocity: from the tracked cells (load reflectivity first; the last motion is
    remembered), the model's Bunkers right mover, or typed.
  - **Winds**: pick a model (RAP, HRRR, NAM 12 km, GFS or RRFS) for its pressure-level winds, from the run valid
    nearest the frame (EDEX keeps about a day and a half). With **Model wind in Sample** the readout adds the wind at
    the sampled point and height, and a barb there turned to the view. **Model winds on cross section** draws columns
    of barbs along the line (north up, as in D2D). **Radar VWP** adds the radar's VAD Wind Profile from EDEX, within 15
    minutes of the frame, in cyan: in the sample, and on the section where the line passes nearest the radar. **VWP
    barbs above the radar** stands the profile up over the radar in the 3D view. Model profiles are taken on a
    quarter-degree grid (about 25 km).
- **Time**: the loop holds the last 1-12 volumes and checks for new data every 30 seconds. When D2D is not on its latest frame,
  the loop ends at D2D's time. **Past case (UTC)** in the settings reviews any date in the Level II archive, which goes
  back to the 1990s.
- **Cost**: the first view of a volume downloads 3-20 MB per radar. The radars of a merged grid load side by side, so a
  three-radar grid takes about 2-7 seconds. Grids older than 30 minutes are cached on disk like D2D frames, and Level
  II files in their own cache. In the browser, a web worker computes tops, VIL, MESH, cells and storm-relative
  velocity, so the view stays smooth while frames arrive. Each gateway worker can briefly use about 400 MB more while
  decoding three radars, so with `RADAR3D=1` raise `MEM_LIMIT` to 4g or run fewer `WORKERS`.
- **Phones and tablets**: smaller grids (Low quality, 160 km box, 4 frames) and a lighter render by default, with the
  settings panel closed. One finger orbits, two pinch and pan, and with Sample on a tap samples that point.

### Several EDEX servers

By default the gateway uses one EDEX server (`edex_host`, Unidata's cloud server unless changed) and the client
shows no choice. To let users switch, copy `webcave.conf.example` to `webcave.conf` (it stays out of git), set
`enable_multiple_edex_endpoints=yes` and list the servers:

```
edex_host=edex-cloud.unidata.ucar.edu
edex_label=Unidata EDEX (cloud)
enable_multiple_edex_endpoints=yes
edex_server.local=Local EDEX|localhost
edex_server.office=Office EDEX|edex.example.org:9581
```

Restart the gateway. The status bar then names the server in use with a ▾; click it (or CAVE → EDEX Server...) to
see each server's state (answering and how fast, or the error) and **Connect** to another. The choice is per
browser (a cookie) and switching reloads the page and restores your panes from the new server. Caches, frames
and the active-hazards list are kept apart per server, and the hazards process keeps a server's warnings fresh
while someone used it in the last 30 minutes. Users can only pick listed servers; `allow_custom_edex=yes` adds a
box to type any host:port, which lets anyone using the gateway make it connect anywhere, so leave it off unless
every user is trusted. Every key can also be set as an environment variable in upper case (Docker:
`ENABLE_MULTIPLE_EDEX_ENDPOINTS=yes` and `EDEX_SERVERS="Name|host; Name 2|host2:9581"`, see `compose.yaml`), and
`WEBCAVE_CONF` points at another file.

### Data sources

Everything comes from EDEX except SPC outlooks and mesoscale discussions (spc.noaa.gov and
mapservices.weather.noaa.gov) and WPC coded surface fronts (wpc.ncep.noaa.gov), which EDEX does not carry. The gateway
fetches those and caches them for a few minutes, so it needs outbound HTTPS to those hosts as well as to EDEX. With
`RADAR3D=1` it also downloads NEXRAD Level II from unidata-nexrad-level2.s3.amazonaws.com and
unidata-nexrad-level2-chunks.s3.amazonaws.com (public, no key). Text Products read EDEX's text database; only if a user turns on **WFO products from the NWS API**
does the gateway also ask api.weather.gov (product lists and text only). Set `NWS_API=0` on the gateway to turn that
source off for everyone.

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
| `web/src/thermo.ts`, `sounding.ts`, `hodocalc.ts` | Sounding analysis, NSHARP-style window and hodograph helpers |
| `web/src/upperair.ts`, `plotcalc.ts` | Upper air station plots; height coding and Skew-T view limits |
| `server/xsect.py`, `web/src/xsect.ts`, `xscalc.ts` | Cross sections: sampling, pane and baselines, derived fields |
| `server/rgb.py` | GOES multi-channel RGB composites (GeoColor, Airmass and others) |
| `server/derive.py` (`cloud_tile`), `web/src/cloudtop.ts`, `cloudcalc.ts` | IR cloud-top height from model profiles |
| `web/src/gesture.ts` | Touch: device detection, pinch tracking, tap / double-tap / long-press |
| `web/src/activity.ts` | Load log window: products' frame status and the gateway request log (`api.ts`) |
| `web/src/storms.ts`, `stormcalc.ts` | Radar storm tracks (STI): drawing, hover and click; paths and places ahead |
| `web/src/sites.ts` | Clickable RAOB and WSR-88D site layers |
| `server/textprod.py`, `server/test_textprod.py`, `web/src/textpane.ts`, `textcalc.ts` | Text Products: EDEX text database by AFOS ID, catalog of national products, opt-in NWS API for WFO products; tests |
| `server/config.py`, `server/test_config.py`, `webcave.conf.example`, `web/src/edexpick.ts` | Settings file and several EDEX servers: per-request server choice, picker; tests |
| `web/src/warngen.ts` | Practice WarnGen. Text only; nothing can be transmitted |
| `server/level2.py`, `server/test_level2.py` | 3D Radar: Level II archive, decoder, KDP, velocity dealiasing, 3D gridding, EDEX tilt fallback, terrain; tests |
| `web/src/radar3d.ts`, `r3dgl.ts`, `r3dcalc.ts`, `r3dworker.ts` | 3D Radar perspective: UI and loop, WebGL ray-marcher, camera and sampling maths, storm tools (tops, VIL, MESH, cell tracking, storm-relative velocity) |

## EDEX behaviour worth knowing (checked 2026-11-25)

- python-awips does not request gzip, but EDEX supports it. The gateway does: a full MRMS grid drops from 98 MB to 2 MB.
- Lambert and polar model winds are grid-relative. They are rotated to true north here.
- The data access API's radar geometry has no usable azimuths, so radar uses `GetRadarDataRecordRequest`.
- A `Point` envelope on grids returns nothing. Model soundings use a small box and pick the nearest cell.
- Pressure levels for cross sections: RAP 37, GFS20 29, AIGFS 12, GFS1p0 11, RRFS 9, HRRR 5. AIGFS and RRFS have no
  surface pressure, so their terrain is not masked.
- RRFS capitalizes `Standard_Parallel_1` in its CRS, so CRS parameter names are lower-cased.
- GLM lightning is gridded only (Flash Extent Density, Minimum Flash Area, Total Optical Energy; 1 and 5 minute) in
  the EFD and WFD full disk sectors. Point lightning (`binlightning`) fails on the public server.
- Satellite: visible channels arrive as 0-1 reflectance. The CONUS 0.64 µm (0.5 km) record cannot be read (PyPies
  returns nothing); Meso sectors work. Full disk records are tiles, and channels of one scan reach EDEX minutes apart, so
  RGB times are the scans every needed channel has.
- `PTyp` codes: 79 rain, 89 snow, 80 sleet, 71 freezing rain, 47 rain/snow, 183-188 mixes including sleet or freezing
  rain, 0 none. MRMS `PrecipType`: 1 warm and 10 cold stratiform rain, 6 convective, 7 rain with hail, 3 snow, 91/96
  tropical, -3 no coverage.
- Storm tracks (product 58) come through `GetRadarDataRecordRequest` like the VWP: `ProductVals["STI_TYPE"]` holds each
  storm ID's azimuth/range (nm), motion as the direction it comes from (kt), forecasts at 15-60 min and the forecast error.
  Hail index (59) and TVS (61) are not on the public server.
- The VAD Wind Profile (product 48) is not in the data access API's parameter list, but `GetRadarDataRecordRequest`
  returns it; the VAD table is in each record's `ProductVals` map (altitude in hundreds of feet MSL).
- TDWR products 180 (Z), 182 (V) and 186 (long range Z) have 150 m and 300 m gates. TDWR positions in
  `server/tdwr_sites.json` were read from each site's EDEX radar records.
- 1000-500 mb thickness is served directly as `GH` at level `1000.0_500.0MB`. RAP's sea-level pressure is `MMSP`;
  HRRR, NAM and AIGFS use `PMSL`, GFS and RRFS `EMSP`. HRRR and GFS keep only the last two analyses.
- NAM12 and NAM40 stopped updating on 2026-11-03. Data over 36 hours old is labelled `[OLD DATA]`.
- Failing inside the public server: 0.5 km GOES CONUS channel 2, MRMS 0.5 km grids, shear and helicity fields for most
  models (missing `gridslice` module), and `radar_spatial`. Radar sites come from `server/nexrad_sites.json` (Iowa
  Environmental Mesonet).

Colormaps come from NSF Unidata AWIPS (MIT); see `THIRD_PARTY_LICENSE_AWIPS.txt`.
