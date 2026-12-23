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
 await page.route("http://kasa.test/",r=>r.fulfill({contentType:"text/html",body:"<!doctype html><html><body style='margin:0;font-family:Arial'><kasa-schedules-panel-v0-4-6></kasa-schedules-panel-v0-4-6></body></html>"}));
 await page.route("http://kasa.test/kasa_schedule_assets/0.4.6/icon.png",r=>r.fulfill({contentType:"image/png",path:path.join(__dirname,"../custom_components/kasa_schedule/brand/icon.png")}));
    await page.goto("http://kasa.test/");
 await page.addScriptTag({type:"module",content:fs.readFileSync(path.join(__dirname,"../custom_components/kasa_schedule/frontend/panel.js"),"utf8")});
 await page.evaluate(async sample=>{
  await customElements.whenDefined("kasa-schedules-panel-v0-4-6");
  const devices=[{device_id:"a",kind:"dimmer",alias:"Dining room lights",model:"HS220",schedulable:true,floor_name:"First Floor",area_name:"Dining Room",floor_id:"first",area_id:"dining"},
   {device_id:"b",kind:"wallswitch",alias:"Living room lights",model:"HS200",schedulable:true,floor_name:"First Floor",area_name:"Living Room",floor_id:"first",area_id:"living"}];
  window.calls=[];
  document.querySelector("kasa-schedules-panel-v0-4-6").hass={user:{id:"sample"},callWS:async msg=>{
   window.calls.push(msg);
   switch(msg.service){
    case "list_devices":return {response:{devices}};
    case "list":return {response:{rules:[],scheduler_enabled:1,protocol:"iot"}};
    case "calendar_get":return {response:sample.state};
    case "calendar_preview":return {response:sample.preview};
    case "calendar_settings":Object.assign(sample.state.settings,msg.service_data);return {response:sample.state};
    case "calendar_save":return {response:sample.state};
    default:return {response:{}};
   }
  }};
 },JSON.parse(execFileSync("python", [path.join(__dirname,"calendar_sample.py")],{encoding:"utf8"})));
 await page.getByRole("button",{name:"Jewish calendar",exact:true}).click();
 await page.getByText("Upcoming schedules",{exact:true}).waitFor();
 await page.getByText("Wed, Apr 21 · 6:42 PM",{exact:true}).waitFor();
 await capture(page,"Kasa_Jewish_Calendar_Desktop.png",true);
 await page.setViewportSize({width:430,height:932});
 await capture(page,"Kasa_Jewish_Calendar_Mobile.png",true);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.getByRole("button",{name:"Edit",exact:true}).nth(1).click();
 await capture(page,"Kasa_Calendar_Schedule_Editor.png",false);
 await page.getByRole("button",{name:"Preview next 14 days"}).click();
 await page.locator(".cal-preview-draft .cal-row").first().waitFor();
 await page.getByRole("button",{name:"Cancel",exact:true}).click();
 await page.getByRole("button",{name:"Calendar settings",exact:true}).click();
 await page.getByLabel("Enable Jewish calendar options").waitFor();
 assert.equal(await page.getByLabel("Enable Jewish calendar options").isChecked(),true);
 assert.equal(await page.getByLabel("Holiday observance").inputValue(),"true");
 await capture(page,"Kasa_Calendar_Settings.png",false);
 await page.getByLabel("Enable Jewish calendar options").uncheck();
 await page.getByRole("button",{name:"Save settings"}).click();
 await page.getByText("Calendar options are disabled.",{exact:false}).waitFor();
 assert.equal(await page.getByRole("button",{name:"+ Add calendar schedule"}).isDisabled(),true);
 assert.equal(errors.length,0,errors.join(", "));
 console.log("Calendar browser test passed: preview, responsive layout, editor, settings, disable.");
}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
