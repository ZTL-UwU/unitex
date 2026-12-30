import type { KeyboardEvent } from "react"

/**
 * Moves focus between the enabled `[data-row]` elements in a list with the arrow keys,
 * Home and End. Returns whether it used the key.
 */
export function moveRowFocus(event: KeyboardEvent<HTMLElement>): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false
  const rows = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      "[data-row]:not(:disabled)"
    ),
  ]
  const current = rows.indexOf(document.activeElement as HTMLElement)
  const next = {
    ArrowDown: current + 1,
    ArrowUp: current - 1,
    Home: 0,
    End: rows.length - 1,
  }[event.key]
  if (next === undefined) return false
  event.preventDefault()
  rows[next]?.focus()
  return true
}
