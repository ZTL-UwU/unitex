/** What stands for the placeholders of a manifest. */
export interface Values {
  /** Each becomes part of one argument. */
  texts: Readonly<Record<string, string>>
  /** Each stands alone and becomes any number of arguments. */
  lists: Readonly<Record<string, readonly string[]>>
}

/** A project's file name would have become an option of the compiler. */
export class LooksLikeOption extends Error {
  override readonly name = "LooksLikeOption"
}

/** Replaces each placeholder once, so names that contain one stay as they are. */
export function fillArguments(
  parts: readonly string[],
  { texts, lists }: Values
): string[] {
  return parts.flatMap((part) => {
    const list = /^\{(\w+)\}$/.exec(part)?.[1]
    if (list !== undefined && Object.hasOwn(lists, list)) return lists[list]!
    const argument = fillText(part, texts)
    if (argument.startsWith("-") && !part.startsWith("-")) {
      throw new LooksLikeOption(argument)
    }
    return argument
  })
}

export const fillText = (text: string, texts: Values["texts"]) =>
  text.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.hasOwn(texts, name) ? texts[name]! : placeholder
  )
