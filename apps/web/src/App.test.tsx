import { renderToStaticMarkup } from "react-dom/server"
import { expect, test } from "vitest"

import { App } from "./App.tsx"

test("renders the app name", () => {
  expect(renderToStaticMarkup(<App />)).toContain("unitex")
})
