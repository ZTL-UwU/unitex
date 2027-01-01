import {
  createProject,
  drawing,
  isBuilt,
  replaceAll,
  waitForEditor,
} from "../app/app.ts"
import { playPackageSites } from "../package-sites.ts"
import { expect, test } from "./server.ts"

// Nobody signs in here. `fixtures.ts` stops the browser from asking anyone but
// the server, and the sites that are played here.

for (const { language, source } of [
  {
    language: "LaTeX",
    source:
      "\\documentclass{article}\n\\usepackage{fontspec}\n\\begin{document}\nText\n\\end{document}\n",
  },
  {
    language: "Typst",
    source: '#import "@preview/greet:1.2.3": greet\n#greet("Ada")\n',
  },
] as const) {
  test(`builds ${language} with a package from its site`, async ({ page }) => {
    const requests = await playPackageSites(page.context())
    await createProject(page, "Package", language)
    await waitForEditor(page)
    await replaceAll(page, source)
    await isBuilt(page, { timeout: 30_000 })
    await expect(page.getByText("No problems")).toBeVisible()
    await expect(drawing(page)).toBeVisible()
    expect(requests.length).toBeGreaterThan(0)
  })
}
