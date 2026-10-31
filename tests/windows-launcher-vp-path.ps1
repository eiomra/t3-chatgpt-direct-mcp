#requires -Version 5.1
# Verifies idempotent PATH and CMD command lookup without installing Vite+.
$ErrorActionPreference = 'Stop'
$source = Join-Path (Split-Path $PSScriptRoot -Parent) 'start.ps1'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
    $source, [ref]$tokens, [ref]$parseErrors
)
if ($parseErrors.Count -gt 0) { throw 'start.ps1 has syntax errors.' }
foreach ($name in @('Refresh-Path', 'Ensure-VpLifecycleCommand')) {
    $definitions = @($ast.FindAll({
        param($node)
        $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
    }, $true))
    if ($definitions.Count -ne 1) { throw "Expected exactly one $name function." }
    . ([ScriptBlock]::Create($definitions[0].Extent.Text))
}
function Info([string]$Message) { Write-Host $Message }
function Fail([string]$Message) { throw $Message }
function Write-Utf8([string]$Filename, [string]$Content) {
    [System.IO.File]::WriteAllText($Filename, $Content, (New-Object System.Text.UTF8Encoding($false)))
}
$originalPath = $env:PATH
$originalVpBin = $env:VP_BIN_DIR
$root = Join-Path ([System.IO.Path]::GetTempPath()) ("t3-vp-test-" + [guid]::NewGuid().ToString('N'))
$mockBin = Join-Path $root 'mock-tools'
$repoRoot = Join-Path $root 't3'
$InstallRoot = Join-Path $root 'installer-data'
New-Item -ItemType Directory -Path $mockBin, $repoRoot, $InstallRoot -Force | Out-Null
try {
    $vpMock = Join-Path $mockBin 'vp.cmd'
    Write-Utf8 $vpMock ("@echo off`r`nif ""%~1""==""--version"" (echo Mock Vite+ & exit /b 0)`r`nexit /b 0`r__n")
    $env:VP_BIN_DIR = $mockBin
    $env:PATH = "$mockBin;$mockBin;$env:PATH"
    Refresh-Path
    $first = $env:PATH
    Refresh-Path
    if ($first -cne $env:PATH) { throw 'PATH changed on a repeat refresh.' }
    if ((@($env:PATH -split ';' | Where-Object { $_ -ieq $mockBin })).Count -ne 1) {
        throw 'Mock directory was duplicated in PATH.'
    }

    Ensure-VpLifecycleCommand $repoRoot
    $shim = Join-Path $repoRoot 'node_modules\.bin\vp.cmd'
    $persistentShim = Join-Path $InstallRoot 'bin\vp.cmd'
    if (-not (Test-Path -LiteralPath $shim)) { throw 'Missing project lifecycle vp.cmd shim.' }
    if (-not (Test-Path -LiteralPath $persistentShim)) { throw 'Missing persistent lifecycle vp.cmd shim.' }
    $shimText = [System.IO.File]::ReadAllText($shim)
    if ($shimText -notlike '*REM Managed by T3 Direct MCP*' -or
        $shimText -notmatch 'vp\.(?:exe|cmd)') {
        throw 'Managed shim does not target a Vite+ executable.'
    }
    $originalShim = $shimText
    $persistentText = [System.IO.File]::ReadAllText($persistentShim)
    Ensure-VpLifecycleCommand $repoRoot
    if ([System.IO.File]::ReadAllText($shim) -cne $originalShim -or
        [System.IO.File]::ReadAllText($persistentShim) -cne $persistentText) {
        throw 'A repeat run unnecessarily rewrote the CMD shims.'
    }
    & cmd.exe /d /c 'vp --version >NUL 2>NUL'
    if ($LASTEXITCODE -ne 0) { throw 'cmd.exe could not invoke vp.' }
    Write-Host 'PASS: PATH is idempotent and vp is available to CMD lifecycle scripts.' -ForegroundColor Green
} finally {
    $env:PATH = $originalPath
    if ($null -eq $originalVpBin) { Remove-Item Env:VP_BIN_DIR -ErrorAction SilentlyContinue }
    else { $env:VP_BIN_DIR = $originalVpBin }
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
