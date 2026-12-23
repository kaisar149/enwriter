# enWriter v0.8.5 handoff #2 (all three features complete)

## Done (owner chose every recommendation: choices 1-7 of the plan)
- Family tree: src/renderer/family-layout.js (pure layout + parent routing), family-canvas.js, tests/family.test.js.
  Couples' children share one line; a child's line selects the child and offers either parent link.
- Pictures: src/renderer/pictures.js, widgets.js (mini editor), editor.js sanitize(html,{images:true}),
  darlings.js preview, setting `hideNotePictures`, tests/pictures.test.js. Name = img data-name; hiding is CSS only.
  Fixed: pasting copied text into a note dropped its pictures (only data: pictures are kept).
- Distraction-free: src/renderer/focus.js, main.js (window:focus-mode), preload, shortcuts.js (allow list,
  F11 bindable, MacCtrl modifier for Ctrl+Cmd+F), ui.js holds toasts.
- Relationship line styles (added after handoff #2): store.js LINE_STYLES, type.line (absent = solid), family-tree.js menu;
  menus now open inside an open dialog (ui.js).
- Version 0.8.5 (package.json, lock, README).

## Tested
`npm test` 41/41. Electron (Linux, xvfb, no window manager), both themes, screenshots looked at: arrange,
undo, drag, PNG export, branch menu; picture names, popup (mouse, keys, outside click), rename + undo,
copy/paste, snapshot restore, Darlings; F11 layout/restore, smart quotes, history, typewriter, undo,
failed save, close warning (native dialog stubbed), rebinding. A 0.8.4 book opens with the same single
change 0.8.4 itself makes (goalLog.fired filled in book.json).

## Not tested
Windows, macOS (incl. Ctrl+Cmd+F), installers, a real window manager (maximised state restore), the native
close dialog on screen, real OS clipboard from other programs, the spell-check right-click menu in
distraction-free mode, large real family trees.

---

# enWriter v0.8.4 handoff #2 (importer complete)

## Done
- src/plottr.js (parse + convert); library.js plottrPick/plottrImport; preload.js; renderer/home.js
  (button + preview); styles.css; tests/plottr.test.js; README; version 0.8.4.
- Owner approved all recommendations; password reset dropped (owner edits settings.json).
- Card descriptions -> scene descriptions; no scene text is imported, so nothing is logged as typed.

## Owner's samples (Plottr 2026.5/2026.6)
Single book, beats titled "auto" (-> unnamed chapters), positionInBeat, character fields in
attributes[{id,bookId:'all',value}] defined in top-level attributes.characters (base-attribute or text).

## Tested
`npm test` 32/32; all four samples convert; Electron (Linux, xvfb): Mind_Melt picked (dialog stubbed),
previewed, imported, opened, no console errors.

## Not tested
Native file dialog, Windows, macOS, visual check of either theme, images (none in samples),
multi-book series, nested beats with real files, other three samples in Electron.

# Previous handoff (0.8.3)

# enWriter v0.8.3 handoff #3 (v0.8.3 complete)

## Done: Part 3 (graph), README, version
- src/renderer/names.js, src/renderer/graph/{model,layout,view}.js + panel.css, tests/graph.test.js.
- `npm test` 29/29; Electron (Linux, xvfb): render, both themes, search, drag, local graph, filters,
  open every type, mention update, reduced motion, 999 nodes at 61 fps.
- Also checked: replace/moved/restore history labels, 150k-word history timing.
- Left: nothing from the plan. Untested: Windows, macOS, installers, real GPU, native close dialog.

## Done: Part 1 (fixes)
- New: src/files.js (queued atomic writes, inspectJson, setAside), src/close-guard.js,
  src/renderer/outbox.js (unsaved writes + retry), src/renderer/recovery.js, tests/.
- library.js: safe book.json/library.json/settings.json handling, .bak copies, recovery IPC, private reset.
- app.js/book.js/entity-view.js/etc.: flush() returns false on failure; switching and closing are blocked.
- package.json 0.8.3 + `npm test`.
- Tested: `npm test` 16/16; real Electron (Linux, xvfb): save, damaged book recovery, failed save + retry.
- Not yet tested: the native close dialog on screen, Windows, macOS.

## Done: Part 2 (history)
- src/history.js (chained log, baselines, external/interrupted/gap, verify), src/history-report.js,
  src/renderer/history/{text,model,panel,recorder,view}.js + panel.css; tests/history.test.js.
- Outline is stored in separate `layout` records so exports never carry unchosen titles.
- `graph` and `history` tabs added to TABS; #view-graph is still an empty section.
- Tested: `npm test` 24/24; Electron: typing, paste, delete, undo, History tabs, export, report opens and verifies.
- Not yet checked in the app: find/replace and Darlings source labels, long-book timing.

## Standing requirements (from the owner)
- No framework, bundler, runtime deps or network. Sandboxed renderer, context isolation, strict CSP,
  validate IPC in main. Renderer files are IIFEs on window.emw; data changes via store.js.
- Match UI (tokens, both themes, accent, icons, menus, toasts, undo not confirm, rebindable keys,
  reduced motion). Existing .mwt books open unchanged.
- Version 0.8.3 in package.json, package-lock.json (says 0.6.3 now), README (says 0.7.9 now).
- Finish with: what was tested, what couldn't be, and the project zip.

Part 1 (fixes): never overwrite damaged/unreadable book.json (blank only if truly missing; offer
snapshot recovery); same for library.json and settings.json (damaged library.json exposes private
books); writeAtomic unique temp names, per-file queue, sync before rename; flush() keeps unsaved
flags on failure, shows error, retries; close never silently discards text on failure or >3 s;
tests with node:test.
Part 2 (history): per-scene timestamped insert/delete/paste bursts; typed vs pasted vs imported;
include find/replace, restores, moves, undo/redo; append-only hash-chained log in each .mwt detecting
edits, gaps, outside changes; efficient for long novels. History view: timeline, sessions, word-count
growth, tracked changes (like Word), replay. Export one self-contained HTML report with replay, stats,
paste events, integrity results; choose chapters first; warn deleted text is included; no private
notes unless selected. Pre-0.8.3 text labelled "no history". Report states what it can/cannot prove;
suggest offline-app ways to independently date the final hash.
Part 3 (graph): new tab, chapters/scenes/characters/places/notes/tags/families; real links plus
detected name mentions drawn differently; pan, zoom, drag, search, type filter, hover neighbours,
click opens, local graph around current item; own canvas/SVG reusing family-tree patterns; smooth
at ~1,000 nodes.

## Findings
Reproduced with a script (repro.js in this zip):
- damaged book.json is replaced by a blank book in loadNovel
- damaged library.json shows a private book while locked (code: it is then rewritten with an empty list)
- overlapping writeAtomic calls fail with ENOENT
- chapter:read returns "" for an unreadable scene, so autosave could overwrite it
From reading code (not yet reproduced):
- renameBook overwrites a damaged book.json with just {title}
- damaged settings.json loses the password hash and libraryPath; next library write drops the hidden list
- damaged Meta/info.json makes the book vanish and drops it from shelves / private list
- openDoc and book switching carry on after a failed save (text lost); notes editor ignores write errors
- close handler: ipcMain.once; flush throwing means the 3 s force close always fires

## Code map
library.js (storage, IPC), main.js (writeAtomic, close handler), preload.js, snapshots.js (copies only
book.json + Files/). Renderer: app.js (autosave/flush, openDoc), book.js (switch), editor.js (input,
paste), find.js (replaceOne/replaceAll, file writes), darlings.js (cut/restore text), typography.js
(font strip), widgets.js (mini editor), inspector.js (name matcher to reuse), family-canvas.js
(pan/zoom), ui.js (TABS, BUILT).

## Plan
### Part 1
- readJson -> ok | missing | damaged | unreadable. Never write over the last two.
- Recovery view: list snapshots, restore, reveal folder; bad file kept as *.damaged-<time>.
- Last-good .bak for library.json and settings.json; fail closed for the private shelf.
- writeAtomic in its own module: unique tmp, per-file queue, fsync file (and dir on POSIX), retry rename on Windows.
- flush: generation counters, "Not saved" state, toast with Retry, backoff; block scene/book switch.
- Close: renderer replies ok/failed; otherwise stay open and show a native dialog from main
  (Retry / Keep open / Quit and lose changes).
- `npm test` = node --test.

### Part 2: log format
<book>.mwt/History/000001.jsonl ... (rotate ~1 MB, closed segments gzipped), head.json (last seq+hash).
Outside Files/, so snapshot restore never rewinds it.
Line: {"seq":n,"prev":hex,"hash":hex,"salt":hex,"body":"<JSON string>"}
  bodyHash = sha256(salt + body); hash = sha256(prev + "|" + seq + "|" + bodyHash)
Body types: genesis; baseline {doc,text} (no history); edit {doc,t0,t1,src,ops:[[pos,deletedText,insertedText]]};
  struct {op:create|rename|move|delete|restore,...}; external {doc,ops}; session start/end.
src: typed, pasted, imported, replace, restore, undo, redo, unattributed.
Export of some chapters ships excluded records as only seq+bodyHash, so the whole chain still
verifies without revealing their text or timing.
Renderer reports bursts (new burst: 2 s pause, 30 s max, kind or place changes). Main applies them to
its copy of the scene text and compares with what is being saved; any gap is logged "unattributed".
Text on disk differing from the log on open is logged "external". History is written before the
scene file; an interrupted save is recognised, not flagged as tampering.
Main owns hashing and timestamps; IPC validated.

### Part 3
Canvas; Barnes-Hut force layout run in time-slices, sleeps when settled; reduced motion = settle then
draw; solid real links, dashed mentions; mention scan cached per scene.

## Choices (recommendation first)
1. book.json missing but scenes/snapshots exist: offer recovery / create blank.
2. Both settings.json and its .bak damaged: hidden books stay hidden until explicit reset / show them.
3. "Private notes": all Notes (also synopses, descriptions) excluded unless ticked / something else.
4. History records scene text only; ticked notes export as current text / also record note history.
5. "Imported": no import feature exists. Use it for drag-and-drop from outside / owner means something else.
6. Paste matching text earlier cut from this book: mark "pasted (moved within book)" / just "pasted".
7. Record text and paragraph breaks only / also formatting (bigger log).
8. History and Graph as hideable tabs at the end (Ctrl+1-8 unchanged) / History in View menu.
9. Close dialog is an exception to "no confirm dialogs": accept / other.

## Report honesty (to include)
Shows a consistent record of edits with times from this computer's clock. Cannot prove who typed,
that text wasn't composed elsewhere and retyped (or typed by a program), or that the clock was right.
The chain catches edits and gaps, but someone with the source code could rebuild a whole log, so only
hashes dated by a third party anchor it. Replay within a burst is interpolated.
Dating (done by the owner, outside the app, ideally weekly as well as at the end): email the hash to
self/editor, post it publicly, OpenTimestamps, an RFC 3161 timestamp service, notary.

## Test environment
Node 22.24; `npm ci` works; Electron 45 runs: xvfb-run -a node_modules/.bin/electron --no-sandbox <script>
(smoke.js in this zip; fix its paths). Not available: Windows, macOS, installers, real GPU.
