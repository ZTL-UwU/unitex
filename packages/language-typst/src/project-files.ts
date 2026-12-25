import type { BlobStore, Project, ProjectPath } from "@unitex/project-model"

import { contentOf, type FileResult } from "./file-result.ts"
import { isPicture, isTypst } from "./file-kinds.ts"
import type { LanguageServer } from "./lsp.ts"
import type { Watching } from "./messages.ts"
import { changeBetween, Lines } from "./positions.ts"
import { pathOf, rootPath, uriOf } from "./uris.ts"

/** Not a path that a project can have, because of the colon. */
export const wrapperName = ":main.typ"

/**
 * What Tinymist builds instead of the main file. It has no fonts, and formulas
 * without any stop the build, so labels would be missing. Pictures only take
 * time. What the document itself says about both still counts for completion.
 */
const wrapperOf = (main: ProjectPath | null) =>
  main && isTypst(main)
    ? `#show math.equation: none
#show image: none
#include "${main.replace(/[\\"]/g, "\\$&")}"
`
    : ""

const maxBlobBytes = 32 * 2 ** 20

interface SentText {
  version: number
  lines: Lines
}

/** Keeps a server's files the same as the project's. */
export class ProjectFiles {
  readonly #project: Project
  readonly #blobs: BlobStore
  readonly #server: LanguageServer
  readonly #texts = new Map<string, SentText>()
  /** Binary and missing files that the server uses, with what it has of them. */
  readonly #watched = new Map<ProjectPath, string | null>()

  constructor(project: Project, blobs: BlobStore, server: LanguageServer) {
    this.#project = project
    this.#blobs = blobs
    this.#server = server
  }

  /** Sends everything for the first time. */
  async open(): Promise<void> {
    this.sync()
    await this.#server.request("workspace/executeCommand", {
      command: "tinymist.pinMain",
      arguments: [`${rootPath}/${wrapperName}`],
    })
  }

  /**
   * Sends what has changed. Every change makes the server build once, so this
   * is for when someone needs an answer or has stopped typing.
   *
   * The editor asks about a text that can be newer or, after a wait, older than
   * the project's. `shown` is that text.
   */
  sync(shown?: { path: ProjectPath; text: string }) {
    const { files, main } = this.#project.view
    const texts = new Map<string, string>()
    for (const { id, path, kind } of files) {
      if (kind !== "text") continue
      const text = path === shown?.path ? shown.text : this.#project.textOf(id)
      texts.set(path, text ?? "")
    }
    texts.set(wrapperName, wrapperOf(main?.path ?? null))

    for (const path of [...this.#texts.keys()]) {
      if (!texts.has(path)) this.#close(path)
    }
    for (const [path, text] of texts) this.#setText(path, text)
    for (const [path, has] of this.#watched) {
      if (this.#stateOf(path) !== has) void this.#give(path)
    }
  }

  /** The server says which files it uses. It waits for those it lacks. */
  watch({ inserts, removes }: Watching) {
    for (const uri of removes) {
      const path = pathOf(uri)
      if (path) this.#watched.delete(path)
    }
    for (const uri of inserts) {
      const path = pathOf(uri)
      if (path === null) this.#send(uri, missing)
      else if (!this.#texts.has(path)) void this.#give(path)
    }
  }

  #setText(path: string, text: string) {
    const textDocument = { uri: uriOf(path) }
    const sent = this.#texts.get(path)
    if (!sent) {
      this.#texts.set(path, { version: 1, lines: new Lines(text) })
      const languageId = isTypst(path) ? "typst" : "plaintext"
      this.#server.notify("textDocument/didOpen", {
        textDocument: { ...textDocument, languageId, version: 1, text },
      })
      return
    }
    const { lines } = sent
    const change = changeBetween(lines.text, text)
    if (!change) return
    const version = sent.version + 1
    this.#texts.set(path, { version, lines: new Lines(text) })
    const range = {
      start: lines.positionAt(change.from),
      end: lines.positionAt(change.to),
    }
    this.#server.notify("textDocument/didChange", {
      textDocument: { ...textDocument, version },
      contentChanges: [{ range, text: change.text }],
    })
  }

  #close(path: string) {
    this.#texts.delete(path)
    const textDocument = { uri: uriOf(path) }
    this.#server.notify("textDocument/didClose", { textDocument })
  }

  /** What the server should have: the hash of a binary file, if there is one. */
  #stateOf(path: ProjectPath): string | null {
    const file = this.#project.fileAt(path)
    return file?.kind === "binary" ? file.blob.hash : null
  }

  async #give(path: ProjectPath) {
    const file = this.#project.fileAt(path)
    const state = this.#stateOf(path)
    this.#watched.set(path, state)
    let content: FileResult = missing
    if (file?.kind === "binary") {
      const { hash, size } = file.blob
      if (isPicture(path)) content = contentOf(null)
      else if (size <= maxBlobBytes) {
        const bytes = await this.#blobs.get(hash).catch(() => null)
        if (this.#watched.get(path) !== state) return
        if (bytes) content = contentOf(bytes)
      }
    }
    this.#send(uriOf(path), content)
  }

  #send(uri: string, content: FileResult) {
    const change = { inserts: [{ uri, content }], removes: [], isSync: false }
    // If the server has ended, whoever started it knows.
    this.#server.request("tinymist/fsChange", change).catch(() => {})
  }
}

const missing: FileResult = { type: "err", error: "Not there" }
