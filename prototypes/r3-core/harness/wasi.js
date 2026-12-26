// The WASI calls of Rust's standard library over a Store. Folder 3 is "/".
import { now } from "./store.js"
const E = { ok: 0, badf: 8, exist: 20, inval: 28, isdir: 31, noent: 44, notdir: 54, notempty: 55, nosys: 52, perm: 63 }
export class Exit extends Error { constructor(code) { super("exit " + code); this.code = code } }
export function wasi(store, { args = [], env = {}, write, random, sleep }) {
  let mem; const fds = [null, null, null, { path: "/", node: store.root }], enc = new TextEncoder(), dec = new TextDecoder()
  const v = () => new DataView(mem.buffer), u8 = (p, n) => new Uint8Array(mem.buffer, p, n), str = (p, n) => dec.decode(u8(p, n).slice())
  const at = (fd, p, n) => { const s = str(p, n); return s.startsWith("/") ? s : (fds[fd].path === "/" ? "" : fds[fd].path) + "/" + s }
  const ns = (ms) => BigInt(Math.round(ms * 1000)) * 1000n
  const stat = (n, p) => { const d = v(); d.setBigUint64(p, 1n, true); d.setBigUint64(p + 8, BigInt(n.ino), true); d.setUint8(p + 16, n.kids ? 3 : 4); d.setBigUint64(p + 24, BigInt(n.links ?? 1), true); d.setBigUint64(p + 32, BigInt(n.kids ? 0 : n.size), true); for (const o of [40, 48, 56]) d.setBigUint64(p + o, ns(n.mtime), true); return 0 }
  const list = (items) => (ptrs, buf) => { const d = v(); for (const s of items) { const b = enc.encode(s + "\0"); d.setUint32(ptrs, buf, true); ptrs += 4; u8(buf, b.length).set(b); buf += b.length } return 0 }
  const sizes = (items) => (n, b) => { v().setUint32(n, items.length, true); v().setUint32(b, items.reduce((a, s) => a + enc.encode(s).length + 1, 0), true); return 0 }
  const vecs = (p, n) => { const d = v(), r = []; for (let i = 0; i < n; i++) r.push(u8(d.getUint32(p + 8 * i, true), d.getUint32(p + 8 * i + 4, true))); return r }
  const envs = Object.entries(env).map(([k, x]) => k + "=" + x)
  const f = {
    args_get: list(args), args_sizes_get: sizes(args), environ_get: list(envs), environ_sizes_get: sizes(envs),
    clock_time_get: (id, _, p) => (v().setBigUint64(p, ns(id === 0 ? now() : performance.now()), true), 0), clock_res_get: (_, p) => (v().setBigUint64(p, 1000n, true), 0),
    random_get: (p, n) => { const b = new Uint8Array(n); random(b); u8(p, n).set(b); return 0 }, sched_yield: () => 0, proc_exit: (c) => { throw new Exit(c) },
    poll_oneoff: (inp, out, n, got) => { const d = v(); let ms = 0; for (let i = 0; i < n; i++) { const s = inp + 48 * i; if (d.getUint8(s + 8) === 0) { const t = Number(d.getBigUint64(s + 24, true)) / 1e6; ms = Math.max(ms, d.getUint16(s + 40, true) & 1 ? t - (d.getUint32(s + 16, true) === 0 ? now() : performance.now()) : t) } d.setBigUint64(out + 32 * i, d.getBigUint64(s, true), true); d.setUint16(out + 32 * i + 8, 0, true); d.setUint8(out + 32 * i + 10, d.getUint8(s + 8)) } sleep(ms); v().setUint32(got, n, true); return 0 },
    fd_prestat_get: (fd, p) => { if (fd !== 3) return E.badf; v().setUint8(p, 0); v().setUint32(p + 4, 1, true); return 0 }, fd_prestat_dir_name: (fd, p) => { u8(p, 1)[0] = 47; return 0 },
    fd_fdstat_get: (fd, p) => { const x = fds[fd]; if (fd > 2 && !x) return E.badf; const d = v(); d.setUint8(p, fd < 3 ? 2 : x.node.kids ? 3 : 4); d.setUint16(p + 2, x?.append ? 1 : 0, true); d.setBigUint64(p + 8, ~0n, true); d.setBigUint64(p + 16, ~0n, true); return 0 }, fd_fdstat_set_flags: () => 0,
    fd_filestat_get: (fd, p) => { const x = fds[fd]; if (!x) { u8(p, 64).fill(0); v().setUint8(p + 16, 2); return 0 } return stat(x.node, p) },
    fd_filestat_set_size: (fd, n) => (store.truncate(fds[fd].node, Number(n)), 0), fd_filestat_set_times: (fd, _a, m, flags) => { if (flags & 4) fds[fd].node.mtime = Number(m) / 1e6; if (flags & 8) fds[fd].node.mtime = now(); return 0 },
    fd_close: (fd) => { if (fd > 2) { if (!fds[fd]) return E.badf; fds[fd] = undefined } return 0 }, fd_sync: () => 0, fd_datasync: () => 0,
    fd_read: (fd, p, n, got) => { const x = fds[fd]; let k = 0; if (x) { if (x.node.kids) return E.isdir; for (const b of vecs(p, n)) { const r = store.readAt(x.node, x.pos, b); x.pos += r; k += r; if (r < b.length) break } } v().setUint32(got, k, true); return 0 },
    fd_pread: (fd, p, n, off, got) => { let k = 0; for (const b of vecs(p, n)) { const r = store.readAt(fds[fd].node, Number(off) + k, b); k += r; if (r < b.length) break } v().setUint32(got, k, true); return 0 },
    fd_write: (fd, p, n, got) => { let k = 0; const x = fds[fd]; for (const b of vecs(p, n)) { if (fd < 3) write(fd, b); else { if (x.append) x.pos = x.node.size; store.writeAt(x.node, x.pos, b); x.pos += b.length } k += b.length } v().setUint32(got, k, true); return 0 },
    fd_seek: (fd, off, whence, p) => { const x = fds[fd]; if (!x) return 70; const base = whence === 0 ? 0 : whence === 1 ? x.pos : (store.load(x.node), x.node.size); x.pos = base + Number(off); v().setBigUint64(p, BigInt(x.pos), true); return 0 }, fd_tell: (fd, p) => (v().setBigUint64(p, BigInt(fds[fd].pos), true), 0),
    fd_readdir: (fd, buf, len, cookie, used) => { const x = fds[fd]; if (!x?.node.kids) return E.notdir; if (cookie === 0n || !x.names) x.names = [".", "..", ...store.names(x.node, x.path)]; let k = 0; const d = v()
      for (let i = Number(cookie); i < x.names.length && k < len; i++) { const name = enc.encode(x.names[i]), n = x.node.kids.get(x.names[i]), h = new Uint8Array(24 + name.length), w = new DataView(h.buffer); w.setBigUint64(0, BigInt(i + 1), true); w.setBigUint64(8, BigInt(n?.ino ?? 1), true); w.setUint32(16, name.length, true); w.setUint8(20, !n || n.kids ? 3 : 4); h.set(name, 24); const c = Math.min(h.length, len - k); u8(buf + k, c).set(h.subarray(0, c)); k += c }
      d.setUint32(used, k, true); return 0 },
    path_filestat_get: (fd, _f, p, n, out) => { const x = store.find(at(fd, p, n)); return x ? stat(x, out) : E.noent },
    path_filestat_set_times: (fd, _f, p, n, _a, m, flags) => { const x = store.find(at(fd, p, n)); if (!x) return E.noent; x.mtime = flags & 8 ? now() : Number(m) / 1e6; return 0 },
    path_open: (fd, _l, p, n, oflags, rights, _i, flags, out) => { const path = at(fd, p, n); let x = store.find(path); if (x && oflags & 4 && oflags & 1) return E.exist
      if (!x) { if (!(oflags & 1)) return E.noent; const [d, name] = store.parent(path); if (!d) return E.noent; if (!d.kids) return E.notdir; x = store.file(); d.kids.set(name, x); d.mtime = now() } else if (oflags & 2 && !x.kids) return E.notdir; else if (x.kids && rights & 64n && !(oflags & 2)) return E.isdir; else if (oflags & 8 && !x.kids) store.truncate(x, 0)
      let i = 4; while (fds[i]) i++; fds[i] = { path: "/" + store.split(path).join("/"), node: x, pos: 0, append: !!(flags & 1) }; v().setUint32(out, i, true); return 0 },
    path_create_directory: (fd, p, n) => { const path = at(fd, p, n); if (store.find(path)) return E.exist; const [d, name] = store.parent(path); if (!d) return E.noent; if (!d.kids) return E.notdir; d.kids.set(name, store.dir()); d.mtime = now(); return 0 },
    path_unlink_file: (fd, p, n) => { const path = at(fd, p, n), x = store.find(path); if (!x) return E.noent; if (x.kids) return E.isdir; store.remove(...store.parent(path)); return 0 },
    path_remove_directory: (fd, p, n) => { const path = at(fd, p, n), x = store.find(path); if (!x) return E.noent; if (!x.kids) return E.notdir; if (store.names(x, path).length) return E.notempty; store.remove(...store.parent(path)); return 0 },
    path_rename: (fd, p, n, fd2, p2, n2) => { const a = at(fd, p, n), b = at(fd2, p2, n2), x = store.find(a); if (!x) return E.noent; const [d2, name2] = store.parent(b); if (!d2) return E.noent; const [d, name] = store.parent(a); if (d2.kids.get(name2) === x) return 0; if (d2.kids.get(name2)?.kids?.size) return E.notempty; if (x.links) x.links++; store.remove(d, name); d2.kids.set(name2, x); d2.mtime = now(); return 0 },
    path_link: (fd, _f, p, n, fd2, p2, n2) => { const x = store.find(at(fd, p, n)); if (!x) return E.noent; if (x.kids) return E.perm; const [d, name] = store.parent(at(fd2, p2, n2)); if (!d) return E.noent; if (store.kid(d, name, "")) return E.exist; x.links++; d.kids.set(name, x); d.mtime = now(); return 0 },
    path_readlink: () => E.inval, path_symlink: () => E.nosys,
  }
  return { imports: f, use: (m) => (mem = m) }
}
