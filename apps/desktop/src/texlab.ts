import { projectIdSchema } from "@unitex/project-model"
import { z } from "zod"

/** The messages about TexLab, which `messages.ts` includes. */

/** In UTF-16 units. TexLab reads the whole text again for each question. */
export const maxTexlabText = 2_000_000

const count = z.int().nonnegative().max(maxTexlabText)

/** About one place in one text. TexLab sees nothing else of the project. */
const question = z.strictObject({
  project: projectIdSchema,
  language: z.enum(["latex", "bibtex"]),
  text: z.string().max(maxTexlabText),
  /** Both from 0, in UTF-16 units. */
  line: count,
  character: count,
})
export type TexlabQuestion = z.output<typeof question>

const answered = z.object({ from: count, to: count })
const completions = answered.extend({
  isIncomplete: z.boolean(),
  items: z.array(
    z.object({
      label: z.string(),
      detail: z.string().optional(),
      about: z.string().optional(),
    })
  ),
})
const explanation = answered.extend({ text: z.string() })

export const texlabRequests = {
  /** Null if there is no TexLab, or no answer. */
  completeLatex: { input: question, output: completions.nullable() },
  explainLatex: { input: question, output: explanation.nullable() },
  /** The project is closed, and its TexLab ends. */
  closeLatex: { input: projectIdSchema, output: z.undefined() },
  /** `unsupported` if there is none to download for this computer. */
  findTexlab: {
    input: z.undefined(),
    output: z.enum(["downloaded", "installed", "missing", "unsupported"]),
  },
  /** Only when the person asks for it: see Licensing in the architecture. */
  downloadTexlab: {
    input: z.undefined(),
    output: z.enum(["done", "cancelled", "offline", "damaged", "failed"]),
  },
  cancelTexlabDownload: { input: z.undefined(), output: z.undefined() },
}
