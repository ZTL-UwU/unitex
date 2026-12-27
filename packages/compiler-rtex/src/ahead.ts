import type { FileContent, ProjectPath } from "@unitex/project-model"

import type { LoadRequest } from "./ahead-load.ts"
import table from "./ahead.json"

/** Characters of a project that are searched. The first pages need no more. */
const searched = 2 ** 18

const loading =
  /\\(documentclass|LoadClass|usepackage|RequirePackage|usetikzlibrary|use(?:font)?theme|input|include)\s*(?:\[([^\]]*)\]\s*)?\{([^{}]+)\}/g

/** The name of the file that a command loads. */
const fileNames: Record<string, (name: string) => string> = {
  documentclass: (name) => `${name}.cls`,
  LoadClass: (name) => `${name}.cls`,
  usepackage: (name) => `${name}.sty`,
  RequirePackage: (name) => `${name}.sty`,
  usetikzlibrary: (name) => `tikzlibrary${name}.code.tex`,
  usetheme: (name) => `beamertheme${name}.sty`,
  usefonttheme: (name) => `beamerfonttheme${name}.sty`,
  input: (name) => (name.endsWith(".tex") ? name : `${name}.tex`),
  include: (name) => `${name}.tex`,
}

const listOf = (text = "") => text.split(",").map((part) => part.trim())

const objectsOf = (numbers: string) =>
  numbers.split(" ").map((number) => table.objects[Number(number)]!)
const names = new Map(Object.entries(table.names))
/** Names of commands and such, which are searched in the text. */
const marks = [...names.keys()].filter((name) => /^[\\{$]/.test(name))

/**
 * The hashes of the objects that a project most likely needs, in the order in
 * which the engine reads them. `ahead.json` knows those of common classes and
 * packages. It comes from tooling/texlive/ahead.mjs. What is not in there is
 * loaded when the engine asks for it.
 */
export function objectsAhead(
  files: ReadonlyMap<ProjectPath, FileContent>,
  main: ProjectPath
): string[] {
  const folder = main.slice(0, main.lastIndexOf("/") + 1)
  const texts = new Map<string, string>(
    Array.from(files, ([path, content]) => [
      path,
      content.kind === "text" ? content.text : "",
    ])
  )
  const objects = new Set(table.objects.slice(0, table.always))
  const add = (name: string) => {
    const numbers = names.get(name)
    if (numbers) objectsOf(numbers).forEach((hash) => objects.add(hash))
  }
  const found = new Set<string>()
  let rest = searched
  // Grows while it is read.
  const paths = new Set<string>([main])
  for (const path of paths) {
    if (rest <= 0) break
    const text = (texts.get(path) ?? "")
      .slice(0, rest)
      .replace(/(?<!\\)%.*/g, "")
    rest -= text.length
    for (const [, command, options, list] of text.matchAll(loading)) {
      for (const option of listOf(options)) {
        const [size] = /^\d+(?=pt$)/.exec(option) ?? []
        found.add(size ? `size${size}.clo` : `${option.split("=").at(-1)}.ldf`)
      }
      for (const part of listOf(list)) {
        const name = fileNames[command!]!(part)
        // A file of the project comes before one of TeX Live.
        const own = [folder + name, name].find((path) => texts.has(path))
        if (own) paths.add(own)
        else found.add(name)
      }
    }
    for (const mark of marks) if (text.includes(mark)) found.add(mark)
  }
  found.forEach(add)
  return [...objects]
}

const noteName = "unitex-texlive-ahead"
/** A browser can drop files, so they are looked at again after a day. */
const noteLife = 24 * 3600 * 1000

interface Note {
  /** When the first of them was loaded. */
  since: number
  hashes: string[]
}

/**
 * What this browser has loaded, so that opening a project again costs nothing. If
 * it is wrong, the engine loads the files itself.
 */
function readNote(): Note {
  try {
    const note = JSON.parse(localStorage.getItem(noteName)!) as Note
    const age = Date.now() - note.since
    if (age >= 0 && age < noteLife && Array.isArray(note.hashes)) return note
  } catch {
    // There is none, or the page may not have any.
  }
  return { since: Date.now(), hashes: [] }
}

function addToNote(hashes: readonly string[]) {
  // Another tab may have written it in the meantime.
  const { since, hashes: known } = readNote()
  const all = [...new Set([...known, ...hashes])]
  try {
    localStorage.setItem(noteName, JSON.stringify({ since, hashes: all }))
  } catch {
    // Full, or not allowed.
  }
}

/** The most that an engine waits in ms, on a slow line where bytes still come. */
const longest = 20_000

export interface Ahead {
  /** When the bundle's index is there, or will not be. */
  index: Promise<void>
  /** The same for everything that each engine reads before the document. */
  start: Promise<void>
  /** To be called when the session ends. */
  stop(): void
}

/**
 * Lets a worker put objects into the browser's cache, where the engine's requests
 * find them. Nothing depends on it, because the engine loads what is missing.
 *
 * An engine should wait for `index` and `start`: if it asks for an object that is
 * still on its way, Firefox and WebKit load that a second time.
 */
export function loadAhead(
  newWorker: () => Worker,
  url: string,
  hashes: readonly string[]
): Ahead {
  const known = new Set(readNote().hashes)
  const missing = new Set(hashes.filter((hash) => !known.has(hash)))
  if (missing.size === 0) {
    const now = Promise.resolve()
    return { index: now, start: now, stop() {} }
  }
  const stages: { count: number; end: () => void }[] = []
  const until = (count: number) =>
    new Promise<void>((end) => stages.push({ count, end }))
  const index = until(2)
  const start = until(table.always)
  const endAll = () => stages.forEach(({ end }) => end())
  const endReady = () => {
    for (const { count, end } of stages) {
      if (!hashes.slice(0, count).some((hash) => missing.has(hash))) end()
    }
  }
  const timer = setTimeout(endAll, longest)
  const worker = newWorker()
  const loaded: string[] = []
  const stop = () => {
    if (loaded.length > 0) addToNote(loaded.splice(0))
    clearTimeout(timer)
    worker.terminate()
    endAll()
  }
  worker.onerror = stop
  worker.onmessage = ({ data: hash }: MessageEvent<string | null>) => {
    if (hash === null) return stop()
    loaded.push(hash)
    missing.delete(hash)
    endReady()
  }
  endReady()
  const request: LoadRequest = { role: "ahead", url, hashes: [...missing] }
  worker.postMessage(request)
  return { index, start, stop }
}
