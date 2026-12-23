"""Protocol simulation tests; no Home Assistant or physical devices required."""
import sys
from pathlib import Path
from types import ModuleType
import unittest

package = ModuleType("kasa_schedule")
package.__path__ = [str(Path(__file__).resolve().parents[1] / "custom_components/kasa_schedule")]
sys.modules["kasa_schedule"] = package
from kasa_schedule.backend import Backend, ScheduleError


class FakeDevice:
    def __init__(self, smart):
        self.smart = smart
        self.rules = []
        self.enabled = 1
        self.calls = []

    async def rpc(self, method, data):
        self.calls.append((method, data))
        if method == "get_rules":
            return {"rule_list": self.rules.copy(), "enable": self.enabled}
        if method == "get_schedule_rules":
            i = data["start_index"]
            return {"rule_list": self.rules[i:i+1], "sum": len(self.rules), "schedule_rule_max_count": 32}
        if method in ("add_rule", "add_schedule_rule"):
            rid = str(len(self.calls))
            self.rules.append({**data, "id": rid})
            return {"id": rid}
        if method in ("edit_rule", "edit_schedule_rule"):
            self.rules = [data if rule["id"] == data["id"] else rule for rule in self.rules]
            return {}
        if method == "delete_rule":
            self.rules = [r for r in self.rules if r["id"] != data["id"]]
            return {}
        if method == "remove_schedule_rules":
            assert data["remove_all"] is False
            self.rules = [r for r in self.rules if r["id"] != data["rule_list"][0]["id"]]
            return {}
        if method == "set_overall_enable":
            self.enabled = data["enable"]
            return {}
        if method in ("get_next_action", "get_next_schedule_action"):
            return {"id": "next"}
        raise AssertionError(method)


class TestBackend(unittest.IsolatedAsyncioTestCase):
    async def check_crud(self, smart):
        fake = FakeDevice(smart)
        b = Backend(fake.rpc, smart=smart)
        created = await b.execute("create", {"name":"test","time":"16:00:00","days":["fri"],"turn_on":True})
        rule_id = created["id"]
        self.assertEqual(created["rule"]["s_min" if smart else "smin"],960)
        self.assertEqual(created["rule"]["week_day" if smart else "wday"],32 if smart else [0,0,0,0,0,1,0])
        await b.execute("create", {"time":"23:00","days":["fri"],"turn_on":False})
        self.assertEqual((await b.execute("list", {}))["count"],2)
        self.assertEqual((await b.execute("disable", {"rule_id":rule_id}))["rule"]["enable"],False)
        self.assertEqual((await b.execute("enable", {"rule_id":rule_id}))["rule"]["enable"],True)
        result = await b.execute("update", {"rule_id":rule_id,"time":"16:30"})
        self.assertEqual(result["rule"]["s_min" if smart else "smin"],990)
        self.assertEqual(result["rule"]["week_day" if smart else "wday"],32 if smart else [0,0,0,0,0,1,0])
        await b.execute("delete", {"rule_id":rule_id})
        self.assertEqual((await b.list())["count"],1)
        with self.assertRaises(ScheduleError):
            await b.execute("delete", {"rule_id":rule_id})

    async def test_legacy(self):
        await self.check_crud(False)

    async def test_smart(self):
        await self.check_crud(True)

    async def test_one_time(self):
        for smart in (True, False):
            b = Backend(FakeDevice(smart).rpc, smart=smart)
            r = (await b.execute("create",{"time":"18:00","turn_on":False,"date":"2027-01-01"}))["rule"]
            self.assertEqual(r["year"],2027)
            self.assertEqual(r["mode" if smart else "repeat"], "once" if smart else 0)

    async def test_legacy_global(self):
        b = Backend(FakeDevice(False).rpc)
        self.assertEqual((await b.execute("set_scheduler",{"enabled":False}))["scheduler_enabled"],0)
        with self.assertRaises(ScheduleError):
            await Backend(FakeDevice(True).rpc,smart=True).execute("set_scheduler",{"enabled":True})

    async def test_invalid(self):
        b = Backend(FakeDevice(False).rpc)
        for data in ({"time":"10:00:01"}, {"days":[]}, {"date":"2027-02-30"}, {"days":["fri"],"date":"2027-01-01"}):
            with self.assertRaises(ScheduleError):
                b.build(data)

    async def test_readback(self):
        b = Backend(FakeDevice(False).rpc)
        with self.assertRaises(ScheduleError):
            b.verify({"enable":1,"smin":1},{"enable":1,"smin":2})

    async def test_preserve_other_fields(self):
        fake = FakeDevice(True)
        fake.rules = [{"id":"x","enable":True,"mode":"repeat","week_day":1,"s_type":"sunset",
                       "s_min":0,"time_offset":20,"desired_states":{"on":True,"brightness":70}}]
        r = (await Backend(fake.rpc,smart=True).execute("disable",{"rule_id":"x"}))["rule"]
        self.assertEqual(r["time_offset"],20)
        self.assertEqual(r["desired_states"]["brightness"],70)
        self.assertFalse(r["enable"])

if __name__ == "__main__":
    unittest.main()
