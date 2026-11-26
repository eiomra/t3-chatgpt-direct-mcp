#requires -Version 5.1
# Smoke-test only the environment-sync function, without starting T3/ngrok.
$ErrorActionPreference = 'Stop'
$source = Join-Path (Split-Path $PSScriptRoot -Parent) 'start.ps1'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
    $source, [ref]$tokens, [ref]$parseErrors
)
if ($parseErrors.Count -gt 0) { throw "start.ps1 contains PowerShell syntax errors." }
$definitions = @($ast.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
        $node.Name -eq 'Sync-McpServerEnvironment'
}, $true))
if ($definitions.Count -ne 1) { throw 'Expected one Sync-McpServerEnvironment function.' }
. ([ScriptBlock]::Create($definitions[0].Extent.Text))
function Info([string]$Message) { Write-Host $Message }
function Fail([string]$Message) { throw $Message }
function Test-Tcp([int]$Port) { return $false }
function Write-Utf8([string]$Filename, [string]$Content) {
    [System.IO.File]::WriteAllText($Filename, $Content, (New-Object System.Text.UTF8Encoding($false)))
}
$BackendPort = 13773
$root = Join-Path ([System.IO.Path]::GetTempPath()) ("t3-env-test-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root -Force | Out-Null
try {
    $envFile = Join-Path $root '.env.local'
    # The updater preserves unrelated settings and adopts old MCP lines.
    Write-Utf8 $envFile ("KEEP_ME=some-value`r`nT3_DIRECT_MCP_ENABLE_WRITE=0`r`n")
    Sync-McpServerEnvironment $root $true $true $true $true
    $first = [System.IO.File]::ReadAllText($envFile)
    if ($first -notmatch '(?m)^KEEP_ME=some-value\r?$') { throw 'Unrelated env setting was lost.' }
    if ($first -notmatch '(?m)^T3_DIRECT_MCP_ENABLE_WRITE=1\r?$' -or
        $first -notmatch '(?m)^T3_DIRECT_MCP_ENABLE_EXEC=1\r?$') {
        throw 'Enabled MCP flags are missing.'
    }
    if (([regex]::Matches($first, '(?m)^T3_DIRECT_MCP_ENABLE_WRITE=')).Count -ne 1) {
        throw 'Duplicate write setting found.'
    }
    if ($first -notmatch '(?m)^T3_DIRECT_MCP_ENABLE_AGENT_TOOLS=1\r?$' -or
        $first -notmatch '(?m)^T3_DIRECT_MCP_ENABLE_SHELL=1\r?$') { throw 'Direct tool flags were not persisted.' }
    Sync-McpServerEnvironment $root $true $true $true $true
    $second = [System.IO.File]::ReadAllText($envFile)
    if ($first -cne $second) { throw 'Repeated run must not modify .env.local.' }

    Sync-McpServerEnvironment $root $false $false
    $third = [System.IO.File]::ReadAllText($envFile)
    if ($third -notmatch '(?m)^T3_DIRECT_MCP_ENABLE_WRITE=0\r?$' -or
        $third -notmatch '(?m)^T3_DIRECT_MCP_ENABLE_EXEC=0\r?$') {
        throw 'Disabled MCP flags are missing.'
    }
    if (-not (Test-Path -LiteralPath "$envFile.before-direct-mcp.bak")) {
        throw 'Existing environment file was not backed up.'
    }
    if ($third -notmatch '(?m)^T3_DIRECT_MCP_ENABLE_AGENT_TOOLS=0\r?$' -or
        $third -notmatch '(?m)^T3_DIRECT_MCP_ENABLE_SHELL=0\r?$') { throw 'Direct tools must default off when omitted.' }
    Write-Host 'PASS: environment sync preserves unrelated values, persists flags, and is idempotent.' -ForegroundColor Green
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
