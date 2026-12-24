export const latex = String.raw`\documentclass{article}
% a comment
\section{Intro} Text $x^2 + \alpha$ and \cite{knuth}.
\begin{minted}{python}
def f(x): return "s"
\end{minted}
\begin{minted}{yaml}
key: "v"
\end{minted}
\textit{after}
`
const fence = "```"
export const typst = `#set page(width: 10cm) // c
= Heading <lab>
#let f(x) = { if x > 1 { "str" } }
${fence}python
def f(x): return "s"
${fence}
#text(fill: red)[after]
`
