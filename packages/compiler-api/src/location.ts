import { projectPathSchema } from "@unitex/project-model"
import { z } from "zod"

/**
 * Lines and columns count from 1, and columns count UTF-16 code units, as in
 * Monaco. Drivers convert: Typst counts lines from 0, for example.
 */
export const positionSchema = z.int().min(1)

/** A place in the source as the last compile saw it, not as it is now. */
export const sourceLocationSchema = z.object({
  path: projectPathSchema,
  line: positionSchema,
  /** Missing if only the line is known, as with TeX. */
  column: positionSchema.optional(),
})
export type SourceLocation = z.infer<typeof sourceLocationSchema>

/**
 * Pages count from 0. Distances on a page are in big points, 1/72 inch, from
 * its top-left corner. PDF and Typst points are the same size. TeX's own `pt`
 * is slightly smaller.
 */
export const pageLocationSchema = z.object({
  page: z.int().min(0),
  x: z.number(),
  y: z.number(),
})
export type PageLocation = z.infer<typeof pageLocationSchema>

/** `x` and `y` are the top-left corner. A size of 0 marks a point. */
export const pageBoxSchema = pageLocationSchema.extend({
  width: z.number().min(0),
  height: z.number().min(0),
})
export type PageBox = z.infer<typeof pageBoxSchema>

/** Pages `first` to `last`, both included. */
export const pageRangeSchema = z
  .object({ first: z.int().min(0), last: z.int().min(0) })
  .refine(({ first, last }) => first <= last, "first is after last")
export type PageRange = z.infer<typeof pageRangeSchema>
