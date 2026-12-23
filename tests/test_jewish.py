"""Offline calendar planner and ownership regression tests."""
from datetime import datetime, date, time, timedelta, timezone
from pathlib import Path
from types import ModuleType, SimpleNamespace
import sys
import unittest
from unittest.mock import AsyncMock
import asyncio
import importlib.util

package = sys.modules.setdefault("kasa_schedule",ModuleType("kasa_schedule"))
package.__path__ = [str(Path(__file__).resolve().parents[1]/"custom_components/kasa_schedule")]
from kasa_schedule.jewish import Calendar, defaults, plan, programming_horizon
from kasa_schedule.calendar_engine import CalendarEngine
from kasa_schedule.backend import Backend, ScheduleError
from test_backend import FakeDevice

class FakeCalendar(Calendar):
    zone = timezone.utc
    def __init__(self,holidays=()):
        self.holidays=set(holidays)
    def info(self,day):
        return SimpleNamespace(is_shabbat=day.weekday()==5,is_yom_tov=day in self.holidays,holidays=[])
    def zmanim(self,day):
        def at(h,m=0):return datetime.combine(day,time(h,m),self.zone)
        return SimpleNamespace(zmanim={"shkia":SimpleNamespace(local=at(16,30)),
                                      "netz_hachama":SimpleNamespace(local=at(7)),
                                      "chatzot_hayom":SimpleNamespace(local=at(12))},
                               candle_lighting=at(16,12),havdalah=at(17,42),
                               issur_melacha_in_effect=lambda now:False)

def template(id,day_type,days,reference="fixed",turn_on=True,offset=0):
    return {"id":id,"name":id,"device_id":"a","day_type":day_type,"days":days,"reference":reference,
            "turn_on":turn_on,"time":"18:00","offset":offset,"enabled":True}

class TestJewish(unittest.TestCase):
    def test_config_default_and_precedence(self):
        config=SimpleNamespace(time_zone="America/New_York",latitude=40.,longitude=-74.,elevation=5)
        self.assertFalse(defaults({},config)["enabled"])
        self.assertTrue(defaults({},config)["diaspora"])
        yid=SimpleNamespace(data={"is_in_israel":True},options={"havdalah_offset":72})
        native=SimpleNamespace(data={"diaspora":True},options={"candle_lighting_minutes_before_sunset":18})
        self.assertFalse(defaults({"yidcal":[yid]},config)["diaspora"])
        self.assertEqual(defaults({"yidcal":[yid]},config)["havdalah_offset"],72)
        self.assertTrue(defaults({"jewish_calendar":[native],"yidcal":[yid]},config)["diaspora"])

    def test_wednesday_erev_yom_tov_excludes_regular(self):
        cal=FakeCalendar([date(2027,4,22),date(2027,4,23)])
        start=datetime(2027,4,14,tzinfo=timezone.utc)
        regular=template("regular","regular",["wed"])
        special=template("erev","erev",["wed","fri"],"sunset",offset=-60)
        result=plan(cal,[regular,special],start,14)
        events=result["events"]
        self.assertIn(("2027-04-14","18:00"),[(e["date"],e["time"]) for e in events])
        wed=[e for e in events if e["date"]=="2027-04-21"]
        self.assertEqual([(e["name"],e["time"]) for e in wed],[("erev","15:30")])
        self.assertIn("erev_shabbos",cal.classify(date(2027,4,23))[0])
        self.assertNotIn("motzei",cal.classify(date(2027,4,23))[0])
        self.assertIn("motzei_shabbos",cal.classify(date(2027,4,24))[0])
        self.assertNotIn("erev_yom_tov",cal.classify(date(2027,4,22))[0])
        self.assertGreaterEqual(programming_horizon(cal,datetime(2027,4,16,tzinfo=timezone.utc)),9)

    @unittest.skipUnless(importlib.util.find_spec("hdate"),"hdate not installed")
    def test_actual_pesach_calendar(self):
        settings={"time_zone":"America/New_York","latitude":40.1,"longitude":-74.3,
                  "elevation":15,"diaspora":True,"candle_offset":18,"havdalah_offset":72}
        cal=Calendar(settings)
        self.assertIn("regular",cal.classify(date(2027,4,14))[0])
        self.assertIn("erev_yom_tov",cal.classify(date(2027,4,21))[0])
        self.assertIn("yom_tov",cal.classify(date(2027,4,23))[0])
        self.assertNotIn("yom_tov",Calendar({**settings,"diaspora":False}).classify(date(2027,4,23))[0])
        self.assertTrue(cal.protected(datetime(2027,4,22,18,tzinfo=timezone.utc)))
        rule=template("erev","erev",["wed"],"sunset",offset=-60)
        result=plan(cal,[rule],datetime(2027,4,14,tzinfo=timezone.utc),14)
        self.assertEqual(result["events"][0]["date"],"2027-04-21")
        self.assertEqual(result["events"][0]["time"],"18:42")

    def test_conflicting_actions_and_duplicate_deduplication(self):
        cal=FakeCalendar()
        start=datetime(2027,4,14,tzinfo=timezone.utc)
        on=template("one","regular",["wed"])
        same=template("two","regular",["wed"])
        off=template("three","regular",["wed"],turn_on=False)
        self.assertEqual(len(plan(cal,[on,same],start,1)["events"]),1)
        self.assertTrue(plan(cal,[on,off],start,1)["errors"])

class TestEngine(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.fake=FakeDevice(False)
        self.backend=Backend(self.fake.rpc)
        self.hass=SimpleNamespace(async_add_executor_job=self.executor)
        self.store=SimpleNamespace(async_save=AsyncMock())
        self.engine=CalendarEngine(self.hass,self.store,
            lambda h,d,o:(SimpleNamespace(device_id="a"),None),lambda d:self.backend,{})
        self.calendar=FakeCalendar()
        self.group={"device_id":"a","outlet":None}
        self.settings={"capacity":16}
        now=datetime.now(timezone.utc)
        self.now=now
        future=now+timedelta(days=1)
        self.event={"key":"event1","device_id":"a","outlet":None,"when":future.isoformat(),
            "date":future.date().isoformat(),"time":"18:00","turn_on":True,"template_id":"abc","name":"Calendar"}
    async def executor(self,fn,*args):return fn(*args)

    async def test_reconcile_keeps_manual_rules_and_is_idempotent(self):
        self.fake.rules=[{"id":"manual","enable":0,"name":"Manual"}]
        status=await self.engine.reconcile("a:",self.group,[self.event],self.settings,self.calendar,self.now)
        self.assertEqual(status["programmed"],1)
        self.assertEqual(len(self.fake.rules),2)
        await self.engine.reconcile("a:",self.group,[self.event],self.settings,self.calendar,self.now)
        self.assertEqual(len(self.fake.rules),2)
        await self.engine.reconcile("a:",self.group,[],self.settings,self.calendar,self.now)
        self.assertEqual([r["id"] for r in self.fake.rules],["manual"])
    async def test_capacity_rejected_before_writes(self):
        self.fake.rules=[{"id":"manual","enable":0}]
        with self.assertRaisesRegex(ScheduleError,"Not enough"):
            await self.engine.reconcile("a:",self.group,[self.event],{"capacity":1},self.calendar,self.now)
        self.assertFalse(any(method=="add_rule" for method,_ in self.fake.calls))

    async def test_external_edit_blocks_cleanup(self):
        await self.engine.reconcile("a:",self.group,[self.event],self.settings,self.calendar,self.now)
        self.fake.rules[0]["smin"]=1
        with self.assertRaisesRegex(ScheduleError,"edited outside"):
            await self.engine.reconcile("a:",self.group,[],self.settings,self.calendar,self.now)
        self.assertEqual(len(self.fake.rules),1)
    async def test_failed_creation_preserves_pending_journal(self):
        original=self.fake.rpc
        async def fail(method,data):
            if method=="add_rule":raise RuntimeError("timeout")
            return await original(method,data)
        self.backend.rpc=fail
        with self.assertRaisesRegex(RuntimeError,"timeout"):
            await self.engine.reconcile("a:",self.group,[self.event],self.settings,self.calendar,self.now)
        self.assertIn("a:",self.engine.data["pending"])

if __name__=="__main__":unittest.main()
