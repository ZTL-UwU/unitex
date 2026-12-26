/**
 * What the names of glyphs mean, for copying and searching. Fonts from the time
 * before Unicode say nothing else about their characters.
 *
 * Accented letters and variants are put together from their parts, so the table
 * has only what cannot be derived.
 */
const names = new Map<string, string>()
const add = (list: string) => {
  for (const item of list.trim().split(/\s+/)) {
    // The text can be `=` itself.
    const at = item.indexOf("=")
    for (const name of item.slice(0, at).split(","))
      names.set(name, item.slice(at + 1))
  }
}

names.set("space", " ")
// Goes over the next character.
names.set("negationslash", "\u0338")
add(`
  exclam=! quotedbl=" numbersign=# dollar=$ percent=% ampersand=&
  quotesingle=' parenleft=( parenright=) asterisk=* plus=+ comma=, hyphen=-
  hyphenchar,hyphendbl,hyphendblchar,hyphennobreak,sfthyphen=- period=. slash=/
  colon=: semicolon=; less=< equal== greater=> question=? at=@ bracketleft=[
  backslash=\\ bracketright=] asciicircum=^ underscore=_ braceleft={ bar=|
  braceright=} asciitilde=~ zero=0 one=1 two=2 three=3 four=4 five=5 six=6
  seven=7 eight=8 nine=9
  exclamdown=¡ questiondown=¿ cent=¢ sterling=£ currency=¤ yen=¥ brokenbar=¦
  section=§ copyright,circlecopyrt,varcopyright=© registered,varregistered=®
  ordfeminine=ª ordmasculine=º guillemotleft,guillemetleft=«
  guillemotright,guillemetright=» logicalnot=¬ degree=° plusminus=± mu,mu1=µ
  paragraph,pilcrow=¶ periodcentered,middot=· onequarter=¼ onehalf=½
  threequarters=¾ onethird=⅓ twothirds=⅔ oneeighth=⅛ threeeighths=⅜
  fiveeighths=⅝ seveneighths=⅞ onesuperior=¹ twosuperior=² threesuperior=³
  multiply=× divide=÷ dividemultiply=⋇ quoteleft=‘ quoteright=’
  quotesinglbase=‚ quotereversed=‛ quotedblleft=“ quotedblright=”
  quotedblbase=„ guilsinglleft=‹ guilsinglright=› endash,figuredash=– horizontalbar=―
  emdash,twelveudash,threequartersemdash=— dagger=† daggerdbl=‡ bullet=•
  ellipsis,dotsleader=… perthousand=‰ pertenthousand,permyriad=‱ minute=′
  second=″ fraction=⁄ florin=ƒ Euro,euro=€ trademark=™ servicemark=℠ numero=№
  estimated=℮ interrobang=‽ referencemark=※ visiblespace,visualspace=␣ won=₩
  naira=₦ baht=฿ lira=₤ peso=₱ colonmonetary=₡ dong=₫ cwm,cwmascender=
  AE=Æ ae=æ OE=Œ oe=œ Eth=Ð eth=ð Thorn=Þ thorn=þ Oslash=Ø oslash=ø
  afii10050=Ґ afii10053=Є afii10055=І afii10056=Ї afii10098=ґ afii10101=є
  afii10103=і afii10104=ї afii61352=№ Lslash=Ł lslash=ł Dcroat,Dslash,Dbar=Đ dcroat,dslash,dbar=đ Hbar=Ħ hbar=ħ
  Tbar=Ŧ tbar=ŧ germandbls=ß Germandbls=ẞ SS=SS dotlessi=ı dotlessj=ȷ
  longs,slong=ſ kgreenlandic=ĸ Eng=Ŋ eng=ŋ IJ=Ĳ ij=ĳ Ohorn=Ơ ohorn=ơ Uhorn=Ư
  uhorn=ư napostrophe=ŉ
  grave=\` acute=´ circumflex=ˆ tilde=˜ macron=¯ breve=˘ dotaccent=˙ dieresis=¨
  ring=˚ cedilla=¸ hungarumlaut=˝ ogonek=˛ caron=ˇ
  fi=fi fl=fl ff=ff ffi=ffi ffl=ffl
  hatwide,hatwider,hatwidest=^ tildewide,tildewider,tildewidest=~
  Alpha=Α Beta=Β Gamma=Γ Delta=Δ Epsilon=Ε Zeta=Ζ Eta=Η Theta=Θ Iota=Ι
  Kappa=Κ Lambda=Λ Mu=Μ Nu=Ν Xi=Ξ Omicron=Ο Pi=Π Rho=Ρ Sigma=Σ Tau=Τ
  Upsilon,Upsilon1=Υ Phi=Φ Chi=Χ Psi=Ψ Omega=Ω Digamma=Ϝ
  alpha=α beta=β gamma=γ delta=δ epsilon,epsilon1,epsiloninv=ε zeta=ζ eta=η
  theta=θ theta1=ϑ iota=ι kappa=κ kappa1=ϰ lambda=λ nu=ν xi=ξ omicron=ο pi=π
  pi1,omega1=ϖ rho=ρ rho1=ϱ sigma=σ sigma1,sigmafinal=ς tau=τ upsilon=υ phi=φ
  phi1=ϕ chi=χ psi=ψ omega=ω digamma=ϝ Omegainv,mho=℧
  aleph=ℵ beth=ℶ gimel=ℷ daleth=ℸ weierstrass=℘ lscript,ell=ℓ Rfractur=ℜ
  Ifractur=ℑ planckover2pi,planckover2pi1=ℏ angstrom,Angstrom=Å Finv=Ⅎ Gmir=⅁
  partialdiff=∂ infinity=∞ prime=′ primetriple=‴ nabla,gradient=∇
  universal=∀ existential=∃ notexistential=∄ emptyset,emptyset1,varnothing=∅
  complement=∁ element=∈ notelement=∉ owner,suchthat=∋ minus=− minusplus=∓
  asteriskmath,asteriskcentered=∗ dotmath=⋅ radical=√ proportional=∝ angle=∠
  measuredangle=∡ sphericalangle=∢ logicaland=∧ logicalor=∨ intersection=∩
  union=∪ integral=∫ contintegral,contourintegral=∮ therefore=∴ because=∵ similar=∼
  revsimilar=∽ wreathproduct=≀ similarequal=≃ congruent=≅ approxequal=≈
  approxorequal=≊ equivasymptotic=≍ notequal=≠ equivalence=≡
  lessequal,lessorequalslant=≤ greaterequal,greaterorequalslant=≥
  lessmuch=≪ greatermuch=≫ precedes=≺ follows=≻
  precedesequal,precedesorequal=⪯ followsequal,followsorequal=⪰
  propersubset=⊂ propersuperset=⊃ notsubset=⊄ reflexsubset=⊆ reflexsuperset=⊇
  notsubseteql=⊈ notsuperseteql=⊉ unionmulti=⊎ subsetsqequal=⊑
  supersetsqequal=⊒ intersectionsq=⊓ unionsq=⊔ circleplus=⊕ circleminus=⊖
  circlemultiply=⊗ circledivide=⊘ circledot=⊙ circleasterisk=⊛
  turnstileleft=⊢ turnstileright=⊣ latticetop=⊤ perpendicular=⊥ satisfies=⊨
  forces=⊩ forcesbar=⊪ notturnstile=⊬ notsatisfies=⊭ bowtie=⋈ diamondmath=⋄
  star=⋆ dotplus=∔ between=≬ intercal=⊺ multiopenleft=⋋ multiopenright=⋌
  multicloseleft=⋉ multicloseright=⋊ lessdot=⋖ greaterdot=⋗ notsimilar=≁
  notless=≮ notgreater=≯ notlessequal=≰ notgreaterequal=≱ notprecedes=⊀
  notfollows=⊁ notbar=∤ notparallel=∦ product=∏ coproduct=∐ summation=∑
  arrowleft=← arrowup=↑ arrowright=→ arrowdown=↓ arrowboth=↔ arrowupdn=↕
  arrownorthwest=↖ arrownortheast=↗ arrowsoutheast=↘ arrowsouthwest=↙
  arrowdblleft=⇐ arrowdblup=⇑ arrowdblright=⇒ arrowdbldown=⇓ arrowdblboth=⇔
  arrowbothv=↕ arrowdblbothv=⇕ mapsto=↦ arrowhookleft=↩ arrowhookright=↪
  notarrowleft=↚ notarrowright=↛ notdblarrowleft=⇍ notdblarrowright=⇏
  notarrowboth=↮ notdblarrowboth=⇎ leadsto=⇝
  harpoonleftup=↼ harpoonleftdown=↽ harpoonrightup=⇀ harpoonrightdown=⇁
  floorleft=⌊ floorright=⌋ ceilingleft=⌈ ceilingright=⌉
  angbracketleft,angleleft=⟨ angbracketright,angleright=⟩
  bardbl,parallel,dblverticalbar=∥ dblbracketleft=⟦ dblbracketright=⟧
  slashbig=/ slurbelow,smile=⌣ slurabove,frown=⌢ check,checkmark=✓
  maltesecross=✠ triangle=△ triangleinv=▽ triangleright=▷ triangleleft=◁
  triangleleftequal=⊴ trianglerightequal=⊵ trianglesolid=▲
  triangledownsld=▼ triangleleftsld=◀ trianglerightsld=▶ square=□
  squaresolid,blacksquare,filledbox=■ lozenge=◊ lozengesolid,blacklozenge=⧫
  bigcircle=◯ circle=○ circleR,circledR=® circleS=Ⓢ spade=♠ heart=♥ diamond=♦
  club=♣ flat=♭ natural=♮ sharp=♯ musicalnote=♪
`)

/** Marks that follow the name of a letter, as in `eacute`. */
const accents: Record<string, string> = {
  grave: "\u0300",
  acute: "\u0301",
  circumflex: "\u0302",
  tilde: "\u0303",
  macron: "\u0304",
  breve: "\u0306",
  dotaccent: "\u0307",
  dot: "\u0307",
  dieresis: "\u0308",
  hookabove: "\u0309",
  ring: "\u030a",
  hungarumlaut: "\u030b",
  caron: "\u030c",
  dotbelow: "\u0323",
  commaaccent: "\u0327",
  cedilla: "\u0327",
  ogonek: "\u0328",
}

/** Sizes and shapes of the same character, as in `parenleftbigg`. */
const variants =
  /(?:big|Big|bigg|Bigg|text|display|small|oldstyle|inferior|alt|tp|1|2)$/
/** The first part of a large brace stands for it, and the others for nothing. */
const laterPart = /(?:bt|ex|mid)$/

/**
 * The text of a glyph, from its name. Empty if the name says nothing, such as
 * `g123`, or if the glyph is only a part of something, as of a large brace.
 */
export function textOfName(name: string): string {
  // Letters joined with `_`, then a variant after a `.`: f_f_i.sc
  const [base = ""] = name.split(".", 1)
  if (!base) return ""
  const parts = base.split("_").map(textOfPart)
  return parts.includes("") ? "" : parts.join("")
}

function textOfPart(name: string): string {
  const known = names.get(name)
  if (known !== undefined) return known
  if (/^[A-Za-z]$/.test(name)) return name
  const code =
    /^uni([0-9A-F]{4})+$/.test(name) || /^u[0-9A-F]{4,6}$/.test(name)
      ? name.replace(/^uni|^u/, "")
      : null
  if (code !== null) return textOfCodes(code)

  const cyrillic = /^afii(100\d\d)$/.exec(name)
  if (cyrillic) return textOfCyrillic(Number(cyrillic[1]))
  // A letter with accents. The accents come after it, and the last one last.
  for (const [accent, mark] of Object.entries(accents)) {
    if (!name.endsWith(accent) || name.length === accent.length) continue
    const letter = textOfPart(name.slice(0, -accent.length))
    if (/^\p{L}\p{M}*$/u.test(letter.normalize("NFD"))) {
      const isBelow = accent === "commaaccent" && /[st]/i.test(letter)
      return (letter + (isBelow ? "\u0326" : mark)).normalize("NFC")
    }
  }
  if (laterPart.test(name)) return ""
  const variant = variants.exec(name)
  if (variant && variant.index > 0)
    return textOfPart(name.slice(0, variant.index))
  return ""
}

function textOfCodes(digits: string): string {
  const size = digits.length > 6 ? 4 : digits.length
  const codes = digits.match(new RegExp(`.{${size}}`, "g")) ?? []
  const isText = (code: number) =>
    code >= 0x20 && code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000)
  const numbers = codes.map((code) => parseInt(code, 16))
  return numbers.every(isText) ? String.fromCodePoint(...numbers) : ""
}

/** Adobe numbered the Russian letters, with Ё after Е. */
function textOfCyrillic(number: number): string {
  const [first, lower] = number >= 10065 ? [10065, 32] : [10017, 0]
  const index = number - first
  if (index < 0 || index > 32) return ""
  if (index === 6) return lower ? "ё" : "Ё"
  return String.fromCodePoint(0x410 + lower + index - (index > 6 ? 1 : 0))
}
