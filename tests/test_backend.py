"""Protocol simulation tests; no Home Assistant or physical devices required."""
import sys
from pathlib import Path
from types import ModuleType
import unittest
from unittest.mock import AsyncMock, patch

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

    async def test_legacy_edit_completes_missing_fields(self):
        fake = FakeDevice(False)
        fake.rules = [{"id":"existing","enable":0,"repeat":1,"wday":[0,0,0,0,0,1,0],
                       "stime_opt":0,"smin":960,"sact":1,"name":"Friday"}]
        original = fake.rpc
        async def strict_rpc(method, data):
            if method == "edit_rule":
                for key in ("force", "year", "month", "day", "latitude", "longitude",
                            "etime_opt", "emin", "eact"):
                    self.assertIn(key, data)
            return await original(method, data)
        rule = (await Backend(strict_rpc).execute("enable", {"rule_id":"existing"}))["rule"]
        self.assertEqual(rule["enable"], 1)
        self.assertEqual(rule["smin"], 960)
        self.assertEqual(rule["wday"], [0,0,0,0,0,1,0])

    async def test_delayed_commit_reads_without_rewriting(self):
        fake = FakeDevice(False)
        fake.rules = [{"id":"x","enable":0,"repeat":1,"stime_opt":0,"smin":100,"sact":1}]
        pending = None
        edits = 0
        reads = 0
        async def rpc(method, data):
            nonlocal pending, edits, reads
            if method == "edit_rule":
                edits += 1
                pending = data
                return {}
            if method == "get_rules" and pending is not None:
                reads += 1
                if reads == 2:
                    fake.rules = [pending]
            return await fake.rpc(method, data)
        with patch("kasa_schedule.backend.asyncio.sleep", new=AsyncMock()):
            self.assertEqual((await Backend(rpc).execute("enable", {"rule_id":"x"}))["rule"]["enable"], 1)
        self.assertEqual(edits, 1)
        self.assertEqual(reads, 2)

    async def test_silent_write_failure(self):
        fake = FakeDevice(False)
        fake.rules = [{"id":"x","enable":0}]
        async def rpc(method, data):
            if method == "edit_rule":
                return {}
            return await fake.rpc(method, data)
        with patch("kasa_schedule.backend.asyncio.sleep", new=AsyncMock()):
            with self.assertRaisesRegex(ScheduleError, "Rule enable state remained 0; requested 1"):
                await Backend(rpc).execute("enable", {"rule_id":"x"})
        self.assertEqual(fake.rules[0]["enable"], 0)

    async def test_legacy_fade_create_update_and_toggle(self):
        fake = FakeDevice(False)
        b = Backend(fake.rpc, dimmer=True)
        self.assertTrue((await b.list())["supports_fade"])
        created = await b.execute("create", {"time":"18:00","turn_on":True,"fade_seconds":60})
        r = created["rule"]
        self.assertEqual(r["sact"], 1)
        self.assertNotIn("s_light", r)
        self.assertEqual(r["s_dimmer"]["transition_period"], 60000)
        rid = r["id"]
        fake.rules[0]["s_dimmer"]["brightness"] = 70
        r = (await b.execute("update", {"rule_id":rid,"fade_seconds":300}))["rule"]
        self.assertEqual(r["s_dimmer"]["transition_period"], 300000)
        self.assertEqual(r["s_dimmer"]["brightness"],70)
        r = (await b.execute("disable", {"rule_id":rid}))["rule"]
        self.assertEqual(r["s_dimmer"]["transition_period"], 300000)
        r = (await b.execute("update", {"rule_id":rid,"fade_seconds":0,"turn_on":False}))["rule"]
        self.assertEqual(r["sact"],0)
        self.assertEqual(r["s_dimmer"]["transition_period"],1000)

    async def test_hs220_sample(self):
        fake = FakeDevice(False)
        # Modelled on the user's actual HS220 native rule, including solar offset.
        old = {"id":"x","name":"Schedule Rule","enable":0,"wday":[0,0,0,0,1,1,1],
               "stime_opt":2,"smin":964,"soffset":-30,"sact":1,
               "s_dimmer":{"transition_period":1000},"eact":-1,"repeat":1}
        fake.rules = [old]
        async def strict_rpc(method, data):
            if method == "edit_rule":
                self.assertGreater(data["s_dimmer"]["transition_period"], 0)
            return await fake.rpc(method, data)
        b = Backend(strict_rpc,dimmer=True)
        self.assertEqual((await b.list())["fade_format"],"s_dimmer")
        result = await b.execute("update",{"rule_id":"x","fade_seconds":600})
        rule = result["rule"]
        self.assertEqual(rule["s_dimmer"]["transition_period"],600000)
        for k in ("sact","stime_opt","smin","soffset","wday","enable"):
            self.assertEqual(rule[k],old[k])
        self.assertNotIn("s_light",rule)
        turned = (await b.execute("enable",{"rule_id":"x"}))["rule"]
        self.assertEqual(turned["s_dimmer"]["transition_period"],600000)
        instant = (await b.execute("update",{"rule_id":"x","fade_seconds":0}))["rule"]
        self.assertEqual(instant["s_dimmer"]["transition_period"],1000)
        self.assertEqual(instant["soffset"],-30)
        self.assertEqual(instant["stime_opt"],2)
        self.assertEqual(instant["sact"],1)
        self.assertEqual(instant["enable"],1)
        created = (await b.execute("create",{"time":"20:00","turn_on":False,"fade_seconds":0}))["rule"]
        self.assertEqual(created["s_dimmer"]["transition_period"],1000)

    async def test_legacy_light_state_fade(self):
        fake=FakeDevice(False)
        fake.rules=[{"id":"x","enable":1,"sact":2,"s_light":{"on_off":1,"brightness":70,"transition_period":5000}}]
        b=Backend(fake.rpc)
        r=(await b.execute("update",{"rule_id":"x","fade_seconds":60}))["rule"]
        self.assertEqual(r["s_light"],{"on_off":1,"brightness":70,"transition_period":60000})
        self.assertEqual(r["sact"],2)
        r=(await b.execute("update",{"rule_id":"x","fade_seconds":0}))["rule"]
        self.assertEqual(r["s_light"]["transition_period"],0)

    async def test_smart_fade_requires_native_field(self):
        fake = FakeDevice(True)
        b = Backend(fake.rpc,smart=True)
        self.assertFalse((await b.list())["supports_fade"])
        with self.assertRaisesRegex(ScheduleError,"not supported"):
            await b.execute("create",{"time":"18:00","turn_on":True,"fade_seconds":30})
        fake.rules = [{"id":"x","enable":True,"desired_states":{"on":True,"brightness":80,"transition_period":5000}}]
        self.assertTrue((await b.list())["supports_fade"])
        r = (await b.execute("update",{"rule_id":"x","fade_seconds":15}))["rule"]
        self.assertEqual(r["desired_states"],{"on":True,"brightness":80,"transition_period":15000})
        r=(await b.execute("update",{"rule_id":"x","fade_seconds":0}))["rule"]
        self.assertEqual(r["desired_states"]["transition_period"],0)

    async def test_fade_validation_and_read_back(self):
        b = Backend(FakeDevice(False).rpc,dimmer=True)
        for bad in (-1,3601,0.0005,"nan","invalid"):
            with self.assertRaises(ScheduleError):
                b.build({"turn_on":True,"fade_seconds":bad})
        with self.assertRaisesRegex(ScheduleError, "did not store fade"):
            b.verify({"s_light":{"on_off":1}},{"s_light":{"on_off":1,"transition_period":60000}})
        with self.assertRaisesRegex(ScheduleError,"not supported"):
            Backend(FakeDevice(False).rpc).build({"turn_on":False,"fade_seconds":15})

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
