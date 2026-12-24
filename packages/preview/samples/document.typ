// The document of the Typst and PDF samples. record.ts builds it four times,
// with other values for `step`:
//
// - start
// - edit: other words on page 1
// - grow: page 1 is taller too
// - insert: a page is added in front too
#let step = "start"
#let edited = step != "start"

#set document(title: "Tidal mixing in shallow estuaries")
#set page(width: 210mm, height: 297mm, margin: (x: 28mm, y: 30mm), numbering: "1")
#set text(font: "Liberation Sans", size: 10.5pt)
#set par(justify: true, leading: 0.72em, spacing: 1.3em)
#set heading(numbering: "1.1")
#show link: it => text(fill: rgb("#1d4ed8"), it)

#if step == "insert" [
  #heading(numbering: none)[Summary]
  This page was added in front of all others.
  #pagebreak()
]

#page(height: if step in ("grow", "insert") { 340mm } else { 297mm })[
  #text(20pt, weight: "bold")[Tidal mixing in shallow estuaries]

  #if edited [We measured salinity at eight stations.] else [We measured
    salinity and temperature at six stations.] Section 60 is on
  #link(<s60>)[page 60]. The data is at #link("https://example.org/tides")[example.org],
  and questions go to #link("mailto:tides@example.org")[the authors].

  #figure(
    image(bytes(
      "<svg xmlns='http://www.w3.org/2000/svg' width='280' height='100'>
      <path d='M20 4V88H272' fill='none' stroke='black'/>
      <path d='M20 60C60 0 90 0 130 50S210 100 270 30' fill='none' stroke='#2563eb' stroke-width='2'/>
      <path d='M20 75C60 25 90 25 130 65S210 95 270 50' fill='none' stroke='#dc2626' stroke-width='2'/>
      <text x='130' y='98' font-size='7' font-family='sans-serif'>Time (hours)</text></svg>",
    ), width: 80%),
    caption: [Salinity at mid depth over one tidal cycle.],
  )

  #rect(width: 100%, height: 18mm, fill: gradient.linear(blue, aqua, green))

  Mixing was strongest on the late ebb at every station.
]

#let subjects = ("The late ebb", "The early flood", "A neap tide", "The river", "Wind from the west", "A cold winter")
#let verbs = ("mixes", "slows", "lifts", "carries", "holds back", "spreads")
#let objects = ("the salt wedge", "warm surface water", "fine sediment", "the lower layer", "oxygen from the sea", "the plume")
#let places = ("near the mouth", "above the sill", "along the north bank", "in the narrow channel", "behind the dam", "at the head")
#let sentence(n) = [#subjects.at(calc.rem(n * 7 + 1, 6)) #verbs.at(calc.rem(n * 5 + int(n / 6), 6)) #objects.at(calc.rem(n * 11 + int(n / 5), 6)) #places.at(calc.rem(n + int(n / 7), 6)). ]

#for i in range(2, 101) [
  #if i > 2 { pagebreak() }
  = Section #i #label("s" + str(i))
  Station #i was visited every 45 minutes. See #link(label("s" + str(calc.max(2, i - 1))))[the section before].

  #for p in range(3) [
    #for s in range(6) { sentence(i * 31 + p * 7 + s) }

  ]
]
