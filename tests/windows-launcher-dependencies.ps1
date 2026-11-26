#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path (Split-Path $PSScriptRoot -Parent) 'start.ps1'), [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'Invalid launcher syntax.' }
$definition = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-T3DependencySignature' }, $true)
. ([ScriptBlock]::Create($definition.Extent.Text))
$root = Join-Path ([System.IO.Path]::GetTempPath()) ('t3-dependencies-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
try {
    [System.IO.File]::WriteAllText((Join-Path $root 'pnpm-lock.yaml'), 'version: old')
    $first = Get-T3DependencySignature $root
    if ($first -cne (Get-T3DependencySignature $root)) { throw 'Unchanged dependencies must reuse their marker.' }
    [System.IO.File]::WriteAllText((Join-Path $root 'pnpm-lock.yaml'), 'version: new')
    if ($first -ceq (Get-T3DependencySignature $root)) { throw 'An upstream lockfile update must invalidate installed dependencies.' }
    if ($first -ceq (Get-T3DependencySignature ($root + '-other'))) { throw 'A dependency marker must belong to one checkout.' }
    Write-Host 'Dependency cache invalidation tests passed.'
} finally {
    $resolved = [System.IO.Path]::GetFullPath($root)
    if (-not $resolved.StartsWith([System.IO.Path]::GetTempPath(), [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe test cleanup.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
