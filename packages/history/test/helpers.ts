import {
  DOCUMENT_SCHEMA_VERSION,
  gatherParts,
  openStoredProject,
  type FileId,
  type NewFile,
  Project,
  type TimedUpdate,
} from "@unitex/project-model"
import * as Y from "yjs"

import {
  openHistory,
  type Change,
  type Comparison,
  type DiffRow,
  type ProjectHistory,
} from "../src/index.ts"

export const ana = "00000000-0000-4000-8000-00000000000a"
export const ben = "00000000-0000-4000-8000-00000000000b"
export const chi = "00000000-0000-4000-8000-00000000000c"

export const MINUTE = 60_000
export const DAY = 24 * 60 * MINUTE

export const latex = {
  language: "latex",
  engine: "pdflatex",
  texlive: "2026",
} as const

/** A project of several people, and everything that a server would store. */
export class Desk {
  readonly updates: TimedUpdate[] = []
  /** What the server has. */
  readonly doc = new Y.Doc()
  now = 1_000_000_000_000
  private readonly people = new Map<string, Project>()

  constructor(files: NewFile[], user = ana) {
    const doc = new Y.Doc()
    doc.clientID = 1
    doc.getMap("meta").set("schemaVersion", DOCUMENT_SCHEMA_VERSION)
    const project = new Project(doc)
    project.setTarget(latex)
    project.addFiles(files)
    project.setMain(idOf(project, "main.tex"))
    this.store(Y.encodeStateAsUpdate(doc), user)
  }

  get seq(): number {
    return this.updates.length
  }

  private store(update: Uint8Array, user: string): void {
    const seq = this.updates.length + 1
    this.updates.push({ seq, at: this.now, user, update })
    Y.applyUpdate(this.doc, update)
  }

  /** For someone who has the project as it is, and never sends anything. */
  copy(): Project {
    const opened = openStoredProject([Y.encodeStateAsUpdate(this.doc)])
    if (!opened.ok) throw new Error(opened.problem.type)
    opened.project.doc.clientID = 9
    return opened.project
  }

  /** The project as this person has it, which can be behind. */
  at(user: string): Project {
    let project = this.people.get(user)
    if (!project) {
      project = this.copy()
      // Yjs orders what happens at once by these, so a test can be repeated.
      project.doc.clientID = 2 + this.people.size
      this.people.set(user, project)
    }
    return project
  }

  /** Brings a person up to date. */
  receive(user: string): Project {
    const project = this.at(user)
    Y.applyUpdate(project.doc, Y.encodeStateAsUpdate(this.doc))
    return project
  }

  /** Sends all that this person did since the last time, as one update. */
  send(user: string): number {
    const { doc } = this.at(user)
    const vector = Y.encodeStateVector(this.doc)
    this.store(Y.encodeStateAsUpdate(doc, vector), user)
    return this.seq
  }

  /** Someone does something and is online. Every step is an update. */
  do(user: string, change: (project: Project) => void): number {
    const project = this.receive(user)
    const store = (update: Uint8Array) => this.store(update, user)
    project.doc.on("update", store)
    change(project)
    project.doc.off("update", store)
    return this.seq
  }

  /** Replaces the first `old` in a file. */
  write(user: string, path: string, old: string, wanted: string): number {
    return this.do(user, (project) => replace(project, path, old, wanted))
  }

  wait(time: number): void {
    this.now += time
  }

  parts(stops?: Iterable<number>) {
    return gatherParts(this.updates, stops)
  }

  open(stops?: Iterable<number>): ProjectHistory {
    return openHistory(this.parts(stops))
  }
}

export function replace(
  project: Project,
  path: string,
  old: string,
  wanted: string
): void {
  const file = project.fileAt(path)
  if (file?.kind !== "text") throw new Error(`No ${path}`)
  const at = project.textOf(file.id)!.indexOf(old)
  if (at < 0) throw new Error(`No ${old} in ${path}`)
  // As typed: what stays is not typed again.
  let start = 0
  while (start < old.length && old[start] === wanted[start]) start++
  project.doc.transact(() => {
    if (start < old.length) file.text.delete(at + start, old.length - start)
    if (start < wanted.length) file.text.insert(at + start, wanted.slice(start))
  })
}

export function idOf(project: Project, path: string): FileId {
  const file = project.fileAt(path)
  if (!file) throw new Error(`No ${path}`)
  return file.id
}

/** Paths, contents and the main file. */
export function stateOf(project: Project) {
  const { files, main, target } = project.view
  return {
    main: main?.path,
    target,
    files: Object.fromEntries(
      files.map((file) => [
        file.path,
        {
          id: file.id,
          content: file.kind === "text" ? project.textOf(file.id) : file.blob,
        },
      ])
    ),
  }
}

export const changesOf = ({ files }: Comparison): Change[] =>
  files.flatMap(({ changes }) => changes)

/** `- removed`, `+ added`, `~ a [-b-] {+c+}` and `= reflowed`. */
export function show(rows: readonly DiffRow[] | null): string[] {
  const signs = {
    same: " ",
    removed: "-",
    added: "+",
    mixed: "~",
    reflowed: "=",
  }
  return (rows ?? []).map(({ kind, pieces }) => {
    const text = pieces.map(({ text, state }) =>
      kind !== "mixed" || state === "same"
        ? text
        : state === "added"
          ? `{+${text}+}`
          : `[-${text}-]`
    )
    return `${signs[kind]} ${text.join("")}`.trimEnd()
  })
}
