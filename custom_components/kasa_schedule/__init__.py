"""Home Assistant companion for TP-Link native schedules."""
import asyncio
import logging
from collections import defaultdict

import voluptuous as vol
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import (area_registry as ar, config_validation as cv,
                                   device_registry as dr, floor_registry as fr,
                                   entity_registry as er)

from .backend import Backend, ScheduleError
from .const import DAYS, DOMAIN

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
            if str(device.device_id) in ids:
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
            if action == "list_devices":
                result = {"devices": []}
                registry = dr.async_get(hass)
                areas, floors, entities = ar.async_get(hass), fr.async_get(hass), er.async_get(hass)
                for entry, parent in roots(hass):
                    parent_record = registry.async_get_device(identifiers={("tplink", str(parent.device_id))})
                    for device in (parent, *parent.children):
                        record = registry.async_get_device(identifiers={("tplink", str(device.device_id))})
                        kind = device.device_type.name.lower()
                        outlet = next((i+1 for i,d in enumerate(parent.children)
                                       if d.device_id == device.device_id), None)
                        # Some multi-channel switches share one HA registry entry.
                        if record is None and outlet is not None:
                            record = parent_record
                        result["devices"].append({
                            "device_id": record.id if record else None,
                            "alias": device.alias, "model": device.model,
                            "host": device.host, "native_id": str(device.device_id),
                            "outlet": outlet,
                            "parent_alias": parent.alias if outlet is not None else None,
                            "kind": kind,
                            "schedulable": kind in SCHEDULABLE_KINDS and not device.children,
                            "available": bool(getattr(device, "is_available", True)),
                            **device_location(record, parent_record, areas, floors, entities),
                        })
                return result
            parent, device = resolve(hass, data.pop("device_id"), data.pop("outlet", None))
            if action == "create" and "days" not in data and "date" not in data:
                data["days"] = list(DAYS)
            if action == "update" and set(data) == {"rule_id"}:
                raise ScheduleError("Specify at least one field to update")
            async with state["locks"][str(parent.device_id)]:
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
            _LOGGER.debug("Native Kasa schedule operation failed (%s)", type(exc).__name__)
            raise HomeAssistantError(
                f"Native schedule {action} failed ({type(exc).__name__}): {exc}. "
                "For writes, list schedules before retrying; the device may already have accepted the change."
            ) from exc

    for action, schema in SCHEMAS.items():
        hass.services.async_register(
            DOMAIN, action, handle, schema=schema,
            supports_response=SupportsResponse.ONLY if action in {"list", "list_devices", "next"} else SupportsResponse.OPTIONAL,
        )
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    from .panel import async_register
    await async_register(hass)
    hass.data[DOMAIN]["active"].add(entry.entry_id)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    from .panel import async_remove
    hass.data[DOMAIN]["active"].discard(entry.entry_id)
    if not hass.data[DOMAIN]["active"]:
        async_remove(hass)
    return True
