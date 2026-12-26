// What the core asks of its host: processes. LuaTeX runs as WebAssembly in this thread; `tools`
// run everything else.
import { mountStore } from "./storefs.js"
const now = () => performance.now(), dec = new TextDecoder(), enc = new TextEncoder()
const KILL = new Error("killed"), FAR = Infinity
/** What of an engine's memory is not zero before its C library starts, which reads the environment, to use the engine again: a new one would be there beside the old one until the browser cleans up. */
const keepNew = (M) => { const b = M.HEAPU8, n = M._sbrk(0), kept = []; for (let at = 0; at < n; at += 65536) { const p = b.subarray(at, Math.min(n, at + 65536)); if (p.some((x) => x)) kept.push([at, p.slice()]) } M.fresh = { kept, stack: M.stackSave() } }
const renew = (M) => { const { FS, fresh } = M, n = M._sbrk(0); for (const s of [...FS.streams]) if (s && s.fd > 2) FS.closeStream(s.fd); const b = M.HEAPU8; b.fill(0, 0, n); for (const [at, p] of fresh.kept) b.set(p, at); M.stackRestore(fresh.stack); M.part = new Uint8Array(0) }
export class Engine {
  state = "new"; out = ""; code = -1; frames = []; asked = []; req = null; at = 0; deadline = FAR; until = FAR; busy = 0; last = null; latest = FAR
  constructor({ create, module, store, tops, alias, onmissing, pool, thisProgram = "/usr/bin/luahbtex" }, { args, cwd, env }) {
    const t = now(); this.args = args; this.live = !!env.RTEX_RESP; this.env = env; this.pool = pool
    const old = pool?.pop(); if (old) { renew(old); old.owner = this; Object.assign(this, { M: old }); for (const k in old.ENV) delete old.ENV[k]; Object.assign(old.ENV, env); old.startAgain(); old.FS.chdir(cwd); this.made = now() - t; return }
    let M; const line = (s) => { M.owner.out += s + "\n" }
    M = this.M = create({ owner: this, beforeStart: pool && keepNew, noInitialRun: true, noExitRuntime: true, thisProgram, print: line, printErr: line, stdin: () => null,
      instantiateWasm: (imports, done) => done(new WebAssembly.Instance(module, imports), module), preRun: [(M) => Object.assign(M.ENV, env)] })
    M.tick = () => { const t = now(), e = M.owner; if (t > e.deadline) throw KILL; return t > e.until ? 1 : 0 }
    const { FS } = M; mountStore(FS, store, tops, alias, onmissing)
    FS.registerDevice(FS.makedev(80, 0), { open() {}, close() {}, llseek: () => 0, read: (_s, to, at, n) => { const e = M.owner, k = Math.min(n, e.req ? e.req.length - e.at : 0); if (k) to.set(e.req.subarray(e.at, (e.at += k)), at); return k } })
    M.part = new Uint8Array(0)
    FS.registerDevice(FS.makedev(81, 0), { open() {}, close() {}, llseek: () => 0, read: () => 0, write: (_s, from, at, n) => {
      let part = new Uint8Array(M.part.length + n); part.set(M.part); part.set(from.subarray(at, at + n), M.part.length)
      while (part.length >= 4) { const len = new DataView(part.buffer, part.byteOffset).getUint32(0, true); if (part.length < 4 + len) break; M.owner.frames.push(part.slice(4, 4 + len)); part = part.subarray(4 + len) }
      M.part = part; return n } })
    FS.mkdev("/dev/rtex-req", FS.makedev(80, 0)); FS.mkdev("/dev/rtex", FS.makedev(81, 0))
    FS.chdir(cwd); this.made = now() - t
  }
  /** Runs until it waits, pauses after `slice` ms, ends, or is killed after `limit` ms. */
  run(slice = FAR, limit = FAR) {
    const t = now(), { M } = this; this.until = t + slice; this.deadline = Math.min(t + limit, this.latest)
    try {
      const first = this.state === "new", r = first ? M.callMain([...this.args]) : M._host_go_on(), w = M._host_waits()
      if (w) this.state = w === 1 ? "waits" : "paused"; else this.end(r)
    } catch (e) { if (e === KILL) this.end(-2); else if (e?.name === "ExitStatus") this.end(e.status); else { this.out += String(e?.stack ?? e); this.end(134) } }
    this.busy += now() - t
  }
  end(code) { this.state = "ended"; this.code = code; if (this.pool && code !== 134) this.pool.push(this.M); this.M = null }
  get canRun() { return this.state === "new" || this.state === "paused" || (this.state === "waits" && this.asked.length > 0) }
  /** One turn: takes the next request if it waits for one. */
  go(slice, limit) { if (this.state === "waits") { this.req = this.asked.shift(); this.at = 0 } this.run(slice, limit) }
}
export function host(opts) {
  const { store, tools, sleep, onspawn, passes, env: always = {} } = opts, kids = new Map(), pool = []; let mem, next = 1
  const u8 = (p, n) => new Uint8Array(mem.buffer, p, n)
  // A live engine runs when its result is asked for, or when there is time anyway.
  const step = () => { for (const e of kids.values()) if (e instanceof Engine && e.canRun && (!e.live || e.asked.length)) { e.go(e.live ? FAR : (opts.slice ?? 10), e.live ? 5000 : FAR); return true } return false }
  const imports = {
    host_spawn(p, n) {
      const spec = JSON.parse(dec.decode(u8(p, n).slice())), name = spec.program.split("/").pop(); let kid
      spec.cwd ??= "/"
      if (name === "lualatex" && passes && !spec.env.RTEX_RESP && !spec.args.includes("--version")) { kid = { state: "running", code: -1, out: "", asked: { push: () => passes.go(id) }, end(code) { this.state = "ended"; this.code = code; passes.kill(id) } }; const id = next; passes.spawn(id, spec) }
      else if (name === "lualatex") kid = new Engine({ ...opts, pool }, { ...spec, args: ["-progname=lualatex", "-fmt=lualatex", ...spec.args], env: { RTEX_HOST: "1", ...always, ...spec.env } })
      else { const r = tools(name, spec); if (!r) return -1; kid = { state: "ended", code: r.code, out: r.out, err: r.err } }
      kids.set(next, kid); onspawn?.(kid, name, spec); return next++
    },
    host_write(id, p, n) { const k = kids.get(id); if (!k || k.state === "ended") return -1; k.asked?.push(u8(p, n).slice()); return 0 },
    host_status(id) { const k = kids.get(id); if (k.live && k.canRun && k.asked.length) k.go(FAR, 2000); return k.state === "ended" ? k.code : -1 },
    host_kill(id) { const k = kids.get(id); if (k.state !== "ended") k.end(-2) },
    host_limit(id, ms) { const k = kids.get(id); k.latest = now() + ms; if (k.state === "running") passes.limit(id, ms) },
    host_frame(id, ms) {
      const e = kids.get(id), until = now() + ms
      while (!e.frames.length) { if (e.state === "ended") return e.code === -2 ? -2 : -1; if (!e.canRun) return -2; e.go(FAR, Math.max(1, until - now())) }
      e.last = e.frames.shift(); return e.last.length
    },
    host_len(id, what) { const k = kids.get(id); if (what === 0) return k.last.length; const s = (what === 1 ? k.out : k.err) ?? ""; k.bytes = typeof s === "string" ? enc.encode(s) : s; return k.bytes.length },
    host_take(id, what, to) { const k = kids.get(id), b = what === 0 ? k.last : k.bytes; u8(to, b.length).set(b) },
    host_idle(ms) { if (!step()) sleep(Math.min(ms, 5)) },
  }
  return { imports, use: (m) => (mem = m), kids, rest(ms) { const until = now() + ms; for (;;) { const left = until - now(); if (left <= 0) return; if (!step()) sleep(left) } } }
}
