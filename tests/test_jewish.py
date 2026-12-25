"""Offline calendar planner and ownership regression tests."""
from datetime import datetime, date, time, timedelta, timezone
from pathlib import Path
from types import ModuleType, SimpleNamespace
import sys
import unittest
from unittest.mock import AsyncMock, patch
from zoneinfo import ZoneInfo
from collections import defaultdict
import asyncio
import importlib.util

package = sys.modules.setdefault("kasa_schedule",ModuleType("kasa_schedule"))
package.__path__ = [str(Path(__file__).resolve().parents[1]/"custom_components/kasa_schedule")]
from kasa_schedule.jewish import Calendar, defaults, plan, programming_horizon, normalize_template, validate_template
from kasa_schedule.calendar_engine import CalendarEngine
from kasa_schedule.backend import Backend, ScheduleError
from test_backend import FakeDevice

class FakeCalendar(Calendar):
    zone = timezone.utc
    def __init__(self,holidays=(),candle=18,havdalah=72):
        self.holidays=set(holidays)
        self.candle_offset,self.havdalah_offset=candle,havdalah
    def info(self,day):
        return SimpleNamespace(is_shabbat=day.weekday()==5,is_yom_tov=day in self.holidays,holidays=[])
    def zmanim(self,day):
        def at(h,m=0):return datetime.combine(day,time(h,m),self.zone)
        return SimpleNamespace(zmanim={"shkia":SimpleNamespace(local=at(16,30)),
                                      "netz_hachama":SimpleNamespace(local=at(7)),
                                      "chatzot_hayom":SimpleNamespace(local=at(12))},
                               candle_lighting=(at(16,30)+timedelta(minutes=self.havdalah_offset) if day+timedelta(days=1) in self.holidays and (day in self.holidays or day.weekday()==5) else at(16,30)-timedelta(minutes=self.candle_offset)),
                               havdalah=at(16,30)+timedelta(minutes=self.havdalah_offset),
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
    def test_holiday_dropdown_matches_calendar_library(self):
        import re
        from hdate.holidays import HOLIDAYS
        source = (Path(__file__).resolve().parents[1] / "custom_components/kasa_schedule/frontend/panel.js").read_text()
        options = source.split("const HOLIDAY_GROUPS=")[1].split("const holidayLabel")[0]
        actual = dict(re.findall(r'\["([^"]+)","[^"]+"(?:,"(israel|diaspora)")?\]', options))
        self.assertEqual(set(actual), {h.name for h in HOLIDAYS})
        for region in ("israel", "diaspora"):
            self.assertEqual({k for k,v in actual.items() if not v or v == region},
                             {h.name for h in HOLIDAYS if not h.israel_diaspora or h.israel_diaspora.lower() == region})
        settings = {"time_zone":"America/New_York","latitude":40.1,"longitude":-74.3,
                    "elevation":15,"diaspora":True,"candle_offset":18,"havdalah_offset":72}
        rule = {**template("holiday","holiday",["sun","mon","tue","wed","thu","fri","sat"]),
                "holiday":"pesach_ii", "time":"12:00"}
        result = plan(Calendar(settings),[rule],datetime(2027,4,20,tzinfo=timezone.utc),7)
        self.assertEqual([e["date"] for e in result["events"]], ["2027-04-23"])
        self.assertEqual(plan(Calendar({**settings,"diaspora":False}),[rule],
                              datetime(2027,4,20,tzinfo=timezone.utc),7)["events"], [])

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
        # Real Pesach day two is Friday; overlap ends at candle lighting.
        friday=date(2027,4,23)
        boundary=cal.zmanim(friday).candle_lighting
        self.assertTrue({"yom_tov","erev_shabbos"} <= cal.classify_at(boundary-timedelta(minutes=1))[0])
        self.assertIn("shabbos",cal.classify_at(boundary)[0])
        self.assertNotIn("erev_shabbos",cal.classify_at(boundary)[0])
        self.assertNotIn("yom_tov",cal.classify_at(boundary)[0])
        saturday=date(2027,4,24)
        end=cal.zmanim(saturday).havdalah
        self.assertIn("shabbos",cal.classify_at(end-timedelta(minutes=1))[0])
        self.assertIn("motzei_shabbos",cal.classify_at(end)[0])
        rule=template("erev","erev",["wed"],"sunset",offset=-60)
        result=plan(cal,[rule],datetime(2027,4,14,tzinfo=timezone.utc),14)
        self.assertEqual(result["events"][0]["date"],"2027-04-21")
        self.assertEqual(result["events"][0]["time"],"18:42")

    def test_execution_time_boundaries(self):
        cal=FakeCalendar()
        def labels(day,h,m=0):
            return cal.classify_at(datetime(2027,4,day,h,m,tzinfo=timezone.utc))[0]
        self.assertIn("regular",labels(15,23))
        self.assertNotIn("erev_shabbos",labels(15,23,59))
        self.assertIn("erev_shabbos",labels(16,0))
        self.assertIn("erev_shabbos",labels(16,16,11))
        self.assertIn("shabbos",labels(16,16,12))
        self.assertNotIn("erev_shabbos",labels(16,23))
        self.assertIn("shabbos",labels(16,23))
        self.assertIn("shabbos",labels(17,17,41))
        self.assertNotIn("motzei_shabbos",labels(17,17,41))
        self.assertIn("motzei_shabbos",labels(17,17,42))
        self.assertNotIn("shabbos",labels(17,23))
        self.assertIn("regular",labels(18,0))
        changed=FakeCalendar(candle=30,havdalah=90)
        self.assertIn("shabbos",changed.classify_at(datetime(2027,4,16,16,5,tzinfo=timezone.utc))[0])
        self.assertIn("shabbos",changed.classify_at(datetime(2027,4,17,17,45,tzinfo=timezone.utc))[0])

    def test_erev_shabbos_starts_at_local_friday_midnight(self):
        cal=FakeCalendar()
        cal.zone=ZoneInfo("America/New_York")
        before=datetime(2027,4,16,3,59,tzinfo=timezone.utc)
        self.assertNotIn("erev",cal.classify_at(before)[0])
        self.assertIn("regular",cal.classify_at(before)[0])
        self.assertIn("erev_shabbos",cal.classify_at(before+timedelta(minutes=1))[0])
        rules=[{**template("thursday","erev_shabbos",["thu","fri"]),"time":"22:00"},
               {**template("midnight","erev_shabbos",["thu","fri"]),"time":"00:00"}]
        events=plan(cal,rules,before-timedelta(hours=3),2)["events"]
        self.assertEqual([(event["name"],event["date"]) for event in events],
                         [("midnight","2027-04-16")])

    def test_thursday_night_keeps_yom_tov_classification(self):
        cal=FakeCalendar([date(2027,4,23)])
        thursday=datetime(2027,4,22,23,tzinfo=timezone.utc)
        labels=cal.classify_at(thursday)[0]
        self.assertIn("yom_tov",labels)
        self.assertNotIn("regular",labels)
        self.assertNotIn("erev_shabbos",labels)
        self.assertTrue({"yom_tov","erev_shabbos"} <=
                        cal.classify_at(thursday+timedelta(hours=1))[0])

    def test_fixed_friday_night_and_saturday_night(self):
        start=datetime(2027,4,16,tzinfo=timezone.utc)
        cal=FakeCalendar()
        shabbos={**template("shabbos","shabbos",["fri","sat"]),"time":"23:00"}
        erev={**template("erev","erev_shabbos",["fri","sat"]),"time":"23:00"}
        motzei={**template("motzei","motzei_shabbos",["fri","sat"]),"time":"23:00"}
        out=plan(cal,[shabbos,erev,motzei],start,2)
        self.assertEqual([(e["name"],e["date"]) for e in out["events"]],[("shabbos","2027-04-16"),("motzei","2027-04-17")])
        self.assertFalse(out["errors"])
        self.assertFalse(plan(cal,[{**shabbos,"days":["sat"]}],start,2)["events"])

    def test_overlap_and_continuous_holy_days(self):
        cal=FakeCalendar([date(2027,4,23),date(2027,4,24),date(2027,4,25)])
        start=datetime(2027,4,23,tzinfo=timezone.utc)
        rule=normalize_template(template("overlap","erev",["fri"]))
        rule.update(day_types=["erev_shabbos","yom_tov"],time="12:00")
        out=plan(cal,[rule],start,1)
        self.assertEqual(len(out["events"]),1)
        self.assertEqual(out["events"][0]["matched_day_types"],["erev_shabbos","yom_tov"])
        self.assertEqual(out["events"][0]["day_type"],"Erev Shabbos · Yom Tov")
        def labels(d,h):return cal.classify_at(datetime(2027,4,d,h,tzinfo=timezone.utc))[0]
        self.assertTrue({"shabbos","yom_tov"} <= labels(24,12))
        self.assertTrue({"shabbos","yom_tov"} <= labels(24,17))
        self.assertIn("yom_tov",labels(24,23))
        self.assertNotIn("shabbos",labels(24,23))
        self.assertNotIn("motzei",labels(24,23))
        self.assertIn("motzei_yom_tov",labels(25,23))

    def test_relative_time_is_classified_after_offset(self):
        cal=FakeCalendar()
        start=datetime(2027,4,16,tzinfo=timezone.utc)
        rules=[template("before","erev_shabbos",["fri"],"sunset",offset=-60),
               template("after","shabbos",["fri"],"sunset",offset=60),
               template("at candle lighting","shabbos",["fri"],"candle_lighting"),
               template("at havdalah","motzei_shabbos",["sat"],"havdalah"),
               template("cross midnight","shabbos",["sat"],"sunset",offset=480)]
        out=plan(cal,rules,start,2)
        self.assertFalse(out["errors"])
        self.assertEqual([(e["name"],e["date"],e["time"]) for e in out["events"]],
            [("before","2027-04-16","15:30"),("at candle lighting","2027-04-16","16:12"),
             ("after","2027-04-16","17:30"),("cross midnight","2027-04-17","00:30"),
             ("at havdalah","2027-04-17","17:42")])

    def test_multi_day_template_migration_and_conflicts(self):
        old=template("same-id","holy",["fri"])
        new=normalize_template(old)
        self.assertEqual(new["day_types"],["shabbos","yom_tov"])
        self.assertEqual(new["id"],old["id"])
        self.assertNotIn("day_type",new)
        validate_template(new)
        with self.assertRaises(ScheduleError):validate_template({**new,"day_types":[]})
        cal=FakeCalendar([date(2027,4,23)])
        start=datetime(2027,4,23,tzinfo=timezone.utc)
        first={**new,"day_types":["erev_shabbos"],"time":"12:00"}
        second={**first,"id":"second","day_types":["yom_tov"]}
        self.assertEqual(len(plan(cal,[first,second],start,1)["events"]),1)
        self.assertTrue(plan(cal,[first,{**second,"turn_on":False}],start,1)["errors"])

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

class TestBulk(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.fakes = {"a":FakeDevice(False),"b":FakeDevice(True)}
        self.backends = {k:Backend(v.rpc,smart=v.smart) for k,v in self.fakes.items()}
        self.hass=SimpleNamespace(async_add_executor_job=self.executor)
        self.store=SimpleNamespace(async_save=AsyncMock())
        def resolve(h,d,o):
            return SimpleNamespace(device_id=d),SimpleNamespace(device_id=d)
        self.engine=CalendarEngine(self.hass,self.store,resolve,lambda d:self.backends[d.device_id],defaultdict(asyncio.Lock))
        self.engine.settings=lambda: {}
        self.native=(await self.backends["a"].execute("create",{"time":"18:30","turn_on":True,"days":["fri"],"enabled":False}))["id"]
        self.solar=(await self.backends["a"].execute("create",{"time":"18:30","turn_on":False,"days":["sat"]}))["id"]
        self.fakes["a"].rules[-1].update(stime_opt=2,soffset=-30)
        self.managed=(await self.backends["a"].execute("create",{"time":"22:30","turn_on":False,"date":"2027-04-23"}))["id"]
        self.engine.data["owned"]={"a:":{"rules":{"event":{"id":self.managed}}}}
        self.engine.data["templates"]=[normalize_template(template("cal","holy",["fri","sat"]))]
        self.original=(await self.backends["b"].execute("create",{"time":"12:00","turn_on":False}))["id"]
    async def executor(self,fn,*args):return fn(*args)
    async def test_copy_all_preserves_native_and_templates_without_instances(self):
        result=await self.engine.execute("copy_schedules",{"device_id":"a","destination":{"device_id":"b"}})
        self.assertEqual(result,{"copied":2,"templates_copied":1})
        self.assertEqual(len(self.fakes["a"].rules),3)
        self.assertEqual(len(self.fakes["b"].rules),3)
        self.assertEqual(self.fakes["b"].rules[0]["id"],self.original)
        self.assertFalse(self.fakes["b"].rules[1]["enable"])
        self.assertEqual(self.fakes["b"].rules[1]["week_day"],32)
        self.assertEqual(self.fakes["b"].rules[2]["s_type"],"sunset")
        self.assertEqual(self.fakes["b"].rules[2]["time_offset"],-30)
        new=self.engine.data["templates"][-1]
        self.assertEqual(new["device_id"],"b")
        self.assertNotEqual(new["id"],"cal")
        self.assertEqual(new["day_types"],["shabbos","yom_tov"])
    async def test_copy_single_and_template(self):
        result=await self.engine.execute("copy_schedules",{"device_id":"a","destination":{"device_id":"b"},"rule_id":self.native})
        self.assertEqual(result,{"copied":1,"templates_copied":0})
        result=await self.engine.execute("copy_schedules",{"device_id":"a","destination":{"device_id":"b"},"template_id":"cal"})
        self.assertEqual(result,{"copied":0,"templates_copied":1})
        with self.assertRaises(ScheduleError):
            await self.engine.execute("copy_schedules",{"device_id":"a","destination":{"device_id":"b"},"rule_id":self.managed})
        with self.assertRaises(ScheduleError):
            await self.engine.execute("copy_schedules",{"device_id":"a","destination":{"device_id":"a"}})
    async def test_copy_preflight_incompatible_fade(self):
        self.fakes["a"].rules[1]["s_dimmer"]={"transition_period":600000}
        with self.assertRaisesRegex(ScheduleError,"Nothing copied"):
            await self.engine.execute("copy_schedules",{"device_id":"a","destination":{"device_id":"b"}})
        self.assertEqual(len(self.fakes["b"].rules),1)
        self.assertEqual(len(self.engine.data["templates"]),1)
    async def test_delete_all_includes_templates_and_managed_rules(self):
        with patch("kasa_schedule.calendar_engine.Calendar",return_value=FakeCalendar()):
            result=await self.engine.execute("delete_all_schedules",{"device_id":"a"})
        self.assertEqual(result,{"deleted":3,"templates_deleted":1})
        self.assertFalse(self.fakes["a"].rules)
        self.assertFalse(self.engine.data["templates"])
        self.assertFalse(self.engine.data["owned"])
        self.assertEqual(len(self.fakes["b"].rules),1)
    async def test_delete_all_partial_failure_removes_templates_prevent_regeneration(self):
        original=self.fakes["a"].rpc
        async def fail(method,data):
            if method=="delete_rule" and data["id"]==self.solar:raise RuntimeError("offline")
            return await original(method,data)
        self.backends["a"].rpc=fail
        with patch("kasa_schedule.calendar_engine.Calendar",return_value=FakeCalendar()):
            result=await self.engine.execute("delete_all_schedules",{"device_id":"a"})
        self.assertEqual(result["deleted"],1)
        self.assertIn("offline",result["error"])
        self.assertFalse(self.engine.data["templates"])
        self.assertEqual(len(self.fakes["a"].rules),2)

if __name__=="__main__":unittest.main()
