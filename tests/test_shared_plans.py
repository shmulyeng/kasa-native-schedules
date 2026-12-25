"""Shared templates: native fan-out, ownership, mixed calendar actions."""
import asyncio
from collections import defaultdict
from copy import deepcopy
from datetime import datetime, timezone
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from test_backend import FakeDevice
from kasa_schedule.backend import Backend, ScheduleError
from kasa_schedule.calendar_engine import CalendarEngine
from kasa_schedule.shared_plans import calendar_templates, native_payloads, normalize_shared, owned_ids, preview_shared


def action(on=True, mode="weekly", **kw):
    a={"mode":mode,"turn_on":on,"time":"18:00" if on else "23:00","days":["fri"],**kw}
    if mode=="calendar":
        a.update(day_types=["shabbos"],reference="fixed",offset=0)
    return a


class TestSharedPlans(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.fakes={k:FakeDevice(False) for k in ("a","b")}
        self.backends={k:Backend(f.rpc,dimmer=k=="a") for k,f in self.fakes.items()}
        hass=SimpleNamespace(async_add_executor_job=self.executor)
        self.engine=CalendarEngine(hass,SimpleNamespace(async_save=AsyncMock()),
            lambda h,d,o:(SimpleNamespace(device_id=d),SimpleNamespace(device_id=d)),
            lambda d:self.backends[d.device_id],defaultdict(asyncio.Lock))
        self.settings={"enabled":False,"capacity":16,"time_zone":"America/New_York","latitude":40.1,
                       "longitude":-74.3,"elevation":15,"diaspora":True,"candle_offset":18,"havdalah_offset":72}
        self.engine.settings=lambda:self.settings
        self.draft={"name":"Evening lights","enabled":True,"targets":[{"device_id":"a"},{"device_id":"b"}],
                    "actions":[action(fade_seconds=600),action(False)]}

    async def executor(self,fn,*args):return fn(*args)

    async def test_fanout_fade_and_edit(self):
        manual=await self.backends["b"].execute("create",{"time":"10:00","turn_on":False,"days":["sun"]})
        res=await self.engine.execute("plan_save",{"plan":self.draft})
        p=res["plans"][0];pid=p["id"]
        self.assertEqual(p["fade_targets"],["a:"])
        self.assertEqual(len(self.fakes["a"].rules),2)
        self.assertEqual(len(self.fakes["b"].rules),3)
        self.assertEqual(self.fakes["a"].rules[0]["s_dimmer"]["transition_period"],600000)
        self.assertNotIn("s_dimmer",self.fakes["b"].rules[1])
        self.assertEqual(len(owned_ids(self.engine,"a:")),2)
        # Unchanged save does not write duplicate rules.
        edit={**self.draft,"id":pid}
        await self.engine.execute("plan_save",{"plan":edit})
        self.assertEqual(len(self.fakes["a"].rules),2)
        edit["targets"]=[{"device_id":"b"}]
        edit["actions"]=[action(time="19:30")]
        res=await self.engine.execute("plan_save",{"plan":edit})
        self.assertEqual(len(self.fakes["a"].rules),0)
        self.assertEqual(len(self.fakes["b"].rules),2)
        self.assertEqual(self.fakes["b"].rules[-1]["smin"],1170)
        await self.engine.execute("plan_delete",{"id":pid})
        self.assertEqual([r["id"] for r in self.fakes["b"].rules],[manual["id"]])
        self.assertEqual(self.engine.data["plans"],[])

    async def test_calendar_and_standard_combined(self):
        self.settings["enabled"]=True
        change={**self.draft,"enabled":False,"actions":[action(fade_seconds=60),action(False,"calendar",fade_seconds=300)]}
        with patch("kasa_schedule.shared_plans.Calendar",return_value=SimpleNamespace(protected=lambda at:False)):
            res=await self.engine.execute("plan_save",{"plan":change})
        p=res["plans"][0]
        self.assertEqual(len(self.fakes["a"].rules),1)
        self.assertEqual(len(self.fakes["b"].rules),1)
        children=calendar_templates(res["plans"])
        self.assertEqual(len(children),2)
        self.assertEqual(children[0]["fade_seconds"],300)
        self.assertNotIn("fade_seconds",children[1])
        self.assertFalse(children[0]["enabled"])
        self.assertEqual(len(native_payloads(p)),2)
        preview=preview_shared(p,self.settings,datetime(2027,4,14,tzinfo=timezone.utc),14)
        self.assertTrue(any(e["day_type"]=="Standard weekly" for e in preview["events"]))
        self.assertTrue(any("Shabbos" in e["day_type"] for e in preview["events"]))
        self.assertEqual(preview["errors"],[])

    async def test_capacity_and_uncertain_writes(self):
        self.settings["capacity"]=1
        with self.assertRaisesRegex(ScheduleError,"Insufficient"):
            await self.engine.execute("plan_save",{"plan":self.draft})
        self.assertEqual(self.engine.data["plans"],[])
        self.assertEqual(self.fakes["a"].rules,[])
        self.settings["capacity"]=16
        old=self.backends["a"].rpc
        async def fail(method, data):
            if method=="add_rule":raise RuntimeError("timeout")
            return await old(method,data)
        self.backends["a"].rpc=fail
        res=await self.engine.execute("plan_save",{"plan":self.draft})
        pid=res["plans"][0]["id"]
        self.assertIn(pid,res["plan_pending"])
        with self.assertRaisesRegex(ScheduleError,"uncertain"):
            await self.engine.execute("plan_retry",{"id":pid})
        self.assertEqual(self.fakes["b"].rules,[])
        self.backends["a"].rpc=old
        await self.engine.execute("plan_acknowledge",{"id":pid})
        res=await self.engine.execute("plan_retry",{"id":pid})
        self.assertNotIn(pid,res["plan_pending"])
        self.assertEqual(len(self.fakes["b"].rules),2)
        self.assertEqual(len(self.fakes["a"].rules),2)

    async def test_prevents_external_edit_and_bulk_delete(self):
        res=await self.engine.execute("plan_save",{"plan":self.draft})
        p=res["plans"][0]
        with self.assertRaisesRegex(ScheduleError,"shared template"):
            await self.engine.execute("delete_all_schedules",{"device_id":"a"})
        self.fakes["a"].rules[0]["smin"]=5
        with self.assertRaisesRegex(ScheduleError,"edited outside"):
            await self.engine.execute("plan_delete",{"id":p["id"]})
        self.assertEqual(len(self.fakes["a"].rules),2)
        self.assertEqual(len(self.fakes["b"].rules),2)
