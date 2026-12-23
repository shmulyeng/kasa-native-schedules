"""Persist calendar templates and reconcile only verified, owned native rules."""
import asyncio
from copy import deepcopy
from datetime import datetime, timezone, timedelta
from uuid import uuid4

from .backend import ScheduleError
from .jewish import Calendar, defaults, plan, programming_horizon, validate_template, normalize_template

def target_key(device_id, outlet=None):
    return f"{device_id}:{outlet or ''}"


class CalendarEngine:
    def __init__(self, hass, store, resolve, make_backend, locks):
        self.hass, self.store, self.resolve, self.make_backend, self.locks = hass, store, resolve, make_backend, locks
        self.lock = asyncio.Lock()
        self.data = {"settings": {}, "templates": [], "owned": {}, "pending": {}, "status": {}}

    async def load(self):
        saved = await self.store.async_load()
        if saved:
            self.data.update(saved)
        # IDs and native ownership records are unchanged. Normalize legacy
        # shortcuts in memory and persist with the next ordinary save.
        self.data["templates"] = [normalize_template(t) for t in self.data["templates"]]

    async def save(self):
        await self.store.async_save(deepcopy(self.data))

    def settings(self):
        entries = {domain: [e for e in self.hass.config_entries.async_entries(domain)
                            if not getattr(e,"disabled_by",None)]
                   for domain in ("jewish_calendar","yidcal")}
        return {**defaults(entries,self.hass.config), **self.data["settings"]}

    def snapshot(self):
        return {"settings":self.settings(),"templates":deepcopy(self.data["templates"]),
                "status":deepcopy(self.data["status"]),"owned":deepcopy(self.data["owned"]),
                "pending":list(self.data["pending"])}

    async def execute(self, action, data):
        async with self.lock:
            if action == "calendar_get": return self.snapshot()
            if action == "calendar_settings":
                self.data["settings"].update(data)
                await self.save()
                return self.snapshot()
            settings = self.settings()
            if action == "calendar_acknowledge":
                # The admin must inspect the native rule list and remove any uncertain duplicate first.
                self.data["pending"].pop(data["target"],None)
                await self.save()
                return self.snapshot()
            if action == "calendar_preview":
                calendar = await self.hass.async_add_executor_job(Calendar, settings)
                templates = deepcopy(self.data["templates"])
                if data.get("template"):
                    rule = {**data["template"],"id":data["template"].get("id") or "preview","enabled":True}
                    validate_template(rule)
                    rule = normalize_template(rule)
                    templates = [t for t in templates if t["id"] != rule["id"]] + [rule]
                now = datetime.now(timezone.utc)
                return await self.hass.async_add_executor_job(plan,calendar,templates,now,data.get("days",14))
            if action == "calendar_sync": return await self._sync()
            if not settings["enabled"] and action != "calendar_delete":
                raise ScheduleError("Enable Jewish calendar scheduling first")
            if action == "calendar_save":
                rule = dict(data["template"])
                validate_template(rule)
                rule = normalize_template(rule)
                rule_id = rule.get("id")
                if rule_id and not any(t["id"] == rule_id for t in self.data["templates"]):
                    raise ScheduleError("Calendar template no longer exists")
                rule["id"] = rule_id or uuid4().hex
                self.resolve(self.hass, rule["device_id"], rule.get("outlet"))
                self.data["templates"] = [t for t in self.data["templates"] if t["id"] != rule["id"]] + [rule]
            elif action == "calendar_delete":
                self.data["templates"] = [t for t in self.data["templates"] if t["id"] != data["id"]]
            else:
                raise ScheduleError("Unknown calendar action")
            await self.save()
            return self.snapshot()

    async def auto_sync(self, _now=None):
        if not self.settings()["auto_sync"] or self.lock.locked():
            return
        async with self.lock:
            await self._sync()

    async def _sync(self):
        settings = self.settings()
        if not self.data["templates"] and not self.data["owned"] and not self.data["pending"]:
            return self.snapshot()
        calendar = await self.hass.async_add_executor_job(Calendar, settings)
        now = datetime.now(timezone.utc)
        if await self.hass.async_add_executor_job(calendar.protected, now):
            return {**self.snapshot(),"message":"No device writes during Shabbos or Yom Tov. Try again after Havdalah."}
        if settings["time_zone"] != self.hass.config.time_zone:
            raise ScheduleError("Calendar timezone differs from Home Assistant. Align the timezones before programming device-local times.")
        groups = {}
        for t in self.data["templates"]:
            key = target_key(t["device_id"],t.get("outlet"))
            groups.setdefault(key, {"device_id":t["device_id"],"outlet":t.get("outlet"),"templates":[]})["templates"].append(t)
        for key, owned in self.data["owned"].items():
            groups.setdefault(key, {"device_id":owned["device_id"],"outlet":owned.get("outlet"),"templates":[]})
        for key, pending in self.data["pending"].items():
            groups.setdefault(key, {"device_id":pending["device_id"],"outlet":pending.get("outlet"),"templates":[]})
        horizon = await self.hass.async_add_executor_job(programming_horizon,calendar,now)
        for key, group in groups.items():
            try:
                if key in self.data["pending"]:
                    raise ScheduleError("A previous native write could not be verified. Inspect the device rules before further calendar programming.")
                desired = await self.hass.async_add_executor_job(plan,calendar,group["templates"] if settings["enabled"] else [],now,horizon)
                if desired["errors"]: raise ScheduleError("; ".join(desired["errors"]))
                parent, device = self.resolve(self.hass,group["device_id"],group["outlet"])
                async with self.locks[str(parent.device_id)]:
                    async with asyncio.timeout(90):
                        status = await self.reconcile(key,group,desired["events"],settings,calendar,now)
                self.data["status"][key] = status
            except Exception as exc:
                self.data["status"][key] = {"error":str(exc)}
            await self.save()
        return self.snapshot()

    async def reconcile(self,key,group,events,settings,calendar,now):
        """Check capacity and ownership before editing any device. Never touch manual rules."""
        _,device = self.resolve(self.hass,group["device_id"],group["outlet"])
        backend = self.make_backend(device)
        response = await backend.list()
        native = {str(r["id"]):r for r in response["rules"] if "id" in r}
        if len(native) != len(response["rules"]):
            raise ScheduleError("Device returned missing or duplicate native rule IDs")
        if response.get("scheduler_enabled") in (False,0) and events:
            raise ScheduleError("Device scheduler is disabled; enable it manually first")
        owned = self.data["owned"].setdefault(key,{"device_id":group["device_id"],"outlet":group["outlet"],"rules":{}})
        records = owned["rules"]
        # IDs are only trusted as long as the device rule matches the stored raw rule.
        for event_key, record in list(records.items()):
            actual = native.get(record["id"])
            if actual is None:
                records.pop(event_key)
                continue
            expected = record["raw"]
            # A one-time rule may become disabled after execution.
            expired = datetime.fromisoformat(record["when"]) < now
            if actual != expected and not (expired and {k:v for k,v in actual.items() if k!="enable"} ==
                                            {k:v for k,v in expected.items() if k!="enable"}):
                raise ScheduleError("A calendar-managed native rule was edited outside this integration. No rules changed.")
        wanted = {e["key"]:e for e in events}
        def matches(record, event):
            return (record["turn_on"],record.get("fade_seconds")) == (event["turn_on"],event.get("fade_seconds"))
        remove = [k for k,r in records.items() if k not in wanted or not matches(r,wanted[k])]
        add = [e for k,e in wanted.items() if k not in records or k in remove]
        manual = [r for rid,r in native.items() if rid not in {v["id"] for v in records.values()}]
        if len(native)-len(remove)+len(add) > (response.get("max_rules") or settings["capacity"]):
            raise ScheduleError("Not enough device schedule slots. No new rules programmed; shorten the number of calendar actions or free slots.")
        # Reject manual rules with an exact conflicting action/time. Solar rules or
        # unrelated weekly rules cannot safely be inferred; display a prominent warning.
        for event in events:
            day = datetime.fromisoformat(event["when"])
            minute = day.hour*60+day.minute
            sunday_index = (day.weekday()+1)%7
            for rule in manual:
                if not rule.get("enable"): continue
                if response.get("protocol") == "smart":
                    on = rule.get("desired_states",{}).get("on")
                    if on is None: on = {"on":True,"off":False}.get(rule.get("s_action"))
                    same_time = rule.get("s_type") == "normal" and rule.get("s_min") == minute
                    same_day = (rule.get("mode") == "repeat" and (int(rule.get("week_day",0)) & (1<<sunday_index))) or (
                        rule.get("mode") == "once" and (rule.get("year"),rule.get("month"),rule.get("day")) == (day.year,day.month,day.day))
                else:
                    on = {0:False,1:True}.get(rule.get("sact"))
                    if rule.get("sact")==2: on = bool(rule.get("s_light",{}).get("on_off"))
                    same_time = rule.get("stime_opt")==0 and rule.get("smin")==minute
                    same_day = (rule.get("repeat")==1 and len(rule.get("wday",[]))==7 and rule["wday"][sunday_index]) or (
                        rule.get("repeat")==0 and (rule.get("year"),rule.get("month"),rule.get("day")) == (day.year,day.month,day.day))
                if same_time and same_day and (on is None or on != event["turn_on"]):
                    raise ScheduleError("An existing manual native rule conflicts with a calendar action. No changes made.")
        warnings = ["Existing native rules still run independently, even on excluded days. Remove overlapping manual weekly schedules yourself."] if manual and events else []
        await self.save()
        # Device calls are not atomic. Every successful mutation is journalled.
        async def check_write_window():
            local_now = datetime.now(timezone.utc)
            if await self.hass.async_add_executor_job(calendar.protected,local_now):
                raise ScheduleError("Programming paused at the start of Shabbos or Yom Tov")
        async def remove_one(event_key):
            await check_write_window()
            record = records[event_key]
            await backend.execute("delete",{"rule_id":record["id"]})
            records.pop(event_key)
            await self.save()
        # Remove changes that could otherwise trigger an old action at the same time.
        for event_key in remove:
            await remove_one(event_key)
        for event in add:
            await check_write_window()
            if datetime.fromisoformat(event["when"]) <= datetime.now(timezone.utc):
                raise ScheduleError("An event became due during programming; refresh the preview")
            payload = {"name":"Calendar "+event["template_id"][:8],"date":event["date"],"time":event["time"],
                       "turn_on":event["turn_on"],"enabled":True}
            if "fade_seconds" in event: payload["fade_seconds"]=event["fade_seconds"]
            self.data["pending"][key] = {"device_id":group["device_id"],"outlet":group["outlet"],"event":event}
            await self.save()
            result = await backend.execute("create",payload)
            records[event["key"]] = {**event,"id":result["id"],"raw":result["rule"]}
            self.data["pending"].pop(key)
            await self.save()
        final = await backend.list()
        stored = {str(r.get("id")):r for r in final["rules"]}
        if any(stored.get(record["id"]) != record["raw"] for record in records.values()):
            raise ScheduleError("Final device read-back does not match programmed native rules")
        return {"programmed":len(events),"through":events[-1]["when"] if events else None,
                "checked_at":datetime.now(timezone.utc).isoformat(),"warnings":warnings}
