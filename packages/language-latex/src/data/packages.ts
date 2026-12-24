/** Packages, classes and what goes into some arguments, in our own words. */
const table = (text: string): [name: string, about: string][] =>
  text
    .trim()
    .split("\n")
    .map((line) => {
      const space = line.indexOf(" ")
      return [line.slice(0, space), line.slice(space + 1)]
    })

export const packages = table(`
amsmath Better formulas, such as align
amssymb More symbols, and \\mathbb
graphicx Pictures from files
hyperref Links, also in the table of contents
geometry Margins and page size
booktabs Better lines in tables
cleveref References with their kind, such as "fig. 3"
biblatex References with many styles. Uses Biber
natbib Citations by author and year
siunitx Numbers and units
xcolor Colours
tikz Drawings
inputenc Encoding of the file. No longer needed for UTF-8
fontenc Encoding of fonts. T1 for European languages
babel Other languages
microtype Better spacing of letters and margins
amsthm Theorems and proofs
mathtools Extends amsmath
amsfonts \\mathbb and \\mathfrak
bm Bold symbols in formulas
subcaption Figures with several parts
caption Look of captions
float Figures exactly here, with [H]
enumitem Look of lists
listings Program code
minted Program code with colours. Needs Python
algorithm Algorithms with a caption
algpseudocode Steps of algorithms
algorithm2e Algorithms in another style
multirow Table cells over several rows
multicol Several columns
tabularx Tables of a given width
longtable Tables over several pages
array More kinds of table columns
colortbl Colours in tables
threeparttable Tables with notes
fancyhdr Header and footer
setspace Line distance
parskip Space between paragraphs in place of indents
titlesec Look of headings
tocloft Look of the table of contents
appendix Appendices
csquotes Quotation marks for every language
fontspec Fonts of the computer. For XeLaTeX and LuaLaTeX
unicode-math Fonts for formulas. For XeLaTeX and LuaLaTeX
lmodern Latin Modern fonts
newtxtext Times fonts
newtxmath Formulas that fit Times
pgfplots Plots
tcolorbox Coloured boxes
todonotes Notes about what is missing
lipsum Filler text
url Web addresses
wrapfig Figures with text around
rotating Turned figures and tables
pdflscape Pages turned by 90 degrees
pdfpages Pages of PDF files
subfiles Chapters that can also be built alone
glossaries Terms and abbreviations
acronym Abbreviations
makeidx Index
imakeidx Index, with more options
physics Derivatives, brackets and bra-kets
mhchem Chemical formulas
chemfig Drawings of molecules
circuitikz Circuits
tikz-cd Commutative diagrams
xspace Space behind own commands
etoolbox Tools for programming
ifthen Conditions
calc Calculations with lengths
soul Highlighted and spaced text
ulem Underlined and crossed-out text
cancel Crossed-out parts of formulas
dsfont Double-struck digits and letters
mathrsfs Script letters
nicefrac Fractions within text
units Units, in an older way
verbatim Text exactly as typed, and comments
comment Leaves out parts of the text
afterpage Runs something after this page
placeins Keeps figures within their section
footmisc Look of footnotes
lineno Line numbers
xurl Web addresses that can break anywhere
doi Links for DOIs
orcidlink Links to ORCID
authblk Authors with institutions
ctex Chinese
xeCJK Chinese, Japanese and Korean. For XeLaTeX
CJKutf8 Chinese, Japanese and Korean. For pdfLaTeX
standalone Drawings in files of their own
blindtext Filler text`)

export const classes = table(`
article Articles and short reports
report Longer reports, with chapters
book Books
beamer Slides
letter Letters
scrartcl Article of KOMA-Script
scrreprt Report of KOMA-Script
scrbook Book of KOMA-Script
memoir Books, with many options
standalone Only a drawing or table
IEEEtran Papers for IEEE
acmart Papers for ACM
llncs Papers in Springer's lecture notes
elsarticle Papers for Elsevier
revtex4-2 Papers for the American Physical Society
amsart Articles of the American Mathematical Society
amsbook Books of the American Mathematical Society
sn-jnl Papers for Springer Nature
moderncv Curriculum vitae
ctexart Articles in Chinese
ctexrep Reports in Chinese
ctexbook Books in Chinese
exam Exams
subfiles Chapter that can also be built alone
minimal Almost nothing, for tests`)

/** What a package or class loads by itself, among what we know. */
export const loads: Record<string, string> = {
  mathtools: "amsmath",
  amssymb: "amsfonts",
  "unicode-math": "amsmath amssymb amsfonts fontspec",
  physics: "amsmath",
  tikz: "graphicx xcolor",
  "tikz-cd": "tikz graphicx xcolor",
  circuitikz: "tikz graphicx xcolor",
  pgfplots: "tikz graphicx xcolor",
  tcolorbox: "tikz graphicx xcolor",
  todonotes: "tikz graphicx xcolor",
  hyperref: "url",
  xurl: "url",
  subcaption: "caption",
  algorithm2e: "graphicx",
  beamer: "amsmath amssymb amsfonts amsthm graphicx xcolor hyperref url",
  amsart: "amsmath amsfonts amsthm",
  amsbook: "amsmath amsfonts amsthm",
  acmart:
    "amsmath amsfonts amsthm graphicx xcolor hyperref url natbib booktabs caption geometry microtype",
  "revtex4-2": "natbib",
  elsarticle: "natbib graphicx",
  color: "xcolor",
  graphics: "graphicx",
  algcompatible: "algpseudocode",
  algorithmicx: "algpseudocode",
  mhchem: "amsmath graphicx",

  lscape: "pdflscape",
}

/** Options by package or class. One that ends in `=` wants a value. */
export const options: Record<string, string> = {
  article:
    "11pt 12pt 10pt a4paper letterpaper twocolumn twoside draft final landscape titlepage fleqn leqno",
  beamer: "aspectratio= handout t 10pt 11pt 12pt draft compress",
  standalone: "border= tikz preview crop",
  geometry:
    "margin= left= right= top= bottom= a4paper letterpaper hmargin= vmargin= includehead includefoot headheight= footskip= bindingoffset= textwidth= textheight= landscape",
  hyperref:
    "hidelinks colorlinks= linkcolor= citecolor= urlcolor= allcolors= pdftitle= pdfauthor= bookmarks= breaklinks= unicode hyperfootnotes= pdfborder=",
  babel:
    "english ngerman french spanish italian portuguese brazilian dutch polish russian ukrainian czech swedish danish norsk finnish greek turkish british american",
  inputenc: "utf8 latin1",
  fontenc: "T1 T2A OT1 TS1",
  biblatex:
    "backend= style= citestyle= bibstyle= sorting= maxbibnames= maxcitenames= giveninits= doi= isbn= url= eprint= natbib= backref=",
  natbib:
    "numbers round square sort&compress authoryear super comma sectionbib",
  cleveref: "capitalise noabbrev nameinlink",
  siunitx:
    "separate-uncertainty= per-mode= group-digits= detect-all range-phrase= output-decimal-marker=",
  xcolor: "dvipsnames svgnames x11names table",
  caption:
    "font= labelfont= textfont= format= justification= labelsep= width= skip= position=",
  subcaption: "font= labelfont= labelformat= justification=",
  enumitem: "inline shortlabels",
  minted: "outputdir= cache= newfloat",
  todonotes: "disable textsize= colorinlistoftodos obeyFinal",
  microtype: "protrusion= expansion= tracking= activate= final",
  csquotes: "autostyle= style=",
  algpseudocode: "noend",
  algorithm2e: "ruled vlined linesnumbered lined boxed",
  glossaries: "acronym toc nonumberlist nopostdot",
  ulem: "normalem",
}

/** What commands take in brackets. */
export const commandOptions: Record<string, string> = {
  includegraphics:
    "width= height= scale= angle= page= trim= clip keepaspectratio draft",
  includepdf: "pages= scale= landscape= nup= pagecommand=",
  lstinputlisting:
    "language= caption= label= firstline= lastline= numbers= style= basicstyle= breaklines=",
  inputminted: "firstline= lastline= linenos fontsize= breaklines bgcolor=",
  printbibliography: "heading= title= type= keyword= notkeyword=",
  todo: "inline color= caption= noline",
}

/** What environments take in brackets. */
export const environmentOptions: Record<string, string> = {
  figure: "htbp t b h p H !t !htbp",
  table: "htbp t b h p H !t !htbp",
  algorithm: "htbp t b h p H",
  lstlisting:
    "language= caption= label= numbers= basicstyle= style= breaklines= firstnumber= frame=",
  minted: "linenos fontsize= breaklines bgcolor= frame= firstnumber=",
  frame: "fragile plain allowframebreaks t c b label= shrink noframenumbering",
  itemize: "noitemsep nosep label= leftmargin= itemsep=",
  enumerate: "noitemsep nosep label= leftmargin= itemsep= resume start=",
  description: "noitemsep nosep leftmargin= style= font=",
  tikzpicture:
    "scale= node\u00a0distance= baseline= remember\u00a0picture overlay >=stealth thick",
  axis: "xlabel= ylabel= title= xmin= xmax= ymin= ymax= grid= legend\u00a0pos= width= height= xmode= ymode= domain= samples=",
  tcolorbox: "title= colback= colframe= breakable boxrule= fonttitle=",
  minipage: "t c b",
}

/** What fits into the braces of some commands. */
export const values: Record<string, string> = {
  bibliographystyle:
    "plain unsrt alpha abbrv plainnat abbrvnat unsrtnat apalike ieeetr IEEEtran acm siam ACM-Reference-Format splncs04 elsarticle-num amsplain amsalpha",
  usetikzlibrary:
    "calc positioning arrows.meta shapes.geometric shapes.misc shapes.multipart decorations.pathreplacing decorations.pathmorphing decorations.markings patterns backgrounds fit matrix intersections quotes angles automata trees mindmap shadows spy external babel cd chains through topaths plotmarks tikzmark",
  usepgfplotslibrary:
    "groupplots fillbetween statistics dateplot polar colorbrewer",
  pagestyle: "plain empty headings myheadings fancy",
  thispagestyle: "plain empty headings fancy",
  pagenumbering: "arabic roman Roman alph Alph gobble",
  theoremstyle: "plain definition remark",
  usetheme:
    "Madrid default metropolis Berlin Boadilla CambridgeUS Copenhagen Frankfurt Singapore Warsaw AnnArbor Antibes Bergen Berkeley Darmstadt Goettingen Hannover Ilmenau JuanLesPins Luebeck Malmoe Marburg Montpellier PaloAlto Pittsburgh Rochester Szeged",
  usecolortheme:
    "default beaver dolphin crane seahorse whale orchid rose lily albatross beetle dove fly seagull spruce wolverine",
  floatstyle: "plain plaintop boxed ruled",
  selectlanguage: options.babel!,
  foreignlanguage: options.babel!,
}
const counters =
  "section subsection chapter page figure table equation footnote enumi enumii secnumdepth tocdepth part subsubsection paragraph MaxMatrixCols"
for (const command of [
  "setcounter",
  "addtocounter",
  "stepcounter",
  "refstepcounter",
  "arabic",
  "roman",
  "Roman",
  "alph",
  "Alph",
  "value",
  "numberwithin",
]) {
  values[command] = counters
}

export const colors =
  "red blue green black white gray orange yellow cyan magenta purple brown teal violet pink lime olive darkgray lightgray"
