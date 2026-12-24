export const START = "one\ntwo\nAAA|BBB\nfour\nfive";
const HEAD = "one\ntwo\n";
const TAIL = "\nfour\nfive";
const C = 11; // the caret, where the composition starts

export type Scenario = { name: string; before: string[]; after: [string, number?, number?][]; commit: string };
export const scenarios: Scenario[] = [
  { name: "pinyin", before: ["n", "ni"], after: [["ni h"], ["ni hao"]], commit: "你好" },
  { name: "pinyin-late", before: ["n", "ni", "ni h", "ni hao"], after: [], commit: "你好" },
  { name: "japanese", before: ["に", "にほ"], after: [["にほん"], ["にほんご"], ["日本語", 0, 3]], commit: "日本語" },
  { name: "cancel", before: ["n", "ni"], after: [["ni h"]], commit: "" },
];

/** One remote edit in the other client's text, where the composed text now has length `n`. */
export type Case = {
  name: string;
  edit: (n: number) => [number, number, string] | null;
  /** Accepted results. The first is the intended one. */
  want: (c: string) => string[];
};
const line = (l: string) => [HEAD + l + TAIL];
export const cases: Case[] = [
  { name: "no remote edit", edit: () => null, want: (c) => line(`AAA${c}BBB`) },
  { name: "insert on an earlier line", edit: () => [1, 0, "X"], want: (c) => [`oXne\ntwo\nAAA${c}BBB${TAIL}`] },
  { name: "new line above", edit: () => [4, 0, "X\n"], want: (c) => [`one\nX\ntwo\nAAA${c}BBB${TAIL}`] },
  { name: "insert on a later line", edit: (n) => [C + n + 5, 0, "X"], want: (c) => [`${HEAD}AAA${c}BBB\nfXour\nfive`] },
  { name: "same line, before", edit: () => [9, 0, "X"], want: (c) => line(`AXAA${c}BBB`) },
  { name: "same line, after", edit: (n) => [C + n + 2, 0, "X"], want: (c) => line(`AAA${c}BBXB`) },
  { name: "at the start of the composed text", edit: () => [C, 0, "X"], want: (c) => [...line(`AAAX${c}BBB`), ...line(`AAA${c}XBBB`)] },
  { name: "at the end of the composed text", edit: (n) => [C + n, 0, "X"], want: (c) => [...line(`AAA${c}XBBB`), ...line(`AAAX${c}BBB`)] },
  { name: "inside the composed text", edit: () => [C + 1, 0, "X"], want: (c) => [...line(`AAA${c}XBBB`), ...line(`AAAX${c}BBB`)] },
  { name: "delete the character before", edit: () => [C - 1, 1, ""], want: (c) => line(`AA${c}BBB`) },
  { name: "delete the character after", edit: (n) => [C + n, 1, ""], want: (c) => line(`AAA${c}BB`) },
  { name: "delete the composed text", edit: (n) => [C, n, ""], want: (c) => line(`AAA${c}BBB`) },
  { name: "delete it and both neighbours", edit: (n) => [C - 1, n + 2, ""], want: (c) => line(`AA${c}BB`) },
  { name: "join with the line above", edit: () => [7, 1, ""], want: (c) => [`one\ntwoAAA${c}BBB${TAIL}`] },
  { name: "split the line before it", edit: () => [9, 0, "\n"], want: (c) => line(`A\nAA${c}BBB`) },
  { name: "split the line at its end", edit: (n) => [C + n, 0, "\n"], want: (c) => [...line(`AAA${c}\nBBB`), ...line(`AAA\n${c}BBB`)] },
];
