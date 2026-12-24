// Fast typing on the manual page: the next word starts 10 ms after the last.
import { chromium } from "playwright-core";
const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true });
const page = await browser.newPage();
await page.goto("http://127.0.0.1:5735");
const cdp = await page.context().newCDPSession(page);
const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const pre = (text: string) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
const words: [string[], string][] = [[["n", "ni", "ni h", "ni hao"], "你好"], [["s", "shi", "shi j", "shi jie"], "世界"], [["z", "zhong", "zhong w"], "中文"]];
for (const n of [1, 3, 2, 4]) {
  await page.click(`[data-round="${n}"]`);
  await page.waitForTimeout(300);
  for (let i = 0; i < 9; i++) {
    const [steps, commit] = words[i % 3]!;
    for (const s of steps) { await pre(s); await frame(); await page.waitForTimeout(60); }
    await cdp.send("Input.insertText", { text: commit });
    await page.waitForTimeout(10);
  }
  if (n < 3) { // long wait, cancel
    await pre("zhong"); await page.waitForTimeout(2600); await pre("zhong w"); await cdp.send("Input.insertText", { text: "中文" }); await page.waitForTimeout(200);
    await pre("zhong"); await page.waitForTimeout(300); await pre(""); await page.waitForTimeout(200);
  }
  await page.waitForTimeout(200);
  const rows = (await page.locator("#verdicts div").allInnerTexts()).filter((r) => r.startsWith(`Round ${n}`));
  const log = await page.locator("#log").inputValue();
  const mine = log.slice(log.lastIndexOf(`"round":"Round ${n}"`));
  console.log(`Round ${n}:`, mine.match(/"inUse":"\w+"/)?.[0], "words", rows.length, "fine", rows.filter((r) => r.endsWith("fine")).length, "remote", (mine.match(/remote edit/g) ?? []).length, "partial releases", (mine.match(/partial release/g) ?? []).length);
  const bad = rows.filter((r) => !r.endsWith("fine"));
  if (bad.length) console.log("   e.g.", bad[0]);
}
await browser.close();
