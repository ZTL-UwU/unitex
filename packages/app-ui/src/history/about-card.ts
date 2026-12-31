import type { Change } from "@unitex/history"

import type { HistoryContextValue } from "./history-context.ts"

/** What a card says. Null for what has no words or may not be seen. */
export function aboutCard(
  changes: readonly Change[],
  /** The name of the other end of a move. */
  otherFile: string | null,
  {
    text,
    names,
    canEdit,
    now,
  }: Pick<HistoryContextValue, "text" | "names" | "canEdit" | "now">
) {
  const authors = [...new Set(changes.flatMap(({ authors }) => authors))]
  const start = Math.min(...changes.map(({ start }) => start))
  const end = Math.max(...changes.map(({ end }) => end))
  const note = text.changeNote(changes[0]!, otherFile !== null)
  return {
    authors,
    who: canEdit && names.isShown ? text.capital(names.say(authors)) : null,
    when: canEdit
      ? text.capital(text.period(new Date(start), new Date(end), now))
      : null,
    // Those who only read see nothing before it.
    note: note && (canEdit ? note : text.capital(note)),
  }
}
