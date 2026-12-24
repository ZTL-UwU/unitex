import js from "@eslint/js"
import { defineConfig, globalIgnores } from "eslint/config"
import reactHooks from "eslint-plugin-react-hooks"
import globals from "globals"
import tseslint from "typescript-eslint"

import unitex from "./tooling/eslint/boundaries.js"

export default defineConfig([
  globalIgnores([
    "**/dist",
    "**/coverage",
    "playwright-report",
    "test-results",
  ]),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
    },
  },
  {
    files: ["**/*.js"],
    languageOptions: { globals: globals.node },
  },
  {
    files: [
      "apps/{web,desktop}/**/*.{ts,tsx}",
      "packages/{ui,app-ui,editor,preview,workspace}/**/*.{ts,tsx}",
    ],
    extends: [reactHooks.configs.flat.recommended],
  },
  {
    // tooling/ names the restricted packages in order to police them.
    ignores: ["tooling/**"],
    plugins: { unitex },
    rules: { "unitex/boundaries": "error" },
  },
  {
    // Components take data and callbacks as props. Fetching, storage and
    // workers are app logic and belong in other packages.
    files: ["packages/ui/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-globals": [
        "error",
        ...[
          "fetch",
          "XMLHttpRequest",
          "WebSocket",
          "EventSource",
          "Worker",
          "SharedWorker",
          "indexedDB",
          "localStorage",
          "sessionStorage",
        ].map((name) => ({
          name,
          message: "packages/ui contains no app logic.",
        })),
      ],
    },
  },
])
