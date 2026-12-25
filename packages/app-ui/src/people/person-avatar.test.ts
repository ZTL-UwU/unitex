import { expect, test } from "vitest"

import { initials } from "./person-avatar.tsx"

test("initials fit into an avatar", () => {
  expect(initials("ann van example")).toBe("AE")
  expect(initials("Élodie")).toBe("É")
  expect(initials("🇫🇷 🇯🇵")).toBe("🇫🇷")
  expect(initials("👩‍🔬 Ann")).toBe("👩‍🔬")
  expect(initials("ann 👩‍🔬")).toBe("A")
})
