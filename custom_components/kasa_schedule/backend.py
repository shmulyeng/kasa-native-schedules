"""Native schedule adapters. Never emulate schedules on the HA server."""
import asyncio
from copy import deepcopy
from datetime import date, time
from decimal import Decimal, InvalidOperation
from .const import DAYS


class ScheduleError(Exception):
    """A native schedule operation failed."""


def minutes(value):
    try:
        t = time.fromisoformat(str(value))
    except ValueError as exc:
        raise ScheduleError("Time must be HH:MM or HH:MM:00") from exc
    if t.second or t.microsecond or t.tzinfo:
        raise ScheduleError("Native schedules require local whole-minute times")
    return t.hour * 60 + t.minute


def day_values(days):
    if not days or any(day not in DAYS for day in days):
        raise ScheduleError("Choose at least one valid weekday")
    return [int(day in days) for day in DAYS]


def find_rule(rules, rule_id):
    for rule in rules:
        if str(rule.get("id")) == rule_id:
            return deepcopy(rule)
    raise ScheduleError(f"Schedule ID not found: {rule_id}")


def _bool(value):
    return value in (True, 1, "1", "true")


def fade_milliseconds(value):
    """Validate a duration in seconds, with millisecond precision."""
    try:
        ms = Decimal(str(value)) * 1000
        if not ms.is_finite() or not 0 <= ms <= 3600000 or ms != ms.to_integral_value():
            raise ValueError()
        return int(ms)
    except (InvalidOperation, ValueError) as exc:
        raise ScheduleError("Fade must be 0–3600 seconds, in whole milliseconds") from exc


def fade_field(rule, smart):
    """Detect the native format; HS220 stores transition separately from sact."""
    keys = ("desired_states",) if smart else ("s_dimmer", "s_light")
    for key in keys:
        state = rule.get(key)
        if isinstance(state, dict) and type(state.get("transition_period")) in (int, float):
            return key
    return None


class Backend:
    def __init__(self, rpc, smart=False, dimmer=False):
        self.rpc = rpc
        self.smart = smart
        self.dimmer = dimmer

    def fade_format(self, rules):
        # Prefer a format actually returned by the device. HS220 and other
        # legacy dimmers use s_dimmer, with an ordinary relay sact of 0 or 1.
        for r in rules:
            field = fade_field(r, self.smart)
            if field:
                return field
        return "s_dimmer" if not self.smart and self.dimmer else None

    def fade_supported(self, rules):
        return self.fade_format(rules) is not None

    async def list(self):
        if not self.smart:
            result = await self.rpc("get_rules", {})
            rules = result.get("rule_list")
            if not isinstance(rules, list):
                raise ScheduleError("Unexpected legacy rule list")
            return {"protocol": "iot", "rules": rules,
                    "scheduler_enabled": result.get("enable"),
                    "count": len(rules), "supports_fade": self.fade_supported(rules),
                    "fade_format": self.fade_format(rules)}
        rules = []
        for _ in range(128):
            result = await self.rpc("get_schedule_rules", {"start_index": len(rules)})
            page = result.get("rule_list")
            if not isinstance(page, list):
                raise ScheduleError("Unexpected SMART rule list")
            rules.extend(page)
            total = result.get("sum", result.get("total", len(rules)))
            if len(rules) >= total:
                return {"protocol": "smart", "rules": rules, "count": len(rules),
                        "max_rules": result.get("schedule_rule_max_count"),
                        "supports_fade": self.fade_supported(rules),
                        "fade_format": self.fade_format(rules)}
            if not page:
                raise ScheduleError("Incomplete SMART schedule pagination")
        raise ScheduleError("Too many schedule pages")

    def build(self, data, old=None, native_fade_field=None):
        rule = deepcopy(old) if old else {}
        if not old:
            if self.smart:
                rule.update(enable=True, mode="repeat", s_type="normal", s_min=0,
                            week_day=127, time_offset=0, desired_states={"on": False})
            else:
                rule.update(name="HA schedule", enable=1, repeat=1, wday=[1]*7,
                            stime_opt=0, smin=0, sact=0, etime_opt=-1,
                            emin=0, eact=-1, month=0, day=0, year=0,
                            latitude=0, longitude=0, force=0)
        if old and not self.smart:
            # IoT firmware can omit write-only fields from get_rules.
            # Use the documented neutral values without altering existing timing.
            rule.setdefault("force", 0)
            if rule.get("repeat") == 1:
                for key in ("year", "month", "day"):
                    rule.setdefault(key, 0)
            if rule.get("stime_opt") == 0 and rule.get("etime_opt", -1) in (-1, 0):
                rule.setdefault("latitude", 0)
                rule.setdefault("longitude", 0)
                rule.setdefault("soffset", 0)
                rule.setdefault("eoffset", 0)
            if rule.get("etime_opt", -1) == -1:
                rule.setdefault("etime_opt", -1)
                rule.setdefault("emin", 0)
                rule.setdefault("eact", -1)
        if "enabled" in data:
            rule["enable"] = data["enabled"] if self.smart else int(data["enabled"])
        if "name" in data:
            # SMART API does not universally accept a user-visible rule name.
            if not self.smart or "name" in rule:
                rule["name"] = data["name"]
        if "time" in data:
            value = minutes(data["time"])
            if self.smart:
                rule.update(s_type="normal", s_min=value, time_offset=0)
            else:
                rule.update(stime_opt=0, smin=value)
                if "soffset" in rule:
                    rule["soffset"] = 0
        if "days" in data and "date" in data:
            raise ScheduleError("Use either weekdays or a one-time date, not both")
        if "days" in data:
            days = day_values(data["days"])
            if self.smart:
                rule.update(mode="repeat", week_day=sum(v << i for i,v in enumerate(days)))
            else:
                rule.update(repeat=1, wday=days)
            for key in ("year", "month", "day"):
                if key in rule:
                    rule[key] = 0
        if "date" in data:
            try:
                d = date.fromisoformat(str(data["date"]))
            except ValueError as exc:
                raise ScheduleError("Use date YYYY-MM-DD") from exc
            rule.update(year=d.year, month=d.month, day=d.day)
            if self.smart:
                rule.update(mode="once", week_day=0)
            else:
                rule.update(repeat=0, wday=[0]*7)
        if "turn_on" in data:
            on = data["turn_on"]
            if self.smart:
                if "s_action" in rule:
                    rule["s_action"] = "on" if on else "off"
                if "desired_states" in rule or "s_action" not in rule:
                    rule.setdefault("desired_states", {})["on"] = on
            elif rule.get("sact") == 2 or "s_light" in rule:
                # Dimmers may store light-state rules rather than relay actions.
                rule["sact"] = 2
                state = rule.setdefault("s_light", {"mode": "last_status"})
                state["on_off"] = int(on)
            else:
                rule["sact"] = int(on)
        if "fade_seconds" in data:
            field = fade_field(rule, self.smart) or native_fade_field or self.fade_format([])
            if not field:
                raise ScheduleError("Native scheduled fade is not supported or has not been detected on this device")
            ms = fade_milliseconds(data["fade_seconds"])
            if field == "desired_states":
                state = rule.get(field)
                if not isinstance(state, dict) or "on" not in state:
                    raise ScheduleError("This SMART rule does not expose a compatible light state for fade")
            elif field == "s_dimmer":
                # HS220 native schedules encode the Kasa app’s Instant option
                # as 1000 ms. A zero transition is rejected by this firmware.
                if ms == 0:
                    ms = 1000
                if rule.get("sact") not in (0, 1):
                    raise ScheduleError("Cannot apply a dimmer fade to an unrecognized power action")
                state = rule.setdefault(field, {})
                if not isinstance(state, dict):
                    raise ScheduleError("Unexpected native dimmer state")
            else:
                state = rule.get("s_light")
                if not isinstance(state, dict):
                    if rule.get("sact") not in (0, 1):
                        raise ScheduleError("Cannot determine the existing rule's power action")
                    state = {"mode": "last_status", "on_off": rule["sact"]}
                    rule["s_light"] = state
                if "on_off" not in state:
                    raise ScheduleError("Cannot determine the existing rule's power action")
                rule["sact"] = 2
            state["transition_period"] = ms
        return rule

    def copy_rule(self, source, source_smart, destination_rules):
        """Translate portable native schedule semantics, rejecting unsupported features."""
        mode = source.get("s_type") if source_smart else {0:"normal",1:"sunrise",2:"sunset"}.get(source.get("stime_opt"))
        if mode not in ("normal","sunrise","sunset"):
            raise ScheduleError("Unsupported schedule time type")
        if not source_smart and (source.get("eact", -1) != -1 or source.get("force", 0)):
            raise ScheduleError("Schedule has a custom end action or force setting")
        state_key = "desired_states" if source_smart else ("s_light" if source.get("sact")==2 else "s_dimmer")
        state = source.get(state_key, {})
        if not isinstance(state, dict):
            raise ScheduleError("Unrecognized schedule action")
        if source_smart:
            on = state.get("on", {"on":True,"off":False}.get(source.get("s_action")))
        elif state_key == "s_light":
            on = {0:False,1:True}.get(state.get("on_off"))
        else:
            on = {0:False,1:True}.get(source.get("sact"))
        if type(on) is not bool:
            raise ScheduleError("Unsupported schedule power action")
        # Never silently discard brightness, color, or other custom light state.
        extra = set(state) - {"on","on_off","transition_period","mode"}
        if extra or state.get("mode", "last_status") != "last_status":
            raise ScheduleError("Schedule includes custom light settings that cannot be copied safely")
        minute = source.get("s_min" if source_smart else "smin", 0)
        if type(minute) is not int or not 0 <= minute < 1440:
            raise ScheduleError("Invalid source schedule time")
        data = {"time":f"{minute//60:02}:{minute%60:02}", "turn_on":on, "enabled":_bool(source.get("enable"))}
        if source.get("name"): data["name"] = source["name"]
        repeat = source.get("mode") if source_smart else source.get("repeat")
        if repeat == ("repeat" if source_smart else 1):
            if source_smart:
                mask = source.get("week_day", 0)
                if type(mask) is not int or not 0 < mask <= 127:
                    raise ScheduleError("Invalid source weekdays")
                data["days"] = [d for i,d in enumerate(DAYS) if mask & (1<<i)]
            else:
                weekdays = source.get("wday", [])
                if not isinstance(weekdays,list) or len(weekdays)!=7:
                    raise ScheduleError("Invalid source weekdays")
                data["days"] = [d for i,d in enumerate(DAYS) if _bool(weekdays[i])]
        elif repeat == ("once" if source_smart else 0):
            try:
                data["date"] = date(source["year"],source["month"],source["day"]).isoformat()
            except (KeyError, ValueError, TypeError) as exc:
                raise ScheduleError("Source one-time rule does not contain a valid date") from exc
        else:
            raise ScheduleError("Unknown source repeat type")
        if "transition_period" in state:
            ms = state["transition_period"]
            if type(ms) not in (int,float):
                raise ScheduleError("Invalid source fade duration")
            seconds = 0 if state_key=="s_dimmer" and ms==1000 else ms/1000
            if not self.fade_supported(destination_rules):
                # A dimmer's instantaneous action has the same effect on a relay.
                if seconds != 0:
                    raise ScheduleError("Destination does not support the source fade duration")
            else:
                data["fade_seconds"] = seconds
        rule = self.build(data,native_fade_field=self.fade_format(destination_rules))
        if self.smart and destination_rules and "s_action" in destination_rules[0] and "desired_states" not in destination_rules[0] and "fade_seconds" not in data:
            rule["s_action"] = "on" if on else "off"
            rule.pop("desired_states",None)
        if mode != "normal":
            offset = source.get("time_offset" if source_smart else "soffset", 0)
            if type(offset) is not int:
                raise ScheduleError("Invalid source solar offset")
            if self.smart:
                rule.update(s_type=mode,time_offset=offset)
                # s_min is a firmware-computed value for sun-based schedules.
            else:
                rule.update(stime_opt={"sunrise":1,"sunset":2}[mode],soffset=offset)
                if not source_smart:
                    for key in ("latitude","longitude"):
                        if key in source: rule[key]=source[key]
        return rule

    async def add_prepared(self, rule, before=None):
        """Add a new native rule, verify its ID and timing, never retry writes."""
        before = before if before is not None else await self.list()
        result = await self.rpc("add_schedule_rule" if self.smart else "add_rule", rule)
        old_ids = {str(r.get("id")) for r in before["rules"]}
        after = await self.list()
        new_ids = {str(r.get("id")) for r in after["rules"]} - old_ids
        rule_id = str(result["id"]) if result.get("id") else (next(iter(new_ids)) if len(new_ids)==1 else None)
        if not rule_id or rule_id not in new_ids:
            raise ScheduleError("Create response could not be verified; list rules before retrying")
        saved = find_rule(after["rules"], rule_id)
        self.verify(saved, rule)
        if self.smart and rule.get("s_type") in ("sunrise","sunset") and saved.get("time_offset",0)!=rule.get("time_offset",0):
            raise ScheduleError("Device did not store the solar offset")
        if not self.smart and rule.get("stime_opt") in (1,2) and saved.get("soffset",0)!=rule.get("soffset",0):
            raise ScheduleError("Device did not store the solar offset")
        return {"id":rule_id,"rule":saved,"scheduler_enabled":after.get("scheduler_enabled")}

    async def execute(self, action, data):
        if action == "list":
            return await self.list()
        if action == "next":
            return await self.rpc("get_next_schedule_action" if self.smart else "get_next_action", {})
        if action == "set_scheduler":
            if self.smart:
                raise ScheduleError("Global scheduler toggle is not standardized on SMART devices; enable individual rules instead")
            result = await self.rpc("set_overall_enable", {"enable": int(data["enabled"])})
            current = await self.list()
            if current["scheduler_enabled"] is not None and _bool(current["scheduler_enabled"]) != data["enabled"]:
                raise ScheduleError("Global scheduler state did not match the requested value")
            return {"result": result, **current}
        before = await self.list()
        rules = before["rules"]
        if action == "create":
            rule = self.build(data, native_fade_field=self.fade_format(rules))
            if self.smart:
                # Match older firmware's action format when existing rules demonstrate it.
                if "fade_seconds" not in data and rules and "s_action" in rules[0] and "desired_states" not in rules[0]:
                    rule["s_action"] = "on" if data["turn_on"] else "off"
                    rule.pop("desired_states", None)
            return await self.add_prepared(rule, before)
        rule_id = data["rule_id"]
        old = find_rule(rules, rule_id)
        if action == "delete":
            params = {"remove_all": False, "rule_list": [{"id": rule_id}]} if self.smart else {"id": rule_id}
            await self.rpc("remove_schedule_rules" if self.smart else "delete_rule", params)
            if any(str(r.get("id")) == rule_id for r in (await self.list())["rules"]):
                raise ScheduleError("Deleted rule still exists")
            return {"id": rule_id, "deleted": True}
        if action in ("enable", "disable"):
            data = {"enabled": action == "enable"}
        rule = self.build(data, old, native_fade_field=self.fade_format(rules))
        await self.rpc("edit_schedule_rule" if self.smart else "edit_rule", rule)
        # Some devices acknowledge edit_rule before the rule is committed.
        # Retry reads only, never the mutation.
        for delay in (0, 0.3, 0.7, 1.5):
            if delay:
                await asyncio.sleep(delay)
            try:
                saved = find_rule((await self.list())["rules"], rule_id)
                self.verify(saved, rule)
            except ScheduleError as exc:
                last_error = exc
            else:
                return {"id": rule_id, "rule": saved}
        raise ScheduleError(f"Device did not confirm {action}: {last_error}")

    def verify(self, actual, expected):
        # Compare requested scheduling semantics, not firmware-added metadata.
        keys = ("enable", "mode", "s_type", "s_min", "week_day", "year", "month", "day", "s_action") if self.smart else ("enable", "repeat", "wday", "stime_opt", "smin", "sact", "year", "month", "day")
        for key in keys:
            if (key == "smin" and expected.get("stime_opt") in (1,2)) or (key == "s_min" and expected.get("s_type") in ("sunrise","sunset")):
                continue
            if key not in expected:
                continue
            if key == "enable" and key in actual:
                if _bool(expected[key]) != _bool(actual[key]):
                    raise ScheduleError(f"Rule enable state remained {actual[key]!r}; requested {expected[key]!r}")
                continue
            if ((key not in actual and (key not in ("year", "month", "day") or expected[key] != 0)) or (key in actual and expected[key] != actual[key])):
                raise ScheduleError(f"Read-back differs for {key}; check stored rule before retrying")
        for state_key, on_key in (("desired_states", "on"), ("s_light", "on_off")):
            if state_key in expected:
                if expected[state_key].get(on_key) != actual.get(state_key, {}).get(on_key):
                    raise ScheduleError("Read-back differs for power state")
        for state_key in ("s_dimmer", "s_light", "desired_states"):
            state = expected.get(state_key)
            if isinstance(state, dict) and "transition_period" in state:
                wanted = state["transition_period"]
                actual_state = actual.get(state_key)
                found = actual_state.get("transition_period") if isinstance(actual_state, dict) else None
                if found != wanted:
                    raise ScheduleError(f"Device did not store fade duration: requested {wanted} ms, read {found!r}")
