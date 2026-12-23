"""Setup and native Home Assistant options flow."""
import voluptuous as vol
from homeassistant import config_entries
from homeassistant.core import callback
from homeassistant.helpers import selector

from .const import DOMAIN


class KasaScheduleConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input=None):
        if self._async_current_entries():
            return self.async_abort(reason="already_configured")
        return self.async_create_entry(title="Kasa Native Schedules", data={})

    @staticmethod
    @callback
    def async_get_options_flow(config_entry):
        return KasaScheduleOptionsFlow()


class KasaScheduleOptionsFlow(config_entries.OptionsFlow):
    """Use the same persistent preferences as the schedule panel and actions."""

    async def async_step_init(self, user_input=None):
        engine = self.hass.data.get(DOMAIN, {}).get("calendar")
        if engine is None:
            return self.async_abort(reason="not_loaded")
        settings = engine.settings()
        errors = {}
        if user_input is not None:
            try:
                await engine.execute("calendar_settings", {
                    **{k:v for k,v in user_input.items() if k != "region"},
                    "diaspora": user_input["region"] == "diaspora",
                })
            except Exception:
                errors["base"] = "save_failed"
            else:
                # The calendar Store is authoritative; don't duplicate preferences
                # in config_entry.options or overwrite existing overrides on reload.
                return self.async_create_entry(title="", data={})
        current = user_input or {
            **settings, "region": "diaspora" if settings["diaspora"] else "israel",
        }
        schema = vol.Schema({
            vol.Required("enabled", default=current["enabled"]): bool,
            vol.Required("region", default=current["region"]): selector.SelectSelector(
                selector.SelectSelectorConfig(options=[
                    selector.SelectOptionDict(value="diaspora", label="Diaspora (Chutz La'aretz)"),
                    selector.SelectOptionDict(value="israel", label="Israel"),
                ], mode=selector.SelectSelectorMode.DROPDOWN)),
            vol.Required("auto_sync", default=current["auto_sync"]): bool,
            vol.Required("candle_offset", default=current["candle_offset"]): vol.All(vol.Coerce(int), vol.Range(min=0,max=120)),
            vol.Required("havdalah_offset", default=current["havdalah_offset"]): vol.All(vol.Coerce(int), vol.Range(min=0,max=180)),
            vol.Required("capacity", default=current["capacity"]): vol.All(vol.Coerce(int), vol.Range(min=1,max=64)),
        })
        return self.async_show_form(step_id="init", data_schema=schema, errors=errors,
            description_placeholders={"source": settings["source"], "timezone": settings["time_zone"]})
