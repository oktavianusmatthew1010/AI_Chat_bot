#!/usr/bin/env bash
# Pre-commit secret scanner.
# Blocks the commit if any staged hunk contains an obvious secret.
# Patterns are tuned for THIS project's threat model:
#   - LiveChat PATs (start with `dal:` per their PAT format)
#   - Bearer tokens
#   - boc9ph BO credentials (literal "BO_PH_PASSWORD=")
#   - Generic high-entropy looking strings labelled as keys/tokens
#
# Bypass (use ONLY for intentional examples in docs/.env.example):
#   SKIP_SECRET_SCAN=1 git commit ...
#
# Per CLAUDE.md rule 4c: documents WHAT this guard protects against
# (committing real prod secrets) and the legitimate bypass for the
# expected false-positive scenario (docs that intentionally show a
# token format).

set -euo pipefail

if [[ "${SKIP_SECRET_SCAN:-0}" == "1" ]]; then
  echo "[secret-scan] skipped via SKIP_SECRET_SCAN=1"
  exit 0
fi

# Only scan files actually staged for this commit.
mapfile -t files < <(git diff --cached --name-only --diff-filter=ACMR)
if [[ ${#files[@]} -eq 0 ]]; then
  exit 0
fi

# Exclude known-safe paths.
filter_path() {
  case "$1" in
    .env.example|*.example|docs/*|*.md|*.lock|*.png|*.jpg) return 1 ;;
    *) return 0 ;;
  esac
}

violations=0
report() {
  echo "[secret-scan] BLOCK: $1"
  violations=$((violations + 1))
}

for f in "${files[@]}"; do
  [[ -f "$f" ]] || continue
  filter_path "$f" || continue

  # 1) LiveChat PAT format: dal:<base64ish>
  if git diff --cached -- "$f" | grep -E '^\+.*dal:[A-Za-z0-9_\-]{20,}' >/dev/null; then
    report "$f looks like a LiveChat PAT (dal:...)"
  fi

  # 2) Bearer tokens (long ones)
  if git diff --cached -- "$f" | grep -E '^\+.*[Bb]earer[[:space:]]+[A-Za-z0-9_\-\.]{30,}' >/dev/null; then
    report "$f contains a Bearer <long-token>"
  fi

  # 3) Literal BO password assignment with a non-empty value
  if git diff --cached -- "$f" | grep -E '^\+.*BO_PH_PASSWORD=[^[:space:]]+' >/dev/null; then
    report "$f sets BO_PH_PASSWORD= to a non-empty value"
  fi

  # 4) Anthropic API keys
  if git diff --cached -- "$f" | grep -E '^\+.*sk-ant-[A-Za-z0-9_\-]{20,}' >/dev/null; then
    report "$f contains an Anthropic API key (sk-ant-...)"
  fi

  # 5) GitHub PATs
  if git diff --cached -- "$f" | grep -E '^\+.*gh[pousr]_[A-Za-z0-9]{30,}' >/dev/null; then
    report "$f contains a GitHub PAT"
  fi
done

if [[ $violations -gt 0 ]]; then
  echo
  echo "[secret-scan] $violations finding(s). Commit blocked."
  echo "[secret-scan] If this is a legitimate doc/example, set SKIP_SECRET_SCAN=1 and re-commit."
  exit 1
fi

echo "[secret-scan] clean (${#files[@]} files)"
exit 0
