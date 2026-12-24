const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Offsets in the text at a space between two plain words, and just inside inline maths. */
function places(text) {
  const prose = [];
  const math = [];
  let at = 0;
  let environment = 0;
  for (const line of text.split("\n")) {
    if (/\\begin\{(?!document|abstract)/.test(line)) environment++;
    if (environment === 0 && /^[A-Z][^%\\]{40,}/.test(line)) {
      let depth = 0;
      let dollar = false;
      for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (char === "\\") { i++; continue; }
        if (char === "%") break;
        if (char === "{") depth++;
        else if (char === "}") depth--;
        else if (char === "$") {
          dollar = !dollar;
          if (dollar && line[i + 1] !== "$" && depth === 0) math.push(at + i + 1);
        } else if (char === " " && depth === 0 && !dollar && /[a-z]{2}/.test(line.slice(i - 2, i)) && /[a-z]{2}/.test(line.slice(i + 1, i + 3))) prose.push(at + i);
      }
    }
    if (/\\end\{(?!document|abstract)/.test(line)) environment = Math.max(0, environment - 1);
    at += line.length + 1;
  }
  return { prose, math };
}
const lineOf = (text, offset) => text.slice(0, offset).split("\n").length;
const endOfLine = (text, offset) => { const end = text.indexOf("\n", offset); return end < 0 ? text.length : end; };

/**
 * About 500 edits, in bursts at random places. Keys come every `interval` ms,
 * whether or not the page has caught up.
 */
export async function bench({ sites, preamble, seed = 1, interval = 120, pause = 400, stations = 3, settle = true, plan, warm = false }) {
  const { session } = globalThis;
  const next = random(seed);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const shuffle = (list) => {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  };
  plan ??= { type: 3, math: 2, line: 3, shift: 1 };
  const route = shuffle(Object.entries(sites).flatMap(([where, files]) => Array.from({ length: stations }, (_, i) => ({ where, path: files[i % files.length], preamble: i === 0 }))));
  const drawn = [];
  const settles = [];
  let missed = 0;
  let station = 0;
  const started = performance.now();
  const limited = (promise) => Promise.race([promise, sleep(90_000)]);
  for (const { where, path, preamble: withPreamble } of route) {
    if (session.dead) break;
    station++;
    if (settle) {
      const from = performance.now();
      await session.settleTail();
      settles.push(performance.now() - from);
    }
    const jobs = shuffle(Object.entries(plan).flatMap(([kind, count]) => Array(count).fill(kind)));
    if (withPreamble) jobs.push("preamble");
    // The author works on one part of the file: places near the first one.
    const text = () => session.files.get(path);
    const centre = next();
    let first = true;
    for (const kind of jobs) {
      if (session.dead) break;
      let offset = 0;
      let page = null;
      for (let attempt = 0; attempt < 8 && page === null; attempt++) {
        const found = places(text());
        const list = kind === "math" && found.math.length > 0 ? found.math : found.prose;
        const near = list.filter((at) => Math.abs(at / text().length - centre * 0.94 - 0.03) < 0.03 + attempt * 0.05);
        if (near.length === 0) continue;
        offset = pick(near);
        const located = await session.engine.forwardSearch(path, lineOf(text(), offset));
        if (located) {
          page = located.rect.pageIndex;
          session.viewer.show(page);
          session.viewer.root.scrollTop += Math.max(0, located.rect.vBp * session.viewer.scale - 400);
        }
      }
      if (page === null) { missed++; continue; }
      await sleep(pause);
      const tags = { kind, where, page, path, station };
      const send = (file, at, remove, insert, extra) => {
        const promise = session.edit(file, at, at + remove, insert, { ...tags, first, ...extra });
        first = false;
        drawn.push(promise);
        return promise;
      };
      const key = (...input) => { send(path, ...input); return sleep(interval); };
      if (warm && first) {
        // A space at the end of a line changes nothing in TeX, but makes the engine go there before the first key.
        await limited(send(path, endOfLine(text(), offset), 0, " ", { kind: "warm" }));
        first = true;
      }
      if (kind === "type") {
        const word = pick([" measured", " slightly", " robust ex", " another w"]).slice(0, 9);
        for (let i = 0; i < word.length; i++) await key(offset + i, 0, word[i]);
        for (let i = word.length - 1; i >= word.length - 4; i--) await key(offset + i, 1, "", { kind: "delete" });
      } else if (kind === "math") {
        const formula = "\\beta ";
        for (let i = 0; i < formula.length; i++) await key(offset + i, 0, formula[i]);
        await key(offset, formula.length, "");
      } else if (kind === "line" || kind === "shift") {
        const at = endOfLine(text(), offset);
        const insert = kind === "line"
          ? "\n\nThis new paragraph was typed while reading the page, and it has enough words to fill more than one line of the text.\n"
          : pick(["\n\n\\newpage\n\n", "\n\n\\section{A new section in the middle}\n\nWith one line of text.\n\n"]);
        await limited(send(path, at, 0, insert, { kind: `${kind}-add` }));
        await sleep(pause);
        await limited(send(path, at, insert.length, "", { kind: `${kind}-remove` }));
      } else {
        const at = session.files.get(preamble).indexOf("\\begin{document}");
        const insert = "\\newcommand{\\stwo}{two}\n";
        await limited(send(preamble, at, 0, insert));
        await sleep(pause);
        await limited(send(preamble, at, insert.length, ""));
      }
      await limited(session.compiled());
    }
  }
  await limited(Promise.all(drawn));
  return { ms: performance.now() - started, missed, dead: session.dead ?? null, records: session.records, tails: session.tails, settles, error: session.viewer.error ?? null };
}
