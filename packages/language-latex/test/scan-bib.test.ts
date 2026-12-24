import { expect, test } from "vitest"

import { scanBib, summarize } from "../src/scan-bib.ts"

const read = (text: string) =>
  scanBib(text).map((entry) => ({ key: entry.key, ...summarize(entry) }))

test("reads what people write", () => {
  expect(
    read(String.raw`
@string{jpo = "Journal"}
@comment{ignored, title={x}}
@Article{osborn:1980,
  author = "Osborn, Thomas R.", title = {Estimates of the {Local} Rate, and
    more},
  journal = jpo # " B", volume = 10, year = 1980,
}
@book(knuth, author = {Donald E. Knuth and Plass, Michael}, year = {1984})
@misc{who, author = {{World Health Organization} and M{\"u}ller, J. and others},
  date = {2021-03-04}, title={A = {b}}}
@inproceedings{old, author={Ludwig van Beethoven}, year=1800}
`)
  ).toMatchObject([
    {
      key: "osborn:1980",
      short: "Osborn 1980",
      title: "Estimates of the Local Rate, and more",
      source: "jpo B",
      year: "1980",
    },
    { key: "knuth", short: "Knuth and Plass 1984" },
    {
      key: "who",
      short: "World Health Organization et al. 2021",
      title: "A = b",
    },
    { key: "old", short: "van Beethoven 1800" },
  ])
})

test("an entry that is half typed does not hide the next", () => {
  for (const broken of [
    "@article{",
    "@article{x",
    "@article{x, author = {Un",
    '@article{x, title = "No end',
    "@article{x, author",
    "@",
  ]) {
    const entries = read(`${broken}\n\n@book{good, title = {Fine}}`)
    expect(entries.at(-1), broken).toMatchObject({ key: "good", title: "Fine" })
  }
})
