# 一键：版本 +1 -> 提交 -> 推送 -> 由 GitHub Actions 自动构建并发布新 Release
# 用法： .\scripts\release.ps1 -Message "feat: 新增 XX 效果"
param(
    [Parameter(Position = 0, ValueFromRemainingArguments = $true)]
    [string[]] $MessageParts,
    [string] $Message
)

$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

$Branch = 'wails-v3'
$CurrentBranch = (git rev-parse --abbrev-ref HEAD).Trim()
if ($CurrentBranch -ne $Branch) {
    throw "当前分支为 $CurrentBranch，请在 $Branch 分支上发布。"
}

git fetch --tags --quiet 2>$null
$LatestTag = (git tag -l 'v*' --sort=-v:refname | Select-Object -First 1)
if (-not $LatestTag) { $LatestTag = 'v2.0.0' }
$Parts = $LatestTag.TrimStart('v').Split('.')
$Next = "$($Parts[0]).$($Parts[1]).$([int]$Parts[2] + 1)"

Write-Host "版本：$LatestTag -> v$Next"

function Update-VersionFile([string] $Path, [string] $Pattern, [string] $Replacement) {
    $text = Get-Content -Path $Path -Raw -Encoding UTF8
    $updated = [regex]::Replace($text, $Pattern, $Replacement)
    [System.IO.File]::WriteAllText((Resolve-Path $Path), $updated, (New-Object System.Text.UTF8Encoding($false)))
}

Update-VersionFile 'build/config.yml' '(?m)^  version: "[0-9.]*"' "  version: `"$Next`""
Update-VersionFile 'build/windows/info.json' '"file_version": "[0-9.]*"' "`"file_version`": `"$Next`""
Update-VersionFile 'build/windows/info.json' '"ProductVersion": "[0-9.]*"' "`"ProductVersion`": `"$Next`""

$status = git status --porcelain
if (-not $status) {
    Write-Host '没有需要提交的改动。'
    exit 0
}

if (-not $Message) {
    if ($MessageParts -and $MessageParts.Count -gt 0) { $Message = ($MessageParts -join ' ') }
}
if (-not $Message) { $Message = "release: v$Next" } else { $Message = "$Message (v$Next)" }

git add -A
git commit -m $Message
git push origin "HEAD:$Branch"

Write-Host ''
Write-Host "已推送 $Branch，GitHub Actions 正在自动构建并发布 v$Next。"
Write-Host '查看进度：gh run watch (gh run list --workflow=auto-release.yml --limit=1 --json databaseId --jq ".[0].databaseId")'
