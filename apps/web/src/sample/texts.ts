/** What the files of the sample projects contain. */

const methods = String.raw`\section{Methods}
\label{sec:methods}

We measured salinity and temperature at six stations along the
north channel during one spring tide and one neap tide in 2026.
Each station was visited every 45 minutes for 13 hours, which
covers a full semidiurnal cycle.

\subsection{Mixing efficiency}
% TODO: check the sign convention against the 2025 cruise
The buoyancy flux follows from \salinty{} and the shear as
\begin{equation}
  \Gamma = \frac{B}{\varepsilon}, \qquad
  B = -\frac{g}{\rho_0}\,\overline{w'\rho'},
  \label{eq:gamma}
\end{equation}
where $\varepsilon$ is the dissipation rate \cite{osborn1980}. Profiles are
shown in Figure~\ref{fig:salinity}, with the stations ordered from the
\emph{mouth} of the estuary to its \textbf{head}.

\begin{figure}
  \centering
  \includegraphics[width=\linewidth]{figures/salinity.pdf}
  \caption{Salinity at mid depth over one tidal cycle.}
  \label{fig:salinity}
\end{figure}

Casts closer than two metres to the bed were left out, because the
sensor cage disturbs the flow there. This removes 4\% of all data and
does not change the tidal mean.

\begin{minted}{python}
def richardson(n2, shear):
    """Gradient Richardson number, or None in still water."""
    return n2 / shear**2 if shear else None  # both in 1/s^2
\end{minted}
`

const main = String.raw`\documentclass[11pt, a4paper]{article}
\usepackage[utf8]{inputenc}
\usepackage{graphicx, minted}
\usepackage{estuary}

\newcommand{\salinity}[1]{S_{\mathrm{#1}}}

\begin{document}

\title{Tidal mixing in shallow estuaries}
\author{Ines Moreau \and Tomás Rivera}
\maketitle

\input{chapters/introduction}
\input{chapters/methods}
\input{chapters/results}
\input{chapters/discussion}

\bibliography{references}

\end{document}
`

const references = String.raw`% Exported on 3 June 2026
@article{osborn1980,
  author  = {Osborn, Thomas R.},
  title   = {Estimates of the Local Rate of Vertical Diffusion},
  journal = jpo,
  volume  = 10,
  year    = 1980,
}

@string{jpo = "Journal of Physical Oceanography"}
`

const typst = String.raw`#import "estuary.typ": note, stations
#set page(paper: "a4", margin: (x: 2.5cm, y: 3cm))
#set heading(numbering: "1.1")
#show link: underline

= Methods <methods>

We measured salinity and temperature at #stations.len() stations along
the north channel during one spring tide and one neap tide in 2026.

== Mixing efficiency
// TODO: check the sign convention against the 2025 cruise
The buoyancy flux follows from #salinty and the shear as
$ Gamma = B / epsilon, quad B = -g / rho_0 overline(w' rho') $ <gamma>
where $epsilon$ is the dissipation rate @osborn1980. See @gamma and
https://typst.app/docs for the notation.

#figure(
  image("figures/salinity.pdf", width: 80%),
  caption: [Salinity at mid depth over one tidal cycle.],
) <salinity>

#let richardson(n2, shear) = {
  /* Both in 1/s^2. */
  if shear == 0 { none } else { n2 / calc.pow(shear, 2) }
}

- Casts closer than two metres to the bed were left out.
- This removes 4% of all data.

#note[The _tidal mean_ does *not* change.]

${"```"}python
def richardson(n2, shear):
    return n2 / shear**2 if shear else None  # both in 1/s^2
${"```"}
`

const texts: Record<string, string> = {
  "main.tex": main,
  "references.bib": references,
  "estuary.sty": String.raw`\ProvidesPackage{estuary}[2026/05/01 Units and tables]
\RequirePackage{siunitx}
\DeclareSIUnit\psu{psu}
`,
  "chapters/methods.tex": methods,
  "main.typ": typst,
  "estuary.typ": `#let stations = range(1, 7)
#let note(body) = block(inset: 8pt, stroke: 0.5pt, body)
`,
}

/** Other files get a page of text, long enough to scroll. */
export const textOf = (path: string) =>
  texts[path] ??
  `% ${path}\n\n` +
    Array.from(
      { length: 60 },
      (_, i) =>
        `Paragraph ${i + 1} compares the late ebb with the early flood.\n\n`
    ).join("")
