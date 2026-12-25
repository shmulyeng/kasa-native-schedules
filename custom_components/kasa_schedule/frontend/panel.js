/* Kasa Native Schedules — no external JS or CSS dependencies. */
const PANEL_VERSION = "0.5.0";
const PANEL_ELEMENT = "kasa-schedules-panel-v"+PANEL_VERSION.replaceAll(".","-");
const DAYS = ["sun","mon","tue","wed","thu","fri","sat"];
const LABELS = ["S","M","T","W","T","F","S"];
const FULL_DAYS = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const CACHE_PREFIX = "kasa-schedules:v1:";
const AUTO_REFRESH_MS = 120000;
const CACHE_MAX_AGE = 7 * 86400000;
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
// Self-contained action icons; accessible names remain on the real buttons.
const ACTION_ICONS={
  refresh:'<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.6 8a7 7 0 0 1 11.5-2.1L20 12M4 12l2.9 6.1A7 7 0 0 0 18.4 16"/>',
  add:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18M12 13v5M9.5 15.5h5"/>',
  copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 5V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h1"/>',
  trash:'<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
  edit:'<path d="m13.5 5.5 5 5M4 20l5.2-1.2L20 8l-5-5L4.8 13.2 4 20Z"/>',
  pause:'<path d="M9 5H6v14h3zM18 5h-3v14h3z"/>',
  play:'<path d="M8 5l12 7-12 7z"/>',
  collapse:'<path d="m6 15 6-6 6 6"/>',
  expand:'<path d="m6 9 6 6 6-6"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="M10 2h4l.6 3 1.5.9L19 5l2 3.5-2.3 2.1v1.8l2.3 2.1-2 3.5-2.9-.9-1.5.9-.6 3h-4l-.6-3-1.5-.9-2.9.9-2-3.5 2.3-2.1v-1.8L3 8.5 5 5l2.9.9 1.5-.9z"/>',
};
const iconButton=(action,label,icon,attrs="",variant="")=>`<button type="button" class="icon-button ${variant}" data-action="${esc(action)}" aria-label="${esc(label)}" title="${esc(label)}" ${attrs}><svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ACTION_ICONS[icon]}</svg></button>`;
const enabled = v => v === true || v === 1 || v === "1" || v === "true";
const clock = v => Number.isInteger(v) && v >= 0 && v < 1440 ? String(Math.floor(v/60)).padStart(2,"0")+":"+String(v%60).padStart(2,"0") : "";
const prettyDate = d => new Date(d+"T12:00:00").toLocaleDateString(undefined,{weekday:"short",month:"short",day:"numeric"});
const prettyClock = t => {
  if (!t) return "Unknown time";
  const [h,m] = t.split(":").map(Number);
  return (h % 12 || 12)+":"+String(m).padStart(2,"0")+(h < 12 ? " AM":" PM");
};
function groupDevices(devices, nameOf=d=>d.alias||d.model||"Unnamed device") {
  const floors=new Map();
  for(const d of devices){
    const key=d.floor_id||"__no_floor", roomKey=d.area_id||"__no_room";
    if(!floors.has(key))floors.set(key,{key,name:d.floor_name||"No floor assigned",level:Number.isFinite(d.floor_level)?d.floor_level:null,rooms:new Map(),count:0});
    const floor=floors.get(key);floor.count++;
    if(!floor.rooms.has(roomKey))floor.rooms.set(roomKey,{key:roomKey,name:d.area_name||"Unassigned",devices:[]});
    floor.rooms.get(roomKey).devices.push(d);
  }
  const sortName=(a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:"base"});
  return [...floors.values()].sort((a,b)=>(a.key==="__no_floor")-(b.key==="__no_floor")||(a.level??Infinity)-(b.level??Infinity)||sortName(a,b)).map(f=>({
    ...f,rooms:[...f.rooms.values()].sort((a,b)=>(a.key==="__no_room")-(b.key==="__no_room")||sortName(a,b)).map(r=>({...r,devices:r.devices.sort((a,b)=>nameOf(a).localeCompare(nameOf(b),undefined,{numeric:true,sensitivity:"base"}))}))
  }));
}
const CAL_TYPES={regular:"Regular weekday",erev_shabbos:"Erev Shabbos",erev_yom_tov:"Erev Yom Tov",shabbos:"Shabbos",yom_tov:"Yom Tov",motzei_shabbos:"Motzei Shabbos",motzei_yom_tov:"Motzei Yom Tov",chol_hamoed:"Chol Hamoed",holiday:"Specific Jewish holiday"};
const PRIMARY_CAL_TYPES=["regular","erev_shabbos","erev_yom_tov","shabbos","yom_tov"];
const LEGACY_CAL_TYPES={erev:["erev_shabbos","erev_yom_tov"],holy:["shabbos","yom_tov"],motzei:["motzei_shabbos","motzei_yom_tov"]};
const calendarTypes=t=>[...new Set((t?.day_types||[t?.day_type||"erev_shabbos"]).flatMap(v=>LEGACY_CAL_TYPES[v]||[v]))];
// Identifiers and regional availability match hdate 1.2.2 HOLIDAYS.
const HOLIDAY_GROUPS=[
  ["Tishrei",[
    ["erev_rosh_hashana","Erev Rosh Hashanah"],["rosh_hashana_i","Rosh Hashanah – day 1"],["rosh_hashana_ii","Rosh Hashanah – day 2"],
    ["tzom_gedaliah","Tzom Gedaliah"],["erev_yom_kippur","Erev Yom Kippur"],["yom_kippur","Yom Kippur"],
    ["erev_sukkot","Erev Sukkos"],["sukkot","Sukkos – day 1"],["sukkot_ii","Sukkos – day 2","diaspora"],
    ["hol_hamoed_sukkot","Chol Hamoed Sukkos"],["hoshana_raba","Hoshana Rabbah"],["shmini_atzeret","Shemini Atzeres"],["simchat_torah","Simchas Torah"]
  ]],
  ["Winter and Adar",[
    ["chanukah","Chanukah (all days)"],["asara_btevet","Asara B'Teves"],["tu_bshvat","Tu B'Shvat"],
    ["taanit_esther","Taanis Esther"],["purim","Purim"],["shushan_purim","Shushan Purim"]
  ]],
  ["Pesach through Av",[
    ["erev_pesach","Erev Pesach"],["pesach","Pesach – day 1"],["pesach_ii","Pesach – day 2","diaspora"],
    ["hol_hamoed_pesach","Chol Hamoed Pesach"],["pesach_vii","Pesach – day 7"],["pesach_viii","Pesach – day 8","diaspora"],
    ["lag_bomer","Lag BaOmer"],["erev_shavuot","Erev Shavuos"],["shavuot","Shavuos – day 1"],["shavuot_ii","Shavuos – day 2","diaspora"],
    ["tzom_tammuz","Shivah Asar B'Tammuz"],["tisha_bav","Tisha B'Av"],["tu_bav","Tu B'Av"]
  ]],
  ["Other observances",[
    ["rosh_chodesh","Rosh Chodesh"],["yom_hashoah","Yom HaShoah"],["yom_hazikaron","Yom HaZikaron"],
    ["yom_haatzmaut","Yom HaAtzmaut"],["yom_yerushalayim","Yom Yerushalayim"],
    ["family_day","Family Day","israel"],["memorial_day_unknown","Memorial Day for unknown soldiers","israel"],
    ["rabin_memorial_day","Rabin Memorial Day","israel"],["zeev_zhabotinsky_day","Ze'ev Jabotinsky Day","israel"]
  ]]
];
const holidayLabel=id=>HOLIDAY_GROUPS.flatMap(([,items])=>items).find(([key])=>key===id)?.[1]||id;
function holidayPicker(id,selected="",diaspora=true){
  const region=diaspora?"diaspora":"israel";
  const option=([key,label])=>`<option value="${esc(key)}" ${key===selected?"selected":""}>${esc(label)}</option>`;
  const groups=HOLIDAY_GROUPS.map(([label,items])=>[label,items.filter(([, ,only])=>!only||only===region)]);
  const known=groups.some(([,items])=>items.some(([key])=>key===selected));
  // Preserve legacy or out-of-region selections when editing, rather than changing the schedule silently.
  return `<label for="${esc(id)}">Jewish holiday</label><select id="${esc(id)}" name="holiday"><option value="" ${selected?"":"selected"} disabled>Choose a holiday</option>${selected&&!known?option([selected,"Saved holiday: "+holidayLabel(selected)+" (not in current options)"]):""}${groups.map(([label,items])=>`<optgroup label="${esc(label)}">${items.map(option).join("")}</optgroup>`).join("")}</select>`;
}
const calendarTypeLabel=t=>calendarTypes(t).map(v=>v==="holiday"&&t?.holiday?holidayLabel(t.holiday):CAL_TYPES[v]||v).join(" · ");
const calendarTypePicker=(types=[],name="day_types")=>{
  const option=k=>`<label class="cal-day-option"><input type="checkbox" name="${esc(name)}" value="${esc(k)}" ${types.includes(k)?"checked":""}><span>${esc(CAL_TYPES[k])}</span></label>`;
  const extra=Object.keys(CAL_TYPES).filter(k=>!PRIMARY_CAL_TYPES.includes(k));
  return `<fieldset class="field fieldset cal-type-picker"><legend>Calendar day types</legend><div class="cal-day-grid">${PRIMARY_CAL_TYPES.map(option).join("")}</div><details class="cal-other-types" ${extra.some(k=>types.includes(k))?"open":""}><summary>Other day types</summary><div class="cal-day-grid">${extra.map(option).join("")}</div></details><div class="muted">Select any number. Matches use candle lighting and Havdalah, not midnight. Overlapping types run once.</div></fieldset>`;
};
const CAL_REFS={fixed:"Fixed time",sunset:"Sunset",sunrise:"Sunrise",candle_lighting:"Candle lighting",havdalah:"Havdalah",chatzos:"Chatzos"};
const FADE_PRESETS = [0,1,5,15,30,60,300,600,900,1800,2700,3600];
const fadeLabel = seconds => seconds === 0 ? "Instant" : seconds >= 60 && seconds % 60 === 0
  ? (seconds/60)+" minute"+(seconds===60?"":"s") : seconds+" second"+(seconds===1?"":"s");
function ruleView(r) {
  const smart = "week_day" in r || "s_type" in r || "desired_states" in r;
  const mode = smart ? r.s_type : r.stime_opt;
  const fixed = smart ? mode === "normal" : mode === 0;
  const time = fixed ? clock(smart ? r.s_min : r.smin) : "";
  const solar = smart ? (["sunrise","sunset"].includes(mode) ? mode : "") : (mode === 1 ? "sunrise" : mode === 2 ? "sunset" : "");
  const offset = smart ? r.time_offset : r.soffset;
  const repeat = smart ? r.mode === "repeat" : r.repeat === 1;
  const days = DAYS.filter((_,i)=> smart ? (Number(r.week_day) & (1<<i)) !== 0 : enabled(r.wday?.[i]));
  const date = r.year > 0 && r.month > 0 && r.day > 0 ? String(r.year).padStart(4,"0")+"-"+String(r.month).padStart(2,"0")+"-"+String(r.day).padStart(2,"0") : "";
  let on;
  if (smart) {
    if (typeof r.desired_states?.on === "boolean") on = r.desired_states.on;
    else if (["on","off"].includes(r.s_action)) on = r.s_action === "on";
  } else if (r.sact === 2 && r.s_light?.on_off !== undefined) on = enabled(r.s_light.on_off);
  else if ([0,1].includes(r.sact)) on = r.sact === 1;
  const when = time ? prettyClock(time) : solar ? solar[0].toUpperCase()+solar.slice(1)+(offset ? " "+(offset>0?"+":"")+offset+" min":"") : "Device-defined time";
  const rawFade=smart ? r.desired_states?.transition_period : (r.s_dimmer?.transition_period ?? r.s_light?.transition_period);
  // HS220-style native dimmer schedules store Instant as 1000 ms.
  const fade=typeof rawFade==="number" && Number.isFinite(rawFade) && rawFade>=0
    ? (!smart && r.s_dimmer?.transition_period===1000 ? 0 : rawFade/1000) : undefined;
  return {time, when, repeat, days, date, on, fade, enabled: enabled(r.enable), name:r.name || "", id:String(r.id ?? ""), solar};
}
const styles = `
.calendar-nav {display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0 0 18px;}
.calendar-nav button[aria-pressed="true"], .calendar-nav button[aria-pressed="true"]:hover:not(:disabled) {background:var(--primary-color,#0288d1);color:white;border-color:transparent;}
.calendar-nav button:last-child {margin-left:auto;}
.cal-layout {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,390px),1fr));gap:14px;align-items:start;}
.cal-card {background:var(--card-background-color,#fff);border:1px solid var(--divider-color,#dfe4ea);border-radius:14px;padding:16px;min-width:0;}
.cal-card h3 {margin:0;font-size:17px;}
.cal-card-head {display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;}
.cal-row {padding:12px 0;border-top:1px solid var(--divider-color,#e5e7eb);display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap;}
.cal-row > div {min-width:0;overflow-wrap:anywhere;}
.cal-when {font-weight:650;}
.cal-preview-list {max-height:430px;overflow:auto;}
.calendar-fields .field+.field {margin-top:10px;}
.cal-actions {display:flex;gap:6px;flex-wrap:wrap;}
.cal-status {margin:12px 0;padding:12px;border:1px solid var(--divider-color,#dfe4ea);border-radius:9px;font-size:13px;overflow-wrap:anywhere;}
.cal-short {font-size:12px;color:var(--secondary-text-color,#687281);margin:6px 0;}
.cal-preview-draft {max-height:240px;overflow:auto;}
#calendar-pane {margin-bottom:16px;}
.cal-day-grid {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;margin:5px 0;}
.cal-type-picker > .cal-day-grid > label:first-child {grid-column:1/-1;}
.cal-day-option {display:flex;align-items:center;gap:8px;min-width:0;padding:9px 8px;border:1px solid var(--divider-color,#d6d9df);border-radius:8px;background:var(--card-background-color,#fff);font-size:13px;cursor:pointer;}
.cal-day-option:has(input:checked) {background:color-mix(in srgb,var(--primary-color,#0288d1) 12%,var(--card-background-color,#fff));border-color:var(--primary-color,#0288d1);}
.cal-day-option input {margin:0;flex:none;accent-color:var(--primary-color,#0288d1);width:17px;height:17px;}
.cal-other-types {margin:5px 0 7px;}
.cal-type-badge {color:var(--primary-color,#0288d1);font-weight:600;font-size:12px;}

:host { display:block; background:var(--primary-background-color,#f4f5f7); color:var(--primary-text-color,#18202a); min-height:100%; font:inherit; }
* {box-sizing:border-box;}
[hidden]{display:none!important;}
.header { position:sticky; top:0; z-index:5; display:flex; align-items:center; gap:14px; padding:12px 22px; background:var(--app-header-background-color,var(--card-background-color,#fff)); color:var(--app-header-text-color,var(--primary-text-color,#18202a)); border-bottom:1px solid var(--divider-color,#e5e7eb); min-height:64px; }
.header .brand-icon {width:34px;height:34px;object-fit:contain;flex-shrink:0;}
.header h1 { font-size:21px; font-weight:600; margin:0; flex:1; }
.panel-version {display:block;font-size:11px;line-height:1.1;font-weight:400;opacity:.7;margin-top:3px;}
main {max-width:1800px;margin:auto;padding:24px 24px 56px;container-type:inline-size;}
.top {display:flex;align-items:end;justify-content:space-between;gap:18px;margin-bottom:20px;flex-wrap:wrap;}
h2 {font-size:26px;line-height:1.15;margin:0 0 7px;font-weight:650;letter-spacing:-.035em;}
.muted {color:var(--secondary-text-color,#687281);font-size:13px;}
.stats {display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:20px;}
.stat,.device,.notice {background:var(--card-background-color,#fff);border:1px solid var(--divider-color,#e2e5e9);border-radius:14px;}
.stat {padding:16px 18px;display:flex;flex-direction:column;gap:6px;}
.stat strong {font-size:27px;font-weight:650;font-variant-numeric:tabular-nums;}
.toolbar {display:flex;align-items:center;gap:10px;margin:4px 0 16px;flex-wrap:wrap;}
input,select {padding:10px 12px;border:1px solid var(--divider-color,#ccd0d7);border-radius:8px;background:var(--card-background-color,#fff);color:var(--primary-text-color,#18202a);font:inherit;min-width:0;}
input[type=search] {flex:1;min-width:140px;}
button {border:1px solid var(--divider-color,#d6d9df);border-radius:8px;padding:9px 13px;font:inherit;font-size:13px;font-weight:600;cursor:pointer;color:var(--primary-text-color,#18202a);background:var(--card-background-color,#fff);white-space:nowrap;}
button:hover:not(:disabled) {background:var(--secondary-background-color,#edf1f5);}
button:focus-visible,input:focus-visible,select:focus-visible {outline:2px solid var(--primary-color,#03a9f4);outline-offset:2px;}
button:disabled {opacity:.45;cursor:not-allowed;}
button.icon-button {display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;padding:0;flex:none;border-radius:9px;}
button.icon-button svg {width:21px;height:21px;pointer-events:none;flex:none;}
button.icon-button.danger {color:var(--error-color,#d32f2f);}
button.icon-button.danger:hover:not(:disabled) {background:color-mix(in srgb,var(--error-color,#d32f2f) 9%,var(--card-background-color,#fff));}
@media(max-width:700px){button.icon-button{width:44px;height:44px;}}
.primary {background:var(--primary-color,#0288d1);color:var(--text-primary-color,#fff);border-color:transparent;}
.primary:hover:not(:disabled) {filter:brightness(.94);background:var(--primary-color,#0288d1);}
.danger {color:var(--error-color,#d32f2f);}
.device {margin:0;overflow:hidden;min-width:0;align-self:start;}
#devices {display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%, 360px),1fr));gap:14px;align-items:start;}
#devices > .notice,.floor-heading,.room-heading {grid-column:1/-1;}
.floor-heading {margin:14px 0 0;min-width:0;}
.floor-toggle {display:flex;width:100%;align-items:center;gap:10px;padding:12px 14px;text-align:left;border-radius:10px;white-space:normal;}
.floor-toggle .floor-name {flex:1;min-width:0;overflow-wrap:anywhere;font-size:20px;font-weight:650;}
.floor-toggle .floor-count {flex:none;font-weight:400;}
.floor-toggle .chevron {font-size:19px;color:var(--secondary-text-color,#687281);line-height:1;}
.floor-heading:first-child {margin-top:0;}

.floor-heading ha-icon {color:var(--primary-color,#0288d1);}
.room-heading {display:flex;align-items:center;gap:8px;justify-content:space-between;margin:3px 0 -4px;padding:0 3px;}
.tile-room {display:none;font-size:11px;color:var(--secondary-text-color,#687281);font-weight:600;margin-bottom:4px;overflow-wrap:anywhere;}
@container (min-width: 734px) { .room-heading {display:none;} .tile-room {display:block;} }
.room-heading h3 {margin:0;font-size:14px;letter-spacing:.015em;font-weight:650;color:var(--secondary-text-color,#687281);}
.room-heading .muted {font-size:12px;}

.device-head {display:flex;justify-content:space-between;align-items:center;gap:11px;padding:14px;flex-wrap:wrap;}
.device-title {display:flex;align-items:center;gap:10px;min-width:0;flex:1 1 100%;}
.device-title > div:last-child {min-width:0;overflow-wrap:anywhere;}
.device-icon {display:grid;place-items:center;background:color-mix(in srgb,var(--primary-color,#039be5) 13%,transparent);color:var(--primary-color,#039be5);border-radius:12px;width:43px;height:43px;flex:none;}
.device-icon ha-icon {--mdc-icon-size:24px}
.device-title h3 {font-size:17px;font-weight:650;margin:0 0 4px;overflow-wrap:anywhere;}
.device-controls,.row-controls {display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;}
.device-controls {width:100%;justify-content:flex-end;}
.device-controls > .status {margin-right:auto;}
.device-controls button,.row-controls button {padding:8px 10px;}
.device-controls button.icon-button,.row-controls button.icon-button{padding:0;}
.status {font-size:12px;font-weight:600;border-radius:20px;padding:5px 9px;background:var(--secondary-background-color,#f2f3f5);}
.status.good {color:var(--success-color,#218247);background:color-mix(in srgb,var(--success-color,#218247) 10%,transparent);}
.status.warn {color:var(--warning-color,#bc7100);background:color-mix(in srgb,var(--warning-color,#bc7100) 12%,transparent);}
.status.bad {color:var(--error-color,#c62828);background:color-mix(in srgb,var(--error-color,#c62828) 10%,transparent);}
.content {border-top:1px solid var(--divider-color,#e2e5e9);padding:0 14px;}
.rule {display:grid;grid-template-columns:minmax(0,1fr);grid-template-areas:"identity" "week" "controls";align-items:center;gap:9px;padding:13px 0;border-bottom:1px solid var(--divider-color,#e5e7eb);}
.rule-identity {grid-area:identity;display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0;}
.rule-main {min-width:0;display:grid;gap:4px;}
.rule-actions {grid-area:controls;display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:space-between;}
.rule-week {grid-area:week;min-width:0;}
.rule-time-box {flex:0 1 auto;min-width:0;}
.rule-time {font-size:22px;line-height:1.15;font-weight:700;letter-spacing:-.045em;font-variant-numeric:tabular-nums;}
.rule-name {font-size:14px;font-weight:600;overflow-wrap:anywhere;}
.rule-sub {display:flex;align-items:center;gap:7px;flex-wrap:wrap;}
.rule-state {display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
.rule.disabled-rule .day.active {background:color-mix(in srgb,var(--secondary-text-color,#687281) 15%,transparent);color:var(--secondary-text-color,#687281);border-color:color-mix(in srgb,var(--secondary-text-color,#687281) 35%,transparent);}
.days,.week {display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;}
.day {text-align:center;font-size:13px;font-weight:550;padding:8px 2px;border-radius:8px;min-width:0;border:1px solid var(--divider-color,#e1e5eb);background:var(--secondary-background-color,#f2f4f6);color:var(--secondary-text-color,#697786);}
.day.active {background:color-mix(in srgb,var(--primary-color,#0288d1) 15%,var(--card-background-color,#fff));color:var(--primary-text-color,#18202a);font-weight:700;border-color:color-mix(in srgb,var(--primary-color,#0288d1) 60%,transparent);}
.day.active::after {content:"";display:block;width:5px;height:5px;margin:5px auto 0;border-radius:50%;background:var(--primary-color,#0288d1);}
.day:not(.active)::after {content:"";display:block;height:5px;margin-top:5px;}
.disabled-rule .day.active::after {background:var(--secondary-text-color,#687281);}
.refresh-status {display:flex;gap:8px;align-items:center;font-size:13px;color:var(--secondary-text-color,#687281);}
.spinner {display:inline-block;width:13px;height:13px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:spin .9s linear infinite;flex:none;}
@keyframes spin {to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.spinner{animation:none;}}
.last-read {font-size:12px;color:var(--secondary-text-color,#687281);}
.rule-on {color:var(--success-color,#218247);}
.rule-off {color:var(--secondary-text-color,#687281);}

.rule:last-child {border-bottom:0}
.notice {padding:14px 16px;margin:10px 0 16px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;}
.notice.bad {color:var(--error-color,#b32222);}
.empty {padding:19px 0;color:var(--secondary-text-color,#687281);font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere;}
.scheduler-warning {padding:12px 0;color:var(--warning-color,#a66b00);font-size:13px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;}
dialog {border:1px solid var(--divider-color,#ddd);border-radius:16px;background:var(--card-background-color,#fff);color:var(--primary-text-color,#18202a);width:min(495px,calc(100vw - 28px));padding:22px;box-shadow:0 15px 50px #0003;}
dialog .copy-target-list {display:grid;gap:6px;max-height:300px;overflow:auto;padding:2px;}
.schedule-targets {border:1px solid var(--divider-color,#d6d9df);border-radius:10px;padding:10px 12px;}
.schedule-targets summary {cursor:pointer;font-weight:600;}
.schedule-targets .target-search {width:100%;margin:10px 0;}
.schedule-targets .copy-target-list {max-height:240px;}
.target-group {font-size:12px;font-weight:650;color:var(--secondary-text-color,#687281);padding:6px 3px 2px;}
.plan-edge {border:1px solid var(--divider-color,#d6d9df);border-radius:12px;padding:12px;min-width:0;display:grid;gap:12px;}
.plan-edge legend{padding:0 5px;font-size:15px;font-weight:650;}
.shared-plans {margin-bottom:18px;}
.shared-plan-grid {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr));gap:10px;}
.shared-plan {padding:12px;border:1px solid var(--divider-color,#d6d9df);border-radius:10px;min-width:0;}
.shared-plan h4 {margin:0;overflow-wrap:anywhere;}
.shared-plan .row-controls {margin-top:10px;}
.fade-warning {color:var(--warning-color,#996300);background:color-mix(in srgb,var(--warning-color,#996300) 8%,var(--card-background-color,#fff));border:1px solid color-mix(in srgb,var(--warning-color,#996300) 35%,transparent);border-radius:9px;padding:10px;font-size:13px;overflow-wrap:anywhere;}

.copy-target {display:flex;align-items:center;gap:10px;padding:10px;border:1px solid var(--divider-color,#dadde2);border-radius:8px;cursor:pointer;min-width:0;}
.copy-target:has(input:checked){border-color:var(--primary-color,#0288d1);background:color-mix(in srgb,var(--primary-color,#0288d1) 10%,transparent);}
.copy-target input{flex:none;accent-color:var(--primary-color,#0288d1);width:18px;height:18px;}
.copy-target span{min-width:0;overflow-wrap:anywhere;}
dialog::backdrop {background:#0007;}
dialog h3 {margin:0 0 5px;font-size:20px;}
form {display:grid;gap:14px;margin-top:18px;}
.field {display:grid;gap:6px;}
.field label,.field legend {font-weight:600;font-size:13px;}
.fieldset {border:0;padding:0;margin:0;min-width:0;}
.week {gap:5px;}
.week label {cursor:pointer;min-width:0;position:relative;text-align:center;}
.week input {position:absolute;opacity:0;width:1px;height:1px;}
.week span {display:block;border:1px solid var(--divider-color,#dadde2);padding:9px 4px;border-radius:7px;font-size:12px;}
.week input:checked+span {background:color-mix(in srgb,var(--primary-color,#0288d1) 19%,transparent);border-color:var(--primary-color,#0288d1);}
.week input:focus-visible+span {outline:2px solid var(--primary-color,#0288d1);}
.actions {display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:7px;}
.check {display:flex;align-items:center;gap:8px;font-size:14px;}
.check input {width:18px;height:18px;}
details {padding:4px 0 10px;color:var(--secondary-text-color,#687281);font-size:12px;}
pre {max-height:260px;overflow:auto;white-space:pre-wrap;word-break:break-all;}
@media(max-width:700px) { main{padding:18px 12px 36px}.header{padding:10px 12px}.header h1{font-size:18px}.stats{grid-template-columns:repeat(2,1fr);gap:8px}.stat{padding:12px}.stat strong{font-size:23px}.device-head{padding:14px}.content{padding:0 14px}.rule{grid-template-columns:minmax(0,1fr);grid-template-areas:"identity" "week" "controls";gap:10px}.rule-identity{gap:12px;justify-content:space-between}.rule-time-box{min-width:0}.rule-time{font-size:22px}.rule-actions{justify-content:space-between;gap:8px}.days{gap:4px}.day{font-size:12px;padding:9px 1px}.row-controls{justify-content:flex-end}.device-controls{width:100%;justify-content:flex-end}.device-title{min-width:0}.top h2{font-size:23px} }
`;
class KasaSchedulesPanel extends HTMLElement {
  constructor() {
    super(); this.attachShadow({mode:"open"}); this.devices=[]; this.data=new Map(); this.writeErrors=new Map();
    this.search=""; this.filter="all"; this.collapsed=new Set(); this.collapsedFloors=new Set(); this.busy=new Set(); this.readVersions=new Map(); this.generation=0; this.cacheKey=null; this.loading=false; this.message=""; this.error=""; this.discoveryErrors=[]; this.calendarState=null; this.calendarPreview=null; this.calendarOpen=false; this.calendarError=""; this.calendarBusy=false; this.ready=false;
    this.shadowRoot.addEventListener("click", e=>this.click(e));
    this.shadowRoot.addEventListener("input", e=>this.input(e));
    this.shadowRoot.addEventListener("change", e=>this.change(e));
    this.shadowRoot.addEventListener("submit", e=>this.submit(e));
  }
  set hass(value) {
    const key=value?.user?.id ? CACHE_PREFIX+value.user.id : null;
    if(key!==this.cacheKey){
      this.generation++;this.cacheKey=key;this.ready=false;this.loading=false;
      this.devices=[];this.data=new Map();this.readVersions=new Map();this.busy=new Set();this.writeErrors=new Map();
      this.error="";this.discoveryErrors=[];this.message="";this.lastRefresh=0;this.search="";this.filter="all";this.collapsed.clear();this.collapsedFloors.clear();this.calendarState=null;this.calendarPreview=null;this.calendarOpen=false;this.calendarError="";this.calendarBusy=false;
      this.shadowRoot.querySelector("dialog")?.close();
      const search=this.shadowRoot.querySelector("#search"), filter=this.shadowRoot.querySelector("#filter");
      if(search)search.value="";if(filter)filter.value="all";
    }
    this._hass=value;
    if (!this.ready && value && this.isConnected) this.start();
    const menu=this.shadowRoot.querySelector("ha-menu-button"); if(menu) menu.hass=value;
  }
  get hass() {return this._hass;}
  set narrow(value) {this._narrow=value; const menu=this.shadowRoot.querySelector("ha-menu-button");if(menu)menu.narrow=value;}
  start(){
    this.ready=true;this.loadFloorPreferences();this.loadCache();this.render();this.refreshAll();this.loadCalendar();
    if(!this.timer)this.timer=setInterval(()=>{if(this.isConnected&&document.visibilityState!=="hidden"){this.refreshAll(true);if(!this.calendarBusy)this.loadCalendar(this.calendarOpen);}},AUTO_REFRESH_MS);
  }
  connectedCallback(){this.render();if(this._hass&&!this.ready)this.start();}
  disconnectedCallback(){
    this.generation++;this.loading=false;this.ready=false;clearInterval(this.timer);this.timer=null;
    this.readVersions.clear();this.busy.clear();
    for(const [id,state] of this.data)this.data.set(id,{...state,loading:false,cached:Array.isArray(state.rules)});
  }
  loadFloorPreferences(){
    if(!this.cacheKey)return;
    try{
      const stored=JSON.parse(localStorage.getItem(this.cacheKey+":floors")||"[]");
      this.collapsedFloors=new Set(Array.isArray(stored)?stored.filter(v=>typeof v==="string"):[]);
    }catch{this.collapsedFloors=new Set();}
  }
  toggleFloor(key){
    if(!this.collapsedFloors)this.collapsedFloors=new Set();
    this.collapsedFloors.has(key)?this.collapsedFloors.delete(key):this.collapsedFloors.add(key);
    if(this.cacheKey)try{localStorage.setItem(this.cacheKey+":floors",JSON.stringify([...this.collapsedFloors]));}catch{}
    this.renderList();
  }
  loadCache(){
    if(!this.cacheKey)return;
    try{
      const payload=JSON.parse(localStorage.getItem(this.cacheKey)||"null");
      if(!payload || !Array.isArray(payload.devices) || !Array.isArray(payload.states) || !Number.isFinite(payload.savedAt) || Date.now()-payload.savedAt>CACHE_MAX_AGE)return;
      this.devices=payload.devices.filter(d=>d&&typeof d.device_id==="string");
      this.data=new Map(payload.states.filter(x=>Array.isArray(x)&&x.length===2&&Array.isArray(x[1]?.rules)&&Number.isFinite(x[1].readAt)&&Date.now()-x[1].readAt<=CACHE_MAX_AGE).map(([id,state])=>[id,{...state,cached:true,loading:false}]));
      this.lastRefresh=payload.lastRefresh||0;
    }catch{/* Cache is optional; device refresh still runs. */}
  }
  saveCache(){
    if(!this.cacheKey)return;
    try{
      const states=this.devices.flatMap(d=>{const id=this.id(d),s=this.data.get(id);if(!Array.isArray(s?.rules)||!s.readAt)return [];const {loading,error,cached,...stored}=s;return [[id,stored]];});
      localStorage.setItem(this.cacheKey,JSON.stringify({savedAt:Date.now(),lastRefresh:this.lastRefresh||0,devices:this.devices.filter(d=>d.device_id),states}));
    }catch{/* Storage disabled or full; keep using in-memory results. */}
  }
  nextRead(id){const token=(this.readVersions.get(id)||0)+1;this.readVersions.set(id,token);return token;}
  async loadCalendar(withPreview=false){
    const gen=this.generation;
    try{
      const state=await this.rpc("calendar_get");
      if(gen!==this.generation||!state?.settings||this.calendarBusy)return;
      this.calendarState=state;
      if(state.settings.enabled&&(withPreview||!this.calendarPreview)){
        const preview=await this.rpc("calendar_preview",{days:14});
        if(gen!==this.generation||this.calendarBusy)return;
        this.calendarPreview=preview;
      }else if(!state.settings.enabled)this.calendarPreview=null;
      if(gen===this.generation){this.calendarError="";this.renderCalendar();this.renderSharedPlans();this.renderList();}
    }catch(e){if(gen===this.generation){this.calendarError=this.errorText(e);this.renderCalendar();this.renderSharedPlans();this.renderList();}}
  }
  calendarTarget(t){return this.devices.find(d=>d.device_id===t.device_id&&(d.outlet??null)===(t.outlet??null));}
  calendarName(t){const d=this.calendarTarget(t);return d?this.deviceName(d):"Unavailable device";}
  calendarSummary(t){return calendarTypeLabel(t)+" · "+(t.reference==="fixed"?prettyClock(t.time):((t.offset?Math.abs(t.offset)+" min "+(t.offset<0?"before ":"after "):"")+(CAL_REFS[t.reference]||t.reference)))}
  isManaged(d,r){
    const k=d.device_id+":"+(d.outlet??"");
    return this.sharedNative(d,r)||Object.values(this.calendarState?.owned?.[k]?.rules||{}).some(v=>String(v.id)===String(r.id));
  }
  calendarRows(preview,limit=100){
    if(!preview)return '<div class="muted">Select Preview to calculate upcoming actions.</div>';
    const errors=(preview.errors||[]).map(e=>'<div class="cal-status danger">'+esc(e)+'</div>').join("");
    return errors+(preview.events||[]).slice(0,limit).map(e=>`<div class="cal-row"><div><div class="cal-when">${esc(prettyDate(e.date))} · ${esc(prettyClock(e.time))}</div><div class="muted">${esc(e.day_type)} · ${esc(this.calendarName(e))}</div><div class="cal-short">${esc(e.name)} · ${this.calendarState?.owned?.[e.device_id+":"+(e.outlet??"")]?.rules?.[e.key]?"Previously programmed":"Planned"}</div></div><span class="status ${e.turn_on?"good":""}">${e.turn_on?"ON":"OFF"}</span></div>`).join("")+(!(preview.events||[]).length?'<div class="empty">No matching upcoming events.</div>':"");
  }
  calendarEnabled(){return !!this.calendarState?.settings?.enabled;}
  templatesFor(d){return this.calendarEnabled()?(this.calendarState.templates||[]).filter(t=>t.device_id===d.device_id&&(t.outlet??null)===(d.outlet??null)):[];}
  nativeRulesFor(d,s){return (s.rules||[]).filter(r=>!this.sharedNative(d,r)&&(!this.calendarEnabled()||!this.isManaged(d,r)));}
  renderCalendar(){
    const pane=this.shadowRoot?.querySelector("#calendar-pane");if(!pane)return;
    const state=this.calendarState, settings=state?.settings, enabled=this.calendarEnabled();
    const pending=Object.values(state?.owned||{}).some(x=>Object.keys(x.rules||{}).length)||(state?.pending||[]).length;
    pane.hidden=!enabled&&!pending;
    if(pane.hidden){pane.innerHTML="";pane._markup="";return;}
    const statuses=Object.entries(state?.status||{});
    const statusMarkup=statuses.map(([key,value])=>`<div class="cal-status"><strong>${esc(this.calendarName({device_id:key.split(":")[0],outlet:key.split(":")[1]?Number(key.split(":")[1]):null}))}</strong><div class="${value.error?"danger":"muted"}">${esc(value.error||(`${value.programmed||0} native actions verified`+(value.through?" · through "+value.through.slice(0,10):"")))}</div>${(value.warnings||[]).map(w=>'<div class="cal-short">'+esc(w)+'</div>').join("")}${state.pending?.includes(key)?`<button data-action="calendar-ack" data-target="${esc(key)}">Acknowledge inspected rules</button>`:""}</div>`).join("");
    const markup=enabled?`<div class="cal-card"><div class="cal-card-head"><div><h3>Upcoming calendar schedules</h3><span class="muted">Next 14 days · ${esc(settings.diaspora?"Diaspora":"Israel")}</span></div><div class="cal-actions">${iconButton("calendar-preview","Refresh preview","refresh",this.calendarBusy?"disabled":"")}<button data-action="calendar-sync" class="primary" ${this.calendarBusy?"disabled":""}>Program devices</button></div></div>
    ${this.calendarError?'<div class="notice bad">'+esc(this.calendarError)+'</div>':""}
    <details class="upcoming" ${this.calendarOpen?"open":""}><summary>View upcoming schedules ${this.calendarPreview?.events?.length!=null?"("+this.calendarPreview.events.length+")":""}</summary><div class="cal-preview-list">${this.calendarRows(this.calendarPreview)}</div></details>
    <details class="program-status"><summary>Device programming status</summary><div class="cal-short">Rolling 7-day window; extended across consecutive holy days. Preview is not proof of programming.</div>${statusMarkup||'<div class="empty">No calendar rules programmed yet.</div>'}</details></div>`
    :`<div class="notice">Previously programmed managed rules may remain until the next safe cleanup. <button data-action="calendar-sync" ${this.calendarBusy?"disabled":""}>Clean up managed rules</button>${this.calendarError?'<div class="danger">'+esc(this.calendarError)+'</div>':""}${statusMarkup}</div>`;
    if(pane._markup!==markup){
      const upcoming=pane.querySelector(".upcoming")?.open, status=pane.querySelector(".program-status")?.open, scroll=pane.querySelector(".cal-preview-list")?.scrollTop||0;
      pane.innerHTML=markup;pane._markup=markup;
      const u=pane.querySelector(".upcoming"), st=pane.querySelector(".program-status"), l=pane.querySelector(".cal-preview-list");
      if(u){u.open=upcoming??this.calendarOpen;u.ontoggle=()=>{this.calendarOpen=u.open;if(u.open&&!this.calendarPreview&&!this.calendarBusy)this.loadCalendar(true);};}
      if(st)st.open=!!status;if(l)l.scrollTop=scroll;
    }
  }
  openCalendarSettings(){
    const s=this.calendarState?.settings;
    if(!s)return;
    const dialog=this.shadowRoot.querySelector("dialog");
    dialog.innerHTML=`<h3>Calendar settings</h3><form id="calendar-settings-form">
      <label class="check"><input name="enabled" type="checkbox" ${s.enabled?"checked":""}>Enable Jewish calendar options</label>
      <div class="muted">Automatically defaults on when YidCal or Jewish Calendar is configured. Disabling stops new calendar rules and removes managed rules at the next safe sync.</div>
      <div class="field"><label for="region">Holiday observance</label><select id="region" name="diaspora"><option value="true" ${s.diaspora?"selected":""}>Diaspora (Chutz La'aretz)</option><option value="false" ${!s.diaspora?"selected":""}>Israel</option></select><div class="muted">Default source: ${esc(s.source)}</div></div>
      <label class="check"><input name="auto_sync" type="checkbox" ${s.auto_sync?"checked":""}>Automatically refresh device schedules every hour</label>
      <div class="field"><label for="candles">Candle lighting: minutes before sunset</label><input id="candles" name="candle_offset" type="number" min="0" max="120" value="${esc(s.candle_offset)}" required></div>
      <div class="field"><label for="havdalah">Havdalah: minutes after sunset (0 = calculated nightfall)</label><input id="havdalah" name="havdalah_offset" type="number" min="0" max="180" value="${esc(s.havdalah_offset)}" required></div>
      <div class="field"><label for="capacity">Default capacity for devices that don't report a limit</label><input id="capacity" name="capacity" type="number" min="1" max="64" value="${esc(s.capacity)}" required></div>
      <div class="muted">Calendar location and timezone: ${esc(s.time_zone)}. Device clocks must match Home Assistant. Automatic programming pauses during Shabbos and Yom Tov.</div>
      <div id="form-error" class="danger" role="alert"></div><div class="actions"><button type="button" data-action="close">Cancel</button><button class="primary" type="submit">Save settings</button></div></form>`;
    dialog.showModal();
  }
  openCalendarEditor(t){
    const dialog=this.shadowRoot.querySelector("dialog");
    const target=t?this.calendarTarget(t):null;
    const opt=(obj,selected)=>Object.entries(obj).map(([v,l])=>`<option value="${esc(v)}" ${v===selected?"selected":""}>${esc(l)}</option>`).join("");
    this.calendarEditing=t||null;
    dialog.innerHTML=`<h3>${t?"Edit":"New"} calendar schedule</h3><form id="calendar-editor">
      <div class="field"><label for="cal-device">Device</label><select id="cal-device" name="device" required>${t&&!target?'<option value="" selected disabled>Original device unavailable</option>':""}${this.devices.filter(d=>d.device_id).map(d=>`<option value="${esc(this.id(d))}" ${target===d?"selected":""}>${esc(this.deviceName(d))}</option>`).join("")}</select></div>
      <div class="field"><label for="cal-name">Schedule name</label><input id="cal-name" name="name" maxlength="64" required value="${esc(t?.name||"")}" placeholder="Erev Shabbos lights"></div>
      ${calendarTypePicker(calendarTypes(t))}
      <div class="field cal-holiday" ${calendarTypes(t).includes("holiday")?"":"hidden"}>${holidayPicker("cal-holiday",t?.holiday||"",this.calendarState?.settings?.diaspora)}</div>
      <fieldset class="field fieldset"><legend>Civil weekdays</legend><div class="muted">Friday night is Friday; select all days to include every occurrence.</div><div class="week">${DAYS.map((d,i)=>`<label title="${FULL_DAYS[i]}"><input name="days" type="checkbox" value="${d}" aria-label="${FULL_DAYS[i]}" ${(!t||t.days.includes(d))?"checked":""}><span>${LABELS[i]}</span></label>`).join("")}</div></fieldset>
      <div class="field"><label for="cal-reference">Time reference</label><select name="reference" id="cal-reference">${opt(CAL_REFS,t?.reference||"sunset")}</select></div>
      <div class="field cal-fixed" ${t?.reference==="fixed"?"":"hidden"}><label for="cal-time">Local time</label><input id="cal-time" name="time" type="time" value="${esc(t?.time||"18:00")}"></div>
      <div class="field cal-offset" ${t?.reference==="fixed"?"hidden":""}><label for="cal-minutes">Offset (minutes)</label><div style="display:flex;gap:8px"><input id="cal-minutes" name="minutes" type="number" min="0" max="720" value="${Math.abs(t?.offset??-60)}" required style="flex:1"><select name="direction"><option value="-1" ${(t?.offset??-60)<0?"selected":""}>Before</option><option value="1" ${(t?.offset??-60)>=0?"selected":""}>After</option></select></div></div>
      <div class="field"><label for="cal-power">Action</label><select name="power" id="cal-power"><option value="on" ${t?.turn_on!==false?"selected":""}>Turn ON</option><option value="off" ${t?.turn_on===false?"selected":""}>Turn OFF</option></select></div>
      <div class="field"><label for="cal-fade">Fade rate (compatible dimmers only)</label><select id="cal-fade" name="fade"><option value="">Device default</option>${FADE_PRESETS.filter(v=>v!==1).map(v=>`<option value="${v}" ${t?.fade_seconds===v?"selected":""}>${esc(fadeLabel(v))}</option>`).join("")}</select></div>
      <label class="check"><input type="checkbox" name="enabled" ${t?.enabled!==false?"checked":""}>Enable template</label>
      <div id="form-error" role="alert" class="danger"></div><button type="button" data-action="calendar-draft-preview">Preview next 14 days</button><div class="cal-preview-draft"></div>
      <div class="actions"><button type="button" data-action="close">Cancel</button><button type="submit" class="primary">Save template</button></div></form>`;
    dialog.showModal();
  }
  calendarDraft(form){
    const f=new FormData(form),native=form.id==="editor",d=native?this.editor?.device:this.devices.find(d=>this.id(d)===f.get("device"));
    if(!d)throw Error("Select a device");
    const name=f.get("name").trim(),days=f.getAll("days"),reference=f.get("reference"),types=f.getAll("day_types");
    if(!name||!days.length)throw Error("Enter a name and select weekdays");
    if(!types.length)throw Error("Select at least one calendar day type");
    const draft={...this.target(d),name,day_types:types,days,reference,offset:reference==="fixed"?0:Number(f.get("minutes"))*Number(f.get("direction")),turn_on:f.get("power")==="on",enabled:f.has("enabled")};
    if(!native&&this.calendarEditing)draft.id=this.calendarEditing.id;
    if(reference==="fixed")draft.time=f.get("time");
    if(types.includes("holiday")){draft.holiday=String(f.get("holiday")||"").trim();if(!draft.holiday)throw Error("Choose a Jewish holiday");}
    if(f.get("fade")!=null&&f.get("fade")!=="")draft.fade_seconds=Number(f.get("fade"));
    return draft;
  }
  async calendarAction(action,data={}){
    if(this.calendarBusy)throw Error("Another calendar change is in progress");
    this.calendarBusy=true;this.calendarError="";this.renderCalendar();this.renderList();
    try{
      const result=await this.rpc(action,data);
      if(result.settings)this.calendarState=result;
      if(result.message)this.calendarError=result.message;
      if(this.calendarState?.settings?.enabled){
        try{this.calendarPreview=await this.rpc("calendar_preview",{days:14});}
        catch(e){this.calendarError="Saved, but preview failed: "+this.errorText(e);}
      }else this.calendarPreview=null;
      if(action==="calendar_sync"||action.startsWith("plan_"))await this.refreshAll();
    }catch(e){this.calendarError=this.errorText(e);throw e;}
    finally{this.calendarBusy=false;this.renderCalendar();this.renderSharedPlans();this.renderList();}
  }
  async rpc(service,data={}) {
    if(!this._hass) throw new Error("Home Assistant not connected");
    const res=await this._hass.callWS({type:"call_service",domain:"kasa_schedule",service,service_data:data,return_response:true});
    if(!res || res.response == null) throw new Error("No response from Home Assistant. Restart or reload the integration.");
    return res.response;
  }
  id(d){return String(d.native_id ?? d.device_id)+":"+String(d.outlet??"");}
  target(d){const t={device_id:d.device_id}; if(d.outlet!=null)t.outlet=d.outlet; return t;}
  errorText(e){return e?.message || e?.code || String(e);}
  async refreshAll(background=false){
    if(this.loading)return;
    const gen=this.generation;
    this.loading=true;this.error="";if(!background)this.message="";this.render();
    try{
      const result=await this.rpc("list_devices");
      if(gen!==this.generation)return;
      if(!Array.isArray(result.devices))throw new Error("Unexpected device list");
      this.discoveryErrors=Array.isArray(result.discovery_errors)?result.discovery_errors:[];
      const discovered=result.devices.filter(d=>d.schedulable ?? (d.kind==null && d.device_id));
      if(!discovered.length&&this.devices.some(d=>Array.isArray(this.data.get(this.id(d))?.rules))){
        this.error="No devices are currently discoverable. Showing last known schedules until TP-Link reconnects.";
        for(const [id,state] of this.data)this.data.set(id,{...state,cached:Array.isArray(state.rules)});
        return;
      }
      // Retain any cached cards until discovery completes. Never remove a card mid-write.
      const ids=new Set(discovered.map(d=>this.id(d)));
      const retained=this.devices.filter(d=>!ids.has(this.id(d))&&(this.busy.has(this.id(d))||
        (this.discoveryErrors.length&&Array.isArray(this.data.get(this.id(d))?.rules))));
      for(const d of retained){
        const id=this.id(d), state=this.data.get(id);
        if(!this.busy.has(id)&&state)this.data.set(id,{...state,cached:true,error:"Device missing from partial discovery; showing last known schedules."});
      }
      this.devices=[...discovered,...retained].sort((a,b)=>this.deviceName(a).localeCompare(this.deviceName(b)));
      for(const id of this.data.keys())if(!this.devices.some(d=>this.id(d)===id)){this.nextRead(id);this.data.delete(id);this.writeErrors.delete(id);}
      this.render();
      const queue=[...discovered];
      await Promise.all(Array.from({length:Math.min(4,queue.length)},async()=>{
        while(queue.length && gen===this.generation){const d=queue.shift();await this.readDevice(d,gen);}
      }));
      if(gen===this.generation){this.lastRefresh=Date.now();this.saveCache();}
    }catch(e){if(gen===this.generation){this.error="Refresh failed: "+this.errorText(e);for(const [id,state] of this.data)this.data.set(id,{...state,cached:Array.isArray(state.rules)});}}
    finally{if(gen===this.generation){this.loading=false;this.render();}}
  }
  async readDevice(d, gen=this.generation, afterWrite=false){
    const id=this.id(d);
    if(gen!==this.generation || (!afterWrite&&(this.busy.has(id)||this.data.get(id)?.loading)))return;
    const token=this.nextRead(id);
    const isCurrent=()=>gen===this.generation&&this.readVersions.get(id)===token;
    const previous=this.data.get(id)||{};
    if(!d.device_id){this.data.set(id,{...previous,loading:false,error:"Device has no Home Assistant registry ID. Re-add or reload TP-Link Smart Home."});this.render();return;}
    this.data.set(id,{...previous,loading:true});this.render();
    try{
      const res=await this.rpc("list",this.target(d));
      if(!isCurrent())return;
      if(!Array.isArray(res.rules))throw new Error("Device returned an invalid schedule list");
      this.data.set(id,{...res,loading:false,cached:false,readAt:Date.now()});
      this.saveCache();
    }catch(e){
      if(isCurrent())this.data.set(id,{...previous,loading:false,cached:Array.isArray(previous.rules),error:this.errorText(e)});
    }
    if(isCurrent())this.render();
  }
  deviceName(d){return d.parent_alias && d.parent_alias!==d.alias ? d.parent_alias+" · "+(d.alias||"Outlet "+d.outlet) : d.alias||d.model||"Unnamed device";}
  fadeCapability(d){
    const state=this.data.get(this.id(d));
    return state?.error||typeof state?.supports_fade!=="boolean"?"unknown":state.supports_fade?"supported":"unsupported";
  }
  targetPicker(selected=[]){
    const selectedIds=new Set(selected.map(d=>this.id(d)));
    const available=this.devices.filter(d=>d.device_id&&d.schedulable!==false);
    const groups=groupDevices([...available,...selected.filter(d=>!available.some(x=>this.id(x)===this.id(d)))],d=>this.deviceName(d));
    return `<details class="schedule-targets field"><summary>Devices · <span class="target-count">${selectedIds.size} selected</span></summary>
      <input class="target-search" type="search" aria-label="Find schedule devices" placeholder="Search device, floor or room">
      <div class="copy-target-list" role="group" aria-label="Schedule devices">${groups.flatMap(f=>f.rooms.map(r=>
        `<div class="target-group">${esc(f.name)} · ${esc(r.name)}</div>`+r.devices.map(d=>{
          const cap=this.fadeCapability(d), label=cap==="supported"?"Fade supported":cap==="unsupported"?"No scheduled fade":"Fade support unknown";
          return `<label class="copy-target" data-search="${esc([this.deviceName(d),d.model,f.name,r.name].filter(Boolean).join(" ").toLowerCase())}"><input type="checkbox" name="schedule_device" value="${esc(this.id(d))}" ${selectedIds.has(this.id(d))?"checked":""}><span><strong>${esc(this.deviceName(d))}</strong><div class="muted">${esc(d.model||"")} · ${label}</div></span></label>`;
        }).join("")
      )).join("")}</div></details>`;
  }
  selectedScheduleDevices(form){
    const keys=new FormData(form).getAll("schedule_device");
    return [...new Set(keys)].map(id=>this.devices.find(d=>this.id(d)===id&&d.schedulable!==false));
  }
  updateTargetFade(form){
    const picker=form.querySelector(".schedule-targets");if(!picker)return;
    const devices=this.selectedScheduleDevices(form).filter(Boolean);
    picker.querySelector(".target-count").textContent=devices.length+" selected";
    const supported=devices.filter(d=>this.fadeCapability(d)==="supported"),other=devices.filter(d=>this.fadeCapability(d)!=="supported");
    const warning=form.querySelector(".fade-warning");
    for(const field of form.querySelectorAll(".multi-fade")){const select=field.querySelector("select");field.hidden=!supported.length&&!select.value;
      const one=select.querySelector('option[value="1"]');if(one){one.disabled=supported.some(d=>this.data.get(this.id(d))?.fade_format==="s_dimmer");if(one.disabled&&select.value==="1")select.value="0";}}
    if(warning){
      warning.hidden=!other.length;
      warning.textContent=other.length?(supported.length?"Fade will be applied only to compatible devices. ":"Scheduled fade is unavailable or unverified. ")+
        "Device default will be used on: "+other.map(d=>this.deviceName(d)+(this.fadeCapability(d)==="unknown"?" (not verified)":"")).join(", ")+".":"";
    }
  }
  sharedFor(d){
    return (this.calendarState?.plans||[]).filter(p=>p.targets.some(t=>t.device_id===d.device_id&&(t.outlet??null)===(d.outlet??null)));
  }
  sharedNative(d,r){
    return Object.values(this.calendarState?.plan_native||{}).some(records=>Object.values(records).some(x=>x.target.device_id===d.device_id&&(x.target.outlet??null)===(d.outlet??null)&&String(x.id)===String(r.id)));
  }
  actionSummary(a){
    return (a.turn_on?"ON":"OFF")+" · "+(a.mode==="calendar"?this.calendarSummary(a):prettyClock(a.time)+" · "+(a.mode==="once"?prettyDate(a.date):a.days.map(d=>FULL_DAYS[DAYS.indexOf(d)].slice(0,3)).join(", ")))+(a.fade_seconds!=null?" · Fade "+fadeLabel(a.fade_seconds):"");
  }
  planEdge(a,i){
    const modes={weekly:"Standard weekly",once:"One-time date",...(this.calendarEnabled()||a.mode==="calendar"?{calendar:"Jewish calendar"}:{})};
    const opts=(items,value)=>Object.entries(items).map(([k,v])=>`<option value="${esc(k)}" ${k===value?"selected":""}>${esc(v)}</option>`).join("");
    return `<fieldset class="plan-edge" data-edge="${i}"><legend>Action ${i+1}</legend>
      <div class="field"><label for="edge-power-${i}">Action ${i+1} power</label><select id="edge-power-${i}" name="edge-power">${opts({on:"Turn ON",off:"Turn OFF"},a.turn_on?"on":"off")}</select></div>
      <div class="field"><label for="edge-mode-${i}">Action ${i+1} schedule type</label><select id="edge-mode-${i}" name="edge-mode">${opts(modes,a.mode)}</select></div>
      <div class="edge-calendar" hidden>${calendarTypePicker(a.day_types||["erev_shabbos"],"edge-day-types")}
      <div class="field edge-holiday" hidden>${holidayPicker("edge-holiday-"+i,a.holiday||"",this.calendarState?.settings?.diaspora)}</div>
      <div class="field"><label for="edge-reference-${i}">Time reference</label><select id="edge-reference-${i}" name="edge-reference">${opts(CAL_REFS,a.reference||"fixed")}</select></div></div>
      <div class="field edge-time"><label for="edge-time-${i}">Local time</label><input id="edge-time-${i}" name="edge-time" type="time" value="${esc(a.time||"18:00")}"></div>
      <div class="field edge-offset" hidden><label for="edge-offset-${i}">Offset (minutes)</label><div style="display:flex;gap:8px"><input id="edge-offset-${i}" name="edge-offset" type="number" min="0" max="720" value="${Math.abs(a.offset||0)}" style="flex:1"><select name="edge-direction">${opts({"-1":"Before","1":"After"},a.offset<0?"-1":"1")}</select></div></div>
      <div class="field edge-date" hidden><label for="edge-date-${i}">Local date</label><input id="edge-date-${i}" name="edge-date" type="date" value="${esc(a.date||"")}"></div>
      <fieldset class="field fieldset edge-week"><legend>Weekdays</legend><div class="week">${DAYS.map((d,j)=>`<label title="${FULL_DAYS[j]}"><input aria-label="Action ${i+1} ${FULL_DAYS[j]}" type="checkbox" name="edge-days" value="${d}" ${(a.days||DAYS).includes(d)?"checked":""}><span>${LABELS[j]}</span></label>`).join("")}</div></fieldset>
      <div class="field multi-fade"><label for="edge-fade-${i}">Action ${i+1} fade rate</label><select id="edge-fade-${i}" name="edge-fade"><option value="">Device default</option>${FADE_PRESETS.map(v=>`<option value="${v}" ${v===a.fade_seconds?"selected":""}>${fadeLabel(v)}</option>`).join("")}</select></div>
    </fieldset>`;
  }
  openPlanEditor(p=null,d=null){
    this.planEditing=p;
    const selected=p?p.targets.map(t=>this.calendarTarget(t)||{...t,alias:"Unavailable device "+t.device_id}):d?[d]:[];
    const actions=p?.actions||[{mode:"weekly",turn_on:true,time:"18:00",days:[...DAYS]},{mode:"weekly",turn_on:false,time:"23:00",days:[...DAYS]}];
    const dialog=this.shadowRoot.querySelector("dialog");
    dialog.innerHTML=`<h3>${p?.id?"Edit":"New"} schedule template</h3><form id="plan-editor">
      <div class="field"><label for="plan-name">Schedule name</label><input id="plan-name" name="name" required maxlength="64" value="${esc(p?.name||"")}" placeholder="Evening lights"></div>
      ${this.targetPicker(selected)}<div class="fade-warning" role="status" hidden></div>
      <div class="field"><label for="plan-timing">Timing</label><select id="plan-timing" name="timing"><option value="two" ${actions.length===2?"selected":""}>Two actions (On and Off)</option><option value="one" ${actions.length===1?"selected":""}>One action</option></select></div>
      ${this.planEdge(actions[0],0)}${this.planEdge(actions[1]||{mode:"weekly",turn_on:!actions[0].turn_on,time:"23:00",days:DAYS},1)}
      <label class="check"><input name="enabled" type="checkbox" ${p?.enabled?"checked":""}>Enabled</label>
      <div class="muted">Standard rules use civil weekdays. Jewish calendar actions use configured candle lighting and Havdalah. Actions run independently, including when their days overlap.</div>
      <div class="muted">Weekly and dated rules are stored on devices immediately; Jewish calendar actions program at the next safe sync. Edits apply to all selected devices.</div>
      <div id="form-error" class="danger" role="alert"></div><button type="button" data-action="plan-preview">Preview next 14 days</button><div class="cal-preview-draft"></div>
      <div class="actions"><button type="button" data-action="close">Cancel</button><button class="primary" type="submit">Save template</button></div></form>`;
    this.updatePlanEditor(dialog.querySelector("form"));
    dialog.querySelector(".schedule-targets").open=true;
    dialog.showModal();
  }
  updatePlanEditor(f){
    const two=f.elements.timing.value==="two";
    const edges=[...f.querySelectorAll(".plan-edge")];
    edges[1].hidden=!two;
    if(two)edges[1].querySelector('[name="edge-power"]').value=edges[0].querySelector('[name="edge-power"]').value==="on"?"off":"on";
    edges[1].querySelector('[name="edge-power"]').disabled=two;
    for(const edge of edges){
      const mode=edge.querySelector('[name="edge-mode"]').value,cal=mode==="calendar",fixed=!cal||edge.querySelector('[name="edge-reference"]').value==="fixed";
      edge.querySelector(".edge-calendar").hidden=!cal;
      edge.querySelector(".edge-holiday").hidden=!cal||!edge.querySelector('[name="edge-day-types"][value="holiday"]').checked;
      edge.querySelector(".edge-time").hidden=!fixed;
      edge.querySelector(".edge-offset").hidden=fixed;
      edge.querySelector(".edge-date").hidden=mode!=="once";
      edge.querySelector(".edge-week").hidden=mode==="once";
    }
    this.updateTargetFade(f);
    f.querySelector(".cal-preview-draft").innerHTML="";
  }
  planDraft(f){
    const fd=new FormData(f),name=String(fd.get("name")||"").trim(),devices=this.selectedScheduleDevices(f);
    if(!name||!devices.length||devices.some(d=>!d))throw Error("Enter a name and select available devices");
    const actions=[...f.querySelectorAll(".plan-edge")].filter(e=>!e.hidden).map(e=>{
      const value=k=>e.querySelector('[name="'+k+'"]').value,checked=k=>[...e.querySelectorAll('[name="'+k+'"]:checked')].map(el=>el.value);
      const mode=value("edge-mode"),reference=value("edge-reference"),a={mode,turn_on:value("edge-power")==="on"};
      if(mode!=="calendar"||reference==="fixed"){a.time=value("edge-time");if(!a.time)throw Error("Choose a local time for each action");}
      if(mode==="once"){a.date=value("edge-date");if(!a.date)throw Error("Choose a local date");}
      else{a.days=checked("edge-days");if(!a.days.length)throw Error("Select at least one weekday for each action");}
      if(mode==="calendar"){
        if(!this.calendarEnabled())throw Error("Enable Jewish calendar scheduling, or choose a standard action");
        a.reference=reference;a.offset=reference==="fixed"?0:Number(value("edge-offset"))*Number(value("edge-direction"));
        if(!Number.isInteger(a.offset)||Math.abs(a.offset)>720)throw Error("Offset must be within 720 minutes");
        a.day_types=checked("edge-day-types");if(!a.day_types.length)throw Error("Select at least one Jewish day type");
        if(a.day_types.includes("holiday")){a.holiday=value("holiday");if(!a.holiday)throw Error("Choose a Jewish holiday");}
      }
      if(value("edge-fade")!=="")a.fade_seconds=Number(value("edge-fade"));
      return a;
    });
    return {name,targets:devices.map(d=>this.target(d)),actions,enabled:fd.has("enabled"),...(this.planEditing?.id?{id:this.planEditing.id}:{})};
  }
  renderSharedPlans(){
    const pane=this.shadowRoot?.querySelector("#shared-plans");if(!pane)return;
    const plans=this.calendarState?.plans||[];
    const markup=`<div class="cal-card"><div class="cal-card-head"><div><h3>Schedule templates</h3><span class="muted">Shared rules for switches and outlets</span></div><button type="button" class="primary" data-action="plan-new" ${this.calendarBusy||!this.devices.length?"disabled":""}>+ New template</button></div>
      <div class="shared-plan-grid">${plans.map(p=>{
        const attrs=`data-plan="${esc(p.id)}" ${this.calendarBusy?"disabled":""}`,pending=(this.calendarState.plan_pending||[]).includes(p.id),status=this.calendarState.plan_status?.[p.id]||"";
        const omitted=p.actions.some(a=>a.fade_seconds!=null)?p.targets.filter(t=>!(p.fade_targets||[]).includes(t.device_id+":"+(t.outlet??""))):[];
        return `<article class="shared-plan"><div class="cal-card-head"><h4>${esc(p.name)}</h4><span class="status ${p.enabled?"good":""}">${p.deleting?"Removing":p.enabled?"Enabled":"Disabled"}</span></div>
          <div class="cal-short">${esc(p.targets.map(t=>this.calendarName(t)).join(", "))}</div>
          ${p.actions.map(a=>`<div class="cal-row">${esc(this.actionSummary(a))}</div>`).join("")}
          ${omitted.length?`<div class="fade-warning">Device default fade: ${esc(omitted.map(t=>this.calendarName(t)).join(", "))}</div>`:""}
          ${status?`<div class="cal-short ${status.startsWith("Partially")?"danger":""}">${esc(status)}</div>`:""}
          <div class="row-controls">${!p.deleting&&!pending?iconButton("plan-toggle",p.enabled?"Disable template":"Enable template",p.enabled?"pause":"play",attrs)+iconButton("plan-edit","Edit template","edit",attrs)+iconButton("plan-copy","Copy template","copy",attrs):""}${!p.deleting&&!pending?iconButton("plan-delete","Delete template","trash",attrs,"danger"):""}
          ${pending?`<button data-action="plan-ack" ${attrs}>Acknowledge inspected rules</button>`:""}${!pending&&(p.deleting||status.startsWith("Partially")||status==="Programming")?`<button data-action="plan-retry" ${attrs}>Retry programming</button>`:""}</div></article>`;
      }).join("")}</div></div>`;
    if(pane._markup!==markup){pane.innerHTML=markup;pane._markup=markup;}
  }
  input(e){if(e.target.id==="search"){this.search=e.target.value;this.renderList();}
    if(e.target.id==="copy-search"||e.target.classList?.contains("target-search")){const q=e.target.value.trim().toLowerCase();for(const row of e.target.form.querySelectorAll(".copy-target"))row.hidden=!row.dataset.search.includes(q);}

  }
  change(e){
    if(e.target.id==="filter"){this.filter=e.target.value;this.renderList();}
    if(e.target.form?.id==="plan-editor"){this.updatePlanEditor(e.target.form);return;}
    if(e.target.name==="schedule_device"&&e.target.form)this.updateTargetFade(e.target.form);
    if(e.target.name==="day_types"&&e.target.form){const f=e.target.form,field=f.querySelector(".cal-holiday, .calendar-holiday");if(field)field.hidden=!new FormData(f).getAll("day_types").includes("holiday");}
    if(e.target.name==="reference"&&e.target.form?.id==="calendar-editor"){e.target.form.querySelector(".cal-fixed").hidden=e.target.value!=="fixed";e.target.form.querySelector(".cal-offset").hidden=e.target.value==="fixed";}
    if(e.target.name==="mode"){this.updateEditorMode(e.target.form);}
    if(e.target.name==="reference"&&e.target.form?.id==="editor")this.updateEditorMode(e.target.form);
  }
  updateEditorMode(f){
    const mode=f.elements.mode.value, cal=mode==="calendar", ref=f.elements.reference?.value||"fixed";
    f.querySelector(".weekfield").hidden=mode!=="weekly"&&!cal;
    f.querySelector(".weekfield legend").textContent=cal?"Civil weekdays":"Days of week";
    f.querySelector(".datefield").hidden=mode!=="once";
    const fields=f.querySelector(".calendar-fields");if(fields)fields.hidden=!cal;
    const time=f.querySelector(".native-time");if(time)time.hidden=cal&&ref!=="fixed";
    if(f.elements.time)f.elements.time.required=!this.editor?.rule&&(!cal||ref==="fixed");
    if(f.elements.name)f.elements.name.required=cal;
    const nameLabel=f.querySelector('label[for="rule-name"]');if(nameLabel)nameLabel.textContent=cal?"Schedule name":"Name (optional)";
    const enabledLabel=f.querySelector(".enabled-label");if(enabledLabel)enabledLabel.textContent=cal?"Enabled calendar schedule":"Enabled on device";
    const offset=f.querySelector(".calendar-offset");if(offset)offset.hidden=ref==="fixed";
    const holiday=f.querySelector(".calendar-holiday");if(holiday)holiday.hidden=!cal||!new FormData(f).getAll("day_types").includes("holiday");
    const preview=f.querySelector(".new-cal-preview");if(preview)preview.hidden=!cal;
    const hint=f.querySelector(".editor-hint");if(hint)hint.textContent=cal?"Calendar-managed: weekdays refer to the actual execution date. Select all weekdays to match Friday night Shabbos, for example.":"New rules default to disabled so you can verify the device first.";
  }
  deviceFrom(el){return this.devices.find(d=>this.id(d)===el.dataset.device);}
  async click(e){
    const b=e.target.closest("button[data-action]");if(!b||b.disabled)return;
    const action=b.dataset.action;
    if(action==="refresh-all"){await Promise.all([this.refreshAll(),this.loadCalendar(true)]);return;}
    if(action==="close"){this.shadowRoot.querySelector("dialog")?.close();return;}
    if(action==="toggle-floor"){this.toggleFloor(b.dataset.floor);return;}
    if(action==="plan-new"){const dialog=this.shadowRoot.querySelector("dialog");if(dialog.open)dialog.close();this.openPlanEditor(null,this.deviceFrom(b));return;}
    if(action==="plan-edit"){const p=this.calendarState?.plans?.find(p=>p.id===b.dataset.plan);if(p)this.openPlanEditor(p);return;}
    if(action==="plan-copy"){const p=this.calendarState?.plans?.find(p=>p.id===b.dataset.plan);if(p){const copy={...p,name:(p.name+" copy").slice(0,64)};delete copy.id;this.openPlanEditor(copy);}return;}
    if(action==="plan-toggle"){const p=this.calendarState?.plans?.find(p=>p.id===b.dataset.plan);if(p){try{await this.calendarAction("plan_save",{plan:{id:p.id,name:p.name,targets:p.targets,actions:p.actions,enabled:!p.enabled}});}catch(e){this.error=this.errorText(e);this.render();}}return;}

    if(action==="plan-delete"){const p=this.calendarState?.plans?.find(p=>p.id===b.dataset.plan);if(p){
      const dialog=this.shadowRoot.querySelector("dialog");
      dialog.innerHTML=`<h3>Delete shared template?</h3><p>Remove <strong>${esc(p.name)}</strong> from all ${p.targets.length} assigned devices? Other schedules are not affected.</p><div class="actions"><button data-action="close" autofocus>Cancel</button><button class="danger" data-action="plan-confirm-delete" data-plan="${esc(p.id)}">Delete template</button></div>`;dialog.showModal();}return;}
    if(action==="plan-confirm-delete"||action==="plan-retry"||action==="plan-ack"){
      if(action==="plan-ack"&&!confirm("Confirm you inspected raw device schedules and removed any unverified duplicate. This permits retrying the native write."))return;
      this.shadowRoot.querySelector("dialog")?.close();
      try{await this.calendarAction(action==="plan-confirm-delete"?"plan_delete":action==="plan-retry"?"plan_retry":"plan_acknowledge",{id:b.dataset.plan});}
      catch(e){this.error=this.errorText(e);this.render();}return;
    }
    if(action==="plan-preview"){
      const f=b.closest("form"),error=f.querySelector("#form-error");error.textContent="";b.disabled=true;
      try{const result=await this.rpc("plan_preview",{plan:this.planDraft(f)});f.querySelector(".cal-preview-draft").innerHTML=this.calendarRows(result);}
      catch(e){error.textContent=this.errorText(e);}finally{b.disabled=false;}return;
    }
    if(action==="calendar-settings"){await this.loadCalendar();this.openCalendarSettings();return;}
    if(action==="calendar-toggle"){const t=this.calendarState?.templates.find(t=>t.id===b.dataset.template);if(t)await this.calendarAction("calendar_save",{template:{...t,enabled:!t.enabled}}).catch(()=>{});return;}
    if(action==="calendar-copy"){const t=this.calendarState?.templates.find(t=>t.id===b.dataset.template),d=t&&this.calendarTarget(t);if(d)this.openCopy(d,{template_id:t.id},t.name);return;}
    if(action==="calendar-edit"){const t=this.calendarState?.templates.find(t=>t.id===b.dataset.template);if(t)this.openCalendarEditor(t);return;}
    if(action==="calendar-preview"){await this.loadCalendar(true);return;}
    if(action==="calendar-sync"){if(confirm(this.calendarEnabled()?"Program the previewed calendar rules directly onto the devices? Existing manual rules will not be changed.":"Remove previously managed rules when safe? Manual rules will not be changed."))await this.calendarAction("calendar_sync").catch(()=>{});return;}
    if(action==="calendar-delete"){
      const t=this.calendarState?.templates.find(t=>t.id===b.dataset.template);
      if(t)this.openCalendarDeleteConfirm(t);return;
    }
    if(action==="confirm-calendar-delete"){
      const t=this.calendarState?.templates.find(t=>t.id===b.dataset.template);
      this.shadowRoot.querySelector("dialog")?.close();
      if(t&&!this.calendarBusy)await this.calendarAction("calendar_delete",{id:t.id}).catch(()=>{});return;
    }
    if(action==="calendar-ack"){if(confirm("Confirm you inspected the raw native rules and removed any duplicate caused by the uncertain write. Reconciliation will be allowed again."))await this.calendarAction("calendar_acknowledge",{target:b.dataset.target}).catch(()=>{});return;}
    if(action==="calendar-draft-preview"){
      const form=b.closest("form"),error=form.querySelector("#form-error");error.textContent="";
      b.disabled=true;
      try{const draft=this.calendarDraft(form),result=await this.rpc("calendar_preview",{template:draft,days:14});form.querySelector(".cal-preview-draft").innerHTML=this.calendarRows({...result,events:(result.events||[]).filter(e=>e.template_id===(draft.id||"preview"))});}
      catch(e){error.textContent=this.errorText(e);}finally{b.disabled=false;}return;
    }
    const d=this.deviceFrom(b);if(!d)return;
    const id=this.id(d), state=this.data.get(id)||{};
    if(action==="collapse"){this.collapsed.has(id)?this.collapsed.delete(id):this.collapsed.add(id);this.renderList();return;}
    if(action==="refresh"){await this.readDevice(d);return;}
    const rule=state.rules?.find(r=>String(r.id)===b.dataset.rule);
    if(action==="copy-all"){this.openCopy(d,{},"All schedules");return;}
    if(action==="copy-rule"&&rule&&!this.isManaged(d,rule)){this.openCopy(d,{rule_id:String(rule.id)},ruleView(rule).name||ruleView(rule).when);return;}
    if(action==="delete-all"){this.openDeleteAll(d);return;}
    if(action==="confirm-delete-all"){this.shadowRoot.querySelector("dialog")?.close();await this.bulkChange(d,"delete_all_schedules",{});return;}
    if(action==="create"||(action==="edit"&&rule)){this.openEditor(d,rule);return;}
    if(action==="delete"){
      if(!rule)return;
      this.openConfirm(d,rule);return;
    }
    if(action==="confirm-delete"){this.shadowRoot.querySelector("dialog")?.close();if(rule&&!this.isManaged(d,rule))await this.write(d,"delete",{rule_id:b.dataset.rule});return;}
    if(action==="scheduler"){this.openSchedulerConfirm(d);return;}
    if(action==="confirm-scheduler"){this.shadowRoot.querySelector("dialog")?.close();await this.write(d,"set_scheduler",{enabled:true});return;}
    if(action==="enable"||action==="disable")await this.write(d,action,{rule_id:b.dataset.rule});
  }
  async write(d,action,fields) {
    const id=this.id(d), gen=this.generation;
    if(this.busy.has(id))return;
    // A read started before a write must not overwrite the verified result.
    this.nextRead(id);
    const previous=this.data.get(id)||{};
    this.data.set(id,{...previous,loading:false});
    this.busy.add(id);this.message="";this.writeErrors.delete(id);this.render();
    try{
      const result=await this.rpc(action,{...this.target(d),...fields});
      if(gen!==this.generation)return;
      // The backend returns a verified rule; display it immediately, then reconcile.
      const state=this.data.get(id)||{};
      if(Array.isArray(state.rules)){
        let rules=state.rules;
        if(result.rule){const found=rules.some(r=>String(r.id)===String(result.rule.id));rules=found?rules.map(r=>String(r.id)===String(result.rule.id)?result.rule:r):[...rules,result.rule];}
        else if(result.deleted){rules=rules.filter(r=>String(r.id)!==String(result.id));}
        else if(Array.isArray(result.rules)){rules=result.rules;}
        if(result.rule||result.deleted||Array.isArray(result.rules)){
          this.data.set(id,{...state,rules,count:rules.length,scheduler_enabled:result.scheduler_enabled??state.scheduler_enabled,readAt:Date.now(),cached:false,error:null});
          this.saveCache();
        }
      }
      this.message=(action==="delete"?"Schedule deleted":action==="set_scheduler"?"Scheduler enabled":"Schedule saved")+" on "+this.deviceName(d)+".";
      await this.readDevice(d,gen,true);
    }catch(e){
      if(gen===this.generation){this.writeErrors.set(id,this.errorText(e));await this.readDevice(d,gen,true);}
    }finally{if(gen===this.generation){this.busy.delete(id);this.render();}}
  }
  openCopy(d,selection,label){
    const dialog=this.shadowRoot.querySelector("dialog");
    this.copySource={device:d,selection};
    const destinations=this.devices.filter(x=>x.device_id&&this.id(x)!==this.id(d)&&x.schedulable!==false);
    const groups=groupDevices(destinations,x=>this.deviceName(x));
    const options=groups.flatMap(f=>f.rooms.flatMap(r=>r.devices.map(x=>{
      const sub=[f.name,r.name,x.model,x.outlet!=null?"Outlet "+x.outlet:""].filter(Boolean).join(" · ");
      return `<label class="copy-target" data-search="${esc((this.deviceName(x)+" "+sub).toLowerCase())}"><input type="radio" name="destination" value="${esc(this.id(x))}" required><span><strong>${esc(this.deviceName(x))}</strong><div class="muted">${esc(sub)}</div></span></label>`;
    }))).join("");
    dialog.innerHTML=`<h3>Copy to device</h3><div class="muted">${esc(label)} · From ${esc(this.deviceName(d))}</div><form id="copy-editor"><div class="field"><label for="copy-search">Find a destination device</label><input id="copy-search" type="search" placeholder="Search device, floor or room"></div><div class="copy-target-list" role="group" aria-label="Destination devices">${options||'<div class="muted">No other devices available.</div>'}</div><div class="muted">Adds independent copies without replacing existing schedules. Enabled states are preserved. Calendar templates are programmed at the next safe sync.</div><div id="form-error" class="danger" role="alert"></div><div class="actions"><button type="button" data-action="close">Cancel</button><button type="submit" class="primary" ${destinations.length?"":"disabled"}>Copy schedules</button></div></form>`;
    dialog.showModal();
  }
  openDeleteAll(d){
    const dialog=this.shadowRoot.querySelector("dialog");
    dialog.innerHTML=`<h3>Delete all schedules?</h3><p>Permanently remove every native schedule and Jewish calendar template for <strong>${esc(this.deviceName(d))}</strong>, including disabled schedules and hidden calendar templates. Other devices will not be changed.</p><div class="actions"><button data-action="close" autofocus>Cancel</button><button class="danger" data-action="confirm-delete-all" data-device="${esc(this.id(d))}">Delete all schedules</button></div>`;
    dialog.showModal();
  }
  async bulkChange(source,action,fields,destination=null){
    const devices=destination?[source,destination]:[source],ids=devices.map(d=>this.id(d)),gen=this.generation;
    if(this.calendarBusy||ids.some(id=>this.busy.has(id)))return;
    this.calendarBusy=true;this.message="";
    for(const id of ids){this.nextRead(id);this.busy.add(id);this.writeErrors.delete(id);this.data.set(id,{...this.data.get(id),loading:false});}
    this.render();
    const resultId=this.id(destination||source);
    try{
      const result=await this.rpc(action,{...this.target(source),...fields});
      if(gen!==this.generation)return;
      const copying=action==="copy_schedules",count=(copying?result.copied+result.templates_copied:result.deleted+result.templates_deleted);
      this.message=(copying?"Copied ":"Deleted ")+count+" schedule"+(count===1?"":"s")+(copying?" to ":" from ")+this.deviceName(destination||source)+".";
      if(result.error)this.writeErrors.set(resultId,"Partial operation: "+result.error);
    }catch(e){if(gen===this.generation)this.writeErrors.set(resultId,this.errorText(e));}
    finally{
      if(gen===this.generation){
        await Promise.all(devices.map(d=>this.readDevice(d,gen,true)));
        this.calendarBusy=false;
        await this.loadCalendar(true);
        for(const id of ids)this.busy.delete(id);
        this.render();
      }
    }
  }
  openEditor(d,rule){
    const r=rule?ruleView(rule):{name:"",time:"18:00",on:true,enabled:false,days:[...DAYS],repeat:true,date:"",id:""};
    this.editor={device:d,rule,r};
    const dialog=this.shadowRoot.querySelector("dialog");
    const scheduleData=this.data.get(this.id(d))||{};
    const canFade=scheduleData.supports_fade && (!rule || scheduleData.protocol!=="smart" || rule.desired_states?.on!==undefined);
    const instantIsOneSecond=typeof rule?.s_dimmer?.transition_period==="number" ||
      (rule?.s_light?.transition_period===undefined && scheduleData.fade_format==="s_dimmer");
    const presets=instantIsOneSecond?FADE_PRESETS.filter(v=>v!==1):FADE_PRESETS;
    const fadeOptions=[...new Set([...presets,...(r.fade===undefined?[]:[r.fade])])].sort((a,b)=>a-b);
    const mode=rule?(r.repeat?"weekly":r.date?"once":"keep"):"weekly";
    dialog.innerHTML=`<h3>${rule?"Edit schedule":"New schedule"}</h3><div class="muted">${esc(this.deviceName(d))}</div>
      <form id="editor">${!rule?`<button type="button" data-action="plan-new" data-device="${esc(this.id(d))}">Use shared schedule template</button>`:""}<div class="field" ${(this.data.get(this.id(d))?.protocol==="smart"&&!r.name&&(rule||!this.calendarEnabled()))?"hidden":""}><label for="rule-name">Name (optional)</label><input id="rule-name" name="name" maxlength="64" value="${esc(r.name)}" placeholder="e.g. Shabbos lights"></div>
      <div class="field"><label for="mode">Schedule type</label><select id="mode" name="mode">${rule?'<option value="keep" '+(mode==="keep"?"selected":"")+'>Keep existing</option>':""}<option value="weekly" ${mode==="weekly"?"selected":""}>Weekly</option><option value="once" ${mode==="once"?"selected":""}>One-time date</option>${!rule&&this.calendarEnabled()?'<option value="calendar">Jewish calendar</option>':""}</select></div>
      ${!rule&&this.calendarEnabled()?`<div class="calendar-fields" hidden>${calendarTypePicker()}<div class="field"><label for="new-ref">Time reference</label><select name="reference" id="new-ref">${Object.entries(CAL_REFS).map(([k,v])=>'<option value="'+esc(k)+'">'+esc(v)+'</option>').join("")}</select></div><div class="field calendar-offset" hidden><label for="new-offset">Offset (minutes)</label><div style="display:flex;gap:8px"><input id="new-offset" name="minutes" type="number" min="0" max="720" value="60" style="flex:1"><select name="direction"><option value="-1">Before</option><option value="1">After</option></select></div></div><div class="field calendar-holiday" hidden>${holidayPicker("new-holiday","",this.calendarState?.settings?.diaspora)}</div></div>`:""}
      <div class="field native-time"><label for="rule-time">Time ${rule?"(leave blank to preserve device-defined timing)":""}</label><input type="time" id="rule-time" name="time" value="${esc(r.time)}" ${rule?"":"required"}></div>
      <div class="field"><label for="power">Action</label><select name="power" id="power">${r.on===undefined?'<option value="keep">Keep existing</option>':""}<option value="on" ${r.on===true?"selected":""}>Turn ON</option><option value="off" ${r.on===false?"selected":""}>Turn OFF</option></select></div>
      ${canFade?`<div class="field"><label for="fade">Fade rate</label><select id="fade" name="fade">
        <option value="" ${r.fade===undefined?"selected":""}>${rule?"Keep existing / device default":"Device default"}</option>
        ${fadeOptions.map(v=>`<option value="${esc(v)}" ${r.fade===v?"selected":""}>${esc(fadeLabel(v))}</option>`).join("")}</select>
        <div class="muted">Time the device takes to fade in or out after the schedule starts.</div></div>`:""}
      <fieldset class="field fieldset weekfield" ${mode!=="weekly"?"hidden":""}><legend>Days of week</legend><div class="week">${DAYS.map((day,i)=>`<label title="${FULL_DAYS[i]}"><input name="days" type="checkbox" value="${day}" aria-label="${FULL_DAYS[i]}" ${r.days.includes(day)?"checked":""}><span>${LABELS[i]}</span></label>`).join("")}</div></fieldset>
      <div class="field datefield" ${mode!=="once"?"hidden":""}><label for="date">Date</label><input type="date" id="date" name="date" value="${esc(r.date)}"></div>
      <label class="check"><input type="checkbox" name="enabled" ${r.enabled?"checked":""}><span class="enabled-label">Enabled on device</span></label>
      <div class="muted editor-hint">New rules default to disabled so you can verify the device first.</div>
      <div class="new-cal-preview" hidden><button type="button" data-action="calendar-draft-preview">Preview next 14 days</button><div class="cal-preview-draft"></div></div>
      <div id="form-error" role="alert" class="danger"></div>
      <div class="actions"><button type="button" data-action="close">Cancel</button><button type="submit" class="primary">${rule?"Save changes":"Create schedule"}</button></div></form>`;
    dialog.showModal();
  }
  openCalendarDeleteConfirm(t){
    const dialog=this.shadowRoot.querySelector("dialog");
    dialog.innerHTML=`<h3>Delete schedule?</h3><p><strong>${esc(t.name)}</strong> will be removed from ${esc(this.calendarName(t))}. Previously programmed rules are removed at the next safe sync. Other schedules will not change.</p><div class="actions"><button data-action="close" autofocus>Cancel</button><button class="danger" data-action="confirm-calendar-delete" data-template="${esc(t.id)}">Delete template</button></div>`;
    dialog.showModal();
  }
  openConfirm(d,r){
    const dialog=this.shadowRoot.querySelector("dialog");
    dialog.innerHTML=`<h3>Delete schedule?</h3><p>${esc(ruleView(r).name||ruleView(r).when)} will be removed from ${esc(this.deviceName(d))}. Other rules will not change.</p><div class="actions"><button data-action="close" autofocus>Cancel</button><button class="danger" data-action="confirm-delete" data-device="${esc(this.id(d))}" data-rule="${esc(r.id)}">Delete rule</button></div>`;
    dialog.showModal();
  }
  openSchedulerConfirm(d){
    const dialog=this.shadowRoot.querySelector("dialog");
    dialog.innerHTML=`<h3>Enable entire scheduler?</h3><p>All individually enabled rules on ${esc(this.deviceName(d))} may start firing.</p><div class="actions"><button data-action="close">Cancel</button><button class="primary" data-action="confirm-scheduler" data-device="${esc(this.id(d))}">Enable scheduler</button></div>`;
    dialog.showModal();
  }
  async submit(e){
    if(e.target.id==="plan-editor"){
      e.preventDefault();const f=e.target,error=f.querySelector("#form-error");error.textContent="";
      const btn=f.querySelector('[type="submit"]');if(btn.disabled)return;btn.disabled=true;
      try{const draft=this.planDraft(f);await this.calendarAction("plan_save",{plan:draft});this.shadowRoot.querySelector("dialog").close();}
      catch(e){error.textContent=this.errorText(e);}finally{btn.disabled=false;}return;
    }

    if(e.target.id==="copy-editor"){
      e.preventDefault();
      const source=this.copySource?.device,selection=this.copySource?.selection;
      const destination=this.devices.find(d=>this.id(d)===new FormData(e.target).get("destination"));
      if(!source||!destination||this.calendarBusy||this.busy.has(this.id(source))||this.busy.has(this.id(destination))){
        e.target.querySelector("#form-error").textContent="Choose an available destination and wait for any active changes.";return;
      }
      this.shadowRoot.querySelector("dialog").close();
      await this.bulkChange(source,"copy_schedules",{...selection,destination:this.target(destination)},destination);return;
    }
    if(["calendar-editor","calendar-settings-form"].includes(e.target.id)){
      e.preventDefault();const form=e.target,error=form.querySelector("#form-error");error.textContent="";
      try{
        if(form.id==="calendar-editor")await this.calendarAction("calendar_save",{template:this.calendarDraft(form)});
        else{const f=new FormData(form);await this.calendarAction("calendar_settings",{enabled:f.has("enabled"),diaspora:f.get("diaspora")==="true",auto_sync:f.has("auto_sync"),candle_offset:Number(f.get("candle_offset")),havdalah_offset:Number(f.get("havdalah_offset")),capacity:Number(f.get("capacity"))});}
        this.shadowRoot.querySelector("dialog").close();
      }catch(e){error.textContent=this.errorText(e);}return;
    }
    if(e.target.id!=="editor")return;e.preventDefault();
    const {device,rule,r}=this.editor;
    const current=this.devices.find(d=>this.id(d)===this.id(device)&&d.device_id===device.device_id);
    if(!current || this.busy.has(this.id(device)) || (rule&&this.isManaged(device,rule)) || (rule && !this.data.get(this.id(device))?.rules?.some(x=>String(x.id)===r.id))){
      e.target.querySelector("#form-error").textContent="This device or schedule changed during refresh. Close and reopen the editor.";return;
    }
    const fd=new FormData(e.target), fields={};
    const name=fd.get("name").trim(), time=fd.get("time"), on=fd.get("power"), mode=fd.get("mode"), days=fd.getAll("days"), date=fd.get("date"), active=fd.has("enabled");
    const fail=msg=>{e.target.querySelector("#form-error").textContent=msg;};
    if(mode==="calendar"){
      if(rule||!this.calendarEnabled())return fail("Calendar options are not enabled or this is an existing native rule.");
      try{await this.calendarAction("calendar_save",{template:this.calendarDraft(e.target)});this.shadowRoot.querySelector("dialog").close();}
      catch(err){fail(this.errorText(err));}return;
    }
    if(!rule || name!==r.name){if(name)fields.name=name;else if(rule&&r.name)return fail("Name cannot be cleared; enter a name or retain the existing name.");}
    if(time && (!rule||time!==r.time))fields.time=time;
    if(on!=="keep" && (!rule||(on==="on")!==r.on))fields.turn_on=on==="on";
    const fade=fd.get("fade");
    if(fade!==null && fade!=="" && (!rule || Number(fade)!==r.fade))fields.fade_seconds=Number(fade);
    if(!rule || active!==r.enabled)fields.enabled=active;
    if(mode==="weekly"){if(!days.length)return fail("Select at least one weekday.");if(!rule||!r.repeat||days.join()!==r.days.join())fields.days=days;}
    if(mode==="once"){if(!date)return fail("Select a date.");if(!rule||r.repeat||date!==r.date)fields.date=date;}
    if(!rule&&!time)return fail("Choose a time.");
    if(rule&&!Object.keys(fields).length){this.shadowRoot.querySelector("dialog").close();return;}
    if(rule)fields.rule_id=r.id;
    this.shadowRoot.querySelector("dialog").close();
    await this.write(device,rule?"update":"create",fields);
  }
  render(){
    // Build the shell once: search, focus and open editors survive reads.
    if(!this.shadowRoot.querySelector("#devices")){
      this.shadowRoot.innerHTML=`<style>${styles}</style><header class="header"><ha-menu-button></ha-menu-button><img class="brand-icon" src="/kasa_schedule_assets/${PANEL_VERSION}/icon.png" alt=""><h1>Kasa Schedules <span class="panel-version">v${PANEL_VERSION}</span></h1>${iconButton("refresh-all","Refresh all","refresh","","primary")}</header>
        <main><div class="top" id="device-top"><div><h2>Device schedules</h2><div class="muted">Rules are stored and executed directly on your Kasa devices.</div></div><div class="cal-actions"><div id="refresh-status" class="refresh-status" role="status"></div>${iconButton("calendar-settings","Calendar settings","settings")}</div></div>
        <section id="regular-pane"><div id="stats"></div><div id="notices"></div>
        <div class="toolbar"><input type="search" id="search" aria-label="Search devices, rooms or floors" placeholder="Search devices, rooms or floors" value="${esc(this.search)}"><select id="filter" aria-label="Filter devices"><option value="all">All devices</option><option value="scheduled">With schedules</option><option value="empty">No schedules</option><option value="error">Needs attention</option></select></div>
        <section id="shared-plans" class="shared-plans"></section><section id="calendar-pane" hidden></section><section id="devices" aria-label="Device schedule list"></section></section><dialog></dialog></main>`;
      const menu=this.shadowRoot.querySelector("ha-menu-button");menu.hass=this._hass;menu.narrow=this._narrow;
      this.shadowRoot.querySelector("#filter").value=this.filter;
    }
    const refresh=this.shadowRoot.querySelector('[data-action="refresh-all"]');
    refresh.disabled=this.loading;refresh.setAttribute("aria-busy",String(this.loading));
    const cached=this.devices.some(d=>this.data.get(this.id(d))?.cached);
    this.shadowRoot.querySelector("#refresh-status").innerHTML=this.loading
      ? `<span class="spinner" aria-hidden="true"></span>${cached?"Showing cached schedules · ":""}Refreshing in background`
      : cached?"Some schedules are cached · see device status":this.lastRefresh?`Last refreshed ${esc(new Date(this.lastRefresh).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"}))}`:"Local device time";
    this.renderList();
    this.renderCalendar();
    this.renderSharedPlans();
  }
  renderList(){
    const root=this.shadowRoot, stats=root.querySelector("#stats"), notices=root.querySelector("#notices"), container=root.querySelector("#devices");if(!container)return;
    const states=this.devices.map(d=>this.data.get(this.id(d))||{});
    const allRules=this.devices.flatMap(d=>this.nativeRulesFor(d,this.data.get(this.id(d))||{}));const templates=this.devices.flatMap(d=>this.templatesFor(d));const shared=this.calendarState?.plans||[];const errors=this.devices.filter(d=>this.data.get(this.id(d))?.error||this.writeErrors.has(this.id(d))).length;
    stats.innerHTML=`<div class="stats">${[["Devices",this.devices.length],["Schedules",allRules.length+templates.length+shared.length],["Enabled",allRules.filter(r=>enabled(r.enable)).length+templates.filter(t=>t.enabled).length+shared.filter(p=>p.enabled&&!p.deleting).length],["Needs attention",errors+(this.discoveryErrors?.length||0)+states.filter(s=>s.scheduler_enabled===0||s.scheduler_enabled===false).length]].map(([l,v])=>`<div class="stat"><span class="muted">${l}</span><strong>${v}</strong></div>`).join("")}</div>`;
    notices.innerHTML=(this.error?`<div class="notice bad" role="alert">${esc(this.error)}</div>`:"")+(this.discoveryErrors?.length?`<div class="notice" role="status"><strong>${this.discoveryErrors.length} device discovery issue(s).</strong> Other devices remain available. <details><summary>Details</summary>${this.discoveryErrors.map(e=>`<div>${esc(e.device)}: ${esc(e.error)}</div>`).join("")}</details></div>`:"")+(this.message?`<div class="notice" role="status">${esc(this.message)}</div>`:"");
    const needle=this.search.trim().toLowerCase();
    const items=this.devices.filter(d=>{const s=this.data.get(this.id(d))||{},count=this.nativeRulesFor(d,s).length+this.templatesFor(d).length+this.sharedFor(d).length;return (!needle||(this.deviceName(d)+" "+d.model+" "+d.host+" "+(d.floor_name||"")+" "+(d.area_name||"")).toLowerCase().includes(needle)) && (this.filter==="all"||(this.filter==="scheduled"&&count>0)||(this.filter==="empty"&&Array.isArray(s.rules)&&count===0)||(this.filter==="error"&&(this.writeErrors.has(this.id(d))||s.error||s.scheduler_enabled===0||s.scheduler_enabled===false)));});
    const existing=new Map([...container.children].filter(el=>el.dataset.card!==undefined).map(el=>[el.dataset.card,el]));
    for(const el of [...container.children])if(el.dataset.card===undefined)el.remove();
    let cursor=container.firstElementChild;
    const entries=[];
    for(const floor of groupDevices(items,d=>this.deviceName(d))){
      const key="floor:"+floor.key;
      const collapsed=this.collapsedFloors?.has(floor.key)||false;
      entries.push([key,`<div class="floor-heading" data-card="${esc(key)}"><button class="floor-toggle" data-action="toggle-floor" data-floor="${esc(floor.key)}" aria-expanded="${!collapsed}"><ha-icon icon="mdi:layers-outline"></ha-icon><span class="floor-name">${esc(floor.name)}</span><span class="muted floor-count">${floor.count} device${floor.count===1?"":"s"}</span><span class="chevron" aria-hidden="true">${collapsed?"▸":"▾"}</span></button></div>`]);
      if(collapsed)continue;
      for(const room of floor.rooms){
        const roomKey="room:"+floor.key+":"+room.key;
        entries.push([roomKey,`<div class="room-heading" data-card="${esc(roomKey)}"><h3>${esc(room.name)}</h3><span class="muted">${room.devices.length} device${room.devices.length===1?"":"s"}</span></div>`]);
        for(const d of room.devices)entries.push([this.id(d),this.deviceCard(d)]);
      }
    }
    for(const [id,html] of entries){
      let el=existing.get(id);existing.delete(id);
      if(!el || el._markup!==html){
        const open=el?.querySelector("details")?.open;
        const active=this.shadowRoot.activeElement;
        const focus=el?.contains(active)&&active?.dataset?.action?{action:active.dataset.action,rule:active.dataset.rule}:null;
        const template=document.createElement("template");template.innerHTML=html;
        const next=template.content.firstElementChild;next._markup=html;
        if(open&&next.querySelector("details"))next.querySelector("details").open=true;
        if(el){if(cursor===el)cursor=next;el.replaceWith(next);}
        el=next;
        if(focus) [...el.querySelectorAll("button[data-action]")].find(b=>b.dataset.action===focus.action&&b.dataset.rule===focus.rule)?.focus({preventScroll:true});
      }
      if(el!==cursor)container.insertBefore(el,cursor);
      cursor=el.nextElementSibling;
    }
    for(const el of existing.values())el.remove();
    if(!items.length)container.innerHTML=`<div class="notice">${this.loading&&!this.devices.length?"Discovering devices and reading schedules…":this.devices.length?"No devices match this filter.":this.error||this.discoveryErrors?.length?"Device discovery is incomplete. Try Refresh all.":"No supported switches or outlets found. Add them to TP-Link Smart Home first, then refresh."}</div>`;
  }
  deviceCard(d){
    const id=this.id(d), s=this.data.get(id)||{}, locked=this.busy.has(id), collapsed=this.collapsed.has(id);
    const writeError=this.writeErrors.get(id), failed=!!s.error, hasRules=Array.isArray(s.rules), schedulerOff=s.scheduler_enabled===0||s.scheduler_enabled===false;
    const templates=this.templatesFor(d), native=this.nativeRulesFor(d,s), plans=this.sharedFor(d), count=native.length+templates.length+plans.length;
    const status=locked?"Saving…":writeError?"Write failed":failed?(hasRules?"Cached · offline":"Unavailable"):s.loading?(hasRules?(s.cached?"Cached · refreshing":"Refreshing…"):"Reading…"):s.cached?"Cached":hasRules?count+" schedule"+(count===1?"":"s"):"Not loaded";
    const btn=(action,label,opts="")=>`<button data-action="${action}" data-device="${esc(id)}" ${opts}>${label}</button>`;
    let content="";
    if(failed)content+=`<div class="empty" role="alert">${esc(s.error)}${hasRules?" — showing last known schedules.":""}</div>`;
    if(hasRules){
      if(schedulerOff)content+=`<div class="scheduler-warning">Device scheduler is disabled. Individual rules may not run. ${btn("scheduler","Enable scheduler",locked?"disabled":"")}</div>`;
      if(!count)content+='<div class="empty">No schedules configured for this device.</div>';
      else content+=native.map(r=>this.ruleRow(d,r,locked)).join("");
      content+=templates.map(t=>this.templateRow(d,t)).join("");
      content+=`<details><summary>Raw device rules${s.max_rules?" · Capacity "+esc(s.max_rules):""}</summary><pre>${esc(JSON.stringify(s.rules,null,2))}</pre></details>`;
    }else if(s.loading)content+='<div class="empty">Reading native schedules…</div>';
    else if(!failed)content+='<div class="empty">Refresh to read this device.</div>';
    if(!hasRules)content+=templates.map(t=>this.templateRow(d,t)).join("");
    if(plans.length)content+=plans.map(p=>`<div class="cal-row"><div><strong>${esc(p.name)}</strong><div class="muted">Shared template · ${p.targets.length} devices</div>${p.actions.map(a=>`<div class="cal-short">${esc(this.actionSummary(a))}</div>`).join("")}</div>${iconButton("plan-edit","Edit shared template","edit",`data-plan="${esc(p.id)}" ${p.deleting||(this.calendarState.plan_pending||[]).includes(p.id)?"disabled":""}`)}</div>`).join("");
    if(writeError)content=`<div class="notice bad" role="alert">Schedule change failed: ${esc(writeError)}</div>`+content;
    const last=s.readAt?`<div class="last-read">${s.cached||failed?"Last known":"Last read"} · ${esc(new Date(s.readAt).toLocaleString([], {month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}))}</div>`:"";
    return `<article class="device" data-card="${esc(id)}"><div class="device-head"><div class="device-title"><div class="device-icon"><ha-icon icon="${d.kind==="wallswitch"||d.kind==="dimmer"?"mdi:light-switch":"mdi:power-socket-us"}"></ha-icon></div><div><div class="tile-room">${esc(d.area_name||"Unassigned")}</div><h3>${esc(this.deviceName(d))}</h3><div class="muted">${esc(d.model)}${d.host?" · "+esc(d.host):""}${d.outlet!=null?" · Outlet "+esc(d.outlet):""}</div>${last}</div></div><div class="device-controls"><span class="status ${failed||writeError?"bad":schedulerOff||s.cached?"warn":hasRules?"good":""}">${esc(status)}</span> ${iconButton("refresh","Refresh","refresh",`data-device="${esc(id)}" ${locked||s.loading?"disabled":""}`)}
    ${iconButton("create","Add schedule","add",`data-device="${esc(id)}" ${locked||!hasRules?"disabled":""}`,"primary")}
    ${iconButton("copy-all","Copy all schedules","copy",`data-device="${esc(id)}" ${locked||this.calendarBusy||(!hasRules&&!templates.length)?"disabled":""}`)}
    ${iconButton("delete-all","Delete all schedules","trash",`data-device="${esc(id)}" ${locked||this.calendarBusy||(!hasRules&&!templates.length)?"disabled":""}`,"danger")}
    ${iconButton("collapse",collapsed?"Show schedules":"Hide schedules",collapsed?"expand":"collapse",`data-device="${esc(id)}" aria-expanded="${!collapsed}"`)}</div></div>${collapsed?"":'<div class="content">'+content+'</div>'}</article>`;
  }
  templateRow(d,t){
    const when=t.reference==="fixed"?prettyClock(t.time):(CAL_REFS[t.reference]||t.reference)+(t.offset?" "+(t.offset>0?"+":"")+t.offset+" min":"");
    const next=this.calendarPreview?.events?.find(e=>e.template_id===t.id);
    const disabled=this.calendarBusy||this.busy.has(this.id(d))?"disabled":"";
    const btn=(action,label,icon,variant="")=>iconButton(action,label,icon,`data-template="${esc(t.id)}" ${disabled}`,variant);
    return `<div class="rule calendar-rule ${t.enabled?"":"disabled-rule"}"><div class="rule-identity"><div class="rule-time-box"><div class="rule-time">${esc(when)}</div><div class="rule-sub"><span class="status ${t.turn_on?"good":""}">${t.turn_on?"ON":"OFF"}</span>${t.fade_seconds!=null?'<span class="muted">Fade: '+esc(fadeLabel(t.fade_seconds))+'</span>':""}</div></div><div class="rule-main"><div class="rule-name">${esc(t.name)}</div><div class="cal-type-badge">${esc(calendarTypeLabel(t))}</div></div></div><div class="rule-week"><div class="days" role="group" aria-label="Scheduled weekdays">${DAYS.map((day,i)=>`<span class="day ${t.days.includes(day)?"active":""}" title="${FULL_DAYS[i]}">${LABELS[i]}</span>`).join("")}</div><div class="cal-short">${next?"Next: "+esc(prettyDate(next.date))+" · "+esc(prettyClock(next.time)):"Calendar-managed · "+(t.enabled?"awaiting next matching date":"disabled")}</div></div><div class="rule-actions"><span class="status ${t.enabled?"good":""}">${t.enabled?"Enabled":"Disabled"}</span><div class="row-controls">${btn("calendar-toggle",t.enabled?"Disable":"Enable",t.enabled?"pause":"play")}${btn("calendar-edit","Edit","edit")}${btn("calendar-copy","Copy to","copy")}${btn("calendar-delete","Delete","trash","danger")}</div></div></div>`;
  }
  ruleRow(d,r,locked){
    const v=ruleView(r), id=this.id(d), managed=this.isManaged(d,r);
    const buttons=(action,label,icon,variant="",extra="")=>iconButton(action,label,icon,`data-device="${esc(id)}" data-rule="${esc(v.id)}" ${extra} ${locked||!v.id?"disabled":""}`,variant);
    const weekdays=v.repeat?`<div class="days" role="group" aria-label="Scheduled weekdays">${DAYS.map((day,i)=>`<span class="day ${v.days.includes(day)?"active":""}" title="${FULL_DAYS[i]}: ${v.days.includes(day)?"scheduled":"not scheduled"}" aria-label="${FULL_DAYS[i]}, ${v.days.includes(day)?"scheduled":"not scheduled"}">${LABELS[i]}</span>`).join("")}</div>`:`<div class="muted">${esc(v.date||"One time / device-defined")}</div>`;
    return `<div class="rule ${v.enabled?"":"disabled-rule"}"><div class="rule-identity"><div class="rule-time-box"><div class="rule-time">${esc(v.when)}</div><div class="rule-sub"><span class="status ${v.on===true?"good":""}">${v.on===undefined?"Custom":v.on?"ON":"OFF"}</span>${v.fade!==undefined?`<span class="muted">Fade: ${esc(fadeLabel(v.fade))}</span>`:""}</div></div><div class="rule-main"><div class="rule-name">${esc(v.name||"Scheduled action")}</div><span class="muted">${v.repeat?"Weekly":esc(v.date||"One time")}</span></div></div><div class="rule-actions"><span class="status ${v.enabled?"good":""}">${v.enabled?"Enabled":"Disabled"}</span><div class="row-controls">${managed?'<span class="muted">Managed rule · cleanup pending</span>':buttons(v.enabled?"disable":"enable",v.enabled?"Disable":"Enable",v.enabled?"pause":"play")+buttons("edit","Edit","edit")+buttons("copy-rule","Copy to","copy","",this.calendarBusy?"disabled":"")+buttons("delete","Delete","trash","danger")}</div></div><div class="rule-week">${weekdays}</div></div>`;

  }
}
if (!customElements.get(PANEL_ELEMENT)) customElements.define(PANEL_ELEMENT, KasaSchedulesPanel);
export { ruleView, groupDevices, KasaSchedulesPanel };
