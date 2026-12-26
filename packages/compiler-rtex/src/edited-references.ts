/** Commands for BibTeX and MakeIndex with their arguments. */
const commands =
  /\\(?:[A-Za-z]*(?:[Cc]ite|index)[A-Za-z]*|bibliography(?:style)?|addbibresource)\*?(?:\s*\[[^\]]{0,500}\])*(?:\s*\{(?:[^{}]|\{[^{}]{0,200}\}){0,1000}\})?/g

const find = (text: string) => text.match(commands)?.join("\n")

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
  const from = Math.max(0, before.lastIndexOf("\n\n", start))
  const cut = (text: string) => {
    const to = text.indexOf("\n\n", text.length - end)
    return text.slice(from, to < 0 ? undefined : to)
  }
  return find(cut(before)) !== find(cut(after))
}
