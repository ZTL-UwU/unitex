import { z } from "zod"

import { projectPathSchema } from "./path.ts"

export const latexEngineSchema = z.enum(["pdflatex", "xelatex", "lualatex"])
export type LatexEngine = z.infer<typeof latexEngineSchema>

/** A TeX Live release, by year: `2026`. */
export const texliveSchema = z.string().regex(/^20\d\d$/, "Not a TeX Live year")

/** A full Typst version: `0.14.2` or `0.15.0-rc1`. */
export const typstVersionSchema = z
  .string()
  .regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9a-z.]{1,20})?$/, "Not a version")

const latexTarget = {
  language: z.literal("latex"),
  engine: latexEngineSchema,
  texlive: texliveSchema,
}
const typstTarget = {
  language: z.literal("typst"),
  version: typstVersionSchema,
}

/**
 * What a document is written for.
 *
 * It is synced, so it can only name well-known engines and versions. It has no
 * room for a command, a toolchain ID or an option, and unknown keys are
 * refused. Which program provides an engine is each machine's own choice.
 */
export const targetSchema = z.discriminatedUnion("language", [
  z.strictObject(latexTarget),
  z.strictObject(typstTarget),
])
export type Target = z.infer<typeof targetSchema>

/** What a project needs to build: a target and the main file. */
export const requirementSchema = z.discriminatedUnion("language", [
  z.strictObject({ ...latexTarget, main: projectPathSchema }),
  z.strictObject({ ...typstTarget, main: projectPathSchema }),
])
export type Requirement = z.infer<typeof requirementSchema>
