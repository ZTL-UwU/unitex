/**
 * What the engine calls things that it draws nearly right, or that no one can
 * see. Everything else is missing from the page. A name that is not known here
 * counts as missing, because text that is gone without a word is worse than a
 * needless hint.
 */
const harmless = [
  // Such as `dvipdfmx:catch_phantom`, in every Beamer document.
  /^dvipdfmx:/,
  // Transparency and unusual colours: drawn, but opaque or black.
  /^pdf-code-(?:extgstate|colorspace|stack-underflow)$/,
  /colou?r-?stack/,
  /^malformed-/,
]

/**
 * Whether some page lacks something that the document has. The engine says so
 * in a message such as `the renderer approximated:
 * incomplete-classic-font-resources (25), pdf:uxobj (8)`. The first one is for
 * characters of a virtual font, which it leaves out.
 */
export const isIncomplete = (messages: readonly string[]): boolean =>
  messages.some((message) => {
    const list = /^the renderer approximated: (.*)$/s.exec(message)?.[1]
    if (list === undefined) return false
    return Array.from(list.matchAll(/(\S+) \(\d+\)/g)).some(
      ([, name]) => !harmless.some((pattern) => pattern.test(name!))
    )
  })
