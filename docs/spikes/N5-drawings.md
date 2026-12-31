# N5. Images and drawings in our own page lists

**No page of the three books needs the PDF any more.** Before, 163 of
their 902 pages did: 69 of the FPGA book, 43 of the thesis and 51 of the HoTT
book. The viewer now draws images, TikZ, pgfplots, Xy-pic, `tcolorbox`, beamer
and what documents write as PDF operators from the page's list. In our small
documents, 4 of 39 pages still come from the PDF, on purpose.

This is part A: the engine (0.3.0), the format and the viewer. The driver,
`packages/compiler-tex`, does not use it yet. [What it needs](#what-the-driver-needs)
is at the end.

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

## What the driver needs

1. **Files:** `start.lua` lists `page-list-drawings.lua`, and so does the test
   that checks the engine's files.
2. **Load `page-list.lua` before the document class.** It sees only the boxes
   that are saved after that. Beamer's themes save some in the preamble. Without
   this, their pages come from the PDF, which is right but slow.
3. **Images:** `pages.ts` no longer treats a page with an image as one for the
   PDF. For each entry of `list.images` it sends the file once, with an id from its
   content and a type from its first bytes, and fills `parts[].images`. If the
   file is missing or of another type, the page comes from the PDF.
4. **Changed image files:** a page gets a new version when one of its images has
   a new id, although its list is the same.
5. **Version 0.3.0** and its checksums, with its own format.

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
- The driver and the app: this is part B.
