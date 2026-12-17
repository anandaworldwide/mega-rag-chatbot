"""Prove crawler imports work in the Docker /app layout."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
CRAWLER_DIR = REPO_ROOT / "data_ingestion" / "crawler"
UTILS_DIR = REPO_ROOT / "data_ingestion" / "utils"
NOTION_DIR = REPO_ROOT / "data_ingestion" / "notion"
PYUTIL_DIR = REPO_ROOT / "pyutil"
DOCKERFILE = CRAWLER_DIR / "Dockerfile"
UTILS_SYMLINK = "RUN ln -s /app/utils /app/data_ingestion/utils"
NOTION_COPY = "COPY data_ingestion/notion/ /app/data_ingestion/notion/"
IMPORT_CODE = "import crawler.website_crawler, crawler.crawler_supervisor"
WIKI_IMPORT_CODE = "import data_ingestion.notion.sync, crawler.bin.sync_notion_wiki"
COPY_IGNORE = shutil.ignore_patterns("__pycache__", "*.pyc", ".env*")


def _build_app_layout(
    dest: Path, *, with_symlink: bool, with_notion: bool = False
) -> None:
    """Copy crawler files into a temp /app tree. Optionally add the utils link."""
    crawler_meta = dest / "data_ingestion" / "crawler"
    crawler_meta.mkdir(parents=True)
    shutil.copytree(CRAWLER_DIR, dest / "crawler", ignore=COPY_IGNORE)
    shutil.copytree(UTILS_DIR, dest / "utils", ignore=COPY_IGNORE)
    shutil.copytree(PYUTIL_DIR, dest / "pyutil", ignore=COPY_IGNORE)
    shutil.copy2(CRAWLER_DIR / "pyproject.toml", crawler_meta / "pyproject.toml")
    if with_notion:
        shutil.copytree(
            NOTION_DIR, dest / "data_ingestion" / "notion", ignore=COPY_IGNORE
        )
    if with_symlink:
        os.symlink(dest / "utils", dest / "data_ingestion" / "utils")


def _import_in_layout(
    layout: Path, code: str = IMPORT_CODE
) -> subprocess.CompletedProcess[str]:
    """Import modules with PYTHONPATH set to the temp /app tree."""
    env = os.environ.copy()
    env["PYTHONPATH"] = str(layout)
    env["PYTHONSAFEPATH"] = "1"
    return subprocess.run(
        [sys.executable, "-c", code],
        cwd=layout,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )


def test_dockerfile_has_utils_symlink() -> None:
    """The image must link /app/utils at /app/data_ingestion/utils."""
    text = DOCKERFILE.read_text(encoding="utf-8")
    assert UTILS_SYMLINK in text


def test_crawler_import_fails_without_utils_symlink(tmp_path: Path) -> None:
    """A layout with no symlink must fail on data_ingestion.utils."""
    layout = tmp_path / "app"
    _build_app_layout(layout, with_symlink=False)
    result = _import_in_layout(layout)
    assert result.returncode != 0
    assert "ModuleNotFoundError" in result.stderr
    assert "data_ingestion.utils" in result.stderr


def test_crawler_import_passes_with_utils_symlink(tmp_path: Path) -> None:
    """A layout with the symlink must import the crawler modules."""
    layout = tmp_path / "app"
    _build_app_layout(layout, with_symlink=True)
    result = _import_in_layout(layout)
    assert result.returncode == 0, result.stderr


def test_dockerfile_copies_notion() -> None:
    """The image must copy the Notion wiki package next to the utils link."""
    text = DOCKERFILE.read_text(encoding="utf-8")
    assert NOTION_COPY in text
    assert "Wiki sync every 3 hours" in text
    assert "Wiki nightly sync" not in text


def test_wiki_sync_import_fails_without_notion_copy(tmp_path: Path) -> None:
    """A layout with no notion/ tree must fail on data_ingestion.notion."""
    layout = tmp_path / "app"
    _build_app_layout(layout, with_symlink=True, with_notion=False)
    result = _import_in_layout(layout, WIKI_IMPORT_CODE)
    assert result.returncode != 0
    assert "ModuleNotFoundError" in result.stderr
    assert "data_ingestion.notion" in result.stderr


def test_wiki_sync_import_passes_with_notion_copy(tmp_path: Path) -> None:
    """A layout with notion/ and the utils link must import the wiki sync."""
    layout = tmp_path / "app"
    _build_app_layout(layout, with_symlink=True, with_notion=True)
    result = _import_in_layout(layout, WIKI_IMPORT_CODE)
    assert result.returncode == 0, result.stderr
