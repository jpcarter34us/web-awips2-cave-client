"""Tests for the 3D Radar decoder and gridding. Run: .venv/bin/python -m unittest server/test_level2.py"""
import bz2, math, struct, sys, unittest
from pathlib import Path
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import level2 as L  # noqa: E402


def radial(az, el, eln, status, ms, moments, vol=None):
    """One Message 31 radial with its 12-byte CTM prefix. moments: {name: (bytes, first m, gate m, scale, offset)}."""
    blocks = []
    if vol:
        lat, lon, h, vcp = vol
        b = struct.pack(">c3sHBBffhHfffffHH", b"R", b"VOL", 44, 1, 0, lat, lon, h, 20, 0, 0, 0, 0, 0, vcp, 0)
        blocks.append(b)
    for name, (data, first, gate, sc, off) in moments.items():
        blocks.append(struct.pack(">4sIHHHHhBBff", b"D" + name, 0, len(data), first, gate, 0, 0, 0, 8, sc, off) + bytes(data))
    hdr_len = L._HDR31.size + 4 * len(blocks)
    ptrs, o = [], hdr_len
    for b in blocks:
        ptrs.append(o)
        o += len(b)
    body = L._HDR31.pack(b"KTST", ms, 20000, 1, az, 0, 0, o, 1, status, eln, 0, el, 0, 0, len(blocks)) + struct.pack(f">{len(ptrs)}I", *ptrs) + b"".join(blocks)
    size = (16 + len(body)) // 2 + 1
    msg = struct.pack(">HBBHHIHH", size, 0, 31, 0, 20000, ms, 1, 1) + body
    msg += b"\0" * (size * 2 - len(msg))
    return b"\0" * 12 + msg


def archive(sweeps, site=(35.0, -97.0, 300, 212)):
    """A minimal Archive II file: 24-byte header, then one bzip2 LDM record per sweep."""
    out = [b"AR2V0006.001" + b"\0" * 12]
    for k, (el, vals) in enumerate(sweeps):
        rs = b""
        for i in range(360):
            rs += radial(float(i), el, k + 1, 0 if i == 0 else 1, 1000 * k, {b"REF": (vals, 2125, 250, 2.0, 66.0)}, site if k == 0 and i == 0 else None)
        c = bz2.compress(rs)
        out.append(struct.pack(">i", len(c)) + c)
    return b"".join(out)


def ref_codes(dbz, n=400):
    """Level II reflectivity codes: raw = dBZ * 2 + 66."""
    return np.full(n, int(round(dbz * 2 + 66)), np.uint8)


class Decode(unittest.TestCase):
    def test_sweeps_site_and_values(self):
        v = L.decode(archive([(0.5, ref_codes(40)), (1.5, ref_codes(20))]), {"REF"}, "KTST")
        self.assertAlmostEqual(v.lat, 35.0, 4)
        self.assertEqual(v.height, 320.0)   # site height plus feedhorn
        self.assertEqual(v.vcp, 212)
        self.assertEqual([round(s.elev, 1) for s in v.sweeps], [0.5, 1.5])
        m = v.sweeps[0].m["REF"]
        self.assertEqual(m.data.shape, (360, 400))
        self.assertAlmostEqual(float(m.values(np.array([10]), np.array([5]))[0]), 40.0, 4)
        self.assertTrue(np.isnan(m.values(np.array([10]), np.array([500]))[0]))   # past the last gate

    def test_below_threshold_and_folded(self):
        d = ref_codes(30)
        d[:5], d[5:10] = 0, 1
        v = L.decode(archive([(0.5, d)]), {"REF"})
        x = v.sweeps[0].m["REF"].values(np.zeros(10, int), np.arange(10))
        self.assertTrue(np.all(np.isneginf(x[:5])))
        self.assertTrue(np.all(np.isnan(x[5:10])))

    def test_archive_names(self):
        self.assertEqual(L.key_ms("2025/05/16/KLSX/KLSX20250516_190502_V06"), 1747422302000)
        self.assertIsNone(L.key_ms("2025/05/16/KLSX/KLSX20250516_190502_V06_MDM_x"))


class Geometry(unittest.TestCase):
    def test_beam_geometry_round_trip(self):
        for r, e in [(50e3, 0.5), (150e3, 3.1), (20e3, 19.5)]:
            h = float(L.beam_height(r, e))
            s = L.KE * math.asin(r * math.cos(math.radians(e)) / (L.KE + h))
            ee, rr = L.beam_geom(np.array(s), np.array(h))
            self.assertAlmostEqual(float(ee), e, 6)
            self.assertAlmostEqual(float(rr), r, 2)

    def test_projection_inverse_is_centred(self):
        lon, lat = L.ae_inverse(np.array([0.0, 100e3]), np.array([0.0, 0.0]), 35.0, -97.0)
        self.assertAlmostEqual(float(lon[0]), -97.0, 6)
        d, az = L.dist_az(35.0, -97.0, np.array([lat[1]]), np.array([lon[1]]))
        self.assertAlmostEqual(float(d[0]), 100e3, -1)
        self.assertAlmostEqual(float(az[0]), 90.0, 1)


class Grid(unittest.TestCase):
    def test_interpolates_between_tilts_and_leaves_gaps(self):
        v = L.decode(archive([(0.5, ref_codes(50)), (1.5, ref_codes(30))]), {"REF"})
        q = L.build([v], "REF", 35.0, -97.0, 120, 30, 40, 10000)
        dec = lambda c: L.FIELDS["REF"]["lo"] + (c - 2) * L.FIELDS["REF"]["step"]
        # 40 km east of the radar: beams at about 0.5 and 1.5 degrees span roughly 0.4 to 1.1 km.
        i = int((40 + 60) / 120 * 30)
        col = q[:, 15, i]
        zs = (np.arange(40) + .5) * 250
        mid = [dec(c) for c, z in zip(col, zs) if 0.6e3 < z - 320 < 1.0e3 and c >= 2]
        self.assertTrue(mid and all(30 <= x <= 50 for x in mid), mid)
        self.assertTrue(np.all(col[zs > 5000] == 0))   # far above the top tilt: no beam
        self.assertEqual(q.dtype, np.uint8)

    def test_nearest_radar_wins_where_two_overlap(self):
        a = L.decode(archive([(0.5, ref_codes(20)), (1.5, ref_codes(20))], (35.0, -97.0, 300, 212)), {"REF"})
        b = L.decode(archive([(0.5, ref_codes(60)), (1.5, ref_codes(60))], (35.0, -96.0, 300, 212)), {"REF"})
        q = L.build([a, b], "REF", 35.0, -96.5, 120, 24, 16, 4000)
        dec = lambda c: L.FIELDS["REF"]["lo"] + (c - 2) * L.FIELDS["REF"]["step"]
        west, east = q[:, 12, 6], q[:, 12, 17]   # about 13 km from one radar, 60 km from the other
        # Low levels come from the near radar; above its top tilt, the far radar's beams fill in.
        self.assertEqual([dec(c) for c in west[1:4]], [20, 20, 20])
        self.assertEqual([dec(c) for c in east[1:4]], [60, 60, 60])
        self.assertEqual(dec(west[8]), 60)
        self.assertEqual(dec(east[8]), 20)
        self.assertEqual(west[0], 0)   # below both beams

    def test_kdp_from_a_steady_phase_rise(self):
        n = 200
        phi = L.Moment(np.tile((np.arange(n) * 0.5 / 1).astype(np.float64), (2, 1)), 1.0, 0.0, 2125.0, 250.0)
        phi.data = np.tile(np.clip(np.rint(np.arange(n) * 0.5) + 2, 2, 1000).astype(np.uint16), (2, 1))  # +0.5 deg per gate
        k = L.kdp(phi, None)
        mid = k.values(np.zeros(20, int), np.arange(90, 110))
        self.assertTrue(np.allclose(mid, 1.0, atol=0.06), mid)   # 2 deg/km of phase is 1 deg/km KDP


class Dealias(unittest.TestCase):
    def test_unfolds_a_strong_wind_profile(self):
        # Wind from the southwest, 20 kt at the ground rising to 110 kt at 9 km; Nyquist 50 kt at low tilts.
        az = np.arange(360.0)
        sweeps, truth = [], []
        for el, nyq in [(0.5, 50.0), (1.5, 50.0), (3.0, 50.0), (6.0, 50.0), (10.0, 64.0), (15.0, 69.0)]:
            r = 2125 + np.arange(400) * 250.0
            h = L.beam_height(r, el)
            spd = np.clip(20 + h / 100, 20, 110)
            u, v = spd * math.sin(math.radians(45)), spd * math.cos(math.radians(45))
            true = (np.sin(np.radians(az))[:, None] * u + np.cos(np.radians(az))[:, None] * v) * math.cos(math.radians(el))
            folded = (true + nyq) % (2 * nyq) - nyq
            raw = np.round((folded + 130) / 0.5).astype(np.uint16) + 2
            raw[:, 300:] = 0   # no echo far out
            sweeps.append(L.Sweep(el, 0, az.astype("f4"), {"VEL": L.Moment(raw, 0.5, -131.0, 2125.0, 250.0)}, 1.0, nyq))
            truth.append(true)
        self.assertTrue(L.dealias(sweeps))
        for sw, true in zip(sweeps, truth):
            got = L._vel(sw)
            ok = np.isfinite(got)
            self.assertGreater(ok.mean(), 0.7)
            bad = np.abs(got[ok] - true[ok]) > 1.0
            self.assertLess(bad.mean(), 0.01, f"{sw.elev}: {bad.mean():.3f} of gates left folded")
            self.assertTrue(np.all(np.isneginf(got[:, 300:])))

    def test_without_nyquist_nothing_changes(self):
        sw = L.Sweep(0.5, 0, np.arange(360.0, dtype="f4"), {"VEL": L.Moment(np.full((360, 10), 100, np.uint16), 0.5, -64.0, 0.0, 250.0)}, 1.0, 0.0)
        self.assertFalse(L.dealias([sw]))


class Realtime(unittest.TestCase):
    def test_newest_volume_numbers_wrap(self):
        self.assertEqual(L.newest_numbers([5, 6, 7, 8]), [7, 8])
        # 1-999 wraps: 998, 999, 1, 2 are the newest four and 500-600 is the oldest stretch.
        self.assertEqual(L.newest_numbers(list(range(500, 1000)) + [1, 2]), [1, 2])
        self.assertEqual(L.newest_numbers(list(range(600, 1000)), 3), [997, 998, 999])
        self.assertEqual(L.newest_numbers([42]), [42])

    def test_chunks_join_into_an_archive_file(self):
        # The S chunk has the 24-byte header and first record; the rest are bare records.
        whole = archive([(0.5, ref_codes(40)), (1.5, ref_codes(20))])
        first_len = 24 + 4 + abs(struct.unpack(">i", whole[24:28])[0])
        v = L.decode(whole[:first_len] + whole[first_len:], {"REF"})
        self.assertEqual(len(v.sweeps), 2)
        v1 = L.decode(whole[:first_len], {"REF"})
        self.assertEqual(len(v1.sweeps), 1)


if __name__ == "__main__":
    unittest.main()
