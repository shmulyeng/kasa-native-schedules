"""Persist calendar templates and reconcile only verified, owned native rules."""
import asyncio
from copy import deepcopy
from contextlib import AsyncExitStack
from datetime import datetime, timezone, timedelta
from uuid import uuid4

from .backend import ScheduleError
from .shared_plans import (normalize_shared, calendar_templates, preview_shared, apply_plan, shared_targets, unready_shared_targets, owned_ids as plan_owned_ids)
from .jewish import Calendar, defaults, plan, programming_horizon, validate_template, normalize_template

def target_key(device_id, outlet=None):
    return f"{device_id}:{outlet or ''}"


class CalendarEngine:
    def __init__(self, hass, store, resolve, make_backend, locks):
        self.hass, self.store, self.resolve, self.make_backend, self.locks = hass, store, resolve, make_backend, locks
        self.lock = asyncio.Lock()
        self.data = {"settings": {}, "templates": [], "owned": {}, "pending": {}, "status": {}, "plans": [], "plan_native": {}, "plan_pending": {}, "plan_status": {}}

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
                "pending":list(self.data["pending"]), "plans":deepcopy(self.data["plans"]),
                "plan_native":deepcopy(self.data["plan_native"]), "plan_pending":list(self.data["plan_pending"]),
                "plan_status":deepcopy(self.data["plan_status"])}

    async def execute(self, action, data):
        async with self.lock:
            if action in ("copy_schedules","delete_all_schedules"):
                return await self.bulk(action,data)
            if action == "calendar_get": return self.snapshot()
            if action.startswith("plan_"):
                return await self.shared(action,data)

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
                templates = deepcopy(self.data["templates"]) + calendar_templates(self.data["plans"])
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

    async def shared(self, action, data):
        p = deepcopy(next((p for p in self.data["plans"] if p["id"]==data.get("id",data.get("plan",{}).get("id"))),None))
        if action in ("plan_save","plan_preview"):
            draft = normalize_shared(data["plan"])
            if "id" in draft and not p:
                raise ScheduleError("Shared template no longer exists")
            draft["id"] = draft.get("id") or uuid4().hex
            if action == "plan_preview":
                return await self.hass.async_add_executor_job(preview_shared,draft,self.settings(),datetime.now(timezone.utc),14)
            await apply_plan(self,draft)
        elif not p:
            raise ScheduleError("Shared template no longer exists")
        elif action == "plan_delete":
            p["deleting"] = True
            await apply_plan(self,p)
        elif action == "plan_retry":
            await apply_plan(self,p)
        elif action == "plan_acknowledge":
            # Administrator has inspected rules and removed any unverified duplicate.
            self.data["plan_pending"].pop(p["id"],None)
            await self.save()
        else:
            raise ScheduleError("Unknown template action")
        return self.snapshot()

    async def bulk(self, action, data):
        """Perform explicitly selected bulk mutations with fresh reads and ordered locks."""
        device_id,outlet = data["device_id"],data.get("outlet")
        key = target_key(device_id,outlet)
        if shared_targets(self,key) and action=="delete_all_schedules":
            raise ScheduleError("This device belongs to a shared template. Remove it from the template first; other devices will not be changed.")
        if shared_targets(self,key) and action=="copy_schedules" and not data.get("rule_id") and not data.get("template_id"):
            raise ScheduleError("This device belongs to a shared template. Add the destination to the template first.")
        parent,device = self.resolve(self.hass,device_id,outlet)
        templates = [t for t in self.data["templates"] if target_key(t["device_id"],t.get("outlet"))==key]
        owned = self.data["owned"].get(key,{}).get("rules",{})
        owned_ids = {str(r["id"]) for r in owned.values()} | plan_owned_ids(self,key)
        keys = {str(parent.device_id)}
        if key in self.data["pending"]:
            raise ScheduleError("A previous calendar write is uncertain. Inspect native rules and acknowledge it before bulk changes.")
        if action == "copy_schedules":
            destination = data["destination"]
            dest_key = target_key(destination["device_id"],destination.get("outlet"))
            dest_parent,dest_device = self.resolve(self.hass,destination["device_id"],destination.get("outlet"))
            if key==dest_key or str(device.device_id)==str(dest_device.device_id):
                raise ScheduleError("Choose a different destination device or outlet")
            if dest_key in self.data["pending"]:
                raise ScheduleError("Destination has an uncertain calendar write; inspect it first")
            keys.add(str(dest_parent.device_id))
        async with AsyncExitStack() as stack:
            for parent_id in sorted(keys):
                await stack.enter_async_context(self.locks[parent_id])
            async with asyncio.timeout(180):
                backend = self.make_backend(device)
                source = await backend.list()
                rules = source["rules"]
                ids = {str(r["id"]) for r in rules if r.get("id") is not None}
                if len(ids)!=len(rules):
                    raise ScheduleError("Source returned missing or duplicate rule IDs")
                if action == "delete_all_schedules":
                    if owned or templates:
                        calendar = await self.hass.async_add_executor_job(Calendar,self.settings())
                        if await self.hass.async_add_executor_job(calendar.protected,datetime.now(timezone.utc)):
                            raise ScheduleError("Calendar-managed schedules cannot be removed during Shabbos or Yom Tov")
                    else:
                        calendar = None
                    # Remove templates first so automatic sync cannot recreate deleted schedules.
                    self.data["templates"] = [t for t in self.data["templates"] if t not in templates]
                    await self.save()
                    deleted = 0
                    try:
                        for rule in rules:
                            if calendar and await self.hass.async_add_executor_job(calendar.protected,datetime.now(timezone.utc)):
                                raise ScheduleError("Deletion paused at the start of Shabbos or Yom Tov")
                            rid = str(rule["id"])
                            await backend.execute("delete",{"rule_id":rid})
                            deleted += 1
                            for event,record in list(owned.items()):
                                if str(record["id"])==rid: owned.pop(event)
                            await self.save()
                        if (await backend.list())["rules"]:
                            raise ScheduleError("Some schedules remain on the device; refresh before retrying")
                    except Exception as exc:
                        self.data["status"][key]={"error":f"Delete all partially completed: {exc}"}
                        await self.save()
                        return {"deleted":deleted,"templates_deleted":len(templates),"error":f"{exc}. Refresh before retrying."}
                    self.data["owned"].pop(key,None)
                    self.data["status"].pop(key,None)
                    await self.save()
                    return {"deleted":deleted,"templates_deleted":len(templates)}
                # Managed instances are never copied; their calendar template is.
                native = [r for r in rules if str(r["id"]) not in owned_ids]
                if "rule_id" in data:
                    native = [r for r in native if str(r["id"])==data["rule_id"]]
                    templates = []
                    if not native: raise ScheduleError("Native schedule no longer exists or is calendar-managed")
                elif "template_id" in data:
                    templates = [t for t in templates if t["id"]==data["template_id"]]
                    native = []
                    if not templates: raise ScheduleError("Calendar schedule no longer exists")
                dest = self.make_backend(dest_device)
                current = await dest.list()
                prepared = []
                for rule in native:
                    try:
                        prepared.append(dest.copy_rule(rule,backend.smart,current["rules"]))
                    except ScheduleError as exc:
                        raise ScheduleError(f"{rule.get('name') or rule['id']}: {exc}. Nothing copied.") from exc
                if current.get("max_rules") and len(current["rules"])+len(prepared)>current["max_rules"]:
                    raise ScheduleError("Destination has insufficient schedule slots. Nothing copied.")
                copied_templates = []
                for t in templates:
                    if t.get("fade_seconds") not in (None,0) and not dest.fade_supported(current["rules"]):
                        raise ScheduleError(f"{t['name']}: destination does not support fade. Nothing copied.")
                    new = {**deepcopy(t),"device_id":destination["device_id"],"id":uuid4().hex}
                    new.pop("outlet",None)
                    if destination.get("outlet") is not None: new["outlet"]=destination["outlet"]
                    if not dest.fade_supported(current["rules"]) and new.get("fade_seconds")==0:
                        new.pop("fade_seconds")
                    copied_templates.append(new)
                copied = 0
                try:
                    for rule in prepared:
                        await dest.add_prepared(rule)
                        copied += 1
                except Exception as exc:
                    return {"copied":copied,"templates_copied":0,"error":f"{exc}. Refresh before retrying; a write may already have succeeded."}
                self.data["templates"].extend(copied_templates)
                await self.save()
                return {"copied":copied,"templates_copied":len(copied_templates)}

    async def auto_sync(self, _now=None):
        if not self.settings()["auto_sync"] or self.lock.locked():
            return
        async with self.lock:
            await self._sync()

    async def _sync(self):
        settings = self.settings()
        if not self.data["templates"] and not self.data["owned"] and not self.data["pending"] and not calendar_templates(self.data["plans"]):
            return self.snapshot()
        calendar = await self.hass.async_add_executor_job(Calendar, settings)
        now = datetime.now(timezone.utc)
        if await self.hass.async_add_executor_job(calendar.protected, now):
            return {**self.snapshot(),"message":"No device writes during Shabbos or Yom Tov. Try again after Havdalah."}
        if settings["time_zone"] != self.hass.config.time_zone:
            raise ScheduleError("Calendar timezone differs from Home Assistant. Align the timezones before programming device-local times.")
        groups = {}
        for t in self.data["templates"] + calendar_templates(self.data["plans"]):
            key = target_key(t["device_id"],t.get("outlet"))
            groups.setdefault(key, {"device_id":t["device_id"],"outlet":t.get("outlet"),"templates":[]})["templates"].append(t)
        for key, owned in self.data["owned"].items():
            groups.setdefault(key, {"device_id":owned["device_id"],"outlet":owned.get("outlet"),"templates":[]})
        for key, pending in self.data["pending"].items():
            groups.setdefault(key, {"device_id":pending["device_id"],"outlet":pending.get("outlet"),"templates":[]})
        horizon = await self.hass.async_add_executor_job(programming_horizon,calendar,now)
        unfinished = unready_shared_targets(self)
        for key, group in groups.items():
            try:
                if key in unfinished:
                    raise ScheduleError("Shared-template native programming is incomplete. Resolve it before calendar programming.")
                if key in self.data["pending"] or any(target_key(j["target"]["device_id"],j["target"].get("outlet"))==key for j in self.data["plan_pending"].values()):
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
