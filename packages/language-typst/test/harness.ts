import { readFileSync } from "node:fs"

import type { Completion, TextPlace } from "@unitex/editor/services"
import { createProject, projectPath, type Project } from "@unitex/project-model"
import { createMemoryStorage } from "@unitex/project-model/memory"

import { Engine } from "../src/engine.ts"
import {
  createTypstLanguage,
  type TypstLanguage,
  type TypstLanguageOptions,
} from "../src/typst-language.ts"
import type { BrowserServer, ServerHost } from "../src/worker-client.ts"

const wasm = new URL(
  "../node_modules/tinymist-web/pkg/tinymist_bg.wasm",
  import.meta.url
)
let module: WebAssembly.Module | undefined

export interface Sent {
  method: string
  // What was sent, for tests to look into.
  params: any // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Tinymist in this process, with a list of what it was sent. */
export function localServer(sent: Sent[] = []) {
  return async (host: ServerHost): Promise<BrowserServer> => {
    module ??= await WebAssembly.compile(readFileSync(wasm))
    const engine = new Engine(module, host)
    const pass = (method: string, params: unknown) => {
      sent.push(structuredClone({ method, params }))
    }
    return {
      get memoryBytes() {
        return engine.memoryBytes
      },
      request(method, params) {
        pass(method, params)
        return engine.request(method, params)
      },
      notify(method, params) {
        pass(method, params)
        engine.notify(method, params)
      },
      addPackage: (name, archive) => void engine.addPackage(name, archive),
      close() {},
    }
  }
}

export interface Opened {
  project: Project
  language: TypstLanguage
  sent: Sent[]
}

export async function open(
  files: Record<string, string | Uint8Array>,
  options: Partial<TypstLanguageOptions> & { main?: string } = {}
): Promise<Opened> {
  const { main = "main.typ", ...more } = options
  const { blobs } = createMemoryStorage()
  const list = await Promise.all(
    Object.entries(files).map(async ([path, content]) =>
      typeof content === "string"
        ? { path, text: content }
        : {
            path,
            blob: { hash: await blobs.put(content), size: content.length },
          }
    )
  )
  const created = createProject({
    target: { language: "typst", version: "0.15.1" },
    main,
    files: list,
  })
  if (!created.ok) throw new Error(JSON.stringify(created.problem))
  const { project } = created
  const sent: Sent[] = []
  const startServer = localServer(sent)
  const language = createTypstLanguage({ project, blobs, startServer, ...more })
  language.start()
  return { project, language, sent }
}

/** The text of a file with `|` for the caret. The text goes into the project. */
export function placeIn(
  project: Project,
  marked: string,
  path = "main.typ"
): TextPlace {
  const offset = marked.indexOf("|")
  const text = marked.slice(0, offset) + marked.slice(offset + 1)
  setText(project, path, text)
  const before = marked.slice(0, offset).split("\n")
  const line = before.length
  return {
    path: projectPath(path),
    line,
    column: before.at(-1)!.length + 1,
    lineText: text.split("\n")[line - 1]!,
    text: () => text,
  }
}

export function setText(project: Project, path: string, text: string) {
  const file = project.fileAt(path)
  if (file?.kind !== "text") throw new Error(`No text file ${path}`)
  project.doc.transact(() => {
    file.text.delete(0, file.text.length)
    file.text.insert(0, text)
  })
}

const never = new AbortController().signal

export async function complete(
  { project, language }: Opened,
  marked: string,
  path?: string
) {
  const at = placeIn(project, marked, path)
  const answer = await language.complete!(at, never)
  /** Those that the editor would leave, in its order. */
  const from = answer?.from ?? at.column
  const typed = at.lineText.slice(from - 1, at.column - 1)
  const items = (answer?.items ?? [])
    .filter(({ filter, label }) => matches(filter ?? label, typed))
    .sort((a, b) => order(a).localeCompare(order(b)))
  return {
    items,
    labels: items.map(({ label }) => label),
    find: (label: string) => items.find((item) => item.label === label),
    /** The line after an item is accepted, with its places to fill in. */
    accept(label: string) {
      const item = items.find((item) => item.label === label)
      if (!item) throw new Error(`No ${label} in ${items.length} items`)
      const { insert = label } = item
      const to = answer?.to ?? at.column
      return at.lineText.slice(0, from - 1) + insert + at.lineText.slice(to - 1)
    },
  }
}

const order = ({ sort, label }: Completion) => sort ?? label

/** Each word of a name can be typed, as in the editor, only more strictly. */
const matches = (name: string, typed: string) =>
  name
    .toLowerCase()
    .split(/(?=[ "])/)
    .some((word) => word.trim().startsWith(typed.toLowerCase()))

export async function explain({ project, language }: Opened, marked: string) {
  return language.explain!(placeIn(project, marked), never)
}

export async function describeCall(
  { project, language }: Opened,
  marked: string
) {
  return language.describeCall!(placeIn(project, marked), never)
}
