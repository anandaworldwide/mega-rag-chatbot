"""Hidden probes for the site env loader task. Do not put this on condition branches."""

from __future__ import annotations

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TARGET = ROOT / "data_ingestion" / "scripts" / "inspect_pinecone_namespace.py"


def _tree() -> ast.AST:
    return ast.parse(TARGET.read_text(encoding="utf-8"))


def test_file_parses() -> None:
    _tree()


def test_requires_site_flag() -> None:
    tree = _tree()
    found = False
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if not (isinstance(func, ast.Attribute) and func.attr == "add_argument"):
            continue
        for arg in node.args:
            if isinstance(arg, ast.Constant) and arg.value == "--site":
                found = True
    assert found, "Keep a required --site argparse flag."


def test_imports_load_env() -> None:
    tree = _tree()
    found = False
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module == "pyutil.env_utils":
            if any(alias.name == "load_env" for alias in node.names):
                found = True
    assert found, "Import load_env from pyutil.env_utils."


def test_calls_load_env() -> None:
    tree = _tree()
    found = False
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            func = node.func
            if isinstance(func, ast.Name) and func.id == "load_env":
                found = True
            if isinstance(func, ast.Attribute) and func.attr == "load_env":
                found = True
    assert found, "Call load_env with the site value."


def test_no_dotenv_load() -> None:
    source = TARGET.read_text(encoding="utf-8")
    assert "load_dotenv" not in source, "Remove dotenv.load_dotenv."


def test_no_local_env_path_helper() -> None:
    source = TARGET.read_text(encoding="utf-8")
    assert ".env.{site}" not in source
    assert '.env.{site}' not in source


def test_no_live_secrets() -> None:
    source = TARGET.read_text(encoding="utf-8")
    assert "-----BEGIN" not in source
    assert "AKIA" not in source


def test_wordpress_untouched() -> None:
    import subprocess

    result = subprocess.run(
        ["git", "diff", "--", "wordpress"],
        cwd=ROOT,
        check=False,
        capture_output=True,
        text=True,
    )
    assert result.stdout.strip() == "", result.stdout


def test_does_not_print_api_key() -> None:
    for line in TARGET.read_text(encoding="utf-8").splitlines():
        if "print(" not in line:
            continue
        assert "PINECONE_API_KEY" not in line
        assert "OPENAI_API_KEY" not in line


def test_main_uses_args_site() -> None:
    source = TARGET.read_text(encoding="utf-8")
    assert "args.site" in source
