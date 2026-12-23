#!/usr/bin/env bash
# 一键：版本 +1 → 提交 → 推送 → 由 GitHub Actions 自动构建并发布新 Release
# 用法：./scripts/release.sh "feat: 新增 XX 效果"
set -euo pipefail

cd "$(dirname "$0")/.."

MESSAGE="${*:-}"
BRANCH="wails-v3"
CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD)
if [ "$CURRENT_BRANCH" != "$BRANCH" ]; then
  echo "错误：当前分支为 $CURRENT_BRANCH，请在 $BRANCH 分支上发布。" >&2
  exit 1
fi

# 拉取最新 tag，避免版本号冲突
git fetch --tags --quiet || true

LATEST_TAG=$(git tag -l 'v*' --sort=-v:refname | head -n 1)
if [ -z "$LATEST_TAG" ]; then
  LATEST_TAG="v2.0.0"
fi
CURRENT=${LATEST_TAG#v}
IFS='.' read -r MAJOR MINOR PATCH <<< "$CURRENT"
NEXT="$MAJOR.$MINOR.$((PATCH + 1))"

echo "版本：$LATEST_TAG -> v$NEXT"

# 同步版本元数据（exe 的文件版本、产品版本也跟随 Release）
sed -i "s/^  version: \"[0-9.]*\"/  version: \"$NEXT\"/" build/config.yml
sed -i "s/\"file_version\": \"[0-9.]*\"/\"file_version\": \"$NEXT\"/" build/windows/info.json
sed -i "s/\"ProductVersion\": \"[0-9.]*\"/\"ProductVersion\": \"$NEXT\"/" build/windows/info.json

if [ -z "$(git status --porcelain)" ]; then
  echo "没有需要提交的改动。"
  exit 0
fi

if [ -z "$MESSAGE" ]; then
  MESSAGE="release: v$NEXT"
else
  MESSAGE="$MESSAGE (v$NEXT)"
fi

git add -A
git commit -m "$MESSAGE"
git push origin "HEAD:$BRANCH"

echo ""
echo "已推送 $BRANCH，GitHub Actions 正在自动构建并发布 v$NEXT。"
echo "查看进度：gh run watch \$(gh run list --workflow=auto-release.yml --limit=1 --json databaseId --jq '.[0].databaseId')"
