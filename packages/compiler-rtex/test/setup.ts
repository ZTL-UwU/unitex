import type {
  BuildOptions,
  CompileEvent,
  CompileRequest,
  Preview,
  Session,
} from "@unitex/compiler-api"
import { readDisplayList } from "@unitex/compiler-api/display-list"
import {
  projectPath,
  type ContentHash,
  type FileChange,
  type FileContent,
  type ProjectSnapshot,
} from "@unitex/project-model"

import { createRtexDriver } from "../src/index.ts"

export type DrawnPages = Extract<Preview, { kind: "drawn-pages" }>

/** The characters of a part, which is enough to find words in these fonts. */
export const lettersOf = (page: DrawnPages["pages"][number]) =>
  page.parts
    .map(({ list, rows, hidden }) => {
      const { lines } = readDisplayList(list)
      const shown = rows
        ? rows.map(({ line }) => lines[line]!)
        : lines.filter((_, i) => !hidden.includes(i))
      return shown
        .flatMap(({ items }) => items)
        .flatMap((item) => (item.type === "glyphs" ? [item.glyphs] : []))
        .map((glyphs) =>
          String.fromCodePoint(...glyphs.filter((_, i) => i % 4 === 0))
        )
        .join("")
    })
    .join("|")

export const createDriver = () =>
  createRtexDriver({ texliveUrl: "/api/v1/texlive/" })

export const text = (text: string): FileContent => ({ kind: "text", text })
export const binary = (bytes: Uint8Array<ArrayBuffer>): FileContent => ({
  kind: "binary",
  bytes,
  // Nothing here checks it.
  hash: String(bytes.length) as ContentHash,
})

type Files = Record<string, string | FileContent>
const contentOf = (content: string | FileContent) =>
  typeof content === "string" ? text(content) : content

export const write = (files: Files): FileChange[] =>
  Object.entries(files).map(([path, content]) => ({
    type: "write",
    path: projectPath(path),
    content: contentOf(content),
  }))

export const projectOf = (
  files: Files,
  main = "main.tex"
): ProjectSnapshot => ({
  requirement: {
    language: "latex",
    engine: "lualatex",
    texlive: "2026",
    main: projectPath(main),
  },
  files: Object.entries(files).map(([path, content]) => ({
    path: projectPath(path),
    content: contentOf(content),
  })),
})

/** What a compile led to. */
export interface Outcome {
  events: CompileEvent[]
  last: CompileEvent
  previews: DrawnPages[]
  /** Messages with the file and line, the way a user reads them. */
  messages: string[]
}

/** A session that is used like in the app. */
export class Workbench {
  readonly session: Session
  #revision = 0

  private constructor(session: Session) {
    this.session = session
  }

  static async open(
    files: Files,
    { main, ...options }: Partial<BuildOptions> & { main?: string } = {}
  ) {
    return new Workbench(
      await createDriver().open(projectOf(files, main), {
        shellEscape: false,
        clean: true,
        timeoutMs: 60_000,
        ...options,
      })
    )
  }

  /** Writes files, or deletes those that are null, and compiles. */
  async compile(
    files: Record<string, string | FileContent | null> = {},
    request: Partial<CompileRequest> = {}
  ): Promise<Outcome> {
    const changes = Object.entries(files).flatMap(([path, content]) =>
      content === null
        ? [{ type: "delete" as const, path: projectPath(path) }]
        : write({ [path]: content })
    )
    if (changes.length > 0) this.session.update(changes)
    const events: CompileEvent[] = []
    const revision = this.#revision++
    for await (const event of this.session.compile({ revision, ...request })) {
      events.push(event)
    }
    const lists = events.flatMap((event) =>
      event.type === "diagnostics" ? [event.items] : []
    )
    return {
      events,
      last: events.at(-1)!,
      previews: events.flatMap((event) =>
        event.type === "preview" ? [event.output as DrawnPages] : []
      ),
      messages: (lists.at(-1) ?? []).map(({ file, range, message }) => {
        const place =
          file?.in === "project" ? `${file.path}:${range?.line ?? ""} ` : ""
        return place + message
      }),
    }
  }
}

export const article = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`
