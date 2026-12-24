// What happens with no preparation at all. Used to prove that the recorder
// sees outside requests.
import { init } from "modern-monaco/core"

export const setup = () => init({ themes: ["github-light", "github-dark"] })
