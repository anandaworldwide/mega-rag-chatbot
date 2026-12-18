# GitHub Actions Workflows

This directory contains automated CI/CD workflows for the Ananda Library Chatbot project.

## Workflows

### `monorepo-ci.yml` - Pull Request Validation

**Triggers:**

- Pull requests to `main` branch
- Changes to Python dependencies, data ingestion, or web components
- Manual trigger via GitHub Actions UI

**What it does:**

- Runs on Python 3.11
- Executes the complete **Validation Checklist** from `PYTHON_UPGRADE_TODO.md`:
  - Import sweep testing
  - Dependency integrity checks
  - Compatibility export drift check for `requirements.txt` files derived from `uv.lock`
  - Python dependency security audit with `pip-audit` across all repo compatibility requirement files
  - Static analysis with Ruff
  - PDF processing dry-run
  - Node.js linting and type checking
  - Next.js production build and a proxy compile check
- Uses caching for uv and npm dependencies for faster builds

**Status:** This workflow must pass before PRs can be merged.

### `monorepo-nightly.yml` - Comprehensive Testing

**Triggers:**

- Scheduled daily at 2:00 AM UTC
- Manual trigger via GitHub Actions UI

**What it does:**

- Runs full test suite on Python 3.11
- Comprehensive validation including:
  - All Python tests with pytest
  - Full Node.js test suite
  - Security audits for both Python and Node.js dependencies
  - Complete static analysis and type checking

**Purpose:** Catch issues that might not surface in PR validation, monitor dependency health.

### `pr-hygiene.yml` - Pull Request Hygiene

**Triggers:**

- Pull request opened, synchronized, reopened, edited, or marked ready for review

**What it does:**

- Fails when the pull request body has no usable `## Proof` section
- Skips the Proof check when the pull request author is Dependabot
- Treats `none`, `todo`, `tbd`, `n/a`, and `na` as empty Proof text
- Ignores heading-like lines that sit inside a fenced code block
- Fails when the pull request adds or changes a blocked file
- Blocked files include files larger than 500 KB, paths under `.remember/`,
  JSON files under `evaluation/`, and data files (`*.jsonl`, `*.csv`,
  `*.parquet`, `*.sqlite`, `*.db`) outside `node_modules`
- Data-file suffix checks ignore letter case, so `.CSV` is blocked
- Reads reviewed exceptions from `.github/hygiene-allowlist.txt`
- A leading `/` in that allowlist anchors the glob to the repository root
- If the branch already tracks evaluation JSON or data files, the job checks
  only files that the pull request adds or changes
- The file check uses the three-dot merge-base range. It does not use a
  two-dot range, so later blocked-path changes on `main` do not fail a
  stale branch

**Status:** This workflow reports hygiene failures. It does not replace Monorepo CI.

### `login-happy-path-check.yml` - Login happy-path checks

**Triggers:**

- Daily at 16:00 UTC (08:00 PT in winter, 09:00 PT in summer)
- Tuesday and Friday at 16:30 UTC (08:30 PT in winter, 09:30 PT in summer)
- Manual trigger. The operator must choose a target. The default target is `preview`.

**What it does:**

- Daily job: logged-out GET `/api/admin/approvers`. The list must include the configured approver. The job sends no POST.
- Full job: Playwright sign-in page check, unused test email, admin list, one access request, confirm `status: pending`, then Deny cleanup.
- Scheduled runs execute for each site with `happyPathCheck.enabled` in `web/site-config/config.json`.
- An enabled site needs `happyPathCheck.expectedApproverName` set to the full name of the expected approver.
- A full check against a host that is not loopback is blocked unless GitHub Actions runs the job on a schedule (`GITHUB_ACTIONS=true` and `GITHUB_EVENT_NAME=schedule`). `LOGIN_CHECK_EVENT` has no effect.
- A failure opens or updates a GitHub issue assigned to `mowliv`. A pass sends no notice.

**Status:** The schedule is on after merge for sites whose configuration enables the check.

## Required Status Checks

To configure required status checks in GitHub:

1. Go to repository **Settings** → **Branches**
2. Add/edit branch protection rule for `main`
3. Enable "Require status checks to pass before merging"
4. Add required checks:
   - `Monorepo CI (Python 3.11)`

## Environment Variables

The workflows use minimal environment variables to avoid requiring secrets in CI:

- `SITE=ananda-public` - Default site configuration
- `SKIP_ENV_VALIDATION=true` - Skip validation requiring API keys
- `NODE_ENV=test` - Test environment mode

## Caching Strategy

Both workflows implement caching to reduce build times:

- **uv cache:** managed by `astral-sh/setup-uv`, keyed from `uv.lock`
- **uv version:** pin `0.13.7` in every `setup-uv` step. `bin/export-python-requirements.sh` also requires this version.
- **npm cache:** Built-in npm cache via `actions/setup-node@v4`

## Troubleshooting

### Common Issues

**Import failures in CI:**

- Expected due to missing optional dependencies in CI environment
- Workflows continue with warnings rather than failing

**Build failures due to missing secrets:**

- Node.js build requires API keys not available in CI
- Workflows perform type checking instead of full build

**Dependency conflicts:**

- Detected by `pip check` command
- May indicate need for dependency updates or pinning

### Manual Testing

Test the validation checklist locally:

```bash
# Python validation
# Use uv 0.13.7 (same pin as CI). Install with: uv self update 0.13.7
uv sync --locked --package mega-rag-chatbot --package mega-rag-chatbot-crawler
./bin/export-python-requirements.sh
uv run python bin/import_sweep.py requirements.txt
uv run python -m pip check
./bin/run-pip-audit.sh
uv run python -m pytest -q tests/
uv run python -m ruff check data_ingestion/ bin/ pyutil/ evaluation/

# Node.js validation
cd web
npm run lint
npx tsc --noEmit
```

## Integration with Dependabot

When Dependabot or similar tools create dependency update PRs, these workflows will automatically:

1. Test the new dependencies on the standardized Python 3.11 toolchain
2. Validate compatibility with the existing codebase
3. Ensure no breaking changes are introduced
4. Provide confidence before merging dependency updates

## Monitoring

- **Workflow runs:** GitHub Actions tab shows all runs and their status
- **Notifications:** Failed runs will notify repository maintainers
- **Trends:** Monitor build times and success rates over time

## Testing

This documentation was updated to test the Python CI workflows in our repository.
