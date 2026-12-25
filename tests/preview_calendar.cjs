// Local browser preview: actual panel, mocked Home Assistant WS.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {chromium}=require("playwright");
const {execFileSync}=require("node:child_process");
const previewDir=process.env.KASA_PREVIEW_DIR;
const capture=async(page,name,fullPage)=>{if(previewDir){fs.mkdirSync(previewDir,{recursive:true});await page.screenshot({path:path.join(previewDir,name),fullPage});}};
(async()=>{
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||"/usr/bin/chromium",headless:true,args:["--no-sandbox"]});
try{
 const page=await browser.newPage({viewport:{width:1366,height:900},deviceScaleFactor:1});
 const errors=[];page.on("pageerror",e=>errors.push(e.message));
 await page.route("http://kasa.test/",r=>r.fulfill({contentType:"text/html",body:"<!doctype html><html><body style='margin:0;font-family:Arial'><kasa-schedules-panel-v0-4-12></kasa-schedules-panel-v0-4-12></body></html>"}));
 await page.route("http://kasa.test/kasa_schedule_assets/0.4.12/icon.png",r=>r.fulfill({contentType:"image/png",path:path.join(__dirname,"../custom_components/kasa_schedule/brand/icon.png")}));
    await page.goto("http://kasa.test/");
 await page.addScriptTag({type:"module",content:fs.readFileSync(path.join(__dirname,"../custom_components/kasa_schedule/frontend/panel.js"),"utf8")});
 await page.evaluate(async sample=>{
  await customElements.whenDefined("kasa-schedules-panel-v0-4-12");
  const devices=[{device_id:"a",kind:"dimmer",alias:"Dining room lights",model:"HS220",schedulable:true,floor_name:"First Floor",area_name:"Dining Room",floor_id:"first",area_id:"dining"},
   {device_id:"b",kind:"wallswitch",alias:"Living room lights",model:"HS200",schedulable:true,floor_name:"First Floor",area_name:"Living Room",floor_id:"first",area_id:"living"}];
  window.calls=[];
  const native={id:"weekly",name:"Weeknight lights off",enable:1,repeat:1,wday:[1,1,1,1,1,1,1],smin:1380,stime_opt:0,sact:0};
  const managed={id:"generated",name:"Calendar t1",enable:1,repeat:0,year:2027,month:4,day:14,smin:1170,stime_opt:0,sact:1};
  sample.state.owned={"a:":{rules:{"example":{id:"generated"}}}};
  document.querySelector("kasa-schedules-panel-v0-4-12").hass={user:{id:"sample"},callWS:async msg=>{
   window.calls.push(msg);
   switch(msg.service){
    case "list_devices":return {response:{devices}};
    case "list":return {response:{rules:msg.service_data.device_id==="a"?[native,managed]:[],scheduler_enabled:1,protocol:"iot",supports_fade:msg.service_data.device_id==="a",fade_format:"s_dimmer"}};
    case "calendar_get":return {response:sample.state};
    case "calendar_delete":sample.state.templates=sample.state.templates.filter(t=>t.id!==msg.service_data.id);return {response:sample.state};
    case "copy_schedules":{const t=sample.state.templates.find(x=>x.id===msg.service_data.template_id);sample.state.templates.push({...t,id:"copied-template",...msg.service_data.destination});return {response:{copied:0,templates_copied:1}};}
    case "calendar_preview":return {response:sample.preview};
    case "calendar_settings":Object.assign(sample.state.settings,msg.service_data);return {response:sample.state};
    case "calendar_save":{const t=msg.service_data.template;t.id=t.id||"new";sample.state.templates=sample.state.templates.filter(x=>x.id!==t.id).concat(t);return {response:sample.state};}
    default:return {response:{}};
   }
  }};
 },JSON.parse(execFileSync("python", [path.join(__dirname,"calendar_sample.py")],{encoding:"utf8"})));
 const dining=page.locator("article.device").filter({hasText:"Dining room lights"});
 await dining.getByText("Regular Wednesday lights",{exact:true}).waitFor();
 await dining.getByText("Weeknight lights off",{exact:true}).waitFor();
 assert.equal(await dining.locator(".rule").count(),3);
 assert.equal(await dining.locator(".rule").filter({hasText:"Calendar t1"}).count(),0);
 await capture(page,"Kasa_Icons_Desktop.png",true);
 await page.getByText(/View upcoming schedules/).click();
 await page.getByText("Wed, Apr 21 · 6:42 PM",{exact:true}).waitFor();
 await capture(page,"Kasa_Icons_Upcoming.png",true);
 await page.getByText(/View upcoming schedules/).click();
 await page.setViewportSize({width:430,height:932});
 await capture(page,"Kasa_Icons_Mobile.png",true);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await dining.getByRole("button",{name:"Add schedule",exact:true}).click();
 await page.getByLabel("Name (optional)").fill("Erev lights");
 await page.getByLabel("Schedule type").selectOption("calendar");
 await page.getByRole("checkbox",{name:"Erev Shabbos",exact:true}).check();
 await page.getByRole("checkbox",{name:"Erev Yom Tov",exact:true}).check();
 await page.getByLabel("Time reference").selectOption("sunset");
 assert.equal(await page.getByLabel("Offset (minutes)").inputValue(),"60");
 await capture(page,"Kasa_Icons_Editor.png",false);
 await page.getByRole("button",{name:"Create schedule",exact:true}).click();
 await dining.getByText("Erev lights",{exact:true}).waitFor();
 const calls=await page.evaluate(()=>window.calls);
 const save=calls.find(c=>c.service==="calendar_save");
 assert.equal(save.service_data.template.device_id,"a");
 assert.deepEqual(save.service_data.template.day_types,["erev_shabbos","erev_yom_tov"]);
 assert.equal(save.service_data.template.offset,-60);
 assert.equal(save.service_data.template.enabled,false);
 await dining.locator(".calendar-rule").filter({hasText:"Erev Shabbos and Yom Tov lights"}).getByRole("button",{name:"Edit",exact:true}).click();
 assert.equal(await page.getByRole("checkbox",{name:"Erev Shabbos",exact:true}).isChecked(),true);
 assert.equal(await page.getByRole("checkbox",{name:"Erev Yom Tov",exact:true}).isChecked(),true);
 await page.getByRole("button",{name:"Preview next 14 days"}).click();
 await page.locator(".cal-preview-draft .cal-row").first().waitFor();
 await page.getByRole("button",{name:"Cancel",exact:true}).click();
 // Specific Jewish holiday: create, verify required selection, edit and retain exact ID.
 await dining.getByRole("button",{name:"Add schedule",exact:true}).click();
 await page.getByLabel("Name (optional)").fill("Holiday lights");
 await page.getByLabel("Schedule type").selectOption("calendar");
 await page.getByText("Other day types",{exact:true}).click();
 await page.getByRole("checkbox",{name:"Specific Jewish holiday",exact:true}).check();
 const holiday=page.getByLabel("Jewish holiday",{exact:true});
 assert.equal(await holiday.isVisible(),true);
 assert.equal(await holiday.evaluate(el=>el.tagName),"SELECT");
 assert.equal(await holiday.locator('option[value="pesach_ii"]').count(),1);
 assert.equal(await holiday.locator('option[value="family_day"]').count(),0);
 await page.getByRole("button",{name:"Create schedule",exact:true}).click();
 await page.getByText("Choose a Jewish holiday",{exact:true}).last().waitFor();
 await holiday.selectOption("rosh_hashana_ii");
 await page.getByRole("button",{name:"Create schedule",exact:true}).click();
 const holidayRule=dining.locator(".calendar-rule").filter({hasText:"Holiday lights"});
 await holidayRule.getByText("Rosh Hashanah – day 2",{exact:true}).waitFor();
 assert.equal((await page.evaluate(()=>window.calls)).filter(c=>c.service==="calendar_save").at(-1).service_data.template.holiday,"rosh_hashana_ii");
 await holidayRule.getByRole("button",{name:"Edit",exact:true}).click();
 assert.equal(await holiday.inputValue(),"rosh_hashana_ii");
 await holiday.selectOption("chanukah");
 await page.getByRole("button",{name:"Save template",exact:true}).click();
 await holidayRule.getByText("Chanukah (all days)",{exact:true}).waitFor();
 assert.equal((await page.evaluate(()=>window.calls)).filter(c=>c.service==="calendar_save").at(-1).service_data.template.holiday,"chanukah");
 await dining.locator(".calendar-rule").filter({hasText:"Erev Shabbos and Yom Tov lights"}).getByRole("button",{name:"Copy to",exact:true}).click();
 await page.locator("dialog .copy-target").filter({hasText:"Living room lights"}).locator("input").check();
 await capture(page,"Kasa_Copy_Destination.png",false);
 await page.getByRole("button",{name:"Copy schedules",exact:true}).click();
 await page.locator("article.device").filter({hasText:"Living room lights"}).getByText("Erev Shabbos and Yom Tov lights",{exact:true}).waitFor();
 const copyCall=(await page.evaluate(()=>window.calls)).find(c=>c.service==="copy_schedules");
 assert.equal(copyCall.service_data.template_id,"t2");
 const living=page.locator("article.device").filter({hasText:"Living room lights"});
 const copied=living.locator(".calendar-rule").filter({hasText:"Erev Shabbos and Yom Tov lights"});
 await copied.getByRole("button",{name:"Delete",exact:true}).click();
 await page.getByRole("button",{name:"Cancel",exact:true}).click();
 assert.equal(await copied.count(),1);
 assert.equal((await page.evaluate(()=>window.calls)).filter(c=>c.service==="calendar_delete").length,0);
 await copied.getByRole("button",{name:"Delete",exact:true}).click();
 await page.getByRole("button",{name:"Delete template",exact:true}).click();
 await copied.waitFor({state:"detached"});
 assert.equal(await dining.getByText("Erev Shabbos and Yom Tov lights",{exact:true}).count(),1);
 await page.getByRole("button",{name:"Calendar settings",exact:true}).click();
 await page.getByLabel("Enable Jewish calendar options").uncheck();
 await page.getByRole("button",{name:"Save settings"}).click();
 await page.getByText("Previously programmed managed rules may remain",{exact:false}).waitFor();
 assert.equal(await dining.locator(".calendar-rule").count(),0);
 assert.equal(await dining.locator(".rule").filter({hasText:"Calendar t1"}).getByText("Managed rule · cleanup pending").count(),1);
 await dining.getByRole("button",{name:"Add schedule",exact:true}).click();
 assert.equal(await page.locator('select[name=mode] option[value=calendar]').count(),0);
 await capture(page,"Kasa_Icons_Calendar_Disabled.png",false);
 await page.getByRole("button",{name:"Cancel",exact:true}).click();
 assert.equal(errors.length,0,errors.join(", "));
 console.log("Calendar browser test passed: preview, responsive layout, editor, settings, disable.");
}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
