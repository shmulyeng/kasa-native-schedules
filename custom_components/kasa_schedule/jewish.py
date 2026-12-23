"""Calendar planning; dates are civil local dates, independent of any HA entity."""
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo
from .backend import ScheduleError

DAY_TYPES = ("regular", "erev", "erev_shabbos", "erev_yom_tov", "shabbos", "yom_tov",
             "holy", "motzei", "motzei_shabbos", "motzei_yom_tov", "chol_hamoed", "holiday")
REFERENCES = ("fixed", "sunset", "sunrise", "candle_lighting", "havdalah", "chatzos")
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
LABELS = {"regular":"Regular weekday","erev":"Erev Shabbos / Yom Tov","erev_shabbos":"Erev Shabbos",
          "erev_yom_tov":"Erev Yom Tov","shabbos":"Shabbos","yom_tov":"Yom Tov",
          "holy":"Shabbos / Yom Tov","motzei":"Motzei Shabbos / Yom Tov",
          "motzei_shabbos":"Motzei Shabbos","motzei_yom_tov":"Motzei Yom Tov",
          "chol_hamoed":"Chol Hamoed","holiday":"Specific holiday"}


def defaults(entries, config):
    """Prefer native Jewish Calendar, then YidCal; explicit preferences win later."""
    enabled = bool(entries.get("jewish_calendar") or entries.get("yidcal"))
    native = entries.get("jewish_calendar", [])
    yid = entries.get("yidcal", [])
    source = "Home Assistant location"
    diaspora = config.time_zone != "Asia/Jerusalem"
    candle, havdalah = 18, 0
    location = {k: getattr(config, k) for k in ("latitude", "longitude", "time_zone", "elevation")}
    if native:
        opts = {**native[0].data, **native[0].options}
        diaspora = bool(opts.get("diaspora", False))
        source = "Jewish Calendar"
        candle = opts.get("candle_lighting_minutes_before_sunset", 18)
        havdalah = opts.get("havdalah_minutes_after_sunset", 0)
        location.update({k: opts[k] for k in location if opts.get(k) is not None})
    elif yid:
        opts = {**yid[0].data, **yid[0].options}
        diaspora = not bool(opts.get("is_in_israel", False))
        source = "YidCal"
        candle = opts.get("candlelighting_offset", 15)
        havdalah = opts.get("havdalah_offset", 72)
    return {"enabled": enabled, "diaspora": diaspora, "source": source,
            "candle_offset": candle, "havdalah_offset": havdalah, "auto_sync": True,
            "capacity": 16, **location}


class Calendar:
    def __init__(self, settings):
        from hdate import HDateInfo, Location, Zmanim
        self.info_class, self.zman_class = HDateInfo, Zmanim
        self.settings = settings
        self.zone = ZoneInfo(settings["time_zone"])
        self.location = Location(name="Home", latitude=settings["latitude"], longitude=settings["longitude"],
                                 timezone=self.zone, altitude=settings["elevation"], diaspora=settings["diaspora"])

    def info(self, day):
        return self.info_class(day, diaspora=self.settings["diaspora"])

    def zmanim(self, day):
        return self.zman_class(day, self.location, candle_lighting_offset=self.settings["candle_offset"],
                               havdalah_offset=self.settings["havdalah_offset"])

    def protected(self, now):
        return self.zmanim(now.astimezone(self.zone).date()).issur_melacha_in_effect(now.astimezone(self.zone))

    def classify(self, day):
        today, tomorrow = self.info(day), self.info(day + timedelta(days=1))
        labels = set()
        if today.is_shabbat: labels.add("shabbos")
        if today.is_yom_tov: labels.add("yom_tov")
        if labels: labels.add("holy")
        if tomorrow.is_shabbat: labels.add("erev_shabbos")
        if tomorrow.is_yom_tov and not today.is_yom_tov: labels.add("erev_yom_tov")
        if labels & {"erev_shabbos","erev_yom_tov"}: labels.add("erev")
        # Motzei means the end of the continuous block, not the middle of a two-day holiday.
        if "holy" in labels and not (tomorrow.is_shabbat or tomorrow.is_yom_tov):
            labels.add("motzei")
            if today.is_shabbat: labels.add("motzei_shabbos")
            if today.is_yom_tov: labels.add("motzei_yom_tov")
        holidays = [h.name for h in today.holidays if getattr(h, "name", None)]
        if any(getattr(getattr(h,"type",None),"name",None) == "HOL_HAMOED" for h in today.holidays):
            labels.add("chol_hamoed")
        if holidays: labels.add("holiday")
        if not labels & {"holy","erev","chol_hamoed"}: labels.add("regular")
        return labels, holidays

    def at(self, day, rule):
        ref = rule["reference"]
        if ref == "fixed":
            value = datetime.combine(day, time.fromisoformat(rule["time"]), self.zone)
            # Fail closed for nonexistent or ambiguous DST wall times.
            if value.astimezone(timezone.utc).astimezone(self.zone).replace(tzinfo=None) != value.replace(tzinfo=None) or value.utcoffset() != value.replace(fold=1).utcoffset():
                raise ScheduleError("Fixed time falls in a daylight-saving clock transition")
        else:
            z = self.zmanim(day)
            key = {"sunset":"shkia","sunrise":"netz_hachama","chatzos":"chatzot_hayom"}.get(ref)
            value = z.zmanim[key].local if key else getattr(z, ref)
            if value is None:
                raise ScheduleError(f"{ref} is not available for {day}")
            if value.tzinfo is None:
                raise ScheduleError("Calendar returned a time without a timezone")
            value = (value.astimezone(timezone.utc) + timedelta(minutes=rule["offset"])).astimezone(self.zone)
        # Devices use whole civil minutes. Do not round up past a requested boundary.
        value = value.replace(second=0, microsecond=0)
        if value.utcoffset() != value.replace(fold=1-value.fold).utcoffset():
            raise ScheduleError("Result falls in an ambiguous daylight-saving clock transition")
        return value


def plan(calendar, templates, now, days=14):
    """Return deterministic dated actions, deduplicate equal actions, reject contradictions."""
    now = now.astimezone(calendar.zone)
    events, errors = {}, []
    for n in range(-1, days):
        day = now.date() + timedelta(days=n)
        labels, holidays = calendar.classify(day)
        for rule in templates:
            if not rule["enabled"] or WEEKDAYS[day.weekday()] not in rule["days"] or rule["day_type"] not in labels:
                continue
            if rule["day_type"] == "holiday" and rule.get("holiday") not in holidays:
                continue
            try:
                when = calendar.at(day, rule)
            except (ScheduleError, ValueError, KeyError) as exc:
                errors.append(f"{rule['name']} · {day}: {exc}")
                continue
            if when <= now or when.date() >= now.date() + timedelta(days=days):
                continue
            key = (rule["device_id"], rule.get("outlet"), when.isoformat())
            label = LABELS[rule["day_type"]]
            if rule["day_type"] == "erev":
                label = "Erev Shabbos & Yom Tov" if {"erev_shabbos","erev_yom_tov"} <= labels else "Erev Yom Tov" if "erev_yom_tov" in labels else "Erev Shabbos"
            event = {"key": "|".join(str(v) for v in key), "device_id":rule["device_id"],
                     "outlet":rule.get("outlet"), "when":when.isoformat(), "date":when.date().isoformat(),
                     "time":when.strftime("%H:%M"), "day_type":label,
                     "name":rule["name"], "turn_on":rule["turn_on"], "template_id":rule["id"]}
            if "fade_seconds" in rule: event["fade_seconds"] = rule["fade_seconds"]
            old = events.get(key)
            if old and (old["turn_on"],old.get("fade_seconds")) != (event["turn_on"],event.get("fade_seconds")):
                errors.append(f"Conflicting actions for {rule['name']} at {when.isoformat()}")
            else:
                events.setdefault(key,event)
    return {"events":sorted(events.values(),key=lambda e:e["when"]), "errors":list(dict.fromkeys(errors))}


def programming_horizon(calendar, now, days=7):
    """Extend the rolling window to cover a continuous holy-day block."""
    end = now.astimezone(calendar.zone).date() + timedelta(days=days)
    while "holy" in calendar.classify(end)[0] or "erev" in calendar.classify(end-timedelta(days=1))[0]:
        end += timedelta(days=1)
    return (end-now.astimezone(calendar.zone).date()).days


def validate_template(rule):
    if rule["reference"] == "fixed":
        from .backend import minutes
        minutes(rule.get("time",""))
        if rule["offset"]:
            raise ScheduleError("Fixed times do not support offsets")
    if rule["day_type"] == "holiday" and not rule.get("holiday"):
        raise ScheduleError("Specify a holiday identifier")
