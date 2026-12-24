import { chromium, firefox } from "playwright-core";
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serve } from "./server.mjs";

export const here = import.meta.dirname;
export const WORK = process.env.S2_WORK ?? join(here, ".work");
export const DOCS = {
  howell: { main: "main.tex" },
  fpga: { main: "main.tex" },
  fpga2: { main: "main.tex" },
  hott: { main: "hott-online.tex" },
};

export async function start({ browser = "chromium", throttle = 1, dpr = 1 } = {}) {
  const server = await serve({ docs: join(WORK, "docs"), cache: join(WORK, "bundle"), samples: join(here, "../../samples") });
  const type = browser === "firefox" ? firefox : chromium;
  const instance = await type.launch(browser === "firefox" ? {} : { channel: "chromium", args: ["--enable-precise-memory-info", "--js-flags=--expose-gc"] });
  const context = await instance.newContext({ viewport: { width: 900, height: 1000 }, deviceScaleFactor: dpr });
  const page = await context.newPage();
  page.on("crash", () => console.error("PAGE CRASHED"));
  const problems = [];
  page.on("pageerror", (error) => problems.push(String(error)));
  let cdp = null;
  let pid = null;
  if (browser !== "firefox") {
    cdp = await context.newCDPSession(page);
    const root = await instance.newBrowserCDPSession();
    const before = await root.send("SystemInfo.getProcessInfo").catch(() => null);
    pid = () => root.send("SystemInfo.getProcessInfo").then(({ processInfo }) => processInfo.filter(({ type }) => type === "renderer").map(({ id }) => id));
    void before;
  }
  await page.goto(server.url);
  await page.waitForFunction("globalThis.s2Ready");
  if (throttle !== 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
  return {
    page, server, cdp, problems, context,
    version: instance.version(),
    renderers: pid,
    async memory() {
      const inPage = await page.evaluate("s2.memory()");
      const processes = pid ? (await pid()).map(rss) : [];
      const biggest = processes.sort((a, b) => b.pss - a.pss)[0] ?? {};
      return { ...inPage, ...biggest };
    },
    async close() {
      await instance.close();
      server.close();
    },
  };
}

export function rss(pid) {
  const text = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
  const read = (name) => Number(text.match(new RegExp(`^${name}:\\s+(\\d+)`, "m"))[1]) * 1024;
  return { rss: read("Rss"), pss: read("Pss"), private: read("Private_Dirty") + read("Private_Clean") };
}

export const load = () => readFileSync("/proc/loadavg", "utf8").split(" ").slice(0, 3).map(Number);
export const MB = (bytes) => (bytes == null ? "-" : Math.round(bytes / 1024 / 1024));
export function quantile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
}
export function save(name, data) {
  mkdirSync(join(here, "runs"), { recursive: true });
  writeFileSync(join(here, "runs", name), typeof data === "string" ? data : JSON.stringify(data, null, 1) + "\n");
}
export function args() {
  return Object.fromEntries(process.argv.slice(2).map((arg) => { const [key, value = "true"] = arg.replace(/^--/, "").split("="); return [key, value]; }));
}
