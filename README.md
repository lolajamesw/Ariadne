# Ariadne demo

Proof-of-concept code diagram generator (see `Ariadne_Demo_Specification.md`).

## Status
| Part | Spec build-order items | State |
|---|---|---|
| 1 Backend: ingestion, raw model, Level 0/1 diagrams, Mermaid, API | 1-3 (+ source endpoint) | **done** |
| 2 Frontend viewer: home, canvas (pan/zoom/minimap), breadcrumbs, inspector, source panel, search, preferences, dark theme | 4-5 | **done (not yet run, see below)** |
| 3 Level 2: per-function flowcharts, call resolution, call-graph fallback | 6 | **done (extractor untested on real tree-sitter output, see below)** |
| 4 Comments, notes, tags, roll-up badges | 7 (+ annotation search from 9) | **done (backend tested; frontend type-checked for syntax only, not run in a browser)** |
| 5 Edit mode: amendments, plans, diff, undo/redo | 8 | **done (backend tested; frontend syntax-checked only, not run in a browser)** |
| 6 Export/import, deep links, SVG/PNG | 9 | |
| 7 Update via diffs, orphans | 10 | |
| 8 Polish against the references | 11 | |

## Run
```bash
cd backend
python -m venv .venv && source .venv/bin/activate    # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python -m pytest tests                               # or: python tests/test_levels.py
python -m app.cli load-examples                      # analyze bundled examples (no network)
python -m app.cli analyze .. ariadne                 # analyze any local folder, here Ariadne itself -> #/repo/local/ariadne/L0
cd ../frontend && npm install && cd ..               # once
python run.py                                        # API :8000 (docs at /docs) + app at http://localhost:5173
```
In the app: open an example from the repository grid, double-click a component to dive in, press Ctrl/Cmd+K to search.
API only: `GET /api/repos/examples/todo_api/diagram/L0`.

Production-style: `cd frontend && npm run build`; the backend then serves `frontend/dist` itself on :8000.
`npm run typecheck` runs the TypeScript checker.

## Design decisions to know about
* **Diagrams are built on demand** from the stored raw model plus the node ceiling, so changing the ceiling never needs a re-ingest. `model.json` holds only the parsed model and commit id.
* **Mermaid is emitted by the backend** (`app/mermaid.py`) so exports are byte-for-byte deterministic. Edit-mode drafts will be applied server-side too (Part 5) so there is one implementation.
* **Ids** (`app/ids.py`): stable qualified ids for annotations; Mermaid ids are a readable slug plus a short hash of the stable id.
* `GET /api/repos/{o}/{r}/element/{id}` returns the roll-up chain (class -> file -> component -> parent) for comment badges.

## Frontend map (Part 2)
* `src/App.tsx`: hash routing (`#/repo/<owner>/<repo>/<diagramId>`), preferences, help.
* `src/components/Canvas.tsx`: pan/zoom, minimap, hover actions. Interactivity is attached to the rendered SVG by stable id using the `idMap` the API returns (spec section 3), never Mermaid click directives.
* `src/components/RepoView.tsx`: loads a diagram, renders Mermaid, owns selection, group expansion and focus-from-search.
* `src/components/Search.tsx`: MiniSearch over `/search-index`; filters for type, tag and scope.
* `src/mermaidRender.ts`: Mermaid config (strict sanitizer, raised size and edge limits, light/dark).
* Expand-in-place groups call the same diagram endpoint with `?expanded=<group ids>`.

## Level 2 (Part 3)
* Reached from a method in a UML diagram, from a function in a file's inspector panel, from a call node in another flowchart, or from search.
* `flow:<function id>` is the flowchart; if it would exceed your node ceiling, or the function has constructs that cannot be charted (nested defs, `yield`, syntax errors), the same id shows the **call graph** instead and says why. `calls:<function id>` always shows the call graph (callers and callees, two hops, one hop if that is over the ceiling).
* Extraction is `flow_extract.py`; call resolution is `calls.py` (imports, aliases, `self.method()`, `self.attr.method()`, `Class.method()`, constructors, simple re-exports). Unresolved calls that plausibly hit project code (unknown receiver with a unique or ambiguous method name, callbacks, `getattr(...)()`) are drawn dashed. Very common builtin method names (`append`, `get`, ...) are ignored on purpose.
* Edge-case styling (except blocks, raises, guard-clause early exits) is a heuristic overlay on the SVG, not part of exported Mermaid.
* Tests never get flowcharts (spec 5.5).
* Debugging: `python -m app.cli flow <owner> <repo> <text>` prints the extracted step tree and each call's resolution for functions whose id contains `<text>`. Flowcharts are built per request, so a ceiling change takes effect immediately.

## Comments, notes, tags (Part 4)
* **Targets.** A comment thread attaches to a *node* (any element id, including flowchart steps), a *link* (edge id) or a *diagram* (diagram id). Replies and resolve/reopen are supported; there is no author, only timestamps (demo users share one computer).
* **Where to use it.** Select a node and open the **Comments** tab in the inspector (or click its badge). With nothing selected the tab comments on the whole diagram. Links: open a node's Comments tab, pick a connection under *Connections*. A diagram with comments shows a small dashed node above the graph; click it to open them. Tags (free text plus presets) and the note live on the **Details** tab.
* **Roll-up badges.** `annotations.compute_counts` counts open/resolved threads per element: *own* (on the element) and *sub* (on anything below it, on its links, or on its diagrams). Step -> function -> class -> file -> component -> parent, so the overview shows where unresolved discussion is. Filled badge = open thread on the element itself, outlined = open thread somewhere below, green check = only resolved threads. A group badge is the sum of its members.
* **Storage.** `comments.json` (`{threads: {id: {target, plan, status, comments[]}}}`) and `notes.json` (`{notes: {elementId: {text}}, tags: {elementId: [..]}}`) per repo, under the repo folder next to `model.json`. Both are keyed by stable element ids, so they survive re-analysis (orphan handling is Part 7).
* **Plan scoping is already in the data model.** Threads have `plan` (null = global). `GET /annotations?plan=<id>` returns global threads plus that plan's; Part 5 only has to pass the id. Notes and tags are not plan-scoped.
* **Search.** Comment text, notes and user tags are indexed; the "open comments" filter and the tag filter (role tags + your tags) are live. Link comments are filed under the link's source element; diagram comments are not search results.
* **API.** `GET /api/repos/{o}/{r}/annotations`, `POST .../comments`, `POST .../comments/{id}/reply`, `POST .../comments/{id}/status`, `PUT .../notes/{element}`, `PUT .../tags/{element}`. Every mutation returns the fresh annotation set.
* Tests: `python tests/test_annotations.py`.
* Not in this part, by design: editing/deleting a posted comment, tags and notes on links or diagrams, anchoring comments on a node when it is renamed or removed (Part 7), comments inside edit mode (Part 5).

## Edit mode: amendments, plans, diff (Part 5)
* **Overlays, not edits.** The generated diagram is never modified. Edits are an ordered list of *operations on stable ids* (`add_node`, `remove_node`, `edit_node` (text, description, component role tags), `add_link`, `remove_link`, `edit_link`, `merge_nodes`, `split_node`, `resolve_call`, `mark_path`), each tagged with the diagram it applies to. `app/overlays.py` applies them and returns a diagram in the same IR, so `mermaid.py` exports the effective diagram with the same deterministic emitter. Operations whose target no longer exists are skipped and reported (`overlay.skipped`, shown as a banner); Part 7 turns that into orphan flagging.
* **Amendment vs plan.** *Amendments* (`amendments.json`, creation order) always apply, with no styling; each can be reverted individually (Amendments & plans). *Plans* (`plans/<id>.json`) apply on top of the current diagram only when selected in the **View** switch; planned additions are dashed green, changes amber. **Diff** view shows Current → plan with removed elements kept in red. Plan styling and diff colours are render-only (`linkStyle`, CSS classes); `exportMermaid` in the diagram response is the clean text.
* **Drafts.** Edit diagram -> Amendment / Edit plan / New plan starts a session. Operations pile up in an undo/redo stack (Ctrl/⌘ Z, Ctrl/⌘ Y; undo stops at what a plan already had saved), and the preview is rendered by the backend: `POST /diagram/{id}` with the draft. Save writes an amendment or the plan's operations. The session lives in `App` (RepoView remounts per diagram), is scoped to the diagrams you edited, and leaving that scope with unsaved edits asks: save, keep editing in the other diagram (extends the scope), or discard, with a remember-my-choice that is changeable in Preferences. Closing the tab with unsaved edits warns.
* **Where to click.** Select a node, open the **Edit** tab: rename/describe/re-tag, links (label, remove, add, confirm an unresolved call), merge with other nodes (the merged node lists its members), split in two (assign edges and members; both parts link back to the source), resolve a dynamic call by choosing the real function, mark a path as edge case / main path, remove. With nothing selected the tab adds a node.
* **Comments in plans.** Comments written while a plan (or its diff) is the selected view carry that plan's id and stay inside it; deleting a plan deletes them. Notes and tags are not plan-scoped.
* **API.** `GET /diagram/{id}?view=current|plan:<id>|diff:<id>`, `POST /diagram/{id}` (draft preview), `GET/POST /amendments`, `DELETE /amendments/{id}`, `GET/POST /plans`, `GET/PUT/DELETE /plans/{id}`.
* Tests: `python tests/test_overlays.py`.
* Known limits: other views (search index, annotations roll-up, source links) still use the generated model, so a node added by an overlay is not searchable and cannot be dived into; a plan abandoned right after "New plan" stays as an empty plan (delete it in Amendments & plans); promotion of amendments/plans is later by decision.
