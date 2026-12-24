import { chromium, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

export async function serve(): Promise<{ server: ViteDevServer; url: string }> {
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    server: { port: 0, host: "127.0.0.1", hmr: false, watch: null },
    logLevel: "warn",
  });
  await server.listen();
  return { server, url: server.resolvedUrls!.local[0]! };
}

/** Uses a Chromium that Playwright has already downloaded, whatever its revision. */
export async function launch() {
  let executablePath = process.env.CHROMIUM;
  if (!executablePath) {
    const cache = `${homedir()}/.cache/ms-playwright`;
    const found = (existsSync(cache) ? readdirSync(cache) : [])
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort((x, y) => Number(y.split("-")[1]) - Number(x.split("-")[1]))
      .map((d) => `${cache}/${d}/chrome-linux64/chrome`)
      .find(existsSync);
    executablePath = found ?? chromium.executablePath();
  }
  return chromium.launch({ executablePath, headless: true });
}

export type Driver = {
  version: string;
  /** Runs a function in the page. It gets the harness as its first argument and must not use outer names. */
  run<T>(f: (s3: any, arg: any) => T, arg?: unknown): Promise<Awaited<T>>;
  preedit(text: string, start?: number, end?: number): Promise<void>;
  /** Commits `text` in place of the composed text. */
  commit(text: string): Promise<void>;
  cancel(): Promise<void>;
  /** Two animation frames, so that Monaco has rendered. */
  settle(): Promise<void>;
  page?: Page;
  close(): Promise<void>;
};

export async function openChromium(url: string): Promise<Driver> {
  const browser = await launch();
  const page = await (await browser.newContext()).newPage();
  page.on("pageerror", (e) => console.log("  PAGE ERROR", e.message));
  await page.goto(url + "harness.html");
  await page.waitForFunction(() => (window as any).s3);
  const cdp = await page.context().newCDPSession(page);
  const preedit = async (text: string, start = text.length, end = start) => {
    await cdp.send("Input.imeSetComposition", { text, selectionStart: start, selectionEnd: end });
  };
  return {
    version: `Chromium ${browser.version()}`,
    run: (f, arg) =>
      page.evaluate(
        ([f, arg]) => new Function("s3", "arg", `return (${f})(s3, arg)`)((window as any).s3, arg),
        [f.toString(), arg],
      ) as any,
    preedit,
    commit: async (text) => { await cdp.send("Input.insertText", { text }); },
    // The browser sees an empty preedit when the user cancels.
    cancel: () => preedit(""),
    settle: () => page.evaluate(() => (window as any).s3.frame()),
    page,
    close: () => browser.close(),
  };
}

export async function open(browser: string, url: string): Promise<Driver> {
  if (browser === "chromium") return openChromium(url);
  return (await import("./firefox.ts")).openFirefox(url);
}
