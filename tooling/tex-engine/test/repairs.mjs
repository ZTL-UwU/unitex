// Offline oracle for these fixtures only. Never hand provisional bytes
// to TeX. Use the independent, uninterrupted run for the next pass.
import assert from "node:assert/strict"

function auxiliary(pages) {
  const files = new Map()
  for (const page of pages)
    for (const [path, generation, at, base64] of page.writes) {
      if (at === null) files.set(path, { generation, parts: [] })
      else {
        const file = files.get(path)
        assert.equal(file.generation, generation, path)
        file.parts.push(Buffer.from(base64, "base64"))
      }
    }
  return new Map(
    [...files].map(([path, file]) => [path, Buffer.concat(file.parts)])
  )
}

// Latin-1 is a one-to-one byte mapping, even for invalid UTF-8. Only
// replace the number in the exact bookmark record for the edited file.
export function shiftBookmarks(bytes, path, delta) {
  const source = Buffer.from("./" + path)
    .toString("hex")
    .toUpperCase()
  return Buffer.from(
    bytes
      .toString("latin1")
      .replace(
        /^(\\BKM@entry\{id=\d+,dest=\{[\dA-F]+\},srcline=\{)(\d+)(\},srcfile=\{([\dA-F]+)\}\}\{[\dA-F]*\})$/gm,
        (line, before, n, after, file) =>
          file === source ? before + (Number(n) + delta) + after : line
      ),
    "latin1"
  )
}

// Follow the actual include order. Only replay a changed contents line
// when both source records and their literal output agree. Other LaTeX
// commands, unmatched entries and changes of title fail closed.
function entries(files, path, kind) {
  const result = []
  for (const line of files.get(path).toString("latin1").split("\n")) {
    const include = /^\\@input\{([^{}]+\.aux)\}$/.exec(line)
    if (include) result.push(...entries(files, "/doc/" + include[1], kind))
    const write = /^\\@writefile\{(toc|lof|lot)\}\{(.*)\}$/.exec(line)
    if (write?.[1] === kind) result.push(write[2])
  }
  return result
}

export function repairList(old, joined, path) {
  const kind = path.split(".").at(-1)
  assert.ok(["toc", "lof", "lot"].includes(kind), path)
  const main = path.replace(/\.[^.]+$/, ".aux")
  const before = entries(old, main, kind)
  const after = entries(joined, main, kind)
  const lines = old.get(path).toString("latin1").split("\n")
  assert.equal(before.length, after.length, path)
  const content =
    /^(\\contentsline .*\}\{)(\d+)(\}\{[^{}]*\})\\protected@file@percent $/
  for (let i = 0; i < before.length; i++) {
    if (before[i] === after[i]) continue
    const a = content.exec(before[i]),
      b = content.exec(after[i])
    assert.ok(a && b && a[1] === b[1] && a[3] === b[3], before[i])
    const text = a[1].replace(/ +/g, " ")
    assert.equal(lines[i], text + a[2] + a[3] + "%", path)
    lines[i] = text + b[2] + b[3] + "%"
  }
  return Buffer.from(lines.join("\n"), "latin1")
}

// Retain generation boundaries, even a truncate-write-truncate sequence.
// An append may be split into different libc chunks when its length moves.
function chunks(page) {
  const chunks = new Map()
  for (const [path, generation, at, data] of page.writes) {
    const id = JSON.stringify([path, generation])
    if (!chunks.has(id))
      chunks.set(id, { path, generation, truncate: at === null, parts: [] })
    if (at !== null) chunks.get(id).parts.push(Buffer.from(data, "base64"))
  }
  return [...chunks.values()].map(({ path, generation, truncate, parts }) => [
    path,
    generation,
    truncate,
    Buffer.concat(parts),
  ])
}

export function checkFiles(old, next, stop, info, edit) {
  const joined = next.slice(0, stop + 1)
  const lineChanges = old[stop].stack.flatMap(([path, n], i) =>
    n === next[stop].stack[i][1] ? [] : [[path, next[stop].stack[i][1] - n]]
  )
  let srclinePages = 0
  const lists = new Set()
  for (let i = stop + 1; i < old.length; i++) {
    const a = chunks(old[i]),
      b = chunks(next[i])
    assert.equal(a.length, b.length, "write count on " + (i + 1))
    const writes = []
    let shifted = false
    for (const [j, [path, g, truncate, bytes]] of a.entries()) {
      assert.deepEqual([path, g, truncate], b[j].slice(0, 3), path)
      let value = bytes
      if (!bytes.equals(b[j][3])) {
        if (
          i === old.length - 1 &&
          info.closeNeedsRepair &&
          /\.(toc|lof|lot)$/.test(path)
        ) {
          assert.ok(
            old[i].reads.includes(path.replace(/\.[^.]+$/, ".aux")),
            path
          )
          assert.ok(!info.filesEqual, path)
          for (const page of [old[i], next[i]]) {
            const output = page.writes.filter(([p]) => p === path)
            assert.ok(
              output.every(([, generation]) => generation === g),
              path
            )
            assert.equal(output.find(([, , at]) => at !== null)?.[2], 0, path)
          }
          lists.add(path)
        } else {
          assert.ok(
            old[i].auxLines.some(
              (x) => x.path === path && info.changedLineKeys.has(x.key)
            ),
            "unexpected difference on " + (i + 1) + " in " + path
          )
          assert.ok(!info.filesEqual && path.endsWith(".aux"), path)
          assert.equal(lineChanges.length, 1)
          assert.equal(lineChanges[0][0], "/doc/" + edit.path)
          value = shiftBookmarks(bytes, edit.path, lineChanges[0][1])
          assert.ok(
            value.equals(b[j][3]),
            "unexplained bytes in " + path + " on " + (i + 1)
          )
          shifted = true
        }
      }
      if (truncate) writes.push([path, g, null, null])
      if (value.length) writes.push([path, g, 0, value.toString("base64")])
    }
    if (shifted) srclinePages++
    joined.push({ writes })
  }
  const replayed = auxiliary(joined),
    expected = auxiliary(next)
  for (const path of lists)
    replayed.set(path, repairList(auxiliary(old), replayed, path))
  assert.deepEqual([...replayed.keys()].sort(), [...expected.keys()].sort())
  for (const [path, bytes] of expected)
    assert.ok(
      replayed.get(path).equals(bytes),
      "wrong " + path + " for " + edit.i
    )
  return { filesEqual: info.filesEqual, srclinePages, lists: [...lists] }
}
