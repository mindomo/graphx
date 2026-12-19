# Changelog

All notable changes to Graphx are listed here. Graphx is a fork of
[Git Graph+](https://github.com/the0807/git-graph-plus) 0.8.0; for the history
before the fork, see the Git Graph+ changelog.

## 1.2.0 (2026-12-19)

- **Search in the Graphx View** - A search button beside the branch picker
  (or Ctrl/Cmd+F in the view) finds commits by message, author, hash, branch or
  tag. The view then lists only the matching commits, with the words found
  highlighted; Enter and Shift+Enter move between them, **Load more** searches
  further back in the history, and Escape brings the graph back.

## 1.1.0 (2026-12-16)

- **Deleted Upstreams Marked** - In the branch picker and the Branches view, a
  local branch whose upstream was deleted on the remote has a crossed-out cloud
  where its ahead/behind counts would be. It shows once a fetch that prunes
  (Graphx's own do) has noticed the deletion.

## 1.0.1 (2026-12-15)

- **Smaller Download** - The package no longer carries its own set of file
  icons. File lists show your VS Code file icon theme as before; with file icons
  turned off, or a theme Graphx can't draw, they show plain file and folder
  icons.

## 1.0.0 (2026-12-15)

The first release of Graphx. Its aim is a complete Git panel on the left, in
VS Code's Source Control view: the history, branches and worktrees at a glance
and the everyday operations a click away, while the editor stays free for your
code and every diff opens in VS Code's own full-size diff editor.

### The Source Control panel

- **Graphx View** - A compact commit graph in the Source Control panel, next to
  Changes: message, short age (`2d`, `3w`, `1y`) and the author's picture, with
  no column header, loaded from its own small bundle (no syntax highlighter) so
  it opens at once. Its header shows the checked-out branch (the short hash when
  HEAD is detached) and follows checkouts made anywhere. The Source Control
  title bar's graph button shows or hides it. Only this view is shown at first;
  Branches, Remotes, Tags, Stashes and Worktrees start hidden and can be shown
  from the Source Control "…" menu → Graphx → Views.
- **This Branch First** - The view shows the checked-out branch and its
  upstream by default. The picker above it switches to **All branches**
  (remembered) or to any branch, remote branch or tag, with a filter and groups
  (Local, each remote, Tags) that fold; each branch shows its commits
  ahead/behind. Click shows it, double-click checks it out, right-click opens
  the branch menu, ⇄ compares it with the current branch. The ↓/↑ counts jump to
  the upstream's tip and to your last commit.
- **Worktrees in the Picker** - With more than one worktree, the picker lists
  them first: each folder with its branch (or commit), "this window" for the
  one you are in, and a warning when a folder is gone. Click shows its
  history, double-click (or its window button) opens it in a new window,
  right-click offers Open in File Explorer, Copy Path, Remove and Prune; **Add
  Worktree...** ends the group. Double-clicking a branch checked out in another
  worktree opens that worktree.
- **Files in Place** - Click a commit to open the files it changed right under
  its row, as a tree or a list with your file icon theme and each file's lines
  added and removed. A file opens in VS Code's diff editor, using the whole
  editor area, and the list keeps the file of the open diff selected (also
  through Next/Previous Change and tab switches). Maximize spreads the files
  over the whole view. A one-line summary (author, age, hash) opens the full
  message, dates, parents and labels.
- **Working Changes** - The top row is always Working Changes (the number of
  changed files and the current branch). Click it to see the uncommitted files
  under **Staged Changes** and **Changes**, with line counts, opening their
  staged or unstaged diff; the list follows your saves.
- **To Pull and To Push** - Commits on the upstream you have not pulled have a
  hollow blue ↓ node and a dashed line; commits you have not pushed an orange ↑
  node.
- **Bring Fetched Commits In** - When the upstream has new commits, a bar says
  how many, with Fast-forward, or Merge and Rebase once your branch has commits
  of its own. The ↓ count does the same in one click, double-clicking the
  upstream's label too, and an incoming commit's menu brings your branch up to
  that commit. Uncommitted changes are stashed and put back.
- **One-Click Fetch** - The view's Fetch button fetches from every remote (with
  prune) at once, with a progress bar. Refresh is shown only with
  `graphx.autoRefresh` off, since the view follows the repository by itself.
- **Fast-Forward Any Branch** - Right-click a local branch that is behind its
  upstream and choose **Fast-Forward to 'origin/…'** without checking it out
  first; a branch checked out in another worktree is fast-forwarded there.
- **Hover Cards** - Resting on a commit opens a panel under it with the author,
  age, hash, files changed, lines added and removed and the whole message.
  Labels, nodes, author pictures and the graph's lines have cards that say what
  they are and what a click does; resting on a label lights up its lane.
- **Graphx Menu** - The Source Control "…" menu has a Graphx submenu: open the
  graph, compare, fetch/pull/push, create, manage, refresh, show any view, and
  Settings.

### Branches and Compare

- **Branches View** - Rewritten as a fast webview: Local, then each remote's
  branches, drawn only for the rows in view (thousands of branches stay quick),
  with full keyboard navigation and right-click menus. Rows look like the
  picker's: the branch's lane colour, a worktree icon and path for a branch
  checked out elsewhere, a cloud for remote branches, coloured ↑/↓, and a
  Worktrees group with the picker's operations. Shown beneath the graph by the
  Branches button in the Graphx view's title bar.
- **Compare Branches** - Pick two branches (or a branch and any commit you
  type) from the branch picker, opened right in the view, and see the files
  that differ between them in the Branches view, as a tree or a list with line
  counts; each file opens in VS Code's diff editor. **Compare with…** in any
  branch menu starts it. The Command Palette keeps VS Code's quick pick.

### Graph

- **Avatars on the Nodes** - Every commit node is the author's picture in a
  ring of its lane's colour; the Author column is gone and lanes are tighter.
  People without a picture get two-letter initials. Custom pictures can be
  saved as `~/.config/git/avatars/<email>.png` (or `.jpg`, `.gif`, `.webp`,
  `.svg`), with nothing fetched over the network.
- **Bundled Parallel Lines** - Where 3 or more branch lines run side by side
  without commits, they are squeezed together, so the messages start further
  left; the lines narrow and widen in smooth S-curves. Turn it off with
  `graphx.bundleParallelLines`.
- **Color-Blind Friendly Branch Colors** - The graph has new default lane
  colors: eight that stay apart with red-blind and green-blind vision too,
  instead of twelve with near-duplicates.
- **Separate Colors for Light Themes** - Light themes have their own, darker
  list (`graphx.graphColorsLight`), so no line fades into the background; a
  branch keeps its hue when the theme changes. If you set only
  `graphx.graphColors`, it still applies to every theme. The graph now hands out
  as many colors as your list has (it always counted on twelve).
- **Branch Folding** - Fold chevrons sit in a column in front of the graph: a
  merge folds the commits it brought in, a branch tip folds its own commits
  (shown as `+N`).
- **Show One Branch** - Click a branch label to see only that branch's history;
  **← All Branches** brings the full graph back. Double-click still checks out.
- **One Author's Commits** - Alt+click an author's picture (or **Show Only
  Commits by …**) to list only their commits, `.mailmap` included.
- **Tooltips Everywhere** - Buttons and labels in the Source Control graph and
  the Branches view have tooltips that say what they do, and long ones wrap to
  the view's width.

### Files and Diffs

- **Next/Previous Change Across Files** - In a diff editor, `Alt+F5` past a
  file's last change opens the next file of the list the diff came from (a
  commit, a comparison or the uncommitted changes), and `Shift+Alt+F5` goes
  back. Turn it off with `graphx.navigateChangesAcrossFiles`.
- **Line Counts and Icons** - File lists show each file's lines added and
  removed, and draw font icon themes such as Seti, VS Code's default, with the
  theme's own glyphs and colours.
- **Fast File Lists** - Only the rows in view are drawn, so commits and
  comparisons with tens of thousands of files open and scroll at once.

### Performance

The loading, refreshing and drawing of the graph were rewritten so their cost
follows what changed or what is on screen, not the size of the history.
Measured on 100,000- and 500,000-commit repositories on Windows:

- **First page** - The first 200 commits of a 500,000-commit history appear in
  about 120 ms instead of 670 ms.
- **Load more** - `git log` stays open, paused, and Load more reads only the
  next page; the layout continues from the last row and only the new rows are
  sent: 50 more commits after 5,000 take about 13 ms and 30 KB instead of about
  0.5 s and 10 MB.
- **Saving a file** - Updates only the Working Changes row, with no git process
  and no relayout.
- **Refreshing** - Branches, tags and remote branches come from one git
  command; stashes, worktrees and remotes are read only when their files
  change; all views of a repository share one copy and one file watcher. A full
  refresh starts 2–3 git processes instead of 8.
- **Scrolling** - Lines and nodes are drawn on a canvas and rows are recycled:
  work per frame went from about 40 ms to about 5 ms with thousands of rows.
- **Diffs and details** - A file's diff loads in about 50–90 ms instead of
  0.4–1 s (git reads run in parallel, through one long-running
  `git cat-file` process, and highlighting fills in after the plain diff
  shows); 20,000 changed files open in under 0.1 s instead of 3 s; images are
  sent as bytes.
- **Smaller bundles** - Dialogs and the Markdown renderer load on first use:
  the graph's script is about 360 KB instead of 530 KB, the Source Control
  graph's about 240 KB instead of 350 KB.
- **Fewer git processes** - Commit messages are fetched for the rows on screen
  only; several selected commits are one git command; statistics are one pass;
  avatars are asked for in batches.

### Other Changes

- **Renamed to Graphx** - Published as `mindomo.graphx`. Command, view and
  setting IDs are `graphx.*` (`gitGraphPlus.*` in Git Graph+).
- **English Only** - The Korean and Chinese translations and the locale setting
  were removed.
- **Requires VS Code 1.101 or Later** - The first version whose extension host
  runs Node.js 22.
- **Toolchain** - TypeScript 6, Svelte 5, Vite 8, Vitest; the test suite runs
  on Windows and Linux, with benchmarks for the extension host and the webview.

### Bug Fixes

- Loading more commits in a filtered graph keeps the branch or source filter.
- The diff of a renamed file reads its left side from the old path.

## 0.1.0 (2026-12-06) - Forked from Git Graph+

Graphx starts as a fork of [Git Graph+](https://github.com/the0807/git-graph-plus)
0.8.0 by the0807, bkk21 and the Git Graph+ contributors (commit `393c697`),
under the Apache License 2.0. Everything Git Graph+ 0.8.0 offers comes with
it: the interactive commit graph, branch, tag, stash and worktree management,
merge, rebase and interactive rebase, cherry-pick, revert and reset, conflict
prediction and resolution, the diff viewer, Git Flow, Bisect, LFS, submodules,
statistics and the reflog. See NOTICE and LICENSE.
