/** Browser smoke test using Playwright + Chromium with mocked HA WebSocket calls.
 *  Run: node tests/test_panel.cjs (requires playwright and Chromium).
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {chromium} = require("playwright");
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||"/usr/bin/chromium",headless:true,args:["--no-sandbox"]});
  try {
    const page=await browser.newPage({viewport:{width:1200,height:900}});
    const errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.route("http://kasa.test/", route=>route.fulfill({contentType:"text/html",body:"<!doctype html><html><body style='margin:0;font-family:Arial'><kasa-schedules-panel-v0-4-10></kasa-schedules-panel-v0-4-10></body></html>"}));
    await page.route("http://kasa.test/kasa_schedule_assets/0.4.10/icon.png",r=>r.fulfill({contentType:"image/png",path:path.join(__dirname,"../custom_components/kasa_schedule/brand/icon.png")}));
    await page.goto("http://kasa.test/");
    await page.addScriptTag({type:"module",content:fs.readFileSync(path.join(__dirname,"../custom_components/kasa_schedule/frontend/panel.js"),"utf8")});
    await page.evaluate(async()=>{
      await customElements.whenDefined("kasa-schedules-panel-v0-4-10");
      const friday={id:"fri-on",name:"Friday Lights",enable:1,repeat:1,wday:[0,0,0,0,0,1,0],smin:960,stime_opt:0,sact:1};
      const smart={id:"night",enable:true,mode:"repeat",week_day:127,s_type:"normal",s_min:1380,desired_states:{on:false}};
      const rules={a:[friday], b:[smart], c:[]};
      const devices=[
        {device_id:"a",native_id:"a1",kind:"wallswitch",alias:"Main Shul",model:"HS200",host:"192.168.1.100",schedulable:true,floor_id:"first",floor_name:"First Floor",floor_level:1,area_id:"main",area_name:"Main Room"},
        {device_id:"b",native_id:"b1",outlet:2,kind:"plug",alias:"Lobby",parent_alias:"Power Strip",model:"HS300",host:"192.168.1.102",schedulable:true},
        {device_id:"c",native_id:"c1",kind:"plug",alias:"Office",model:"KP115",host:"192.168.1.103",schedulable:true},
        {device_id:"x",native_id:"x1",kind:"camera",alias:"Camera",schedulable:false},
        {device_id:"d",native_id:"d1",kind:"plug",alias:"Offline",model:"EP25",schedulable:true}
      ];
      const calls=[];
      window.mockCalls=calls;
      document.querySelector("kasa-schedules-panel-v0-4-10").hass={user:{id:"test-user"},callWS:async msg=>{
        calls.push(msg);
        const d=msg.service_data, action=msg.service;
        if(action==="list_devices")return {response:{devices}};
        if(action==="calendar_get")return {response:{settings:{enabled:false},templates:[],owned:{}}};
        if(action==="copy_schedules"){
          const source=rules[d.device_id].filter(r=>!d.rule_id||r.id===d.rule_id);
          rules[d.destination.device_id].push(...source.map((r,i)=>({...r,id:"copy"+i+"-"+calls.length})));
          return {response:{copied:source.length,templates_copied:0}};
        }
        if(action==="delete_all_schedules"){const deleted=rules[d.device_id].length;rules[d.device_id]=[];return {response:{deleted,templates_deleted:0}};}
        if(d.device_id==="d")throw Error("Unable to reach device");
        if(action==="list")return {response:{protocol:d.device_id==="b"?"smart":"iot",rules:structuredClone(rules[d.device_id]),scheduler_enabled:d.device_id==="c"?0:1}};
        if(d.device_id==="b"&&d.outlet!==2)throw Error("Wrong outlet");
        if(action==="create"){rules[d.device_id].push({...friday,id:"new",name:d.name,enable:d.enabled?1:0,smin:1140});}
        if(action==="update"){const rule=rules[d.device_id].find(r=>r.id===d.rule_id); if(d.time)rule.smin=Number(d.time.split(":")[0])*60+Number(d.time.split(":")[1]);}
        if(action==="disable"||action==="enable")rules[d.device_id].find(r=>r.id===d.rule_id).enable=action==="enable"?1:0;
        if(action==="delete")rules[d.device_id]=rules[d.device_id].filter(r=>r.id!==d.rule_id);
        return {response:{success:true}};
      }};
    });
    await page.getByText("Friday Lights",{exact:true}).waitFor();
    await page.locator(".brand-icon").evaluate(img=>img.decode());
    assert.equal(await page.locator(".brand-icon").evaluate(img=>img.naturalWidth),256);
    await page.getByText("Unable to reach device",{exact:true}).waitFor();
    assert.equal(await page.locator("article.device").count(),4);
    assert.equal(await page.getByText("Camera",{exact:true}).count(),0);
    assert.equal(await page.getByText("First Floor",{exact:true}).count(),1);
    assert.equal(await page.locator(".tile-room").getByText("Main Room",{exact:true}).count(),1);
    const floor=page.getByRole("button",{name:/First Floor/});
    const cols=()=>page.locator("#devices").evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(" ").length);
    assert.ok(await cols()>=2,"desktop tile layout");
    assert.equal(await floor.getAttribute("aria-expanded"),"true");
    await floor.click();
    assert.equal(await floor.getAttribute("aria-expanded"),"false");
    assert.equal(await page.locator("article.device").count(),3);
    await page.getByRole("button",{name:"Refresh all",exact:true}).click();
    await page.getByRole("button",{name:"Refresh all",exact:true}).waitFor();
    assert.equal(await floor.getAttribute("aria-expanded"),"false");
    await floor.click();
    assert.equal(await page.locator("article.device").count(),4);
    // Confirm single-column layout and no horizontal overflow at mobile width.
    await page.setViewportSize({width:390,height:844});
    assert.equal(await cols(),1);
    assert.equal(await page.locator(".room-heading").first().isVisible(),true);
    assert.equal(await page.locator(".tile-room").first().isVisible(),false);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    await page.setViewportSize({width:1200,height:900});
    assert.equal(await page.getByText("4:00 PM",{exact:true}).count(),1);
    assert.equal(await page.getByText("11:00 PM",{exact:true}).count(),1);
    await page.getByRole("searchbox").fill("main");
    assert.equal(await page.locator("article.device").count(),1);
    await page.getByRole("searchbox").fill("");
    const main=page.locator("article.device").filter({hasText:"Main Shul"});
    assert.equal(await main.locator(".device-controls .icon-button").count(),5);
    assert.equal(await main.locator(".row-controls .icon-button svg").count(),4);
    for(const button of await main.locator("button.icon-button").all()){
      assert.ok(await button.getAttribute("aria-label"));
      assert.equal(await button.getAttribute("title"),await button.getAttribute("aria-label"));
      assert.equal((await button.textContent()).trim(),"");
    }
    await main.getByRole("button",{name:"Hide schedules",exact:true}).click();
    assert.equal(await main.locator(".rule").count(),0);
    await main.getByRole("button",{name:"Show schedules",exact:true}).click();
    assert.equal(await main.locator(".rule").count(),1);
    await main.getByRole("button",{name:"Add schedule",exact:true}).click();
    await page.getByLabel("Name (optional)").fill("New rule");
    await page.locator('input[name=time]').fill("19:00");
    assert.equal(await page.locator('input[name=enabled]').isChecked(),false);
    await page.getByRole("button",{name:"Create schedule",exact:true}).click();
    await page.getByText("New rule",{exact:true}).waitFor();
    await main.locator(".rule").filter({hasText:"New rule"}).getByRole("button",{name:"Edit",exact:true}).click();
    await page.locator('input[name=time]').fill("19:15");
    await page.getByRole("button",{name:"Save changes",exact:true}).click();
    await page.getByText("7:15 PM",{exact:true}).waitFor();
    await main.locator(".rule").filter({hasText:"New rule"}).getByRole("button",{name:"Enable",exact:true}).click();
    await main.locator(".rule").filter({hasText:"New rule"}).getByRole("button",{name:"Disable",exact:true}).waitFor();
    await main.locator(".rule").filter({hasText:"New rule"}).getByRole("button",{name:"Delete",exact:true}).click();
    await page.getByRole("button",{name:"Cancel",exact:true}).click();
    assert.equal(await main.getByText("New rule",{exact:true}).count(),1);
    assert.equal((await page.evaluate(()=>window.mockCalls)).filter(c=>c.service==="delete").length,0);
    await main.locator(".rule").filter({hasText:"New rule"}).getByRole("button",{name:"Delete",exact:true}).click();
    await page.getByRole("button",{name:"Delete rule",exact:true}).click();
    await page.getByText("New rule",{exact:true}).waitFor({state:"detached"});
    const office=page.locator("article.device").filter({hasText:"Office"});
    await main.locator(".rule").filter({hasText:"Friday Lights"}).getByRole("button",{name:"Copy to",exact:true}).click();
    await page.getByLabel("Find a destination device").fill("Office");
    await page.locator("dialog .copy-target").filter({hasText:"Office"}).locator("input").check();
    await page.getByRole("button",{name:"Copy schedules",exact:true}).click();
    await office.getByText("Friday Lights",{exact:true}).waitFor();
    await main.locator(".device-controls").getByRole("button",{name:"Copy all schedules",exact:true}).click();
    await page.locator("dialog .copy-target").filter({hasText:"Lobby"}).locator("input").check();
    await page.getByRole("button",{name:"Copy schedules",exact:true}).click();
    await page.locator("article.device").filter({hasText:"Lobby"}).getByText("Friday Lights",{exact:true}).waitFor();
    await office.getByRole("button",{name:"Delete all schedules",exact:true}).click();
    await page.getByRole("button",{name:"Cancel",exact:true}).click();
    assert.equal(await office.getByText("Friday Lights",{exact:true}).count(),1);
    await office.getByRole("button",{name:"Delete all schedules",exact:true}).click();
    await page.locator("dialog").getByRole("button",{name:"Delete all schedules",exact:true}).click();
    await office.getByText("No schedules configured for this device.",{exact:true}).waitFor();
    assert.equal(await main.getByText("Friday Lights",{exact:true}).count(),1);
    const calls=await page.evaluate(()=>window.mockCalls);
    const copies=calls.filter(c=>c.service==="copy_schedules");
    assert.equal(copies[0].service_data.rule_id,"fri-on");
    assert.deepEqual(copies[1].service_data.destination,{device_id:"b",outlet:2});
    assert.equal(copies[1].service_data.rule_id,undefined);
    const create=calls.find(c=>c.service==="create");
    assert.equal(create.service_data.enabled,false);
    assert.equal(create.service_data.time,"19:00");
    assert.equal(calls.some(c=>c.service==="list"&&c.service_data.outlet===2),true);
    assert.equal(errors.length,0,errors.join(", "));
    await page.getByRole("button",{name:/No floor assigned/}).click();
    // Cache remains available when a new panel instance mounts with discovery pending.
    await page.evaluate(()=>{
      const old=document.querySelector("kasa-schedules-panel-v0-4-10"), original=old.hass;
      const next=document.createElement("kasa-schedules-panel-v0-4-10");
      old.replaceWith(next);
      next.hass={...original,callWS:msg=>msg.service==="list_devices"?new Promise(()=>{}):original.callWS(msg)};
    });
    await page.getByText("Friday Lights",{exact:true}).waitFor();
    assert.equal(await page.getByRole("button",{name:/No floor assigned/}).getAttribute("aria-expanded"),"false");
    assert.equal(await page.getByText("Showing cached schedules · Refreshing in background",{exact:true}).count(),1);
    assert.equal(await page.getByRole("button",{name:"Disable",exact:true}).first().isEnabled(),true);
    await page.locator("article.device").filter({hasText:"Main Shul"}).getByRole("button",{name:"Edit",exact:true}).click();
    await page.getByRole("button",{name:"Cancel",exact:true}).click();
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    console.log("Panel smoke test passed: device discovery, lists, filtering, outlet targeting, create/edit/enable/delete, mobile width.");
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
