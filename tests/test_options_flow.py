"""Options flow contract tested using a minimal HA harness and real voluptuous."""
import importlib.util
import sys
import unittest
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import AsyncMock, patch

PACKAGE_PATH = Path(__file__).resolve().parents[1] / "custom_components/kasa_schedule"

class Flow:
    def __init_subclass__(cls, **kwargs):
        super().__init_subclass__()
    def async_abort(self, **kwargs):
        return {"type": "abort", **kwargs}
    def async_show_form(self, **kwargs):
        return {"type": "form", **kwargs}
    def async_create_entry(self, **kwargs):
        return {"type": "create_entry", **kwargs}

@unittest.skipUnless(importlib.util.find_spec("voluptuous"), "voluptuous not installed")
class OptionsFlowTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        package = sys.modules.setdefault("kasa_schedule", ModuleType("kasa_schedule"))
        package.__path__ = [str(PACKAGE_PATH)]
        entries = SimpleNamespace(ConfigFlow=Flow, OptionsFlow=Flow)
        selector = SimpleNamespace(SelectSelector=lambda config: str, SelectSelectorConfig=lambda **kw: kw,
                                   SelectOptionDict=lambda **kw:kw,
                                   SelectSelectorMode=SimpleNamespace(DROPDOWN="dropdown"))
        modules = {"homeassistant": SimpleNamespace(config_entries=entries),
                   "homeassistant.core": SimpleNamespace(callback=lambda f:f),
                   "homeassistant.helpers": SimpleNamespace(selector=selector)}
        with patch.dict(sys.modules, modules):
            spec=importlib.util.spec_from_file_location("kasa_schedule._test_config_flow", PACKAGE_PATH/"config_flow.py")
            self.module=importlib.util.module_from_spec(spec)
            spec.loader.exec_module(self.module)
        self.settings={"enabled": True,"diaspora": True,"auto_sync": True, "candle_offset":18,
                       "havdalah_offset":72,"capacity":16,"source":"YidCal","time_zone":"America/New_York"}
        self.engine=SimpleNamespace(settings=lambda: self.settings,execute=AsyncMock())
        self.flow=self.module.KasaScheduleConfigFlow.async_get_options_flow(None)
        self.flow.hass=SimpleNamespace(data={"kasa_schedule":{"calendar":self.engine}})

    async def test_form_defaults_and_gear_save(self):
        result=await self.flow.async_step_init()
        self.assertEqual(result["type"],"form")
        values=result["data_schema"]({})
        self.assertEqual(values["region"],"diaspora")
        self.assertTrue(values["enabled"])
        values.update(enabled=False, region="israel")
        self.assertEqual((await self.flow.async_step_init(values))["type"],"create_entry")
        self.engine.execute.assert_awaited_once_with("calendar_settings", {
            "enabled":False,"diaspora":False,"auto_sync":True,"candle_offset":18,
            "havdalah_offset":72,"capacity":16})

    async def test_failure_and_unloaded(self):
        self.engine.execute.side_effect=RuntimeError("failed")
        default=(await self.flow.async_step_init())["data_schema"]({})
        self.assertEqual((await self.flow.async_step_init(default))["errors"], {"base":"save_failed"})
        self.flow.hass.data.clear()
        self.assertEqual((await self.flow.async_step_init())["reason"],"not_loaded")
