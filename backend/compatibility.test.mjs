import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { chromium, firefox, webkit } from "playwright-core";
import { preview } from "../frontend/node_modules/vite/dist/node/index.js";
import { startTestServer, pythonExecutable } from "./test-server.mjs";

const sections=["Overview","Exams","Interviews","Results","Assignments","Library","Notebook","Calendar","Notices","Classes","Attendance"];
const payload="<img src=x onerror=window.__irisSecurity=1>";
const configurations=[
  ["Chromium",chromium,process.env.CHROMIUM_PATH,1440,"teacher"],
  ["Chromium mobile",chromium,process.env.CHROMIUM_PATH,390,"student"],
  ["Edge",chromium,process.env.EDGE_PATH,390,"student"],
  ["Firefox",firefox,process.env.FIREFOX_PATH,1280,"teacher"],
  ["WebKit",webkit,process.env.WEBKIT_PATH,390,"student"],
];

async function inspectNames(page){
  return page.evaluate(()=>{
    const named=(element)=>{
      if(element.getAttribute("aria-label")?.trim()) return true;
      const labelled=element.getAttribute("aria-labelledby");
      if(labelled && labelled.split(/\s+/).some(id=>document.getElementById(id)?.textContent?.trim())) return true;
      if(element.labels && [...element.labels].some(label=>label.textContent?.trim())) return true;
      if(element.matches("button,a") && element.textContent?.trim()) return true;
      return Boolean(element.getAttribute("title")?.trim());
    };
    return [...document.querySelectorAll("button,a[href],input:not([type=hidden]),textarea,select")]
      .filter(element=>!element.disabled && element.getClientRects().length && getComputedStyle(element).visibility!=="hidden")
      .filter(element=>!named(element))
      .map(element=>({tag:element.tagName,name:element.getAttribute("name"),className:element.className}))
      .slice(0,12);
  });
}
async function contrast(page,foreground,background){
  return page.evaluate(({foreground,background})=>{
    function luminance(color){
      const values=color.match(/[\d.]+/g)?.slice(0,3).map(Number);
      if(!values||values.length!==3)throw new Error("Expected computed RGB");
      const linear=values.map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4});
      return .2126*linear[0]+.7152*linear[1]+.0722*linear[2];
    }
    const fg=luminance(getComputedStyle(document.querySelector(foreground)).color);
    const bg=luminance(getComputedStyle(document.querySelector(background)).backgroundColor);
    return Math.round((Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)*100)/100;
  },{foreground,background});
}
test("Production bundle compatibility, keyboard accessibility and local timings",async t=>{
  const backendPort=Number(process.env.IRIS_COMPAT_BACKEND_PORT || 3192);
  const frontendPort=Number(process.env.IRIS_COMPAT_FRONTEND_PORT || 5182);
  const {db,database}=await startTestServer(t,backendPort);
  execFileSync(pythonExecutable,["-B","-c","from demo_seed import seed; from db import engine, Database; conn=engine.connect(); tx=conn.begin(); seed(Database(conn)); tx.commit(); conn.close()"],{env:{...process.env,DB_NAME:database}});
  await db.execute("INSERT INTO notices(id,title,content,target_classes) VALUES(UUID(),?,?,JSON_ARRAY())",[payload,"Defensive rendering fixture"]);
  process.env.BACKEND_URL="http://127.0.0.1:"+backendPort;
  const config=JSON.parse(readFileSync(new URL("../vercel.json",import.meta.url),"utf8"));
  const headers=Object.fromEntries(config.services.frontend.headers[0].headers.map(({key,value})=>[key,value]));
  const vite=await preview({root:"../frontend",preview:{host:"127.0.0.1",port:frontendPort,strictPort:true,headers},logLevel:"error"});
  t.after(()=>vite.close());

  for(const [name,engine,path,width,role] of configurations){
    if(process.env.IRIS_COMPAT_BROWSER && !name.startsWith(process.env.IRIS_COMPAT_BROWSER))continue;
    await t.test(name,{timeout:90000},async c=>{
      if(!path){c.skip("No executable configured; installation not authorized"); return;}
      let browser;
      try { browser=await engine.launch({executablePath:path,headless:true,timeout:15000}); }
      catch(error){c.skip("Existing browser launch unavailable: "+error.message.split("\n").slice(0,2).join(" "));return;}
      c.after(()=>browser.close());
      const page=await browser.newPage({viewport:{width,height:850},reducedMotion:"reduce"});
      page.setDefaultTimeout(16000);
      const errors=[];
      page.on("pageerror",error=>errors.push(error.message));
      page.on("console",message=>{if(message.type()==="error"&&/Content Security Policy/i.test(message.text())) errors.push(message.text().slice(0,350));});
      const response=await page.goto("http://127.0.0.1:"+frontendPort+"/",{waitUntil:"domcontentloaded"});
      assert.equal(response.status(),200);
      assert.ok(response.headers()["content-security-policy"]);
      await page.getByRole("heading",{name:"Welcome back"}).waitFor();
      const load=await page.evaluate(()=>{
        const nav=performance.getEntriesByType("navigation")[0];
        return {ttfbMs:Math.round(nav.responseStart),domContentLoadedMs:Math.round(nav.domContentLoadedEventEnd),loginFormReadyMs:Math.round(performance.now()),
          resourceTransferKiB:Math.round(performance.getEntriesByType("resource").reduce((sum,item)=>sum+item.transferSize,0)/1024)};
      });
      await page.keyboard.press("Tab");
      const focused=await page.evaluate(()=>({text:document.activeElement?.textContent,focusVisible:document.activeElement?.matches(":focus-visible"),top:document.activeElement?.getBoundingClientRect().top}));
      assert.equal(focused.text,"Skip to sign in");
      assert.ok(focused.focusVisible && focused.top>=0);
      await page.keyboard.press("Enter");
      assert.equal(await page.evaluate(()=>document.activeElement.id),"sign-in");
      assert.deepEqual(await inspectNames(page),[],"Login accessible names");
      const headingRatio=await contrast(page,".login h1",".login");
      const buttonRatio=await contrast(page,".login button.primary",".login button.primary");
      assert.ok(headingRatio>=4.5&&buttonRatio>=4.5);
      if(role==="teacher")await page.getByRole("button",{name:"teacher",exact:true}).click();
      await page.getByRole("textbox",{name:"Email address"}).fill("iris-"+role+"@example.org");
      await page.locator("[name=password]").fill("Iris Demo Practice 2026!");
      await page.getByRole("button",{name:"Sign in",exact:true}).click();
      await page.getByRole("heading",{name:"Overview",exact:true}).waitFor();
      const skip=page.getByRole("link",{name:"Skip to main content"});
      await page.keyboard.press("Tab");
      await skip.focus();
      assert.ok(await skip.evaluate(el=>el.matches(":focus-visible")));
      await page.keyboard.press("Enter");
      assert.equal(await page.evaluate(()=>document.activeElement.id),"workspace-main");

      for(const section of sections){
        const link=page.getByRole("navigation").getByRole("button",{name:section,exact:true});
        if(!(await link.isVisible()))await page.getByRole("button",{name:"More",exact:true}).click();
        await link.click();
        await page.getByRole("heading",{name:section,exact:true}).waitFor();
        await page.waitForTimeout(220);
        assert.equal(await page.locator("[role=alert]").count(),0,name+" "+section);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+" "+section+" overflow");
        assert.deepEqual(await inspectNames(page),[],name+" "+section+" accessible names");
        if(section==="Exams"){
          const trigger=page.getByRole("button",{name:role==="teacher"?"Manage":"View details",exact:true}).first();
          await trigger.click();
          const dialog=page.getByRole("dialog");
          await dialog.waitFor();
          assert.ok(await dialog.evaluate(el=>el.contains(document.activeElement)));
          await page.keyboard.press("Escape");
          await dialog.waitFor({state:"hidden"});
          assert.ok(await trigger.evaluate(el=>el===document.activeElement),"dialog returns keyboard focus");
        }
        if(section==="Notices"){
          await page.getByText(payload,{exact:true}).waitFor();
          assert.equal(await page.locator("img[src=x]").count(),0);
          assert.equal(await page.evaluate(()=>window.__irisSecurity),undefined);
        }
      }
      const reduced=await page.locator(".view-surface").evaluate(el=>getComputedStyle(el).animationName);
      assert.equal(reduced,"none");
      assert.deepEqual(errors,[]);
      console.log(name+" metrics "+JSON.stringify(load)+"; contrast "+headingRatio+"/"+buttonRatio+"; "+sections.length+" sections, keyboard focus, reduced motion, safe text rendering.");
    });
  }
});
