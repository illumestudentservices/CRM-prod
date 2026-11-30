import { chromium } from "playwright";
import { BASE, createAndLogin, destroyUser, db } from "./qa-lib.mjs";
const BROWSER_BASE = BASE.replace("127.0.0.1","localhost");
const u = await createAndLogin({ role:"SUPER_ADMIN", withEmployee:true });
let browser, fail=0;
const ok=(n,c,x="")=>{ if(c) console.log(`  ✓ ${n}`); else { fail++; console.log(`  ✗ ${n} ${x}`); } };
try {
  browser = await chromium.launch();
  const ctx = await browser.newContext();
  await ctx.addCookies([...u.jar.cookies.entries()].map(([name,value])=>({name,value,domain:"localhost",path:"/"})));
  const page = await ctx.newPage();
  await page.goto(`${BROWSER_BASE}/tasks`,{waitUntil:"domcontentloaded",timeout:90000});
  await page.getByRole("button",{name:"Create Task"}).first().click();
  await page.waitForSelector("#task-est",{timeout:15000});
  await page.fill("#task-est","7");
  const v = await page.evaluate(()=>{ const el=document.querySelector("#task-est"); return { valid: el.checkValidity(), msg: el.validationMessage, step: el.step }; });
  ok("step is now 1 (no multiple-of-5 rule)", v.step === "1", `step=${v.step}`);
  ok("entering 7 minutes is valid (no error)", v.valid === true, `msg="${v.msg}"`);
} catch(e){ fail++; console.error("CRASH", e?.stack||e); }
finally { if(browser) await browser.close().catch(()=>{}); await destroyUser(u).catch(()=>{}); await db.$disconnect().catch(()=>{}); console.log(fail?`\n  ${fail} failed`:"\n  all passed"); process.exit(fail?1:0); }
