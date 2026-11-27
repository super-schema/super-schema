"""Validate Super Schema's layout-rendered PR files in a disposable, approved Event Schema Central checkout.

Git publication belongs to Super Schema. Super Schema renders every file on the positional layout
(schemas/<tenant>/<domain>/<product>/<schema>/<version>/…, see
docs/superpowers/specs/2026-11-18-repository-layout-alignment-design.md); this command only writes those files into
an isolated copy of the destination, runs the repository's own gates and returns the repository-owned files the
gates regenerate (product-manifest.json). It never scaffolds or rewrites Super Schema's files.

Requires the destination toolkit to accept Super Schema-authored contracts as written (ESC docs/repository-layout.md,
"Super Schema-authored contracts"); an older toolkit fails its own validation and that diagnostic is returned.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path, PurePosixPath

CATALOG = "schemas"
REPOSITORY_FILES = {"product-manifest.json"}


def run(root: Path, args: list[str]) -> None:
    try:
        subprocess.run(args, cwd=root, check=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=600)
    except subprocess.CalledProcessError as error:
        # The child receives no publishing credentials. Keep just the bounded validator diagnostic.
        raise ValueError(f"Repository gate {' '.join(args[:3])} failed: {(error.stdout or '')[-1500:]}") from error


def safe_relative(path: str) -> PurePosixPath:
    p = PurePosixPath(path)
    if p.is_absolute() or not p.parts or any(part in ("", ".", "..", ".git") for part in p.parts):
        raise ValueError(f"Unsafe planned path {path!r}")
    if p.parts[0] != CATALOG:
        raise ValueError(f"Event Schema Central contracts live under {CATALOG}/; {path} is outside it")
    return p


def prepare(root: Path, request: dict) -> dict:
    sys.path.insert(0, str(root))
    try:
        import event_schema_central_action  # noqa: F401  (the gate entry point must exist before anything is written)
    except ImportError as error:
        raise ValueError("The destination needs the event_schema_central_action toolkit") from error

    # Super Schema owns its contracts' releases: a released X.Y.Z directory is delivered by its own PR (ESC never rewrites
    # Super Schema-authored content). The evolution gate below still refuses changes to a version the destination already has.
    files = request["files"]
    if not files:
        raise ValueError("The plan has no files to validate")

    # The baseline reproduces the destination tree for its evolution check. Never use the user's checkout/index.
    run(root, ["git", "init", "-q"])
    run(root, ["git", "config", "user.name", "Super Schema validator"])
    run(root, ["git", "config", "user.email", "validator@superschema.invalid"])
    run(root, ["git", "add", "--", "."])
    run(root, ["git", "commit", "-qm", "Destination base for isolated validation", "--allow-empty"])

    written = []
    for file in files:
        relative = safe_relative(file["path"])
        target = root.joinpath(*relative.parts)
        if target.is_symlink():
            raise ValueError(f"Contract preparation cannot follow symlinked artifacts ({file['path']})")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(file["content"], encoding="utf-8")
        written.append(str(relative))

    python = sys.executable
    run(root, [python, "-m", "event_schema_central_action", "validate"])
    run(root, ["git", "add", "--", *written])
    run(root, [python, "-m", "tools.check_evolution", "--base-ref", "HEAD", "--head-ref", subprocess.check_output(["git", "write-tree"], cwd=root, text=True).strip()])
    run(root, [python, "-m", "tools.generate_product_manifest", "--out", "product-manifest.json"])

    run(root, ["git", "add", "--", *REPOSITORY_FILES])
    changed = subprocess.check_output(["git", "diff", "--cached", "--name-only", "-z", "HEAD"], cwd=root).decode().split("\0")
    extra = []
    for item in filter(None, changed):
        if item in written:
            continue
        if item not in REPOSITORY_FILES:
            raise ValueError(f"Repository gates changed an unrelated path: {item}")
        path = root / item
        if not path.is_file() or path.is_symlink():
            raise ValueError("Contract preparation cannot delete or follow symlinked artifacts")
        extra.append({"path": item, "content": path.read_text(encoding="utf-8")})
    return {"files": extra, "validation": ["Destination validate passed", "Prospective-tree evolution check passed", "Only planned files and product-manifest changes included"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    args = parser.parse_args()
    output = Path(os.environ["DEPLOYMENT_OUTPUT"])
    try:
        result = prepare(args.root.resolve(), json.loads(Path(os.environ["DEPLOYMENT_INPUT"]).read_text()))
    except Exception as error:
        output.write_text(json.dumps({"error": str(error)[:2000]}))
        raise SystemExit(1) from error
    output.write_text(json.dumps(result))
