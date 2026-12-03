#!/usr/bin/env bash
# Export every commit since the upstream main branch as numbered patch files
# (git format-patch), plus any uncommitted local changes (staged, unstaged and
# untracked, minus .gitignore'd files) as one final "WIP" patch, then compress
# them into a single tar.gz archive. Your index, working tree and refs are not
# touched.
#
# Usage: scripts/make-patches.sh [-b BASE_REF] [-o OUT_DIR] [-n] [-k] [-c]
#   -b BASE_REF  upstream ref to diff against (default: upstream/main if that
#                remote exists, otherwise origin/main)
#   -o OUT_DIR   where the archive is written (default: ./patches)
#   -n           skip `git fetch` of the base remote
#   -k           keep the uncompressed patch directory next to the archive
#   -c           committed only: leave uncommitted local changes out
#
# Apply on the other side with:
#   tar -xzf <archive>.tar.gz && git am <dir>/*.patch
set -euo pipefail

base_ref=""
out_dir="patches"
do_fetch=1
keep_dir=0
include_local=1

while getopts ":b:o:nkch" opt; do
  case "$opt" in
    b) base_ref="$OPTARG" ;;
    o) out_dir="$OPTARG" ;;
    n) do_fetch=0 ;;
    k) keep_dir=1 ;;
    c) include_local=0 ;;
    h) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    :) echo "error: -$OPTARG needs a value" >&2; exit 2 ;;
    *) echo "error: unknown option -$OPTARG" >&2; exit 2 ;;
  esac
done

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"

if [[ -z "$base_ref" ]]; then
  if git remote | grep -qx upstream; then
    base_ref="upstream/main"
  else
    base_ref="origin/main"
  fi
fi

remote="${base_ref%%/*}"
if [[ "$do_fetch" -eq 1 && "$remote" != "$base_ref" ]] && git remote | grep -qx "$remote"; then
  echo "Fetching $remote..."
  git fetch --quiet "$remote"
fi

if ! git rev-parse --verify --quiet "$base_ref^{commit}" >/dev/null; then
  echo "error: base ref '$base_ref' not found" >&2
  exit 1
fi

base_sha="$(git merge-base HEAD "$base_ref")"
count="$(git rev-list --count "$base_sha..HEAD")"

# Snapshot uncommitted changes into a throwaway commit object built from a
# temporary index, so the user's real index and working tree stay untouched.
wip_commit=""
if [[ "$include_local" -eq 1 && -n "$(git status --porcelain)" ]]; then
  tmp_index="$(mktemp)"
  trap 'rm -f "$tmp_index"' EXIT
  cp "$(git rev-parse --git-path index)" "$tmp_index"
  GIT_INDEX_FILE="$tmp_index" git add -A
  wip_tree="$(GIT_INDEX_FILE="$tmp_index" git write-tree)"
  if [[ "$wip_tree" != "$(git rev-parse 'HEAD^{tree}')" ]]; then
    wip_commit="$(git commit-tree "$wip_tree" -p HEAD -m "WIP: uncommitted local changes")"
  fi
elif [[ -n "$(git status --porcelain)" ]]; then
  echo "note: uncommitted changes left out (-c)." >&2
fi

total="$count"
[[ -n "$wip_commit" ]] && total=$((count + 1))

if [[ "$total" -eq 0 ]]; then
  echo "No commits or local changes since $base_ref ($(git rev-parse --short "$base_sha")). Nothing to export."
  exit 0
fi

branch="$(git rev-parse --abbrev-ref HEAD | tr '/' '-')"
stamp="$(date +%Y%m%d-%H%M%S)"
name="patches-${branch}-$(git rev-parse --short HEAD)-${stamp}"

mkdir -p "$out_dir"
out_dir="$(cd "$out_dir" && pwd)"
work_dir="$out_dir/$name"

echo "Exporting $count commit(s) since $base_ref ($(git rev-parse --short "$base_sha"))${wip_commit:+ + uncommitted changes}..."
git format-patch --quiet --binary -o "$work_dir" "$base_sha..${wip_commit:-HEAD}"

archive="$out_dir/$name.tar.gz"
tar -czf "$archive" -C "$out_dir" "$name"

if [[ "$keep_dir" -eq 0 ]]; then
  rm -rf "$work_dir"
fi

echo "Wrote $archive ($(du -h "$archive" | cut -f1), $total patch(es))"
