// Shared by the tiny engine fixtures and the full-book offline check.
// A page consists of its trace and a range of four-word rows. Rewind the
// value maps on both sides, but propagate consumers on the old side only.
import { createHash } from "node:crypto"
import assert from "node:assert/strict"

// Track cumulative auxiliary file digests after each page 0..n-1 so we
// know which auxiliary files changed in the prefix 0..i.
function prefixDigests(pages, n) {
  const state = new Map(),
    byPage = []
  for (let i = 0; i < n; i++) {
    for (const [path, generation, at, base64] of pages[i].writes) {
      if (at === null)
        state.set(path, { generation, hash: createHash("sha256") })
      else {
        const f = state.get(path)
        assert.equal(f.generation, generation, path)
        f.hash.update(base64, "base64")
      }
    }
    const snap = new Map()
    for (const [path, f] of state)
      snap.set(path, f.generation + ":" + f.hash.copy().digest("hex"))
    byPage.push(snap)
  }
  return byPage
}

function changedPrefixPaths(aSnap, bSnap) {
  const changed = new Set()
  for (const p of new Set([...aSnap.keys(), ...bSnap.keys()]))
    if (aSnap.get(p) !== bSnap.get(p)) changed.add(p)
  return changed
}

// Only opt in when the reviewed closing code cannot ship another page,
// change destinations, or pass provisional bytes to a later run.
export function differences(old, next, { terminalClose = false } = {}) {
  const n = old.pages.length - 1
  const names = new Map(),
    changed = new Set()
  function index(t, side) {
    const keys = t.names.map((key) => {
      if (!names.has(key))
        names.set(key, { key, live: false, values: [null, null] })
      return names.get(key)
    })
    const words = t.rows
    // Absence is distinct from every possible 64-bit digest, including zero.
    const before = new BigUint64Array(words.length / 4)
    const present = new Uint8Array(before.length)
    for (let i = 0; i < words.length; i += 4) {
      const r = keys[words[i]],
        f = words[i + 1]
      if (f & 8) r.always = true
      if (f & 4) {
        if (r.values[side] !== null) {
          before[i / 4] = r.values[side]
          present[i / 4] = 1
        }
        r.values[side] = (BigInt(words[i + 3]) << 32n) | BigInt(words[i + 2])
      }
    }
    return function rewind(p) {
      // Collect escaping line-number dependencies for keys that are live
      // after this page, before updating live flags for this page.
      let depMask = 0,
        closeMask = 0
      if (!side) {
        for (let i = p.start; i < p.end; i += 4) {
          const r = keys[words[i]],
            f = words[i + 1]
          const dep = f >>> 16
          if (r.live) depMask |= dep
          if (r.close) closeMask |= dep
        }
      }
      for (let i = p.start; i < p.end; i += 4) {
        const r = keys[words[i]],
          f = words[i + 1]
        if (!side) {
          r.live = !!(f & 1) || (!(f & 2) && r.live)
          if (f & 2) r.close = false
        }
        if (f & 4) {
          r.values[side] = present[i / 4] ? before[i / 4] : null
          if (r.values[0] !== r.values[1]) changed.add(r)
          else changed.delete(r)
        }
      }
      if (!side) {
        for (const id of p.missing) keys[id].live = true
        for (let k = 0; (depMask | closeMask) >>> k; k++) {
          const lr = names.get(0x80030000 + k)
          if (depMask & (1 << k)) lr.live = true
          if (closeMask & (1 << k)) lr.close = true
        }
      }
    }
  }
  const left = index(old, 0),
    right = index(next, 1)
  for (const r of names.values())
    if (r.values[0] !== r.values[1]) changed.add(r)

  const oldPrefix = prefixDigests(old.pages, n),
    nextPrefix = prefixDigests(next.pages, n)
  const tail = old.pages[n]
  let suffixRisk = tail.close.risks & ~3
  const closeReads = new Set(tail.reads)
  for (const key of [
    ...tail.close.keys,
    ...tail.auxLines.map((x) => x.key),
    ...tail.missing.map((i) => old.names[i]),
  ]) {
    const entry = names.get(key)
    if (entry) entry.close = true
  }
  const pageReadsAfter = new Set()
  const auxLinesAfter = new Map() // key -> Set<path>

  const blockers = []
  const fileInfo = []
  for (let i = n - 1; i >= 0; i--) {
    const a = old.pages[i],
      b = next.pages[i]
    const first = [...changed].find((r) => r.always || r.live)
    const diffPrefix = changedPrefixPaths(oldPrefix[i], nextPrefix[i])
    const readback = [...diffPrefix].find((p) => pageReadsAfter.has(p))
    // Also check any open read stream at page i against diffPrefix.
    const open = new Set(
      a.boundary[2].filter((s) => s.readAt !== undefined).map((s) => s.path)
    )
    const openReadback = [...diffPrefix].find((p) => open.has(p))
    const shiftedAuxPaths = new Set()
    let auxLineReadback = null
    for (const [key, paths] of auxLinesAfter) {
      const r = names.get(key)
      if (r && changed.has(r)) {
        for (const p of paths) {
          shiftedAuxPaths.add(p)
          if (pageReadsAfter.has(p) || open.has(p)) auxLineReadback = p
        }
      }
    }
    blockers[i] =
      suffixRisk || (a.risks | b.risks) & ~3 || a.unsupported || b.unsupported
        ? "risk"
        : a.inputs !== b.inputs
          ? "input"
          : JSON.stringify(a.boundary) !== JSON.stringify(b.boundary)
            ? "boundary"
            : first
              ? "key " + first.key
              : readback || openReadback
                ? "readback " + (readback ?? openReadback)
                : auxLineReadback
                  ? "auxline-readback " + auxLineReadback
                  : null

    const closeNeedsRepair =
      [...changed].some((r) => r.close) ||
      [...diffPrefix].some((p) => closeReads.has(p)) ||
      [...shiftedAuxPaths].some((p) => closeReads.has(p))
    if (closeNeedsRepair && !terminalClose) blockers[i] ??= "close"
    fileInfo[i] = {
      filesEqual:
        !blockers[i] && shiftedAuxPaths.size === 0 && !closeNeedsRepair,
      shiftedAuxPaths,
      closeNeedsRepair,
      diffPrefix,
      changedLineKeys: new Set(
        [...changed]
          .map((r) => r.key)
          .filter(
            (k) => typeof k === "number" && k >= 0x80030000 && k < 0x8003ffff
          )
      ),
    }

    suffixRisk ||= a.risks & ~3 || a.unsupported
    for (const p of a.reads) pageReadsAfter.add(p)
    for (const entry of a.auxLines) {
      if (!auxLinesAfter.has(entry.key)) auxLinesAfter.set(entry.key, new Set())
      auxLinesAfter.get(entry.key).add(entry.path)
    }
    left(a)
    right(b)
  }
  return { blockers, fileInfo }
}
