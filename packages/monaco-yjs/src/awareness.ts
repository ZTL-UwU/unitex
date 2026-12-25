import { z } from "zod"

/** By number, as in `cursor-colors.ts` in packages/ui. */
export const cursorColors = [1, 2, 3, 4, 5, 6] as const
export type CursorColor = (typeof cursorColors)[number]

const MAX_NAME_LENGTH = 40

/** Two joiners and the emoji selector, which Persian names and emoji need. */
const KEPT = "\u200c\u200d\ufe0f"

/** An empty Braille cell and a musical sign, which count as symbols. */
const BLANK_SYMBOLS = /[\u2800\u{1d159}]/gu

/**
 * Makes a name safe to show on one line. Goes: line breaks, characters that
 * reverse the direction of text, everything else that cannot be seen, and what
 * is too long. If nothing is left, the name is a question mark, because someone
 * without a name must not be there unnoticed.
 */
function cleanName(name: string): string {
  const visible = name
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .replace(
      /[\p{Cc}\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}]/gu,
      (char) => (KEPT.includes(char) ? char : "")
    )
    .replace(BLANK_SYMBOLS, "")
    .trim()
  const short = [...visible].slice(0, MAX_NAME_LENGTH).join("").trim()
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(short) ? short : "?"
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
 * The server sets `user`, whatever a client says about itself. The app sets
 * `file`. The binding sets `selection`, which names the text it is in, so that
 * one awareness serves all files of a project.
 *
 * It comes from other people, so check it before use, on the server too:
 * `parse` returns a cleaned copy. Names are still only text: show them with
 * `textContent` or in JSX, never as HTML or in a stylesheet.
 */
export const awarenessStateSchema = z.object({
  user: z.object({
    /** Of the account. One person can have several windows. */
    id: z.string().max(100),
    // The limit keeps the cleaning cheap.
    name: z.string().max(1000).transform(cleanName),
    color: z.literal(cursorColors),
    /** They may read the project and not change it. */
    isReader: z.boolean(),
  }),
  /** The ID of the file that their window shows. It need not exist. */
  file: z.string().max(100).nullable().catch(null),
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
