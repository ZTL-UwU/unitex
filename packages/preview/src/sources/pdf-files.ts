/**
 * The files that PDF.js loads when a document needs them, such as character
 * maps for Chinese. The build copies them, so they come from our own server.
 * `no-inline`, because the content policy lets nobody fetch a data: address.
 *
 * PDF.js has its own copy of the Liberation fonts, but an old one under the GPL.
 * Ours has the same names.
 */
const urls = import.meta.glob<string>(
  [
    "../../node_modules/pdfjs-dist/cmaps/*.bcmap",
    "../../node_modules/pdfjs-dist/standard_fonts/Foxit*.pfb",
    "../../fonts/*.ttf",
    "../../node_modules/pdfjs-dist/wasm/{jbig2,openjpeg,qcms_bg}.wasm",
  ],
  // Without `exhaustive`, Vite leaves out what is in node_modules, and does not
  // tell.
  { query: "?url&no-inline", import: "default", eager: true, exhaustive: true }
)
const byName = new Map(
  Object.entries(urls).map(([path, url]) => [path.split("/").at(-1)!, url])
)

/** What PDF.js calls instead of putting together an address itself. */
export class PdfFiles {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const url = byName.get(filename)
    if (!url) throw new Error(`PDF.js asked for an unknown file: ${filename}`)
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${filename}: ${response.status}`)
    return new Uint8Array(await response.arrayBuffer())
  }
}
