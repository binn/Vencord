# Pull the latest upstream Vencord into this fork, rebuild, and push.
#
#   .\update-fork.ps1            merge upstream, build, push to the fork
#   .\update-fork.ps1 -NoPush    same, but leave the push to you
#   .\update-fork.ps1 -Yes       skip the "merge these commits?" prompt
#
# Before merging it lists the incoming upstream commits (and any changes to
# package.json, the lockfile or build scripts) and asks you to confirm, since
# pnpm install and pnpm build run that code on this PC.
#
# Remotes: "origin" is Vendicated/Vencord (upstream), "fork" is binn/Vencord.
# Your plugins live in src/userplugins, which upstream never touches, so a
# merge only conflicts if upstream changes a plugin listed under
# "Changes to upstream plugins" in PLUGINS.md.

param([switch]$NoPush, [switch]$Yes)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (git status --porcelain) {
    Write-Host "You have uncommitted changes. Commit them first:" -ForegroundColor Yellow
    git status --short
    exit 1
}

if ((git branch --show-current) -ne "main") {
    Write-Host "Switch to main first (git switch main)." -ForegroundColor Yellow
    exit 1
}

git fetch origin
$behind = git rev-list --count HEAD..origin/main
if ($behind -eq "0") {
    Write-Host "Already up to date with upstream." -ForegroundColor Green
} else {
    # Show what is coming in, and which files it touches, before running any of it.
    Write-Host "$behind new upstream commit(s):" -ForegroundColor Cyan
    git --no-pager log --oneline HEAD..origin/main
    git --no-pager diff --stat HEAD...origin/main -- package.json pnpm-lock.yaml scripts/
    if (-not $Yes -and (Read-Host "Merge, build and push these? [y/N]") -notmatch '^[yY]') {
        Write-Host "Stopped; nothing changed." -ForegroundColor Yellow
        exit 0
    }
    git merge --no-edit origin/main -m "Merge upstream Vendicated/Vencord main"
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Merge conflict. Fix the files git lists, then 'git add' them and 'git commit'." -ForegroundColor Red
        Write-Host "To give up instead: git merge --abort" -ForegroundColor Red
        git diff --name-only --diff-filter=U
        exit 1
    }
}

pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { exit 1 }
pnpm build
if ($LASTEXITCODE -ne 0) { Write-Host "Build failed; not pushing." -ForegroundColor Red; exit 1 }

if (-not $NoPush) {
    git push fork main
}

Write-Host "Done. Press Ctrl+R in Discord, or fully restart it if a plugin with native.ts changed." -ForegroundColor Green
