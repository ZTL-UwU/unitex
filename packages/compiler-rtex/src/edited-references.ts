/** Commands for BibTeX and MakeIndex, without their arguments. */
const commands =
  /\\(?:[A-Za-z]*(?:[Cc]ite|index)[A-Za-z]*|bibliography[A-Za-z]*|addbibresource)\*?/g

const [backslash, open, close, openOption, closeOption] = [92, 123, 125, 91, 93]
const isSpace = (code: number) => code === 32 || (code >= 9 && code <= 13)

/**
 * The end of a group that starts at `at`. If nothing closes it, that is the end of
 * the text, as for TeX. So nothing is read twice, however the text looks.
 */
function groupEnd(text: string, at: number) {
  const isOption = text.charCodeAt(at) === openOption
  let depth = 0
  for (let i = at + 1; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code === backslash) i++
    else if (code === open) depth++
    else if (code === closeOption && isOption && depth === 0) return i + 1
    else if (code === close && depth-- === 0) return isOption ? i : i + 1
  }
  return text.length
}

/** The next command with all of its arguments, as in `\cites[1]{a}[2]{b}`. */
function next(text: string, from: number) {
  commands.lastIndex = from
  const found = commands.exec(text)
  if (!found) return null
  let end = commands.lastIndex
  let hasArgument = false
  for (;;) {
    let at = end
    // After the first argument, it may be the text that goes on.
    while (!hasArgument && isSpace(text.charCodeAt(at))) at++
    const code = text.charCodeAt(at)
    if (code !== open && code !== openOption) break
    hasArgument ||= code === open
    end = groupEnd(text, at)
  }
  return { command: text.slice(found.index, end), end }
}

function isSameReferences(before: string, after: string) {
  for (let [a, b] = [0, 0]; ;) {
    const [old, now] = [next(before, a), next(after, b)]
    if (old?.command !== now?.command) return false
    if (!old || !now) return true
    ;[a, b] = [old.end, now.end]
  }
}

/** How far two texts are the same, up to `most`. By blocks, which is faster. */
function common(most: number, isSame: (at: number, length: number) => boolean) {
  let at = 0
  for (const step of [4096, 64, 1])
    while (at + step <= most && isSame(at, step)) at += step
  return at
}

/**
 * Whether an edit changes a citation, an index entry or a bibliography. The core
 * typesets it on its own like any other text, and no full run would follow.
 */
export function hasNewReferences(before: string, after: string): boolean {
  // Only the paragraphs around the edit, so that typing stays fast.
  const part = (text: string, at: number, length: number) =>
    text.slice(at, at + length)
  const most = Math.min(before.length, after.length)
  const start = common(
    most,
    (at, length) => part(before, at, length) === part(after, at, length)
  )
  const end = common(most - start, (at, length) => {
    const back = at + length
    return (
      part(before, before.length - back, length) ===
      part(after, after.length - back, length)
    )
  })
  // Both texts have all of what comes before `start`.
  const from = Math.max(0, before.lastIndexOf("\n\n", start - 2))
  const cut = (text: string) => {
    const to = text.indexOf("\n\n", text.length - end)
    return text.slice(from, to < 0 ? undefined : to)
  }
  return !isSameReferences(cut(before), cut(after))
}
