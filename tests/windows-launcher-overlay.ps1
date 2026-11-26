#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$overlay = Split-Path $PSScriptRoot -Parent
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $overlay 'start.ps1'), [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw 'start.ps1 has syntax errors.' }
$names = @('Apply-Overlay', 'Insert-Once')
foreach ($definition in $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in $names }, $true)) {
    . ([ScriptBlock]::Create($definition.Extent.Text))
}
function Info([string]$Message) { Write-Host $Message }
function Fail([string]$Message) { throw $Message }
function Test-Tcp([int]$Port) { return $script:backendRunning }
function Write-Utf8([string]$Filename, [string]$Content) { [System.IO.File]::WriteAllText($Filename, $Content, (New-Object System.Text.UTF8Encoding($false))) }
$script:backendRunning = $false
$BackendPort = 13773
$WebPort = 5733
$root = Join-Path ([System.IO.Path]::GetTempPath()) ('t3-overlay-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path (Join-Path $root 'apps/server/src/mcp'), (Join-Path $root 'apps/web') -Force | Out-Null
try {
    $mcp = Join-Path $root 'apps/server/src/mcp/McpHttpServer.ts'
    $access = Join-Path $root 'apps/server/src/mcp/threadAccess.ts'
    Write-Utf8 $mcp @'
import * as McpToolAccess from "./McpToolAccess.ts";
// Preserve this unrelated customization.
const withToolAnalytics = function* (registration) {
  if (Option.isNone(analytics)) return yield* registration;
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, recordingServer));
};
export const layerProjectRegistration = toolkitRegistration(ProjectToolkit, ProjectHandlers.layer);
export const layerMcpTransport = McpServer.layerHttp({
  name: "T3 Code",
});
export const layerTools = Layer.mergeAll(
  layerProjectRegistration,
);
export const layer = layerTools.pipe(Layer.provideMerge(layerMcpTransport));
'@
    Write-Utf8 $access @'
export function assertLiveCaller({ caller, scope }: Caller) {
  if (caller === undefined) return Effect.void;
  return isLiveCallerShell(caller, scope.thread?.providerInstanceId)
    ? Effect.void
    : Effect.fail(notActive);
}
'@
    Write-Utf8 (Join-Path $root 'apps/web/vite.config.ts') 'return `http://127.0.0.1:${port}/`;'
    Apply-Overlay $root $overlay
    $first = [System.IO.File]::ReadAllText($mcp)
    if (-not $first.Contains('instructions: MCP_AGENT_HINT')) { throw 'Default MCP agent instructions missing.' }
    if (-not $first.Contains('registerAgentPrompt')) { throw 'Named MCP agent prompt missing.' }
    if (-not $first.Contains('DeveloperHandlers.layer).pipe(Layer.provide(layerDirectBridge))')) { throw 'File tools must receive direct workspace context.' }

    if ($first -notmatch 'Preserve this unrelated customization') { throw 'Unrelated source was lost.' }
    if (([regex]::Matches($first, '(?m)^\s*layerDirectToolkit,')).Count -ne 1) { throw 'Direct toolkit must be included exactly once.' }
    if (-not $first.Contains('registerDirectCall')) { throw 'Native response adapter missing.' }
    if (([regex]::Matches($first, 'withDirectNativeTools\(registration\)')).Count -ne 2) { throw 'Native registration must route both analytics paths.' }
    $firstAccess = [System.IO.File]::ReadAllText($access)
    if (-not $firstAccess.Contains('DirectCaller.allowsIdleCaller') -or -not $firstAccess.Contains('isLiveCallerShell')) { throw 'Caller integration must preserve provider liveness checks.' }
    $hashes = Get-ChildItem -LiteralPath $root -File -Recurse | ForEach-Object { (Get-FileHash -LiteralPath $_.FullName).Hash }
    $script:backendRunning = $true
    Apply-Overlay $root $overlay
    $after = Get-ChildItem -LiteralPath $root -File -Recurse | ForEach-Object { (Get-FileHash -LiteralPath $_.FullName).Hash }
    if (($hashes -join ',') -cne ($after -join ',')) { throw 'Repeated install must leave every file unchanged.' }
    if ([System.IO.File]::ReadAllText($access) -cne $firstAccess) { throw 'Repeated install changed authorization.' }
    $script:backendRunning = $false
    $modernRoot = Join-Path $root 'modern'
    New-Item -ItemType Directory -Path (Join-Path $modernRoot 'apps/server/src/mcp') -Force | Out-Null
    $modernMcp = Join-Path $modernRoot 'apps/server/src/mcp/McpHttpServer.ts'
    $modernSource = @'
import * as McpToolAccess from "./McpToolAccess.ts";
const withToolAnalytics = function* (registration) {
  if (Option.isNone(analytics)) return yield* registration;
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, recordingServer));
};
export const layerProjectRegistration = toolkitRegistration(ProjectToolkit, ProjectHandlers.layer);
export const layerMcpTransport = <RA, RE, RR>(registrations: Layer.Layer<RA, RE, RR>) =>
  McpServer.layerHttp({ name: "T3 Code", registrations });
export const layerTools = Layer.mergeAll(layerProjectRegistration);
export const layer = layerMcpTransport(
  Layer.mergeAll(layerTools, layerToolSearch, layerMilestoneEvents),
);
'@
    Write-Utf8 $modernMcp $modernSource
    Write-Utf8 (Join-Path $modernRoot 'apps/server/src/mcp/threadAccess.ts') @'
export function assertLiveCaller({ caller, scope }: Caller) {
  if (caller === undefined) return Effect.void;
  return isLiveCallerShell(caller, scope.thread?.providerInstanceId)
    ? Effect.void
    : Effect.fail(notActive);
}
'@
    Apply-Overlay $modernRoot $overlay
    $modernPatched = [System.IO.File]::ReadAllText($modernMcp)
    if ($modernPatched -notmatch 'Layer.mergeAll\(layerTools, layerToolSearch, layerMilestoneEvents\)\.pipe\(Layer.provide\(layerDirectBridge\)\)') { throw 'Registration-scoped transport lost its direct bridge.' }
    $script:backendRunning = $true
    Apply-Overlay $modernRoot $overlay
    if ([System.IO.File]::ReadAllText($modernMcp) -cne $modernPatched) { throw 'Modern install is not idempotent.' }
    $script:backendRunning = $false
    $unknownRoot = Join-Path $root 'unknown'
    New-Item -ItemType Directory -Path (Join-Path $unknownRoot 'apps/server/src/mcp') -Force | Out-Null
    $unknownMcp = Join-Path $unknownRoot 'apps/server/src/mcp/McpHttpServer.ts'
    Write-Utf8 $unknownMcp $modernSource.Replace('export const layer = layerMcpTransport(', 'export const layer = futureTransport(')
    Write-Utf8 (Join-Path $unknownRoot 'apps/server/src/mcp/threadAccess.ts') 'unchanged access check'
    $beforeFailure = [System.IO.File]::ReadAllText($unknownMcp)
    $rejected = $false
    try { Apply-Overlay $unknownRoot $overlay } catch { $rejected = $true }
    if (-not $rejected) { throw 'Unrecognized transport must be refused.' }
    if ([System.IO.File]::ReadAllText($unknownMcp) -cne $beforeFailure) { throw 'Failed preflight modified upstream source.' }
    if (Test-Path -LiteralPath (Join-Path $unknownRoot 'apps/server/src/mcp/toolkits/developer')) { throw 'Failed preflight left a partial install.' }
    Write-Host 'PASS: legacy and registration-scoped installs are idempotent; incompatible layouts leave source untouched.' -ForegroundColor Green
} finally {
    $resolved = [System.IO.Path]::GetFullPath($root)
    $tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
    if (-not $resolved.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Test cleanup escaped the temporary directory.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction SilentlyContinue
}
