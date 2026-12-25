# Sample Projects

Small, self-contained LaTeX and Typst projects used to test unitex's compilers,
log parser, SyncTeX reader, and preview viewer.

## Layout

- `manifest.json` lists every sample, its `requirement` (matching
  `requirementSchema` in `@unitex/project-model`), machine `needs` (programs,
  packages, fonts), expected outcome (`ok` or `error`), expected page count
  when it builds, expected diagnostics (1-based line numbers), and whether it
  has been verified against a real compiler (`verified`).
- Each subfolder is one sample project. All included files use paths relative
  to the project root.
- `check.mjs` copies each sample to a temporary folder outside the repository,
  builds it with the local `latexmk` or `typst` CLI, and checks the outcome
  against `manifest.json`.

## Running the check script

```sh
node samples/check.mjs
```

Pass one or more sample IDs to check a subset:

```sh
node samples/check.mjs latex-article typst-article
```

Samples whose `needs` are not installed on the current machine print `SKIPPED`
with the missing requirement and are not counted as passes.

## Adding a sample

1. Create a new subfolder under `samples/<id>/` with original or lorem-ipsum
   content (no real names, no copied documents, keep total `samples/` size
   under 1 MB, and commit no build artifacts).
2. Add an entry to `samples/manifest.json` with its `requirement`, `needs`,
   `expect`, `pages` (if `expect` is `ok`), and `diagnostics`.
3. Run `node samples/check.mjs <id>` against the real compiler to verify exact
   page counts, line numbers, and messages. Set `"verified": false` if a
   required tool or package is unavailable on your machine.
4. Run `bun run test --project tooling` to verify manifest schemas and paths.
