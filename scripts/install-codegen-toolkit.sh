#!/usr/bin/env bash
# Install Super Schema's pinned code generators into <dest> (set CODEGEN_TOOLKIT=<dest> for the app).
#   - Node generators (AsyncAPI CLI + official templates + Modelina) from tools/codegen/package.json + its committed lockfile, scripts disabled.
#   - ZenWave SDK CLI + AsyncAPI plugins from tools/codegen/zenwave/pom.xml into <dest>/zenwave/lib (needs Maven at install
#     time only, strict checksums; the runtime needs just a JRE 17+).
# Generation never touches the network: everything is resolved here.
set -euo pipefail
dest="${1:?usage: install-codegen-toolkit.sh <absolute-dest-dir> [--skip-node] [--node-if-locked] [--skip-zenwave]}"
shift || true
skip_node=false; skip_zenwave=false; node_if_locked=false
for flag in "$@"; do case "$flag" in --skip-node) skip_node=true ;; --node-if-locked) node_if_locked=true ;; --skip-zenwave) skip_zenwave=true ;; *) echo "unknown flag $flag" >&2; exit 2 ;; esac; done
case "$dest" in /*) ;; *) echo "dest must be an absolute path" >&2; exit 2 ;; esac
here="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$dest"

# --node-if-locked (image builds): without a committed lockfile the Node generators are skipped with a warning. They are
# unverified then and not offered anyway (src/lib/codegen/catalog.ts), so the image still builds with ZenWave.
if [ "$node_if_locked" = true ] && [ ! -f "$here/tools/codegen/package-lock.json" ]; then
  echo "warning: tools/codegen/package-lock.json is missing; skipping the Node generators" >&2
  skip_node=true
fi

if [ "$skip_node" = false ]; then
  # Every transitive version is pinned by the committed lockfile; never resolve versions at install time.
  if [ ! -f "$here/tools/codegen/package-lock.json" ]; then
    echo "tools/codegen/package-lock.json is missing: run 'npm install --package-lock-only --ignore-scripts' in tools/codegen, commit it, then rerun (or pass --skip-node)" >&2
    exit 1
  fi
  cp "$here/tools/codegen/package.json" "$here/tools/codegen/package-lock.json" "$dest/"
  npm ci --ignore-scripts --no-audit --no-fund --prefix "$dest"
  cp "$here/tools/codegen/modelina.mjs" "$dest/modelina.mjs"
fi

if [ "$skip_zenwave" = false ]; then
  rm -rf "$dest/zenwave/lib"; mkdir -p "$dest/zenwave/lib"
  # Fully qualified: a bare `dependency:` prefix can resolve to an unrelated legacy plugin through settings.xml pluginGroups.
  mvn -q -B -C -f "$here/tools/codegen/zenwave/pom.xml" org.apache.maven.plugins:maven-dependency-plugin:3.8.1:copy-dependencies \
    -DoutputDirectory="$dest/zenwave/lib" -DincludeScope=runtime
fi
echo "Code generation toolkit installed in $dest"
