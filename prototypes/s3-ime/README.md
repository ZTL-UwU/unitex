# S3 prototype: input methods and remote edits

Throwaway code for spike S3. Never merge this branch. The findings are in `docs/spikes/S3-ime.md` on `main`.

Manual test page:

    npm ci
    npm start        # then open http://127.0.0.1:5733

Scripted tests need a Chromium from Playwright's cache or `CHROMIUM=/path/to/chrome`, and `firefox` or `FIREFOX=/path/to/firefox`. Both run headless with a fresh profile.

    npm run test:fuzz      # position arithmetic, 20,000 random sequences, no browser
    npm run test:matrix    # every remote edit case, each way of handling it
    npm run test:edges     # focus loss, disposal, undo, long and back-to-back compositions

One case with its event log:

    SCENARIO=pinyin CASE="same line, before" node test/run-matrix.ts chromium editcontext immediate

`src/pending.ts` holds the position arithmetic and `src/binding.ts` the binding. `runs/` has the recorded output.
