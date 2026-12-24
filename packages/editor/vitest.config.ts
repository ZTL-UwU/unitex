import { defineProject } from "vitest/config"

// Without this, Vitest gives the theme test an empty stylesheet.
export default defineProject({ test: { css: true } })
