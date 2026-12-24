// Builds the LaTeX samples with the local XeLaTeX, to compare with runs/samples.txt.
// node test/native-samples.mjs <empty folder>
import { execFile } from "node:child_process";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { here } from "../lib.mjs";
const run = promisify(execFile);
const target = process.argv[2];
const { samples } = JSON.parse(readFileSync(join(here, "../../samples/manifest.json"), "utf8"));
const pages = async (pdf) => (existsSync(pdf) ? Number((await run("pdfinfo", [pdf]).catch(() => ({ stdout: "" }))).stdout.match(/Pages:\s+(\d+)/)?.[1] ?? 0) : 0);
const lines = await Promise.all(
  samples.filter((sample) => sample.requirement.language === "latex").map(async ({ id, folder, requirement, pages: wanted }) => {
    const dir = join(target, id);
    cpSync(join(here, "../../samples", folder), dir, { recursive: true });
    const options = ["-norc", "-xelatex", "-latexoption=-no-shell-escape", "-interaction=nonstopmode", "-file-line-error", "-f", requirement.main];
    const { code = 0 } = await run("latexmk", options, { cwd: dir, timeout: 120_000 }).catch((error) => error);
    const log = existsSync(join(dir, "main.log")) ? readFileSync(join(dir, "main.log"), "latin1") : "";
    const errors = log.split("\n").filter((line) => /^\S+:\d+: |^! /.test(line)).slice(0, 2);
    return `${id.padEnd(34)} manifest ${wanted ?? "-"}  native xelatex ${await pages(join(dir, "main.pdf"))} (exit ${code})  texyon ${await pages(join(here, ".work/samples", `${id}.pdf`))}  ${errors.join(" | ")}`;
  }),
);
console.log(lines.join("\n"));
