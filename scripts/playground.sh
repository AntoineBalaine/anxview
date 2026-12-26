#!/bin/sh
# Create a throwaway server and client which resemble the real tank, in order to try the viewer
# without any risk. Usage: scripts/playground.sh FOLDER, where FOLDER must not exist yet.
set -eu

if [ -z "${1:-}" ] || [ -e "$1" ]; then
    echo "usage: $0 FOLDER (which must not exist yet)" >&2
    exit 1
fi

# The playground must not inherit the location of the real tank.
unset GIT_DIR GIT_WORK_TREE

mkdir -p "$1"
base=$(cd "$1" && pwd -P)
project=$(cd "$(dirname "$0")/.." && pwd -P)

git init -q -b main "$base/server"
cd "$base/server"
git annex init -q server
# Like the real server, this one updates its files when it receives a push.
git config receive.denyCurrentBranch updateInstead
printf '* annex.largefiles=include=*.pdf\n' > .gitattributes
mkdir docs notes
printf 'a fake score\n' > docs/score.pdf
printf 'another fake score\n' > "docs/second score [draft].pdf"
printf 'buy strings\n' > notes/todo.txt
printf 'tune the piano\n' > notes/piano.txt
# Like in the real tank, the annexed files are symbolic links.
git annex add -q docs
git add .gitattributes notes
git commit -qm "initial content"

git clone -q "$base/server" "$base/client"
cd "$base/client"
git annex init -q client
git sparse-checkout set --cone docs notes
git annex get -q .
git annex sync -q --no-content

# This file is not tracked, so the viewer must never add it.
printf 'not ready\n' > notes/draft.txt

cat > "$base/anxview.sh" <<END
#!/bin/sh
export ANXVIEW_WORK_TREE="$base/client"
export ANXVIEW_GIT_DIR="$base/client/.git"
export ANXVIEW_LOG="$base/log"
exec bun "$project/src/main.ts"
END
chmod +x "$base/anxview.sh"
echo "Start the viewer on the playground with: $base/anxview.sh"
