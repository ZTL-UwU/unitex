// Writes tooling/licenses/texlive.txt, which the notices of the app contain:
// node tooling/texlive/licences.mjs <folder of the bundle>
import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { gunzipSync } from "node:zlib"

const [folder] = process.argv.slice(2)
if (!folder) throw new Error("Say where the bundle is")
const read = (name) => readFileSync(join(folder, name))
const version = read("version").toString().trim()
const manifest = JSON.parse(read(version))
const licences = JSON.parse(gunzipSync(read(manifest.licences)))

const byLicence = Map.groupBy(Object.keys(licences), (name) => licences[name])
const list = [...byLicence]
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([licence, names]) => `${licence}\n${wrap(names.sort())}`)

function wrap(names) {
  const lines = [""]
  for (const name of names) {
    if (lines.at(-1).length + name.length > 76) lines.push("")
    lines[lines.length - 1] += lines.at(-1) ? ` ${name}` : `  ${name}`
  }
  return lines.join("\n")
}

writeFileSync(
  resolve(import.meta.dirname, "../licenses/texlive.txt"),
  `FILES OF TEX LIVE FOR LUALATEX

A document that is built with realtime-tex or unitex TeX loads files of TeX Live
from the server. They are not part of unitex. The files of the packages below are
unchanged, from the release of 1 March ${manifest.release.slice(0, 4)}. Formats, font caches and other files
that TeX makes from them come from the scripts in
https://github.com/ZTL-UwU/unitex/tree/main/tooling/texlive
The font caches keep the licences of their fonts.

The complete packages, with their licence texts, copyright notices,
documentation and sources, are in the original release:
https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/${manifest.release.slice(0, 4)}/texlive-${manifest.release}-texmf.tar.xz
https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/${manifest.release.slice(0, 4)}/texlive-${manifest.release}-source.tar.xz
Each package also has a page at https://ctan.org/pkg/ followed by its name.
Many are named differently there, and the page can be of a later version.

The names of the licences are those of the TeX Catalogue, which explains them at
https://ctan.org/license. "lppl" is the LaTeX Project Public License,
https://www.latex-project.org/lppl/. Packages with several have parts under each.

Bundle ${version}

${list.join("\n\n")}
`
)
