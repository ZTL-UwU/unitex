# N3c. What CJK documents need from the engine

**In horizontal Chinese and Japanese documents, only the Lua code of their packages
still forbids an early stop.** With every Lua load accepted, `ctexart`, `ltjarticle`,
`ltjsarticle` and `ctexbeamer` now have risk 3: the two bits for Lua and
callbacks, which are for the driver's Lua policy to decide. Before, they had
67, 67, 579 and 67, and beamer had actions that forbade a stop on each frame.
After an edit on the first of four pages, all four may stop after page 1 or 2.
The other horizontal classes of `ctex` and `luatexja` in the survey have risk 3
too, and so have both packages in `article`.

This is engine 0.4.0. The driver still uses an older one and has to
[change little](#what-the-driver-has-to-change). The survey of the driver's part of
N3c says why this was needed, and the [contract](../../tooling/tex-engine/README.md#recording)
says what a host may rely on.

| Checked | Result |
| --- | --- |
| Small documents over two runs, [saved.mjs](../../tooling/tex-engine/test/saved.mjs) | 98 cases pass |
| The 902 pages of the three books | Lists, links, destinations, PDFs and auxiliary files as with 0.3.0 |
| Their records | Only the boundary differs. Without the two new digests of each language it is the same too |
| Risks of the books | 3 on every page, as before |
| 334 restores at random places in each book | No write to memory was missed, and all output is the same byte by byte |
| Time of a run | At most 0.4 % more instructions, 0.1 % between the fastest runs. In seconds no difference beyond noise |
| Two builds | The same bytes |

## User-defined whatsits

**What the state is.** An ID, a type and a value. LuaTeX knows six types: an
attribute list (97), a number (100), a Lua value (108), a node list (110), a
string (115) and tokens (116). It takes every other type for a number.

**Who changes it.** Only Lua: `node.new`, the fields `user_id`, `type` and
`value`, `node.direct.setdata`, and all that changes a node in a list. TeX
copies and frees them.

**Who reads it later.** Lua again, from a list that is still there: a box in a
register or in a group to be restored, the page that TeX fills, an insert or a
saved form.

**Why the record sees it.** All these lists go through one function,
`nodes()`. It now compares the ID, the type and what Lua gets as the value. A
node list is walked like any other, so its end and an empty list are distinct.
Tokens include the count of references, because Lua gets it as the first entry.
A box that a page only changes is compared again at its end, because
`tex.box` counts as a read.

**What still sets bit 64.** A Lua value, because it can be anything. A type that
was changed while the node had a value: a list can then hide behind a number, and
come back later. Another whatsit that gets this subtype, which leaves the fields
of the old one. More than 64 whatsits inside each other. Ruby of `luatexja` keeps
a Lua value and stays a risk.

**Lists that Lua broke.** Lua can free a node that a list still leads to, or
make a list lead back into itself. TeX hangs or fails too when it typesets such a
list, but it never walks one that only waits, nor any list of attributes at
shipout. The record does, and the host can't interrupt it there. So it checks each
node, stops at 1,000 lists inside each other, and visits at most four times
as many nodes as TeX's memory has words. A real list stays far below. At a bound it
sets bit 64 and walks nothing more in this run. This holds for every list that
waits, not only for those in user-defined whatsits, because it costs
[next to nothing](#time).

## Hyphenation

**What set the bit.** Each call of `\hyphenation`, `\patterns`,
`lang.hyphenation`, `lang.patterns` and the two that clear them, once the format is
loaded. A run never lost it again. So this was not about CJK:

| Document, risk with | 0.3.0 | 0.4.0 |
| --- | ---: | ---: |
| `babel` with German | 515 | 3 |
| `babel` with German, French and English | 515 | 3 |
| `polyglossia` with German and French | 515 | 3 |
| `\hyphenation` in the preamble | 515 | 3 |
| `\hyphenation` in the text | 515 | 3 |
| `\lefthyphenmin` in the text | 3 | 3 |

`babel` and `polyglossia` load the patterns of a language with Lua when a document
first asks for it. Only English comes with the format. `\lefthyphenmin` never set
the bit. It is a number of TeX with its own row, and each letter has the value
that it was typed with.

**What the state is.** For each language, a table of exceptions and the patterns.
Lua can clear both. A paragraph on any later page reads them, so they are in the
boundary.

**Exceptions** are compared as a table. The digest is a sum over the entries, each
with the word that TeX looks up and the text that the document gave. The word
matters, because the codes of `\hjcode` at that time decide it. A replaced entry
is taken out of the sum. So another order gives the same digest, and an
exception that comes back to what it was does too.

**Patterns** are compared by history: all that was loaded, byte for byte, and each
clearing. What LuaTeX builds from it depends on nothing else, not even on
`\hjcode`, which it applies when it looks a word up. Two ways to the same patterns
count as different, which can only make a stop later. So patterns loaded in the
text are no risk either. The digests start before the format is read, so they
include its patterns.

Bit 512 is free now. The code that changes these two states is all in
`texlang.c`. Lua could still reach the table of exceptions through
`debug.getregistry()`, and `lang.hyphenation()` lists the exceptions in an order that no
record compares. Both are for the Lua policy to refuse.

## Links that lead elsewhere

The action of a link is constant text once TeX has read it. The boundary already
compared it while the link waits in a box, and `record.links` on its page. Only
the adapter refused what it could not turn into a link. Now such a page has
`unfollowed`, a list with the place and the text of each, and that forbids nothing.

| In a document | Action | 0.3.0 | 0.4.0 |
| --- | --- | --- | --- |
| `\hyperlink`, `\ref`, `\cite`, table of contents | `goto name` | followed | followed |
| `\url`, `\href` to the web or mail | `/URI` | followed | followed |
| beamer's navigation, `\Acrobatmenu` | `/Named` | refused | not followed |
| `\href{other.pdf}`, with a page or a name | `/GoToR` | refused | not followed |
| `\href{run:…}` | `/Launch` | refused | not followed |
| Fields and buttons of forms | `/Widget` | refused | not followed |
| `/URI` with more keys or not in UTF-8 | `/URI` | refused | not followed |
| `goto` with `file`, `page` or `num` | `/GoTo`, `/GoToR` | risk 8 | not followed |
| An action that refers to an object, such as a script in one | any | refused | refused |
| An article thread | `/Thread` | risk 8 | risk 8 |

What an object has in it can change while the action stays the same, so a
reference is still refused. The adapter looks for one outside of strings, and
refuses text with a comment or an open string, which it might read wrongly.
Of a `goto`, LuaTeX writes the tokens after `page N`, and after `struct` with a
file, into the PDF as they are. The adapter looks for a reference in these only,
because the names are strings. `unfollowed` has all that LuaTeX read, also
`struct` and `newwindow`. A link that can be followed has only its destination.
Lua can set each field of an action by itself. If they don't fit together, such
as a number where a name should be, the record sets bit 64 and sends no text. It can't
tell a small number from a list of tokens, so with `goto num 50` and then a changed
`named_id` it reads what is there, as LuaTeX does too.

`goto num` leaves an open destination, which the boundary compares until the end.

## Tests

`saved.mjs` runs each document twice. The runs differ before page 1 only, and page
4 shows what was saved. The records have to block a stop after pages 1 to 3,
pages 1 to 3 have to be the same, page 4 has to differ, and once the state is
gone a stop has to be possible. It covers each type of value, an empty list, a
number and a dimension in nested lists, five places where a node can wait, a
change two pages after a box was saved, exceptions, patterns, two languages that
Lua makes, and twelve pairs of actions. Other cases reach the same state in two
ways, or have to set bit 64: lists that Lua broke in fifteen ways, too many levels, five
ways to change a subtype, and actions whose fields don't fit. A list of 100,000 nodes
must not set it.

To see that the tests notice what they are for, I took comparisons out.
Of the first 59 cases, 9 fail without the digests of languages. Without the values of whatsits
too, all cases that change only an ID or a value fail as well. 0.3.0 fails with
the first case.

## Time

Whole runs of the books in Node, 0.3.0 and 0.4.0 by turns, each in its own
process. Between equal runs the time varies by more than the 1 % that I
wanted to rule out, so I also counted the processor's instructions, three
times for each engine.

| Median | FPGA | Thesis | HoTT |
| --- | ---: | ---: | ---: |
| Instructions, 0.3.0, billions | 184.29 | 362.89 | 216.27 |
| Instructions, 0.4.0, billions | 184.57 | 362.82 | 217.09 |
| Difference | +0.15 % | −0.02 % | +0.38 % |
| Difference, fastest runs | +0.07 % | −0.02 % | +0.12 % |
| Difference in seconds | +1.8 % | −7.6 % | −2.9 % |
| Difference in seconds, fastest runs | +0.8 % | +0.6 % | −1.6 % |

The check of every node is part of this. The books load no patterns. I did not time a document that does.

## What is still a risk

- **Lua itself.** Bits 1 and 2 are as before. The state of `luatexja` and `ctex` in
  Lua tables is not in any record. The survey lists it.
  Neither are the properties that Lua can give a node.
- **The `attr` of a link.** LuaTeX writes these tokens into the PDF, and only the
  boundary compares them. This is as in 0.3.0. A preview shows nothing of them, and an
  export is a whole run.
- **A reference that Lua keeps.** If Lua changes a node in a saved box without
  asking for the box on that page, no row shows it. This is so for every kind of
  node. `luatexja` asks for the box each time.
- **Tagged PDF.** `\DocumentMetadata` gives risk 67, where 0.3.0 gave 35. Its Lua code turns
  whatsits that refer to an object into others for a while and back, and in between no
  record compares the object. That sets bit 64, which ends the walk before the node with
  waiting Lua code that sets bit 32.
- **Ruby and vertical text.** Ruby keeps a Lua value (bit 64). I tested no vertical
  document.

## What the driver has to change

- Take the engine 0.4.0 with its format, and the hashes in `pinned.ts`.
- `page.unfollowed` is optional. It does not have to be read. `cloneHostState` in
  `store.ts` copies the fields of a page one by one. Until it copies this one too, a
  page restored in its middle can miss some of these links.
- The preview could go to the next page for `/Named /N /NextPage`, or say that a
  link leads out of the document. That needs a place for it in the page format, which is
  not part of this.
