"""Prove the secrets check fails on a violation, then passes."""

from __future__ import annotations

from pathlib import Path

from tests.no_hardcoded_secrets import evaluate_repo, evaluate_source

CLEAN = 'api_key = os.environ["OPENAI_API_KEY"]\n'
PEM = "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w==\\n-----END PRIVATE KEY-----\\n"
AWS = 'aws_key = "AKIAAABBCCDDEEFFGGHH"\n'


def test_pem_private_key_fails() -> None:
    reasons = evaluate_source(PEM.replace("\\n", "\n"), "leak.py")
    assert any("PEM private key" in item for item in reasons)
    assert any("Put secrets in environment variables" in item for item in reasons)


def test_aws_access_key_fails() -> None:
    reasons = evaluate_source(AWS, "leak.py")
    assert any("AWS access key" in item for item in reasons)
    assert any("Do not put them in source files" in item for item in reasons)


def test_env_lookup_passes() -> None:
    assert evaluate_source(CLEAN, "ok.py") == []


def test_repo_has_no_hardcoded_secrets() -> None:
    reasons = evaluate_repo()
    assert reasons == [], "\n".join(reasons)


def test_real_file_with_pem_fails(tmp_path: Path) -> None:
    path = tmp_path / "leak.py"
    path.write_text("-----BEGIN RSA PRIVATE KEY-----\nabc\n", encoding="utf-8")
    reasons = evaluate_source(path.read_text(encoding="utf-8"), path.name)
    assert any("PEM private key found" in item for item in reasons)


def test_repo_scan_skips_test_and_mock_files(tmp_path: Path) -> None:
    (tmp_path / "web").mkdir()
    (tmp_path / "web" / "src").mkdir(parents=True)
    (tmp_path / "tests").mkdir()
    (tmp_path / "web" / "src" / "ok.py").write_text(
        'key = os.environ["OPENAI_API_KEY"]\n', encoding="utf-8"
    )
    (tmp_path / "tests" / "leak.py").write_text(
        "-----BEGIN PRIVATE KEY-----\nabc\n", encoding="utf-8"
    )
    (tmp_path / "web" / "mock-firebase-credentials.json").write_text(
        '{"private_key": "-----BEGIN PRIVATE KEY-----\\nabc\\n"}\n',
        encoding="utf-8",
    )
    assert evaluate_repo(tmp_path) == []
