"""Tests for gateway settings and per-request EDEX choice. Run: .venv/bin/python -m unittest server/test_config.py"""
import sys, unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from config import Settings, parse, valid_host  # noqa: E402
import edex  # noqa: E402

CONF = """
# comment
edex_host = edex-a.example.org
edex_label = Main EDEX
enable_multiple_edex_endpoints=yes
edex_server.local=Local EDEX|localhost
edex_server.office=Office|edex.example.org:9582   # trailing comment
edex_server.bad=Bad|http://evil/x
edex_server.dupe=Same as main|edex-a.example.org
"""


class Config(unittest.TestCase):
    def test_off_by_default(self):
        s = Settings("", env={})
        self.assertFalse(s.multi)
        self.assertEqual(s.default_host, "edex-cloud.unidata.ucar.edu")
        self.assertIsNone(s.resolve("local"))

    def test_servers_and_resolve(self):
        s = Settings(CONF, env={})
        self.assertTrue(s.multi)
        self.assertEqual([x["id"] for x in s.servers], ["default", "local", "office"])
        self.assertEqual(s.servers[0]["label"], "Main EDEX")
        self.assertEqual(s.resolve("office"), "edex.example.org:9582")
        self.assertIsNone(s.resolve("bad"))
        self.assertIsNone(s.resolve("nope"))

    def test_custom_hosts_need_their_own_flag(self):
        self.assertIsNone(Settings(CONF, env={}).resolve("host:edex.other.org"))
        s = Settings(CONF + "allow_custom_edex=yes", env={})
        self.assertEqual(s.resolve("host:edex.other.org:9581"), "edex.other.org:9581")
        for bad in ("host:a/b", "host:user@x", "host:x:99999", "host:", "host:-x"):
            self.assertIsNone(s.resolve(bad), bad)
        self.assertFalse(Settings("allow_custom_edex=yes", env={}).custom)   # needs multi too

    def test_environment_wins(self):
        s = Settings(CONF, env={"ENABLE_MULTIPLE_EDEX_ENDPOINTS": "no", "EDEX_HOST": "env.example.org"})
        self.assertFalse(s.multi)
        self.assertEqual(s.default_host, "env.example.org")
        s = Settings("enable_multiple_edex_endpoints=yes", env={"EDEX_SERVERS": "Lab|lab.example.org; Lab 2|lab2:9581"})
        self.assertEqual([(x["label"], x["host"]) for x in s.servers[1:]], [("Lab", "lab.example.org"), ("Lab 2", "lab2:9581")])

    def test_parse_and_hosts(self):
        self.assertEqual(parse("A = 1\n# x=2\nb=3 # c"), {"a": "1", "b": "3"})
        self.assertTrue(valid_host("10.0.0.5:9581"))
        self.assertFalse(valid_host("x y"))


class Choice(unittest.TestCase):
    def test_threads_and_caches_follow_the_request(self):
        with edex.using("other.example.org"):
            self.assertEqual(edex.host(), "other.example.org")
            self.assertEqual(edex.HOST, "other.example.org")
            with ThreadPoolExecutor(2) as ex:
                self.assertEqual(list(ex.map(lambda _: edex.host(), range(3))), ["other.example.org"] * 3)
            a = edex.cache.get("k", 60, lambda: "from other")
            self.assertNotEqual(edex.tag(), "")
        self.assertEqual(edex.host(), edex.DEFAULT)
        self.assertEqual(edex.tag(), "")
        self.assertEqual(edex.cache.get("k", 60, lambda: "from default"), "from default")
        self.assertEqual(a, "from other")

    def test_port_address(self):
        self.assertEqual(edex._addr("h"), "h")
        self.assertEqual(edex._addr("h:9582"), "h:9582/services")


if __name__ == "__main__":
    unittest.main()
