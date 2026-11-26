#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path (Split-Path $PSScriptRoot -Parent) 'start.ps1'), [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'Launcher syntax is invalid.' }
$definition = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Wait-Http' }, $true)
. ([ScriptBlock]::Create($definition.Extent.Text))

# Advance a fake clock at each retry; no processes, network requests or real waits.
$script:elapsed = 0
$script:readyAt = 95
function Get-Date { return [datetime]::new(2026, 11, 25).AddSeconds($script:elapsed) }
function Start-Sleep([int]$Milliseconds) { $script:elapsed++ }
function Test-HttpOk([string]$Url) { return $script:elapsed -ge $script:readyAt }

if (-not (Wait-Http 'http://fixture.test/backend')) { throw 'A 95-second cold start must not time out.' }
if ($script:elapsed -ne 95) { throw 'The launcher must stop waiting as soon as readiness succeeds.' }
$script:elapsed = 0
$script:readyAt = 0
if (-not (Wait-Http 'http://fixture.test/backend') -or $script:elapsed -ne 0) { throw 'An already-ready service must return immediately.' }
$script:elapsed = 0
$script:readyAt = 1000
if (Wait-Http 'http://fixture.test/backend') { throw 'A failed service must time out.' }
if ($script:elapsed -ne 300) { throw 'The default readiness budget must be five minutes.' }
$script:elapsed = 0
if (Wait-Http 'http://fixture.test/backend' 30) { throw 'Explicit timeout must be respected.' }
if ($script:elapsed -ne 30) { throw 'Explicit timeout was ignored.' }
Write-Host 'PASS: cold starts, immediate readiness, bounded waits and custom timeouts.'
