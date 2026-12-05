"""Fail when remaining agent text is stale or breaks markdownlint rules."""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT_RELATIVE_PATHS = (
    "AGENTS.md",
    ".cursor/rules",
    ".cursor/skills",
)
STALE_PATTERNS: tuple[tuple[str, str], ...] = (
    (
        "web/middleware.ts",
        "The request proxy is web/src/proxy.ts. Do not add web/middleware.ts.",
    ),
    (
        "Next.js 14",
        "This app uses Next.js 16. See web/package.json.",
    ),
    (
        "Poetry/Rye",
        "This repo uses uv. Use uv lock, uv sync, and uv run.",
    ),
    (
        "docs/user-auth-TODO.md",
        "That file does not exist. Use docs/SECURITY-README.md.",
    ),
    (
        "fetchWithTokenRefresh",
        "The helper is fetchWithAuth in web/src/utils/client/tokenManager.ts.",
    ),
    (
        "Python 3.9",
        "This repo uses Python 3.11. See pyproject.toml.",
    ),
    (
        "Python 3.10+",
        "This repo uses Python 3.11. See pyproject.toml.",
    ),
    (
        "pip-compile",
        "Use uv lock and bin/export-python-requirements.sh.",
    ),
)

FENCE_RE = re.compile(r"^(`{3,}|~{3,})(.*)$")
HEADING_RE = re.compile(r"^(#{1,6})\s+(\S.*)$")
ORDERED_RE = re.compile(r"^(\s*)(\d+)\.\s+")


def iter_agent_files(repo_root: Path | None = None) -> list[Path]:
    root = repo_root or ROOT
    files: list[Path] = []
    for relative in AGENT_RELATIVE_PATHS:
        path = root / relative
        if path.is_file():
            files.append(path)
            continue
        if path.is_dir():
            files.extend(
                sorted(
                    item
                    for item in path.rglob("*")
                    if item.is_file() and item.suffix in {".md", ".mdc"}
                )
            )
    return files


def check_stale_facts(text: str, label: str) -> list[str]:
    reasons: list[str] = []
    for needle, fix in STALE_PATTERNS:
        if needle in text:
            reasons.append(f"{label}: stale text {needle!r}. {fix}")
    return reasons


def _fence_opener(line: str) -> tuple[str, str] | None:
    match = FENCE_RE.match(line.rstrip("\n"))
    if match is None:
        return None
    return match.group(1), match.group(2).strip()


def check_markdown(text: str, label: str) -> list[str]:
    reasons: list[str] = []
    headings: dict[str, int] = {}
    in_fence = False
    fence_mark = ""
    ordered_indent: str | None = None
    ordered_values: list[int] = []
    ordered_start_line = 0

    def flush_ordered() -> None:
        nonlocal ordered_indent, ordered_values, ordered_start_line
        if not ordered_values:
            ordered_indent = None
            return
        sequential = ordered_values == list(range(1, len(ordered_values) + 1))
        all_ones = all(value == 1 for value in ordered_values)
        if not sequential and not all_ones:
            reasons.append(
                f"{label}:{ordered_start_line}: ordered list prefixes must be "
                "1. 2. 3. or 1. for every item (MD029)."
            )
        ordered_indent = None
        ordered_values = []

    for line_no, raw in enumerate(text.splitlines(), start=1):
        opener = _fence_opener(raw)
        if opener is not None:
            mark, info = opener
            if not in_fence:
                in_fence = True
                fence_mark = mark[0]
                flush_ordered()
                if not info:
                    reasons.append(
                        f"{label}:{line_no}: fenced code block needs a language "
                        "tag. Example: ```bash (MD040)."
                    )
            elif mark[0] == fence_mark and not info:
                in_fence = False
                fence_mark = ""
            continue
        if in_fence:
            continue

        heading = HEADING_RE.match(raw)
        if heading is not None:
            flush_ordered()
            title = heading.group(2).strip()
            if title in headings:
                reasons.append(
                    f"{label}:{line_no}: heading {title!r} already used on line "
                    f"{headings[title]}. Rename it (MD024)."
                )
            else:
                headings[title] = line_no
            continue

        ordered = ORDERED_RE.match(raw)
        if ordered is not None:
            indent = ordered.group(1)
            value = int(ordered.group(2))
            if ordered_indent is None or indent != ordered_indent:
                flush_ordered()
                ordered_indent = indent
                ordered_start_line = line_no
            ordered_values.append(value)
            continue

        if raw.strip() == "":
            flush_ordered()

    flush_ordered()
    return reasons


def evaluate_source(source: str, label: str) -> list[str]:
    reasons = check_stale_facts(source, label)
    if label.endswith((".md", ".mdc")):
        reasons.extend(check_markdown(source, label))
    return reasons


def evaluate_path(path: Path, repo_root: Path | None = None) -> list[str]:
    root = repo_root or ROOT
    rel = path.resolve().relative_to(root.resolve()).as_posix()
    return evaluate_source(path.read_text(encoding="utf-8"), rel)


def evaluate_repo(repo_root: Path | None = None) -> list[str]:
    reasons: list[str] = []
    for path in iter_agent_files(repo_root):
        reasons.extend(evaluate_path(path, repo_root=repo_root))
    return reasons


def main() -> int:
    reasons = evaluate_repo()
    if reasons:
        print("Agent text hygiene check failed.", file=sys.stderr)
        for reason in reasons:
            print(reason, file=sys.stderr)
        return 1
    print("Agent text hygiene check passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
