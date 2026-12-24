import { z } from "zod"

/** By number, as in `cursor-colors.ts` in packages/ui. */
export type CursorColor = 1 | 2 | 3 | 4 | 5 | 6

const MAX_NAME_LENGTH = 40

/** Two joiners and the emoji selector, which Persian names and emoji need. */
const KEPT = "\u200c\u200d\ufe0f"

/**
 * Makes a name safe to show on one line. Goes: line breaks, characters that
 * reverse the direction of text, everything else that cannot be seen, and what
 * is too long.
 */
function cleanName(name: string): string {
  const visible = name
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .replace(
      /[\p{Cc}\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}]/gu,
      (char) => (KEPT.includes(char) ? char : "")
    )
    .trim()
  return [...visible].slice(0, MAX_NAME_LENGTH).join("").trim()
}

const count = z.int().nonnegative()
const id = z.object({ client: count, clock: count })

/** A Yjs relative position, as `Y.relativePositionToJSON` returns it. */
const position = z.object({
  type: id.optional(),
  tname: z.string().max(200).optional(),
  item: id.optional(),
  assoc: z.int().optional(),
})
export type SelectionPosition = z.infer<typeof position>

/**
 * What each person shares with the others besides the text. It is not stored.
 *
 * The app sets `user`. The binding sets `selection`, which names the text it is
 * in, so that one awareness serves all files of a project.
 *
 * It comes from other people, so check it before use, on the server too:
 * `parse` returns a cleaned copy. Names are still only text: show them with
 * `textContent` or in JSX, never as HTML or in a stylesheet.
 */
export const awarenessStateSchema = z.object({
  user: z.object({
    // The first limit keeps the cleaning cheap.
    name: z
      .string()
      .max(1000)
      .transform(cleanName)
      // Not just any symbol, because some of those are blank.
      .refine((name) => /[\p{L}\p{N}\p{Emoji}]/u.test(name)),
    color: z.literal([1, 2, 3, 4, 5, 6]),
  }),
  /** Not in any text if null. `head` is the end that moves. */
  selection: z
    .object({ anchor: position, head: position })
    .nullable()
    .catch(null),
})
export type AwarenessState = z.infer<typeof awarenessStateSchema>

/** Checks one state from `awareness.getStates()`. Returns null if it is bad. */
export function parseAwarenessState(state: unknown): AwarenessState | null {
  return awarenessStateSchema.safeParse(state).data ?? null
}
