import { whyRefused, useText } from "@unitex/app-ui"
import { useState } from "react"

/** Runs what a dialog asks for, and keeps why the last thing did not work. */
export function useRequests() {
  const text = useText()
  const [problem, setProblem] = useState<string | null>(null)
  const [running, setRunning] = useState(0)
  return {
    problem,
    isBusy: running > 0,
    clear: () => setProblem(null),
    async run(work: () => Promise<void>) {
      setProblem(null)
      setRunning((count) => count + 1)
      try {
        await work()
      } catch (error) {
        console.warn("The server did not do it:", error)
        setProblem(whyRefused(error, text))
      } finally {
        setRunning((count) => count - 1)
      }
    },
  }
}

/** The token is after the #, so that no server ever has it in its log. */
export const invitationLink = (origin: string, token: string) =>
  `${origin}/invite#${token}`
