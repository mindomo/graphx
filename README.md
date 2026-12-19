# Graphx

[![VS Code Marketplace](https://img.shields.io/badge/Install-VS%20Code%20Marketplace-007ACC?logo=visual-studio-code&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=mindomo.graphx)
[![Open VSX](https://img.shields.io/badge/Install-Open%20VSX-a60ee5?logo=eclipse-ide&logoColor=white)](https://open-vsx.org/extension/mindomo/graphx)

[![CI](https://github.com/mindomo/graphx/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/mindomo/graphx/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/mindomo/graphx/branch/main/graph/badge.svg)](https://codecov.io/gh/mindomo/graphx)

[![License](https://img.shields.io/badge/License-Apache%202.0-green.svg)](LICENSE)

**A complete Git panel in VS Code's Source Control sidebar.** See your history, branches and worktrees at a glance and act on them in a click, while the editor stays free for your code and every diff opens in VS Code's own full-size diff editor.

> Staging, committing, and inline blame use VS Code's built-in Source Control. Graphx focuses on everything else.

<p align="center">
  <img src="resources/main.gif" alt="The Graphx view in Source Control: hover cards, a commit's files under its row, all branches" />
</p>

---

## Why Graphx

Graphx is a fork of [Git Graph+](https://github.com/the0807/git-graph-plus). Git Graph+ shows its graph in an editor tab, with the commit details and diffs in a panel at the bottom of that tab. Graphx keeps that editor graph, and adds what it set out to build: **a fully functional Git panel on the left.**

- **Everything on the left** - The graph, the branch picker, worktrees, changed files, branch comparison and the everyday operations live in the Source Control panel, next to Changes. Your editor stays as it is: no graph tab covering the code you are working on.
- **Diffs use the full space** - A changed file opens in VS Code's own diff editor across the whole editor area, not in a panel under the graph. `Alt+F5` walks through every change of a commit, a comparison or your working tree, file after file.
- **Easy overview** - Your branch and its upstream first, the commits to pull and to push marked in the graph, ahead/behind counts on every branch, and the branch colours of the graph everywhere.
- **Quick operations** - Check out, fetch, fast-forward or bring in the incoming commits, compare branches, open, add or remove a worktree: one or two clicks from the sidebar.
- **Faster** - The loading, refreshing and drawing of the graph were rewritten: the first commits of a 500,000-commit history in about a tenth of a second, Load more that reads only the next page, saves that never reload the graph, smooth scrolling, and commits with tens of thousands of files that open at once.
- **Clearer** - Author pictures on the graph's nodes, parallel lines squeezed together, hover cards and tooltips that say what each label, node, line and button is and what clicking it does.

---

## What Graphx Adds

### In the Source Control panel

| Feature | Description |
| ------- | ----------- |
| **Graphx View** | A compact commit graph next to Changes: message, short age (`2d`, `3w`, `1y`) and the author's picture, loaded without the syntax highlighter so it opens at once. Its header shows the checked-out branch. Only this view shows at first; the others are in the Source Control **…** menu → **Graphx** → **Views** |
| **This Branch First** | The view shows the checked-out branch and its upstream; the picker above it switches to **All branches** or to any branch, remote branch or tag, with a filter, folding groups (Local, each remote, Tags) and each branch's ahead/behind. Click shows it, double-click checks it out, right-click opens the branch menu, ⇄ compares it with the current branch |
| **Worktrees** | With more than one worktree they come first in the picker: click shows the history, double-click opens the folder in a new window, right-click to reveal, copy the path, remove or prune; **Add Worktree...** at the end |
| **Files in Place** | Click a commit to see the files it changed right under its row (tree or list, your file icon theme, lines added and removed). A click opens VS Code's diff editor; the file of the open diff stays selected. Maximize spreads the list over the view |
| **Working Changes** | The top row shows the number of changed files; click it for the uncommitted files under **Staged Changes** and **Changes**, following your saves |
| **To Pull and To Push** | Commits on the upstream you have not pulled have a hollow blue ↓ node and a dashed line; commits you have not pushed an orange ↑ node |
| **Search** | The search button beside the branch picker (or Ctrl/Cmd+F) finds commits by message, author, hash, branch or tag and shows only the matches, with the words found highlighted; Enter / Shift+Enter move between them, **Load more** searches further back, Escape brings the graph back |
| **Bring Fetched Commits In** | A bar says how many commits the upstream has that you don't, with Fast-forward, or Merge and Rebase once you have commits of your own; the ↓ count does it in one click. Uncommitted changes are stashed and put back |
| **One-Click Fetch** | Fetch from every remote (with prune) from the view's title bar, with a progress bar |
| **Fast-Forward Any Branch** | Right-click a branch that is behind its upstream and fast-forward it without checking it out, also in another worktree |
| **Deleted Upstreams** | A local branch whose upstream was deleted on the remote has a crossed-out cloud in the branch picker and the Branches view, so you can see which ones may be left over. Fetch prunes, so the mark is there right after it |
| **Branches View** | Local, then each remote's branches, in the graph's colours, with worktrees, ↑/↓ counts, right-click menus and keyboard navigation; only the rows in view are drawn, so thousands of branches stay quick. Shown beneath the graph by the Branches button in the Graphx view's title bar |
| **Compare Branches** | Pick a branch, tag or any commit from the branch picker and see the files that differ in the Branches view, as a tree or a list with line counts; each opens in VS Code's diff editor |
| **Hover Cards** | Resting on a branch label, a node, an author's picture or a line shows a card: what it is (a branch and how far it is ahead or behind, who wrote a commit and when, which branch a line belongs to) and what a click does; an author's card can show only their commits. A commit's details open with a click, under its row |
| **Graphx Menu** | The Source Control **…** menu has a Graphx submenu: open the graph, compare, fetch/pull/push, create, manage, refresh, show any view, settings |

#### Bring fetched commits in

The ↓2 above the graph says `origin/main` has two commits you don't. Click it to merge or rebase, or to see those commits first. Here **Rebase** moves your own commit on top of them; uncommitted changes are stashed and put back.

<img src="resources/incoming.gif" alt="Clicking the ↓2 count and choosing Rebase main onto origin/main" />

#### Working Changes in place

Click the **Working Changes** row: the staged and unstaged files open right under it, with their line counts. Switch between tree and list, or maximize the list over the whole view.

<img src="resources/working_changes.gif" alt="Working Changes opened under their row, shown as a list, maximized and restored" />

#### Worktrees and the branch picker

The branch picker above the graph lists your worktrees first. Click one to see its history, type to find a branch, and pick **This branch** to come back.

<img src="resources/worktrees.gif" alt="The pantry-hotfix worktree's history, then feature/shopping-list found by typing, then This branch" />

#### Compare a branch with yours

Rest on a branch in the picker and click its ⇄: the files that differ from your branch show above the graph, each one opening in VS Code's diff editor.

<img src="resources/compare.gif" alt="feature/shopping-list compared with main from the branch picker" />

#### One person's commits

Alt+click an author's picture to list only their commits; the bar above says whose they are, and its ← brings the graph back.

<img src="resources/author.gif" alt="Alt+click on Bo Chen's picture shows only Bo Chen's commits" />

#### Delete a merged branch

Right-click a branch in the picker and choose **Delete Branch**; tick **Also delete remote branch** to remove its copy on the remote too. The dialog first checks that the branch is merged into the remote's default branch.

<img src="resources/delete_branch.gif" alt="Deleting feature/search and its remote copy, merged into origin/main" />

### In the graph

| Feature | Description |
| ------- | ----------- |
| **Avatars on the Nodes** | Each commit's node is its author's picture in the lane's colour; initials for people without one; your own pictures from `~/.config/git/avatars` (see [Custom avatars](#custom-avatars)) |
| **Bundled Parallel Lines** | 3 or more branch lines without commits are squeezed together so messages start further left (`graphx.bundleParallelLines`) |
| **Branch Folding** | Fold a merge's merged-in commits or a branch tip's own commits from the chevrons in front of the graph |
| **Show One Branch** | Click a branch label to see only that branch; **← All Branches** brings the full graph back |
| **One Author's Commits** | Alt+click an author's picture to list only their commits, `.mailmap` included |
| **Changes Across Files** | In VS Code's diff editor, `Alt+F5` / `Shift+Alt+F5` continue into the next or previous file of the list the diff came from (`graphx.navigateChangesAcrossFiles`) |

### Performance

Measured on 100,000- and 500,000-commit repositories on Windows:

| | Before the rewrite (Git Graph+ 0.8.0) | Graphx 1.0.0 |
| --- | --- | --- |
| First 200 commits of a 500,000-commit history | ~670 ms | ~120 ms |
| Load 50 more after 5,000 rows | ~0.5 s, 10 MB sent | ~13 ms, 30 KB sent |
| Saving a file | full graph reload | Working Changes row only, no git process |
| Full refresh | 8 git processes | 2–3 git processes |
| Scroll work per frame, thousands of rows | ~40 ms | ~5 ms |
| Open a file's diff | 0.4–1 s | ~50–90 ms |
| Open a commit with 20,000 changed files | ~3 s | < 0.1 s |
| Graph script / Source Control graph script | 530 KB / 350 KB | 360 KB / 240 KB |

---

## All Features

The full editor graph (`Graphx: Open Graph in Editor`) is still there, with everything Git Graph+ offers and the improvements above.

### Commit Graph & History

<p>
  <img src="resources/stats.png" width="49%" />
</p>

| Feature                 | Description                                                                                                           |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Graph Visualization** | Interactive commit graph with color-coded branch rails and merge lines, drawn with rounded curves or angular elbows (`graphx.graphStyle`) |
| **Simplify & Collapse Merges** | Simplify hides linear runs and keeps branch tips, merges, and fork points; fold any merge or branch tip (click the chevron in front of the graph or press ←/→), or all merges at once, with a `+N` badge for hidden commits |
| **Reflog Commits**      | Optionally show reflog-only commits (e.g. pre-rebase originals) in the graph, drawn with gray lines and dashed nodes |
| **Commit Ordering**     | Topological ordering like Fork for clear branch history                                                               |
| **Three Views**         | **Graph** for visual history, **Reflog** for git reference log history, **Statistics** for analytics                  |
| **Commit Details**      | Click any commit to view metadata, signature, changed files, and full diffs in a resizable bottom panel; hover a parent SHA for a preview card |
| **Markdown Messages**   | Commit messages containing Markdown render formatted in the details panel, with a Markdown/Plain toggle               |
| **Commit Links**        | Issue, PR, and merge-request references in commit messages become clickable links - GitHub/GitLab auto-detected from `origin`, plus custom regex rules |
| **Commit Comparison**   | Select a base commit, then click another to compare - select multiple commits to toggle a combined changes panel, or compare any commit to your working tree |
| **Search**              | Find commits by message, author, hash, branch, or tag - with result highlighting and Enter / Shift+Enter navigation |
| **Jump to HEAD**        | A button beside the search box scrolls to the current HEAD commit (emphasized when off-screen); search also matches the `HEAD` keyword |
| **Keyboard Navigation** | Move the graph selection with arrow keys; Ctrl/Cmd jumps to the first parent or newest child, remembering the path back. Ctrl/Cmd+1/2/3 switch views, Ctrl/Cmd+F searches, Ctrl/Cmd+R refreshes |
| **Branch Filter**       | Show only commits reachable from one or more selected branches, or filter by local/remote source                     |
| **Bundled Parallel Lines** | Branch lines without commits (3 or more side by side for 4+ rows) are squeezed together so messages start further left; turn off with `graphx.bundleParallelLines` |
| **Show One Branch**     | Click a branch label in the graph to see only that branch's history; **← All Branches** above the graph brings the full graph back |
| **One Author's Commits** | Alt+click an author's picture (or **Show Only Commits by …** in a commit's menu) to list only their commits, without the graph lines; **← Graph** brings the graph back |
| **Working Changes** | The top row of both graphs shows the number of changed files and the current branch. Clicking it opens the VS Code SCM view for staging/committing. |
| **Push Status**         | Blue dot for local-only commits (not pushed), gray dot for remote-only commits (remote ahead)                         |
| **Avatars & Dates**     | Each commit's node is its author's picture. Your own pictures from `~/.config/git/avatars`, Gravatar/GitHub avatars, two-letter initials for people without one (and offline), or names only; absolute, relative, or custom-format dates |
| **Themes**              | Full support for light, dark, and high-contrast VS Code themes                                                        |

### Branch & Tag Management

![Interactive Rebase](resources/interactively_rebase.gif)

![Drag to Rebase & Merge](resources/drag_merge.gif)

<p>
  <img src="resources/reset.png" width="49%" />
</p>

| Feature                  | Description                                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------------------- |
| **Branch Operations**    | Create, rename, delete, and checkout branches; checkout a commit in detached HEAD, or checkout and fast-forward a branch to its remote |
| **Branch Toolbar**       | Fork-style split button: create a branch (or worktree) seeded from the current branch, with **Lean Sync** (rebase the current branch onto the default branch), **Lean Finish** (merge it into the default branch), and a nested Git Flow menu |
| **Amend**                | Amend the last commit directly from the graph with a single click                                    |
| **Merge**                | Default (fast-forward when possible), `--no-ff`, and squash merge strategies, with optional push after and source branch deletion |
| **Rebase**               | Standard rebase and interactive rebase with drag-to-reorder UI                                        |
| **Interactive Rebase**   | Keyboard-driven visual UI with action dropdown (pick, reword, edit, squash, fixup, drop), drop warnings, and an autosquash toggle that folds `fixup!`/`squash!`/`amend!` commits into their targets - start it from a branch or a multi-commit selection. An optional classic mode runs `git rebase -i` in an integrated terminal (`graphx.interactiveRebase.mode`) |
| **Drag to Rebase/Merge** | Drag one branch onto another in the graph to rebase it onto, or merge it into, the target             |
| **Squash Commits**       | Select multiple consecutive commits in the graph and squash them into one                             |
| **Fixup / Squash / Amend Commit** | Commit staged changes as a `fixup!` or `squash!` of any commit straight from its context menu, or an `amend!` that also replaces its message (staged changes optional), ready for autosquash |
| **Cherry-pick & Revert** | Apply or undo specific commits (one or several selected at once), with `--no-commit` option; merge commits are picked/reverted against their first parent |
| **Reset**                | Reset to any commit with soft, mixed, or hard mode                                                    |
| **Tags**                 | Create lightweight or annotated tags; view tag details, push to remote, delete locally or from remote |
| **Upstream Tracking**    | Automatic local/remote branch matching based on upstream configuration, and a Set Upstream dialog      |

### Remote Operations

<p>
  <img src="resources/remotes.png" width="49%" />
  <img src="resources/user_details.png" width="49%" />
</p>

| Feature                 | Description                                                                    |
| ----------------------- | ------------------------------------------------------------------------------ |
| **Fetch / Pull / Push** | With remote selection dialog and progress notification - fetch skips the dialog when only one remote exists |
| **Push up to Here**     | Push the current branch only up to a selected commit, keeping later commits local                  |
| **Remote Management**   | Add, edit URL, remove, and open remotes in the browser from the toolbar's settings menu |
| **Force Push**          | `--force-with-lease` (safe) or `--force` (override) modes, with visual warning |
| **Remote Checkout**     | Checkout remote branches with local tracking branch creation dialog            |
| **Pull Prompt**         | Automatic pull suggestion when checking out a branch that is behind its remote |
| **User Details**        | View and edit the `user.name`/`user.email` git will use, for this repository or globally |

### Conflict Resolution

<p>
  <img src="resources/conflict_detect.png" width="49%" />
  <img src="resources/conflict.png" width="49%" />
</p>

| Feature                | Description                                                     |
| ---------------------- | --------------------------------------------------------------- |
| **Conflict Prediction** | Merge, rebase, cherry-pick, and revert modals preview which files would conflict, listed on hover before you run the operation |
| **Auto Detection**     | Detects conflicts during merge, rebase, cherry-pick, and revert |
| **Conflict Banner**    | Shows conflicting files with per-file status indicators         |
| **Editor Integration** | Click conflict files to open in VS Code's 3-way merge editor (respects `git.mergeEditor`) |
| **Resolve & Stage**    | Per-file "Mark as Resolved" with automatic staging              |
| **Continue / Abort**   | One-click buttons to continue or abort the operation            |

### Diff Viewer

![Diff Viewer](resources/diff.png)

<p>
  <img src="resources/diff_reverse.png" width="49%" />
  <img src="resources/image_diff.png" width="49%" />
</p>

| Feature                 | Description                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| **File Tree**           | Tree (with compact folders) or flat list of changed files with file icons, theme-colored status badges (Added, Modified, Deleted, Renamed, Copied), sorting by path/name/status, and arrow-key navigation |
| **Syntax Highlighting** | Powered by Shiki using your active VS Code color theme and installed language grammars, in inline or side-by-side mode; the plain diff shows at once and highlighting fills in, and hovering a file loads its diff ahead of the click |
| **Image Diff**          | Side-by-side, swipe, and onion-skin comparison for image changes                         |
| **Patch Export**        | Save any commit, or selected files/folders of it, as a `.patch` file                     |
| **Open in Editor**      | Right-click any file in the diff viewer to open it, view its changes in VS Code, or open it with your configured external diff tool (`git difftool`) |
| **File Path Actions**   | Right-click a file to reveal it in the OS file explorer, copy its absolute path, or copy its repo-relative path |
| **Reverse Changes**     | Undo a whole file, a single hunk, or gutter-selected lines of a commit against your working tree - and copy selected lines - right from the diff |
| **Encodings**           | Non-UTF-8 files (e.g. EUC-KR, Shift_JIS) decode with a configurable fallback encoding (`graphx.diffEncoding`) |
| **Changes Across Files** | In VS Code's diff editor, **Next Change** (`Alt+F5`) past a file's last change opens the next file of the list the diff came from (a commit's files, a comparison, or your uncommitted changes) at its first change; **Previous Change** (`Shift+Alt+F5`) goes back to the previous file's last change. Turn off with `graphx.navigateChangesAcrossFiles` |

### Stash & Worktree

| Feature            | Description                                                                      |
| ------------------ | -------------------------------------------------------------------------------- |
| **Stash**          | Save, apply, pop, drop, and rename - with untracked files and keep-index options; restore individual files or folders from a stash |
| **Stash in Graph** | Stash entries appear as badges in the commit graph with dedicated context menu   |
| **Worktree**       | List, add (new or existing branch, defaulting to `<repo>-worktrees/`), remove, and prune worktrees, create one straight from the commit graph context menu, open them in a new window or reveal in the file explorer, with linked branch cleanup |

### Advanced Tools

<p>
  <img src="resources/bisect.png" width="49%" />
  <img src="resources/gitflow.png" width="49%" />
</p>

![Reflog](resources/reflog.png)

| Feature        | Description                                                                                                                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Git Flow**   | Initialize and manage feature, release, and hotfix branches                                                                                                                                  |
| **Git Bisect** | Visual bisect UI - start, mark good/bad, skip, and reset                                                                                                                                     |
| **Git LFS**    | LFS badges on tracked files, with lock, unlock, and force-unlock                                                                                                                             |
| **Submodules** | Discover submodules and switch the graph to them from the repository dropdown                                                                                                                |
| **Statistics** | Commits by author (with avatars) and a day-by-hour activity heatmap                                                                                                                          |
| **Reflog**     | Browse the full git reference log with semantic color-coded sub-actions (amend, squash, etc.), search, action filters, and per-branch view; show any entry's commit in the graph. Includes dangling commit detection and recovery. |

### Multi-Repository & Submodules

- Auto-discovers submodules within the workspace
- Switch between repositories via the toolbar dropdown, which is scrollable and filterable

### Source Control Panel

See [What Graphx Adds](#what-graphx-adds). Prefer a dedicated sidebar? Drag any view header onto the Activity Bar to give it its own container.

---

## Getting Started

1. Install from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=mindomo.graphx)
2. Open a folder containing a Git repository
3. Open the **Source Control** panel: the **Graphx** view sits next to Changes (the graph icon in the Source Control title bar shows or hides it), and the Source Control **…** menu → **Graphx** has the rest
4. For the full editor graph, use the Graphx view's open-in-editor button, the status bar or editor title bar's git-merge icon, or the Command Palette: `Graphx: Open Graph in Editor`

> [!Tip]
> For the best experience, enable these VS Code settings:
> - `git.autofetch: true` - keeps the graph up to date by periodically fetching from all remotes
> - `git.fetchPrune: true` - removes stale remote-tracking branches on each fetch

---

## Custom avatars

Git stores no profile picture, only a name and an email. To show your own picture for an email, save it as:

```
~/.config/git/avatars/<email>.png
```

for example `~/.config/git/avatars/ann.lee@example.com.png` (on Windows, `%USERPROFILE%\.config\git\avatars\`). `.jpg`, `.jpeg`, `.gif`, `.webp` and `.svg` work too, file names are matched ignoring case, and files over 1 MB are ignored. If `XDG_CONFIG_HOME` is set, the folder is `$XDG_CONFIG_HOME/git/avatars`, the same place git keeps its own config.

A picture in this folder is used before the Gravatar/GitHub avatar or the initials (with `graphx.avatars` set to `online` or `local`), and nothing is sent over the network for it. New or replaced pictures appear on the next refresh. In Remote-SSH, WSL or dev container windows, the folder is on the remote machine.

---

## Settings

| Setting                                | Default       | Description                                              |
| -------------------------------------- | ------------- | -------------------------------------------------------- |
| `graphx.autoRefresh`                   | `true`        | Auto-refresh on repository changes                       |
| `graphx.timeout`                       | `60`          | Max time (seconds) to wait for a Git command before abort |
| `graphx.diffEncoding`                  | `auto`        | Encoding for diff content that is not valid UTF-8 (e.g. `euc-kr`); `auto` follows `files.encoding` |
| `graphx.navigateChangesAcrossFiles`    | `true` | In diff editors, Next/Previous Change (`Alt+F5` / `Shift+Alt+F5`) continue into the next/previous file of the current change list instead of wrapping around within the file |
| `graphx.initialCommitCount`            | `200`         | Commits loaded on first render / refresh (lower = faster in huge repos) |
| `graphx.loadMoreCommitCount`           | `50`          | Extra commits fetched per **Load more commits** click    |
| `graphx.autoLoadHistory`               | `true`        | Load more commits automatically when scrolling near the bottom of the graph |
| `graphx.showReflogCommits`             | `false`       | Also show reflog-only commits (e.g. pre-rebase originals), dimmed; also toggled from the graph search bar |
| `graphx.autoWriteCommitGraph`          | `true`        | Write/refresh the repo's commit-graph file in the background (the index `git gc` writes) so large histories load ~10x faster; Git 2.37.2+, skips shallow clones and repos that opt out |
| `graphx.commitDetails.defaultTab`      | `commit`     | Tab the commit details panel opens on when a commit is selected (`commit`, `changes`) |
| `graphx.graphSortOrder`                | `topological` | Commit sort order (`topological`, `date`, `author-date`) |
| `graphx.graphStyle`                    | `rounded`     | Graph line style (`rounded` curves, `angular` right-angled elbows) |
| `graphx.interactiveRebase.mode`        | `ui`          | Interactive rebase mode (`ui` visual editor, `classic` `git rebase -i` in a terminal) |
| `graphx.avatars`                       | `online`      | Author avatars: `online` (Gravatar, or GitHub for noreply emails, cached; people without one get their initials), `local` (initials from the name, else the email, nothing sent over the network), `off` (names only). In `online` and `local`, a picture in `~/.config/git/avatars/` wins; see [Custom avatars](#custom-avatars) |
| `graphx.dateType`                      | `absolute`    | Graph date column: `absolute` date/time or `relative` time (e.g. "5 minutes ago"); hover shows the full date |
| `graphx.dateFormat`                    | `default`     | Absolute date format: `default` (locale's format) or `custom` (uses `dateFormatPattern`) |
| `graphx.dateFormatPattern`             | `YYYY-MM-DD HH:mm` | Custom date pattern (tokens like `YYYY MM DD HH mm ss A`; `[text]` is literal) |
| `graphx.dateLocale`                    | `""`          | Locale for dates, e.g. `en-CA`; empty uses VS Code's default |
| `graphx.showSignatureStatus`           | `true`        | Show GPG/SSH signature status in the graph               |
| `graphx.commitMessageLinks`            | `[]`          | Custom `{ pattern, url }` regex rules that turn commit-message text into clickable links |
| `graphx.autoDetectRepoLinks`           | `true`        | Auto-link `#123` issues (github.com, or hosts containing `gitlab`) and `!123` GitLab MRs from the `origin` remote |
| `graphx.branchBadgeBarThickness`       | `thin`        | Branch badge bar thickness (`thin`, `medium`, `thick`)   |
| `graphx.branchColors`                  | `[]`          | Fixed branch colors by name pattern (regex → hex)        |
| `graphx.graphColors`                   | 8 colors      | Color palette auto-assigned to graph rails on dark themes (hex strings); the built-in colors stay apart with red-blind and green-blind vision |
| `graphx.graphColorsLight`              | 8 colors      | The same for light themes; if only `graphColors` is set, light themes use it too |

### Operation Defaults

Preset the default options for each operation dialog under `graphx.defaults.*` (configure in VS Code Settings):

| Operation       | Options (under `graphx.defaults.`)                                                     |
| --------------- | -------------------------------------------------------------------------------------------- |
| Push            | `push.force`, `push.setUpstream`, `push.allTags`                                             |
| Pull            | `pull.rebase`, `pull.stash`                                                                  |
| Fetch           | `fetch.allRemotes`                                                                           |
| Merge           | `merge.mode`, `merge.pushAfter`, `merge.deleteSource`                                        |
| Rebase          | `rebase.autostash`, `rebase.pushAfter`                                                       |
| Amend           | `amend.keepMessage`, `amend.resetDate`, `amend.resetAuthor`, `amend.only`, `amend.pushAfter` |
| Checkout        | `checkout.dirty`, `checkoutRemote.dirty`                                                     |
| Create Branch   | `createBranch.checkout`, `createBranch.publish`                                              |
| Create Tag      | `createTag.push`                                                                             |
| Cherry-pick     | `cherryPick.noCommit`, `cherryPick.pushAfter`                                                |
| Revert          | `revert.noCommit`, `revert.pushAfter`                                                        |
| Reset           | `reset.mode`                                                                                 |
| Stash           | `stashSave.includeUntracked`, `stashSave.keepIndex`                                          |
| Delete Branch   | `deleteBranch.force`, `deleteBranch.deleteRemote`                                            |
| Delete Tag      | `deleteTag.deleteRemote`                                                                     |
| Remove Worktree | `removeWorktree.deleteBranch`                                                                |

---

## Requirements

- VS Code 1.101.0 or later
- Git installed and available in PATH (or configured via the `git.path` setting) - Graphx shows a guidance message if it can't be found

## Acknowledgements

- Graphx is a fork of [Git Graph+](https://github.com/the0807/git-graph-plus) by the0807, bkk21 and the Git Graph+ contributors, released under the Apache License 2.0. Thank you for the foundation.
- The commit graph lane layout is ported from [SourceGit](https://github.com/sourcegit-scm/sourcegit) (MIT).
- UI/UX ideas from [Git Graph](https://github.com/mhutchie/vscode-git-graph), [Fork](https://git-fork.com/), and [SourceGit](https://github.com/sourcegit-scm/sourcegit). Neither Graphx nor Git Graph+ uses any code from Git Graph.
- Interface icons from [VS Code Codicons](https://github.com/microsoft/vscode-codicons), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for release history.

## License

Graphx is licensed under the [Apache License 2.0](LICENSE).

- **Copyright** - Copyright 2026 Expert Software Applications SRL for Graphx, and Copyright 2026 the0807, bkk21 and the Git Graph+ contributors for the code that comes from Git Graph+. Both are under Apache-2.0.
- **Modified work** - Graphx is a modified version of Git Graph+ 0.8.0. [NOTICE](NOTICE) states the origin and the modifications; [CHANGELOG.md](CHANGELOG.md) describes them.
- **Third-party software** - The bundled libraries, the ported SourceGit layout and Codicons keep their own licences (MIT, ISC, CC BY 4.0), listed with their full texts in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Redistributing** - If you redistribute Graphx or a modified version, include `LICENSE`, `NOTICE` and `THIRD_PARTY_NOTICES.md`, and state your own changes.
- **No endorsement** - Graphx is not affiliated with or endorsed by the authors of Git Graph+, Git Graph, Fork or SourceGit.
