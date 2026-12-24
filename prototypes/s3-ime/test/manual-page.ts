// Plays the owner's instructions on the manual page with scripted input, to check the page itself.
import { launch, serve } from "./browser.ts";
const { server, url } = await serve();
const browser = await launch();
try {
  const context = await browser.newContext({ viewport: { width: 1240, height: 1100 }, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("PAGE ERROR", e.message));
  await page.goto(url);
  const cdp = await context.newCDPSession(page);
  const compose = async (...texts: string[]) => {
    for (const text of texts) {
      await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
      await page.waitForTimeout(60);
    }
  };
  for (const n of [1, 2, 3, 4]) {
    await page.click(`[data-round="${n}"]`);
    await page.waitForTimeout(100);
    await compose("n", "ni", "ni h", "ni hao");
    await page.waitForTimeout(n === 1 ? 2900 : 1500);
    await cdp.send("Input.insertText", { text: "你好" });
    await page.waitForTimeout(150);
    await compose("z", "zh");
    await page.waitForTimeout(900);
    await compose("zho", "");
    await page.waitForTimeout(150);
    await compose("z", "zh");
    await page.waitForTimeout(900);
    await page.click("#b .view-lines");
    await page.waitForTimeout(150);
    if (n === 1 && process.argv[2]) await page.screenshot({ path: process.argv[2] });
  }
  await page.click("#copy");
  const report = await page.evaluate(() => navigator.clipboard.readText());
  console.log(report.split("\n").filter((l) => /^Round/.test(l)).join("\n"));
  console.log("log lines", report.split("\n").length, "held:", await page.textContent("#holding"));
} finally { await browser.close(); await server.close(); }
