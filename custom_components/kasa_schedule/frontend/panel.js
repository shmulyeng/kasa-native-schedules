/* Kasa Native Schedules — no external JS or CSS dependencies. */
const PANEL_VERSION = "0.4.4";
const PANEL_ELEMENT = "kasa-schedules-panel-v"+PANEL_VERSION.replaceAll(".","-");
const DAYS = ["sun","mon","tue","wed","thu","fri","sat"];
const LABELS = ["S","M","T","W","T","F","S"];
const FULL_DAYS = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const CACHE_PREFIX = "kasa-schedules:v1:";
const AUTO_REFRESH_MS = 120000;
const CACHE_MAX_AGE = 7 * 86400000;
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const enabled = v => v === true || v === 1 || v === "1" || v === "true";
const clock = v => Number.isInteger(v) && v >= 0 && v < 1440 ? String(Math.floor(v/60)).padStart(2,"0")+":"+String(v%60).padStart(2,"0") : "";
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
:host { display:block; background:var(--primary-background-color,#f4f5f7); color:var(--primary-text-color,#18202a); min-height:100%; font:inherit; }
* {box-sizing:border-box;}
[hidden]{display:none!important;}
.header { position:sticky; top:0; z-index:5; display:flex; align-items:center; gap:14px; padding:12px 22px; background:var(--app-header-background-color,var(--card-background-color,#fff)); color:var(--app-header-text-color,var(--primary-text-color,#18202a)); border-bottom:1px solid var(--divider-color,#e5e7eb); min-height:64px; }
.header h1 { font-size:21px; font-weight:600; margin:0; flex:1; }
.panel-version {display:block;font-size:11px;line-height:1.1;font-weight:400;opacity:.7;margin-top:3px;}
main {max-width:1440px;margin:auto;padding:24px 24px 56px;}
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
.primary {background:var(--primary-color,#0288d1);color:var(--text-primary-color,#fff);border-color:transparent;}
.primary:hover:not(:disabled) {filter:brightness(.94);background:var(--primary-color,#0288d1);}
.danger {color:var(--error-color,#d32f2f);}
.device {margin:0 0 13px;overflow:hidden;}
.floor-heading {display:flex;align-items:center;gap:12px;margin:30px 0 12px;padding:12px 0 10px;border-bottom:2px solid var(--divider-color,#dfe5ea);}
.floor-heading:first-child {margin-top:14px;}
.floor-heading h2 {margin:0;font-size:21px;letter-spacing:-.025em;flex:1;}
.floor-heading ha-icon {color:var(--primary-color,#0288d1);}
.room-heading {display:flex;align-items:center;gap:8px;justify-content:space-between;margin:15px 0 8px;padding:0 3px;}
.room-heading h3 {margin:0;font-size:14px;letter-spacing:.015em;font-weight:650;color:var(--secondary-text-color,#687281);}
.room-heading .muted {font-size:12px;}

.device-head {display:flex;justify-content:space-between;align-items:center;gap:15px;padding:17px 18px;flex-wrap:wrap;}
.device-title {display:flex;align-items:center;gap:12px;min-width:0;flex:1;}
.device-icon {display:grid;place-items:center;background:color-mix(in srgb,var(--primary-color,#039be5) 13%,transparent);color:var(--primary-color,#039be5);border-radius:12px;width:43px;height:43px;flex:none;}
.device-icon ha-icon {--mdc-icon-size:24px}
.device-title h3 {font-size:17px;font-weight:650;margin:0 0 4px;overflow-wrap:anywhere;}
.device-controls,.row-controls {display:flex;align-items:center;gap:7px;flex-wrap:wrap;}
.status {font-size:12px;font-weight:600;border-radius:20px;padding:5px 9px;background:var(--secondary-background-color,#f2f3f5);}
.status.good {color:var(--success-color,#218247);background:color-mix(in srgb,var(--success-color,#218247) 10%,transparent);}
.status.warn {color:var(--warning-color,#bc7100);background:color-mix(in srgb,var(--warning-color,#bc7100) 12%,transparent);}
.status.bad {color:var(--error-color,#c62828);background:color-mix(in srgb,var(--error-color,#c62828) 10%,transparent);}
.content {border-top:1px solid var(--divider-color,#e2e5e9);padding:0 18px;}
.rule {display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"identity controls" "week week";align-items:center;gap:14px 18px;padding:17px 0;border-bottom:1px solid var(--divider-color,#e5e7eb);}
.rule-identity {grid-area:identity;display:flex;align-items:center;gap:16px;min-width:0;}
.rule-main {min-width:0;display:grid;gap:4px;}
.rule-actions {grid-area:controls;display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:flex-end;}
.rule-week {grid-area:week;min-width:0;}
.rule-time-box {flex:0 1 auto;min-width:110px;}
.rule-time {font-size:23px;line-height:1.15;font-weight:700;letter-spacing:-.045em;font-variant-numeric:tabular-nums;}
.rule-name {font-size:14px;font-weight:600;overflow-wrap:anywhere;}
.rule-sub {display:flex;align-items:center;gap:7px;flex-wrap:wrap;}
.rule-state {display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
.rule.disabled-rule .day.active {background:color-mix(in srgb,var(--secondary-text-color,#687281) 15%,transparent);color:var(--secondary-text-color,#687281);border-color:color-mix(in srgb,var(--secondary-text-color,#687281) 35%,transparent);}
.days,.week {display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;}
.day {text-align:center;font-size:13px;font-weight:550;padding:11px 2px;border-radius:8px;min-width:0;border:1px solid var(--divider-color,#e1e5eb);background:var(--secondary-background-color,#f2f4f6);color:var(--secondary-text-color,#697786);}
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
    this.search=""; this.filter="all"; this.collapsed=new Set(); this.busy=new Set(); this.readVersions=new Map(); this.generation=0; this.cacheKey=null; this.loading=false; this.message=""; this.error=""; this.discoveryErrors=[]; this.ready=false;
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
      this.error="";this.discoveryErrors=[];this.message="";this.lastRefresh=0;this.search="";this.filter="all";this.collapsed.clear();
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
    this.ready=true;this.loadCache();this.render();this.refreshAll();
    if(!this.timer)this.timer=setInterval(()=>{if(this.isConnected&&document.visibilityState!=="hidden")this.refreshAll(true);},AUTO_REFRESH_MS);
  }
  connectedCallback(){this.render();if(this._hass&&!this.ready)this.start();}
  disconnectedCallback(){
    this.generation++;this.loading=false;this.ready=false;clearInterval(this.timer);this.timer=null;
    this.readVersions.clear();this.busy.clear();
    for(const [id,state] of this.data)this.data.set(id,{...state,loading:false,cached:Array.isArray(state.rules)});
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
  input(e){if(e.target.id==="search"){this.search=e.target.value;this.renderList();}}
  change(e){
    if(e.target.id==="filter"){this.filter=e.target.value;this.renderList();}
    if(e.target.name==="mode"){const f=e.target.form;f.querySelector(".weekfield").hidden=e.target.value!=="weekly";f.querySelector(".datefield").hidden=e.target.value!=="once";}
  }
  deviceFrom(el){return this.devices.find(d=>this.id(d)===el.dataset.device);}
  async click(e){
    const b=e.target.closest("button[data-action]");if(!b||b.disabled)return;
    const action=b.dataset.action;
    if(action==="refresh-all"){await this.refreshAll();return;}
    if(action==="close"){this.shadowRoot.querySelector("dialog")?.close();return;}
    const d=this.deviceFrom(b);if(!d)return;
    const id=this.id(d), state=this.data.get(id)||{};
    if(action==="collapse"){this.collapsed.has(id)?this.collapsed.delete(id):this.collapsed.add(id);this.renderList();return;}
    if(action==="refresh"){await this.readDevice(d);return;}
    const rule=state.rules?.find(r=>String(r.id)===b.dataset.rule);
    if(action==="create"||(action==="edit"&&rule)){this.openEditor(d,rule);return;}
    if(action==="delete"){
      if(!rule)return;
      this.openConfirm(d,rule);return;
    }
    if(action==="confirm-delete"){this.shadowRoot.querySelector("dialog")?.close();await this.write(d,"delete",{rule_id:b.dataset.rule});return;}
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
      <form id="editor"><div class="field" ${(this.data.get(this.id(d))?.protocol==="smart"&&!r.name)?"hidden":""}><label for="rule-name">Name (optional)</label><input id="rule-name" name="name" maxlength="64" value="${esc(r.name)}" placeholder="e.g. Shabbos lights"></div>
      <div class="field"><label for="rule-time">Time ${rule?"(leave blank to preserve device-defined timing)":""}</label><input type="time" id="rule-time" name="time" value="${esc(r.time)}" ${rule?"":"required"}></div>
      <div class="field"><label for="power">Action</label><select name="power" id="power">${r.on===undefined?'<option value="keep">Keep existing</option>':""}<option value="on" ${r.on===true?"selected":""}>Turn ON</option><option value="off" ${r.on===false?"selected":""}>Turn OFF</option></select></div>
      ${canFade?`<div class="field"><label for="fade">Fade rate</label><select id="fade" name="fade">
        <option value="" ${r.fade===undefined?"selected":""}>${rule?"Keep existing / device default":"Device default"}</option>
        ${fadeOptions.map(v=>`<option value="${esc(v)}" ${r.fade===v?"selected":""}>${esc(fadeLabel(v))}</option>`).join("")}</select>
        <div class="muted">Time the device takes to fade in or out after the schedule starts.</div></div>`:""}
      <div class="field"><label for="mode">Repeat</label><select id="mode" name="mode">${rule?'<option value="keep" '+(mode==="keep"?"selected":"")+'>Keep existing</option>':""}<option value="weekly" ${mode==="weekly"?"selected":""}>Weekly</option><option value="once" ${mode==="once"?"selected":""}>One-time date</option></select></div>
      <fieldset class="field fieldset weekfield" ${mode!=="weekly"?"hidden":""}><legend>Days of week</legend><div class="week">${DAYS.map((day,i)=>`<label title="${FULL_DAYS[i]}"><input name="days" type="checkbox" value="${day}" aria-label="${FULL_DAYS[i]}" ${r.days.includes(day)?"checked":""}><span>${LABELS[i]}</span></label>`).join("")}</div></fieldset>
      <div class="field datefield" ${mode!=="once"?"hidden":""}><label for="date">Date</label><input type="date" id="date" name="date" value="${esc(r.date)}"></div>
      <label class="check"><input type="checkbox" name="enabled" ${r.enabled?"checked":""}>Enabled on device</label>
      <div class="muted">New rules default to disabled so you can verify the device first.</div>
      <div id="form-error" role="alert" class="danger"></div>
      <div class="actions"><button type="button" data-action="close">Cancel</button><button type="submit" class="primary">${rule?"Save changes":"Create schedule"}</button></div></form>`;
    dialog.showModal();
  }
  openConfirm(d,r){
    const dialog=this.shadowRoot.querySelector("dialog");
    dialog.innerHTML=`<h3>Delete schedule?</h3><p>${esc(ruleView(r).name||ruleView(r).when)} will be removed from ${esc(this.deviceName(d))}. Other rules will not change.</p><div class="actions"><button data-action="close">Cancel</button><button class="danger" data-action="confirm-delete" data-device="${esc(this.id(d))}" data-rule="${esc(r.id)}">Delete rule</button></div>`;
    dialog.showModal();
  }
  openSchedulerConfirm(d){
    const dialog=this.shadowRoot.querySelector("dialog");
    dialog.innerHTML=`<h3>Enable entire scheduler?</h3><p>All individually enabled rules on ${esc(this.deviceName(d))} may start firing.</p><div class="actions"><button data-action="close">Cancel</button><button class="primary" data-action="confirm-scheduler" data-device="${esc(this.id(d))}">Enable scheduler</button></div>`;
    dialog.showModal();
  }
  async submit(e){
    if(e.target.id!=="editor")return;e.preventDefault();
    const {device,rule,r}=this.editor;
    const current=this.devices.find(d=>this.id(d)===this.id(device)&&d.device_id===device.device_id);
    if(!current || this.busy.has(this.id(device)) || (rule && !this.data.get(this.id(device))?.rules?.some(x=>String(x.id)===r.id))){
      e.target.querySelector("#form-error").textContent="This device or schedule changed during refresh. Close and reopen the editor.";return;
    }
    const fd=new FormData(e.target), fields={};
    const name=fd.get("name").trim(), time=fd.get("time"), on=fd.get("power"), mode=fd.get("mode"), days=fd.getAll("days"), date=fd.get("date"), active=fd.has("enabled");
    const fail=msg=>{e.target.querySelector("#form-error").textContent=msg;};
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
      this.shadowRoot.innerHTML=`<style>${styles}</style><header class="header"><ha-menu-button></ha-menu-button><h1>Kasa Schedules <span class="panel-version">v${PANEL_VERSION}</span></h1><button class="primary" data-action="refresh-all">Refresh all</button></header>
        <main><div class="top"><div><h2>Device schedules</h2><div class="muted">Rules are stored and executed directly on your Kasa devices.</div></div><div id="refresh-status" class="refresh-status" role="status"></div></div>
        <div id="stats"></div><div id="notices"></div>
        <div class="toolbar"><input type="search" id="search" aria-label="Search devices, rooms or floors" placeholder="Search devices, rooms or floors" value="${esc(this.search)}"><select id="filter" aria-label="Filter devices"><option value="all">All devices</option><option value="scheduled">With schedules</option><option value="empty">No schedules</option><option value="error">Needs attention</option></select></div>
        <section id="devices" aria-label="Device schedule list"></section><dialog></dialog></main>`;
      const menu=this.shadowRoot.querySelector("ha-menu-button");menu.hass=this._hass;menu.narrow=this._narrow;
      this.shadowRoot.querySelector("#filter").value=this.filter;
    }
    const refresh=this.shadowRoot.querySelector('[data-action="refresh-all"]');
    refresh.disabled=this.loading;refresh.textContent=this.loading?"Refreshing…":"Refresh all";
    const cached=this.devices.some(d=>this.data.get(this.id(d))?.cached);
    this.shadowRoot.querySelector("#refresh-status").innerHTML=this.loading
      ? `<span class="spinner" aria-hidden="true"></span>${cached?"Showing cached schedules · ":""}Refreshing in background`
      : cached?"Some schedules are cached · see device status":this.lastRefresh?`Last refreshed ${esc(new Date(this.lastRefresh).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"}))}`:"Local device time";
    this.renderList();
  }
  renderList(){
    const root=this.shadowRoot, stats=root.querySelector("#stats"), notices=root.querySelector("#notices"), container=root.querySelector("#devices");if(!container)return;
    const states=this.devices.map(d=>this.data.get(this.id(d))||{});
    const allRules=states.flatMap(s=>s.rules||[]);const errors=this.devices.filter(d=>this.data.get(this.id(d))?.error||this.writeErrors.has(this.id(d))).length;
    stats.innerHTML=`<div class="stats">${[["Devices",this.devices.length],["Stored rules",allRules.length],["Enabled rules",allRules.filter(r=>enabled(r.enable)).length],["Needs attention",errors+(this.discoveryErrors?.length||0)+states.filter(s=>s.scheduler_enabled===0||s.scheduler_enabled===false).length]].map(([l,v])=>`<div class="stat"><span class="muted">${l}</span><strong>${v}</strong></div>`).join("")}</div>`;
    notices.innerHTML=(this.error?`<div class="notice bad" role="alert">${esc(this.error)}</div>`:"")+(this.discoveryErrors?.length?`<div class="notice" role="status"><strong>${this.discoveryErrors.length} device discovery issue(s).</strong> Other devices remain available. <details><summary>Details</summary>${this.discoveryErrors.map(e=>`<div>${esc(e.device)}: ${esc(e.error)}</div>`).join("")}</details></div>`:"")+(this.message?`<div class="notice" role="status">${esc(this.message)}</div>`:"");
    const needle=this.search.trim().toLowerCase();
    const items=this.devices.filter(d=>{const s=this.data.get(this.id(d))||{};return (!needle||(this.deviceName(d)+" "+d.model+" "+d.host+" "+(d.floor_name||"")+" "+(d.area_name||"")).toLowerCase().includes(needle)) && (this.filter==="all"||(this.filter==="scheduled"&&s.rules?.length>0)||(this.filter==="empty"&&s.rules?.length===0)||(this.filter==="error"&&(this.writeErrors.has(this.id(d))||s.error||s.scheduler_enabled===0||s.scheduler_enabled===false)));});
    const existing=new Map([...container.children].filter(el=>el.dataset.card!==undefined).map(el=>[el.dataset.card,el]));
    for(const el of [...container.children])if(el.dataset.card===undefined)el.remove();
    let cursor=container.firstElementChild;
    const entries=[];
    for(const floor of groupDevices(items,d=>this.deviceName(d))){
      const key="floor:"+floor.key;
      entries.push([key,`<div class="floor-heading" data-card="${esc(key)}"><ha-icon icon="mdi:layers-outline"></ha-icon><h2>${esc(floor.name)}</h2><span class="muted">${floor.count} device${floor.count===1?"":"s"}</span></div>`]);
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
    const status=locked?"Saving…":writeError?"Write failed":failed?(hasRules?"Cached · offline":"Unavailable"):s.loading?(hasRules?(s.cached?"Cached · refreshing":"Refreshing…"):"Reading…"):s.cached?"Cached":hasRules?s.rules.length+" rule"+(s.rules.length===1?"":"s"):"Not loaded";
    const btn=(action,label,opts="")=>`<button data-action="${action}" data-device="${esc(id)}" ${opts}>${label}</button>`;
    let content="";
    if(failed)content+=`<div class="empty" role="alert">${esc(s.error)}${hasRules?" — showing last known schedules.":""}</div>`;
    if(hasRules){
      if(schedulerOff)content+=`<div class="scheduler-warning">Device scheduler is disabled. Individual rules may not run. ${btn("scheduler","Enable scheduler",locked?"disabled":"")}</div>`;
      if(!s.rules.length)content+='<div class="empty">No schedules stored on this device.</div>';
      else content+=s.rules.map(r=>this.ruleRow(d,r,locked)).join("");
      content+=`<details><summary>Raw device rules${s.max_rules?" · Capacity "+esc(s.max_rules):""}</summary><pre>${esc(JSON.stringify(s.rules,null,2))}</pre></details>`;
    }else if(s.loading)content+='<div class="empty">Reading native schedules…</div>';
    else if(!failed)content+='<div class="empty">Refresh to read this device.</div>';
    if(writeError)content=`<div class="notice bad" role="alert">Schedule change failed: ${esc(writeError)}</div>`+content;
    const last=s.readAt?`<div class="last-read">${s.cached||failed?"Last known":"Last read"} · ${esc(new Date(s.readAt).toLocaleString([], {month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}))}</div>`:"";
    return `<article class="device" data-card="${esc(id)}"><div class="device-head"><div class="device-title"><div class="device-icon"><ha-icon icon="${d.kind==="wallswitch"||d.kind==="dimmer"?"mdi:light-switch":"mdi:power-socket-us"}"></ha-icon></div><div><h3>${esc(this.deviceName(d))}</h3><div class="muted">${esc(d.model)}${d.host?" · "+esc(d.host):""}${d.outlet!=null?" · Outlet "+esc(d.outlet):""}</div>${last}</div></div><div class="device-controls"><span class="status ${failed||writeError?"bad":schedulerOff||s.cached?"warn":hasRules?"good":""}">${esc(status)}</span>${btn("refresh","Refresh",locked||s.loading?"disabled":"")}${btn("create","+ Add schedule",locked||!hasRules?'disabled':'class="primary"')}${btn("collapse",collapsed?"Show":"Hide",'aria-expanded="'+!collapsed+'"')}</div></div>${collapsed?"":'<div class="content">'+content+'</div>'}</article>`;
  }
  ruleRow(d,r,locked){
    const v=ruleView(r), id=this.id(d);
    const buttons=(action,label,extra="")=>`<button data-action="${action}" data-device="${esc(id)}" data-rule="${esc(v.id)}" ${extra} ${locked||!v.id?"disabled":""}>${label}</button>`;
    const weekdays=v.repeat?`<div class="days" role="group" aria-label="Scheduled weekdays">${DAYS.map((day,i)=>`<span class="day ${v.days.includes(day)?"active":""}" title="${FULL_DAYS[i]}: ${v.days.includes(day)?"scheduled":"not scheduled"}" aria-label="${FULL_DAYS[i]}, ${v.days.includes(day)?"scheduled":"not scheduled"}">${LABELS[i]}</span>`).join("")}</div>`:`<div class="muted">${esc(v.date||"One time / device-defined")}</div>`;
    return `<div class="rule ${v.enabled?"":"disabled-rule"}"><div class="rule-identity"><div class="rule-time-box"><div class="rule-time">${esc(v.when)}</div><div class="rule-sub"><span class="status ${v.on===true?"good":""}">${v.on===undefined?"Custom":v.on?"ON":"OFF"}</span>${v.fade!==undefined?`<span class="muted">Fade: ${esc(fadeLabel(v.fade))}</span>`:""}</div></div><div class="rule-main"><div class="rule-name">${esc(v.name||"Scheduled action")}</div><span class="muted">${v.repeat?"Weekly":esc(v.date||"One time")}</span></div></div><div class="rule-actions"><span class="status ${v.enabled?"good":""}">${v.enabled?"Enabled":"Disabled"}</span><div class="row-controls">${buttons(v.enabled?"disable":"enable",v.enabled?"Disable":"Enable")}${buttons("edit","Edit")}${buttons("delete","Delete",'class="danger"')}</div></div><div class="rule-week">${weekdays}</div></div>`;

  }
}
if (!customElements.get(PANEL_ELEMENT)) customElements.define(PANEL_ELEMENT, KasaSchedulesPanel);
export { ruleView, groupDevices, KasaSchedulesPanel };
