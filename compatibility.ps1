#requires -Version 5.1
# Builds the complete patch before writing so unsupported upstream layouts leave no partial install.
function Get-T3OverlayPlan([string]$ServerRoot, [string]$PatchRoot) {
    $toolkit = Join-Path $PatchRoot 'overlay\apps\server\src\mcp\toolkits\developer'
    $mcpPath = Join-Path $ServerRoot 'apps\server\src\mcp\McpHttpServer.ts'
    foreach ($required in @($mcpPath, (Join-Path $toolkit 'direct-registration.txt'), (Join-Path $ServerRoot 'apps\server\src\mcp\threadAccess.ts'))) {
        if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { Fail "Unsupported T3 layout: missing $required. No files were changed." }
    }
    $s = [System.IO.File]::ReadAllText($mcpPath)
    $factory = $s -match 'export\s+const\s+layerMcpTransport\s*=\s*<'
    if ($s -notmatch 'export\s+const\s+layerTools\s*=\s*Layer\.mergeAll\s*\(' -or $s -notmatch 'export\s+const\s+layerProjectRegistration\s*=') {
        Fail 'Unsupported T3 MCP registration layout. Update the overlay adapter for this revision; no files were changed.'
    }
    $imports = @(
        'import { DirectToolkit, DirectCallTool, DirectCallInput } from "./toolkits/developer/directTools.ts";',
        'import * as DirectHandlers from "./toolkits/developer/directHandlers.ts";',
        'import * as DirectBridge from "./toolkits/developer/DirectBridge.ts";',
        'import * as DirectRuntime from "./toolkits/developer/DirectRuntime.ts";',
        'import * as DirectToolRegistry from "./toolkits/developer/DirectToolRegistry.ts";',
        'import { nativeCallerField } from "./toolkits/developer/directPolicy.ts";',
        'import { AGENT_INSTRUCTIONS, MCP_AGENT_HINT } from "./toolkits/developer/agent.ts";',
        'import { DeveloperToolkit } from "./toolkits/developer/tools.ts";',
        'import * as DeveloperHandlers from "./toolkits/developer/handlers.ts";'
    )
    foreach ($line in $imports) {
        $module = [regex]::Match($line, 'from "([^"]+)"').Groups[1].Value
        if ($s -notmatch ('from\s+["'']' + [regex]::Escape($module) + '["'']')) { $s = $line + "`n" + $s }
    }
    $snippet = [System.IO.File]::ReadAllText((Join-Path $toolkit 'direct-registration.txt')).TrimEnd()
    $block = '(?ms)^// >>> T3 Direct MCP bridge registration >>>.*?^// <<< T3 Direct MCP bridge registration <<<[^\r\n]*'
    if ($s.Contains('// >>> T3 Direct MCP bridge registration >>>')) {
        if (-not [regex]::IsMatch($s, $block)) { Fail 'Incomplete overlay registration markers. No files were changed.' }
        $s = [regex]::Replace($s, $block, [System.Text.RegularExpressions.MatchEvaluator]{ param($match) $snippet })
    } elseif ($s.Contains('const registerDirectCall = ')) {
        $old = '(?ms)^const registerDirectCall = .*?^\)\.pipe\(Layer\.provide\(DirectBridge\.layer\), Layer\.provide\(DirectRuntime\.layer\)\);'
        if (-not [regex]::IsMatch($s, $old)) { Fail 'Unrecognized old direct-bridge patch. No files were changed.' }
        $s = [regex]::Replace($s, $old, [System.Text.RegularExpressions.MatchEvaluator]{ param($match) $snippet })
    } else {
        $anchor = [regex]::Match($s, '(?m)^export\s+const\s+layerProjectRegistration\s*=')
        $s = $s.Insert($anchor.Index, $snippet + "`n`n")
    }
    if ($s -notmatch 'const\s+layerDeveloperToolkit\s*=') {
        $anchor = [regex]::Match($s, '(?m)^export\s+const\s+layerProjectRegistration\s*=')
        $s = $s.Insert($anchor.Index, 'const layerDeveloperToolkit = toolkitRegistration(DeveloperToolkit, DeveloperHandlers.layer).pipe(Layer.provide(layerDirectBridge));' + "`n`n")
    } else {
        $pattern = '(?s)(const\s+layerDeveloperToolkit\s*=\s*toolkitRegistration\(\s*DeveloperToolkit,\s*DeveloperHandlers\.layer,?\s*\))(?!\.pipe)\s*;'
        $s = [regex]::Replace($s, $pattern, '$1.pipe(Layer.provide(layerDirectBridge));')
    }
    foreach ($layer in @('layerDirectToolkit','layerDeveloperToolkit')) {
        if ($s -notmatch ('(?m)^\s*' + $layer + '\s*,')) {
            $anchor = [regex]::Match($s, 'export\s+const\s+layerTools\s*=\s*Layer\.mergeAll\s*\(')
            $s = $s.Insert($anchor.Index + $anchor.Length, "`n  $layer,")
        }
    }
    # Preserve all upstream analytics and result-capture wrappers around the native call.
    if ($s -notmatch 'if\s*\(Option\.isNone\(analytics\)\)\s*return\s+yield\*\s+withDirectNativeTools\(registration\)') {
        $pattern = 'if\s*\(Option\.isNone\(analytics\)\)\s*return\s+yield\*\s+registration\s*;'
        if (-not [regex]::IsMatch($s,$pattern)) { Fail 'Unsupported native-tool analytics entry point. No files were changed.' }
        $s = [regex]::Replace($s,$pattern,'if (Option.isNone(analytics)) return yield* withDirectNativeTools(registration);')
    }
    if ($s -notmatch 'return\s+yield\*\s+withDirectNativeTools\(registration\)\.pipe\(Effect\.provideService\(McpServer\.McpServer,\s*recordingServer\)\)') {
        $pattern = 'return\s+yield\*\s+registration\.pipe\(Effect\.provideService\(McpServer\.McpServer,\s*recordingServer\)\)\s*;'
        if (-not [regex]::IsMatch($s,$pattern)) { Fail 'Unsupported native-tool analytics exit point. No files were changed.' }
        $s = [regex]::Replace($s,$pattern,'return yield* withDirectNativeTools(registration).pipe(Effect.provideService(McpServer.McpServer, recordingServer));')
    }
    if ($s -notmatch 'instructions\s*:\s*MCP_AGENT_HINT') {
        $anchor = [regex]::Match($s,'McpServer\.layerHttp\s*\(\s*\{')
        if (-not $anchor.Success) { Fail 'Unsupported MCP HTTP transport. No files were changed.' }
        $s = $s.Insert($anchor.Index + $anchor.Length,"`n    instructions: MCP_AGENT_HINT,")
    }
    if ($factory) {
        $pattern = '(?s)(export\s+const\s+layer\s*=\s*layerMcpTransport\(\s*Layer\.mergeAll\([^;]+?\))(?=\s*,?\s*\)\s*;)'
        $alreadyWrapped = $s -match '(?s)export\s+const\s+layer\s*=\s*layerMcpTransport\([^;]+Layer\.provide\(layerDirectBridge\)'
        if (-not $alreadyWrapped) {
            if (-not [regex]::IsMatch($s,$pattern)) { Fail 'Unsupported registration-scoped MCP transport. No files were changed.' }
            $s = [regex]::Replace($s,$pattern,'$1.pipe(Layer.provide(layerDirectBridge))')
        }
    } else {
        $pattern = 'export\s+const\s+layer\s*=\s*layerTools\.pipe\(Layer\.provideMerge\(layerMcpTransport\)\)\s*;'
        if ([regex]::IsMatch($s,$pattern)) {
            $s = [regex]::Replace($s,$pattern,'export const layer = layerTools.pipe(Layer.provide(layerDirectBridge), Layer.provideMerge(layerMcpTransport));')
        } elseif ($s -notmatch '(?s)export\s+const\s+layer\s*=\s*layerTools\.pipe\(Layer\.provide\(layerDirectBridge\)') {
            Fail 'Unsupported legacy MCP transport. No files were changed.'
        }
    }
    $changes = New-Object 'System.Collections.Generic.List[object]'
    $changes.Add([pscustomobject]@{Path=$mcpPath;Content=$s})
    $accessPath = Join-Path $ServerRoot 'apps\server\src\mcp\threadAccess.ts'
    $access = [System.IO.File]::ReadAllText($accessPath)
    if (-not $access.Contains('DirectCaller.allowsIdleCaller')) {
        $pattern = '(?s)(export\s+function\s+assertLiveCaller\(\{\s*caller,\s*scope\s*\}:\s*Caller\)\s*\{\s*if\s*\(caller\s*===\s*undefined\)\s*return\s+Effect\.void;\s*)return\s+(isLiveCallerShell\(caller,\s*scope\.thread\?\.providerInstanceId\).*?);\s*\n\}'
        $match = [regex]::Match($access,$pattern)
        if (-not $match.Success) { Fail 'Unsupported provider liveness check. No files were changed.' }
        $replacement = $match.Groups[1].Value + 'return DirectCaller.allowsIdleCaller(caller, scope).pipe(Effect.flatMap((allowed) => allowed ? Effect.void : (' + $match.Groups[2].Value + ')));' + "`n}"
        $access = $access.Remove($match.Index,$match.Length).Insert($match.Index,$replacement)
        $access = 'import * as DirectCaller from "./toolkits/developer/DirectCaller.ts";' + "`n" + $access
    }
    $changes.Add([pscustomobject]@{Path=$accessPath;Content=$access})
    $budgetPath = Join-Path $ServerRoot 'apps\server\src\provider\AgentContextBudget.test.ts'
    if (Test-Path -LiteralPath $budgetPath) {
        $budget = [System.IO.File]::ReadAllText($budgetPath)
        if (-not $budget.Contains('Layer.mock(DirectMcpTerminal.TerminalManager)')) {
            $anchor = [regex]::Match($budget,'Layer\.mock\(ThreadLaunchService\)\(\{\}\),')
            if (-not $anchor.Success) { Fail 'Unsupported MCP registration test fixture. No files were changed.' }
            $budget = $budget.Insert($anchor.Index,'Layer.mock(DirectMcpTerminal.TerminalManager)({}),' + "`n  ")
            $budget = 'import * as DirectMcpTerminal from "../terminal/Manager.ts";' + "`n" + $budget
        }
        # Overlay tools have their own surface; retain the upstream provider-tool budget.
        $budget = $budget.Replace('mcp.tools.map(({ tool }) => ({', 'mcp.tools.filter(({ tool }) => !tool.name.startsWith("dev_")).map(({ tool }) => ({')
        $changes.Add([pscustomobject]@{Path=$budgetPath;Content=$budget})
    }
    $vitePath = Join-Path $ServerRoot 'apps\web\vite.config.ts'
    if (Test-Path -LiteralPath $vitePath) {
        $vite = [System.IO.File]::ReadAllText($vitePath)
        $vite = $vite.Replace('return `http://localhost:${port}/`;','return `http://127.0.0.1:${port}/`;')
        $changes.Add([pscustomobject]@{Path=$vitePath;Content=$vite})
    }
    foreach ($entry in Get-ChildItem -LiteralPath $toolkit -File -Recurse) {
        $relative = $entry.FullName.Substring($toolkit.Length).TrimStart([char]'\',[char]'/')
        $content = [System.IO.File]::ReadAllText($entry.FullName)
        if ($factory -and $relative -eq 'workspace.ts') {
            $content = $content.Replace('export class WorkspaceError extends Error {', '// @effect-diagnostics-next-line extendsNativeError:off -- Framework-neutral Node helpers throw at the Promise boundary.' + "`n" + 'export class WorkspaceError extends Error {')
        }
        if ($factory -and $relative -eq 'DirectBridge.test.ts') {
            $content = 'import * as NodeCrypto from "@effect/platform-node/NodeCrypto";' + "`n" + $content
            $content = $content.Replace('Layer.provideMerge(McpServer.McpServer.layer)', 'Layer.provideMerge(McpHttpServer.layerInProcessMcpServer)')
            $content = $content.Replace('Layer.provide(NodeServices.layer)', 'Layer.provide(NodeServices.layer), Layer.provide(NodeCrypto.layer)')
            foreach ($toolkitName in @('Feedback', 'Issues', 'Theme', 'Workflow', 'Message')) {
                $folder = $toolkitName.Substring(0,1).ToLowerInvariant() + $toolkitName.Substring(1)
                if (Test-Path -LiteralPath (Join-Path $ServerRoot "apps/server/src/mcp/toolkits/$folder/tools.ts")) {
                    $content = 'import { ' + $toolkitName + 'Toolkit } from "../' + $folder + '/tools.ts";' + "`n" + $content
                    $content = $content.Replace('for (const toolkit of [', 'for (const toolkit of [' + "`n      " + $toolkitName + 'Toolkit,')
                }
            }
        }
        $changes.Add([pscustomobject]@{Path=(Join-Path (Join-Path $ServerRoot 'apps\server\src\mcp\toolkits\developer') $relative);Content=$content})
    }
    return @($changes | Where-Object { -not (Test-Path -LiteralPath $_.Path) -or [System.IO.File]::ReadAllText($_.Path) -cne $_.Content })
}

function Install-T3Overlay([string]$ServerRoot,[string]$PatchRoot) {
    $changes = @(Get-T3OverlayPlan $ServerRoot $PatchRoot)
    if ($changes.Count -eq 0) { Info 'Overlay is unchanged; no files rewritten.'; return }
    if ((Test-Tcp $BackendPort) -or (@($changes | Where-Object { $_.Path -like '*apps\web\*' }).Count -gt 0 -and (Test-Tcp $WebPort))) {
        Fail 'Stop the T3 backend (and web frontend if its proxy changed) before applying this overlay. No files were changed.'
    }
    $saved = New-Object 'System.Collections.Generic.List[object]'
    try {
        foreach ($change in $changes) {
            $existed = Test-Path -LiteralPath $change.Path
            $bytes = if ($existed) { [System.IO.File]::ReadAllBytes($change.Path) } else { $null }
            $saved.Add([pscustomobject]@{Path=$change.Path;Existed=$existed;Bytes=$bytes})
            if ($existed -and $change.Path -notlike '*\toolkits\developer\*' -and -not (Test-Path -LiteralPath ($change.Path + '.before-direct-mcp.bak'))) {
                Copy-Item -LiteralPath $change.Path -Destination ($change.Path + '.before-direct-mcp.bak')
            }
            $parent = Split-Path -Parent $change.Path
            if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
            Write-Utf8 $change.Path $change.Content
        }
    } catch {
        foreach ($original in $saved) {
            if ($original.Existed) { [System.IO.File]::WriteAllBytes($original.Path,$original.Bytes) }
            else { Remove-Item -LiteralPath $original.Path -Force -ErrorAction SilentlyContinue }
        }
        throw
    }
    Info "Applied $($changes.Count) overlay files after compatibility preflight."
}
