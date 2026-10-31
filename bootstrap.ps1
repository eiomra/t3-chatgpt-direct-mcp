#requires -Version 5.1
<#
  One-command Windows entry point.
  Run from PowerShell after reviewing this file:
  irm https://raw.githubusercontent.com/eiomra/t3-chatgpt-direct-mcp/main/bootstrap.ps1 | iex

  The overlay GitHub repository must be public for an unauthenticated download.
  This script reuses the local installation on repeat runs.
#>
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'T3DirectMCP'
$overlay = Join-Path $root 't3-mcp-overlay'
$launcher = Join-Path $overlay 'start.ps1'

if (-not (Test-Path -LiteralPath $launcher)) {
    Write-Host '[T3 Direct MCP] First run: downloading the overlay from GitHub...' -ForegroundColor Cyan
    New-Item -ItemType Directory -Path $root -Force | Out-Null
    if (Test-Path -LiteralPath $overlay) {
        throw "The overlay folder exists but is incomplete: $overlay. Inspect or rename it before retrying."
    }

    $temporary = Join-Path $root ('download-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $temporary -Force | Out-Null
    try {
        $zip = Join-Path $temporary 'source.zip'
        $url = 'https://github.com/eiomra/t3-chatgpt-direct-mcp/archive/refs/heads/main.zip'
        try {
            Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 120
        } catch {
            throw 'Cannot download the overlay. This GitHub repository is currently private. This public one-liner works after the owner publishes the repository or an accessible release. For a private checkout, run start.ps1 from that checkout instead.'
        }
        Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $temporary 'unpacked') -Force
        $source = Join-Path $temporary 'unpacked\t3-chatgpt-direct-mcp-main'
        if (-not (Test-Path -LiteralPath (Join-Path $source 'start.ps1'))) {
            throw 'Downloaded archive does not contain start.ps1; aborting.'
        }
        Move-Item -LiteralPath $source -Destination $overlay
    } finally {
        Remove-Item -LiteralPath $temporary -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Write-Host '[T3 Direct MCP] Launching the installed copy...' -ForegroundColor Cyan
& $launcher -InstallRoot $root -OverlayPath $overlay
