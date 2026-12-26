# anxview

A terminal viewer for a git-annex tank which is used with a sparse checkout.

Start it with `bun ~/projects/anxview/src/main.ts`. It reads the git directory `~/.anx` and the
work tree `~`, and you can change them with `ANXVIEW_GIT_DIR` and `ANXVIEW_WORK_TREE`.

| Key | Action |
|---|---|
| `j` `k` or arrows | Move |
| `l` `h` or arrows | Open or close a folder |
| `space` | Check out a file or folder, or drop its content and remove it from the checkout |
| `y` | Copy the full path to the clipboard |
| `?` | Show the shortcuts |
| `w` | Show or hide the details panel, which lists where the copies are |
| `p` | Check out and download the content |
| `d` | Drop the content |
| `/` | Filter the visible rows by name |
| `r` | Read the repository again |
| `g` | Open lazygit |
| `q` | Quit |

Every action which changes files asks for confirmation first.

Run the tests with `bun test`. They work on a temporary repository.

The `stored` column says `git`, `annex`, or `mixed` for a folder which holds both kinds.

## Limits

- Git removes a file which was checked out on its own when `git sparse-checkout` runs outside the viewer.
- The sizes and marks describe the last committed or staged state of each file.
- A file which is not checked out is shown as absent, even if its content is still in the annex store.
- There are no server comparison marks and no `a` key yet.
