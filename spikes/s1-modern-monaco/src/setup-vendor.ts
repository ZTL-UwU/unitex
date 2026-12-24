// The editor core and worker are copied as they are and found through the
// import map in index.html. Grammars and themes come from the `cdn` option.
import { init } from "modern-monaco/core"

export const setup = () =>
  init({
    cdn: location.origin,
    themes: ["github-light", "github-dark"],
    defaultTheme: "github-light",
  })
