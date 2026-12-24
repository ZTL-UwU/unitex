/**
 * The commands that people use, in our own words. One in each line: the name
 * without its backslash, its arguments, and what it does. What comes first in
 * a group is offered first. `!` marks what people type every day.
 *
 * Symbols are pairs of a name and its character.
 */
export type Mode = "text" | "maths" | "any"

interface Group {
  /** The package that has them. None for LaTeX itself. */
  from?: string
  mode: Mode
  lines?: string
  symbols?: string
}

export const groups: Group[] = [
  {
    mode: "text",
    lines: String.raw`
!section{title} Numbered heading
!subsection{title} Numbered heading, second level
!subsubsection{title} Numbered heading, third level
!paragraph{title} Heading at the start of a paragraph
!textbf{text} Bold
!textit{text} Italic
!texttt{text} Monospaced
!emph{text} Emphasis: italic, or upright within italic text
!item Next entry of a list`,
  },
  {
    from: "graphicx",
    mode: "text",
    lines: String.raw`
!includegraphics[options]{file} Picture from a file`,
  },
  {
    mode: "text",
    lines: String.raw`
!cite[note]{key} Citation
!caption[short]{text} Caption of a figure or table
!centering Centres what follows, as in a figure
!footnote{text} Footnote
!chapter{title} Numbered chapter, in books and reports
!part{title} Numbered part
!tableofcontents Table of contents
!maketitle Prints title, author and date
!title{text} Title of the document
!author{names} Authors, with \and between them
!date{text} Date of the document
!today Today's date
!usepackage[options]{package} Loads a package
!documentclass[options]{class} Kind of document
!input{file} Puts the content of another file here
!include{file} As \input, but on a new page
includeonly{files} Which \include files to build
!bibliography{files} Prints the references, from .bib files
!bibliographystyle{style} Style of the references
!newpage New page
!clearpage New page, after all waiting figures and tables
!newline New line
!noindent No indent for this paragraph
!hline Horizontal line in a table
!listoffigures List of figures
!listoftables List of tables
!appendix What follows is an appendix
!textsc{text} Small capitals
!underline{text} Underlined
section*{title} Heading without a number
subsection*{title} Heading without a number, second level
subsubsection*{title} Heading without a number, third level
subparagraph{title} Heading at the start of a paragraph, second level
paragraph*{title} Heading at the start of a paragraph, without a number
chapter*{title} Chapter without a number
part*{title} Part without a number
caption*{text} Caption without a number. Needs the caption package
textsf{text} Sans serif
textrm{text} Serif
textsl{text} Slanted
textup{text} Upright
textmd{text} Medium weight
textnormal{text} The font of the document
textsuperscript{text} Raised
textsubscript{text} Lowered
nocite{keys} Lists sources without citing them. * for all
and Between two authors
thanks{text} Footnote of the title
footnotemark[number] Only the mark of a footnote
footnotetext[number]{text} Only the text of a footnote
marginpar{text} Note in the margin
cleardoublepage New right-hand page
pagebreak[number] Page break, if it fits. 4 forces it
nopagebreak[number] No page break here
linebreak[number] Line break that keeps the line stretched
nolinebreak[number] No line break here
bigskip Large vertical space
medskip Medium vertical space
smallskip Small vertical space
!par Ends the paragraph
indent Indents this paragraph
raggedright Aligned to the left from here on
raggedleft Aligned to the right from here on
bfseries Bold from here on
itshape Italic from here on
scshape Small capitals from here on
slshape Slanted from here on
upshape Upright from here on
mdseries Medium weight from here on
ttfamily Monospaced from here on
sffamily Sans serif from here on
rmfamily Serif from here on
normalfont The font of the document from here on
tiny Smallest text size
scriptsize Very small text
footnotesize Text as small as footnotes
small Small text
normalsize Normal text size
large Large text
Large Larger text
LARGE Very large text
huge Huge text
Huge Largest text size
multicolumn{columns}{alignment}{text} Table cell over several columns
cline{from-to} Horizontal line under some columns
tabularnewline Ends a row of a table
verb Text exactly as typed, as in \verb|x|
mbox{text} Text that does not break
fbox{text} Text in a frame
makebox[width][alignment]{text} Box of a given width
framebox[width][alignment]{text} Framed box of a given width
parbox[position]{width}{text} Box with paragraphs
raisebox{height}{text} Moves text up or down
rule{width}{height} Filled rectangle
fontsize{size}{line distance} Text size in points. Needs \selectfont behind it
selectfont Applies the chosen font
bibitem[label]{key} Entry of a list of references written by hand
pagestyle{style} Header and footer: plain, empty or headings
thispagestyle{style} Header and footer of this page
pagenumbering{style} How pages are numbered, such as roman
index{entry} Entry for the index
makeindex Collects the entries for the index
printindex Prints the index. Needs the makeidx package
twocolumn Two columns from here on
onecolumn One column from here on
textbackslash A backslash
textasciitilde A tilde
textasciicircum A circumflex
textbar A vertical bar
textless A less-than sign
textgreater A greater-than sign
textellipsis An ellipsis
textendash An en dash
textemdash An em dash
textquoteleft Left single quotation mark
textquoteright Right single quotation mark
textquotedblleft Left double quotation mark
textquotedblright Right double quotation mark
textcopyright Copyright sign
textregistered Registered sign
texttrademark Trademark sign
textdegree Degree sign
texteuro Euro sign
textbullet Bullet
textperiodcentered Dot at half height
textvisiblespace A space that one can see
LaTeX The LaTeX logo
TeX The TeX logo
AtBeginDocument{code} Runs when the document begins
AtEndDocument{code} Runs when the document ends
makeatletter Allows @ in command names, as in packages
makeatother Ends \makeatletter
RequirePackage[options]{package} Loads a package, in a package or class
ProvidesPackage{name}[date and version] Names this package
ProvidesClass{name}[date and version] Names this class
NeedsTeXFormat{format}[date] Which LaTeX this needs
DeclareOption{option}{code} Option of a package or class
ProcessOptions Runs the options that were given
LoadClass[options]{class} Class that this one is based on
PassOptionsToPackage{options}{package} Adds options for a package that is loaded later
PassOptionsToClass{options}{class} Adds options for a class that is loaded later`,
  },
  {
    mode: "any",
    lines: String.raw`
!ref{label} Number of what has the label
!label{name} Name to refer to
!newcommand{\name}[arguments]{definition} Defines a command
!renewcommand{\name}[arguments]{definition} Defines an existing command again
!textwidth Width of the text
!linewidth Width of the line, also in columns and lists
!vspace{length} Vertical space
!hspace{length} Horizontal space
!pageref{label} Page of what has the label
!hfill Pushes apart what is left and right of it
!vfill Pushes apart what is above and below it
!quad Space as wide as the font's size
!qquad Twice the space of \quad
!setlength{\length}{value} Sets a length
!setcounter{counter}{value} Sets a counter
providecommand{\name}[arguments]{definition} Defines a command unless it exists
NewDocumentCommand{\name}{arguments}{definition} Defines a command, with argument types such as m and O{x}
RenewDocumentCommand{\name}{arguments}{definition} Defines an existing command again, with argument types
newenvironment{name}[arguments]{begin}{end} Defines an environment
renewenvironment{name}[arguments]{begin}{end} Defines an existing environment again
NewDocumentEnvironment{name}{arguments}{begin}{end} Defines an environment, with argument types
newtheorem{name}{title} Defines a theorem-like environment
newcounter{name} New counter
newlength{\name} New length
addtocounter{counter}{value} Adds to a counter
addtolength{\length}{value} Adds to a length
stepcounter{counter} Adds one to a counter
refstepcounter{counter} Adds one to a counter that \label can refer to
value{counter} Value of a counter, for calculations
vspace*{length} Vertical space, also at the top of a page
hspace*{length} Horizontal space, also at the start of a line
columnwidth Width of the column
textheight Height of the text
paperwidth Width of the page
paperheight Height of the page
parindent Indent of the first line of a paragraph
parskip Space between paragraphs
baselineskip Distance of two lines
baselinestretch Factor for the distance of lines
linespread{factor} Factor for the distance of lines
itemsep Space between entries of a list
tabcolsep Half of the space between table columns
arraystretch Factor for the height of table rows
fboxsep Space inside of a frame
fboxrule Thickness of a frame
topsep Space above and below a list
columnsep Space between text columns
textfloatsep Space between text and figures
floatsep Space between figures
abovecaptionskip Space above a caption
belowcaptionskip Space below a caption
protect Keeps a command from being replaced too early
phantom{text} Space as large as the text
hphantom{text} Space as wide as the text
vphantom{text} Space as high as the text
def Defines a command as plain TeX does
let Gives a command another name
dag † as a footnote mark
S Section sign
dots Three dots
ldots Three dots at the bottom`,
  },
  {
    mode: "text",
    lines: String.raw`
arabic{counter} Counter as 1, 2, 3
roman{counter} Counter as i, ii, iii
Roman{counter} Counter as I, II, III
alph{counter} Counter as a, b, c
Alph{counter} Counter as A, B, C`,
  },
  {
    mode: "maths",
    lines: String.raw`
!frac{numerator}{denominator} Fraction
!sqrt[degree]{x} Root
!sum Sum
!int Integral
!prod Product
!lim Limit
!mathbf{x} Bold
!mathrm{x} Upright
!mathcal{X} Calligraphic
!hat{x} Hat
!bar{x} Bar
!vec{x} Arrow
!tilde{x} Tilde
!dot{x} Dot: first derivative
!ddot{x} Two dots: second derivative
!overline{x} Line above
!log Logarithm
!ln Natural logarithm
!exp Exponential function
!sin Sine
!cos Cosine
!tan Tangent
!max Maximum
!min Minimum
!widehat{x} Wide hat
!widetilde{x} Wide tilde
!underbrace{x}_{text} Brace below, with a text
!overbrace{x}^{text} Brace above, with a text
mathit{x} Italic
mathsf{x} Sans serif
mathtt{x} Monospaced
mathnormal{x} The usual maths font
sup Supremum
inf Infimum
limsup Upper limit
liminf Lower limit
det Determinant
dim Dimension
ker Kernel
deg Degree
gcd Greatest common divisor
arg Argument
Pr Probability
hom Homomorphisms
cot Cotangent
sec Secant
csc Cosecant
arcsin Inverse sine
arccos Inverse cosine
arctan Inverse tangent
sinh Hyperbolic sine
cosh Hyperbolic cosine
tanh Hyperbolic tangent
coth Hyperbolic cotangent
bmod Modulo, between two numbers
pmod{n} Modulo, in parentheses
oint Contour integral
coprod Coproduct
bigcup Large union
bigcap Large intersection
bigoplus Large direct sum
bigotimes Large tensor product
bigvee Large or
bigwedge Large and
bigsqcup Large disjoint union
underline{x} Line below
acute{x} Acute accent
grave{x} Grave accent
breve{x} Breve
check{x} Caron
mathring{x} Ring
overrightarrow{AB} Long arrow above
overleftarrow{AB} Long arrow above, to the left
stackrel{above}{relation} One sign above a relation
displaystyle As large as in a displayed formula
textstyle As large as within text
scriptstyle As small as an index
limits Puts indices above and below
nolimits Puts indices beside
left Bracket that grows. Needs \right
right Closes \left
middle Sign between \left and \right that grows
big Slightly larger bracket
Big Larger bracket
bigg Much larger bracket
Bigg Largest bracket
nonumber No number for this line
mathop{x} Treats it as an operator
mathbin{x} Treats it as a binary operator
mathrel{x} Treats it as a relation
boldmath Bold formulas from here on`,
    symbols: String.raw`
!alpha α !beta β !gamma γ !delta δ !epsilon ϵ !varepsilon ε !zeta ζ !eta η
!theta θ !iota ι !kappa κ !lambda λ !mu μ !nu ν !xi ξ !pi π !rho ρ !sigma σ
!tau τ !upsilon υ !phi ϕ !varphi φ !chi χ !psi ψ !omega ω
!Gamma Γ !Delta Δ !Theta Θ !Lambda Λ !Xi Ξ !Pi Π !Sigma Σ !Upsilon Υ !Phi Φ
!Psi Ψ !Omega Ω vartheta ϑ varpi ϖ varrho ϱ varsigma ς
!in ∈ !infty ∞ !partial ∂ !nabla ∇ !cdot ⋅ !times × !leq ≤ !geq ≥ !neq ≠
!approx ≈ !equiv ≡ !sim ∼ !to → !rightarrow → !Rightarrow ⇒ leftarrow ←
!mapsto ↦ !forall ∀ !exists ∃ !subset ⊂ !subseteq ⊆ !cup ∪ !cap ∩ !pm ±
!ldots … !cdots ⋯ !notin ∉ !ll ≪ !gg ≫ !propto ∝ !otimes ⊗ !oplus ⊕ !langle ⟨
!rangle ⟩ !ell ℓ !circ ∘ !le ≤ !ge ≥ !ne ≠
mp ∓ div ÷ ast ∗ star ⋆ bullet ∙ odot ⊙ ominus ⊖ oslash ⊘ dagger † ddagger ‡
amalg ⨿ setminus ∖ wr ≀ uplus ⊎ sqcap ⊓ sqcup ⊔ vee ∨ wedge ∧ lor ∨ land ∧
diamond ⋄ bigtriangleup △ bigtriangledown ▽ triangleleft ◃ triangleright ▹
cong ≅ simeq ≃ asymp ≍ doteq ≐ prec ≺ succ ≻ preceq ⪯ succeq ⪰ supset ⊃
supseteq ⊇ sqsubseteq ⊑ sqsupseteq ⊒ ni ∋ perp ⟂ mid ∣ parallel ∥ vdash ⊢
dashv ⊣ models ⊨ bowtie ⋈ smile ⌣ frown ⌢ lnot ¬ neg ¬ top ⊤ bot ⊥
emptyset ∅ hbar ℏ imath ı jmath ȷ Re ℜ Im ℑ wp ℘ aleph ℵ angle ∠ prime ′
surd √ triangle △ flat ♭ natural ♮ sharp ♯ clubsuit ♣ diamondsuit ♢
heartsuit ♡ spadesuit ♠ vdots ⋮ ddots ⋱ cdotp ⋅ colon : gets ← owns ∋
Leftarrow ⇐ leftrightarrow ↔ Leftrightarrow ⇔ iff ⟺ longrightarrow ⟶
Longrightarrow ⟹ longleftarrow ⟵ Longleftarrow ⟸ longleftrightarrow ⟷
Longleftrightarrow ⟺ longmapsto ⟼ hookrightarrow ↪ hookleftarrow ↩ uparrow ↑
downarrow ↓ Uparrow ⇑ Downarrow ⇓ updownarrow ↕ Updownarrow ⇕ nearrow ↗
searrow ↘ swarrow ↙ nwarrow ↖ rightharpoonup ⇀ rightharpoondown ⇁
leftharpoonup ↼ leftharpoondown ↽ rightleftharpoons ⇌
lceil ⌈ rceil ⌉ lfloor ⌊ rfloor ⌋ vert | Vert ‖ lbrace {
backslash \ rbrace }`,
  },
  {
    from: "amsmath",
    mode: "maths",
    lines: String.raw`
!text{text} Text within a formula
!dfrac{numerator}{denominator} Fraction as large as in a displayed formula
!tfrac{numerator}{denominator} Fraction as small as within text
!binom{n}{k} Binomial coefficient
!iint Double integral
!iiint Triple integral
!boxed{formula} Formula in a frame
!operatorname{name} Name of a function, set upright
!tag{text} Own number for this line
!notag No number for this line
!substack{lines} Several lines below a sum
!intertext{text} Text between the lines of an aligned formula
dbinom{n}{k} Large binomial coefficient
tbinom{n}{k} Small binomial coefficient
cfrac{numerator}{denominator} Continued fraction
operatorname*{name} Name of a function with limits below
overset{above}{sign} One sign above another
underset{below}{sign} One sign below another
sideset{left}{right} Indices around a sum
xrightarrow[below]{above} Arrow as long as its text
xleftarrow[below]{above} Arrow to the left as long as its text
idotsint Several integrals with dots
dddot{x} Three dots: third derivative
lvert Left bar, as in an absolute value
rvert Right bar
lVert Left double bar, as in a norm
rVert Right double bar
mspace{length} Space in maths units
shoveleft{formula} Moves a line of multline to the left
shoveright{formula} Moves a line of multline to the right
smash{x} Ignores its height
dotsc Dots between commas
dotsb Dots between operators
dotsm Dots in a product
dotsi Dots between integrals
implies Implies, with space around
impliedby Is implied by, with space around`,
  },
  {
    from: "amsmath",
    mode: "any",
    lines: String.raw`
!eqref{label} Number of an equation, in parentheses
DeclareMathOperator{\name}{text} Defines a function name
DeclareMathOperator*{\name}{text} Defines a function name with limits below
numberwithin{counter}{within} Numbers equations within sections
allowdisplaybreaks Lets formulas continue on the next page`,
  },
  {
    from: "amsfonts",
    mode: "maths",
    lines: String.raw`
!mathbb{X} Blackboard bold, as for the real numbers
!mathfrak{X} Fraktur`,
  },
  {
    from: "amssymb",
    mode: "maths",
    symbols: String.raw`
!leqslant ⩽ !geqslant ⩾ !varnothing ∅ !therefore ∴ !because ∵ !nexists ∄
!lesssim ≲ !gtrsim ≳ !subsetneq ⊊ supsetneq ⊋ nsubseteq ⊈ nsupseteq ⊉ square □
blacksquare ■ lozenge ◊ checkmark ✓ complement ∁ eth ð mho ℧ hslash ℏ
blacktriangle ▲ bigstar ★ measuredangle ∡ sphericalangle ∢ triangleq ≜
approxeq ≊ thicksim ∼ backsim ∽ curlyeqprec ⋞ curlyeqsucc ⋟ nleq ≰ ngeq ≱
nmid ∤ nparallel ∦ ncong ≇ nsim ≁ nvdash ⊬ vDash ⊨ Vdash ⊩ nrightarrow ↛
nleftarrow ↚ nRightarrow ⇏ rightleftarrows ⇄ rightrightarrows ⇉ upharpoonright ↾
rightsquigarrow ⇝ twoheadrightarrow ↠ rightarrowtail ↣ circlearrowright ↻
circlearrowleft ↺ leftrightharpoons ⇋ ltimes ⋉ rtimes ⋊ boxtimes ⊠ boxplus ⊞
boxminus ⊟ boxdot ⊡ circledast ⊛ curlyvee ⋎ curlywedge ⋏ Cup ⋓ Cap ⋒ Subset ⋐
Supset ⋑ ulcorner ⌜ urcorner ⌝ llcorner ⌞ lrcorner ⌟ digamma ϝ beth ℶ gimel ℷ`,
  },
  {
    from: "mathtools",
    mode: "maths",
    lines: String.raw`
coloneqq Is defined as
eqqcolon Defines what is on the right
mathclap{x} Text without width, below a sum
prescript{above}{below}{x} Indices on the left
underbracket{x} Bracket below
overbracket{x} Bracket above`,
  },
  {
    from: "mathtools",
    mode: "text",
    lines: String.raw`
DeclarePairedDelimiter{\name}{left}{right} Defines brackets such as \abs`,
  },
  {
    from: "bm",
    mode: "maths",
    lines: String.raw`
!bm{x} Bold, also for Greek letters`,
  },
  {
    from: "amsthm",
    mode: "text",
    lines: String.raw`
theoremstyle{style} Look of theorems: plain, definition or remark
newtheorem*{name}{title} Defines a theorem-like environment without numbers
qedhere Puts the end mark of a proof here
qedsymbol End mark of a proof`,
  },
  {
    from: "physics",
    mode: "maths",
    lines: String.raw`
dv{f}{x} Derivative
pdv{f}{x} Partial derivative
dd{x} Differential
bra{x} Bra
ket{x} Ket
braket{a}{b} Inner product
expval{A} Expectation value
abs{x} Absolute value
norm{x} Norm
grad Gradient
curl Curl`,
  },
  {
    from: "graphicx",
    mode: "text",
    lines: String.raw`
graphicspath{{folder/}} Folders with pictures
scalebox{factor}{content} Scales its content
resizebox{width}{height}{content} Scales its content to a size. ! keeps the ratio
rotatebox{angle}{content} Turns its content`,
  },
  {
    from: "hyperref",
    mode: "text",
    lines: String.raw`
!href{address}{text} Link
!autoref{label} Number with its kind, such as "Figure 3"
!nameref{label} Title of what has the label
hyperref[label]{text} Link to a label
hypersetup{options} Options of links and of the PDF file
phantomsection Place that \label can refer to
texorpdfstring{text}{plain text} Different text for the PDF's bookmarks
pdfbookmark[level]{text}{name} Bookmark in the PDF`,
  },
  {
    from: "url",
    mode: "text",
    lines: String.raw`
!url{address} Web address that can break across lines`,
  },
  {
    from: "cleveref",
    mode: "any",
    lines: String.raw`
!cref{labels} Number with its kind, such as "fig. 3"
!Cref{labels} As \cref, at the start of a sentence
cpageref{labels} Page with the word "page"
crefrange{first}{last} Range, such as "figs. 3 to 5"
crefname{kind}{one}{several} Words that \cref uses`,
  },
  {
    from: "booktabs",
    mode: "text",
    lines: String.raw`
!toprule Line at the top of a table
!midrule Line below the head of a table
!bottomrule Line at the bottom of a table
cmidrule{from-to} Line under some columns
addlinespace[height] Space between rows`,
  },
  {
    from: "multirow",
    mode: "text",
    lines: String.raw`
multirow{rows}{width}{text} Table cell over several rows. * for its own width`,
  },
  {
    from: "caption",
    mode: "text",
    lines: String.raw`
captionof{kind}{text} Caption outside of a figure or table
captionsetup[kind]{options} Look of captions`,
  },
  {
    from: "subcaption",
    mode: "text",
    lines: String.raw`
subcaption{text} Caption of a part of a figure
subcaptionbox{caption}{content} Part of a figure with its caption
subref{label} Letter of a part of a figure`,
  },
  {
    from: "xcolor",
    mode: "any",
    lines: String.raw`
!textcolor{color}{text} Text in a colour
color{color} This colour from here on
colorbox{color}{text} Text on a colour
fcolorbox{frame}{color}{text} Text on a colour, with a frame
definecolor{name}{model}{values} Defines a colour, such as with the model HTML
colorlet{name}{color} Name for a mix of colours
pagecolor{color} Colour of the page`,
  },
  {
    from: "geometry",
    mode: "text",
    lines: String.raw`
geometry{options} Margins and page size
newgeometry{options} Other margins from here on
restoregeometry Ends \newgeometry`,
  },
  {
    from: "natbib",
    mode: "text",
    lines: String.raw`
!citet[note]{key} Citation in the text: Knuth (1984)
!citep[note]{key} Citation in parentheses: (Knuth, 1984)
citealt{key} As \citet, without parentheses
citealp{key} As \citep, without parentheses
citeauthor{key} Only the authors
citeyear{key} Only the year
citeyearpar{key} Only the year, in parentheses
Citet{key} As \citet, at the start of a sentence
Citep{key} As \citep, at the start of a sentence
setcitestyle{options} Look of citations`,
  },
  {
    from: "biblatex",
    mode: "text",
    lines: String.raw`
!addbibresource{file} Adds a .bib file
!printbibliography[options] Prints the references
!parencite[note]{key} Citation in parentheses
!textcite[note]{key} Citation in the text: Knuth (1984)
!autocite[note]{key} Citation as the style wants it
footcite[note]{key} Citation in a footnote
citeauthor{key} Only the authors
citeyear{key} Only the year
citetitle{key} Only the title
fullcite{key} The whole entry
supercite{key} Citation as a raised number`,
  },
  {
    from: "siunitx",
    mode: "any",
    lines: String.raw`
!qty{number}{unit} Number with a unit
!unit{unit} Unit
!num{number} Number, such as 1.2e3
!SI{number}{unit} Number with a unit, in older versions
!si{unit} Unit, in older versions
ang{degrees} Angle
qtyrange{from}{to}{unit} Range of numbers with a unit
qtylist{numbers}{unit} Several numbers with a unit
numrange{from}{to} Range of numbers
sisetup{options} Options of numbers and units
DeclareSIUnit{\name}{unit} Defines a unit`,
  },
  {
    from: "listings",
    mode: "text",
    lines: String.raw`
lstinputlisting[options]{file} Program code from a file
lstinline Program code within text, as in \lstinline|x|
lstset{options} Look of program code
lstdefinestyle{name}{options} Named look of program code`,
  },
  {
    from: "minted",
    mode: "text",
    lines: String.raw`
mintinline{language}{code} Program code within text
inputminted[options]{language}{file} Program code from a file
setminted{options} Look of program code
usemintedstyle{style} Colours of program code`,
  },
  {
    from: "tikz",
    mode: "text",
    lines: String.raw`
!tikz Small drawing within text
!usetikzlibrary{libraries} Loads parts of TikZ
!draw Draws a path
!node[options]{text} Text in a drawing
!path A path that is not drawn
!fill Fills a path
!filldraw Fills and draws a path
!coordinate Names a point
!foreach Repeats, as in \foreach \x in {1,...,5}
tikzset{options} Styles for drawings
clip Cuts off what is outside of a path
shade Fills a path with a gradient
pgfmathsetmacro{\name}{formula} Calculates a number
matrix Nodes in rows and columns`,
  },
  {
    from: "pgfplots",
    mode: "text",
    lines: String.raw`
!addplot[options] Adds a curve
!addlegendentry{text} Text for the last curve
legend{texts} Texts for all curves
pgfplotsset{options} Options of plots`,
  },
  {
    from: "beamer",
    mode: "text",
    lines: String.raw`
!frametitle{title} Title of the slide
!framesubtitle{title} Second title of the slide
!pause Shows the rest one step later
!usetheme{theme} Look of the slides
!usecolortheme{theme} Colours of the slides
!only<steps>{content} Only there in these steps
!onslide<steps>{content} Visible in these steps
!alert{text} Highlighted
!institute{text} Institution of the authors
uncover<steps>{content} Visible in these steps
visible<steps>{content} Visible in these steps
alt<steps>{then}{otherwise} One of two contents
structure{text} Text in the colour of the theme
titlepage Content of the title slide
usefonttheme{theme} Fonts of the slides
setbeamertemplate{element}{template} Changes a part of the slides
setbeamercolor{element}{options} Changes a colour
setbeamerfont{element}{options} Changes a font
subtitle{text} Second title of the talk
logo{content} Logo on every slide
AtBeginSection{content} Slide before each section
note{text} Note for the speaker`,
  },
  {
    from: "fancyhdr",
    mode: "text",
    lines: String.raw`
fancyhead[places]{text} Header, such as with [L]
fancyfoot[places]{text} Footer
fancyhf{} Empties header and footer
lhead{text} Left header
chead{text} Header in the middle
rhead{text} Right header
lfoot{text} Left footer
cfoot{text} Footer in the middle
rfoot{text} Right footer`,
  },
  {
    from: "enumitem",
    mode: "text",
    lines: String.raw`
setlist[level]{options} Look of all lists
newlist{name}{kind}{depth} Defines a list`,
  },
  {
    from: "setspace",
    mode: "text",
    lines: String.raw`
singlespacing Single line distance
onehalfspacing One and a half times the line distance
doublespacing Double line distance`,
  },
  {
    from: "csquotes",
    mode: "text",
    lines: String.raw`
!enquote{text} Quotation marks of the document's language`,
  },
  {
    from: "babel",
    mode: "text",
    lines: String.raw`
selectlanguage{language} This language from here on
foreignlanguage{language}{text} Text in another language`,
  },
  {
    from: "fontspec",
    mode: "text",
    lines: String.raw`
setmainfont[options]{font} Font of the text
setsansfont[options]{font} Sans serif font
setmonofont[options]{font} Monospaced font
newfontfamily{\name}{font} Defines a command for a font`,
  },
  {
    from: "unicode-math",
    mode: "any",
    lines: String.raw`
setmathfont[options]{font} Font of formulas
symbf{x} Bold symbol
symbb{X} Blackboard bold symbol
symcal{X} Calligraphic symbol`,
  },
  {
    from: "algpseudocode",
    mode: "text",
    lines: String.raw`
State Next line of an algorithm
If{condition} Begins an if
Else Otherwise
ElsIf{condition} Otherwise, if
EndIf Ends an if
For{range} Begins a loop
EndFor Ends a loop
While{condition} Begins a loop with a condition
EndWhile Ends a loop with a condition
Return Returns a value
Require What the algorithm needs
Ensure What the algorithm guarantees
Function{name}{arguments} Begins a function
EndFunction Ends a function
Procedure{name}{arguments} Begins a procedure
EndProcedure Ends a procedure
Comment{text} Comment at the end of a line
Call{name}{arguments} Calls a function`,
  },
  {
    from: "glossaries",
    mode: "text",
    lines: String.raw`
!gls{key} Term or abbreviation
glspl{key} Several of a term
Gls{key} Term at the start of a sentence
newacronym{key}{short}{long} Defines an abbreviation
newglossaryentry{key}{options} Defines a term
makeglossaries Prepares the list of terms
printglossaries Prints the lists of terms
acrshort{key} Only the abbreviation
acrlong{key} Only the long form
acrfull{key} Long form with the abbreviation`,
  },
  {
    from: "todonotes",
    mode: "text",
    lines: String.raw`
!todo[options]{text} Note in the margin about what is missing
missingfigure{text} Place for a figure that is missing
listoftodos List of all notes`,
  },
  {
    from: "lipsum",
    mode: "text",
    lines: String.raw`
lipsum[paragraphs] Filler text`,
  },
  {
    from: "pdfpages",
    mode: "text",
    lines: String.raw`
includepdf[options]{file} Pages of a PDF file`,
  },
  {
    from: "subfiles",
    mode: "text",
    lines: String.raw`
subfile{file} Chapter that can also be built alone`,
  },
  {
    from: "microtype",
    mode: "text",
    lines: String.raw`
microtypesetup{options} Options of microtype
textls[amount]{text} Text with more space between letters`,
  },
  {
    from: "float",
    mode: "text",
    lines: String.raw`
newfloat{name}{placement}{extension} Defines a kind of figure
floatstyle{style} Look of new kinds of figures`,
  },
]

/** Units of siunitx, only offered where a unit belongs. */
export const units = String.raw`
metre m second s kilogram kg gram g ampere A kelvin K mole mol candela cd
hertz Hz newton N pascal Pa joule J watt W coulomb C volt V farad F ohm Ω
siemens S tesla T henry H weber Wb degreeCelsius °C degree ° radian rad litre L
minute min hour h day d bar bar electronvolt eV percent % becquerel Bq gray Gy
sievert Sv lumen lm lux lx tonne t hectare ha dalton Da
kilo k mega M giga G tera T centi c milli m micro µ nano n pico p femto f deci d
per / squared ² cubed ³ square ² cubic ³ tothe ^`
