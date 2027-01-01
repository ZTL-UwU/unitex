import { sha256 } from "../sha256.ts"
import packages from "./packages.json" with { type: "json" }

export type Hook = [number, string]
type Read = (path: string) => Uint8Array | null

export function instrumentModule(
  read: Read,
  file: string,
  original: string,
  changes: Hook[]
) {
  const data = read(file)
  if (!data || sha256(data) !== original) return
  const lines = new TextDecoder().decode(data).split("\n")
  for (const [i, code] of changes) lines[i - 1] += " " + code
  return { file, bytes: new TextEncoder().encode(lines.join("\n")) }
}

const french: Hook[] = [
  [51, "local spacingChanged"],
  [52, "spacingChanged()"],
  [93, "spacingChanged()"],
  [
    121,
    `spacingChanged=package.loaded["unitex.observe"]("french",function()
    local spaces={}
    for id,p in pairs(font_table) do
      spaces[id]={p.space,p.space_stretch,p.space_shrink}
    end
    return {FR,FBspacing,addDPspace,addGUILspace,FBucsNBSP,FBsp,spaces,nobreak.penalty}
  end)`.replace(/\s+/g, " "),
  ],
]

const vlna: Hook[] = [
  [
    231,
    'local initialsChanged=package.loaded["unitex.observe"]("initials",function() return {init_buffer,M.preventsingleid} end)',
  ],
  [235, "initialsChanged()"],
  [243, "initialsChanged()"],
]

// Both reviewed commands load their module synchronously. Length is
// only a fast rejection before checking the entire expanded command.
export function languageModule(bytes: Uint8Array, read: Read) {
  const { frenchb, luavlna } = packages.modules
  const entry =
    bytes.length === frenchb.size
      ? frenchb
      : bytes.length === luavlna.size
        ? luavlna
        : undefined
  if (!entry || sha256(bytes) !== entry.load) return
  return instrumentModule(
    read,
    entry.file,
    entry.original,
    entry === frenchb ? french : vlna
  )
}
