# Git Graph Next

[![VS Code Marketplace](https://img.shields.io/badge/Install-VS%20Code%20Marketplace-007ACC?logo=visual-studio-code&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=mindomo.git-graph-next)
[![Open VSX](https://img.shields.io/badge/Install-Open%20VSX-a60ee5?logo=eclipse-ide&logoColor=white)](https://open-vsx.org/extension/mindomo/git-graph-next)

[![CI](https://github.com/zoltanlorincz/git-graph-next/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/zoltanlorincz/git-graph-next/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/zoltanlorincz/git-graph-next/branch/main/graph/badge.svg)](https://codecov.io/gh/zoltanlorincz/git-graph-next)

[![License](https://img.shields.io/badge/License-Apache%202.0-green.svg)](LICENSE)

A modern, full-featured Git GUI for VS Code. Visualize your commit history, manage branches, and perform advanced git operations - all without leaving your editor.

> Staging, committing, and inline blame use VS Code's built-in Source Control. Git Graph Next focuses on everything else.

![Git Graph Next](resources/main.gif)

---

## Highlights

- **Interactive Commit Graph** - Color-coded rails drawn rounded or angular, with a Simplify mode and collapsible merges to tame busy histories
- **Graph in Source Control** - A compact graph right in the Source Control panel: double-click a commit to see its message and changed files without leaving the sidebar
- **Compare Branches** - The files that differ between two branches, right in the Branches view
- **Fast on Large Repositories** - The first commits of a 500,000-commit history in about a tenth of a second, Load more that reads only the next page, saves that never reload the graph, a canvas-drawn graph that scrolls smoothly, and commits with tens of thousands of changed files that open at once
- **Full Git Workflow** - Branch, merge, rebase, cherry-pick, revert, reset, stash, worktree, tags, and remotes - including pushing only up to a selected commit
- **Drag to Rebase & Merge** - Drag one branch onto another to rebase or merge it - no commands needed
- **Interactive Rebase** - Keyboard-driven, drag-to-reorder editor with per-commit actions (pick, reword, edit, squash, fixup, drop), or classic `git rebase -i` in a terminal
- **Fixup, Squash & Amend Workflow** - Create `fixup!`/`squash!`/`amend!` commits from the graph, then fold them in with the interactive-rebase autosquash toggle
- **Conflict Prediction & Resolution** - See which files would conflict before you merge, rebase, cherry-pick, or revert, then resolve in VS Code's merge editor
- **Built-in Diff Viewer** - Highlighted with your own VS Code color theme, tree or list file view, reverse a file/hunk/lines, image diff (side-by-side, swipe, onion-skin), or hand off to your external diff tool
- **Next Change Across Files** - In VS Code's diff editor, `Alt+F5` / `Shift+Alt+F5` continue into the next or previous file of the commit, comparison or uncommitted changes you are reviewing
- **Readable Commit Messages** - Markdown rendering with a Plain toggle, plus clickable issue/PR links auto-detected for GitHub and GitLab
- **Make It Yours** - Your own avatar pictures, online avatars or initials, relative or custom-format dates, and branch colors by pattern
- **Advanced Git Tooling** - Git Flow, Bisect, LFS file locks, Submodules, Statistics, and Reflog with dangling-commit recovery

---

## Features

### Commit Graph & History

<p>
  <img src="resources/simplify.gif" width="49%" />
  <img src="resources/stats.png" width="49%" />
</p>

| Feature                 | Description                                                                                                           |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Graph Visualization** | Interactive commit graph with color-coded branch rails and merge lines, drawn with rounded curves or angular elbows (`gitGraphPlus.graphStyle`) |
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
| **Bundled Parallel Lines** | Branch lines without commits (3 or more side by side for 4+ rows) are squeezed together so messages start further left; turn off with `gitGraphPlus.bundleParallelLines` |
| **Show One Branch**     | Click a branch label in the graph to see only that branch's history; **← All Branches** above the graph brings the full graph back |
| **Working Changes** | The top row of both graphs shows the number of changed files and the current branch. Clicking it opens the VS Code SCM view for staging/committing. |
| **Push Status**         | Blue dot for local-only commits (not pushed), gray dot for remote-only commits (remote ahead)                         |
| **Avatars & Dates**     | Each commit's node is its author's picture. Your own pictures from `~/.config/git/avatars`, Gravatar/GitHub avatars, two-letter initials for people without one (and offline), or names only; absolute, relative, or custom-format dates |
| **Themes**              | Full support for light, dark, and high-contrast VS Code themes                                                        |

### Branch & Tag Management

<p>
  <img src="resources/interactively_rebase.gif" width="49%" />
  <img src="resources/reset.png" width="49%" />
</p>

![Drag to Rebase & Merge](resources/drag_merge.gif)

| Feature                  | Description                                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------------------- |
| **Branch Operations**    | Create, rename, delete, and checkout branches; checkout a commit in detached HEAD, or checkout and fast-forward a branch to its remote |
| **Branch Toolbar**       | Fork-style split button: create a branch (or worktree) seeded from the current branch, with **Lean Sync** (rebase the current branch onto the default branch), **Lean Finish** (merge it into the default branch), and a nested Git Flow menu |
| **Amend**                | Amend the last commit directly from the graph with a single click                                    |
| **Merge**                | Default (fast-forward when possible), `--no-ff`, and squash merge strategies, with optional push after and source branch deletion |
| **Rebase**               | Standard rebase and interactive rebase with drag-to-reorder UI                                        |
| **Interactive Rebase**   | Keyboard-driven visual UI with action dropdown (pick, reword, edit, squash, fixup, drop), drop warnings, and an autosquash toggle that folds `fixup!`/`squash!`/`amend!` commits into their targets - start it from a branch or a multi-commit selection. An optional classic mode runs `git rebase -i` in an integrated terminal (`gitGraphPlus.interactiveRebase.mode`) |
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
| **Encodings**           | Non-UTF-8 files (e.g. EUC-KR, Shift_JIS) decode with a configurable fallback encoding (`gitGraphPlus.diffEncoding`) |
| **Changes Across Files** | In VS Code's diff editor, **Next Change** (`Alt+F5`) past a file's last change opens the next file of the list the diff came from (a commit's files, a comparison, or your uncommitted changes) at its first change; **Previous Change** (`Shift+Alt+F5`) goes back to the previous file's last change. Turn off with `gitGraphPlus.navigateChangesAcrossFiles` |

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

Git Graph Next adds its views to VS Code's own Source Control panel, next to Changes.

| Feature                 | Description                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| **Graph View**          | A compact graph with each commit's author avatar on its node, message and age (`1h`, `2d`, `3w`, `1y`), loaded without the syntax highlighter so it opens quickly. Rest the pointer on a commit for a second to see its author, age, short hash, files changed, lines added/removed and full message in a panel below it; right-click for the full commit menu, or open it in the editor graph |
| **Changed Files**       | Double-click a commit (or press Enter) to replace the graph with the files it changed, as a tree or a list with your file icon theme (Seti, the default, included) and each file's lines added and removed (`+12 -3`); click a file to open VS Code's diff editor. Back (or Esc) returns to the same place in the graph |
| **Commit Message & Details** | Above the file list: the commit message with clickable links, the author, the age and the refs. Show or hide it with the info button |
| **Follows the Diff Editor** | The file whose diff is open stays selected, also when Next/Previous Change (`Alt+F5`) or a tab switch moves to another file |
| **Compare Branches**    | In the Branches view, click the compare button or right-click a branch → **Compare Branches...**, then pick the branch to compare it with from a filterable list grouped like the editor graph's branch filter (Local, then each remote, then tags). The view switches to the files that differ between the two branch tips, titled `branch1 <> branch2`, as a tree or a list with each file's lines added and removed (`+12 -3`); click a file for VS Code's diff editor, and Back returns to the branches. **Compare with Current Branch** in the Remotes/Tags views and **Compare with &lt;branch&gt;** in the graph menu open a comparison there too |
| **Branches, Remotes, Tags, Stashes, Worktrees** | Side bar views; click a branch, remote branch, or tag to select it in the Source Control graph (a stash opens in the editor graph with its changes), right-click for the full context menu. The Branches view groups branches under **Local** and then each remote (`origin`, ...), with the remote branches' own right-click menu there too, and the current branch shows its commits ahead/behind (`↑2 ↓1`). Branches are sorted `main`/`master` first, then alphabetically. It draws only the rows in view, so repositories with thousands of branches stay quick; arrow keys, Home/End and Page Up/Down move, Enter shows a branch or opens a group |
| **Git Graph Next Menu** | The Source Control **…** menu has a Git Graph Next submenu: open the graph, compare, fetch/pull/push, create a branch, tag, stash or worktree, manage remotes, refresh, show any of the views again, and open the settings |

Prefer a dedicated sidebar? Drag any view header onto the Activity Bar to give it its own container.

---

## Getting Started

1. Install from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=mindomo.git-graph-next)
2. Open a folder containing a Git repository
3. Open Git Graph Next using any of:
   - **Command Palette** - `Git Graph Next: Open Graph`
   - **Status bar** or **Editor title bar** - Click the git-merge icon
   - **Source Control panel** - The compact graph view sits next to Changes (the git-merge icon in the Source Control title bar shows or hides it); the Source Control **…** menu → **Git Graph Next** has the rest, and the graph view's own git-merge icon opens the full editor graph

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

A picture in this folder is used before the Gravatar/GitHub avatar or the initials (with `gitGraphPlus.avatars` set to `online` or `local`), and nothing is sent over the network for it. New or replaced pictures appear on the next refresh. In Remote-SSH, WSL or dev container windows, the folder is on the remote machine.

---

## Settings

| Setting                                | Default       | Description                                              |
| -------------------------------------- | ------------- | -------------------------------------------------------- |
| `gitGraphPlus.autoRefresh`             | `true`        | Auto-refresh on repository changes                       |
| `gitGraphPlus.timeout`                 | `60`          | Max time (seconds) to wait for a Git command before abort |
| `gitGraphPlus.diffEncoding`           | `auto`        | Encoding for diff content that is not valid UTF-8 (e.g. `euc-kr`); `auto` follows `files.encoding` |
| `gitGraphPlus.navigateChangesAcrossFiles` | `true` | In diff editors, Next/Previous Change (`Alt+F5` / `Shift+Alt+F5`) continue into the next/previous file of the current change list instead of wrapping around within the file |
| `gitGraphPlus.initialCommitCount`      | `200`         | Commits loaded on first render / refresh (lower = faster in huge repos) |
| `gitGraphPlus.loadMoreCommitCount`     | `50`          | Extra commits fetched per **Load more commits** click    |
| `gitGraphPlus.autoLoadHistory`         | `true`        | Load more commits automatically when scrolling near the bottom of the graph |
| `gitGraphPlus.showReflogCommits`       | `false`       | Also show reflog-only commits (e.g. pre-rebase originals), dimmed; also toggled from the graph search bar |
| `gitGraphPlus.autoWriteCommitGraph`    | `true`        | Write/refresh the repo's commit-graph file in the background (the index `git gc` writes) so large histories load ~10x faster; Git 2.37.2+, skips shallow clones and repos that opt out |
| `gitGraphPlus.commitDetails.defaultTab` | `commit`     | Tab the commit details panel opens on when a commit is selected (`commit`, `changes`) |
| `gitGraphPlus.graphSortOrder`          | `topological` | Commit sort order (`topological`, `date`, `author-date`) |
| `gitGraphPlus.graphStyle`              | `rounded`     | Graph line style (`rounded` curves, `angular` right-angled elbows) |
| `gitGraphPlus.interactiveRebase.mode`  | `ui`          | Interactive rebase mode (`ui` visual editor, `classic` `git rebase -i` in a terminal) |
| `gitGraphPlus.avatars`                 | `online`      | Author avatars: `online` (Gravatar, or GitHub for noreply emails, cached; people without one get their initials), `local` (initials from the name, else the email, nothing sent over the network), `off` (names only). In `online` and `local`, a picture in `~/.config/git/avatars/` wins; see [Custom avatars](#custom-avatars) |
| `gitGraphPlus.dateType`               | `absolute`    | Graph date column: `absolute` date/time or `relative` time (e.g. "5 minutes ago"); hover shows the full date |
| `gitGraphPlus.dateFormat`             | `default`     | Absolute date format: `default` (locale's format) or `custom` (uses `dateFormatPattern`) |
| `gitGraphPlus.dateFormatPattern`      | `YYYY-MM-DD HH:mm` | Custom date pattern (tokens like `YYYY MM DD HH mm ss A`; `[text]` is literal) |
| `gitGraphPlus.dateLocale`             | `""`          | Locale for dates, e.g. `en-CA`; empty uses VS Code's default |
| `gitGraphPlus.showSignatureStatus`     | `true`        | Show GPG/SSH signature status in the graph               |
| `gitGraphPlus.commitMessageLinks`      | `[]`          | Custom `{ pattern, url }` regex rules that turn commit-message text into clickable links |
| `gitGraphPlus.autoDetectRepoLinks`     | `true`        | Auto-link `#123` issues (github.com, or hosts containing `gitlab`) and `!123` GitLab MRs from the `origin` remote |
| `gitGraphPlus.branchBadgeBarThickness` | `thin`        | Branch badge bar thickness (`thin`, `medium`, `thick`)   |
| `gitGraphPlus.branchColors`            | `[]`          | Fixed branch colors by name pattern (regex → hex)        |
| `gitGraphPlus.graphColors`             | 12 colors     | Color palette auto-assigned to graph rails (hex strings) |

### Operation Defaults

Preset the default options for each operation dialog under `gitGraphPlus.defaults.*` (configure in VS Code Settings):

| Operation       | Options (under `gitGraphPlus.defaults.`)                                                     |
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
- Git installed and available in PATH (or configured via the `git.path` setting) - Git Graph Next shows a guidance message if it can't be found

## Acknowledgements

- UI/UX ideas from [Git Graph](https://github.com/mhutchie/vscode-git-graph), [Fork](https://git-fork.com/), and [SourceGit](https://github.com/sourcegit-scm/sourcegit)
- This project does not use any code from [Git Graph](https://github.com/mhutchie/vscode-git-graph). All code has been written from scratch.
- Extension icon from [VS Code Codicons](https://github.com/microsoft/vscode-codicons), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for release history.

## License

[Apache-2.0](LICENSE)
