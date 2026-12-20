"""Tests for text product parsing. Run: .venv/bin/python -m unittest server/test_textprod.py"""
import datetime as dt, sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import textprod as T  # noqa: E402

NOW = dt.datetime(2026, 12, 20, 21, 0, tzinfo=dt.UTC)


def ms(*a):
    return int(dt.datetime(*a, tzinfo=dt.UTC).timestamp() * 1000)


class Issued(unittest.TestCase):
    def test_this_month(self):
        self.assertEqual(T.issued("ACUS11 KWNS 162017\nSWOMCD\n", NOW), ms(2026, 12, 16, 20, 17))

    def test_later_day_is_last_month(self):
        self.assertEqual(T.issued("AXNT20 KNHC 302305\nTWDAT\n", NOW), ms(2026, 11, 30, 23, 5))

    def test_bbb_and_slack(self):
        self.assertEqual(T.issued("FXUS64 KOUN 202130 AAA\nAFDOUN\n", NOW), ms(2026, 12, 20, 21, 30))

    def test_day_missing_from_last_month_goes_back_again(self):
        self.assertEqual(T.issued("WWUS20 KWNS 310100\nSEL1\n", dt.datetime(2026, 12, 5, tzinfo=dt.UTC)), ms(2026, 10, 31, 1, 0))

    def test_no_heading(self):
        self.assertIsNone(T.issued("hello\nworld", NOW))


class Product(unittest.TestCase):
    def test_strips_control_characters(self):
        p = T._product("\x01ACUS11 KWNS 162017\r\nSWOMCD\n\x1eSPC MCD\n\x03", "SWOMCD")
        self.assertEqual((p["wmo"], p["office"]), ("ACUS11", "KWNS"))
        self.assertEqual(p["text"], "ACUS11 KWNS 162017\nSWOMCD\nSPC MCD")

    def test_catalog_keys_unique(self):
        keys = [i["key"] for g in T.catalog() for i in g["items"]]
        self.assertEqual(len(keys), len(set(keys)))

    def test_bad_ids_rejected(self):
        for bad in ("../x", "AB", "SWOMCD;DROP", "TOOLONGAFOS1"):
            with self.assertRaises(KeyError):
                T.edex_products(bad)
        with self.assertRaises(KeyError):
            T.nws_list("AFD", "O/N")
        with self.assertRaises(KeyError):
            T.nws_product("../../alerts")


if __name__ == "__main__":
    unittest.main()
