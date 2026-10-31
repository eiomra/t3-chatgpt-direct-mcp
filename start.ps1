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
    [switch]$DisableScripts,
    [switch]$ReadOnly,
    [switch]$WatchServer,
    [switch]$StableServer,
    [string]$NgrokUrl = '',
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
    # Rebuilding PATH by prepending Machine+User on every call grows without bound.
    # cmd.exe (used by package-manager lifecycle scripts) needs a short, reliable PATH.
    $groups = @(
        $env:VP_BIN_DIR
        $(if ($env:VP_HOME) { Join-Path $env:VP_HOME 'bin' })
        (Join-Path $env:LOCALAPPDATA 'vite-plus\bin')
        (Join-Path $env:USERPROFILE '.vite-plus\bin')
        (Join-Path $env:USERPROFILE '.local\bin')
        $(if ($InstallRoot) { Join-Path $InstallRoot 'bin' })
        'C:\Program Files\Git\cmd'
        'C:\Program Files\nodejs'
        $env:PATH
        [Environment]::GetEnvironmentVariable('PATH', 'User')
        [Environment]::GetEnvironmentVariable('PATH', 'Machine')
    )
    $seen = @{}
    $entries = New-Object 'System.Collections.Generic.List[string]'
    foreach ($group in $groups) {
        if (-not $group) { continue }
        foreach ($part in ([string]$group -split ';')) {
            $entry = $part.Trim().Trim('"')
            if (-not $entry) { continue }
            $key = $entry.TrimEnd([char]'\')
            if ($seen.ContainsKey($key)) { continue }
            $seen[$key] = $true
            $entries.Add($entry)
        }
    }
    $env:PATH = $entries -join ';'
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
function Ensure-VpLifecycleCommand([string]$ServerRoot) {
    # pnpm invokes root lifecycle scripts (including "prepare") through cmd.exe.
    # Some Windows Vite+ installations work from PowerShell, but cmd.exe
    # in a package-manager child process cannot find "vp".
    # Add a local .bin\vp.cmd shim without suppressing dependency scripts.
    Refresh-Path
    $candidates = @(
        $(if ($env:VP_BIN_DIR) { Join-Path $env:VP_BIN_DIR 'vp.exe' })
        $(if ($env:VP_HOME) { Join-Path (Join-Path $env:VP_HOME 'bin') 'vp.exe' })
        (Join-Path $env:LOCALAPPDATA 'vite-plus\bin\vp.exe')
        (Join-Path $env:USERPROFILE '.vite-plus\bin\vp.exe')
    )
    $cli = $null
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            $cli = (Resolve-Path -LiteralPath $candidate).Path
            break
        }
    }
    if (-not $cli) {
        foreach ($item in @(Get-Command -Name 'vp.exe' -All -ErrorAction SilentlyContinue)) {
            if ($item.CommandType -eq 'Application' -and
                (Test-Path -LiteralPath $item.Source -PathType Leaf)) {
                $cli = $item.Source
                break
            }
        }
    }
    if (-not $cli) {
        # A real Windows vp.cmd shim also works. Do not use PS-only aliases.
        foreach ($item in @(Get-Command -Name 'vp.cmd' -All -ErrorAction SilentlyContinue)) {
            if ($item.CommandType -ne 'Application' -or
                -not (Test-Path -LiteralPath $item.Source -PathType Leaf)) {
                continue
            }
            $projectShim = Join-Path $ServerRoot 'node_modules\.bin\vp.cmd'
            $installerShim = Join-Path (Join-Path $InstallRoot 'bin') 'vp.cmd'
            # Never generate a managed shim that calls itself on repeat runs.
            if ($item.Source -ieq $projectShim -or $item.Source -ieq $installerShim) {
                continue
            }
            $cli = $item.Source
            break
        }
    }
    if (-not $cli) {
        Fail "Vite+ works in PowerShell but vp.exe/vp.cmd was not found for CMD. Run 'Get-Command vp -All' and 'where.exe vp'."
    }
    if ($cli -match '[\r\n"]') { Fail "Unsafe Vite+ executable path: $cli" }

    $prefix = if ([System.IO.Path]::GetExtension($cli) -ieq '.cmd') { 'call ' } else { '' }
    $shimText = "@echo off`r`nREM Managed by T3 Direct MCP`r`n" + $prefix + '"' + $cli + '" %*' + "`r`nexit /b %errorlevel%`r`n"

    # Create a stable fallback outside node_modules: package managers are
    # allowed to recreate node_modules\.bin while installing dependencies.
    $launcherBin = Join-Path $InstallRoot 'bin'
    if (-not (Test-Path -LiteralPath $launcherBin)) {
        New-Item -ItemType Directory -Path $launcherBin -Force | Out-Null
    }
    $launcherShim = Join-Path $launcherBin 'vp.cmd'
    $previousLauncher = if (Test-Path -LiteralPath $launcherShim) {
        [System.IO.File]::ReadAllText($launcherShim)
    } else { '' }
    if ($previousLauncher -ne $shimText) {
        Write-Utf8 $launcherShim $shimText
        Info 'Created/refreshed the persistent Vite+ CMD shim for child processes.'
    }

    $projectBin = Join-Path $ServerRoot 'node_modules\.bin'
    if (-not (Test-Path -LiteralPath $projectBin)) {
        New-Item -ItemType Directory -Path $projectBin -Force | Out-Null
    }
    $shimFile = Join-Path $projectBin 'vp.cmd'
    $priorProjectShim = if (Test-Path -LiteralPath $shimFile) {
        [System.IO.File]::ReadAllText($shimFile)
    } else { '' }
    if (-not $priorProjectShim -or $priorProjectShim.Contains('REM Managed by T3 Direct MCP')) {
        if ($priorProjectShim -ne $shimText) {
            Write-Utf8 $shimFile $shimText
            Info 'Created/refreshed the project-local vp.cmd shim for pnpm prepare.'
        }
    } else {
        Info 'Preserving an existing Vite+ package-provided vp.cmd shim.'
    }

    # Confirm command resolution through the SAME shell used by pnpm.
    $originalPath = $env:PATH
    try {
        $env:PATH = "$projectBin;$launcherBin;$env:PATH"
        & cmd.exe /d /c 'vp --version >NUL 2>NUL'
        if ($LASTEXITCODE -ne 0) {
            Fail "cmd.exe cannot run vp. Check Vite+ and the CMD shims in $launcherBin and $projectBin."
        }
    } finally {
        $env:PATH = $originalPath
    }
    $env:PATH = "$projectBin;$launcherBin;$env:PATH"
    Info 'Verified cmd.exe can run vp for pnpm prepare, with a stable fallback shim.'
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
    $filesUpdated = 0
    foreach ($entry in (Get-ChildItem -LiteralPath $source -Recurse -File)) {
        $relative = $entry.FullName.Substring($source.Length).TrimStart([char]'\')
        $target = Join-Path $dest $relative
        $needsCopy = -not (Test-Path -LiteralPath $target)
        if (-not $needsCopy) {
            $sourceHash = (Get-FileHash -LiteralPath $entry.FullName -Algorithm SHA256).Hash
            $targetHash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
            $needsCopy = $sourceHash -ne $targetHash
        }
        if ($needsCopy) {
            if (Test-Tcp $BackendPort) {
                Fail "The MCP toolkit differs from the installed version while T3 is running. Stop the Node backend before applying changes. No source files were overwritten."
            }
            $targetDir = Split-Path -Parent $target
            if (-not (Test-Path -LiteralPath $targetDir)) {
                New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
            }
            Copy-Item -LiteralPath $entry.FullName -Destination $target -Force
            $filesUpdated++
        }
    }
    if ($filesUpdated -eq 0) {
        Info 'Developer toolkit is unchanged; no files rewritten, avoiding watch-triggered restarts.'
    } else {
        Info "Synchronized $filesUpdated developer toolkit files."
    }

    $mcpFile = Join-Path $ServerRoot 'apps\server\src\mcp\McpHttpServer.ts'
    if (-not (Test-Path $mcpFile)) { Fail "Missing T3 MCP registration file: $mcpFile" }
    $s = [System.IO.File]::ReadAllText($mcpFile)
    $original = $s
    # Patch imports independently: old/manual installations may already have just one.
    $importAnchor = 'import * as McpToolAccess from "./McpToolAccess.ts";'
    $s = Insert-Once $s 'import { DeveloperToolkit } from "./toolkits/developer/tools.ts";' $importAnchor (
        'import { DeveloperToolkit } from "./toolkits/developer/tools.ts";' + "`n"
    )
    $s = Insert-Once $s 'import * as DeveloperHandlers from "./toolkits/developer/handlers.ts";' $importAnchor (
        'import * as DeveloperHandlers from "./toolkits/developer/handlers.ts";' + "`n"
    )
    $s = Insert-Once $s 'const layerDeveloperToolkit = toolkitRegistration(' 'export const layerProjectRegistration = toolkitRegistration(' (
        'const layerDeveloperToolkit = toolkitRegistration(DeveloperToolkit, DeveloperHandlers.layer);' + "`n`n"
    )
    if ($s -notmatch '(?m)^\s*layerDeveloperToolkit,\s*$') {
        $anchor = 'export const layerTools = Layer.mergeAll('
        if (-not $s.Contains($anchor)) { Fail 'T3 layerTools anchor changed; cannot patch safely.' }
        $s = $s.Replace($anchor, $anchor + "`n  layerDeveloperToolkit,")
    }
    if ($s -ne $original) {
        if (Test-Tcp $BackendPort) {
            Fail 'MCP registration requires changes while Node is running. Stop the backend first.'
        }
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
        if (Test-Tcp $WebPort) {
            Fail 'Vite proxy configuration needs changing while frontend is running. Stop Vite first.'
        }
        if (-not (Test-Path "$viteFile.before-direct-mcp.bak")) {
            Copy-Item $viteFile "$viteFile.before-direct-mcp.bak"
        }
        Write-Utf8 $viteFile ($vite.Replace($old, $new))
        Info 'Pinned Vite backend proxy to IPv4 (127.0.0.1).'
    } elseif (-not $vite.Contains($new)) {
        Fail 'Upstream Vite proxy target changed: inspect apps/web/vite.config.ts before continuing.'
    }
}
function Configure-StableT3Server([string]$T3Root, [bool]$WatchEnabled) {
    # T3's root 'vp run dev:server' runs package.json's "dev" command.
    # No-watch mode keeps Node alive for long ChatGPT MCP sessions.
    $pkgFile = Join-Path $T3Root 'apps\server\package.json'
    if (-not (Test-Path -LiteralPath $pkgFile)) { Fail "Missing T3 server package: $pkgFile" }
    $current = [System.IO.File]::ReadAllText($pkgFile)
    $watch = '"dev": "node --watch --watch-path=src --watch-path=../../packages --watch-path=package.json src/bin.ts",'
    $stable = '"dev": "node src/bin.ts",'
    $want = if ($WatchEnabled) { $watch } else { $stable }
    $other = if ($WatchEnabled) { $stable } else { $watch }
    if ($current.Contains($want)) {
        if ($WatchEnabled) {
            Info 'Server is in hot-reload mode. File changes may restart Node and interrupt MCP calls.'
        } else {
            Info 'Server is in stable mode: no Node file watcher will restart it.'
        }
        return
    }
    if (-not $current.Contains($other)) {
        Fail 'T3 server dev script differs from the known upstream format. Refusing to edit package.json. Review apps/server/package.json manually.'
    }
    if (Test-Tcp $BackendPort) {
        Fail "The T3 backend is already running on $BackendPort. Stop it before changing watch mode."
    }
    if (-not (Test-Path -LiteralPath "$pkgFile.before-direct-mcp.bak")) {
        Copy-Item -LiteralPath $pkgFile -Destination "$pkgFile.before-direct-mcp.bak"
    }
    Write-Utf8 $pkgFile ($current.Replace($other, $want))
    if ($WatchEnabled) {
        Info 'Restored Node hot reload in apps/server/package.json.'
    } else {
        Info 'Disabled Node watch mode in apps/server/package.json for stable MCP sessions.'
    }
}

function Sync-McpServerEnvironment([string]$T3Root, [bool]$WriteEnabled, [bool]$ExecEnabled) {
    # T3's scripts/dev-runner.ts reads repo .env.local and passes values to Node.
    # Thus CMD, PowerShell and other terminal launches inherit these flags.
    $envFile = Join-Path $T3Root '.env.local'
    $previous = if (Test-Path -LiteralPath $envFile) {
        [System.IO.File]::ReadAllText($envFile)
    } else { '' }
    $begin = '# >>> T3 Direct MCP managed environment >>>'
    $end = '# <<< T3 Direct MCP managed environment <<<'
    if ($previous.Contains($begin) -ne $previous.Contains($end)) {
        Fail "Incomplete managed environment section in $envFile. Repair the markers manually before rerunning."
    }
    $pattern = '(?ms)^# >>> T3 Direct MCP managed environment >>>\r?\n.*?^# <<< T3 Direct MCP managed environment <<<[ \t]*(?:\r?\n)?'
    $clean = [regex]::Replace($previous, $pattern, '')
    # Remove only duplicates of our two keys; preserve other .env.local entries.
    $duplicatePattern = '(?m)^[ \t]*(?:export[ \t]+)?T3_DIRECT_MCP_ENABLE_(?:WRITE|EXEC)[ \t]*=[^\r\n]*(?:\r?\n|$)'
    $clean = [regex]::Replace($clean, $duplicatePattern, '')
    $clean = [regex]::Replace($clean, '[\r\n]+$', '')
    $prefix = if ([string]::IsNullOrWhiteSpace($clean)) { '' } else { $clean + "`r`n`r`n" }
    $writeValue = if ($WriteEnabled) { '1' } else { '0' }
    $execValue = if ($ExecEnabled) { '1' } else { '0' }
    $managed = @(
        $begin,
        "T3_DIRECT_MCP_ENABLE_WRITE=$writeValue",
        "T3_DIRECT_MCP_ENABLE_EXEC=$execValue",
        $end,
        ''
    ) -join "`r`n"
    $updated = $prefix + $managed
    if ($updated -eq $previous) {
        Info "Node MCP environment is already configured in $envFile (WRITE=$writeValue EXEC=$execValue)."
        return
    }
    if (Test-Tcp $BackendPort) {
        Fail "Node backend already running on $BackendPort. Stop it before changing $envFile so permissions stay in sync."
    }
    if ($previous -and -not (Test-Path -LiteralPath "$envFile.before-direct-mcp.bak")) {
        Copy-Item -LiteralPath $envFile -Destination "$envFile.before-direct-mcp.bak"
    }
    Write-Utf8 $envFile $updated
    Info "Saved Node MCP environment in $envFile (WRITE=$writeValue EXEC=$execValue)."
}

function Convert-OAuthMetadataResponse([string]$Content, [string]$ContentType, [string]$Url) {
    # A Vite SPA HTML fallback or an ngrok warning page may return HTTP 200.
    # Validate JSON before dereferencing OAuth metadata fields in StrictMode.
    if ($ContentType -notmatch '(?i)(?:^|[,;\s])application/(?:json|[a-z0-9.+-]+\+json)(?:\s|;|$)') {
        $preview = [regex]::Replace($Content, '\s+', ' ').Trim()
        if ($preview.Length -gt 160) { $preview = $preview.Substring(0, 160) + '...' }
        Fail "Expected OAuth JSON at $Url; received Content-Type '$ContentType' (possible ngrok warning or Vite HTML fallback). Response preview: $preview"
    }
    try {
        $metadata = ConvertFrom-Json -InputObject $Content -ErrorAction Stop
    } catch {
        Fail "Invalid OAuth JSON from ${Url}: $($_.Exception.Message)"
    }
    if ($null -eq $metadata -or $metadata -isnot [psobject]) {
        Fail "Expected an OAuth JSON object from $Url, but received a different JSON type."
    }
    return $metadata
}
function Get-PublicOAuthJson([string]$Url, [bool]$SkipNgrokWarning = $false) {
    $headers = @{ Accept = 'application/json' }
    if ($SkipNgrokWarning) {
        # Diagnostic only: does the public endpoint work without ngrok's
        # browser-warning interstitial? Do not count this as normal verification.
        $headers['ngrok-skip-browser-warning'] = 'true'
    }
    $result = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 15 -Headers $headers -ErrorAction Stop
    $contentType = [string]$result.Headers['Content-Type']
    return (Convert-OAuthMetadataResponse -Content ([string]$result.Content) -ContentType $contentType -Url $Url)
}
function Assert-PublicOAuthMetadata([string]$PublicOrigin, [bool]$SkipNgrokWarning = $false) {
    $expectedMcp = $PublicOrigin.TrimEnd('/') + '/mcp'
    $resourceUrl = $PublicOrigin.TrimEnd('/') + '/.well-known/oauth-protected-resource/mcp'
    $authorizationUrl = $PublicOrigin.TrimEnd('/') + '/.well-known/oauth-authorization-server'
    $resource = Get-PublicOAuthJson -Url $resourceUrl -SkipNgrokWarning $SkipNgrokWarning
    if (-not $resource.PSObject.Properties['resource']) {
        $keys = (@($resource.PSObject.Properties.Name) -join ', ')
        Fail "Protected-resource discovery at $resourceUrl returned JSON without 'resource' (properties: $keys)."
    }
    if ([string]$resource.resource -ne $expectedMcp) {
        Fail "Protected-resource discovery advertises '$($resource.resource)'; expected '$expectedMcp'."
    }
    if (-not $resource.PSObject.Properties['authorization_servers'] -or
        @($resource.authorization_servers) -notcontains $PublicOrigin.TrimEnd('/')) {
        Fail "Protected-resource discovery does not advertise the public OAuth server '$PublicOrigin'."
    }
    $auth = Get-PublicOAuthJson -Url $authorizationUrl -SkipNgrokWarning $SkipNgrokWarning
    if (-not $auth.PSObject.Properties['issuer']) {
        Fail "OAuth authorization-server discovery at $authorizationUrl returned JSON without 'issuer'."
    }
    if ([string]$auth.issuer -ne $PublicOrigin.TrimEnd('/')) {
        Fail "OAuth authorization server advertises issuer '$($auth.issuer)'; expected '$PublicOrigin'."
    }
    if (-not $auth.PSObject.Properties['authorization_endpoint'] -or
        -not $auth.PSObject.Properties['token_endpoint']) {
        Fail "OAuth authorization server at $authorizationUrl did not advertise authorization_endpoint and token_endpoint."
    }
    return $true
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
        $fixedUrl = [string]$settings.ngrokUrl
        if ($fixedUrl) {
            Info "Using configured ngrok domain: $fixedUrl"
            & ngrok http --url $fixedUrl 5733
        } else {
            # Free ngrok accounts automatically reuse their assigned, persistent dev domain.
            & ngrok http 5733
        }
    } else {
        Set-Location ([string]$settings.t3Path)
        Info "Starting $Name. Leave this window open. Ctrl+C stops it."
        if ($Name -eq 'server') {
            Info "Node MCP permissions: WRITE=$env:T3_DIRECT_MCP_ENABLE_WRITE EXEC=$env:T3_DIRECT_MCP_ENABLE_EXEC"
            # Both variables are set on this PowerShell process BEFORE it starts Node.
            # The spawned Vite+ process and the MCP HTTP server inherit these flags.
            & vp run dev:server
        } elseif ($Name -eq 'web') {
            & vp run dev:web
        }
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
if ($WatchServer -and $StableServer) { Fail 'Choose either -WatchServer or -StableServer.' }
$watchServerEnabled = if ($WatchServer) { $true }
                      elseif ($StableServer) { $false }
                      elseif ($existing -and $existing.PSObject.Properties['watchServer']) { [bool]$existing.watchServer }
                      else { $false }
if ($EnableWrite -and $ReadOnly) { Fail 'Choose either -EnableWrite or -ReadOnly.' }
if ($EnableScripts -and ($ReadOnly -or $DisableScripts)) {
    Fail 'Choose either -EnableScripts or -ReadOnly/-DisableScripts.'
}
if ($existing -and $existing.enableWrite -and -not $ReadOnly) { $EnableWrite = $true }
if ($existing -and $existing.PSObject.Properties['enableScripts'] -and $existing.enableScripts -and -not ($ReadOnly -or $DisableScripts)) {
    $EnableScripts = $true
}
if ($ReadOnly) { $EnableWrite = $false; $EnableScripts = $false }
if ($DisableScripts) { $EnableScripts = $false }
if (-not $existing -and -not $EnableWrite -and -not $ReadOnly) {
    Write-Host ''
    Write-Warning 'This direct-code-editing toolkit is experimental and has not been security audited.'
    $answer = Read-Host 'Allow authorized ChatGPT clients to edit registered project files? (yes/NO)'
    if ($answer -match '^(?i:y|yes)$') { $EnableWrite = $true }
}
if (-not $existing -and $EnableWrite -and -not $EnableScripts) {
    Write-Warning 'Project scripts (test/build/lint/typecheck) can execute arbitrary code with this Windows account privileges.'
    $answer = Read-Host 'Enable script execution as well? (yes/NO)'
    if ($answer -match '^(?i:y|yes)$') { $EnableScripts = $true }
}
if ($EnableScripts -and -not $EnableWrite) {
    Fail 'Script execution requires file writing. Approve file writing or use -EnableWrite -EnableScripts.'
}
$priorScripts = ($existing -and $existing.PSObject.Properties['enableScripts'] -and $existing.enableScripts)
if ($EnableScripts -and -not $priorScripts) {
    Write-Warning 'DANGER: Allowed package.json scripts execute as your Windows account, even when invoked remotely through MCP.'
    Write-Warning 'Use only trusted registered projects, run as a low-privilege user, and isolate this server in a sandbox before enabling for other users.'
    $accept = Read-Host 'To confirm local script execution, type ENABLE SCRIPTS'
    if ($accept -cne 'ENABLE SCRIPTS') { Fail 'Script execution was not enabled.' }
}
$selectedNgrokUrl = if ($NgrokUrl) { $NgrokUrl.Trim().TrimEnd('/') }
                    elseif ($existing -and $existing.PSObject.Properties['ngrokUrl']) { [string]$existing.ngrokUrl }
                    else { '' }
if ($selectedNgrokUrl) {
    $uri = $null
    if (-not [uri]::TryCreate($selectedNgrokUrl, [UriKind]::Absolute, [ref]$uri) -or
        $uri.Scheme -ne 'https' -or $uri.Port -ne 443 -or $uri.AbsolutePath -ne '/' -or
        $uri.Query -or $uri.Fragment -or $uri.UserInfo -or $uri.Host -notmatch '^[A-Za-z0-9.-]+$') {
        Fail 'NgrokUrl must be a full HTTPS origin, e.g. https://my-domain.ngrok-free.dev (no path/query).'
    }
    $selectedNgrokUrl = $uri.GetLeftPart([System.UriPartial]::Authority)
}

Info 'One-time setup checks: Git, Vite+, ngrok (if selected), T3 Code, direct-MCP overlay.'
Info "Installation: $InstallRoot"
Info 'Your local projects are not shared with other installs. This is NOT a production security audit.'
Ensure-Prerequisites
Ensure-Checkout $T3Path $T3Remote 'T3 Code'
if (-not (Test-Path (Join-Path $OverlayPath 'overlay\apps\server\src\mcp\toolkits\developer\tools.ts'))) {
    Ensure-Checkout $OverlayPath $OverlayRemote 'direct-MCP overlay'
} else { Info "Using direct-MCP overlay from $OverlayPath" }
Apply-Overlay $T3Path $OverlayPath
Configure-StableT3Server $T3Path ([bool]$watchServerEnabled)
$nodeModules = Join-Path $T3Path 'node_modules'
$dependenciesMarker = Join-Path $InstallRoot 'dependencies-installed.txt'
$typecheckMarker = Join-Path $InstallRoot 'typechecked.txt'
if ((-not (Test-Path $nodeModules)) -or (-not (Test-Path $dependenciesMarker))) {
    Info 'Installing T3 dependencies with vp install (first run).'
    Ensure-VpLifecycleCommand $T3Path
    Push-Location $T3Path
    try {
        & vp i
        if ($LASTEXITCODE -ne 0) {
            $installExit = $LASTEXITCODE
            $cmdLookup = (& cmd.exe /d /c 'where vp 2>NUL') -join ', '
            Fail "vp i failed (exit $installExit). cmd.exe resolves vp as: $cmdLookup. Inspect the pnpm prepare output above."
        }
        Write-Utf8 $dependenciesMarker (Get-Date -Format o)
    } finally { Pop-Location }
}
$registrationHash = (Get-FileHash (Join-Path $T3Path 'apps\server\src\mcp\McpHttpServer.ts') -Algorithm SHA256).Hash
$viteHash = (Get-FileHash (Join-Path $T3Path 'apps\web\vite.config.ts') -Algorithm SHA256).Hash
$toolkitDirectory = Join-Path $T3Path 'apps\server\src\mcp\toolkits\developer'
$toolkitHashes = Get-ChildItem -LiteralPath $toolkitDirectory -Filter '*.ts' -File |
    Sort-Object -Property Name |
    ForEach-Object { "$($_.Name):$((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash)" }
$typecheckSignature = "$registrationHash $viteHash $($toolkitHashes -join '|')"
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
    enableScripts = [bool]$EnableScripts
    watchServer = [bool]$watchServerEnabled
    ngrokHost    = if ($existing) { [string]$existing.ngrokHost } else { '' }
    ngrokUrl     = $selectedNgrokUrl
}
$flagsChanged = $existing -and (([bool]$existing.enableWrite -ne [bool]$EnableWrite) -or ([bool]$existing.enableScripts -ne [bool]$EnableScripts))
if ($flagsChanged -and (Test-Tcp $BackendPort)) {
    Fail "The Node backend is already listening on $BackendPort but its permissions have changed. Stop its terminal (Ctrl+C) and rerun this command so Node starts with the requested WRITE/EXEC flags."
}
if (-not $existing -and (Test-Tcp $BackendPort)) {
    Fail "A backend is already listening on $BackendPort. Stop the manually started T3 server before first use of this launcher; its Node environment variables cannot be verified."
}
# Persist flags in T3's gitignored .env.local. T3's own dev runner loads them
# regardless of the terminal used for direct 'vp run dev:server' launches.
Sync-McpServerEnvironment $T3Path ([bool]$EnableWrite) ([bool]$EnableScripts)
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
    if ($selectedNgrokUrl -and $public.TrimEnd('/') -ne $selectedNgrokUrl) {
        Fail "ngrok returned $public, but your configured static URL is $selectedNgrokUrl. Stop the mismatched tunnel and rerun."
    }
    if ($existing -and $existing.ngrokHost -and $existing.ngrokHost -ne $hostName) {
        Write-Warning "The ngrok hostname changed from $($existing.ngrokHost) to $hostName. Update the MCP connection URL in ChatGPT if necessary."
    }
    if ($settings.ngrokHost -ne $hostName) {
        if (Test-Tcp $WebPort) {
            Fail "The ngrok hostname is now $hostName but the Vite frontend is already running with a different allowed host. Stop its terminal and rerun to reload allowedHosts."
        }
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
    $urlFile = Join-Path $InstallRoot 'ChatGPT-MCP-URL.txt'
    Write-Utf8 $urlFile ($publicMcp + "`r`n")
    Info "Saved the current ChatGPT connection URL to $urlFile"
    try { Set-Clipboard -Value $publicMcp; Info 'Copied the MCP URL to the clipboard.' } catch { }
    $oauthVerified = $false
    try {
        [void](Assert-PublicOAuthMetadata -PublicOrigin $public)
        Info 'Public MCP resource and OAuth authorization-server metadata verified over HTTPS.'
        $oauthVerified = $true
    } catch {
        $ordinaryFailure = $_.Exception.Message
        Write-Warning "Public OAuth verification failed without ngrok-specific headers: $ordinaryFailure"
        try {
            [void](Assert-PublicOAuthMetadata -PublicOrigin $public -SkipNgrokWarning $true)
            Write-Warning 'OAuth metadata succeeds only when bypassing the ngrok browser warning. Normal browser approval may be blocked by the ngrok warning screen; do not assume ChatGPT OAuth works yet.'
        } catch {
            Write-Warning "Public OAuth verification also failed with the ngrok warning bypass: $($_.Exception.Message)"
        }
    }
    if (-not $oauthVerified) {
        Write-Warning 'Public OAuth is not verified. Check the two HTTPS responses before connecting ChatGPT:'
        Write-Host ("  curl.exe -i " + $public.TrimEnd('/') + '/.well-known/oauth-protected-resource/mcp')
        Write-Host ("  curl.exe -i " + $public.TrimEnd('/') + '/.well-known/oauth-authorization-server')
    }
}
Write-Host ''
Write-Host 'Next: finish T3 browser pairing, register your own local project, and add the MCP URL in the ChatGPT Business workspace.'
Write-Host "Permissions in the launched Node server: file writing=$($settings.enableWrite), scripts=$($settings.enableScripts)."
Write-Host "T3 Node server mode: $(if ($settings.watchServer) { 'watch (may restart)' } else { 'stable (no watch)' })."
Write-Host "T3 standalone Node launches load the same flags from the T3 .env.local file."
Write-Host 'ChatGPT still needs Full access OAuth approval for these MCP actions. Script execution should only be used with trusted workspaces.'
Write-Host 'Subsequent launches reuse this installation. Close the separate service windows to stop it.'