import packages from "./packages.json" with { type: "json" }

// Microtype emits long strings with no equals signs. Exclude both
// brackets, even singly, so an operand cannot end the literal.
const operand = String.raw`\[\[[^\[\]\r\n\0]*\]\]`
const test = new RegExp(
  String.raw`^microtype\.(?:if_(?:int|dimen)\(${operand}\)|if_str_eq\(${operand},${operand}\))$`
)
const spacing = /^microtype\.add_ls\(\[\[-?\d{1,4}\]\],\[\[\]\]\)$/
const ligature =
  /^microtype\.noligatures\(\[\[[A-Za-z0-9./()-]+ \]\],\[\[(?:\d{1,7}|_all_)\]\]\)$/
const math =
  /^fontspec\.check_ot_script\("TU\/[A-Za-z0-9.-]+\(\d+\)\/m\/n\/\d+(?:\.\d+)?","math"\)$/

export function fontQuery(code: string, hash: () => string) {
  return (
    test.test(code) ||
    code === "microtype.if_opentype_font() " ||
    spacing.test(code) ||
    math.test(code) ||
    packages.queries.includes(hash())
  )
}

export function setsLigature(code: string) {
  return ligature.test(code)
}
