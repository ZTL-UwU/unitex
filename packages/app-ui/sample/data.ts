/**
 * A made-up project with more than a year of history, from the prototype of the
 * screens. Its text is a weave: each piece says in which sitting it came
 * («12I» is sitting 12, by Ines) and in which it went («12I-45T»). `~` names
 * both ends of a move. So each moment can be rebuilt.
 */

export type Initial = "I" | "T" | "A"

export interface SampleFile {
  id: string
  /** Since which sitting it has which path. */
  names: [number, string][]
  renamedBy?: Record<number, Initial>
  /** In which sitting it was deleted, and by whom. */
  gone?: [number, Initial]
  text?: string
  /** Which picture it has since which sitting. */
  pictures?: [number, string, Initial][]
}

const raw = String.raw
const at = (...[y, m, ...rest]: [number, number, number, number, number]) =>
  new Date(y, m - 1, ...rest).getTime()

export const now = at(2026, 12, 29, 14, 20)

/** When each sitting began, and how many minutes it took. The first is 1. */
export const sittings: readonly [start: number, minutes: number][] = [
  [at(2025, 10, 27, 9, 30), 75],
  [at(2025, 10, 30, 14, 5), 50],
  [at(2025, 11, 6, 10, 40), 35],
  [at(2025, 11, 18, 16, 0), 60],
  [at(2025, 12, 4, 11, 15), 45],
  [at(2025, 12, 17, 9, 20), 80],
  [at(2026, 1, 14, 13, 0), 55],
  [at(2026, 1, 27, 10, 10), 40],
  [at(2026, 2, 10, 15, 30), 65],
  [at(2026, 2, 12, 9, 0), 30],
  [at(2026, 2, 26, 14, 20), 90],
  [at(2026, 3, 9, 10, 0), 70],
  [at(2026, 3, 19, 16, 45), 50],
  [at(2026, 3, 31, 11, 0), 25],
  [at(2026, 4, 8, 9, 15), 110],
  [at(2026, 4, 15, 13, 30), 85],
  [at(2026, 4, 23, 10, 0), 120],
  [at(2026, 5, 5, 14, 0), 95],
  [at(2026, 5, 12, 9, 40), 60],
  [at(2026, 5, 21, 15, 10), 45],
  [at(2026, 5, 28, 11, 30), 55],
  [at(2026, 6, 3, 10, 0), 130],
  [at(2026, 6, 9, 13, 15), 90],
  [at(2026, 6, 11, 16, 20), 65],
  [at(2026, 7, 22, 10, 30), 20],
  [at(2026, 8, 18, 9, 45), 35],
  [at(2026, 8, 27, 14, 0), 40],
  [at(2026, 9, 8, 10, 15), 95],
  [at(2026, 9, 16, 13, 0), 70],
  [at(2026, 9, 23, 15, 40), 60],
  [at(2026, 9, 30, 9, 30), 105],
  [at(2026, 10, 14, 11, 0), 45],
  [at(2026, 10, 28, 16, 10), 30],
  [at(2026, 11, 5, 9, 50), 55],
  [at(2026, 11, 12, 14, 30), 40],
  [at(2026, 11, 19, 10, 20), 50],
  [at(2026, 11, 25, 15, 0), 35],
  [at(2026, 12, 1, 9, 10), 60],
  [at(2026, 12, 4, 16, 40), 40],
  [at(2026, 12, 9, 20, 40), 50],
  [at(2026, 12, 10, 10, 5), 25],
  [at(2026, 12, 11, 9, 15), 30],
  [at(2026, 12, 15, 13, 45), 65],
  [at(2026, 12, 17, 11, 20), 45],
  [at(2026, 12, 21, 16, 5), 45],
  [at(2026, 12, 22, 10, 30), 35],
  [at(2026, 12, 23, 9, 40), 50],
  [at(2026, 12, 27, 10, 20), 45],
  [at(2026, 12, 27, 20, 10), 140],
  [at(2026, 12, 28, 9, 40), 30],
  [at(2026, 12, 28, 15, 5), 5],
  [at(2026, 12, 29, 8, 50), 25],
]

export const lastVisit = 48
export const versions = [
  { at: 24, name: "Submitted to JGR", when: at(2026, 6, 12, 10, 15), by: "I" },
  { at: 31, name: "After first review", when: at(2026, 10, 2, 9, 5), by: "I" },
] as const

export const files: readonly SampleFile[] = [
  {
    id: "main",
    names: [[1, "main.tex"]],
    text: raw`«01I»\documentclass[11pt]{article}
\usepackage{estuary}
«04I»\usepackage{graphicx}
«01I»
\title{«01I-23I»Mixing in a shallow estuary«23I»Tidal mixing in shallow estuaries«01I»}
\author{Ines Moreau«03T», Tom Reyes«05A», Aiko Tanaka«01I»}

\begin{document}
\maketitle

\begin{abstract}
«06I-22I»This paper will describe how salt and fresh water mix in shallow estuaries.
«22I»Shallow estuaries mix salt and fresh water mostly by the tide.
We measured turbulence over «22I-28I»one tidal cycle«28I»two tidal cycles«22I» in the north channel and find that
mixing is «22I-31I»twice«31I»three times«22I» as strong at spring tide as at neap tide.
«31I»Most of the difference builds up within two days.
«47I»A model with a single efficiency cannot reproduce this.
«01I»\end{abstract}

«01I-26I»\input{intro}
«26I»\input{chapters/introduction}
«11T»\input{chapters/methods}
«12I»\input{chapters/results}
«18I»\input{chapters/discussion}
«02I»
\bibliography{references}
«01I»\end{document}
`,
  },
  {
    id: "intro",
    names: [
      [1, "intro.tex"],
      [26, "chapters/introduction.tex"],
    ],
    renamedBy: { 26: "I" },
    text: raw`«01I»\section{Introduction}
\label{sec:introduction}

«02I»Where a river meets the sea, fresh water flows out over salt water.
How fast the two mix decides how far the salt reaches inland, «07T»how much
oxygen gets to the bed, «02I»and how long dissolved matter stays in the estuary.
«03T-19T»This has been known for a long time.
«19T»In deep estuaries this has been studied for decades \cite{geyer2014}.
«52A»Recent work shows the same for channels with a sill \cite{ross2025}.
«04I»
Shallow estuaries differ in two ways.
«08I»First, the tide moves a large part of the«08I-51T» «51T»
«08I»whole water column twice a day,
so that layers rarely last. Second, the«08I-51T» «51T»
«08I»friction of the bed reaches the surface.
«09A»Both make mixing strong, and hard to measure «09A-34I»with moored instruments«34I»from a mooring«09A».

«10A-21T»Our aim is to provide a first data set for models.
«21T»Here we ask how much of the mixing in a shallow estuary is due to the
spring tide, and whether the usual constant efficiency holds.
«01I»`,
  },
  {
    id: "methods",
    names: [[11, "chapters/methods.tex"]],
    text: raw`«11T»\section{Methods}
\label{sec:methods}

«15I»We measured salinity and temperature at «15I-28I»five«28I»six«15I» stations along the
north channel during one spring tide and one neap tide in «15I-22I»2026«22I»March 2026«15I».
Each station was visited every 45 minutes for 13 hours, which
covers a full semidiurnal cycle.
«16T»The stations lie between 3 and 21 km from the sea«29A», see Figure~\ref{fig:stations}«16T».

«29A»\begin{figure}
  \centering
  \includegraphics[width=\linewidth]{figures/stations.pdf}
  \caption{The six stations in the north channel.}
  \label{fig:stations}
\end{figure}

«11T»\subsection{Instruments}
«11T-16T»We will use a profiler with shear probes.
«16T»We used a profiler with two shear probes, a fast thermistor and a
conductivity sensor.
It fell freely at 0.6 m/s and was recovered with a thin line.
«33T»The probes were calibrated before and after the campaign.
«11T»
«22I-45T»Profiles were rejected when the two shear probes differed by more than
a factor of four, or when the fall speed varied by more than 5\% over a
segment. This removed 312 of 2,148 segments, most of them in the upper
two metres, where the wake of the boat disturbs the flow. We kept the
remaining segments without further smoothing.

«13A-27T»\subsection{Deployment}
The profiler was lowered from a small boat that drifted with the current.
The boat was brought back to the station after each set of four profiles.
A set took six minutes on average.
Between sets, the shear probes were checked under a magnifying glass.
Damaged probes were replaced, which happened twice.
The position was recorded once a second.
The echo sounder ran at 200 kHz.
Its record was used to find the bed.
The clocks were set each morning.
All times are in UTC.
The crew changed every four hours.
Wind speed was read from the harbour mast.
It stayed below 5 m/s on both days.

«12I»\subsection{Mixing efficiency}
«39A»% TODO: check the sign convention against the 2025 cruise
«12I»The buoyancy flux follows from the salinity gradient and the shear as
\begin{equation}
  \Gamma = \frac{B}{\varepsilon}, \qquad
  B = -\frac{g}{\rho_0}\,\overline{w'\rho'},
  \label{eq:gamma}
\end{equation}
where $\varepsilon$ is the dissipation rate \cite{osborn1980}.
«14T-30T»We assume $\Gamma = 0.2$ throughout.
«30T»We do not assume a constant value of $\Gamma$, but compute it for each segment.

Casts closer than two metres to the bed were left out, because the
sensor cage disturbs the flow there. This removes 4\% of all data.
`,
  },
  {
    id: "results",
    names: [[12, "chapters/results.tex"]],
    text: raw`«12I»\section{Results}
\label{sec:results}

«17A»Salinity at mid depth follows the tide with a delay of about one hour
(Figure~\ref{fig:salinity}).
«18I»Mixing was strongest on the late ebb at every station.
«20A»At the mouth the water column was mixed from surface to bed for two hours.
At the head it stayed layered through the whole cycle.

«17A»\begin{figure}
  \centering
  \includegraphics[width=\linewidth]{figures/salinity.pdf}
  \caption{Salinity at mid depth over one tidal cycle«50A» at three stations. The ebb is shaded«17A».}
  \label{fig:salinity}
\end{figure}

«18I»\subsection{Spring and neap tide}
«40T-42I»The salinity \salinty{} is given without a unit.
«18I»Between spring and neap tide the efficiency changed by a factor of
«18I-30T»two«30T»three«18I».
«18I-49A»Most of this change happened quickly.
«32A»Most of this change happened within two days«49T», while the tidal range
fell by only a fifth«32A».
«35A-49T»We see no sign of such a jump at the head of the estuary.
«49T»The head of the estuary shows no such jump, because it is «49A»never fully mixed«49T-49A»always layered«49T».
«49A»Near the bed, dissipation at spring tide reached $10^{-5}$ W/kg, ten times
its value at neap tide.

«49T»The step falls on the same tide at all stations below 12 km.
«21T»
\subsection{Time within the tide}
«21T»Ebb and flood differ. On the ebb, fresh water is carried over salt water and
layers form until the shear breaks them.
«36T»On the flood the opposite happens, and the column is stirred from the start.
«21T-51T~m1»Models that use one efficiency for the whole tide therefore put too much
mixing on the flood and too little on the late ebb.
«43I»Slack water lasted less than twenty minutes at every station.
`,
  },
  {
    id: "discussion",
    names: [[18, "chapters/discussion.tex"]],
    text: raw`«18I»\section{Discussion}
\label{sec:discussion}

The usual value of 0.2 for the efficiency \cite{osborn1980} fits our data at neap tide «18I-31I»only.«31I»but not at spring tide.
«23A»Similar jumps were seen in deeper channels \cite{geyer2014}, but over weeks.
«51T~m1»Models that use one efficiency for the whole tide therefore put too much
mixing on the flood and too little on the late ebb.
«24I»
Two limits remain. We have one spring tide and one neap tide, and the
upper two metres are missing from the record.
«37I»A second campaign with a mooring is planned for «37I-48I»2027«48I»spring 2027«37I».
«24I»
«31I»\subsection{What this means for models}
A model of a shallow estuary needs an efficiency that depends on the
«31I-51T»strength of the layers«51T»layering«31I», not on the depth alone.
«44T»A simple switch between two values already removes half of the error.
«46A»We give both values in the data that come with this paper.
`,
  },
  {
    id: "cover",
    names: [[22, "cover-letter.tex"]],
    gone: [25, "A"],
    text: raw`«22I»\documentclass{letter}
\begin{document}
Dear editor,

please consider our manuscript for the Journal of Geophysical Research.
It has not been published elsewhere.
«23A»All three authors have read and approved it.

«22I»Ines Moreau
\end{document}
`,
  },
  {
    id: "salinity",
    names: [[17, "figures/salinity.pdf"]],
    pictures: [
      [17, "sal1", "A"],
      [50, "sal2", "A"],
    ],
  },
  {
    id: "stations",
    names: [[29, "figures/stations.pdf"]],
    pictures: [[29, "map", "A"]],
  },
  {
    id: "sty",
    names: [[1, "estuary.sty"]],
    text: raw`«01I»\ProvidesPackage{estuary}
\RequirePackage{amsmath}
«04I»\RequirePackage{geometry}
\geometry{margin=«04I-24I»3cm«24I»2.5cm«04I»}
«38T»\RequirePackage{microtype}
`,
  },
  {
    id: "refs",
    names: [[2, "references.bib"]],
    text: raw`«02I»@article{osborn1980,
  author = {Osborn, T. R.},
  title = {Estimates of the local rate of vertical diffusion«41A» from dissipation measurements«02I»},
  journal = {J. Phys. Oceanogr.},
  year = {1980},
}
«05A»@article{geyer2014,
  author = {Geyer, W. R. and MacCready, P.},
  title = {The estuarine circulation},
  journal = {Annu. Rev. Fluid Mech.},
  year = {2014},
}
«52A»@article{ross2025,
  author = {Ross, L. and Huguenard, K.},
  title = {Tidal mixing over a sill},
  journal = {Estuar. Coast. Shelf Sci.},
  year = {2025},
}
`,
  },
]
