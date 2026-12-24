# S3: input methods and remote edits

**Yes, the binding must hold remote edits while the user composes.** Applied at once, a remote edit on the composing line can damage the text in both of Monaco's input modes. The composition itself does not stop. It carries on and replaces the wrong characters, and the damage goes out to every client.

- **What to hold:** only edits that touch the composing line do damage. We recommend holding all of them, then letting edits on other lines in after 2 seconds.
- **Result:** with holding, all 68 scripted cases gave the right text, caret and undo in each of three setups: Chromium with EditContext, Chromium with a textarea, and Firefox.
- **Real input method:** the project owner tried ibus-rime in Chrome and Firefox. The rules held. See [the results](#results-with-ibus-rime).

Tested on 23 December 2026 on Linux with `monaco-editor` 0.57.0, `yjs` 13.6.33, Chromium 161 and Firefox 162, all headless. `modern-monaco` 0.5.0 is built from `monaco-editor-core` 0.57.0, which has the same VS Code commit. `modern-monaco` itself was not run.

## Input modes

Monaco takes input through a hidden textarea or through the browser's EditContext API. The editor option is `editContext` and it defaults to `true`. Monaco uses EditContext only if the browser has it.

| Browser | Default | `editContext: false` |
|---|---|---|
| Chromium 161 | EditContext | textarea |
| Firefox 162 | textarea, because it has no EditContext | textarea |

Both modes write the unfinished text into the model at every step. Collaborators therefore see the pinyin or kana while it is typed, and so does anything that compiles the shared text.

## Results

Each cell is the number of good runs out of 4: pinyin, pinyin with the remote edit just before the commit, Japanese kana to kanji, and a cancelled composition. A run is good if the text is what the user meant, both clients match, the caret is right after the composed text, and the composition was not interrupted.

"At once" includes the caret correction that the architecture already asks for. Firefox gave the same numbers as Chromium with a textarea.

| Remote edit during the composition | At once, EditContext | At once, textarea and Firefox | Held, all three |
|---|---|---|---|
| None | 4 | 4 | 4 |
| Insert on an earlier line | 4 | 4 | 4 |
| New line above | 4 | 4 | 4 |
| Insert on a later line | 4 | 4 | 4 |
| Same line, before the composed text | **0** | 4 | 4 |
| Same line, after it | 4 | 4 | 4 |
| Exactly at its start | **0** | 4 | 4 |
| Exactly at its end | 4 | 4 | 4 |
| Inside it | **0** | **0** | 4 |
| Delete the character before it | **0** | 4 | 4 |
| Delete the character after it | 4 | 4 | 4 |
| Delete the composed text | **0** | **0** | 4 |
| Delete it and both neighbours | **0** | **0** | 4 |
| Join the line with the one above | **0** | 4 | 4 |
| Split the line before it | **0** | 4 | 4 |
| Split the line at its end | 4 | 4 | 4 |
| 40 edits, 5 ms apart, in changing places | **0** | 4 | 4 |
| **Total of 68** | **32** | **56** | **68** |

In every run, good or bad, both clients ended with the same text and the composition was never interrupted. So a check that clients converge does not find this problem.

An example with EditContext: the line is `AAA|BBB`, the user composes 你好, and someone types `X` earlier on the line. The result is `AXA你好BBBB` instead of `AXAA你好BBB`. One of their letters is gone.

### Why it happens

- **EditContext:** the browser remembers the composed text by its offset in the line. Monaco gives it the new line text, but the browser keeps the old offset. The next step replaces whatever is now there.
- **Textarea:** Monaco replaces the last *n* characters before the caret, where *n* is the length of the previous step. Remote text inside the composed text, or deletion of it, makes *n* wrong.

### Alternatives

| Handling | EditContext | Textarea | Firefox | Verdict |
|---|---|---|---|---|
| At once, caret left to Monaco, as in `y-monaco` | 24 | 44 | 44 | Also fails for text inserted at the end of the composed text |
| At once, caret corrected | 32 | 56 | 56 | Damages text |
| Hold edits that touch the composing line | 68 | 68 | 68 | Safe |
| Hold everything until the composition ends | 68 | 68 | 68 | Safe |

Holding only the composing line is just as safe. We still prefer to hold everything at first, because a line added above moves the text and the candidate window while the user picks a word. Most words should take less than the 2 seconds, which is our guess, not a measurement.

Turning EditContext off is not a fix. The textarea fails less often, but it does fail.

## Rules for the binding (C2)

C2 built these rules with `monaco-editor` 0.58.0 and changed five of them: 3, 9, 10, 12 and 14. [The reasons](#what-c2-changed) are below.

**Held edits**

1. Keep the held remote edits as one list of changes, `pending`. At all times: shared text = editor text + `pending`.
2. Apply remote updates to the Yjs document at once, as usual. Hold them only between the shared text and the Monaco model.
3. Every change to the shared text that did not come from this binding goes into `pending` first. If nobody is composing, empty `pending` into the model at once. This is then the normal path for remote edits. The exception is a change that arrives while Monaco is still reporting an edit. Then empty it in a `setTimeout` of 0, as in rule 7.

**When to hold**

4. Composing starts at `editor.onDidCompositionStart`. Track it per attached editor.
5. Composing ends at the first of: `onDidCompositionEnd`, `onDidBlurEditorText`, `onDidChangeModel`, `onDidDispose`, or detaching the editor.
6. Do not read `editor.inComposition`, and do not use `KeyboardEvent.isComposing`. Both can be wrong, as shown [below](#signals).
7. When composing ends, empty `pending` in a `setTimeout` of 0. Until that runs, keep adding new remote edits to `pending`. If a new composition has started by then, keep holding.
8. When the binding or the model is disposed, empty `pending` at once if the model still exists, and clear the timers.

**Local edits while holding**

9. Send local edits out at once. Take the changes in the order Monaco lists them. For each one, shift it past `pending` to get its place in the shared text, and shift `pending` past it. For a replacement, insert the new text first and then delete the old.
10. If a held insert and a local change are at the same offset, a plain local insert goes before the held text. A local replacement goes after it, also when the held edit is itself a replacement that starts there.
11. One local change can become several changes in the shared text, when held text sits inside the range it replaces.
12. Convert positions through `pending` as well: the local caret before publishing it, and remote carets before drawing them. After emptying `pending`, publish the local caret again if its relative position changed.

**Emptying `pending`**

13. Apply it as one batch, then set the selections. An empty caret stays before text inserted exactly at it. A selection keeps the text it covered.
14. After 2 seconds of holding, and every 2 seconds after that, apply the held edits that do not touch the lines with a caret or selection. An insert at the very start or end of those lines counts as touching. An edit further up that adds or removes lines has to wait as well. Never apply the others before composing ends.

**Undo**

15. End the undo step when composing starts and when it ends. Ignore Monaco's `pushStackElement` in between. A word is then exactly one step.
16. `undo` and `redo` do nothing while composing.
17. The safety net that compares lengths must add the length change of `pending` first. Otherwise it fires on every composition.

Rules 9 to 11 match the `transform` operation of the `quill-delta` package, which uses the same format as Yjs's `event.delta`. The prototype uses that package. C2 wrote its own: about 200 lines without dependencies, with rule 10 spelled out. In 80,000 random sequences with about 600,000 local changes, both gave the same results.

### What C2 changed

| Rule | Found with 0.58.0 |
|---|---|
| 3 | Changing the model while Monaco is still reporting an edit can misplace the caret. |
| 9 | Yjs puts inserted text after text that was deleted at the same place. With the deletion first, someone selects `AABB` in `AAABBB` and composes over it, and another person types `X` right before the new word. Undo then gave `AAABBXB` and not `AXAABBB`. |
| 10 | Someone replaces the first letter of the composed text. Their letter has to stay in front of the word. |
| 12 | An edit can replace the text next to the caret without moving the caret. The others then saw it a character or two off, in about 1 of 400 random sequences. |
| 14 | With a textarea, Monaco remembers the number of the composing line and goes on drawing there. When someone removed a line above, it threw `Illegal value for lineNumber` at every step until composing ended. The text stayed right. |

### Tests for C2

- The 17 rows of the results table, with four compositions, in both input modes. Check text, convergence, caret and undo.
- Focus lost, editor disposed, model switched and binding disposed, each with an edit held.
- A partial release after the time limit, followed by a commit.
- Several words with no pause between them, with an edit held for each.
- Several carets, and composing over a selection.
- The position arithmetic without a browser, with random edits and repeatable seeds.

Rule 7 matters more than S3 found. When the binding released edits in the event itself, Monaco's completions threw `Illegal value for lineNumber`, because they hear of the same event and still use the old position.

## Risks of holding

All of these ran in Chromium with EditContext, Chromium with a textarea, and Firefox, unless noted.

| Check | Result |
|---|---|
| Local edits while holding | The other client gets them at once, in the right place |
| Local caret while holding | Maps to the right place in the shared text |
| Focus moves to another element | Edits go in. The unfinished text stays in the document |
| Another tab comes to the front (Chromium only) | The window's blur ends the hold |
| Editor disposed, model switched, binding disposed | Edits go in. Nothing leaks into the next model |
| Long composition with a 150 ms limit | Edits on other lines go in, the rest wait, and the commit is right |
| Undo and redo afterwards | One step removes the word and keeps the remote edits |
| Four words with no pause, 15 rounds | Right every time |
| Two carets, and composing over a selection | Right |
| Release in the event itself instead of a timer | Also passed everything |
| 20,000 random sequences of the arithmetic, without a browser | All converged |

We prefer the timer in rule 7 because Firefox sends one more `input` event after `compositionend`, and Monaco also has work left after its own event.

Without rule 15, one word took several undo steps once a remote edit had arrived during it. Undo then brought back half-typed pinyin. In the pinyin cases with the binding splitting steps wherever Monaco does, a word took up to 4 steps at once or with line-only holding, and 1 step with everything held.

## Signals

`onDidCompositionStart`, `onDidCompositionEnd` and `inComposition` are public. They are in `monaco.d.ts` of `monaco-editor` 0.57.0 and in the types of `modern-monaco` 0.5.0.

Order at commit, from recorded logs:

| Step | EditContext | Textarea, Chromium | Textarea, Firefox |
|---|---|---|---|
| 1 | Model change with the final text | Model change with the final text | Model change with the final text |
| 2 | | Browser `compositionend` | Browser `compositionend` |
| 3 | | A second model change with the same text | A second model change with the same text |
| 4 | `onDidCompositionEnd` | `onDidCompositionEnd` | `onDidCompositionEnd` |
| 5 | | | Browser `input` |

At the start, `onDidCompositionStart` comes before the first model change. So the model already has the final text when `onDidCompositionEnd` fires, in every mode.

Two signals that look useful are not:

- **`editor.inComposition`** stays `true` after the editor is disposed. In textarea mode it also stays `true` after a switch to another model.
- **`KeyboardEvent.isComposing`** is `false` during a composition in EditContext mode. It is `true` in textarea mode.

## Scripting a composition in tests

Chromium, with Playwright. This goes through the browser's own input path, not fake DOM events.

```ts
const cdp = await page.context().newCDPSession(page);
const preedit = (text: string) =>
  cdp.send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });

await preedit("n");
await preedit("ni");
await cdp.send("Input.insertText", { text: "你" }); // commit
await preedit(""); // or cancel
```

- Wait two animation frames between steps. Monaco passes model changes to EditContext when it renders, so a test without frames can miss the damage.
- Run each test with `editContext` set to `true` and to `false`.
- Make remote edits in a second client. Do not click in the page, because that ends the composition.
- To test a lost window, turn off Playwright's focus emulation with `Emulation.setFocusEmulationEnabled`.

**Firefox** has no such call in Playwright. We used `nsITextInputProcessor`, which Firefox's own tests use. The prototype reaches it over Marionette in a headless Firefox with a fresh profile (`test/firefox.ts`). The driver is about 140 lines. We suggest that C2 tests textarea mode in Chromium, since all 340 Firefox runs gave the same totals as that mode.

## Manual test

This needs Rime and takes less than five minutes. Use Chrome. Firefox can only do rounds 2 and 4, and we did not run the page there.

```sh
git clone -b s3-prototype --single-branch https://github.com/ZTL-UwU/unitex.git unitex-s3
cd unitex-s3/prototypes/s3-ime && npm ci && npm start
```

Then open <http://127.0.0.1:5733>. While you compose, "someone else" adds a `◆` every 0.7 seconds.

1. Turn on Rime and click **Round 1**.
2. Type `nihao`, wait 3 seconds with the candidates open, and pick 你好. Do the same with `shijie` and 世界.
3. Type `zhongwen`, wait 3 seconds, and press Escape.
4. Type `zhongwen` again, wait 3 seconds, and click the right editor.
5. Repeat for rounds 2, 3 and 4. Rounds 3 and 4 apply edits at once and are expected to damage text.
6. Watch for lost, doubled or misplaced letters, a candidate window that closes or jumps, and a misplaced caret.
7. Click **Copy report**, paste it into the chat, and add a line about anything odd.

The page judges each word itself. We played these steps on it with scripted input: rounds 1 and 2 passed, and rounds 3 and 4 reported damage.

These were the first instructions. The page now asks only for rounds 1 and 3 in Chrome, because its first version could not judge fast typing.

### Results with ibus-rime

Run on 24 December 2026 on Linux. We checked the recorded events and not only the page's verdicts.

| Browser and mode | Edits | Words | Remote edits during words | Result |
|---|---|---|---|---|
| Chrome, EditContext | Held | 5 | 31 | All right |
| Chrome, EditContext | At once | 3 | 18 | All 3 damaged, as expected |
| Firefox, textarea | Held | 18 | 6, in 5 of the words | No damage found |
| Firefox, textarea | At once | 18 | None | Shows nothing |

- **Event order** was as in the table above. The model has the final text when `onDidCompositionEnd` fires, so rules 5 and 7 stand.
- **Long pauses:** in Chrome, edits on other lines went in every 2 seconds, and the word stayed in the right place (rule 14).
- **Escape, and clicking another editor:** in both cases Rime removed the unfinished word and ended the composition normally. The held edits then went in.
- **Several changes per step:** in Firefox, one `compositionupdate` sometimes reached the model as one change per character. The binding must not expect a single change.
- **Fast typing:** the next word can start 7 ms after the last one ended.
- **Not recorded:** whether the candidate window moved.

**What the answer changes:** if rounds 1 and 2 are clean, the rules stand. If Rime sends its events in another order, or no end event when it loses focus, the log shows it and rule 5 or 7 needs a fix.

## Changes needed in the architecture

In the table under **Monaco binding**:

- **Remote edits:** add "While the user composes with an input method, hold them, and send local edits out shifted past the held ones. See `docs/spikes/S3-ime.md`."
- **Undo steps:** add "except during a composition, which is always exactly one step". As written, a remote edit during a composition would split a word into several steps.
- **Safety net:** change to "If the model plus the held edits differs in length from the shared text, the shared text wins."
- **Remote names and colours**, or a new row for carets: "While edits are held, convert local and remote caret positions."

The introduction says that the binding "keeps a Monaco model identical to a `Y.Text`". Add "except while remote edits are held".

Under **Open risks**, item 2 is answered. In the text about tests, add "in both input modes".

## Unknown

- **Other input methods.** Only ibus-rime was tried by hand.
- **The candidate window.** Headless browsers have none, and the manual test did not record whether it moves.
- **A tab that is really hidden.** Our test only produced a window blur, not a `visibilitychange`.
- **Firefox with a real keyboard.** The scripted path starts inside Firefox, after the system's input method. We also did not test another tab coming to the front there.
- **Attaching an editor in the middle of a composition.** The binding cannot tell that one is going on (rule 6), so it does not hold edits until the next one starts.
- **Not run at all:** Electron, `modern-monaco`, Safari, Windows, macOS, phones, screen reader mode, and real Korean input.

## Prototype

Branch [`s3-prototype`](https://github.com/ZTL-UwU/unitex/tree/s3-prototype/prototypes/s3-ime), never to be merged. Its `README.md` has the test commands, and `runs/` has the recorded output of the results table and the edge cases.
