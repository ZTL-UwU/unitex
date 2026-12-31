import { sha256 } from "../sha256.ts"

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const encode = new TextEncoder()
const space = /[ \t\n\r\f\v]*/y
const number =
  /-?(?:0[xX][\da-fA-F]+(?:\.[\da-fA-F]*)?(?:[pP][+-]?\d+)?|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/y
const quoted =
  /"(?:[^"\\\r\n\0]|\\["'\\abfnrtv0-9\n])*"|'(?:[^'\\\r\n\0]|\\["'\\abfnrtv0-9\n])*'/y
const word = /[A-Za-z_][A-Za-z_0-9]*/y
const reserved = new Set(
  "and break do else elseif end false for function goto if in local nil not or repeat return then true until while".split(
    " "
  )
)

/** A small subset of Lua table constructors emitted by the font loader.
 * Validate the whole chunk, including the field excluded from the digest.
 * Only the top-level serialization clock in a font cache can be ignored. */
export function fontTable(bytes: Uint8Array, cache: boolean): string | false {
  const text = utf8.decode(bytes)
  let at = 0,
    clockStart = -1,
    clockEnd = -1
  function take(pattern: RegExp) {
    pattern.lastIndex = at
    const match = pattern.exec(text)
    if (!match) return
    at = pattern.lastIndex
    return match[0]
  }
  function token(c: string) {
    take(space)
    if (text[at] !== c) return false
    at++
    return true
  }
  function literal() {
    return take(quoted) ?? take(number) ?? take(/(?:true|false|nil)\b/y)
  }
  function table(depth: number): boolean {
    if (depth > 64 || !token("{")) return false
    while (!token("}")) {
      let clock = false
      if (token("[")) {
        take(space)
        const key = literal()
        if (!key || key === "nil" || !token("]") || !token("=")) return false
        clock = key === '"time"' || key === "'time'"
      } else {
        const start = at
        const key = take(word)
        if (key && !reserved.has(key)) {
          if (!token("=")) return false
          clock = key === "time"
        } else at = start
      }
      take(space)
      if (depth === 0 && clock) {
        if (clockStart !== -1) return false
        clockStart = at
        if (!take(/\d{1,12}/y)) return false
        clockEnd = at
      } else if (text[at] === "{") {
        if (!table(depth + 1)) return false
      } else if (!literal()) return false
      if (!token(",") && !token(";")) return token("}")
    }
    return true
  }
  take(space)
  if (take(word) !== "return" || !table(0)) return false
  take(space)
  if (at !== text.length) return false
  return sha256(
    !cache || clockStart < 0
      ? bytes
      : encode.encode(text.slice(0, clockStart) + text.slice(clockEnd))
  )
}
