"""Prove the ingestion --site check fails on a violation, then passes."""

from __future__ import annotations

from pathlib import Path

from tests.ingest_site_cli import evaluate_repo, evaluate_source

VALID_CLI = """
import argparse
from pyutil.env_utils import load_env

def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--site", required=True)
    parser.add_argument("--video", "-v", action="store_true")
    args = parser.parse_args()
    load_env(args.site)
"""

MISSING_SITE = """
import argparse
from pyutil.env_utils import load_env

def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--library", required=True)
    args = parser.parse_args()
    load_env("example-site")
"""

MISSING_CALL = """
import argparse
from pyutil.env_utils import load_env

def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--site", required=True)
    parser.parse_args()
"""


def test_missing_site_flag_fails() -> None:
    reasons = evaluate_source(MISSING_SITE, "fixture.py")
    assert reasons, "expected a missing --site failure"
    assert any("missing --site CLI flag" in item for item in reasons)
    assert any("load_env(args.site)" in item for item in reasons)


def test_missing_load_env_call_fails() -> None:
    reasons = evaluate_source(MISSING_CALL, "fixture.py")
    assert reasons, "expected a missing load_env() failure"
    assert any("does not call load_env()" in item for item in reasons)
    assert any("load_env(args.site)" in item for item in reasons)


def test_valid_cli_passes() -> None:
    assert evaluate_source(VALID_CLI, "fixture.py") == []


def test_repo_ingestion_clis_declare_site() -> None:
    reasons = evaluate_repo()
    assert reasons == [], "\n".join(reasons)


def test_real_file_without_site_flag_fails(tmp_path: Path) -> None:
    path = tmp_path / "ingest_demo.py"
    path.write_text(MISSING_SITE, encoding="utf-8")
    reasons = evaluate_source(path.read_text(encoding="utf-8"), path.name)
    assert any("missing --site CLI flag" in item for item in reasons)
    assert any(
        "Add a required --site CLI flag and call load_env(args.site)" in item
        for item in reasons
    )
