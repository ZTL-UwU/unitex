import "@fontsource-variable/jetbrains-mono/wght.css"
import "@fontsource-variable/jetbrains-mono/wght-italic.css"

/**
 * JetBrains Mono, under the SIL Open Font License. The browser loads only the
 * parts that a page needs: 40 kB for Latin text, and again for italics.
 */
const name = '"JetBrains Mono Variable"'
export const fontFamily = `${name}, ui-monospace, monospace`

/** Monaco measures the font once, so wait for this first. Never rejects. */
export const fontReady = document.fonts.load(`13px ${name}`).catch(() => {})
