"""Fail when an ingestion CLI loads site env without a --site flag."""

from __future__ import annotations

import ast
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INGEST_ROOT = ROOT / "data_ingestion"
SKIP_DIR_NAMES = {"tests", "__pycache__"}
FIX = (
    "Add a required --site CLI flag and call load_env(args.site) "
    "from pyutil.env_utils."
)


def iter_python_files(root: Path) -> list[Path]:
    files: list[Path] = []
    for path in root.rglob("*.py"):
        if any(part in SKIP_DIR_NAMES for part in path.parts):
            continue
        files.append(path)
    return sorted(files)


def imports_load_env(tree: ast.AST) -> bool:
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module == "pyutil.env_utils":
            for alias in node.names:
                if alias.name == "load_env":
                    return True
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name == "pyutil.env_utils":
                    return True
    return False


def uses_argparse(tree: ast.AST) -> bool:
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name == "argparse":
                    return True
        if isinstance(node, ast.ImportFrom) and node.module == "argparse":
            return True
        if isinstance(node, ast.Name) and node.id == "ArgumentParser":
            return True
        if isinstance(node, ast.Attribute) and node.attr == "ArgumentParser":
            return True
    return False


def calls_load_env(tree: ast.AST) -> bool:
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            func = node.func
            if isinstance(func, ast.Name) and func.id == "load_env":
                return True
            if isinstance(func, ast.Attribute) and func.attr == "load_env":
                return True
    return False


def declares_site_flag(tree: ast.AST) -> bool:
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if not (isinstance(func, ast.Attribute) and func.attr == "add_argument"):
            continue
        for arg in node.args:
            if isinstance(arg, ast.Constant) and arg.value in {"--site", "-s"}:
                return True
        for keyword in node.keywords:
            if keyword.arg is None and isinstance(keyword.value, ast.Constant):
                if keyword.value.value in {"--site", "-s"}:
                    return True
    return False


def evaluate_source(source: str, label: str) -> list[str]:
    try:
        tree = ast.parse(source)
    except SyntaxError as exc:
        return [f"{label}: cannot parse Python ({exc.msg}). {FIX}"]
    if not imports_load_env(tree) or not uses_argparse(tree):
        return []
    reasons: list[str] = []
    if not declares_site_flag(tree):
        reasons.append(f"{label}: missing --site CLI flag. {FIX}")
    if not calls_load_env(tree):
        reasons.append(f"{label}: does not call load_env(). {FIX}")
    return reasons


def evaluate_path(path: Path, repo_root: Path | None = None) -> list[str]:
    root = repo_root or ROOT
    rel = path.resolve().relative_to(root.resolve()).as_posix()
    return evaluate_source(path.read_text(encoding="utf-8"), rel)


def evaluate_repo(repo_root: Path | None = None) -> list[str]:
    root = repo_root or ROOT
    ingest_root = root / "data_ingestion"
    reasons: list[str] = []
    for path in iter_python_files(ingest_root):
        reasons.extend(evaluate_path(path, repo_root=root))
    return reasons


def main() -> int:
    reasons = evaluate_repo()
    if reasons:
        print("Ingestion CLI site-flag check failed.", file=sys.stderr)
        for reason in reasons:
            print(reason, file=sys.stderr)
        return 1
    print("Ingestion CLI site-flag check passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
