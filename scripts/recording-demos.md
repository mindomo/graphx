# Recording the README clips

The README's GIFs and screenshots are recorded in **pantry**, a made-up
project built by `scripts/make-demo-repo.mjs`. Every name, address, picture
and commit in it is invented, so nothing real ends up in a recording.

## Recording automatically

`scripts/record-demos.mjs` records the clips without anyone at the mouse:

```sh
node scripts/record-demos.mjs main          # one clip → resources/main.gif
node scripts/record-demos.mjs diff          # one screenshot → resources/diff.png
node scripts/record-demos.mjs gifs          # every clip; `shots`: every screenshot
node scripts/record-demos.mjs               # everything it knows
node scripts/record-demos.mjs main --shot   # only the clip's starting screen, as a PNG
```

It builds the demo repository in `<drive>/graphx-demo`, packages Graphx from
this checkout, starts a separate VS Code (its own settings and extensions,
Graphx only, 1280×760, Dark Modern), and plays the clip's steps through the
DevTools protocol with a drawn cursor. It records the page itself, so the
window may sit behind others, but leave the mouse and keyboard alone while it
runs: it is a real VS Code window. Your own VS Code and settings aren't
touched. Each clip is a function in `CLIPS` in the script, each screenshot one
in `SHOTS` (taken at twice the size, 2560×1520, without the cursor); the
sections below describe what they show, and how to record them by hand.

## 1. Build the demo repository

```sh
node scripts/make-demo-repo.mjs D:/graphx-demo
```

This creates `D:/graphx-demo/pantry` (open this one), its `origin`
(`pantry.git`) and a linked worktree (`pantry-hotfix`). It also writes the six
people's pictures to `~/.config/git/avatars/` (`--no-avatars` skips them).
Commit times are relative to now, so build it shortly before recording.

Most clips change the repository (they merge, rebase or delete something).
Rebuild it before each take: close the VS Code window, then run
`node scripts/make-demo-repo.mjs D:/graphx-demo --force`.

What it contains:

| | |
|---|---|
| `main` | 1 unpushed commit (Sam), and `origin/main` 2 commits ahead (Bo, Ann): diverged, ↓2 ↑1 |
| `feature/shopping-list` | 1 commit to push, and a `wip` + `fixup!` pair to clean up with an interactive rebase |
| `feature/search` | merged into `main`, still on `origin`: safe to delete |
| `feature/imperial-units` | conflicts with `main` in `src/units.ts` |
| `release/0.2` | 2 commits behind `origin/release/0.2`: fast-forward |
| `origin/feature/dark-mode` | only on `origin` |
| `hotfix/unicode-fractions` | checked out in the linked worktree `pantry-hotfix` |
| tags | `v0.1.0`, `v0.2.0`, `v0.2.1` |
| stash | `idea: tags on recipes` |
| Working Changes | 1 staged file, 1 changed file, 1 new file |
| `assets/logo.png` | changed by "feat: logo for dark themes" (image diff) |
| people | Ann Lee, Bo Chen, Cara Diaz, Dan Okafor, Eva Novak, and you as Sam Taylor |

## 2. Set up VS Code

- Use a separate profile, so no other extension, icon or setting shows:
  `code --profile "Graphx demo" D:/graphx-demo/pantry`. Install only Graphx
  in it (`npm run package`, then Extensions › … › Install from VSIX).
- Settings for that profile:
  ```json
  {
    "workbench.colorTheme": "Default Dark Modern",
    "window.zoomLevel": 1,
    "editor.minimap.enabled": false,
    "workbench.activityBar.location": "top",
    "workbench.startupEditor": "none",
    "breadcrumbs.enabled": false,
    "window.commandCenter": false,
    "git.autofetch": false
  }
  ```
- Use the same window size for every clip (for example 1280×800). Close the
  Explorer, Outline and Timeline sections so the Source Control panel has the
  room.
- `git.autofetch: false` matters: a fetch during a take would change the
  ahead/behind counts.

## 3. Record with ShareX

Record **MP4** with ShareX, then convert it to GIF with ffmpeg (below). This
gives better colours and smaller files than ShareX's own GIF output.

- **Hotkey:** Shift+PrintScreen starts and stops a screen recording; select
  the VS Code window or a part of it. Ctrl+Shift+PrintScreen records a GIF
  directly, but don't use it for these clips.
- **Task settings › Screen recorder › Screen recording options:** 30 FPS,
  encoder x264, CRF about 20, "Show cursor" on.
- **Same frame every time:** under Task settings › Capture, set the custom
  region to the VS Code window's area, and add a hotkey for "Screen
  recording (custom region)". Every clip then has exactly the same size.
- The files go to `Documents/ShareX/Screenshots/<yyyy-MM>/`.

While recording:

- Move the mouse slowly. Pause about a second after each click, so a viewer
  sees what changed.
- Show one feature per clip, 5–15 seconds long. Start and stop on a still
  frame.
- Do one practice run first: a menu that opens differently the first time
  (lazy-loaded dialogs) looks the same from then on.

## 4. Convert to GIF

```sh
ffmpeg -ss 0.5 -i clip.mp4 -vf "fps=15,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle" -loop 0 resources/clip.gif
```

- `-ss` / `-to` trim the start and end (seconds).
- Aim for under 2–3 MB per GIF. If it's bigger, crop it, shorten it, or use
  `fps=12` or `scale=800`, in that order.
- Screenshots: save them as PNG in `resources/`, at the same window size.

GIFs aren't packed into the `.vsix` (`.vscodeignore`). The Marketplace page
shows them from the GitHub repository, so the repository must be public.

## 5. The clips

Every clip below is in `scripts/record-demos.mjs` (`node scripts/record-demos.mjs <name>`).
The Source Control clips are cropped to the activity bar and the side bar
(about 520×730): the README shows them two to a row, where a whole window
would be too small to read. So they stay inside the side bar: nothing in them
opens the editor (a click on a file would open its diff there, out of the
picture).
Start each with `main` checked out and the Graphx view open in Source Control,
unless the clip says otherwise; the editor-graph clips use a demo repository
without Working Changes (`make-demo-repo.mjs --clean`).

### `main.gif`: the graph in Source Control (replaces `main.gif`)

1. The Graphx view shows `main` and `origin/main`: Bo's and Ann's commits in
   blue (to pull), Sam's in orange (to push).
2. Rest on Ann's picture: her card shows. Rest on a line: its branch lights up.
3. Click "perf(search): cache the ingredient index": its files open under the
   row.
4. Press Escape, open the branch picker in the bar above the graph, pick
   **All branches**: every branch, tag and the stash appear.

### `incoming.gif`: bringing fetched commits in

1. Point at the ↓2 ↑1 counts in the bar above the graph.
2. Click ↓2: the menu offers Merge, Rebase and Show. Choose **Rebase**.
3. Sam's commit moves on top of Ann's and Bo's; the counts read ↑1.

Variant: in the branch picker, right-click `release/0.2` and choose
**Fast-Forward to origin/release/0.2** (not checked out, so it moves without
a checkout).

### `working_changes.gif`: Working Changes in place

1. Click the **Working Changes** row: Staged Changes (`src/search.ts`) and
   Changes (`src/recipe.ts`, `notes.md`) open under it, with line counts.
2. Switch to the list view.
3. Click the maximize button: the files fill the view; restore it.

### `worktrees.gif`: worktrees and the branch picker

1. Open the branch picker: the Worktrees group is first, with `pantry-hotfix`.
2. Click it: the graph shows the hotfix's history.
3. Open the picker again, type `feat`, pick `feature/shopping-list`.
4. Back to **This branch**.

### `compare.gif`: comparing branches

1. Open the branch picker, rest on `feature/shopping-list` and click its ⇄
   button (compare with the current branch).
2. The changed files show above the graph.

### `author.gif`: one person's commits

1. In All branches, rest on Bo's picture on one of his commits (his card),
   then Alt+click it.
2. Only Bo's commits remain, with the bar saying so; click its ← to go back.

### `drag_merge.gif`: drag to merge and rebase (replaces `drag_merge.gif`)

1. Run **Graphx: Open Graph in Editor** (the script also hides the side bar).
2. Drag the `feature/imperial-units` label onto `main`'s label: choose Merge.
3. The conflict in `src/units.ts` shows.

### `interactively_rebase.gif`: cleaning up a branch (replaces `interactively_rebase.gif`)

1. In the editor graph, double-click the `feature/shopping-list` label to
   check it out.
2. Right-click `chore: release 0.2.0` and choose **Interactively Rebase
   'feature/shopping-list' to Here**.
3. Autosquash has already set the `fixup!` commit to fixup; set `wip` to
   "Meld into previous, discard message" too, then **Start Rebase**: the
   branch has three clean commits.

### `delete_branch.gif`: deleting a merged branch

1. In the branch picker, right-click `feature/search`, choose **Delete Branch**
   and tick "Also delete remote branch".
2. The dialog shows it is merged into `origin/main`; delete it.

### Screenshots (PNG)

All in the editor graph of the clean demo repository (`--clean`), side bar
hidden:

| File | What it shows |
|---|---|
| `stats.png` | the Stats view |
| `reflog.png` | the Reflog view |
| `diff.png` | "perf(search): cache the ingredient index", `src/search.ts` side by side |
| `diff_reverse.png` | the same file inline, the first hunk's added lines selected, Reverse Selected Lines |
| `image_diff.png` | "feat: logo for dark themes", `assets/logo.png` in Swipe mode, the panel expanded |
| `reset.png` | Reset 'main' to Here on "feat(units): pinch and dash" |
| `remotes.png` | Settings > Manage Remotes (an `upstream` remote added first) |
| `user_details.png` | Settings > User Details (the repository's own user, Sam Taylor) |
| `conflict_detect.png` | `feature/imperial-units` label > Merge into 'main': the predicted conflict |
| `conflict.png` | `feature/imperial-units` dragged onto `main` and merged: the conflict |
| `bisect.png` | `git bisect start main v0.1.0` and one `git bisect good` before starting |
| `gitflow.png` | the New Branch menu's Git Flow > Finish Feature (git-flow configured; an alias answers `git flow version`, so git-flow itself needn't be installed) |
