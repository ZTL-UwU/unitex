/**
 * Colours of collaborators, by number. The values are in globals.css and
 * differ in light and dark mode, so store and send the number, not a colour.
 */
export const cursorColors = [1, 2, 3, 4, 5, 6] as const
export type CursorColor = (typeof cursorColors)[number]

/** For the cursor and the background of its name label. */
export function cursorColor(color: CursorColor): string {
  return `var(--cursor-${color})`
}

/** For text on `cursorColor`. */
export const cursorForeground = "var(--cursor-foreground)"

/** For selected text. Translucent, so that selections can overlap. */
export function cursorSelection(color: CursorColor): string {
  return `color-mix(in srgb, ${cursorColor(color)} var(--cursor-selection-opacity), transparent)`
}
