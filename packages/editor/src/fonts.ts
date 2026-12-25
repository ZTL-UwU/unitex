import "@fontsource-variable/geist-mono/wght.css"
import "@fontsource-variable/geist-mono/wght-italic.css"

/**
 * Geist Mono, under the SIL Open Font License. The browser loads only the
 * parts that a page needs: 23 kB for Latin text, and 26 kB more for italics.
 */
const name = '"Geist Mono Variable"'
export const fontFamily = `${name}, ui-monospace, monospace`

/** Monaco measures the font once, so wait for this first. Never rejects. */
export const fontReady = document.fonts.load(`13px ${name}`).catch(() => {})
