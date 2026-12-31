import { sha256 } from "../sha256.ts"
import review from "./cjk.json" with { type: "json" }

const root = "/texmf-dist/tex/luatex/luatexja/"
const observe = 'package.loaded["unitex.observe"]'
type Hook = [number, string]
const touch = (name: string, ...lines: number[]): Hook[] =>
  lines.map((line) => [line, name + "()"])

// The immediately preceding file in each pair loads synchronously as
// part of LuaTeX-ja initialization. Only replace the next load, never
// files while the document is being read.
const hooks: Record<string, [keyof typeof review.original, Hook[]]> = {
  "ltj-charrange.lua": [
    "ltj-stack.lua",
    [
      [
        30,
        'local stackWrite=package.loaded["unitex.stack"]("parameters",charprop_stack_table)',
      ],
      [44, "stackWrite(i)"],
      [58, "stackWrite(i,m,luatexja.isglobal=='global')"],
      [98, "stackWrite(i,m,luatexja.isglobal=='global')"],
    ],
  ],
  "ltj-stack.lua": [
    "ltj-direction-20251230.lua",
    [
      [
        68,
        `local dirWrite=${observe}("direction",function() return {assert(page_direction==4),luatexja.global_temp,luatexja.hbadness_temp,luatexja.vbadness_temp} end)`,
      ],
      ...touch("dirWrite", 85, 198),
      [
        552,
        `local copyWrite=${observe}("copy",function() assert(not dir_backup) return {} end)`,
      ],
      ...touch("copyWrite", 553, 587, 626),
      [
        1025,
        `local splitWrite=${observe}("split",function() assert(not split_dir_head and not split_dir_whatsit) return {} end)`,
      ],
      ...touch("splitWrite", 1028, 1057, 1069),
    ],
  ],
  "ltj-inputbuf.lua": [
    "ltj-pretreat.lua",
    [
      [141, 'local vertical=package.loaded["unitex.unsupported"]'],
      [163, "vertical()"],
      [173, "if ltjs.list_dir and ltjs.list_dir~=4 then vertical() end"],
    ],
  ],
  "ltj-lineskip.lua": [
    "ltj-jfont-20251230.lua",
    [
      [
        48,
        `local sizes,fonts={},{} local fontWrite=${observe}("metrics",function() return {sizes,fonts,jfm_dir,is_def_jfont,jfm_name,jfm_spec,jfm_var,jfm_ksp,jfm_pci,vert_activated,auto_enable_vrt2} end)`,
      ],
      [243, "sizes[size_cache_num]={j,sz} fontWrite()"],
      [
        341,
        "fonts[fn]={j,f.size,jfm_var,jfm_ksp,jfm_pci,vert_activated} fontWrite()",
      ],
      [499, "fonts[j]={i,size} fontWrite()"],
      ...touch("fontWrite", 302, 312, 438, 479, 492),
      [
        511,
        `local encWrite=${observe}("encodings",function() return {fenc_list,kyenc_list,ktenc_list} end)`,
      ],
      [
        514,
        "for _,key in ipairs({'add_fenc_list','add_kyenc_list','add_ktenc_list'}) do local add=luatexja.jfont[key] luatexja.jfont[key]=function() add() encWrite() end end",
      ],
      [
        527,
        `local familyWrite=${observe}("kanji",function() return {kfam_list,Nkfam_list} end)`,
      ],
      ...touch("familyWrite", 529, 548),
      [
        554,
        `local latinWrite=${observe}("latin",function() return {ffam_list,Nffam_list} end)`,
      ],
      ...touch("latinWrite", 559, 577),
      [
        586,
        `local altWrite=${observe}("alternates",function() assert(not next(alt_font_table)) return {} end)`,
      ],
      ...touch("altWrite", 592, 626, 656, 664, 708, 717, 752),
      [664, 'package.loaded["unitex.unsupported"]()'],
    ],
  ],
}

export function nextModule(
  path: string,
  read: (path: string) => Uint8Array | undefined
) {
  if (!path.startsWith("@" + root)) return
  const prev = path.slice(root.length + 1)
  if (!Object.hasOwn(hooks, prev)) return
  const [name, changes] = hooks[prev]!
  const file = root + name
  const data = read(file)
  if (!data || sha256(data) !== review.original[name]) return
  const lines = new TextDecoder().decode(data).split("\n")
  for (const [i, code] of changes) lines[i - 1] += " " + code
  return { file, bytes: new TextEncoder().encode(lines.join("\n")) }
}
