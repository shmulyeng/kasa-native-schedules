import sys,json,types
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
package=sys.modules.setdefault("kasa_schedule",types.ModuleType("kasa_schedule"))
package.__path__=[str(Path(__file__).resolve().parents[1]/"custom_components/kasa_schedule")]
from kasa_schedule.jewish import Calendar,plan
settings=dict(enabled=True,diaspora=True,source="YidCal",time_zone="America/New_York",latitude=40.1,longitude=-74.3,elevation=15,candle_offset=18,havdalah_offset=72,auto_sync=True,capacity=16)
templates=[
dict(id="t1",device_id="a",name="Regular Wednesday lights",day_type="regular",days=["wed"],reference="fixed",time="19:30",offset=0,turn_on=True,enabled=True),
dict(id="t2",device_id="a",name="Erev Shabbos and Yom Tov lights",day_type="erev",days=["sun","mon","tue","wed","thu","fri","sat"],reference="sunset",offset=-60,turn_on=True,enabled=True),
dict(id="t3",device_id="b",name="Shabbos afternoon lights off",day_type="shabbos",days=["sat"],reference="fixed",time="14:00",offset=0,turn_on=False,enabled=True),
dict(id="t4",device_id="b",name="Motzei lights",day_type="motzei",days=["sun","mon","tue","wed","thu","fri","sat"],reference="havdalah",offset=10,turn_on=True,enabled=True)
]
preview=plan(Calendar(settings),templates,datetime(2027,4,14,8,tzinfo=ZoneInfo(settings["time_zone"])),14)
state=dict(settings=settings,templates=templates,owned={},status={},pending=[])
print(json.dumps(dict(state=state,preview=preview)))
