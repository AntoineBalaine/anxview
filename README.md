# anxview

A terminal viewer for a git-annex tank which is used with a sparse checkout.

Start it with `bun ~/projects/anxview/src/main.ts`. It reads the git directory `~/.anx` and the
work tree `~`, and you can change them with `ANXVIEW_GIT_DIR` and `ANXVIEW_WORK_TREE`.

The keys `c`, `d`, `y`, `A` and `G` act on the selected entries, or on the one under the cursor
when nothing is selected.

| Key | Action |
|---|---|
| `j` `k` or arrows | Move |
| `l` `h` or arrows | Open or close a folder |
| `space` | Select or unselect, then move down |
| `u` | Clear the selection |
| `e` | Edit the file under the cursor |
| `v` | Open the changes view |
| `c` | Check out |
| `y` | Copy the full path to the clipboard |
| `?` | Show the shortcuts |
| `w` | Show or hide the details panel, which lists where the copies are |
| `P` | Push the commits and the annexed content to the server |
| `p` | Merge the changes of the server, and download the content of everything which is checked out |
| `d` | Drop the content and remove from the checkout |
| `/` | Filter the visible rows by name |
| `r` | Read the repository again |
| `A` | Move plain git files to the annex and commit |
| `G` | Move annexed files to plain git, add `.gitattributes` rules, and commit |
| `L` | Show the log of the commands, which is kept in `~/.cache/anxview/log` |
| `g` | Open lazygit |
| `q` | Quit |

Every action which changes files asks for confirmation first.

Run the tests with `bun test`. They work on a temporary repository.

The `stored` column says `git`, `annex`, or `mixed` for a folder which holds both kinds.

A move is only committed, and you push it with `P`. A plain `git push` would not send the annexed
content.

When the viewer opens, it fetches in the background and marks the checked out files which are new
(`↓ new`), changed or deleted on the server. This changes no file, and it needs an SSH key which works without a password.

## The changes view

It lists the changed files and the unpushed commits, and shows the changed lines of the row under
the cursor, including those of annexed text files. As in lazygit, a file is green when staged,
yellow when partly staged and red otherwise. `space` stages or unstages a file or a folder, `e`
edits a file, `PgUp` and `PgDn` scroll the changed lines, `a` stages or unstages everything, `C` commits what is staged, and `P` pushes.
It uses git's staging area, so it agrees with lazygit. Untracked files are not listed.

The tank view marks rows with `M` (modified), `S` (staged), `↑` (not pushed) and `!` (conflict).

## Limits

- Git removes a file which was checked out on its own when `git sparse-checkout` runs outside the viewer.
- The sizes and marks describe the last committed or staged state of each file.
- A file which is not checked out is shown as absent, even if its content is still in the annex store.
- There is no key yet which adds new files.
