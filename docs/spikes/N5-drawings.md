# N5. Images and drawings in our own page lists

**No page of the three books needs the PDF any more.** Before, 163 of
their 902 pages did: 69 of the FPGA book, 43 of the thesis and 51 of the HoTT
book. The viewer now draws images, TikZ, pgfplots, Xy-pic, `tcolorbox`, beamer
and what documents write as PDF operators from the page's list. In our small
documents, 4 of 39 pages still come from the PDF, on purpose.

Part A is the engine (0.3.0), the format and the viewer. Part B is
[the driver](#the-driver), `packages/compiler-tex`. With it, the thesis page that
appeared 17 s after an edit takes 0.11 s.

| Checked | Result |
| --- | --- |
| Drawn pages against the PDF, Chromium | The small documents have no pixel that differs. In the books, 62 of 902 pages have some, at most 0.061 % of a page |
| Firefox, small documents | No pixel that differs |
| WebKit, small documents | 2 of 35 pages, only at the edges of lines |
| Lists of pages without images and drawings | The same bytes as 0.2.0 |
| PDFs, links, destinations and auxiliary files of the books | The same as 0.2.0 |
| Time of a run | No difference beyond noise |
| `packages/compiler-rtex` | Not changed, its tests and samples pass |

## What the pages contain

These are pages that needed the PDF with engine 0.2.0. A page counts in each
row that it has.

| | FPGA | Thesis | HoTT |
| --- | ---: | ---: | ---: |
| Pages | 263 | 177 | 462 |
| Needed the PDF | 69 | 43 | 51 |
| Images from PDF files | 64 | 0 | 0 |
| PNG images | 6 | 28 | 3 |
| Nothing but images | 69 | 21 | 3 |
| Paths | 0 | 21 | 48 |
| Lines, of these dashed | 0 | 17, 9 | 48, 5 |
| Filled areas | 0 | 15 | 5 |
| Clips | 0 | 13 | 3 |
| Transformations | 0 | 17 | 7 |
| Transparency | 0 | 1 | 0 |
| Only fonts for circles and slanted lines | 0 | 1 | 0 |

Images alone free 93 pages, and paths with their styles, clips and
transformations nearly all of the others. Small documents need more. Beamer uses
gradients and soft masks on every page, `tcolorbox` gradients and transparency,
and TikZ's shadows and fadings masks and groups. These are common enough to
support. Patterns came up on two pages of our own tests only.

## Design

The list has the PDF operators as the document wrote them. Beside them, it has
what the names in them stand for, and the content of saved boxes. A strict reader
in TypeScript turns the part of PDF that it knows into paths, styles,
transformations, gradients, masks and groups. The viewer draws those on a
canvas and never sees an operator.

The other way was to let the engine write paths. Then each new operator needs a
new engine, and the reader of untrusted data stays as large as it is, because a
document can load Lua code and write a list as it likes. This way, a list also
does not lose anything: what the reader learns later works with old engines.

- **A list is complete in itself.** Nothing in it refers to another page, to an
  object of the PDF, or to an image by its number. All of these can differ
  between two runs, and a run that stops early has not written most of them. PGF
  names its transparency settings in objects that come at the end of the
  document, so the engine reads PGF's macros instead.
- **An image is its file and page.** The driver sends each file once. The viewer
  keeps a picture of it for each size, as it did before.
- **Saved boxes are copied in.** A box that is used twice is there twice. This
  keeps the reader simple, and no book has a list of more than 100 KB.
- **Unknown means the PDF.** Everything that the reader does not know becomes an
  item `unknown`, and then the page is not drawn. Nothing is left out silently.

The format stays revision 1, with five new records that only our engine
writes. Lists of `packages/compiler-rtex` are read as before.
[format.ts](../../packages/compiler-api/src/display-list/format.ts) describes them.

LuaTeX tells Lua too little for this, so the patch has six functions for Lua,
and a repair: LuaTeX gave the word `data` instead of the operators of a
`\pdfliteral`, because of a condition that was there twice.
[The engine's README](../../tooling/tex-engine/README.md#drawings-in-page-lists)
describes them. Lua also did not know the 14 fonts that LaTeX loads into its
format, for the circles and slanted lines of `picture`. Now it does.

### What is drawn

- Images: PNG, JPEG and pages of PDFs, with `trim`, `clip`, `viewport`,
  turning and mirroring.
- Paths, both fill rules, clips, line widths, caps, joins, dashes.
- Grey, RGB and CMYK. Colour stacks, also inside of saved boxes.
- Opacity, all blend modes that a canvas has, and groups. If something in a group
  blends, the group has to be isolated.
- Gradients along a line and between circles inside each other.
- Soft masks by brightness, as fadings and shadows use them.
- Saved boxes, scaled too.

### What still comes from the PDF

| | Why |
| --- | --- |
| Patterns (`pattern=bricks`, smooth surfaces in pgfplots) | They need a small page of their own. They are the first to add if real documents have them |
| Text that a document writes with its own operators | Its fonts are unknown |
| Gradients with PostScript functions or meshes | Rare, and each needs its own arithmetic |
| Images inside of masks, JPEG 2000 and JBIG2 | Rare |
| Images with attributes or changed colours (`\pdfimageapplygamma`) | The file is not what the PDF shows |
| Optional content, knockout groups, turned pages (`/Rotate`), `pdf:` specials | Rare |
| Blend modes in a group that is not isolated, or in a mask | They mix with what is under the group, which a canvas of its own does not have |
| A saved box that leaves a colour or a transformation open | What it does to the page depends on LuaTeX's bookkeeping |
| A saved box that the PDF shows in another way than when it was saved | See [saved boxes](#saved-boxes) |
| Dashes on a line without a width that is stretched in one direction | A canvas cannot draw them as PDF defines them |
| Drawings beyond the limits | See [below](#hostile-and-heavy-lists) |

In our small documents these are the page with patterns, a smooth surface, text
by `Tr` and `Tc`, and a saved box that leaves a colour open.

Two differences are known and not caught:

- A PDF figure that uses blend modes without a group, or with one that isn't
  isolated, mixes with the page under it. The viewer draws each figure alone
  first, as it did before, so it mixes with nothing there.
- `\pdfvariable pagesattr` belongs to all pages, and LuaTeX writes it at the end.
  If a document turns its pages there after the first ones, only the lists from
  then on know.

### Saved boxes

LuaTeX writes a saved box only with the first page that uses it, unless it is
`\immediate`. The shared attributes and resources (`xformattr`,
`xformresources`) and the colours are those of that moment, which can be others
than when the box was saved. Lua sees the content only when it is saved. So the
engine compares: it takes a digest of these settings when the box is saved, and
again when the PDF gets it. If they differ, pages with this box come from the PDF.
Whether they do is part of what the record says about the box.

An open colour in a box also stays open in every box that is written after it.
LuaTeX does not start those stacks anew. The digest has them too.

### What stays from one page to the next

A page that is kept from the last run must not depend on something that only Lua
knows, because the record does not show it. These are all the tables and
variables of `page-list*.lua` and `pages.lua` that outlast a page:

| | Why a later page cannot be stale because of it |
| --- | --- |
| `forms`, the lists of saved boxes | A page that uses one, also as a mask or inside of another, asks LuaTeX about it. This makes the page depend on the box: its content, its attributes and resources, its size, and whether it is still as it was saved. The list has nothing else in it |
| `font_cache`, `descriptor_cache`, `vf_base_ids` | What a font number stands for. LuaTeX gives a number only once and does not change a font that is in use. The record compares each font by name, file, size and shape. A font that is loaded for the first time in one run only gives the later ones other numbers, and that blocks |
| `page` in `pages.lua` | Counts the pages. Pages are only compared at the same number |
| `active` and the attribute in `pages.lua` | Say which paragraph the host asked for. They go to the host beside the list, and are not in it |
| `RUN_FMT` | Formats for `string.pack`, the same for each length |

Four others are gone. The colour stacks (`page_stacks`, `page_colors`) and whether
one was left open (`are_forms_clean`) are now read from LuaTeX when a page
starts. `images` kept what LuaTeX says about an image, and now each page asks.
The rest of what a list needs is made new for each page. `test/drawings.mjs`
runs small documents twice, with one early edit: for images, saved boxes, masks,
PGF's transparency and colour stacks, a later page has to be the same or blocked.

## Is it the same as the PDF?

Each page was drawn twice at twice its size, from the list and by the viewer's
own PDF renderer. A pixel counts as different if its colour is nowhere in the
other picture within one pixel of the same place. Up to half of the contrast
around it is allowed. Both renderers place letters and thin lines on whole
pixels in their own way, so one pixel is what two correct drawings can differ.

| | Pages | With differences | Most pixels on a page | Of the page |
| --- | ---: | ---: | ---: | ---: |
| Small documents (14) | 35 | 0 | 0 | 0 |
| FPGA | 263 | 29 | 1,185 | 0.061 % |
| Thesis | 177 | 12 | 132 | 0.007 % |
| HoTT | 462 | 21 | 62 | 0.003 % |

A 15th document has what the review found: a restore at another place than its
save, lines without a width under a stretch, groups that end before their page,
and colours over a page break. Its two drawn pages have no difference in Chromium
and Firefox, and its other two, with boxes that change after they are saved, come
from the PDF.

The worst pages were looked at. Their differences are inside of figures: thin
lines and seams of a figure that is scaled as a picture, where the PDF renderer
scales its lines. The viewer drew images of the other engine this way before. On
the HoTT book's pages it is one or two pixels at a letter or a rule. No difference
came from a path, a gradient, a mask or a group.

In WebKit, 53 pixels on a page with turned images and 677 on one with
a shadow differ, all at edges that WebKit smooths differently. WebKit ran in
Playwright's container, because it does not start on the test computer itself.

Two documents, `drawings` and `pictures`, are recorded in
`packages/preview/samples/drawn`. The viewer's tests compare them with their
PDFs at 400 %, including where the words are, and new tests check the painter's
colours one by one.

## The record of what a page reads

What each page of the books reads is the same as with 0.2.0, except for one page of
the thesis: it uses transparency, so it reads the macro in which PGF names its
settings. The digest of the PDF's objects has other values, because it now covers
what a saved box looks like. The FPGA book has such boxes.

A changed picture changes the list, because its operators are in it. A changed
image file with the same name does not, so the driver has to look at the file,
which is among the files that the page read. Whether the PDF changes the colours of
images (`\pdfimageapplygamma`) is fixed when the PDF begins. The record has that.

## Measurements

One computer, side by side in turns. Runs are in Node.

| | 0.2.0 | 0.3.0 |
| --- | ---: | ---: |
| HoTT book, a run, two each | 16.43 s, 16.11 s | 16.23 s, 16.36 s |
| Of this, the lists | 1.47 s, 1.44 s | 1.45 s, 1.45 s |
| Lists of the FPGA book | 8,901,174 bytes | 8,911,678 bytes |
| Lists of the thesis | 5,770,285 bytes | 5,811,804 bytes |
| Lists of the HoTT book | 18,874,236 bytes | 18,900,822 bytes |
| Largest list | | 99,751 bytes |

No book here is without pictures, and HoTT comes closest: 411 of its 462
pages have none.

**Drawing** at twice the size, first time with loading the image, in Chromium:

| | 95 % of pages | Slowest | The same page from the PDF |
| --- | ---: | ---: | ---: |
| FPGA | 65 ms | 148 ms | 132 ms |
| Thesis | 31 ms | 65 ms | 48 ms |
| HoTT | 15 ms | 44 ms | 44 ms |

**Memory** of all of Chromium's processes at its peak, while up to 40 pages with
images or drawings were drawn one after the other. The first number is at twice
the size, the second at four times:

| | From lists, MiB | From the PDF, MiB |
| --- | ---: | ---: |
| FPGA | 596, 922 | 547, 877 |
| Thesis | 575, 850 | 598, 874 |
| HoTT | 520, 1,136 | 497, 842 |

This is one measurement each, without the editor and the engine.

**Lists in C** would save at most what the lists take now: about 0.55 of 12.5 s in
the FPGA book, and 1.4 of 16 s in the HoTT book.

## Hostile and heavy lists

A document can write any list. The reader refuses broken numbers and records,
names that nothing explains, more than 12 saved boxes in each other, and more than
4 layers or 3 masks. It estimates what a drawing costs before anything is drawn: the number
of items, the length of lines, each dash, the clips around each thing, and each
area with a weight for gradients, blend modes, groups and masks. Beyond that, the page comes from the
PDF.

Before these limits, a list of a few hundred KB kept a browser busy for up to
21 s, and one of them for more than 40 s. Now the worst that we made take about
0.25 s in Chromium, Firefox and WebKit, on a page of 600 to 800 by 800 to
1,067 pixels. A usual plot with 50,000 points stays within the limits: reading
takes 16 to 27 ms, and drawing it 56 to 78 ms, or 167 ms in WebKit. On a very
large page of 2,400 by 3,200 pixels, the worst took up to 0.5 s.

A dictionary that the reader does not understand is read once, not at each use,
and each unknown item counts. Before, a list with one long dictionary and
20,000 uses of it took 13 s to refuse, and now 0.07 s. 200 clips in each other
around 20,000 small areas took 1.8 s to draw, and now such a page comes from the
PDF. A mask's canvas is given back as soon as nothing can come back to it, not
at the end of the page, so at most 3 exist at once.

The tests cover broken operators, huge numbers, deep nesting, endless paths,
unknown names, and lists with each byte changed or cut off.

## The driver

**A page from its list is there as soon as TeX has finished it,** also with
images and drawings, while someone types and after an early stop. The driver
makes a PDF only if a page in view has something that the viewer
[cannot draw](#what-still-comes-from-the-pdf).

- **Before the class.** `start.lua` loads `page-list.lua` before the document
  class, so boxes that beamer's themes save in the preamble are known too. It
  runs again when the text begins, for everything else.
- **An image is named by its content,** the SHA-256 of its file. So the same
  picture under two names is one image, a moved one is not sent again, and each
  is sent once in a session. Its type comes from its first bytes, not its name.
- **A changed file** changes the page, although its list is the same. This also
  holds for pages that a run did not reach. The driver looks at the files that
  each page has used, and gives the page a new version. If a file was deleted,
  or the run itself wrote it, or it is damaged, the page comes from the PDF.
- **A page that nobody can show** makes the preview `incomplete` until it can be
  shown. This happens if it needs a PDF, but a fatal error prevents one. If the page
  has not changed, the last PDF is still right for it. If it has, the viewer
  keeps the old page, or gets an empty one if it has none.
- **An upload during a compile** counts from the next update on. Until then all
  pages show the old file.
- **A run does not stop early if an image file has changed.** The changed page is
  sent as fast as after typing, and the rest of the run follows.

These come from the PDF on purpose: CMYK JPEGs, because browsers and PDFs
turn their colours into others, and images of more than 2^27 pixels. Of a
PNG, only its structure and size are checked. If its compressed data is
damaged, the viewer finds out when it draws it.

The new format has two pieces of Lua code with another checksum, tables of
Unicode characters. They have the same content in another order, because the
format's build lists them in no fixed order. Without a review, no run would
have stopped early.

### Is it the same as a clean run?

| | Compared | Result |
| --- | --- | --- |
| Small documents (13), and the three books opened | Pages, images, links, destinations, exported PDF | No differences |
| 100 updates in each book, looked at after 50 and 100 | The same without the export | No differences |
| 14 families of small documents, 100 edits each | Pages, images and errors, after each early stop and at the end | No differences in 1,400 edits with 725 early stops, also with only 75 or 90 MB for checkpoints and no file |
| Drawn pages of the 15 documents of part A against the PDF | Pixels, Chromium | As in part A, no pixel that differs |
| All 930 pages of the three books against the PDF, from their lists | Pixels, Chromium | FPGA 29 pages, thesis 12 and HoTT 22 have some that differ, at most as many on a page as in part A |

Four of the families are new. In `drawings` a TikZ picture changes, or
text beside one. In `images` files change their colours, size and type, and
the text shows them in other ways. In `moves` pictures go to other pages, come
and go. In `boxes` images and text are in boxes that are saved on one page and used
on others. No page of them came from the PDF. `test/prove-generated.ts` runs
all 14.

All 171 browser tests of the driver pass in Chromium and Firefox. In WebKit on
Linux 170 pass. The other one reads the browser's own file system, which WebKit
does not offer there, so checkpoints in files are not tested in WebKit.

### Speed

The same measurement as in [N3b](N3b-live-edits.md#chromium), one visit each,
in Chromium with a normal window. "Mixed" is an article of 10 pages with a TikZ picture
and a PNG of 1.5 MB, both on the page where someone types.

| Document | First page / settled, s | N3b, s | Peak memory, MiB | N3b, MiB |
| --- | ---: | ---: | ---: | ---: |
| Article | 2.02 / 4.88 | 2.00 / 4.88 | 704 | 762 |
| Mixed | 2.09 / 4.88 | | 790 | |
| FPGA | 2.39 / 46.7 | 2.73 / 52.3 | 1,349 | 1,336 |
| Thesis | 2.68 / 124.4 | 2.66 / 137.9 | 1,540 | 1,527 |
| HoTT | 2.58 / 105.8 | 2.66 / 111.8 | 1,417 | 1,506 |

| Typing | First response, median / p95 ms | Repaint, median / p95 ms | N3b, repaint, ms | Stops in 100 updates |
| --- | ---: | ---: | ---: | ---: |
| Article | 278 / 310 | 278 / 310 | 295 / 335 | 99 |
| Mixed | 246 / 258 | 246 / 258 | | 99 |
| FPGA | 80 / 113 | 79 / 112 | 81 / 105 | 16 |
| Thesis | 121 / 243 | 120 / 243 | 16,977, once | 59 |
| HoTT | 81 / 106 | 81 / 106 | 87 / 114 | 57 |

In all of these visits, no page came from the PDF and none waited for it. The
edits without a repaint are spaces that change nothing on the page.

| Page with images or drawings | Repaint, median / p95 ms | N3b |
| --- | ---: | --- |
| Thesis, page 76, typing | 112 / 132 | 16,977 ms |
| Thesis, page 20, typing | 232 / 243 | Only at the end |
| FPGA, page 19, typing | 107 / 113 | Only at the end |
| Mixed, the TikZ picture is changed | 249 / 256 | |
| Mixed, the PNG file is replaced, 5 times | 271 / 301, settled after 607 / 662 | |

An article misses the target of 100 ms, as before N5: nearly all of the time is
TeX's, for the page after the cursor.

### Large images

| Private window | First page / settled, s | Peak memory, MiB | N3b, MiB |
| --- | ---: | ---: | ---: |
| Mixed | 2.94 / 7.08 | 1,048 | |
| Photos | 2.61 / 4.04 | 1,257 | |
| FPGA | 3.20 / 57.8 | 1,924 | 1,850 |
| Thesis | 3.27 / 145.0 | 1,880 | 1,901 |
| HoTT | 7.19 / 138.4 | 1,853 | 1,826 |

"Photos" has 40 pages with a JPEG each, 125 MB together. The page of this
measurement keeps the images, as the viewer does, but does not draw them.
In a normal window its peak is 1,097 MiB.

The three books were measured again on the final driver, while other work ran on
the computer. **The thesis is close to the goal of 2 GB,** without the editor and
the drawings of the viewer. Its visits had between 1,862 and 2,000 MiB. A smaller limit for what checkpoints keep in memory there would
help. See [below](#edits-in-private-windows).

- **Messages.** Each image is sent once: 9.5 MB for the FPGA book, 48.7 MB for the
  thesis and 1.2 MB for HoTT. A message ends after 8 MB of new images or 20
  pages. If the viewer has more than 64 MB of images that no page uses any more,
  the next settled preview replaces everything, and they are freed.
- **Checkpoints.** They have at most 224 MB, and the project's files counted fully. So
  a project with large images had hardly any checkpoints. The present files are in
  memory anyway, so now they take at most a quarter of that.
- **Uploads.** A new or replaced image was copied into every group of
  checkpoints that TeX's file system keeps. After eight uploads of 20 MB, 2 of 30
  checkpoints were left. Now the image is shared until a run writes to
  it, and 23 are left.
- **Replaced and deleted images** go away with the next run that starts from a
  checkpoint, except where a checkpoint has read them. After 15 replacements of a
  10 MB image, during edits on several pages, the checkpoints hold 2 of them, and
  none after it is deleted and the text edited once more.

### Edits in private windows

**Each further edit near the cursor now takes at most 0.42 s in a private window,**
median of a place, where it took up to 7.4 s. A visit has 65 typed edits at two
places. The first edit at a new place can still take seconds, because its
checkpoint has to be made.

| Typing, median ms | Private before, place 1 / 2 | Private now | Normal before | Normal now | Private peak before / now, MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| FPGA | 7,406 / 2,720 | 248 / 218 | 85 / 97 | 83 / 92 | 1,924 / 1,798 |
| FPGA, second visit | 6,430 / 1,903 | 237 / 223 | 98 / 102 | 85 / 93 | 1,933 / 1,849 |
| HoTT | 220 / 1,002 | 200 / 129 | 43 / 112 | 48 / 74 | 1,853 / 1,865 |
| Thesis | 163 / 1,986 | 142 / 422 | 127 / 326 | 115 / 238 | 1,880 / 1,850 |

Early stops are the same in all visits: 16 in FPGA, 59 in the thesis and 57 in
HoTT. Other work ran on the computer during the visits.

**The cause** was not the size of the limit. Two states of a book from far
places have little in common, and each takes about half of the room. So there is
room for the first checkpoint, one place and little else.

- The store protected the checkpoint of the last cursor until a new one was
  saved. After a jump, the old one took the room that the new one needed, so
  the new one was never saved.
- It also kept that checkpoint when an edit before it had made it useless. Then
  even edits at the same place began at page 1.
- If the protected one was gone, distances counted from the start of the document.
- A page that takes long to typeset counted more than one near the cursor.

**Now the store knows the page of the cursor,** and the one before the last jump.
Pages up to two before the cursor go last, those before the last place second to
last. A new checkpoint cannot take the room of one that matters more, except on
the way to the cursor. The cursor is where the newest edit is, and it stays known
in the runs for references and after somebody else has changed an earlier page.

Jumping back is fast if the place comes before the last edit and there is room.
An edit before a place makes its checkpoints useless, in any window.

A private window stays slower because all its checkpoints have to be compressed
or read through another process. While someone types without a pause of 0.3 s, a
run to a new place can get stuck at a page that takes longer than that. This
happened before too. It goes on at the next pause.

**A lower limit would do now.** In Node, with the same 256 MB for the file:

| Memory for checkpoints | FPGA, further edits begin | Thesis, further edits begin |
| --- | --- | --- |
| 224 MB, as now | On the page of the cursor or the one before | On the same page |
| 176 MB | The same | The same |
| 144 MB | The same | Up to 12 pages before (2.0 s) |

Pages late in a book need more, and HoTT was not tried. So 192 MB is the
proposal if the peak has to go down, by about 32 MB. The limit has not changed.

The visits before that also found a mistake of N3b: a second run from the first checkpoint
read the kernel's Lua code without the lines that watch its state, and no edit
after it stopped early. Private windows did this most. It is fixed, and all books
stop as often as in a normal window.

**Live edits (N3b):** lists of paragraphs have drawings too, but a paragraph
does not know where the page's corner is. Operators that count from there make
it unknown. TikZ does not write them.

**CJK documents (N4):** nothing special. Fonts are handled as before.

## Lines and source units

Lists of pages still have no lines. Their text is found by its place, which
works inside of drawings too.

- **Lines** look cheap. The code already writes them for paragraphs, and on a
  page it would do so for each line box that it passes. It needs a rule for which
  boxes are lines of text, and all expected lists change. Not tried.
- **Source units** are not cheap. Nodes do not say where they come from. LuaTeX's
  fields for SyncTeX could tell, but turning them on changes what the engine does
  for every node, so time and memory have to be measured first. Not tried.

## Not done

- Patterns, and what else [comes from the PDF](#what-still-comes-from-the-pdf).
- WebKit on a Mac.
- The app. It does not use the driver yet.
