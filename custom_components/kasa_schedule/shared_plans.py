"""Shared schedule templates. Each action is programmed as a native device rule.

Weekly/dated rules are written immediately with verified ownership. Jewish
calendar actions are expanded into the existing rolling calendar planner.
"""
import asyncio
from contextlib import AsyncExitStack
from copy import deepcopy
from datetime import date, datetime, timedelta, timezone
from uuid import uuid4
from zoneinfo import ZoneInfo

from .backend import ScheduleError, day_values, fade_milliseconds, minutes
from .jewish import Calendar, plan, validate_template, REFERENCES
from .const import DAYS


def key(target):
    return f"{target['device_id']}:{target.get('outlet') or ''}"


def normalize_shared(value):
    p = deepcopy(value)
    if not isinstance(p.get("name"), str) or not p["name"].strip():
        raise ScheduleError("Enter a schedule name")
    if not p.get("targets") or len({key(t) for t in p["targets"]}) != len(p["targets"]):
        raise ScheduleError("Select distinct devices")
    if not 1 <= len(p.get("actions", [])) <= 2:
        raise ScheduleError("Choose one action or two actions")
    if len(p["actions"]) == 2 and p["actions"][0]["turn_on"] == p["actions"][1]["turn_on"]:
        raise ScheduleError("Two actions must be On and Off")
    for a in p["actions"]:
        mode = a["mode"]
        if mode not in ("weekly", "once", "calendar"):
            raise ScheduleError("Invalid action type")
        if "fade_seconds" in a:
            fade_milliseconds(a["fade_seconds"])
        if mode == "calendar":
            if a.get("reference") not in REFERENCES or not a.get("day_types"):
                raise ScheduleError("Choose Hebrew day types and a valid time reference")
            day_values(a.get("days",[]))
            validate_template(a)
        else:
            minutes(a.get("time",""))
            if mode == "weekly":
                day_values(a.get("days",[]))
            else:
                try:
                    date.fromisoformat(a["date"])
                except (ValueError, KeyError):
                    raise ScheduleError("Choose a valid local date") from None
    if len(p["actions"]) == 2:
        a,b = p["actions"]
        if (a["mode"]==b["mode"]=="weekly" and minutes(a["time"])==minutes(b["time"])
                and set(a["days"]) & set(b["days"])):
            raise ScheduleError("On and Off actions cannot occur at the same time on the same weekday")
        if (a["mode"]==b["mode"]=="once" and a["date"]==b["date"] and minutes(a["time"])==minutes(b["time"])):
            raise ScheduleError("On and Off actions cannot occur at the same time")
    return p


def calendar_templates(plans):
    """Stable IDs allow the existing calendar planner to reconcile after edits."""
    results = []
    for p in plans:
        if p.get("deleting"):
            continue
        for i, a in enumerate(p["actions"]):
            if a["mode"] != "calendar":
                continue
            for t in p["targets"]:
                v = {k: deepcopy(x) for k,x in a.items() if k not in ("mode", "fade_seconds")}
                v.update(t, id=f"{p['id']}-{i}-{key(t)}", name=p["name"], enabled=p["enabled"])
                if key(t) in p.get("fade_targets", []) and "fade_seconds" in a:
                    v["fade_seconds"] = a["fade_seconds"]
                results.append(v)
    return results


def native_payloads(p):
    desired = {}
    if p.get("deleting"):
        return desired
    for t in p["targets"]:
        for i,a in enumerate(p["actions"]):
            if a["mode"] == "calendar":
                continue
            payload = dict(name=p["name"][:55] + (" · On" if a["turn_on"] else " · Off"),
                           time=a["time"], turn_on=a["turn_on"], enabled=p["enabled"])
            if a["mode"] == "weekly":
                payload["days"] = a["days"]
            else:
                payload["date"] = a["date"]
            if key(t) in p.get("fade_targets", []) and "fade_seconds" in a:
                payload["fade_seconds"] = a["fade_seconds"]
            desired[f"{key(t)}|{i}"] = {"target": t, "payload": payload}
    return desired


def preview_shared(p, settings, now, days=14):
    zone = ZoneInfo(settings["time_zone"])
    start = now.astimezone(zone).date()
    events, errors = [], []
    if any(a["mode"] == "calendar" for a in p["actions"]):
        if not settings["enabled"]:
            raise ScheduleError("Enable Jewish calendar scheduling first")
        result = plan(Calendar(settings), calendar_templates([{**p, "enabled":True}]), now, days)
        events.extend(result["events"])
        errors.extend(result["errors"])
    for item in native_payloads({**p,"enabled":True}).values():
        t,a = item["target"],item["payload"]
        minute = minutes(a["time"])
        for n in range(days):
            d = start + timedelta(days=n)
            if "date" in a and a["date"] != d.isoformat():
                continue
            if "days" in a and DAYS[(d.weekday()+1)%7] not in a["days"]:
                continue
            when = datetime(d.year,d.month,d.day,minute//60,minute%60,tzinfo=zone)
            if when <= now:
                continue
            events.append({**t,"date":d.isoformat(),"time":when.strftime("%H:%M"),"when":when.isoformat(),
                           "day_type":"Standard weekly" if "days" in a else "One-time date",
                           "name":p["name"],"turn_on":a["turn_on"],
                           **({"fade_seconds":a["fade_seconds"]} if "fade_seconds" in a else {})})
    seen = {}
    for e in events:
        k = (key(e),e["when"])
        signature = e["turn_on"],e.get("fade_seconds")
        if k in seen and seen[k] != signature:
            errors.append(f"Conflicting actions at {e['when']} for {key(e)}")
        seen[k] = signature
    return {"events":sorted(events,key=lambda e:e["when"]), "errors":list(dict.fromkeys(errors))}


def owned_ids(engine, target):
    return {str(r["id"]) for records in engine.data.get("plan_native",{}).values()
            for r in records.values() if key(r["target"]) == target}


def unready_shared_targets(engine):
    unfinished = {pid for pid,status in engine.data.get("plan_status",{}).items()
                  if status == "Programming" or status.startswith("Partially programmed")}
    unfinished.update(engine.data.get("plan_pending",{}))
    result = {key(t) for p in engine.data.get("plans",[]) if p["id"] in unfinished for t in p["targets"]}
    result.update(key(r["target"]) for pid,records in engine.data.get("plan_native",{}).items()
                  if pid in unfinished for r in records.values())
    result.update(key(j["target"]) for j in engine.data.get("plan_pending",{}).values())
    return result


def shared_targets(engine, target):
    return (any(key(t)==target for p in engine.data.get("plans",[]) for t in p["targets"])
            or bool(owned_ids(engine,target))
            or any(key(j["target"])==target for j in engine.data.get("plan_pending",{}).values()))


async def apply_plan(engine, p):
    """Validate every target first; journal each native write before issuing it."""
    pid = p["id"]
    if engine.data["plan_pending"].get(pid):
        raise ScheduleError("A previous native write is uncertain. Inspect raw schedules and acknowledge before retrying.")
    old = engine.data["plan_native"].get(pid,{})
    targets = {key(r["target"]):r["target"] for r in old.values()}
    if not p.get("deleting"):
        targets.update({key(t):t for t in p["targets"]})
    settings = engine.settings()
    if not p.get("deleting") and p["enabled"] and any(a["mode"]=="calendar" for a in p["actions"]) and not settings["enabled"]:
        raise ScheduleError("Enable Jewish calendar scheduling first")
    if any(key(j["target"]) in targets for other,j in engine.data["plan_pending"].items() if other!=pid):
        raise ScheduleError("A selected device has an uncertain shared-template write. Inspect it before continuing.")
    if any(k in engine.data["pending"] for k in targets):
        raise ScheduleError("A selected device has an uncertain calendar write. Inspect it before continuing.")
    resolved = {k:engine.resolve(engine.hass,t["device_id"],t.get("outlet")) for k,t in targets.items()}
    async with AsyncExitStack() as stack:
        for parent in sorted({str(v[0].device_id) for v in resolved.values()}):
            await stack.enter_async_context(engine.locks[parent])
        async with asyncio.timeout(180):
            backends = {k:engine.make_backend(v[1]) for k,v in resolved.items()}
            states = {k:await b.list() for k,b in backends.items()}
            p["fade_targets"] = [key(t) for t in p["targets"] if key(t) in states and states[key(t)].get("supports_fade")]
            if not p.get("deleting") and p["enabled"] and any(a["mode"]=="calendar" for a in p["actions"]):
                upcoming = await engine.hass.async_add_executor_job(preview_shared,p,settings,datetime.now(timezone.utc),14)
                if upcoming["errors"]:
                    raise ScheduleError("; ".join(upcoming["errors"]))
            desired = native_payloads(p)
            for other in engine.data["plans"]:
                if other["id"]==pid:
                    continue
                for a in desired.values():
                    for b in native_payloads(other).values():
                        x,y=a["payload"],b["payload"]
                        if key(a["target"])!=key(b["target"]) or not x["enabled"] or not y["enabled"] or minutes(x["time"])!=minutes(y["time"]):
                            continue
                        if "date" in x and "date" in y:
                            same_day=x["date"]==y["date"]
                        elif "days" in x and "days" in y:
                            same_day=bool(set(x["days"]) & set(y["days"]))
                        else:
                            dated,weekly=(x,y) if "date" in x else (y,x)
                            same_day=DAYS[(date.fromisoformat(dated["date"]).weekday()+1)%7] in weekly["days"]
                        if same_day and (x["turn_on"],x.get("fade_seconds"))!=(y["turn_on"],y.get("fade_seconds")):
                            raise ScheduleError("Conflicting native action in shared template "+other["name"]+". No rules changed.")

            if any(a.get("fade_seconds")==1 for a in p["actions"]) and any(
                states[k].get("fade_format")=="s_dimmer" for k in p["fade_targets"]):
                raise ScheduleError("Choose Instant instead of 1 second when a legacy dimmer is selected")
            # Refuse externally changed rules. Ignore only enabled bit on expired one-time rules.
            for slot,r in old.items():
                actual = next((x for x in states[key(r["target"])]["rules"] if str(x.get("id"))==r["id"]),None)
                expired = "date" in r["payload"] and (r["payload"]["date"]+"T"+r["payload"]["time"][:5]) <= datetime.now(ZoneInfo(settings["time_zone"])).strftime("%Y-%m-%dT%H:%M")
                if actual is not None and actual != r["raw"] and not (expired and
                    {k:v for k,v in actual.items() if k!="enable"}=={k:v for k,v in r["raw"].items() if k!="enable"}):
                    raise ScheduleError("A shared template rule was edited outside the integration. No rules changed.")
            remove = [slot for slot,r in old.items() if slot not in desired or desired[slot]["payload"]!=r["payload"]]
            add = [slot for slot in desired if slot not in old or slot in remove]
            # Missing old rules are safe to restore unless an expired once rule.
            for slot,r in old.items():
                if slot in desired and slot not in remove and not any(str(x.get("id"))==r["id"] for x in states[key(r["target"])]["rules"]):
                    if r["payload"].get("date","9999-12-31") >= datetime.now(ZoneInfo(settings["time_zone"])).date().isoformat():
                        remove.append(slot);add.append(slot)
            prepared = {}
            for k,b in backends.items():
                existing = states[k]["rules"]
                removed = sum(1 for slot in remove if key(old[slot]["target"])==k and any(str(x.get("id"))==old[slot]["id"] for x in existing))
                added = [desired[s]["payload"] for s in add if key(desired[s]["target"])==k]
                if len(existing)-removed+len(added) > (states[k].get("max_rules") or settings.get("capacity",16)):
                    raise ScheduleError("Insufficient native schedule slots on " + k + ". No rules changed.")
                for slot in add:
                    if key(desired[slot]["target"]) != k:
                        continue
                    payload = desired[slot]["payload"]
                    rule = b.build(payload,native_fade_field=b.fade_format(existing))
                    if b.smart and "fade_seconds" not in payload and existing and "s_action" in existing[0] and "desired_states" not in existing[0]:
                        rule["s_action"] = "on" if payload["turn_on"] else "off"
                        rule.pop("desired_states",None)
                    prepared[slot] = rule
            # Respect the existing calendar write protection when calendar is enabled.
            if (remove or add) and settings["enabled"]:
                cal = await engine.hass.async_add_executor_job(Calendar,settings)
                if await engine.hass.async_add_executor_job(cal.protected,datetime.now(timezone.utc)):
                    raise ScheduleError("Template writes are paused during Shabbos or Yom Tov")
            else:
                cal = None
            engine.data["plans"] = [q for q in engine.data["plans"] if q["id"]!=pid]+[p]
            records = engine.data["plan_native"].setdefault(pid,{})
            engine.data["plan_status"][pid] = "Programming"
            await engine.save()
            try:
                async def mutate(slot, kind, target, fields):
                    if cal and await engine.hass.async_add_executor_job(cal.protected,datetime.now(timezone.utc)):
                        raise ScheduleError("Programming paused at the start of Shabbos or Yom Tov")
                    engine.data["plan_pending"][pid] = {"slot":slot,"kind":kind,"target":target}
                    await engine.save()
                    backend=backends[key(target)]
                    return await backend.add_prepared(fields) if kind=="create" else await backend.execute(kind,fields)
                for slot in remove:
                    r=records[slot]
                    if any(str(x.get("id"))==r["id"] for x in states[key(r["target"])]["rules"]):
                        await mutate(slot,"delete",r["target"],{"rule_id":r["id"]})
                    records.pop(slot)
                    engine.data["plan_pending"].pop(pid,None)
                    await engine.save()
                for slot in add:
                    r=desired[slot]
                    result=await mutate(slot,"create",r["target"],prepared[slot])
                    records[slot]={**r,"id":str(result["id"]),"raw":result["rule"]}
                    engine.data["plan_pending"].pop(pid,None)
                    await engine.save()
            except Exception as exc:
                engine.data["plan_status"][pid] = f"Partially programmed: {exc}. Inspect device schedules before retrying."
                await engine.save()
                return
            if p.get("deleting"):
                engine.data["plans"] = [q for q in engine.data["plans"] if q["id"]!=pid]
                engine.data["plan_native"].pop(pid,None)
                engine.data["plan_status"].pop(pid,None)
            else:
                engine.data["plan_status"][pid] = "Native actions verified; Jewish calendar actions program at next safe sync" if any(a["mode"]=="calendar" for a in p["actions"]) else "Native actions verified"
                disabled = [k for k,v in states.items() if v.get("scheduler_enabled") in (False,0) and any(key(r["target"])==k for r in desired.values())]
                if disabled and p["enabled"]:
                    engine.data["plan_status"][pid] += "; device scheduler disabled on " + ", ".join(disabled)

            await engine.save()
