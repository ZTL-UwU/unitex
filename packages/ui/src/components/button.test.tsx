import { renderToStaticMarkup } from "react-dom/server"
import { expect, test } from "vitest"

import { Button } from "./button.tsx"

test("renders its label", () => {
  expect(renderToStaticMarkup(<Button>Compile</Button>)).toContain("Compile")
})
