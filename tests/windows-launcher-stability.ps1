#requires -Version 5.1
# Test the upstream T3 'dev' script toggle without starting a server.
$ErrorActionPreference = 'Stop'
$source = Join-Path (Split-Path $PSScriptRoot -Parent) 'start.ps1'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
    $source, [ref]$tokens, [ref]$parseErrors
)
if ($parseErrors.Count -gt 0) { throw 'start.ps1 has syntax errors.' }
$definitions = @($ast.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
        $node.Name -eq 'Configure-StableT3Server'
}, $true))
if ($definitions.Count -ne 1) { throw 'Expected one Configure-StableT3Server function.' }
. ([ScriptBlock]::Create($definitions[0].Extent.Text))
function Info([string]$Message) { Write-Host $Message }
function Fail([string]$Message) { throw $Message }
function Test-Tcp([int]$Port) { return $false }
function Write-Utf8([string]$Filename, [string]$Content) {
    [System.IO.File]::WriteAllText($Filename, $Content, (New-Object System.Text.UTF8Encoding($false)))
}
$BackendPort = 13773
$root = Join-Path ([System.IO.Path]::GetTempPath()) ("t3-watch-test-" + [guid]::NewGuid().ToString('N'))
$server = Join-Path $root 'apps\server'
New-Item -ItemType Directory -Path $server -Force | Out-Null
try {
    $package = Join-Path $server 'package.json'
    $original = '{"scripts":{"dev": "node --watch --watch-path=src --watch-path=../../packages --watch-path=package.json src/bin.ts", "typecheck": "tsc --noEmit"}}'
    Write-Utf8 $package $original
    Configure-StableT3Server $root $false
    $stable = [System.IO.File]::ReadAllText($package)
    if ($stable -notmatch '"dev": "node src/bin.ts"') { throw 'Stable script not configured.' }
    if ($stable -notmatch '"typecheck": "tsc --noEmit"') { throw 'Other package scripts changed.' }
    Configure-StableT3Server $root $false
    if ([System.IO.File]::ReadAllText($package) -cne $stable) { throw 'Stable script update is not idempotent.' }
    Configure-StableT3Server $root $true
    if ([System.IO.File]::ReadAllText($package) -cne $original) { throw 'Restoring watch script did not recover original content.' }
    if (-not (Test-Path -LiteralPath "$package.before-direct-mcp.bak")) { throw 'Missing backup for package.json.' }

    New-Item -ItemType Directory -Path (Join-Path $server 'scripts') -Force | Out-Null
    Write-Utf8 (Join-Path $server 'scripts/dev.ts') '// Upstream watch entry point'
    $modern = '{"scripts":{"dev":"node scripts/dev.ts","typecheck":"effect-tsgo tsrs --noEmit"}}'
    Write-Utf8 $package $modern
    Configure-StableT3Server $root $false
    if (([System.IO.File]::ReadAllText($package) | ConvertFrom-Json).scripts.dev -ne 'node src/bin.ts') { throw 'Modern stable mode failed.' }
    Configure-StableT3Server $root $true
    if ([System.IO.File]::ReadAllText($package) -cne $modern) { throw 'Modern watch entry point was not restored.' }
    Write-Utf8 $package '{"scripts":{"dev": "node custom.js"}}'
    $rejected = $false
    try { Configure-StableT3Server $root $false } catch { $rejected = $true }
    if (-not $rejected) { throw 'Unknown upstream script must not be overwritten.' }
    Write-Host 'PASS: Stable server script toggle is reversible, idempotent, and guarded.' -ForegroundColor Green
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
