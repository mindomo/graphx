# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Git Graph Next is a VS Code extension that provides a full-featured Git GUI — commit graph visualization, branch/tag/stash/worktree management, diff viewer, and more. It uses a **two-process architecture**: a Node.js extension host (backend) and a Svelte 5 webview (frontend).

## Build & Development Commands

```bash
# Install dependencies (both root and webview-ui)
npm install && cd webview-ui && npm install && cd ..

# Build everything (extension + webview)
npm run build

# Development mode (watches both extension and webview)
npm run dev

# Build individually
npm run build:extension    # esbuild bundles src/extension.ts → dist/extension.js
npm run build:webview      # vite builds webview-ui → webview-ui/dist

# Lint (ESLint: typescript-eslint + eslint-plugin-svelte recommended, both projects)
npm run lint

# Type checking (no emit)
npm run typecheck          # runs tsc --noEmit on the extension

# Webview type checking
cd webview-ui && npm run check   # runs svelte-check

# Tests
npm test                   # vitest run (all: backend + webview projects)
npm run test:watch         # vitest in watch mode
npx vitest run --project backend   # only extension-host tests
npx vitest run --project webview   # only Svelte/webview tests
npx vitest run src/git/__tests__/git-service.test.ts  # single test file

# Benchmarks (results in bench/results/<label>.json)
npm run bench -- --label x --sizes 10000,100000 --repo .   # extension host: git, layout, payloads
npm run build:webview && node bench/webview.mjs --size 100000 --label x   # webview in headless Chrome: load, scroll work per frame, Load more
node bench/webview.mjs --profile --dist webview-ui/dist-bench   # + CPU profile of a scroll (build dist-bench with: cd webview-ui && npx vite build --minify false --outDir dist-bench)
node bench/webview.mjs --shot graph.png   # + screenshots of the graph (top, and scrolled), to check the drawing

# Package for marketplace
npm run package            # vsce package → .vsix file
```

## Architecture

### Extension Host (Backend) — `src/`
- **`extension.ts`** — Entry point. Registers commands, tree views and the file watcher (there is no auto-fetch).
- **`git/git-service.ts`** — `GitService`, one per repository: every git command goes through it. The file is only the core (runner, environment, cat-file readers, caches, `assertSafeRef`/`assertSafePath`, `exec`/`execLog`); the commands live per domain in **`git/service/*.ts`** (`history`, `refs`, `diff`, `commit-diff`, `branches`, `tags`, `conflicts`, `rebase`, `remotes`, `config`, `stash`, `bisect`, `worktrees`, `lfs`, `flow`) as `<x>Methods` objects whose methods take `this: GitService`, installed on the prototype at the bottom of git-service.ts (an `interface GitService extends DomainMethods` merges their types), so callers see one class. Add a command to its domain module; core members it needs must not be `private`.
- **`git/runner.ts`** — `GitRunner`: spawns git (`-c core.quotePath=false`, the service's env), `run()` buffered (bounded) or `records()` streamed and split on a separator (backpressure; killed when the consumer stops), with timeout, `AbortSignal` and the activity log; failures are `GitError`/`GitAbortError` (`git/git-error.ts`). **`git/scheduler.ts`** — `gitScheduler`, shared by all repos: at most 8 git processes, `interactive` (what the user waits on: clicked diffs, fetch/pull/push) never queues, `background` (signatures, stats, LFS locks, commit-graph write) at most 2 and only when nothing `normal` waits. Pass `priority` to `exec`. Each `spawn()` blocks the thread ~10 ms on Windows: start what the critical path waits on first (see `log()`), and avoid spawns you don't need.
- **`git/log-format.ts`** — `LOG_FORMAT` / `LOG_FORMAT_ARG` / `LOG_RECORD_SEP`: the one `git log` format for commit rows, parsed by `parseCommitRecord` (git-parser.ts); `log()` streams it (`execLog` → `parseLogStream`).
- **Graph walk** — `GitService.logPage(options)` (what MainPanel uses): the first `limit` walked commits (stash rows and the Working Changes row added, not counted), `hasMore` from a one-record look-ahead, and a **`LogCursor`** (`git/log-cursor.ts`): `git log` left running, paused by backpressure, so Load more (`MainPanel.loadLogWindow`) reads only the next page; closed after 15 s unused, on any new walk (refresh, filter/focus/sort change, repo switch) and at the end of history. Stash rows whose base is on a later page are spliced in when it arrives. Load more sends the payload `version` it shows as `have`; when the new payload only adds rows below that one, the reply is a **`logAppend`** (`shared/graph/append.ts`: `diffGraph` → the new rows, links from the first changed one, changed paths as kept-prefix + tail; the webview's `commitStore.appendData` → `applyGraphAppend`, then handled like `logData`; a webview not at `base` asks for the whole log). **Bodies:** posted commits have no `body` (`MainPanel.toWire`, one stripped copy per commit so rows stay the same objects; the Working Changes row keeps its counts). The webview fetches what it shows through `lib/stores/bodies.svelte.ts` (`bodyStore.of(commit)` reactive, `load` batched into one `commitBodies` RPC, answered from the posted log, else one `git log --no-walk`); actions that prefill a message (amend, autosquash, squash) wait for `withBodies` and stop with an error if it fails. The search bar matches bodies through the `searchBodies` RPC and merges them in. Read a graph commit's body with `bodyStore.of`, never `commit.body`. With reflog commits shown there is no cursor (reachability needs the whole list). `log()` is the one-shot form. Tags: `LogOptions.tagRefs` = the tags to start from; MainPanel passes `RepoState.tagRefsForLog()` (only tags no branch reaches, probed in the background with `unreachableTagRefs`; at 500K commits `--glob=refs/tags` alone made the first page 1.1 s instead of 70 ms); undefined = `--glob=refs/tags`. A save that only changes the Working Changes counts posts `workingChanges` (just the row), no log and no layout.
- **Refs** — `branches()` and `tags()` share one `git for-each-ref` (`refsSnapshot()`, `REFS_SNAPSHOT_FORMAT` → `parseRefsSnapshot`; tags sorted newest first in JS). No `%(refname:short)` in it: git checks each short name against six lookup rules, ~150 ms for a few hundred refs on Windows; `shortenRefName` gives the same names from the listed refs. `head()` reads `HEAD` / the ref / `packed-refs` files (`git/ref-files.ts`), `git rev-parse` only when they don't say plainly (reftable, symbolic chains).
- **`git/git-parser.ts`** — Parses raw git output (log, diff, branch list, etc.) into typed structures.
- **`git/git-graph-builder.ts`** — Builds the visual graph layout (rail assignment, merge lines) from parsed commits. **`GraphLayout`**: `push(commits)` lays out the next rows (the lane state carries on), `result(commits, branches, options)` adds what looks at the whole window (remote-only/pushed flags, a rail's pattern colour set by a tip lower down, folds, the lines still open at the bottom, bundling) and never changes what an earlier `result()` returned; rows pushed in pages lay out exactly as in one push (`graph-append.test.ts`). `buildFullGraph` = one push + result. MainPanel keeps one (`layoutRows`) and continues it when the new rows start with the rows it laid out (Load more).
- **`git/lane-bundling.ts`** — `bundleIdleLanes()`, the builder's optional last pass (`bundleIdleLanes` option, setting `gitGraphPlus.bundleParallelLines`): a lane with no commit node in a row (nor one row above/below) is squeezed to `BUNDLED_W` when 3+ neighbouring lanes are for 4+ rows; lines that bend or take merge links squeeze too. A lane squeezed on both sides of a gap of up to `MAX_BRIDGE_ROWS` rows (its commits, too few idle neighbours) stays squeezed through it, so neighbours don't swing out and back around a commit; its avatar is drawn over the squeezed lines, and the row's text margin still clears the avatar. Lane x is then per row; points on a row boundary take the average of the two rows, and transition points carry `ease` so the webview draws a symmetric S-curve (exactly halfway at the boundary, where links and bends meet it). Each row's text margin also clears every line crossing the row (a multi-row bend's farther end) and never exceeds the unsqueezed one. Needs x on the builder's lane grid (10 + 12k), else it returns the graph unchanged.
- **`git/patch-builder.ts`** — Builds patches for reverse-changes (undo file/hunk/line against working tree) and `.patch` export.
- **`git/git-error-formatter.ts`** — Normalizes raw git stderr into user-facing error messages.
- **`git/cat-file-batch.ts`** — `CatFileReader`: a long-lived `git cat-file --batch` / `--batch-check` process (requests in on stdin, answers in order), closed after 5 s idle so it doesn't keep packs open (Windows `git gc`). GitService reads objects through `lookupObject()` (file snapshots, images, parents via `<sha>^N`, `resolveCommits`, `resolveDiffBaseRef`, `fileExistsAtRef`); `undefined` = reader unavailable → the old one-off command runs. Never send `:<path>` (the index is read once, so it would be stale). Unit tests that stub `exec` also stub `lookupObject` to `undefined`, and call `routeLogThroughExec(service)` (`src/git/__tests__/route-log-through-exec.ts`) so the streamed graph log reaches their stub.
- **`git/git-binary.ts`** — Holds the resolved path to the `git` executable (module-level, defaults to `'git'` on PATH). `extension.ts` resolves VS Code's `git.path` setting at activation and calls `setGitBinaryPath` so all spawn sites pick it up (matters on Windows portable/MSYS2 installs).
- **`git/vscode-git-bridge.ts`** — Bridges to the built-in `vscode.git` extension API (only the bits we use) to delegate credential auth on fetch/push.
- **`git/types.ts`** — Re-exports `shared/model` (git + graph types) and adds the extension-only ones (`LogOptions`, `CompareResult`).
- **`panels/MainPanel.ts`** — Graph webview controller: log/graph state, refreshes, repo switching; dispatches the webview's messages to the handler table (`features/`) and RPC calls to its `RpcServer`. Runs behind a `GraphHost` in either an editor tab (`MainPanel.currentPanel`) or the sidebar webview view (`MainPanel.sidebarView`, slim `sidebar.js` bundle, refreshes skipped while hidden).
- **`features/`** — The graph webview's message handlers, one module per domain (`branches`, `rebase`, `commits`, `sync`, `remotes`, `tags`, `stash`, `worktrees`, `diff`, `conflicts`, `bisect`, `flow`, `lfs`, `misc`). Each `<x>Feature(ctx)` returns `handlers` for its message types (plus `onRepoSwap` if it keeps per-repo state, e.g. the diff sequence guards); `ctx` (`features/context.ts`, `FeatureContext`) is what it may use of the panel (`git`, `post`, `refreshAll`, path checks...). MainPanel spreads them with its own `graphHandlers()` (log, view state, search, reflog, stats, repos) into one `HandlerTable`: a message type without a handler is a type error, and `features/__tests__/features.test.ts` fails if two features handle the same type.
- **`utils/rpc-server.ts`** — `RpcServer`, the extension side of the request/response calls in `shared/protocol/rpc.ts` (answers under the call id, aborts on `rpcCancel` and on dispose).
- **`repo/`** — **`RepoState`** (`repo-state.ts`, no vscode import): one repository's refs (branches, remote branches, tags, HEAD), stash list, worktrees, remotes and Working Changes counts, shared by both graph hosts and the sidebar views. Reads are cached until invalidated; `refresh(domains, { origin, force })` re-reads refs (one `for-each-ref`, HEAD from the ref files), checks stash/worktrees/remotes/operation by file fingerprint (`domains.ts`, no process), compares the counts, and emits `onDidChange` with only the domains that really changed (`origin` = who ran the operation, so a host skips its own echo). While nobody holds `keepFresh()`, watcher invalidations run no git (passed on unverified). `setLive(false)` (autoRefresh off) = every read goes to git. **`repo-registry.ts`** (vscode-aware): `registry.acquire(path)` → refcounted `RepoHandle`, one `.git` watcher per repo (`domainsForGitPath` classifies; 300 ms debounce, ≥1 s apart), working-tree counts from the built-in `vscode.git` extension's `repository.state` (`countsFromGitExtension`); only without it (disabled, repo not opened there, `git.autorefresh` off, `git.untrackedChanges: hidden`, `git.statusLimit` reached) a working-tree `**` watcher + `git status`. Hosts call `refreshAll()` after an operation; it calls `RepoState.refresh` (origin = the host), which tells everyone else. Unit tests mocking vscode use `src/__tests__/fake-repo-registry.ts`.
- **`services/file-watcher-helpers.ts`** — `resolveGitDirs` (per-worktree gitdir + common dir).
- **`services/repo-discovery.ts`** — Discovers git repos and submodules in the workspace.
- **`services/avatar-cache.ts`** — Caches Gravatar avatars for commit authors ("no picture" is cached too, as an empty entry; `get` returns null and the webview draws initials: `lib/utils/initials.ts`, `components/common/Avatar.svelte`, and the graph node's own disc). **`services/avatar-folder.ts`** — User pictures in `~/.config/git/avatars/<email>.<ext>`, checked first; matched against the folder listing, never a path built from the (untrusted) commit email.
- **`views/`** — TreeDataProviders for the Source Control sidebar views (branches, remotes, tags, stashes, worktrees). They read through `RepoReads` (`setGitService` takes the active repo's RepoState); extension.ts re-reads only the visible views whose domains changed and holds `keepFresh` while any is visible.
- **`views/branches-webview.ts`** — The Branches view is a **webview view** (`BranchesWebview`, bundle `branches.js` → `BranchesApp.svelte`), not a TreeDataProvider: it keeps the branches/remotes and the current comparison and re-posts them whenever the webview is (re)created. Right-click menus are the page's own (the graph's `ContextMenu`; rows `preventDefault` so VS Code's Cut/Copy/Paste menu never shows): an item posts `runCommand` `{command, branch?: {name, remote?}, remote?: {name}}` and the extension runs `gitGraphPlus.<command>` (whitelisted in `BRANCH_VIEW_COMMANDS`) with the `{ branch }` / `{ remote }` argument the native tree items had. The other sidebar views (Remotes, Tags, Stashes, Worktrees) are still native trees.
- **`views/branch-compare.ts`** — Compare Branches inside the Branches view: picks the second ref, then sends `BranchesWebview.setCompare()` (files between the two tips, `git diff base compare`; line counts follow via `setCompareLineStats`, keyed by the comparison `id`), and sets `gitGraphPlus.branchCompareActive` (hides the branch toolbar buttons). A refresh (the file watcher fires on every working-tree write, e.g. a background build) keeps the comparison `id` and lists the files again only when a tip's commit moved (`GitService.resolveCommits`); BranchesWebview also skips re-posting unchanged branches/line counts, so nothing redraws. The view keeps its title; the page shows a `← base <> compare` row (Back, also Escape) with the tree/list toggle, like the sidebar graph's commit files header. A commit's changed files are shown in place by the sidebar graph (see `SidebarApp.svelte`).
- **`panels/webview-support.ts`** — What every webview needs (HTML shell per bundle, resource roots, tree settings, file icon theme), shared by MainPanel and BranchesWebview.
- **`services/diff-opener.ts`** — Opens files in VS Code's diff editor via `git:` URIs; shared by MainPanel and the trees.
- **`services/change-navigator.ts`** — Next/Previous Change across files (`gitGraphPlus.nextChange`/`previousChange`, bound to Alt+F5 / Shift+Alt+F5 in diff editors). Runs VS Code's own `compareEditor.next/previousChange` and, when the cursor wraps around (or doesn't move), opens the neighbouring file of the current `ChangeList`: the last one remembered by whatever opened a diff (MainPanel `openDiff`, the Compare tree), else the uncommitted changes when the diff is a working-tree/index one.

### Webview (Frontend) — `webview-ui/`
- **Svelte 5** (runes) with Vite, outputs to `webview-ui/dist/`.
- **`src/App.svelte`** — Root component; routes between Graph, Reflog, and Stats views.
- **`src/SidebarApp.svelte`** / **`src/sidebar.ts`** — The sidebar graph: `CommitGraph` with `compact` (graph / message / short-age columns, no column header), no details panel; resting on a commit opens `components/sidebar/CommitHoverPanel.svelte` under the row (stats from `getCommitStats` → `git diff --shortstat`); double-clicking a commit swaps the graph for `components/sidebar/CommitFilesPanel.svelte` (its changed files, Back/Escape returns; the graph stays mounted, hidden). Built separately by `vite.sidebar.config.ts` into `dist/sidebar.js` so Shiki stays out of it; keep CommitDetails/highlighter imports out of anything it reaches.
- **`src/BranchesApp.svelte`** / **`src/branches.ts`** — The Branches view (built by `vite.branches.config.ts` into `dist/branches.js`; same Shiki rule): the branch tree (`lib/utils/branchTree.ts`) and, while comparing, Compare Branches' `FileTreeList`.
- **`src/components/common/VirtualRows.svelte`** — Generic fixed-row-height virtual list (draws only the rows in view + overscan; the list takes focus, `aria-activedescendant` names the row). **`components/sidebar/FileTreeList.svelte`** — the changed-files tree/list on top of it (commit files in the sidebar graph, Compare Branches); stays fast with tens of thousands of files.
- **`src/components/layout/SharedModals.svelte`** — Modal dialogs shared by both graph hosts.
- **`src/components/graph/`** — `CommitGraph.svelte`: hand-virtualized DOM rows under a **canvas lane layer**. The lanes, merge links and nodes of the rendered window are a draw list (`lib/graph/scene.ts`, pure: `buildScene`, `buildPathD`; tested directly) painted by `lib/graph/paint.ts` (`GraphPainter`: `Path2D` from the path data, theme colours read from CSS variables, pictures loaded once) onto a canvas that covers the row window and is redrawn only when the window moves a row. Component tests mock the painter and assert on the scene it was given. The rows are a **pool**: slot `i % poolSize` shows row `i` (rows `[startIndex, startIndex + poolSize)`, positioned by `top`), so scrolling refills only the slots whose row changed; DOM order is not row order (find a row by `data-hash`), and a focused row reused for another commit is blurred. The canvas takes no pointer events: one `.node-hit` target follows the hovered row's node (author tooltip, clicks act on the row). The right-click menus are built by `lib/graph/commit-menu.ts` (`commitMenuItems` / `uncommittedMenuItems`) from the stores plus a `CommitMenuContext` the graph passes in (its state, and actions for the modals it hosts). Commit nodes are the author's avatar (clipped to a circle; plain dots when avatars are off), so there is no author column; lanes are spaced wider for them (`X_SCALE`). Fold chevrons sit in a gutter in front of the graph (`GUTTER_W`, only when some row folds): `foldKind` `merge` folds a merge's merged-in side, `branch` a non-merge tip's own commits (`git/commit-filter.ts`; the message is still `setMergeCollapsed`). The top `UNCOMMITTED` row is always there ("Working Changes", body `{ staged, unstaged, files }`, files 0 when clean, in both graphs): test for real changes with `commitStore.hasWorkingChanges`, never by the row's presence. Clicking a branch label (after a 250 ms wait so a double-click can still check out) focuses the graph on that branch: `commitStore.focusOnBranch(fullRef)` → getLog `focusBranch` + `keepFilters`; MainPanel's `focusedBranch` overrides the branch filter without replacing it (never saved, ends on Back = `focusBranch: null`, a branch-filter change, a pinned reveal, a repo switch, or when its log fails), and `BranchFocusBar` above the graph (both hosts) shows it. getLog senders that don't know the filters (Load more) send `keepFilters: true`; otherwise absent filters mean none.
- **`src/components/commit/`** — CommitDetails panel with diff viewer (uses Shiki for syntax highlighting).
- **`src/components/modals/`** — Modal dialogs for git operations (create branch, merge, rebase, etc.).
- **`src/components/layout/`** — Toolbar and BottomPanel layout components.
- **`src/components/common/`** — Shared UI: context menus, search bar, image diff, stats view, bisect banner.
- **`src/components/rebase/`** — Interactive rebase UI with drag-to-reorder.
- **`src/lib/stores/`** — Svelte stores for shared state management. Anything run per rendered row (the date cells: `utils/date-format.ts`) must stay cheap: Intl formatters are cached per locale/options, and a row's costly, rarely shown tooltip text is passed to `use:tooltip` as a function (made on hover).
- **`src/lib/actions/`** — Svelte `use:` actions (e.g. drag-to-rebase/merge interactions).
- **`src/lib/i18n/`** — Webview UI strings (`en.ts`) and the `t()` lookup.
- **`src/lib/vscode-api.ts`** — `acquireVsCodeApi()`; `postMessage` takes only the protocol's message types.
- **`src/lib/host.ts`** — The one `window` message listener: `onMessage(type, fn)` / `onAnyMessage(fn)` subscribe (return the unsubscribe, for `onMount`/`$effect` cleanup; subscribers run in subscription order) and `request(method, params, { signal, timeoutMs })` calls an RPC method. Never add a `window.addEventListener('message', …)`. Tests answer calls with `answerRpc` / `failRpc` from `src/__tests__/rpc.ts`.

### Shared code — `shared/` (import as `@shared/...` from both sides)
- **`shared/model/`** — The data both sides see, defined once: `git.ts` (commits, refs, branches, diffs, flow...), `graph.ts` (the laid-out graph, `CommitGraphData`), `theme.ts` (file icon theme, syntax theme, grammars). `src/git/types.ts` and `webview-ui/src/lib/types.ts` re-export them (plus each side's own types). Types only.
- **`shared/graph/append.ts`** — `diffGraph` / `applyGraphAppend`: a log payload as a change to the one the webview has (`logAppend`); applying the delta gives the new payload exactly.
- **`shared/protocol/messages.ts`** — Every pushed message: `WebviewMessage` (graph webview → extension), `ExtensionMessage` (extension → graph webview), the Branches view's `BranchesViewMessage` / `BranchesHostMessage`, `ShowModalPayload`.
- **`shared/protocol/rpc.ts`** — Request/response calls (`RpcMethods`: `checkDirty`, `predictConflicts`, `predictCherryPickConflicts`, `getGrammar`, `commitBodies`, `searchBodies`). Use one for anything that answers a single caller; pushed state stays a message.
- The alias is set in both tsconfigs, the three Vite configs and `vitest.config.mts`; esbuild reads the tsconfig.

### Extension ↔ Webview Communication
All communication is via `postMessage` / `onDidReceiveMessage`, typed by `shared/protocol/`. In the extension, `MainPanel.post` takes `ExtensionMessage`, and incoming messages go to the `RpcServer` (`rpc` / `rpcCancel`) or the handler table (`features/`). In the webview, everything goes through `lib/host.ts`.

> ⚠️ Svelte 5 `$state` values are reactive proxies. Passing one directly to `postMessage` throws `DataCloneError` (silently failing). Spread/snapshot the value (`$state.snapshot(...)` or `{ ...value }`) before posting.

### UI strings (English only)
- The extension ships in English only; there is no UI language setting.
- Extension strings: `l10n/bundle.l10n.json` via `utils/l10n.ts` / `vscode.l10n.t()`; manifest strings: `package.nls.json`.
- Webview strings: `webview-ui/src/lib/i18n/en.ts`, looked up with `t()`. Keep user-facing text out of components.

## Key Conventions

- Extension is bundled with **esbuild** (CJS, Node target). Webview is bundled with **Vite** (ESM, browser target).
- `vscode` is an external dependency (not bundled) — provided by the VS Code runtime.
- **`git/` modules stay free of any `vscode` import** so GitService and parsers remain unit-testable against the real git CLI. Anything vscode-aware (settings, the built-in git extension API) lives in `extension.ts`/`panels/` or a dedicated bridge (`vscode-git-bridge.ts`) and is injected in (e.g. `setGitBinaryPath`).
- **Guard rapid async with `utils/sequence-guard.ts`** (`SequenceGuard`): `issue()` a ticket before a request, and only apply the result if the ticket `isCurrent()` after the await — prevents a late-finishing older request (rapid clicks on different commits/files) from overwriting a newer one.
- User-facing settings live under the `gitGraphPlus.*` namespace and are read via `utils/config.ts` (e.g. `timeout` seconds → `GitService.setDefaultTimeout`, initial/load-more commit counts). Add new settings to `package.json` `contributes.configuration` and read them through there.
- The extension activates on `onStartupFinished`; on activation it discovers repos in the workspace and is a no-op when none exist.
- Tests use **Vitest**, split into two projects in `vitest.config.mts`:
  - `backend` — extension-host code (`src/**/*.test.ts`), node env, runs against the **real `git` CLI**. Integration tests in `src/git/__tests__/integration/` spawn real git/git-flow/git-lfs and use a 30s timeout.
  - `webview` — Svelte components/stores (`webview-ui/src/**/*.test.ts`), happy-dom env.
  - `backend` loads `src/__tests__/setup-backend.ts`, which points `GIT_CONFIG_GLOBAL`/`GIT_CONFIG_SYSTEM` at `/dev/null` so a developer's own git config (e.g. `core.autocrlf=true` on Windows) can't leak into tests. Spawn git in tests with `execFileSync('git', args)` (no shell), and build expected paths with `path.join`/`resolve`: the suite must pass on Windows as well as on Linux CI.
  - `npm test` runs both. Coverage is uploaded to Codecov; vscode-bound modules (`extension.ts`, `panels/`, canvas/shiki webview code) are excluded from the % — see the comments in `vitest.config.mts`.
- **Licensing:** this is a modified fork of Git Graph+ (Apache-2.0): keep `LICENSE` and `NOTICE`. `THIRD_PARTY_NOTICES.md` is generated by `npm run notices` (CI fails when it is stale): re-run it after changing dependencies, and add any code ported from elsewhere to `PORTED` in `scripts/third-party-notices.mjs`. Never copy code from mhutchie's Git Graph (its licence forbids derivatives).
- Staging, committing, and inline blame are intentionally delegated to VS Code's built-in Source Control; Git Graph Next focuses on everything else.
