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
const tuFont = String.raw`TU/[A-Za-z0-9.-]+\(\d+\)/m/n/\d+(?:\.\d+)?`
const math = new RegExp(
  String.raw`^fontspec\.check_ot_script\("${tuFont}","math"\)$`
)

export function fontQuery(code: string, hash: () => string) {
  return (
    test.test(code) ||
    code === "microtype.if_opentype_font() " ||
    spacing.test(code) ||
    math.test(code) ||
    probe.test(code) ||
    packages.queries.includes(hash())
  )
}

export function setsLigature(code: string) {
  return ligature.test(code)
}

// Keep all three writes together, to the same slot. A name cannot
// escape the literal. The separate script assignment limits the scripts.
const locale =
  /^ Babel\.locale_props\[([1-9]\d{0,3})\] = \{\} Babel\.locale_props\[\1\]\.name = '([a-zA-Z]{2,32})' Babel\.locale_props\[\1\]\.vars = \{\} $/
const script =
  /^Babel\.locale_props\[[1-9]\d{0,3}\]\.script = '(?:Latn|Cyrl|Grek)'$/
const language =
  /^token\.set_char\('l@([a-z]{2,32})',polyglossia\.newloader'\1','global'\)$/
const font = String.raw`"(?:l_fontspec_font|${tuFont})"`
const probe = new RegExp(
  String.raw`^fontspec\.check_ot_(?:lang\(${font}|feat\(${font},"smcp"),"(?:[A-Z]{3}|dflt)","(?:latn|grek|cyrl)"\)$`
)

export function languageSetup(code: string) {
  const name = locale.exec(code)?.[2] ?? language.exec(code)?.[1]
  return name === undefined
    ? script.test(code)
    : !/^(arabic|hebrew)$/i.test(name)
}
