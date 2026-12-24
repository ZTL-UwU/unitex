import { expect, test } from "vitest"

import { TestProject } from "./ask.ts"

const section = (i: number) => String.raw`
\section{Section number ${i}}\label{sec:${i}}
Some \emph{text} with a citation~\cite{key${i}, other${i}} and Figure~\ref{fig:${i}},
where $\alpha_${i} = \frac{\beta}{\gamma}$ holds for 5\% of all cases. % A note
Then there are words that do nothing at all, which is most of what people write.
\begin{equation}
  \sum_{k=0}^{${i}} k = \frac{n(n+1)}{2} \label{eq:${i}}
\end{equation}
\begin{figure}[htbp]
  \centering
  \includegraphics[width=\linewidth]{figures/plot${i}.pdf}
  \caption{What figure ${i} shows}
  \label{fig:${i}}
\end{figure}
`

const median = (values: number[]) =>
  values.toSorted((a, b) => a - b)[values.length >> 1]!

test("a megabyte is read at once, and typing in it costs little", async () => {
  const count = 2000
  const body = Array.from({ length: count }, (_, i) => section(i)).join("")
  expect(body.length).toBeGreaterThan(2 ** 20)
  const start = "\\documentclass{article}\n\\begin{document}\n"
  const place = body.indexOf("Then there", body.length / 2)
  const typed = (text: string) =>
    `${start}${body.slice(0, place)}${text}|${body.slice(place)}\n\\end{document}`

  const project = new TestProject()
  const time = async (work: () => Promise<unknown>) => {
    const from = performance.now()
    await work()
    return performance.now() - from
  }
  const ask = async (text: string) => {
    const at = project.place(typed(text))
    const signal = new AbortController().signal
    const { complete } = project.language.services[0]!
    return time(() => complete!(at, signal))
  }
  const whole = await ask("\\")
  const commands: number[] = []
  const labels: number[] = []
  const prose: number[] = []
  for (let i = 0; i < 15; i++) {
    commands.push(await ask(`${"x".repeat(i)} \\`))
    labels.push(await ask(`${"y".repeat(i)} \\ref{`))
    prose.push(await ask(`${"z".repeat(i)} some words`))
  }
  const summary = {
    whole,
    command: median(commands),
    labels: median(labels),
    prose: median(prose),
  }
  if (process.env.SHOW_NUMBERS) {
    process.stdout.write(`${JSON.stringify(summary)}\n`)
  }
  // Generous, because the machine may be busy.
  expect(summary.whole).toBeLessThan(1000)
  expect(summary.command).toBeLessThan(100)
  expect(summary.prose).toBeLessThan(2)
})
