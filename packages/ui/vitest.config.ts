import { defineProject } from "vitest/config"

// Without this, Vitest gives the contrast test an empty stylesheet.
export default defineProject({ test: { css: true } })
