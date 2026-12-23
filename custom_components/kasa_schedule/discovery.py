"""Discover loaded devices without letting one bad device break the list."""
import logging

_LOGGER = logging.getLogger(__name__)


def _display_value(device, key, default=None):
    """Optional device metadata may be unavailable after a failed SMART query."""
    try:
        value = getattr(device, key)
        return value if isinstance(value, str) and value else default
    except Exception:
        _LOGGER.debug("Cannot read TP-Link device metadata (%s)", key, exc_info=True)
        return default


def _registry_name(record):
    return (getattr(record, "name_by_user", None) or getattr(record, "name", None))


def discover_devices(roots, registry, location, schedulable_kinds):
    devices, errors = [], []

    def report(record, exc):
        name = _registry_name(record) or "TP-Link device"
        errors.append({"device": name, "error": f"{type(exc).__name__}: {exc}"})
        _LOGGER.debug("Native schedule discovery failed for one device", exc_info=True)

    for _, parent in roots:
        parent_record = None
        try:
            parent_id = str(parent.device_id)
            parent_record = registry.async_get_device(identifiers={("tplink", parent_id)})
            children = tuple(parent.children)
        except Exception as exc:
            report(parent_record, exc)
            continue
        parent_alias = _display_value(parent, "alias", _registry_name(parent_record))
        # Keep original outlet numbering, even if one child fails discovery.
        for outlet, device in [(None, parent), *enumerate(children, 1)]:
            record = parent_record if outlet is None else None
            try:
                native_id = parent_id if outlet is None else str(device.device_id)
                if outlet is not None:
                    record = registry.async_get_device(identifiers={("tplink", native_id)}) or parent_record
                kind = device.device_type.name.lower()
                has_children = bool(children) if outlet is None else bool(device.children)
                alias = parent_alias if outlet is None else _display_value(device, "alias")
                alias = alias or (f"Outlet {outlet}" if outlet is not None else _registry_name(record)) or "Unnamed device"
                model = _display_value(device, "model", getattr(record, "model", None))
                try:
                    available = bool(getattr(device, "is_available", True))
                except Exception:
                    available = False
                devices.append({
                    "device_id": record.id if record else None,
                    "alias": alias, "model": model,
                    "host": _display_value(device, "host"), "native_id": native_id,
                    "outlet": outlet, "parent_alias": parent_alias if outlet is not None else None,
                    "kind": kind, "schedulable": kind in schedulable_kinds and not has_children,
                    "available": available, **location(record, parent_record),
                })
            except Exception as exc:
                report(record, exc)
    return {"devices": devices, "discovery_errors": errors}
