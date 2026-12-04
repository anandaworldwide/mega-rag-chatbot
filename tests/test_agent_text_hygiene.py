"""Prove agent-text hygiene fails on a violation, then passes."""

from __future__ import annotations

from pathlib import Path

from tests.agent_text_hygiene import evaluate_repo, evaluate_source

CLEAN = """# Title

Use `web/src/proxy.ts` for the request proxy.

## Steps

1. Run tests.
2. Open the draft PR.

```bash
cd web && npm run test:all
```
"""

STALE_MIDDLEWARE = """# Title

See web/middleware.ts for JWT checks.
"""

DUPLICATE_HEADING = """# Title

## Setup

text

## Setup
"""

MISSING_LANG = """# Title

```
echo hi
```
"""

BAD_ORDERED = """# Title

1. First
3. Skipped two
"""


def test_stale_middleware_path_fails() -> None:
    reasons = evaluate_source(STALE_MIDDLEWARE, "AGENTS.md")
    assert any("web/middleware.ts" in item for item in reasons)
    assert any("web/src/proxy.ts" in item for item in reasons)


def test_duplicate_heading_fails() -> None:
    reasons = evaluate_source(DUPLICATE_HEADING, "note.md")
    assert any("MD024" in item for item in reasons)
    assert any("Rename it" in item for item in reasons)


def test_missing_code_language_fails() -> None:
    reasons = evaluate_source(MISSING_LANG, "note.md")
    assert any("MD040" in item for item in reasons)
    assert any("```bash" in item for item in reasons)


def test_ordered_list_skip_fails() -> None:
    reasons = evaluate_source(BAD_ORDERED, "note.md")
    assert any("MD029" in item for item in reasons)


def test_clean_markdown_passes() -> None:
    assert evaluate_source(CLEAN, "AGENTS.md") == []


def test_repo_agent_text_is_clean() -> None:
    reasons = evaluate_repo()
    assert reasons == [], "\n".join(reasons)


def test_real_file_with_stale_path_fails(tmp_path: Path) -> None:
    path = tmp_path / "AGENTS.md"
    path.write_text(STALE_MIDDLEWARE, encoding="utf-8")
    reasons = evaluate_source(path.read_text(encoding="utf-8"), path.name)
    assert any("The request proxy is web/src/proxy.ts" in item for item in reasons)
