#requires -Version 5.1
# Offline regression checks: avoid HTTP calls or starting T3/ngrok.
$ErrorActionPreference = 'Stop'
$source = Join-Path (Split-Path $PSScriptRoot -Parent) 'start.ps1'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
    $source, [ref]$tokens, [ref]$parseErrors
)
if ($parseErrors.Count -gt 0) { throw 'start.ps1 contains syntax errors.' }
foreach ($name in @('Convert-OAuthMetadataResponse', 'Get-PublicOAuthJson', 'Assert-PublicOAuthMetadata')) {
    $definitions = @($ast.FindAll({
        param($node)
        $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
            $node.Name -eq $name
    }, $true))
    if ($definitions.Count -ne 1) { throw "Expected one $name function." }
    . ([ScriptBlock]::Create($definitions[0].Extent.Text))
}
function Fail([string]$Message) { throw $Message }
$origin = 'https://example.ngrok-free.dev'
$script:FixtureMode = 'valid'
$script:BypassUsed = $false
function Invoke-WebRequest {
    [CmdletBinding()]
    param(
        [string]$Uri,
        [switch]$UseBasicParsing,
        [int]$TimeoutSec,
        [hashtable]$Headers
    )
    $skip = $Headers.ContainsKey('ngrok-skip-browser-warning')
    if ($skip) { $script:BypassUsed = $true }
    if ($script:FixtureMode -eq 'html' -or
        ($script:FixtureMode -eq 'bypass' -and -not $skip)) {
        return [pscustomobject]@{
            Headers = @{ 'Content-Type' = 'text/html; charset=utf-8' }
            Content = '<html><title>ngrok browser warning</title></html>'
        }
    }
    if ($Uri -like '*/oauth-protected-resource/mcp') {
        $value = if ($script:FixtureMode -eq 'missingResource') {
            '{"unexpected":"value"}'
        } else {
            '{"resource":"https://example.ngrok-free.dev/mcp","authorization_servers":["https://example.ngrok-free.dev"]}'
        }
    } elseif ($Uri -like '*/oauth-authorization-server') {
        $value = if ($script:FixtureMode -eq 'badIssuer') {
            '{"issuer":"http://127.0.0.1:13773","authorization_endpoint":"https://example.ngrok-free.dev/oauth/mcp/authorize","token_endpoint":"https://example.ngrok-free.dev/oauth/mcp/token"}'
        } else {
            '{"issuer":"https://example.ngrok-free.dev","authorization_endpoint":"https://example.ngrok-free.dev/oauth/mcp/authorize","token_endpoint":"https://example.ngrok-free.dev/oauth/mcp/token"}'
        }
    } else { throw "Unexpected fixture URL: $Uri" }
    return [pscustomobject]@{
        Headers = @{ 'Content-Type' = 'application/json; charset=utf-8' }
        Content = $value
    }
}

if (-not (Assert-PublicOAuthMetadata -PublicOrigin $origin)) {
    throw 'Valid metadata was rejected.'
}
if ($script:BypassUsed) { throw 'Valid metadata should not require ngrok bypass.' }

$script:FixtureMode = 'html'
try {
    [void](Assert-PublicOAuthMetadata -PublicOrigin $origin)
    throw 'Expected HTML response to be rejected.'
} catch {
    if ($_.Exception.Message -notlike '*Content-Type*ngrok*') { throw }
}

$script:FixtureMode = 'missingResource'
try {
    [void](Assert-PublicOAuthMetadata -PublicOrigin $origin)
    throw 'Missing resource property should be rejected.'
} catch {
    if ($_.Exception.Message -notlike "*without 'resource'*") { throw }
}

$script:FixtureMode = 'badIssuer'
try {
    [void](Assert-PublicOAuthMetadata -PublicOrigin $origin)
    throw 'Wrong issuer should be rejected.'
} catch {
    if ($_.Exception.Message -notlike '*issuer*expected*') { throw }
}

$script:FixtureMode = 'bypass'
try {
    [void](Assert-PublicOAuthMetadata -PublicOrigin $origin)
    throw 'Normal request should not pass ngrok warning page.'
} catch {
    if ($_.Exception.Message -notlike '*Content-Type*ngrok*') { throw }
}
if (-not (Assert-PublicOAuthMetadata -PublicOrigin $origin -SkipNgrokWarning $true)) {
    throw 'Bypass request should return valid metadata.'
}
if (-not $script:BypassUsed) { throw 'Bypass header was not supplied.' }
Write-Host 'PASS: JSON schema, HTML warning, missing resource, issuer mismatch and ngrok bypass diagnostics.' -ForegroundColor Green
