"""Register the administration panel without modifying Home Assistant's frontend."""
from pathlib import Path

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant

from .const import DOMAIN

PANEL_PATH = "kasa-schedules"
STATIC_PATH = "/kasa_schedule_assets/panel.js"
PANEL_VERSION = "0.3.0"


async def async_register(hass: HomeAssistant) -> None:
    state = hass.data[DOMAIN]
    if state.get("panel_registered"):
        return
    if not state.get("static_registered"):
        path = Path(__file__).parent / "frontend" / "panel.js"
        await hass.http.async_register_static_paths(
            [StaticPathConfig(STATIC_PATH, str(path), cache_headers=False)]
        )
        state["static_registered"] = True
    await panel_custom.async_register_panel(
        hass,
        webcomponent_name="kasa-schedules-panel",
        frontend_url_path=PANEL_PATH,
        sidebar_title="Kasa Schedules",
        sidebar_icon="mdi:calendar-clock",
        module_url=f"{STATIC_PATH}?v={PANEL_VERSION}",
        require_admin=True,
        embed_iframe=False,
    )
    state["panel_registered"] = True


def async_remove(hass: HomeAssistant) -> None:
    state = hass.data[DOMAIN]
    if state.get("panel_registered"):
        frontend.async_remove_panel(hass, PANEL_PATH)
        state["panel_registered"] = False
