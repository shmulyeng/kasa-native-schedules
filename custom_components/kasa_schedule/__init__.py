"""Home Assistant companion for TP-Link native schedules."""
import asyncio
import logging
from collections import defaultdict

import voluptuous as vol
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.storage import Store
from homeassistant.helpers.event import async_track_time_interval
from datetime import timedelta
from homeassistant.helpers import (area_registry as ar, config_validation as cv,
                                   device_registry as dr, floor_registry as fr,
                                   entity_registry as er)

from .backend import Backend, ScheduleError
from .const import DAYS, DOMAIN
from .discovery import discover_devices
from .calendar_engine import CalendarEngine, target_key
from .shared_plans import owned_ids as plan_owned_ids
from .jewish import DAY_TYPES, INDIVIDUAL_DAY_TYPES, REFERENCES

_LOGGER = logging.getLogger(__name__)
SCHEDULABLE_KINDS = {"plug", "wallswitch", "dimmer", "switch", "outlet", "fan"}
TARGET = {vol.Required("device_id"): cv.string,
          vol.Optional("outlet"): vol.All(vol.Coerce(int), vol.Range(min=1))}
CHANGES = {vol.Optional("name"): vol.All(cv.string, vol.Length(min=1, max=64)),
           vol.Optional("time"): cv.string,
           vol.Optional("turn_on"): cv.boolean,
           vol.Optional("fade_seconds"): vol.All(vol.Coerce(float), vol.Range(min=0, max=3600)),
           vol.Optional("days"): vol.All([vol.In(DAYS)], vol.Length(min=1, max=7)),
           vol.Optional("date"): cv.string,
           vol.Optional("enabled"): cv.boolean}
RULE_ID = {vol.Required("rule_id"): vol.All(cv.string, vol.Length(min=1))}
CREATE = {key: value for key, value in CHANGES.items() if key.schema not in {"time", "turn_on"}}
CREATE.update({vol.Required("time"): cv.string, vol.Required("turn_on"): cv.boolean})

CALENDAR_TEMPLATE = vol.Schema({
    **TARGET,
    vol.Optional("id"): cv.string,
    vol.Required("name"): vol.All(cv.string, vol.Length(min=1,max=64)),
    vol.Exclusive("day_type", "day_selection"): vol.In(DAY_TYPES),
    vol.Exclusive("day_types", "day_selection"): vol.All([vol.In(INDIVIDUAL_DAY_TYPES)], vol.Length(min=1, max=len(INDIVIDUAL_DAY_TYPES))),
    vol.Required("days"): vol.All([vol.In(DAYS)],vol.Length(min=1,max=7)),
    vol.Required("reference"): vol.In(REFERENCES),
    vol.Optional("time"): cv.string,
    vol.Optional("offset",default=0): vol.All(vol.Coerce(int),vol.Range(min=-720,max=720)),
    vol.Optional("holiday"): cv.string,
    vol.Required("turn_on"): cv.boolean,
    vol.Optional("fade_seconds"): vol.All(vol.Coerce(float), vol.Range(min=0,max=3600)),
    vol.Required("enabled"): cv.boolean,
})
SHARED_ACTION = vol.Schema({
    vol.Required("mode"):vol.In(("weekly","once","calendar")),
    vol.Required("turn_on"):cv.boolean,
    vol.Optional("days"):vol.All([vol.In(DAYS)],vol.Length(min=1,max=7)),
    vol.Optional("date"):cv.string,
    vol.Optional("time"):cv.string,
    vol.Optional("reference"):vol.In(REFERENCES),
    vol.Optional("offset",default=0):vol.All(vol.Coerce(int),vol.Range(min=-720,max=720)),
    vol.Optional("day_types"):vol.All([vol.In(INDIVIDUAL_DAY_TYPES)],vol.Length(min=1,max=len(INDIVIDUAL_DAY_TYPES))),
    vol.Optional("holiday"):cv.string,
    vol.Optional("fade_seconds"):vol.All(vol.Coerce(float),vol.Range(min=0,max=3600)),
})
SHARED_PLAN = vol.Schema({
    vol.Optional("id"):cv.string,
    vol.Required("name"):vol.All(cv.string,vol.Length(min=1,max=64)),
    vol.Required("enabled"):cv.boolean,
    vol.Required("targets"):vol.All([vol.Schema(TARGET)],vol.Length(min=1,max=256)),
    vol.Required("actions"):vol.All([SHARED_ACTION],vol.Length(min=1,max=2)),
})
CALENDAR_SCHEMAS = {
    "plan_save":vol.Schema({vol.Required("plan"):SHARED_PLAN}),
    "plan_preview":vol.Schema({vol.Required("plan"):SHARED_PLAN}),
    "plan_delete":vol.Schema({vol.Required("id"):cv.string}),
    "plan_retry":vol.Schema({vol.Required("id"):cv.string}),
    "plan_acknowledge":vol.Schema({vol.Required("id"):cv.string}),

    "copy_schedules": vol.Schema({**TARGET,
        vol.Required("destination"): vol.Schema(TARGET),
        vol.Exclusive("rule_id", "selection"): cv.string,
        vol.Exclusive("template_id", "selection"): cv.string,
    }),
    "delete_all_schedules": vol.Schema(TARGET),
    "calendar_get": vol.Schema({}),
    "calendar_settings": vol.Schema({
        vol.Optional("enabled"):cv.boolean, vol.Optional("diaspora"):cv.boolean,
        vol.Optional("auto_sync"):cv.boolean,
        vol.Optional("candle_offset"):vol.All(vol.Coerce(int),vol.Range(min=0,max=120)),
        vol.Optional("havdalah_offset"):vol.All(vol.Coerce(int),vol.Range(min=0,max=180)),
        vol.Optional("capacity"):vol.All(vol.Coerce(int),vol.Range(min=1,max=64)),
    }),
    "calendar_preview":vol.Schema({vol.Optional("template"): CALENDAR_TEMPLATE,
                                  vol.Optional("days",default=14):vol.All(vol.Coerce(int),vol.Range(min=1,max=90))}),
    "calendar_save":vol.Schema({vol.Required("template"):CALENDAR_TEMPLATE}),
    "calendar_delete":vol.Schema({vol.Required("id"):cv.string}),
    "calendar_sync":vol.Schema({}),
    "calendar_acknowledge":vol.Schema({vol.Required("target"):cv.string}),
}

SCHEMAS = {
    "list_devices": vol.Schema({}),
    "list": vol.Schema(TARGET),
    "next": vol.Schema(TARGET),
    "create": vol.Schema({**TARGET, **CREATE}),
    "update": vol.Schema({**TARGET, **RULE_ID, **CHANGES}),
    "enable": vol.Schema({**TARGET, **RULE_ID}),
    "disable": vol.Schema({**TARGET, **RULE_ID}),
    "delete": vol.Schema({**TARGET, **RULE_ID}),
    "set_scheduler": vol.Schema({**TARGET, vol.Required("enabled"): cv.boolean}),
}


def roots(hass):
    for entry in hass.config_entries.async_entries("tplink"):
        runtime = getattr(entry, "runtime_data", None)
        coordinator = getattr(runtime, "parent_coordinator", runtime)
        device = getattr(coordinator, "device", None)
        if device is not None:
            yield entry, device


def resolve(hass, device_id, outlet=None):
    record = dr.async_get(hass).async_get(device_id)
    if record is None:
        raise ScheduleError("Select an existing TP-Link device from Home Assistant")
    ids = {str(value) for domain, value in record.identifiers if domain == "tplink"}
    matches = []
    for entry, parent in roots(hass):
        if entry.entry_id not in record.config_entries:
            continue
        for device in (parent, *parent.children):
            try:
                native_id = str(device.device_id)
            except Exception:
                _LOGGER.debug("Cannot identify TP-Link device during schedule resolution", exc_info=True)
                continue
            if native_id in ids:
                matches.append((parent, device))
    if outlet is not None:
        parents = {str(parent.device_id): parent for parent, _ in matches}
        if len(parents) != 1:
            raise ScheduleError("Cannot determine the parent power strip")
        parent = next(iter(parents.values()))
        if not 1 <= outlet <= len(parent.children):
            raise ScheduleError("Outlet number is outside this device's range")
        selected = parent.children[outlet-1]
        # A child registry device cannot be redirected to a different outlet.
        if str(parent.device_id) not in ids and str(selected.device_id) not in ids:
            raise ScheduleError("Outlet number does not match selected child device")
        return parent, selected
    if len(matches) != 1:
        raise ScheduleError("No unique loaded TP-Link device; for a multi-output device specify its 1-based outlet number")
    parent, device = matches[0]
    if device.children:
        raise ScheduleError("Select an individual outlet or specify its 1-based outlet number")
    return parent, device


def device_location(record, parent_record, areas, floors, entities):
    """Prefer a device's own area, then its uniquely assigned entity area or parent's area."""
    area_id = None
    for candidate in (record, parent_record):
        if candidate is None:
            continue
        if candidate.area_id:
            area_id = candidate.area_id
            break
        assigned = {entry.area_id for entry in er.async_entries_for_device(entities, candidate.id)
                    if entry.area_id}
        if len(assigned) == 1:
            area_id = assigned.pop()
            break
    area = areas.async_get_area(area_id) if area_id else None
    floor = floors.async_get_floor(area.floor_id) if area and area.floor_id else None
    return {
        "area_id": area.id if area else None,
        "area_name": area.name if area else None,
        "floor_id": area.floor_id if floor else None,
        "floor_name": floor.name if floor else None,
        "floor_level": floor.level if floor else None,
    }


def make_backend(device):
    from kasa.iot import IotDevice
    from kasa.smart import SmartDevice

    kind = device.device_type.name.lower()
    if kind not in SCHEDULABLE_KINDS:
        raise ScheduleError("Select a switch, dimmer, or individual power outlet")
    if isinstance(device, IotDevice):
        model = str(device.model).upper()
        async def rpc(method, params):
            result = await device._query_helper("schedule", method, params)
            if not isinstance(result, dict):
                raise ScheduleError("Unexpected IoT schedule response")
            if result.get("err_code", 0):
                raise ScheduleError(f"Device rejected {method}: {result['err_code']}")
            return result
        return Backend(rpc, dimmer=kind == "dimmer" or model.startswith(("HS220", "KS220", "KS230", "KS225", "ES20", "KP405")))
    if isinstance(device, SmartDevice):
        async def rpc(method, params):
            result = (await device.protocol.query({method: params}, retry_count=0)).get(method)
            if result is None:
                return {}
            if not isinstance(result, dict):
                raise ScheduleError(f"Device rejected or does not support {method}: {result}")
            if result.get("error_code", 0):
                raise ScheduleError(f"Device rejected {method}: {result['error_code']}")
            return result
        return Backend(rpc, smart=True)
    raise ScheduleError("This device protocol does not expose a supported schedule API")


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    state = hass.data.setdefault(DOMAIN, {"active": set(), "locks": defaultdict(asyncio.Lock)})

    async def handle(call: ServiceCall):
        if not state["active"]:
            raise ServiceValidationError("Add Kasa Native Schedules in Settings > Devices & services first")
        # These actions change device configuration, not just its power state.
        if call.context.user_id:
            user = await hass.auth.async_get_user(call.context.user_id)
            if user is None or not user.is_admin:
                raise ServiceValidationError("Only administrators can manage native schedules")
        action = call.service
        data = dict(call.data)
        try:
            if action in CALENDAR_SCHEMAS:
                return await state["calendar"].execute(action,data)
            if action == "list_devices":
                registry = dr.async_get(hass)
                areas, floors, entities = ar.async_get(hass), fr.async_get(hass), er.async_get(hass)
                return discover_devices(
                    roots(hass), registry,
                    lambda record, parent: device_location(record, parent, areas, floors, entities),
                    SCHEDULABLE_KINDS,
                )
            device_id, outlet = data.pop("device_id"), data.pop("outlet", None)
            parent, device = resolve(hass, device_id, outlet)
            if action == "create" and "days" not in data and "date" not in data:
                data["days"] = list(DAYS)
            if action == "update" and set(data) == {"rule_id"}:
                raise ScheduleError("Specify at least one field to update")
            async with state["locks"][str(parent.device_id)]:
                if action in {"update","enable","disable","delete"}:
                    records = state["calendar"].data["owned"].get(target_key(device_id,outlet),{}).get("rules",{})
                    if any(str(r["id"]) == str(data.get("rule_id")) for r in records.values()) or str(data.get("rule_id")) in plan_owned_ids(state["calendar"],target_key(device_id,outlet)):
                        raise ScheduleError("Edit the corresponding schedule template instead of its generated native rule")
                backend = make_backend(device)
                # No retry at this layer: a timed-out write might already be committed.
                async with asyncio.timeout(35):
                    result = await backend.execute(action, data)
            if call.return_response:
                return result
            return None
        except ScheduleError as exc:
            raise ServiceValidationError(str(exc)) from exc
        except Exception as exc:
            _LOGGER.debug("Native Kasa schedule operation failed (%s)", type(exc).__name__, exc_info=True)
            message = f"Native schedule {action} failed ({type(exc).__name__}): {exc}."
            if action not in {"list", "list_devices", "next", "calendar_get", "calendar_preview", "plan_preview"}:
                message += " For writes, list schedules before retrying; the device may already have accepted the change."
            raise HomeAssistantError(message) from exc

    for action, schema in {**SCHEMAS, **CALENDAR_SCHEMAS}.items():
        hass.services.async_register(
            DOMAIN, action, handle, schema=schema,
            supports_response=SupportsResponse.ONLY if action in {"list", "list_devices", "next"} or action in CALENDAR_SCHEMAS else SupportsResponse.OPTIONAL,
        )
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    from .panel import async_register
    state = hass.data[DOMAIN]
    if "calendar" not in state:
        engine = CalendarEngine(hass, Store(hass, 1, f"{DOMAIN}.calendar"), resolve, make_backend, state["locks"])
        await engine.load()
        state["calendar"] = engine
        async def periodic(now):
            try:
                await engine.auto_sync(now)
            except Exception:
                _LOGGER.exception("Calendar schedule reconciliation failed")
        state["calendar_cancel"] = async_track_time_interval(hass,periodic,timedelta(hours=1))
    await async_register(hass)
    state["active"].add(entry.entry_id)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    from .panel import async_remove
    hass.data[DOMAIN]["active"].discard(entry.entry_id)
    if not hass.data[DOMAIN]["active"]:
        async_remove(hass)
        state=hass.data[DOMAIN]
        if cancel:=state.pop("calendar_cancel",None):
            cancel()
        state.pop("calendar",None)
    return True
