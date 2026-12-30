import type { FileContent, ProjectPath } from "@unitex/project-model"

import type { LoadRequest } from "./ahead-load.ts"
import table from "./ahead.json"
import { texliveVersion } from "./pinned.ts"

/** Characters of a project that are searched. The first pages need no more. */
const searched = 2 ** 18

/** Ends at the next bracket or brace, or a hostile text would take seconds. */
const loading =
  /\\(documentclass|LoadClass|usepackage|RequirePackage|usetikzlibrary|use(?:font)?theme|input|include)\s*(?:\[([^[\]]*)\]\s*)?\{([^{}]+)\}/g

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
    const part = (texts.get(path) ?? "").slice(0, rest)
    rest -= part.length
    const text = part.replace(/(?<!\\)%.*/g, "")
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

/** What this page has loaded, so that opening a project again asks for nothing. */
const loaded = new Set<string>()

/**
 * Says only when this browser has loaded the files that every document needs, so
 * that the next visit need not wait for them. If the browser has dropped them
 * since then, the engine loads them itself. WebKit cannot be asked what is in its
 * cache.
 */
const noteName = "unitex-tex-texlive-start"
const noteLife = 24 * 3600 * 1000

function hasStart(): boolean {
  try {
    const [version, time] = localStorage.getItem(noteName)!.split(" ")
    const age = Date.now() - Number(time)
    return version === texliveVersion && age >= 0 && age < noteLife
  } catch {
    // There is none, or the page may not have any.
    return false
  }
}

function noteStart() {
  try {
    localStorage.setItem(noteName, `${texliveVersion} ${Date.now()}`)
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
  /**
   * To be called when the session is open. Only then does the worker begin on a
   * later visit, which would otherwise take some 50 ms longer.
   */
  opened(): void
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
  const isLater = hasStart()
  const missing = new Set(
    hashes.slice(isLater ? table.always : 0).filter((hash) => !loaded.has(hash))
  )
  const isThere = (count: number) =>
    !hashes.slice(0, count).some((hash) => missing.has(hash))
  const stages: { count: number; end: () => void }[] = []
  const until = (count: number) =>
    new Promise<void>((end) => stages.push({ count, end }))
  const index = until(2)
  const start = until(table.always)
  const endAll = () => stages.forEach(({ end }) => end())
  const endReady = () => {
    for (const { count, end } of stages) if (isThere(count)) end()
  }

  let worker: Worker | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let isOver = missing.size === 0
  const stop = () => {
    isOver = true
    clearTimeout(timer)
    worker?.terminate()
    endAll()
  }
  const begin = () => {
    if (isOver || worker) return
    try {
      worker = newWorker()
    } catch {
      return stop()
    }
    worker.onerror = stop
    worker.onmessage = ({ data: hash }: MessageEvent<string | null>) => {
      if (hash === null) return stop()
      const hadStart = isThere(table.always)
      loaded.add(hash)
      missing.delete(hash)
      if (!hadStart && isThere(table.always)) noteStart()
      endReady()
    }
    timer = setTimeout(endAll, longest)
    const request: LoadRequest = { role: "ahead", url, hashes: [...missing] }
    worker.postMessage(request)
  }
  endReady()
  if (!isLater) begin()
  return { index, start, opened: begin, stop }
}
