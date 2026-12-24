// Real composition in Firefox. Firefox has no DevTools call for it, but its own tests use
// nsITextInputProcessor, which sends composition through the same path as an input method does.
// It is reachable over Marionette from the browser's privileged code.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Driver } from "./browser.ts";

const freePort = () => new Promise<number>((done) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address() as { port: number };
    s.close(() => done(port));
  });
});

class Marionette {
  private buffer = Buffer.alloc(0);
  private id = 0;
  private turn: Promise<unknown> = Promise.resolve();
  private readonly waiting = new Map<number, [(v: any) => void, (e: Error) => void]>();
  readonly socket: Socket;
  constructor(socket: Socket) {
    this.socket = socket;
    socket.on("data", (d) => {
      this.buffer = Buffer.concat([this.buffer, d]);
      for (;;) {
        const colon = this.buffer.indexOf(58);
        if (colon < 0) return;
        const size = Number(this.buffer.subarray(0, colon));
        if (this.buffer.length < colon + 1 + size) return;
        const message = JSON.parse(this.buffer.subarray(colon + 1, colon + 1 + size).toString());
        this.buffer = this.buffer.subarray(colon + 1 + size);
        if (!Array.isArray(message)) continue; // the greeting
        const [, id, error, result] = message;
        const [resolve, reject] = this.waiting.get(id)!;
        this.waiting.delete(id);
        if (error) reject(new Error(`${error.error}: ${error.message}`));
        else resolve(result);
      }
    });
  }
  send(command: string, params: object = {}): Promise<any> {
    const id = ++this.id;
    const body = Buffer.from(JSON.stringify([0, id, command, params]));
    this.socket.write(Buffer.concat([Buffer.from(`${body.length}:`), body]));
    return new Promise((resolve, reject) => this.waiting.set(id, [resolve, reject]));
  }
  /** Switches context and runs one command there, with nothing in between. */
  in(context: "content" | "chrome", command: string, params: object): Promise<any> {
    const result = this.turn.then(async () => {
      await this.send("Marionette:SetContext", { value: context });
      return (await this.send(command, params)).value;
    });
    this.turn = result.catch(() => {});
    return result;
  }
  script(context: "content" | "chrome", script: string, args: unknown[] = []): Promise<any> {
    return this.in(context, "WebDriver:ExecuteScript", { script, args, newSandbox: false, sandbox: context === "chrome" ? "system" : null });
  }
}

export async function openFirefox(url: string): Promise<Driver> {
  const profile = mkdtempSync(join(tmpdir(), "s3-firefox-"));
  const port = await freePort();
  writeFileSync(join(profile, "user.js"), [
    ["marionette.port", port],
    ["focusmanager.testmode", true],
    ["browser.shell.checkDefaultBrowser", false],
    ["datareporting.policy.dataSubmissionEnabled", false],
    ["app.update.enabled", false],
    ["browser.startup.homepage", "about:blank"],
  ].map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join("\n"));
  const child = spawn(process.env.FIREFOX ?? "firefox",
    ["--headless", "--marionette", "--no-remote", "--profile", profile, "about:blank"],
    { stdio: "ignore", env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" } });
  const close = async () => {
    const gone = new Promise((r) => child.once("exit", r));
    if (child.exitCode === null) { child.kill(); await gone; }
    rmSync(profile, { recursive: true, force: true });
  };
  try {
    let socket: Socket | undefined;
    for (let i = 0; i < 150 && !socket; i++) {
      socket = await new Promise<Socket | undefined>((done) => {
        const s = connect(port, "127.0.0.1", () => done(s));
        s.once("error", () => done(undefined));
      });
      if (!socket) await new Promise((r) => setTimeout(r, 200));
    }
    if (!socket) throw new Error("Firefox did not open its Marionette port");
    socket.on("error", () => {});
    const m = new Marionette(socket);
    const { capabilities } = await m.send("WebDriver:NewSession", {});
    await m.send("WebDriver:Navigate", { url: url + "harness.html" });
    for (let i = 0; i < 100; i++) {
      if (await m.script("content", "return !!window.s3")) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    // The page's own realm runs the code. Values cross as JSON.
    const inPage = async (source: string, arg?: unknown) => {
      const value = await m.in("content", "WebDriver:ExecuteAsyncScript", {
        script: `const done = arguments[arguments.length - 1];
          (async () => window.eval("(" + arguments[0] + ")")(window.s3, arguments[1] === null ? undefined : JSON.parse(arguments[1])))()
            .then((v) => done([JSON.stringify(v)]), (e) => done([null, String(e)]));`,
        args: [source, arg === undefined ? null : JSON.stringify(arg)],
        scriptTimeout: 20000,
      });
      if (value[1]) throw new Error(value[1]);
      return value[0] == null ? undefined : JSON.parse(value[0]);
    };
    const chrome = (body: string, args: unknown[] = []) => m.script("chrome", `
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      if (!win.s3tip) {
        win.focus();
        win.gBrowser.selectedBrowser.focus();
        win.s3tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
      }
      const tip = win.s3tip;
      if (!tip.beginInputTransactionForTests(win)) throw new Error("no input transaction");
      ${body}`, args);
    return {
      version: `Firefox ${capabilities.browserVersion}`,
      run: (f, arg) => inPage(f.toString(), arg),
      preedit: (text, start = text.length) => chrome(`
        const [text, caret] = arguments;
        tip.setPendingCompositionString(text);
        if (text) tip.appendClauseToPendingComposition(text.length, tip.ATTR_RAW_CLAUSE);
        tip.setCaretInPendingComposition(caret);
        tip.flushPendingComposition();`, [text, start]),
      commit: (text) => chrome("tip.commitCompositionWith(arguments[0]);", [text]),
      cancel: () => chrome("if (tip.hasComposition) tip.cancelComposition();"),
      settle: () => inPage("(s3) => s3.frame()"),
      close,
    };
  } catch (e) {
    await close();
    throw e;
  }
}
