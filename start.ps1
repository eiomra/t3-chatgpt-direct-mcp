#requires -Version 5.1
<#
.SYNOPSIS
  One-file, repeatable Windows bootstrap and launcher for the T3 Code direct-MCP overlay.
.DESCRIPTION
  First run: installs missing prerequisites, clones T3 + the overlay, patches T3,
  installs dependencies and typechecks. Later runs: reuse the installation and
  start backend, ngrok (optional), and web proxy in separate PowerShell windows.
  Run from this repository. Use bootstrap.ps1 for a fresh installation.
  Review this file and the third-party installers before using it on business systems.
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start.ps1
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 -T3Path 'C:\path\to\t3code' -OverlayPath 'C:\path\to\t3-mcp-overlay'
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 -EnableWrite
#>
[CmdletBinding()]
param(
    [ValidateSet('ngrok', 'none')][string]$Tunnel = 'ngrok',
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'T3DirectMCP'),
    [string]$T3Path = '',
    [string]$OverlayPath = '',
    [switch]$EnableWrite,
    [switch]$EnableScripts,
    [switch]$ReadOnly,
    [switch]$SkipDependencyInstall,
    [ValidateSet('main', 'server', 'web', 'ngrok')][string]$Component = 'main'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$T3Remote = 'https://github.com/pingdotgg/t3code.git'
$OverlayRemote = 'https://github.com/eiomra/t3-chatgpt-direct-mcp.git'
$BackendPort = 13773
$WebPort = 5733

function Info([string]$Message) { Write-Host "[T3 Direct MCP] $Message" -ForegroundColor Cyan }
function Fail([string]$Message) { throw "[T3 Direct MCP] $Message" }
function Refresh-Path {
    $env:PATH = [Environment]::GetEnvironmentVariable('PATH', 'Machine') + ';' +
      [Environment]::GetEnvironmentVariable('PATH', 'User') + ';' + $env:PATH
    foreach ($entry in @(
        (Join-Path $env:LOCALAPPDATA 'vite-plus\bin'),
        (Join-Path $env:USERPROFILE '.local\bin'),
        'C:\Program Files\Git\cmd',
        'C:\Program Files\nodejs'
    )) {
        if ((Test-Path $entry) -and (($env:PATH -split ';') -notcontains $entry)) {
            $env:PATH = "$entry;$env:PATH"
        }
    }
}
function Require-Command([string]$Name, [string]$Package, [string]$Source) {
    Refresh-Path
    if (Get-Command $Name -ErrorAction SilentlyContinue) { return }
    if ($SkipDependencyInstall) { Fail "Missing '$Name'. Install it before re-running." }
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        Fail "Missing '$Name' and winget is unavailable. Install it from $Source, reopen PowerShell, and rerun."
    }
    Info "Installing '$Name' using Windows Package Manager ($Package)."
    if ($Package -eq 'ngrok') {
        & winget install ngrok -s msstore --accept-package-agreements --accept-source-agreements
    } else {
        & winget install --id $Package -e --source winget --accept-package-agreements --accept-source-agreements
    }
    if ($LASTEXITCODE -ne 0) { Fail "winget failed to install '$Name' (exit $LASTEXITCODE)." }
    Refresh-Path
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        Fail "'$Name' was installed but cannot be found on PATH yet. Open a NEW PowerShell and rerun this file."
    }
}
function Ensure-Prerequisites {
    Require-Command 'git' 'Git.Git' 'https://git-scm.com/install/windows'
    Refresh-Path
    if (-not (Get-Command 'vp' -ErrorAction SilentlyContinue)) {
        if ($SkipDependencyInstall) { Fail 'Missing vp (Vite+). Install it from https://viteplus.dev/guide/.' }
        Info 'Installing Vite+ with the official Windows installer script from https://vite.plus/ps1.'
        Info 'This executes a third-party installer downloaded over HTTPS. Inspect the source if your business requires approval.'
        $installer = Invoke-RestMethod -Uri 'https://vite.plus/ps1' -TimeoutSec 60
        Invoke-Expression $installer
        Refresh-Path
        if (-not (Get-Command 'vp' -ErrorAction SilentlyContinue)) {
            Fail 'Vite+ installation completed but vp is not on PATH. Open a new PowerShell and rerun.'
        }
    }
    if ($Tunnel -eq 'ngrok') {
        Require-Command 'ngrok' 'ngrok' 'https://ngrok.com/download/windows'
    }
}
function Ensure-Checkout([string]$Directory, [string]$Remote, [string]$Label) {
    if (Test-Path (Join-Path $Directory '.git')) {
        Info "Reusing $Label at $Directory"
        return
    }
    if (Test-Path $Directory) { Fail "$Directory already exists but is not a Git checkout. Choose another -InstallRoot." }
    Info "Cloning $Label. This may ask for Git credentials."
    & git clone -- "$Remote" "$Directory"
    if ($LASTEXITCODE -ne 0) {
        if ($Label -eq 'direct-MCP overlay') {
            Fail "Overlay clone failed. The repository is private: you need GitHub access, or its owner must publish an installable release. No access token is stored by this script."
        }
        Fail "$Label clone failed."
    }
}
function Write-Utf8([string]$Filename, [string]$Content) {
    [System.IO.File]::WriteAllText($Filename, $Content, (New-Object System.Text.UTF8Encoding($false)))
}
function Insert-Once([string]$Content, [string]$Marker, [string]$Anchor, [string]$Insertion) {
    if ($Content.Contains($Marker)) { return $Content }
    if (-not $Content.Contains($Anchor)) { Fail "Upstream T3 has changed: patch anchor not found: $Anchor" }
    return $Content.Replace($Anchor, "$Insertion$Anchor")
}
function Apply-Overlay([string]$ServerRoot, [string]$PatchRoot) {
    $source = Join-Path $PatchRoot 'overlay\apps\server\src\mcp\toolkits\developer'
    $dest = Join-Path $ServerRoot 'apps\server\src\mcp\toolkits\developer'
    if (-not (Test-Path (Join-Path $source 'tools.ts'))) { Fail "Overlay toolkit not found: $source" }
    # Only this dedicated toolkit directory is installer-managed.
    if (-not (Test-Path $dest)) { New-Item -ItemType Directory -Path $dest -Force | Out-Null }
    Copy-Item (Join-Path $source '*') -Destination $dest -Recurse -Force
    Info 'Synchronized developer MCP toolkit from the overlay.'

    $mcpFile = Join-Path $ServerRoot 'apps\server\src\mcp\McpHttpServer.ts'
    if (-not (Test-Path $mcpFile)) { Fail "Missing T3 MCP registration file: $mcpFile" }
    $s = [System.IO.File]::ReadAllText($mcpFile)
    $original = $s
    $s = Insert-Once $s 'import { DeveloperToolkit }' 'import * as McpToolAccess from "./McpToolAccess.ts";' (
        'import { DeveloperToolkit } from "./toolkits/developer/tools.ts";' + "`n" +
        'import * as DeveloperHandlers from "./toolkits/developer/handlers.ts";' + "`n"
    )
    $s = Insert-Once $s 'const layerDeveloperToolkit = toolkitRegistration(' 'export const layerProjectRegistration = toolkitRegistration(' (
        'const layerDeveloperToolkit = toolkitRegistration(DeveloperToolkit, DeveloperHandlers.layer);' + "`n`n"
    )
    if ($s -notmatch '(?m)^\s*layerDeveloperToolkit,\s*
    if ($s -ne $original) {
        if (-not (Test-Path "$mcpFile.before-direct-mcp.bak")) {
            Copy-Item $mcpFile "$mcpFile.before-direct-mcp.bak"
        }
        Write-Utf8 $mcpFile $s
        Info 'Patched MCP toolkit registration.'
    }

    $viteFile = Join-Path $ServerRoot 'apps\web\vite.config.ts'
    $vite = [System.IO.File]::ReadAllText($viteFile)
    $old = 'return `http://localhost:${port}/`;'
    $new = 'return `http://127.0.0.1:${port}/`;'
    if ($vite.Contains($old)) {
        if (-not (Test-Path "$viteFile.before-direct-mcp.bak")) {
            Copy-Item $viteFile "$viteFile.before-direct-mcp.bak"
        }
        Write-Utf8 $viteFile ($vite.Replace($old, $new))
        Info 'Pinned Vite backend proxy to IPv4 (127.0.0.1).'
    } elseif (-not $vite.Contains($new)) {
        Fail 'Upstream Vite proxy target changed: inspect apps/web/vite.config.ts before continuing.'
    }
}
function Test-Tcp([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne(500, $false)) { return $false }
        $client.EndConnect($async)
        return $true
    } catch { return $false }
    finally { $client.Close() }
}
function Test-HttpOk([string]$Url) {
    try {
        $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 4
        return ($response.StatusCode -eq 200)
    } catch { return $false }
}
function Wait-Http([string]$Url, [int]$Seconds = 45) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-HttpOk $Url) { return $true }
        Start-Sleep -Milliseconds 800
    }
    return $false
}
function Read-Settings {
    $file = Join-Path $InstallRoot 'settings.json'
    if (-not (Test-Path $file)) { Fail "Missing $file. Run the launcher without -Component first." }
    return (Get-Content $file -Raw | ConvertFrom-Json)
}
function Run-Component([string]$Name) {
    $settings = Read-Settings
    $env:NODE_OPTIONS = '--dns-result-order=ipv4first'
    $env:T3CODE_PORT_OFFSET = '0'
    $env:T3CODE_PORT = [string]$BackendPort
    $env:T3CODE_NO_BROWSER = '1'
    $env:T3_DIRECT_MCP_ENABLE_WRITE = if ($settings.enableWrite) { '1' } else { '0' }
    $env:T3_DIRECT_MCP_ENABLE_EXEC = if ($settings.enableScripts) { '1' } else { '0' }
    $env:T3CODE_DEV_ALLOWED_HOSTS = [string]$settings.ngrokHost
    Refresh-Path
    if ($Name -eq 'ngrok') {
        Info 'Starting ngrok on local Vite port 5733. Leave this window open.'
        & ngrok http 5733
    } else {
        Set-Location ([string]$settings.t3Path)
        Info "Starting $Name. Leave this window open. Ctrl+C stops it."
        if ($Name -eq 'server') { & vp run dev:server }
        elseif ($Name -eq 'web') { & vp run dev:web }
    }
    return
}
function Start-Window([string]$Name) {
    $powershellExe = Join-Path $PSHOME 'powershell.exe'
    if (-not (Test-Path $powershellExe)) { $powershellExe = 'powershell.exe' }
    $args = @(
        '-NoProfile', '-NoExit', '-ExecutionPolicy', 'Bypass', '-File',
        ('"' + $PSCommandPath + '"'), '-InstallRoot', ('"' + $InstallRoot + '"'),
        '-Component', $Name
    )
    Info "Opening dedicated $Name window."
    Start-Process -FilePath $powershellExe -ArgumentList $args | Out-Null
}
function Get-NgrokUrl {
    try {
        $tunnels = @( (Invoke-RestMethod -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 3).tunnels )
        foreach ($entry in $tunnels) {
            if ($entry.public_url -notlike 'https://*') { continue }
            $addr = [string]$entry.config.addr
            if ($addr -match '(^|:)5733/?$') { return [string]$entry.public_url }
        }
    } catch { }
    return $null
}
function Wait-Ngrok([int]$Seconds = 35) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        $result = Get-NgrokUrl
        if ($result) { return $result }
        Start-Sleep -Milliseconds 800
    }
    Fail 'Could not find an ngrok HTTPS tunnel to port 5733 via http://127.0.0.1:4040. Check the ngrok window and account authentication.'
}
function Configure-NgrokToken {
    Write-Host ''
    Info 'ngrok has not started an HTTPS tunnel. New installations require an ngrok authentication token.'
    Info 'Find it at https://dashboard.ngrok.com/get-started/your-authtoken'
    $secret = Read-Host -AsSecureString 'Enter ngrok authtoken (press Enter to cancel)'
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try {
        $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
        if ([string]::IsNullOrWhiteSpace($token)) { Fail 'ngrok token not entered.' }
        & ngrok config add-authtoken $token
        if ($LASTEXITCODE -ne 0) { Fail 'ngrok could not save the authentication token.' }
    } finally {
        $token = $null
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    }
}

if ($Component -ne 'main') {
    Run-Component $Component
    return
}
if ($EnableWrite -and $ReadOnly) { Fail 'Choose either -EnableWrite or -ReadOnly.' }
if ($EnableScripts -and -not $EnableWrite) {
    Fail 'Enabling project scripts also requires -EnableWrite. Project scripts can execute arbitrary code.'
}
if ($EnableScripts) {
    Fail 'Script execution is intentionally not enabled by this bootstrap: it requires OS sandboxing before distribution.'
}
New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null
$InstallRoot = (Resolve-Path $InstallRoot).Path
$settingsFile = Join-Path $InstallRoot 'settings.json'
$existing = if (Test-Path $settingsFile) { Get-Content $settingsFile -Raw | ConvertFrom-Json } else { $null }
if (-not $OverlayPath) {
    if ($existing) { $OverlayPath = [string]$existing.overlayPath }
    elseif ($PSScriptRoot -and (Test-Path (Join-Path $PSScriptRoot 'overlay\apps\server\src\mcp\toolkits\developer\tools.ts'))) { $OverlayPath = $PSScriptRoot }
    else { $OverlayPath = Join-Path $InstallRoot 't3-mcp-overlay' }
}
$OverlayPath = [System.IO.Path]::GetFullPath($OverlayPath)
if (-not $T3Path) {
    if ($existing) { $T3Path = [string]$existing.t3Path }
    else {
        $sibling = Join-Path (Split-Path -Parent $OverlayPath) 't3code'
        $T3Path = if (Test-Path (Join-Path $sibling 'apps\server\package.json')) { $sibling } else { Join-Path $InstallRoot 't3code' }
    }
}
$T3Path = [System.IO.Path]::GetFullPath($T3Path)
if ($existing -and $existing.enableWrite -and -not $ReadOnly) { $EnableWrite = $true }
if ($ReadOnly) { $EnableWrite = $false }

Info 'One-time setup checks: Git, Vite+, ngrok (if selected), T3 Code, direct-MCP overlay.'
Info "Installation: $InstallRoot"
Info 'Your local projects are not shared with other installs. This is NOT a production security audit.'
Ensure-Prerequisites
Ensure-Checkout $T3Path $T3Remote 'T3 Code'
if (-not (Test-Path (Join-Path $OverlayPath 'overlay\apps\server\src\mcp\toolkits\developer\tools.ts'))) {
    Ensure-Checkout $OverlayPath $OverlayRemote 'direct-MCP overlay'
} else { Info "Using direct-MCP overlay from $OverlayPath" }
Apply-Overlay $T3Path $OverlayPath
$nodeModules = Join-Path $T3Path 'node_modules'
$dependenciesMarker = Join-Path $InstallRoot 'dependencies-installed.txt'
$typecheckMarker = Join-Path $InstallRoot 'typechecked.txt'
if ((-not (Test-Path $nodeModules)) -or (-not (Test-Path $dependenciesMarker))) {
    Info 'Installing T3 dependencies with vp install (first run).'
    Push-Location $T3Path
    try {
        & vp i
        if ($LASTEXITCODE -ne 0) { Fail "vp i failed (exit $LASTEXITCODE)." }
        Write-Utf8 $dependenciesMarker (Get-Date -Format o)
    } finally { Pop-Location }
}
$registrationHash = (Get-FileHash (Join-Path $T3Path 'apps\server\src\mcp\McpHttpServer.ts') -Algorithm SHA256).Hash
$viteHash = (Get-FileHash (Join-Path $T3Path 'apps\web\vite.config.ts') -Algorithm SHA256).Hash
$toolkitHash = (Get-FileHash (Join-Path $T3Path 'apps\server\src\mcp\toolkits\developer\tools.ts') -Algorithm SHA256).Hash
$handlerHash = (Get-FileHash (Join-Path $T3Path 'apps\server\src\mcp\toolkits\developer\handlers.ts') -Algorithm SHA256).Hash
$typecheckSignature = "$registrationHash $viteHash $toolkitHash $handlerHash"
$previousSignature = if (Test-Path $typecheckMarker) { (Get-Content $typecheckMarker -Raw).Trim() } else { '' }
if ($previousSignature -ne $typecheckSignature) {
    Info 'Validating T3 TypeScript compilation (once per source/config change).'
    Push-Location $T3Path
    try {
        & vp run --filter t3 typecheck
        if ($LASTEXITCODE -ne 0) { Fail "T3 typecheck failed (exit $LASTEXITCODE). Check upstream/overlay compatibility." }
        Write-Utf8 $typecheckMarker $typecheckSignature
    } finally { Pop-Location }
} else {
    Info 'Dependencies and typecheck signature already present; no reinstall or recompile.'
}

$settings = [ordered]@{
    t3Path       = $T3Path
    overlayPath  = $OverlayPath
    enableWrite  = [bool]$EnableWrite
    enableScripts = $false
    ngrokHost    = if ($existing) { [string]$existing.ngrokHost } else { '' }
}
Write-Utf8 $settingsFile ($settings | ConvertTo-Json -Depth 3)

$backendUrl = "http://127.0.0.1:$BackendPort/.well-known/oauth-authorization-server"
if (-not (Test-HttpOk $backendUrl)) {
    if (Test-Tcp $BackendPort) { Fail "Port $BackendPort is occupied by an unexpected service. Stop it before restarting." }
    Start-Window 'server'
    Info 'Checking backend readiness...'
    if (-not (Wait-Http $backendUrl)) { Fail 'Backend did not become healthy. Inspect the server window for the first error.' }
} else { Info 'Backend already running and responding.' }

$public = $null
if ($Tunnel -eq 'ngrok') {
    $public = Get-NgrokUrl
    if (-not $public) {
        try {
            $otherTunnels = @((Invoke-RestMethod -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 2).tunnels)
            if ($otherTunnels.Count -gt 0) {
                Fail 'Another ngrok tunnel is running but not forwarding port 5733. Stop the old ngrok session before rerunning.'
            }
        } catch {
            if ($_.Exception.Message -like '*Another ngrok tunnel*') { throw }
        }
        Start-Window 'ngrok'
        Info 'Checking the ngrok HTTPS URL...'
        $deadline = (Get-Date).AddSeconds(15)
        while ((Get-Date) -lt $deadline -and (-not $public)) {
            $public = Get-NgrokUrl
            if (-not $public) { Start-Sleep -Milliseconds 750 }
        }
        if (-not $public) {
            Configure-NgrokToken
            Start-Window 'ngrok'
            $public = Wait-Ngrok
        }
    }
    $hostName = ([uri]$public).DnsSafeHost
    if ($hostName -notmatch '^[a-zA-Z0-9.-]+$') { Fail 'ngrok returned an invalid hostname.' }
    if ($settings.ngrokHost -ne $hostName) {
        $settings.ngrokHost = $hostName
        Write-Utf8 $settingsFile ($settings | ConvertTo-Json -Depth 3)
    }
    Info "ngrok hostname allowed in Vite: $hostName"
}

$webUrl = "http://127.0.0.1:$WebPort/connect-agent"
if (-not (Test-HttpOk $webUrl)) {
    if (Test-Tcp $WebPort) { Fail "Port $WebPort is occupied by a service that is not serving T3's approval page." }
    Start-Window 'web'
    Info 'Checking frontend readiness...'
    if (-not (Wait-Http $webUrl 65)) { Fail 'Frontend did not become healthy. Inspect the web window.' }
} else {
    Info 'Frontend already running; changes to allowed hosts or write access require a restart of existing processes.'
}
$localOAuth = "http://127.0.0.1:$WebPort/.well-known/oauth-protected-resource/mcp"
if (-not (Wait-Http $localOAuth 12)) {
    Fail 'Vite cannot reach the backend through its OAuth proxy. Confirm the IPv4 target patch and running backend.'
}
Write-Host ''
Write-Host 'Local services ready:' -ForegroundColor Green
Write-Host "  Web + authorization page: http://127.0.0.1:$WebPort/"
Write-Host "  MCP behind Vite proxy:  http://127.0.0.1:$WebPort/mcp"
if ($public) {
    $publicMcp = $public.TrimEnd('/') + '/mcp'
    Write-Host "  Public MCP endpoint:    $publicMcp" -ForegroundColor Green
    $metadataUrl = $public.TrimEnd('/') + '/.well-known/oauth-protected-resource/mcp'
    try {
        $metadata = Invoke-RestMethod -Uri $metadataUrl -TimeoutSec 12
        if ($metadata.resource -ne $publicMcp) {
            Write-Warning "Public OAuth resource URL mismatch. Got: $($metadata.resource). Do not connect ChatGPT until resolved."
        } else { Info 'Public OAuth resource URL verified.' }
    } catch {
        Write-Warning "Public OAuth metadata check failed: $($_.Exception.Message)"
        Write-Warning 'Use the ngrok window and Vite allowed-host setting to investigate before connecting ChatGPT.'
    }
}
Write-Host ''
Write-Host 'Next: finish T3 browser pairing, register your own local project, and add the MCP URL in the ChatGPT Business workspace.'
Write-Host 'Tool writing additionally requires T3 Full access OAuth. Script execution stays disabled by this installer.'
Write-Host 'Subsequent launches reuse this installation. Close the separate service windows to stop it.') {
        $anchor = 'export const layerTools = Layer.mergeAll('
        if (-not $s.Contains($anchor)) { Fail 'T3 layerTools anchor changed; cannot patch safely.' }
        $s = $s.Replace($anchor, $anchor + "`n  layerDeveloperToolkit,")
    }
    if ($s -ne $original) {
        if (-not (Test-Path "$mcpFile.before-direct-mcp.bak")) {
            Copy-Item $mcpFile "$mcpFile.before-direct-mcp.bak"
        }
        Write-Utf8 $mcpFile $s
        Info 'Patched MCP toolkit registration.'
    }

    $viteFile = Join-Path $ServerRoot 'apps\web\vite.config.ts'
    $vite = [System.IO.File]::ReadAllText($viteFile)
    $old = 'return `http://localhost:${port}/`;'
    $new = 'return `http://127.0.0.1:${port}/`;'
    if ($vite.Contains($old)) {
        if (-not (Test-Path "$viteFile.before-direct-mcp.bak")) {
            Copy-Item $viteFile "$viteFile.before-direct-mcp.bak"
        }
        Write-Utf8 $viteFile ($vite.Replace($old, $new))
        Info 'Pinned Vite backend proxy to IPv4 (127.0.0.1).'
    } elseif (-not $vite.Contains($new)) {
        Fail 'Upstream Vite proxy target changed: inspect apps/web/vite.config.ts before continuing.'
    }
}
function Test-Tcp([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne(500, $false)) { return $false }
        $client.EndConnect($async)
        return $true
    } catch { return $false }
    finally { $client.Close() }
}
function Test-HttpOk([string]$Url) {
    try {
        $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 4
        return ($response.StatusCode -eq 200)
    } catch { return $false }
}
function Wait-Http([string]$Url, [int]$Seconds = 45) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-HttpOk $Url) { return $true }
        Start-Sleep -Milliseconds 800
    }
    return $false
}
function Read-Settings {
    $file = Join-Path $InstallRoot 'settings.json'
    if (-not (Test-Path $file)) { Fail "Missing $file. Run the launcher without -Component first." }
    return (Get-Content $file -Raw | ConvertFrom-Json)
}
function Run-Component([string]$Name) {
    $settings = Read-Settings
    $env:NODE_OPTIONS = '--dns-result-order=ipv4first'
    $env:T3CODE_PORT_OFFSET = '0'
    $env:T3CODE_PORT = [string]$BackendPort
    $env:T3CODE_NO_BROWSER = '1'
    $env:T3_DIRECT_MCP_ENABLE_WRITE = if ($settings.enableWrite) { '1' } else { '0' }
    $env:T3_DIRECT_MCP_ENABLE_EXEC = if ($settings.enableScripts) { '1' } else { '0' }
    $env:T3CODE_DEV_ALLOWED_HOSTS = [string]$settings.ngrokHost
    Refresh-Path
    if ($Name -eq 'ngrok') {
        Info 'Starting ngrok on local Vite port 5733. Leave this window open.'
        & ngrok http http://127.0.0.1:5733
    } else {
        Set-Location ([string]$settings.t3Path)
        Info "Starting $Name. Leave this window open. Ctrl+C stops it."
        if ($Name -eq 'server') { & vp run dev:server }
        elseif ($Name -eq 'web') { & vp run dev:web }
    }
    return
}
function Start-Window([string]$Name) {
    $powershellExe = Join-Path $PSHOME 'powershell.exe'
    if (-not (Test-Path $powershellExe)) { $powershellExe = 'powershell.exe' }
    $args = @(
        '-NoProfile', '-NoExit', '-ExecutionPolicy', 'Bypass', '-File',
        ('"' + $PSCommandPath + '"'), '-InstallRoot', ('"' + $InstallRoot + '"'),
        '-Component', $Name
    )
    Info "Opening dedicated $Name window."
    Start-Process -FilePath $powershellExe -ArgumentList $args | Out-Null
}
function Get-NgrokUrl {
    try {
        $tunnels = @( (Invoke-RestMethod -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 3).tunnels )
        foreach ($entry in $tunnels) {
            if ($entry.public_url -notlike 'https://*') { continue }
            $addr = [string]$entry.config.addr
            if ($addr -match '(^|:)5733/?$') { return [string]$entry.public_url }
        }
    } catch { }
    return $null
}
function Wait-Ngrok([int]$Seconds = 35) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        $result = Get-NgrokUrl
        if ($result) { return $result }
        Start-Sleep -Milliseconds 800
    }
    Fail 'Could not find an ngrok HTTPS tunnel to port 5733 via http://127.0.0.1:4040. Check the ngrok window and account authentication.'
}

if ($Component -ne 'main') {
    Run-Component $Component
    return
}
if ($EnableWrite -and $ReadOnly) { Fail 'Choose either -EnableWrite or -ReadOnly.' }
if ($EnableScripts -and -not $EnableWrite) {
    Fail 'Enabling project scripts also requires -EnableWrite. Project scripts can execute arbitrary code.'
}
if ($EnableScripts) {
    Fail 'Script execution is intentionally not enabled by this bootstrap: it requires OS sandboxing before distribution.'
}
New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null
$InstallRoot = (Resolve-Path $InstallRoot).Path
$settingsFile = Join-Path $InstallRoot 'settings.json'
$existing = if (Test-Path $settingsFile) { Get-Content $settingsFile -Raw | ConvertFrom-Json } else { $null }
if (-not $T3Path) { $T3Path = if ($existing) { [string]$existing.t3Path } else { Join-Path $InstallRoot 't3code' } }
if (-not $OverlayPath) { $OverlayPath = if ($existing) { [string]$existing.overlayPath } else { Join-Path $InstallRoot 't3-mcp-overlay' } }
$T3Path = [System.IO.Path]::GetFullPath($T3Path)
$OverlayPath = [System.IO.Path]::GetFullPath($OverlayPath)
if ($existing -and $existing.enableWrite -and -not $ReadOnly) { $EnableWrite = $true }
if ($ReadOnly) { $EnableWrite = $false }

Info 'One-time setup checks: Git, Vite+, ngrok (if selected), T3 Code, direct-MCP overlay.'
Info "Installation: $InstallRoot"
Info 'Your local projects are not shared with other installs. This is NOT a production security audit.'
Ensure-Prerequisites
Ensure-Checkout $T3Path $T3Remote 'T3 Code'
Ensure-Checkout $OverlayPath $OverlayRemote 'direct-MCP overlay'
Apply-Overlay $T3Path $OverlayPath
$nodeModules = Join-Path $T3Path 'node_modules'
$dependenciesMarker = Join-Path $InstallRoot 'dependencies-installed.txt'
$typecheckMarker = Join-Path $InstallRoot 'typechecked.txt'
if ((-not (Test-Path $nodeModules)) -or (-not (Test-Path $dependenciesMarker))) {
    Info 'Installing T3 dependencies with vp install (first run).'
    Push-Location $T3Path
    try {
        & vp i
        if ($LASTEXITCODE -ne 0) { Fail "vp i failed (exit $LASTEXITCODE)." }
        Write-Utf8 $dependenciesMarker (Get-Date -Format o)
    } finally { Pop-Location }
}
$registrationHash = (Get-FileHash (Join-Path $T3Path 'apps\server\src\mcp\McpHttpServer.ts') -Algorithm SHA256).Hash
$viteHash = (Get-FileHash (Join-Path $T3Path 'apps\web\vite.config.ts') -Algorithm SHA256).Hash
$toolkitHash = (Get-FileHash (Join-Path $T3Path 'apps\server\src\mcp\toolkits\developer\tools.ts') -Algorithm SHA256).Hash
$typecheckSignature = "$registrationHash $viteHash $toolkitHash"
$previousSignature = if (Test-Path $typecheckMarker) { (Get-Content $typecheckMarker -Raw).Trim() } else { '' }
if ($previousSignature -ne $typecheckSignature) {
    Info 'Validating T3 TypeScript compilation (once per source/config change).'
    Push-Location $T3Path
    try {
        & vp run --filter t3 typecheck
        if ($LASTEXITCODE -ne 0) { Fail "T3 typecheck failed (exit $LASTEXITCODE). Check upstream/overlay compatibility." }
        Write-Utf8 $typecheckMarker $typecheckSignature
    } finally { Pop-Location }
} else {
    Info 'Dependencies and typecheck signature already present; no reinstall or recompile.'
}

$settings = [ordered]@{
    t3Path       = $T3Path
    overlayPath  = $OverlayPath
    enableWrite  = [bool]$EnableWrite
    enableScripts = $false
    ngrokHost    = if ($existing) { [string]$existing.ngrokHost } else { '' }
}
Write-Utf8 $settingsFile ($settings | ConvertTo-Json -Depth 3)

$backendUrl = "http://127.0.0.1:$BackendPort/.well-known/oauth-authorization-server"
if (-not (Test-HttpOk $backendUrl)) {
    if (Test-Tcp $BackendPort) { Fail "Port $BackendPort is occupied by an unexpected service. Stop it before restarting." }
    Start-Window 'server'
    Info 'Checking backend readiness...'
    if (-not (Wait-Http $backendUrl)) { Fail 'Backend did not become healthy. Inspect the server window for the first error.' }
} else { Info 'Backend already running and responding.' }

$public = $null
if ($Tunnel -eq 'ngrok') {
    $public = Get-NgrokUrl
    if (-not $public) {
        try {
            $otherTunnels = @((Invoke-RestMethod -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 2).tunnels)
            if ($otherTunnels.Count -gt 0) {
                Fail 'Another ngrok tunnel is running but not forwarding port 5733. Stop the old ngrok session before rerunning.'
            }
        } catch {
            if ($_.Exception.Message -like '*Another ngrok tunnel*') { throw }
        }
        Start-Window 'ngrok'
        Info 'Waiting for the ngrok HTTPS URL...'
        $public = Wait-Ngrok
    }
    $hostName = ([uri]$public).DnsSafeHost
    if ($hostName -notmatch '^[a-zA-Z0-9.-]+$') { Fail 'ngrok returned an invalid hostname.' }
    if ($settings.ngrokHost -ne $hostName) {
        $settings.ngrokHost = $hostName
        Write-Utf8 $settingsFile ($settings | ConvertTo-Json -Depth 3)
    }
    Info "ngrok hostname allowed in Vite: $hostName"
}

$webUrl = "http://127.0.0.1:$WebPort/connect-agent"
if (-not (Test-HttpOk $webUrl)) {
    if (Test-Tcp $WebPort) { Fail "Port $WebPort is occupied by a service that is not serving T3's approval page." }
    Start-Window 'web'
    Info 'Checking frontend readiness...'
    if (-not (Wait-Http $webUrl 65)) { Fail 'Frontend did not become healthy. Inspect the web window.' }
} else {
    Info 'Frontend already running; changes to allowed hosts or write access require a restart of existing processes.'
}
$localOAuth = "http://127.0.0.1:$WebPort/.well-known/oauth-protected-resource/mcp"
if (-not (Wait-Http $localOAuth 12)) {
    Fail 'Vite cannot reach the backend through its OAuth proxy. Confirm the IPv4 target patch and running backend.'
}
Write-Host ''
Write-Host 'Local services ready:' -ForegroundColor Green
Write-Host "  Web + authorization page: http://127.0.0.1:$WebPort/"
Write-Host "  MCP behind Vite proxy:  http://127.0.0.1:$WebPort/mcp"
if ($public) {
    $publicMcp = $public.TrimEnd('/') + '/mcp'
    Write-Host "  Public MCP endpoint:    $publicMcp" -ForegroundColor Green
    $metadataUrl = $public.TrimEnd('/') + '/.well-known/oauth-protected-resource/mcp'
    try {
        $metadata = Invoke-RestMethod -Uri $metadataUrl -TimeoutSec 12
        if ($metadata.resource -ne $publicMcp) {
            Write-Warning "Public OAuth resource URL mismatch. Got: $($metadata.resource). Do not connect ChatGPT until resolved."
        } else { Info 'Public OAuth resource URL verified.' }
    } catch {
        Write-Warning "Public OAuth metadata check failed: $($_.Exception.Message)"
        Write-Warning 'Use the ngrok window and Vite allowed-host setting to investigate before connecting ChatGPT.'
    }
}
Write-Host ''
Write-Host 'Next: finish T3 browser pairing, register your own local project, and add the MCP URL in the ChatGPT Business workspace.'
Write-Host 'Tool writing additionally requires T3 Full access OAuth. Script execution stays disabled by this installer.'
Write-Host 'Subsequent launches reuse this installation. Close the separate service windows to stop it.'