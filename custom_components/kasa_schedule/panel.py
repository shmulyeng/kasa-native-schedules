"""Register the administration panel without modifying Home Assistant's frontend."""
from pathlib import Path

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant

from .const import DOMAIN

PANEL_PATH = "kasa-schedules"
PANEL_VERSION = "0.4.10"
PANEL_ELEMENT = f"kasa-schedules-panel-v{PANEL_VERSION.replace('.', '-')}"
STATIC_PATH = f"/kasa_schedule_assets/{PANEL_VERSION}/panel.js"
ICON_PATH = f"/kasa_schedule_assets/{PANEL_VERSION}/icon.png"


async def async_register(hass: HomeAssistant) -> None:
    state = hass.data[DOMAIN]
    if state.get("panel_registered"):
        return
    if not state.get("static_registered"):
        path = Path(__file__).parent / "frontend" / "panel.js"
        await hass.http.async_register_static_paths(
            [StaticPathConfig(STATIC_PATH, str(path), cache_headers=False),
             StaticPathConfig(ICON_PATH, str(Path(__file__).parent / "brand" / "icon.png"), cache_headers=True)]
        )
        state["static_registered"] = True
    await panel_custom.async_register_panel(
        hass,
        webcomponent_name=PANEL_ELEMENT,
        frontend_url_path=PANEL_PATH,
        sidebar_title="Kasa Schedules",
        sidebar_icon="mdi:calendar-clock",
        module_url=STATIC_PATH,
        require_admin=True,
        embed_iframe=False,
    )
    state["panel_registered"] = True


def async_remove(hass: HomeAssistant) -> None:
    state = hass.data[DOMAIN]
    if state.get("panel_registered"):
        frontend.async_remove_panel(hass, PANEL_PATH)
        state["panel_registered"] = False
