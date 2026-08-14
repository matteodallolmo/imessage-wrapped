/**
 * Mobile audit harness. Drives the *installed* Chrome (no browser download),
 * emulates an iPhone 14-ish viewport, and reports anything wider than the
 * screen plus any tap target under 44px. Screenshots go to the path in argv[2].
 */
import { chromium, devices } from "playwright";

const OUT = process.argv[2] || "/tmp";
const URL = process.argv[3] || "http://localhost:4173/";

const browser = await chromium.launch({ channel: "chrome" });
const ctx = await browser.newContext({
  ...devices["iPhone 14"],
  colorScheme: "dark",
});
const page = await ctx.newPage();

const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));

await page.goto(URL, { waitUntil: "networkidle" });
await page.waitForSelector(".podium", { timeout: 10000 });

async function report(label) {
  const r = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const offenders = [];
    for (const el of document.querySelectorAll("*")) {
      const b = el.getBoundingClientRect();
      if (b.width === 0 && b.height === 0) continue;
      // ignore things that are legitimately scroll containers
      const scrolls = getComputedStyle(el).overflowX;
      if (b.right > vw + 0.5 && scrolls !== "auto" && scrolls !== "scroll") {
        offenders.push({
          sel:
            el.tagName.toLowerCase() +
            (el.className && typeof el.className === "string"
              ? "." + el.className.trim().split(/\s+/).join(".")
              : ""),
          right: Math.round(b.right),
          w: Math.round(b.width),
        });
      }
    }
    const small = [];
    for (const el of document.querySelectorAll("button, a, input")) {
      const b = el.getBoundingClientRect();
      if (b.width === 0 && b.height === 0) continue;
      if (b.height < 44)
        small.push({
          sel: el.tagName.toLowerCase() + "." + (el.className || ""),
          h: Math.round(b.height),
          text: (el.textContent || "").slice(0, 22),
        });
    }
    return {
      vw,
      docScrollW: document.documentElement.scrollWidth,
      bodyScrollW: document.body.scrollWidth,
      offenders: offenders.slice(0, 12),
      small: small.slice(0, 12),
    };
  });
  console.log(`\n=== ${label} ===`);
  console.log(`viewport ${r.vw}  docScrollWidth ${r.docScrollW}`);
  if (r.offenders.length) {
    console.log("OVERFLOWING:");
    for (const o of r.offenders) console.log(`   ${o.sel}  right=${o.right} w=${o.w}`);
  } else console.log("no horizontal overflow");
  if (r.small.length) {
    console.log("TAP TARGETS < 44px:");
    for (const s of r.small) console.log(`   ${s.sel} h=${s.h} "${s.text}"`);
  } else console.log("all tap targets >= 44px");
}

await report("initial (All / Received)");
await page.screenshot({ path: `${OUT}/m-1-all.png`, fullPage: true });

// open the reaction chip panel
await page.click(".rangeline .linkish");
await page.waitForSelector(".chips");
await report("chips open");
await page.screenshot({ path: `${OUT}/m-2-chips.png`, fullPage: false });

// turn off "Loved" (the biggest kind) and confirm the total drops
const before = await page.textContent(".foot");
await page.click(".chips .chip >> nth=0");
await page.waitForTimeout(150);
const after = await page.textContent(".foot");
console.log(`\nfoot before: ${before?.trim().split("·")[0]}`);
console.log(`foot after toggling first chip off: ${after?.trim().split("·")[0]}`);

// back on, close panel, try custom range
await page.click(".chips .chip >> nth=0");
await page.click(".rangeline .linkish >> nth=0");

await page.click('.segmented button:has-text("Custom")');
await page.waitForSelector(".slider");
await report("custom range");
await page.screenshot({ path: `${OUT}/m-3-custom.png`, fullPage: false });

// rate metric + expanded row
await page.click('.segmented button:has-text("Per 100")');
await page.click(".barrow >> nth=0");
await page.waitForTimeout(200);
await page.screenshot({ path: `${OUT}/m-4-rate.png`, fullPage: false });
await report("rate metric, row expanded");

// The page is dark-only on purpose: a viewer whose phone prefers light must
// still get the dark surface, not a half-themed page.
const light = await browser.newContext({
  ...devices["iPhone 14"],
  colorScheme: "light",
});
const lp = await light.newPage();
await lp.goto(URL, { waitUntil: "networkidle" });
await lp.waitForSelector(".podium");
const bg = await lp.evaluate(() => {
  const body = getComputedStyle(document.body).backgroundColor;
  const card = getComputedStyle(document.querySelector(".card")).backgroundColor;
  return { body, card };
});
const darkOK = bg.body === "rgb(13, 13, 13)" && bg.card === "rgb(26, 26, 25)";
console.log(
  `\nlight-preference viewer: body ${bg.body}, card ${bg.card} -> ${darkOK ? "still dark OK" : "LEAKED LIGHT THEME"}`,
);
await lp.screenshot({ path: `${OUT}/m-5-lightpref.png`, fullPage: false });

console.log(`\nconsole errors: ${errors.length ? errors.join("\n  ") : "none"}`);
await browser.close();
