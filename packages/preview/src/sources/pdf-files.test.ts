import { expect, test } from "vitest"

import { PdfFiles } from "./pdf-files.ts"

test.each([
  "Adobe-GB1-UCS2.bcmap",
  "Adobe-Japan1-UCS2.bcmap",
  "FoxitSerif.pfb",
  "FoxitSymbol.pfb",
  "LiberationSans-Regular.ttf",
  "jbig2.wasm",
  "openjpeg.wasm",
  "qcms_bg.wasm",
])("has %s for PDF.js", async (filename) => {
  const data = await new PdfFiles().fetch({ filename })
  expect(data.length).toBeGreaterThan(1000)
})
