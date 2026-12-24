import { LiveText, TexyonEngine } from "/texyon/index.js";

const TEXT = /\.(tex|bib|bbl|ind|sty|cls|bst|tikz|txt|md|def|cfg|clo|ltx|csv|dat|ist)$/i;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves in the first task after the browser has painted the next frame. */
const painted = () =>
  new Promise((resolve) =>
    requestAnimationFrame(() => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => resolve(performance.now());
      port2.postMessage(0);
    }),
  );

export async function loadProject(name, { main, text = TEXT, extra = {} } = {}) {
  const list = await (await fetch(`/doc/${name}/index.json`)).json();
  const files = new Map();
  let binary = 0;
  await Promise.all(
    list.map(async ([path]) => {
      const response = await fetch(`/doc/${name}/${path.split("/").map(encodeURIComponent).join("/")}`);
      if (text.test(path)) files.set(path, await response.text());
      else {
        const bytes = new Uint8Array(await response.arrayBuffer());
        binary += bytes.length;
        files.set(path, bytes);
      }
    }),
  );
  for (const [path, content] of Object.entries(extra)) {
    if (content === null) files.delete(path);
    else files.set(path, content);
  }
  const sorted = new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
  return { name, main, files: sorted, binary };
}

/** Pages in one scroller. Only pages near the visible ones have contents. */
class Viewer {
  constructor(engine, { mode, scale, svgAs = "inline" }) {
    this.root = document.querySelector("#view");
    this.root.replaceChildren();
    this.engine = engine;
    this.mode = mode;
    this.scale = scale;
    this.svgAs = svgAs;
    this.slots = [];
    this.pages = [];
    this.root.onscroll = () => void this.fill();
  }

  visible() {
    const top = this.root.scrollTop;
    const bottom = top + this.root.clientHeight;
    let first = -1;
    let last = -1;
    // Binary search is not worth it: offsets are known from sizes.
    let y = 0;
    for (let index = 0; index < this.pages.length; index++) {
      const height = this.pages[index].size[1] * this.scale + 12;
      if (y + height > top && y < bottom) {
        if (first < 0) first = index;
        last = index;
      }
      if (y >= bottom) break;
      y += height;
    }
    return first < 0 ? [0, 0] : [first, last];
  }

  show(index) {
    let y = 0;
    for (let i = 0; i < index; i++) y += this.pages[i].size[1] * this.scale + 12;
    this.root.scrollTop = y;
  }

  /** Returns whether a visible page changed. */
  apply(result) {
    const { pages } = result.preview;
    const [first, last] = this.visible();
    let changedVisible = 0;
    let changed = 0;
    const rasters = new Map(result.rasters.map((raster) => [raster.index, raster]));
    if (pages !== this.pages) {
      for (let index = 0; index < pages.length; index++) {
        if (this.pages[index] === pages[index]) continue;
        changed++;
        let slot = this.slots[index];
        if (!slot) {
          slot = document.createElement("div");
          slot.className = "page";
          this.slots[index] = slot;
          this.root.append(slot);
        }
        const [width, height] = pages[index].size;
        const size = `${width * this.scale}x${height * this.scale}`;
        if (slot.dataset.size !== size) {
          slot.dataset.size = size;
          slot.style.width = `${width * this.scale}px`;
          slot.style.height = `${height * this.scale}px`;
        }
        slot.stale = true;
        if (index >= first && index <= last) changedVisible++;
      }
      for (let index = pages.length; index < this.slots.length; index++) this.slots[index].remove();
      this.slots.length = pages.length;
      this.pages = pages;
    }
    for (const [index, raster] of rasters) {
      if (pages[index]?.version === raster.version) this.paint(index, raster.bitmap);
      else raster.bitmap.close();
    }
    void this.fill();
    return { changed, changedVisible };
  }

  paint(index, bitmap) {
    const slot = this.slots[index];
    let canvas = slot.firstElementChild;
    if (canvas?.tagName !== "CANVAS") {
      canvas = document.createElement("canvas");
      slot.replaceChildren(canvas);
      canvas.context = canvas.getContext("bitmaprenderer", { alpha: false });
    }
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.context.transferFromImageBitmap(bitmap);
    slot.stale = false;
    slot.filled = true;
  }

  /** Draw stale pages near the visible ones and empty the far ones. */
  async fill() {
    const [first, last] = this.visible();
    const need = [];
    for (let index = 0; index < this.slots.length; index++) {
      const slot = this.slots[index];
      if (index < first - 2 || index > last + 2) {
        if (slot.filled) {
          slot.replaceChildren();
          slot.filled = false;
        }
        slot.stale = true;
      } else if (slot.stale !== false) need.push(index);
    }
    if (this.mode === "svg") {
      for (const index of need) {
        const slot = this.slots[index];
        const { svg } = this.pages[index];
        if (this.svgAs === "inline") slot.innerHTML = svg;
        else {
          const image = new Image();
          const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
          image.src = url;
          await image.decode();
          slot.replaceChildren(image);
          URL.revokeObjectURL(url);
        }
        slot.stale = false;
        slot.filled = true;
      }
    } else if (need.length > 0 && !this.asking) {
      this.asking = true;
      try {
        const drawn = await this.engine.raster(need, this.scale * devicePixelRatio);
        for (const raster of drawn) {
          if (this.pages[raster.index]?.version === raster.version) this.paint(raster.index, raster.bitmap);
          else raster.bitmap.close();
        }
      } catch (error) {
        this.error = String(error);
      } finally {
        this.asking = false;
      }
    }
  }

  async settled() {
    for (let i = 0; i < 100; i++) {
      await this.fill();
      const [first, last] = this.visible();
      if (this.slots.slice(first, last + 1).every((slot) => slot.stale === false)) break;
      await sleep(5);
    }
    return painted();
  }
}

/** One compile running, one waiting. The rest of the document waits for a pause. */
class Session {
  constructor(engine, project, options) {
    this.engine = engine;
    this.project = project;
    this.options = { tailDelay: 300, live: false, viewport: true, ...options };
    this.viewer = new Viewer(engine, this.options);
    this.files = new Map(project.files);
    this.live = new Map();
    this.generation = 0;
    this.running = false;
    this.waiting = [];
    this.records = [];
    this.tails = [];
    this.tailPending = false;
  }

  input() {
    const { live } = this.options;
    const input = {};
    for (const [path, content] of this.files) {
      if (live && typeof content === "string") {
        let text = this.live.get(path);
        if (!text) {
          text = new LiveText((from, to) => this.files.get(path).slice(from, to));
          this.live.set(path, text);
        }
        input[path] = text;
      } else input[path] = content;
    }
    return input;
  }

  edit(path, from, to, insert, tags) {
    const at = performance.now();
    const text = this.files.get(path);
    this.files.set(path, text.slice(0, from) + insert + text.slice(to));
    this.live.get(path)?.changed(from, to, insert.length);
    this.generation++;
    let done;
    const drawn = new Promise((resolve) => (done = resolve));
    this.waiting.push({ at, tags, generation: this.generation, done, blockedBy: this.running });
    clearTimeout(this.tailTimer);
    if (!this.running) void this.run();
    return drawn;
  }

  async run() {
    this.running = "compile";
    try {
      while (this.waiting.length > 0) {
        const batch = this.waiting;
        this.waiting = [];
        const sent = performance.now();
        const { mode, scale, viewport } = this.options;
        const promise = this.engine.compile(
          this.input(),
          viewport ? this.viewer.visible() : undefined,
          mode === "raster" ? scale * devicePixelRatio : undefined,
        );
        const posted = performance.now();
        let result;
        try {
          result = await promise;
        } catch (error) {
          for (const item of batch) item.done(this.record(item, { error: String(error) }));
          this.dead = String(error);
          throw error;
        }
        const replied = performance.now();
        this.last = result;
        this.tailPending = result.tailPending;
        const { changed, changedVisible } = this.viewer.apply(result);
        const applied = performance.now();
        void painted().then((drawn) => {
          for (const item of batch) {
            item.done(
              this.record(item, {
                total: drawn - item.at,
                wait: sent - item.at,
                post: posted - sent,
                reply: replied - posted,
                apply: applied - replied,
                paint: drawn - applied,
                engine: result.stats.elapsedMs,
                tex: result.stats.texMs,
                analyze: result.stats.analyzeMs,
                render: result.stats.renderMs,
                shipouts: result.stats.shipouts,
                rung: result.stats.replayRung, rungs: result.stats.checkpointRungs, ladder: Math.round(result.stats.checkpointBytes / 1048576),
                rendered: result.stats.pagesRendered,
                changed,
                changedVisible,
                pages: result.preview.pages.length,
                tail: result.tailPending,
                errors: result.preview.diagnostics.filter((d) => d.severity === "error").length,
                aborted: result.aborted,
                batch: batch.length,
              }),
            );
          }
        });
      }
    } finally {
      this.running = false;
    }
    if (this.tailPending) this.tailTimer = setTimeout(() => void this.tail(), this.options.tailDelay);
  }

  record(item, values) {
    const record = { ...item.tags, at: item.at, blockedBy: item.blockedBy, ...values };
    this.records.push(record);
    return record;
  }

  async tail() {
    if (this.running) return;
    this.running = "tail";
    try {
      while (this.tailPending && this.waiting.length === 0) {
        const started = performance.now();
        const result = await this.engine.continueTail();
        if (!result) {
          this.tailPending = false;
          break;
        }
        this.tailPending = result.tailPending;
        this.last = result;
        const before = this.viewer.pages.length;
        this.viewer.apply(result);
        this.tails.push({
          ms: performance.now() - started,
          engine: result.stats.elapsedMs,
          render: result.stats.renderMs,
          rendered: result.stats.pagesRendered,
          before,
          pages: result.preview.pages.length,
          pending: result.tailPending,
        });
      }
    } finally {
      this.running = false;
    }
    if (this.waiting.length > 0) void this.run();
  }

  async idle() {
    while (this.running || this.waiting.length > 0) await sleep(5);
  }

  /** Waits for the edits, but not for the rest of the document. */
  async compiled() {
    while (this.running === "compile" || this.waiting.length > 0) await sleep(5);
  }

  async settleTail() {
    await this.idle();
    clearTimeout(this.tailTimer);
    if (this.tailPending) await this.tail();
    await this.idle();
  }
}

const channel = new BroadcastChannel("s2-memory");
export function memory() {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ wasm: null }), 3000);
    channel.onmessage = ({ data }) => {
      clearTimeout(timer);
      resolve({ wasm: data.wasm, js: performance.memory?.usedJSHeapSize ?? null });
    };
    channel.postMessage("read");
  });
}

/** Start an engine and build the project once. Times are from the call. */
export async function open(name, options) {
  const { main, mode, bundle = "/bundle/ok/texlive2026.ttb", scale = 4 / 3, extra } = options;
  const project = await loadProject(name, { main, extra });
  const log = [];
  const started = performance.now();
  let indexed;
  const bundleReady = new Promise((resolve) => (indexed = resolve));
  const phases = [];
  const engine = await TexyonEngine.create({
    primary: main,
    raster: mode === "raster",
    bundleUrl: bundle ?? undefined,
    workerUrl: "/worker.js",
    onProgress: (progress) => {
      if (phases.at(-1)?.phase !== progress.phase) phases.push({ phase: progress.phase, at: performance.now() - started });
    },
    onLog: (line) => {
      log.push(line);
      if (/bundle ready|could not load the bundle/.test(line.message)) indexed();
    },
    onRecompileNeeded: () => log.push({ level: "note", message: "recompile needed" }),
  });
  const created = performance.now() - started;
  if (bundle && options.waitForBundle !== false) await bundleReady;
  const ready = performance.now();
  const session = new Session(engine, project, { mode, scale, ...options });
  const input = session.input();
  const result = await engine.compile(input, options.firstViewport ?? [0, 1], mode === "raster" ? scale * devicePixelRatio : undefined);
  const replied = performance.now();
  session.last = result;
  session.tailPending = result.tailPending;
  session.viewer.apply(result);
  const drawn = await session.viewer.settled();
  const out = {
    created,
    bundleReady: ready - started - created,
    firstReply: replied - ready,
    firstVisible: drawn - ready,
    phases,
    stats: result.stats,
    outcome: result.outcome,
    provisional: result.provisional,
    aborted: result.aborted,
    pages: result.preview.pages.length,
    tail: result.tailPending,
    svgBytes: result.preview.pages.reduce((sum, page) => sum + (page.svg?.length ?? 0), 0),
    svgMax: result.preview.pages.reduce((max, page) => Math.max(max, page.svg?.length ?? 0), 0),
    diagnostics: result.preview.diagnostics,
    log,
    files: project.files.size,
    textBytes: [...project.files.values()].reduce((sum, file) => sum + (typeof file === "string" ? file.length : 0), 0),
    binaryBytes: project.binary,
  };
  globalThis.session = session;
  return out;
}

import { bench } from "/bench.js";
globalThis.s2 = { bench, open, memory, loadProject, painted, sleep, TexyonEngine, LiveText, Session };
globalThis.s2Ready = true;
