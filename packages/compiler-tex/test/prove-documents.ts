// Small documents, each with another part of LaTeX in it.
const article = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`
const book = (key: string, title: string) =>
  `@book{${key},author={Author},title={${title}},publisher={Press},year=2026}\n`
const lorem =
  "The quick brown fox jumps over the lazy dog, and then it does so again because one line is never enough for a paragraph. "
const para = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => `Paragraph ${i + 1}. ` + lorem.repeat(4)
  ).join("\n\n")
const beamer = String.raw`\documentclass{beamer}\usetheme{Madrid}\title{Talk}\author{A. Author}\begin{document}\frame{\titlepage}\section{One}\begin{frame}{First}\begin{itemize}\item<1-> One \item<2-> Two\end{itemize}\end{frame}\section{Two}\begin{frame}{Second}\begin{block}{Block}$e^{i\pi}+1=0$\end{block}\end{frame}\end{document}`
/** Documents with a mistake, and whether they have pages all the same. */
export const mistakes: Record<string, { hasPages: boolean }> = {
  errors: { hasPages: true },
  missing: { hasPages: false },
}
export const documents: Record<string, Record<string, string>> = {
  line: { "main.tex": article("Hello.") },
  article: {
    "main.tex":
      String.raw`\documentclass[11pt]{article}\usepackage{amsmath,amssymb,graphicx,booktabs,hyperref}\title{An article}\author{A. Author}\date{\today}\begin{document}\maketitle\tableofcontents\begin{abstract}Short.\end{abstract}` +
      Array.from(
        { length: 8 },
        (_, i) =>
          `\\section{Part ${i}}\\label{s${i}}See section~\\ref{s${7 - i}} on page~\\pageref{s${7 - i}}.\\begin{equation}\\label{e${i}}\\int_0^1 x^{${i}}\\,dx=\\frac{1}{${i + 1}}\\end{equation}By \\eqref{e${i}}: ` +
          para(5) +
          `\\footnote{Note ${i}.}`
      ).join("\n\n") +
      "\n\\end{document}\n",
  },
  beamer: { "main.tex": beamer },
  tikz: {
    "main.tex": article(
      "A\n\\begin{tikzpicture}\\draw[->] (0,0) -- (2,1) node[right] {$x$};\\fill[red] (1,1) circle (.2);\\end{tikzpicture}\\newpage\nWords only.\\newpage\n\\begin{tikzpicture}\\node[draw] (a) {A};\\node[draw,right of=a,xshift=1cm] (b) {B};\\draw (a)--(b);\\end{tikzpicture}",
      "\\usepackage{tikz}"
    ),
  },
  bibtex: {
    "main.tex": article(
      "A \\cite{key} and \\citet{two}.\\bibliographystyle{plainnat}\\bibliography{refs}",
      "\\usepackage{natbib}\\usepackage{hyperref}"
    ),
    "refs.bib": book("key", "Zebra") + book("two", "Marble"),
  },
  biber: {
    "main.tex": article(
      "A \\cite{key}.\\printbibliography",
      "\\usepackage{biblatex}\\addbibresource{refs.bib}"
    ),
    "refs.bib": book("key", "Zebra"),
    "main.bbl": String.raw`% $ biblatex auxiliary file $
% $ biblatex bbl format version 3.3 $
\datalist[entry]{nty/global//global/global/global}
  \entry{key}{book}{}{}
    \field{sortinit}{A}
    \field{labeltitlesource}{title}
    \field{title}{Zebra}
  \endentry
\enddatalist
\endinput
`,
  },
  index: {
    "main.tex": article(
      "One\\index{Apple}\\newpage Two\\index{Pear!green}\\index{Apple}\\printindex",
      "\\usepackage{imakeidx}\\makeindex"
    ),
  },
  include: {
    "main.tex": article(
      "\\tableofcontents\\include{parts/one}\\include{parts/two}"
    ),
    "parts/one.tex": "\\section{One}\\label{one}See \\ref{two}. " + para(6),
    "parts/two.tex": "\\section{Two}\\label{two}See \\ref{one}. " + para(6),
  },
  cjk: {
    "main.tex": article(
      "中文排版测试，日本語も。\\section{标题}漢字と仮名。",
      "\\usepackage{luatexja-fontspec}\\setmainjfont{FandolSong}"
    ),
  },
  errors: {
    "main.tex": article(
      "Text \\undefinedthing here. $a_b_c$ and more.\n\n\\begin{itemize}\\item One\\end{enumerate}\n\n" +
        para(3)
    ),
  },
  missing: { "main.tex": article("Text", "\\usepackage{nosuchpackage}") },
  math: {
    "main.tex": article(
      "\\begin{align}a&=b+c\\\\ d&=\\sqrt{\\frac{e}{f}}\\end{align}\\begin{theorem}Every $x\\in\\mathbb{R}$.\\end{theorem}" +
        para(12),
      "\\usepackage{amsmath,amsthm,unicode-math}\\setmathfont{Latin Modern Math}\\newtheorem{theorem}{Theorem}"
    ),
  },
  floats: {
    "main.tex": article(
      "\\listoffigures\\listoftables" +
        Array.from(
          { length: 6 },
          (_, i) =>
            `\\begin{figure}[ht]\\centering\\rule{4cm}{2cm}\\caption{Figure ${i}}\\label{f${i}}\\end{figure}\\begin{table}[ht]\\centering\\begin{tabular}{ll}a&b\\\\c&${i}\\end{tabular}\\caption{Table ${i}}\\end{table}See \\ref{f${i}}. ` +
            para(3)
        ).join("\n\n")
    ),
  },
}
