import { projectPathSchema } from "@unitex/project-model"
import { z } from "zod"

import { positionSchema } from "./location.ts"

/** Something to install. The name is the one its own tools use. */
export const missingItemSchema = z.object({
  /** `package` is a LaTeX or Typst package, or any other file of TeX Live. */
  kind: z.enum(["toolchain", "package", "font"]),
  name: z.string().min(1),
})
export type MissingItem = z.infer<typeof missingItemSchema>

/**
 * The file a diagnostic is about.
 *
 * Compilers name files relative to the main file, or by an absolute path in a
 * sandbox, or name files that are not ours. The driver sorts this out, because
 * only it knows where it put the project:
 *
 * - `project`: the path matches a file of the compiled snapshot.
 * - `toolchain`: any other file, such as a package inside TeX Live. `name` is
 *   only for showing, like `article.cls` or `@preview/cetz:0.3.0/src/lib.typ`.
 *   It contains no folder of the machine or sandbox it was built on.
 */
export const diagnosticFileSchema = z.discriminatedUnion("in", [
  z.object({ in: z.literal("project"), path: projectPathSchema }),
  z.object({ in: z.literal("toolchain"), name: z.string().min(1) }),
])
export type DiagnosticFile = z.infer<typeof diagnosticFileSchema>

/** Counted as in `SourceLocation`. The end is just after the last character. */
export const diagnosticRangeSchema = z.object({
  line: positionSchema,
  column: positionSchema.optional(),
  endLine: positionSchema.optional(),
  endColumn: positionSchema.optional(),
})
export type DiagnosticRange = z.infer<typeof diagnosticRangeSchema>

export const diagnosticSchema = z.object({
  severity: z.enum(["error", "warning", "info"]),
  /** What the compiler said, as plain text. It can quote the document. */
  message: z.string(),
  /** Null if the compiler named no file. */
  file: diagnosticFileSchema.nullable(),
  /** Null if unknown, and always null without a file. */
  range: diagnosticRangeSchema.nullable(),
  /** The compiler's own advice, such as TeX's help text or Typst's hints. */
  hints: z.array(z.string()),
  /** Set if installing something would fix this. */
  missing: missingItemSchema.optional(),
})
export type Diagnostic = z.infer<typeof diagnosticSchema>
