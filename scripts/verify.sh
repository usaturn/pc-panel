#!/usr/bin/env bash
# pc-panel の検証の入口。ローカルと GitHub Actions（ジョブ verify）が同じものを実行する。
# 工程と判定は、agent-workspace の projects.toml の [projects.pc-panel] の verify と同じ。
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

step() {
    printf '==> %s\n' "$*" >&2
}

step 'npm ci --no-audit --no-fund'
npm ci --no-audit --no-fund

step 'npm run typecheck'
npm run typecheck

step 'npm test'
npm test

step 'rm -rf -- dist && npm run build'
rm -rf -- dist
npm run build

# 報告は一時ファイルに書く（パイプに直接つなぐと 64 KiB を超えた分が捨てられることがある）。
report="$(mktemp)"
trap 'rm -f -- "$report"' EXIT

step 'xrift check --json'
status=0
xrift check --json </dev/null >"$report" || status=$?
cat -- "$report" >&2
if [ "$status" -ne 0 ]; then
    printf 'verify: xrift check exited with %s\n' "$status" >&2
    exit 1
fi

# 新しい版の更新通知（━━━ の行に囲まれたブロック）だけを除く。ほかに JSON でない出力があれば jq が失敗する。
step 'judge: all results APPROVE, hasReject == false, hasReview == false'
if ! sed '/^━━━/,/^━━━/d' -- "$report" |
    jq -e '(.results | length > 0 and all(.verdict == "APPROVE")) and .hasReject == false and .hasReview == false' >/dev/null; then
    printf 'verify: xrift check did not approve every result\n' >&2
    exit 1
fi

step 'verify: all steps passed'
