import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import {
  buildEnvironment,
  findProgram,
  LanguageServer,
  programFolders,
  realPath,
  type LanguageServerOptions,
} from "@unitex/compiler-node/language-server"
import type { ProjectId } from "@unitex/project-model"
import { z } from "zod"

import type { Output } from "../messages.ts"
import type { TexlabQuestion } from "../texlab.ts"
import { texlabProgram } from "./texlab-download.ts"

export interface Texlab {
  complete(question: TexlabQuestion): Promise<Output<"completeLatex">>
  explain(question: TexlabQuestion): Promise<Output<"explainLatex">>
  /** Ends it, for this project or for any. The next question starts it again. */
  close(project?: ProjectId): void
}

export interface TexlabOptions {
  /** A folder of its own in the app's data. */
  folder: string
  find(): Promise<string | null>
  limits?: LanguageServerOptions["limits"]
}

/**
 * The one we downloaded comes first, because the person asked for it. Leaves out
 * any in `projectFolders`.
 */
export async function findTexlab(
  folder: string,
  projectFolders: readonly string[]
): Promise<{ program: string; origin: "downloaded" | "installed" } | null> {
  const forbidden = await Promise.all(projectFolders.map(realPath))
  const downloaded = await findProgram(texlabProgram(folder), [], forbidden)
  if (downloaded) return { program: downloaded, origin: "downloaded" }
  const folders = await programFolders([], forbidden)
  const installed = await findProgram("texlab", folders, forbidden)
  return installed ? { program: installed, origin: "installed" } : null
}

/**
 * Runs TexLab, for one project at a time.
 *
 * It gets no paths. Each text is a document whose address has no folder, and
 * there is no program in its `PATH`.
 */
export function createTexlab({ folder, find, limits }: TexlabOptions): Texlab {
  let session: {
    project: ProjectId
    server: Promise<LanguageServer | null>
    inTurn: ReturnType<typeof newestInTurn>
    close(): void
  } | null = null

  function open(project: ProjectId): NonNullable<typeof session> {
    let isClosed = false
    let running: LanguageServer | null = null
    const start = async () => {
      const program = await find()
      if (!program) return null
      const cwd = join(folder, "run")
      await mkdir(cwd, { recursive: true, mode: 0o700 })
      if (isClosed) return null
      return (running = startTexlab(program, cwd, limits))
    }
    return {
      project,
      server: start().catch((error: unknown) => {
        console.warn("TexLab could not start:", error)
        return null
      }),
      inTurn: newestInTurn(),
      close() {
        isClosed = true
        void running?.close()
      },
    }
  }

  function close(project = session?.project) {
    if (!session || session.project !== project) return
    session.close()
    session = null
  }

  function ask(
    kind: "completion" | "hover",
    { project, language, text, line, character }: TexlabQuestion
  ): Promise<unknown> {
    if (session?.project !== project) {
      close()
      session = open(project)
    }
    const { server, inTurn } = session!
    return inTurn(kind, async () => {
      const running = await server
      if (!running || !(await running.isReady())) return null
      const uri =
        language === "latex" ? "untitled:main.tex" : "untitled:main.bib"
      running.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: language, version: 1, text },
      })
      const answer = await running.request(`textDocument/${kind}`, {
        textDocument: { uri },
        position: { line, character },
      })
      running.notify("textDocument/didClose", { textDocument: { uri } })
      return answer
    })
  }

  return {
    async complete(question) {
      const answer = completionsSchema.safeParse(
        await ask("completion", question)
      ).data
      const place =
        answer && columnsOf(answer.items[0]?.textEdit.range, question)
      if (!place) return null
      const items = answer.items.map(({ label, detail, documentation }) => ({
        label: label.slice(0, 200),
        detail: detail?.slice(0, 200),
        about: documentation?.value.slice(0, 2000),
      }))
      return { ...place, isIncomplete: answer.isIncomplete, items }
    },
    async explain(question) {
      const answer = hoverSchema.safeParse(await ask("hover", question)).data
      const place = answer && columnsOf(answer.range, question)
      return place
        ? { ...place, text: answer.contents.value.slice(0, 2000) }
        : null
    },
    close,
  }
}

function startTexlab(
  program: string,
  cwd: string,
  limits: LanguageServerOptions["limits"]
): LanguageServer {
  const env = buildEnvironment({
    language: "latex",
    shellEscape: false,
    folders: [join(cwd, "no-programs")],
  })
  // It listens on a socket there, and would take that of another TexLab.
  for (const name of ["TMPDIR", "TEMP", "TMP"]) env[name] = cwd
  return new LanguageServer({
    name: "TexLab",
    command: { program, args: [], cwd, env },
    initializationOptions: { skipDistro: true },
    settings: {
      // It would sleep before it reports problems, and answer nothing meanwhile.
      diagnosticsDelay: 0,
      build: { onSave: false, forwardSearchAfter: false },
      chktex: { onOpenAndSave: false, onEdit: false },
      latexFormatter: "none",
      bibtexFormatter: "none",
    },
    accepts(version) {
      const [major, minor] = version.split(".").map(Number)
      return major === 5 && minor! >= 21
    },
    limits,
  })
}

/**
 * Does one thing at a time. Of those that come meanwhile, only the newest of
 * each kind gets its turn, and the others give null. So nothing piles up behind
 * a slow answer.
 */
function newestInTurn() {
  let isBusy = false
  const waiting = new Map<string, (isNext: boolean) => void>()
  return async <Answer>(
    kind: string,
    work: () => Promise<Answer>
  ): Promise<Answer | null> => {
    if (isBusy) {
      waiting.get(kind)?.(false)
      const isNext = await new Promise<boolean>((resolve) =>
        waiting.set(kind, resolve)
      )
      if (!isNext) return null
    }
    isBusy = true
    try {
      return await work()
    } finally {
      const [next] = waiting
      if (next) {
        waiting.delete(next[0])
        next[1](true)
      } else isBusy = false
    }
  }
}

// ---- What we take from its answers ----

const position = z.object({ line: z.int(), character: z.int().nonnegative() })
const range = z.object({ start: position, end: position })
const markup = z.object({ value: z.string() })
const completionsSchema = z.object({
  isIncomplete: z.boolean(),
  items: z
    .array(
      z.object({
        label: z.string(),
        detail: z.string().optional(),
        documentation: markup.optional(),
        // The same for all of them.
        textEdit: z.object({ range }),
      })
    )
    .max(1000),
})
const hoverSchema = z.object({ contents: markup, range })

/** Null if it is not in the line of the question. */
function columnsOf(
  range: z.output<typeof hoverSchema>["range"] | undefined,
  { line }: TexlabQuestion
): { from: number; to: number } | null {
  if (range?.start.line !== line || range.end.line !== line) return null
  return { from: range.start.character, to: range.end.character }
}
