# anxview

A terminal viewer for a git-annex tank which is used with a sparse checkout.

A sparse checkout means that git keeps the history of every tracked file, but only puts some folders on the disk. The viewer manages the list of these folders for you, through `c`heckout and `d`rop.

- [Checking out and removing](#checking-out-and-removing)
- [Moving between git and the annex](#moving-between-git-and-the-annex)
- [Pushing and pulling](#pushing-and-pulling)
- [The changes view](#the-changes-view)
- [The health view](#the-health-view)
- [Adding files](#adding-files)
- [Running on the server](#running-on-the-server)
- [Development](#development)
- [Limits](#limits)
- [License](#license)

![The viewer on a demo tank: folders with their size, storage and state, and a panel which lists where the copies are.](static/demo.png)

It needs Bun, git and git-annex. `a` also needs `lf`, and `g` needs lazygit.

Start it with `bun ~/projects/anxview/src/main.ts`. It reads the git directory `~/.anx` and the work tree `~`, and you can change them with `ANXVIEW_GIT_DIR` and `ANXVIEW_WORK_TREE`.

The keys `c`, `d`, `y`, `X` and `T` act on the selected entries, or on the one under the cursor when nothing is selected.

| Key                        | Action                                                                                       |
| -------------------------- | -------------------------------------------------------------------------------------------- |
| `j` `k` or arrows          | Move                                                                                         |
| `PgUp` `PgDn` or `^U` `^D` | Move by a page                                                                               |
| `G`                        | Go to the bottom                                                                             |
| `l` `h` or arrows          | Open or close a folder                                                                       |
| `space`                    | Select or unselect, then move down                                                           |
| `u`                        | Clear the selection                                                                          |
| `a`                        | Open `lf` to add files                                                                       |
| `e`                        | Edit the file under the cursor                                                               |
| `H`                        | View the health of the annex                                                                 |
| `v`                        | Open the changes view                                                                        |
| `c`                        | Check out                                                                                    |
| `y`                        | Copy the full path to the clipboard                                                          |
| `?`                        | Show the shortcuts                                                                           |
| `w`                        | Show or hide the details panel, which lists where the copies are                             |
| `P`                        | Push the commits and the annexed content to the server                                       |
| `p`                        | Merge the changes of the server, and download the content of everything which is checked out |
| `d`                        | Drop the content and remove from the checkout                                                |
| `/`                        | Filter the visible rows by name                                                              |
| `Esc`                      | Clear the filter                                                                             |
| `r`                        | Read the repository again                                                                    |
| `X`                        | Move plain git files to the annex and commit                                                 |
| `T`                        | Move annexed files to plain git, add `.gitattributes` rules, and commit                      |
| `L`                        | Show the log of the commands, which is kept in `~/.cache/anxview/log`                        |
| `g`                        | Open lazygit                                                                                 |
| `q`                        | Quit                                                                                         |

The actions of this view which change files ask for confirmation first. In the changes view and in `lf`, adding, staging and choosing the storage happen at once, because they can be undone in the same place.

The `stored` column says `git`, `annex`, or `mixed` for a folder which holds both kinds. A file stays `annex` when it is unlocked, which means that it is an ordinary file which you can write to.

When the viewer opens, it fetches in the background and marks the checked out files which are new (`↓ new`), changed or deleted on the server. This changes no file, and it needs an SSH key which works without a password. An action of yours stops this check, so that both do not write at once.

An unexpected error is shown at the bottom of the screen, and its details are kept in the log.

The `here` column follows what git-annex has recorded, because looking at every file takes minutes on a large checkout. Files which you have modified or deleted are looked up on the disk. Content which was removed without git-annex knowing still shows as present.

# Checking out and removing

`c` puts a file or a folder on the disk, and `p` downloads the content of its annexed files.

`d` drops the content and removes the files from the disk. They stay tracked, and `c` brings them back. Because git also removes the files which sit in the folders above a removed folder, the question counts them too. When one of the leaving files has changes which are not committed, nothing is removed. Content which an identical file still uses is kept.

`e` opens the editor which git uses. A locked annexed file is read-only, so the viewer unlocks it first. It locks the file again when nothing changed. Otherwise the file stays unlocked, and it shows as partly staged, because unlocking already stages the switch from a link to an ordinary file.

# Moving between git and the annex

`X` and `T` move files which are already committed, and they commit the move. Because that commit must contain nothing else, they refuse to run while you have staged changes, or while `.gitattributes` or one of the moved files has changes which are not committed.

# Pushing and pulling

`P` sends the commits and the annexed content. A plain `git push` would not send the content.

The server refuses to update its files when they have changes which are not committed there, and also when it has commits which you do not have. In the first case, commit or discard the changes on the server. In the second case, commit your own changes, press `p` to merge, and then press `P` again.

# The changes view

It lists the changed files and the unpushed commits, and shows the changed lines of the row under the cursor, including those of annexed text files. As in lazygit, a file is green when staged, yellow when partly staged and red otherwise. `space` stages or unstages a file or a folder, `e` edits a file, `a` stages or unstages everything, `C` commits what is staged, and `P` pushes. `PgUp` and `PgDn`, or `J` and `K`, scroll the changed lines. `X` and `T` choose the storage of a new file, `?` lists the keys, and `q` goes back. The view uses git's staging area, so it agrees with lazygit. Untracked files are not listed.

The tank view marks rows with `M` (modified), `S` (staged), `↑` (not pushed) and `!` (conflict). The name of a file or folder with staged changes is green, or yellow when some are not staged.

# The health view

`H` shows the state of the whole annex: how many copies the annexed files have, which folders only have one, what each machine holds, the space which is used and free, what is not committed or pushed yet, the checked out files whose content is not here, and the links which lead to the annex of another machine. In the space section, identical files count once, because git-annex stores their content once. `Enter` on a folder or a file shows it in the tank, and `Enter` on a synchronisation line opens the changes view.

The viewer also looks for content which no file uses anymore, with `git annex unused`. The scan starts in the background once the server has been checked. An action stops it, and it starts again when the action is over. Its result is kept, and `u` runs it again. The viewer does not delete anything which it finds.

The number of copies comes from what git-annex has recorded, so a disk which has died is still counted until you run `git annex dead` for it.

# Adding files

`a` opens `lf` in the folder under the cursor. New files are marked `new → annex` or `new → git`, according to the rules of `.gitattributes`, or `new → ?` when the rules need git-annex to look at the content. `space` adds a file by those rules, or un-adds it when it is not committed yet. `l` and `Enter` do the same on a file, and open a folder. `X` adds to the annex and `T` to plain git. An override writes a line to `.gitattributes`. Your `lf` configuration still applies, except that `space`, `Enter`, `X`, `T` and opening a file have these meanings.

A folder which is a git repository of its own is added like any other. The tank stores its files, without its `.git` and without what it ignores, and you can still commit and push from it as before. Its files are never replaced with links, even when their content goes to the annex.

`?` or `F1` lists these keys inside `lf`. This replaces the backward search of `?`.

In the changes view, unstaging a new file un-adds it and gives back the ordinary file. It stays in the list as `??` until you quit, and `space` adds it again.

# Running on the server

The viewer works on local files, so to look at the files of the server it has to run there. Bun must be installed on the server. From the Mac, we copy the code and start the viewer like this:

```sh
rsync -a ~/projects/anxview remote_server:~/
ssh -t remote_server 'ANXVIEW_WORK_TREE=/tank ANXVIEW_GIT_DIR=/tank/.git ~/.bun/bin/bun ~/anxview/src/main.ts'
```

Because `/tank` has no remote and everything is checked out there, `p`, `P` and `d` have nothing to work with. `y` cannot reach the clipboard of the Mac. The viewer has not been tested on Linux yet, so run `bun test` on the server before you use it on the tank.

# Development

Run the tests with `bun test`. They work on temporary repositories. `scripts/playground.sh FOLDER` creates a small server and client, on which you can try the viewer without touching your own files. `ANXVIEW_LOG` changes the place of the log.

# Limits

- Git removes a file which was checked out on its own when `git sparse-checkout` runs outside the viewer.
- The sizes and marks describe the last committed or staged state of each file.
- A file which is not checked out is shown as absent, even if its content is still in the annex store.
- A nested repository can ignore files through its `.git/info/exclude`. Once the tank tracks a file of that repository, adding its folder again would add those files too. Its `.gitignore` is respected.
- Un-adding an annexed file, or moving it with `T`, sets its modification date to the time of the action.

# License

The viewer is released under the MIT license, which is in the `LICENSE` file.
