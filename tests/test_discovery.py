"""Discovery regression: a failed SMART device must not hide healthy switches."""
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace
import unittest

package = sys.modules.setdefault("kasa_schedule", ModuleType("kasa_schedule"))
package.__path__ = [str(Path(__file__).resolve().parents[1] / "custom_components/kasa_schedule")]
from kasa_schedule.discovery import discover_devices


class FakeDevice:
    def __init__(self, key, broken=None, children=()):
        self.key, self.broken, self._children = key, broken, children

    def __getattribute__(self, name):
        if name in {"device_id", "device_type", "alias", "model", "host", "children", "is_available"}:
            if name == object.__getattribute__(self, "broken"):
                raise TypeError("'SmartErrorCode' object is not subscriptable")
        return object.__getattribute__(self, name)

    device_id = property(lambda self: self.key)
    device_type = property(lambda self: SimpleNamespace(name="plug"))
    alias = property(lambda self: self.key)
    model = "HS200"
    host = "192.0.2.1"
    children = property(lambda self: self._children)
    is_available = True


class Registry:
    def async_get_device(self, identifiers):
        key = next(iter(identifiers))[1]
        return SimpleNamespace(id="ha-" + key, name="Registry " + key, model="Registry model")


class TestDiscovery(unittest.TestCase):
    def discover(self, *devices):
        return discover_devices(((None, d) for d in devices), Registry(),
                                lambda record, parent: {"area_name": "Test room"}, {"plug"})

    def test_discovery_isolates_broken_roots(self):
        for field in ("device_id", "device_type", "children"):
            with self.subTest(field=field):
                result = self.discover(FakeDevice("broken", field), FakeDevice("healthy"))
                self.assertEqual([d["native_id"] for d in result["devices"]], ["healthy"])
                self.assertEqual(len(result["discovery_errors"]), 1)
                self.assertIn("SmartErrorCode", result["discovery_errors"][0]["error"])

    def test_missing_metadata_falls_back(self):
        result = self.discover(FakeDevice("alias", "alias"), FakeDevice("model", "model"),
                               FakeDevice("host", "host"), FakeDevice("available", "is_available"))
        self.assertEqual(result["discovery_errors"], [])
        self.assertEqual(result["devices"][0]["alias"], "Registry alias")
        self.assertEqual(result["devices"][1]["model"], "Registry model")
        self.assertIsNone(result["devices"][2]["host"])
        self.assertFalse(result["devices"][3]["available"])

    def test_bad_child_does_not_renumber_outlets(self):
        result = self.discover(FakeDevice("strip", children=(
            FakeDevice("outlet1", "device_type"), FakeDevice("outlet2"))))
        self.assertFalse(result["devices"][0]["schedulable"])
        self.assertEqual(result["devices"][1]["outlet"], 2)
        self.assertEqual(result["devices"][1]["native_id"], "outlet2")
        self.assertEqual(len(result["discovery_errors"]), 1)

if __name__ == "__main__":
    unittest.main()
