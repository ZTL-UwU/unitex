import { gatherParts, type TimedUpdate } from "@unitex/project-model"

import { ana, ben, chi, DAY, Desk, MINUTE } from "./helpers.ts"

const syllables = "sal ta mi ver no ri de lo pu en".split(" ")
/** Few words are frequent and many are rare, as in any language. */
const wordOf = (rank: number) =>
  String(rank).replace(/\d/g, (digit) => syllables[Number(digit)]!)

/**
 * The history of a book of 1.5 MB in 40 files. Three people work on it for a
 * year, four times a day: each time some of them write a paragraph, a few words
 * at once, and change words near it.
 */
export function writeBook() {
  let seed = 7
  const below = (end: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
    return (seed >> 8) % end
  }
  const some = (count: number) =>
    Array.from({ length: count }, () =>
      wordOf(below(1 + below(1 + below(9999))))
    ).join(" ")
  const chapter = (i: number) => {
    const lines = [`\\chapter{Part ${i}}`]
    for (let size = 0; size < 23_000; size += lines.at(-1)!.length + 1) {
      if (lines.length % 60 === 0) lines.push(`\\section{About ${size}}`)
      lines.push(lines.length % 6 === 0 ? "" : `${some(6 + below(10))}.`)
    }
    return lines.join("\n")
  }
  const names = Array.from({ length: 39 }, (_, i) => `part${i}`)
  const desk = new Desk([
    { path: "main.tex", text: names.map((n) => `\\input{${n}}`).join("\n") },
    ...names.map((n, i) => ({ path: `${n}.tex`, text: chapter(i) })),
  ])

  const updates: TimedUpdate[] = [...desk.updates]
  const project = desk.at(ana)
  // Its view of all texts would take most of the time here.
  project.close()
  const texts = project.view.files.flatMap((file) =>
    file.kind === "text" && file.path !== "main.tex" ? [file.text] : []
  )
  const contents = texts.map((text) => text.toString())
  let user = ana
  project.doc.on("update", (update: Uint8Array) => {
    updates.push({ seq: updates.length + 1, at: desk.now, user, update })
  })
  for (let sitting = 0; sitting < 4 * 365; sitting++) {
    desk.wait(DAY / 4)
    for (const person of [ana, ben, chi]) {
      if (below(2)) continue
      // Whoever opens the project anew is another client for Yjs.
      user = person
      project.doc.clientID = 1000 + updates.length
      const index = below(texts.length)
      const text = texts[index]!
      const replace = (at: number, length: number, wanted: string) => {
        const old = contents[index]!
        contents[index] = old.slice(0, at) + wanted + old.slice(at + length)
        project.doc.transact(() => {
          if (length > 0) text.delete(at, length)
          text.insert(at, wanted)
        })
      }
      let place = contents[index]!.indexOf("\n", below(text.length)) + 1
      const start = place
      // In a few transactions, because each takes Yjs time for every client.
      for (let i = 0; i < 25; i += 5) {
        desk.wait(below(2 * MINUTE))
        const more = `${some(15)}${i % 10 === 0 ? ".\n" : " "}`
        replace(place, 0, more)
        place += more.length
      }
      for (let k = 0; k < 2; k++) {
        desk.wait(below(4 * MINUTE))
        project.doc.transact(() => {
          for (let i = 0; i < 4; i++) {
            const near = Math.max(0, start - 1000 + below(2500))
            const all = contents[index]!
            const at = all.indexOf(" ", near) + 1
            const end = all.indexOf(" ", at)
            if (at === 0 || end < 0) continue
            // Sometimes whole sentences go.
            const length = i === 0 ? Math.min(all.length - at, 150) : end - at
            replace(at, length, some(1))
          }
        })
      }
    }
  }
  const size = texts.reduce((sum, { length }) => sum + length, 0)
  return { parts: gatherParts(updates), size, updates: updates.length }
}
