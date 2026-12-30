# Agent Console workstation install for Windows (Windows PowerShell 5.1 and PowerShell 7).
#
# Run it from a clone of the repository:
#
#   powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 [--skip-install] [setup options]
#
# It checks Node.js 22.12+, npm and Git, runs "npm install" and "npm install -g ." in the repository (so the
# agent-console command is available), then runs "agent-console setup" with the remaining options, for
# example --yes, --no-hooks, --no-remote, --host <name>, --remote-port <n>, --no-autostart.
# --skip-install skips both npm steps and only runs setup.
#
# Options start with two dashes. There is no param() block on purpose: PowerShell would otherwise try to bind
# options such as --yes itself. A lone "--" is ignored.
#
# Exit code: the exit code of setup, or 1 when a check or an install step fails.
# Test hook: with AC_INSTALL_DRY_RUN=1 the script prints the parsed arguments and exits 0.

$repo = Split-Path -Parent $PSScriptRoot

$skipInstall = $false
$setupArgs = @()
foreach ($arg in $args) {
    $text = [string]$arg
    if ($text -eq '--') {
        continue
    } elseif ($text -eq '--skip-install') {
        $skipInstall = $true
    } elseif ($text.StartsWith('-') -and -not $text.StartsWith('--')) {
        Write-Host "Unknown option $text. Options start with two dashes, for example --skip-install."
        exit 1
    } else {
        # Options for setup, and their values (for example the name after --host).
        $setupArgs += $text
    }
}

if ($env:AC_INSTALL_DRY_RUN -eq '1') {
    Write-Output ('skip-install=' + $skipInstall.ToString().ToLowerInvariant())
    Write-Output ('setup-args=' + ($setupArgs -join ' '))
    exit 0
}

if ($repo -like '*OneDrive*') {
    Write-Host "Warning: the repository is inside OneDrive ($repo). Syncing can lock files in node_modules, and hooks and autostart will point to this path. A folder outside OneDrive is safer."
}

$missing = $false
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host 'Node.js was not found. Install Node.js 22.12 or newer from https://nodejs.org/ and run this script again.'
    $missing = $true
} else {
    $nodeVersion = [string](& node -p "process.versions.node")
    if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^(\d+)\.(\d+)\.') {
        Write-Host 'Could not read the Node.js version ("node -p process.versions.node" failed).'
        $missing = $true
    } elseif ([int]$Matches[1] -lt 22 -or ([int]$Matches[1] -eq 22 -and [int]$Matches[2] -lt 12)) {
        Write-Host "Node.js $nodeVersion is too old. Install Node.js 22.12 or newer from https://nodejs.org/ and run this script again."
        $missing = $true
    }
}
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
    Write-Host 'npm was not found. It is installed together with Node.js: https://nodejs.org/'
    $missing = $true
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host 'Git was not found. Install it from https://git-scm.com/ and run this script again.'
    $missing = $true
}
if ($missing) {
    exit 1
}
if (-not (Get-Command claude -ErrorAction SilentlyContinue) -and -not (Get-Command codex -ErrorAction SilentlyContinue)) {
    Write-Host 'Warning: neither claude (Claude Code) nor codex (Codex CLI) was found on PATH. Agent Console works with their sessions; install at least one of them.'
}

if (-not $skipInstall) {
    Push-Location -LiteralPath $repo
    try {
        Write-Host 'Running npm install ...'
        & npm.cmd install
        if ($LASTEXITCODE -ne 0) {
            Write-Host "Step failed: npm install (exit code $LASTEXITCODE)."
            exit 1
        }
        Write-Host 'Running npm install -g . ...'
        & npm.cmd install -g .
        if ($LASTEXITCODE -ne 0) {
            Write-Host "Step failed: npm install -g . (exit code $LASTEXITCODE)."
            exit 1
        }
    } finally {
        Pop-Location
    }
}

$main = Join-Path $repo 'dist\cli\main.js'
if (-not (Test-Path -LiteralPath $main)) {
    Write-Host "$main was not found. Run this script without --skip-install to build it."
    exit 1
}

Write-Host 'If PowerShell refuses to run agent-console, use agent-console.cmd instead.'

& node $main setup @setupArgs
exit $LASTEXITCODE
