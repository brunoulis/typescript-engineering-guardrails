<#
.SYNOPSIS
Universal one-command, memory-safe installer for typescript-engineering-guardrails.
#>

[CmdletBinding()]
param(
  [switch]$Global,
  [string]$Project = '',
  [string[]]$Agent = @(),
  [switch]$All,
  [switch]$Copy,
  [switch]$WithTool,
  [int]$MaxMemoryMb = 0,
  [string]$Ref = $(if ($env:TS_RAILS_REF) { $env:TS_RAILS_REF } else { 'main' }),
  [string]$Source = $(if ($env:TS_RAILS_SOURCE) { $env:TS_RAILS_SOURCE } else { '' }),
  [switch]$DryRun,
  [switch]$ListAgents,
  [switch]$Uninstall,
  [switch]$Force,
  [switch]$Help
)

$ErrorActionPreference = 'Stop'
$SkillName = 'typescript-engineering-guardrails'
$RepoOwner = 'brunoulis'
$RepoName = 'typescript-engineering-guardrails'
$MinToolAvailMb = 768
$ManifestName = '.install-manifest'
$AllAgents = @('agents', 'claude-code', 'cursor', 'gemini-cli', 'opencode', 'windsurf', 'copilot', 'hermes', 'roo', 'cline')

if ($Help) {
  Write-Host @"
Install $SkillName (universal, memory-safe).
Flags: -Global | -Project [dir] | -Agent <list> | -All | -Copy | -WithTool | -MaxMemoryMb <MB>
       -Ref <git-ref> | -Source <dir> | -DryRun | -ListAgents | -Uninstall | -Force | -Help
Env:   TS_RAILS_SCOPE, TS_RAILS_PROJECT, TS_RAILS_AGENTS, TS_RAILS_ALL, TS_RAILS_COPY,
       TS_RAILS_WITH_TOOL, TS_RAILS_REF, TS_RAILS_SOURCE, TS_RAILS_MAX_MEM_MB, TS_RAILS_FORCE
"@
  exit 0
}

$Scope = if ($Project) { 'project' } elseif ($env:TS_RAILS_SCOPE -eq 'project') { 'project' } else { 'global' }
$ProjectDir = if ($Project) { (Resolve-Path $Project).Path } elseif ($env:TS_RAILS_PROJECT) { (Resolve-Path $env:TS_RAILS_PROJECT).Path } else { (Get-Location).Path }
$HomeDir = [Environment]::GetFolderPath('UserProfile')
$Xdg = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $HomeDir '.config' }
$HermesHome = if ($env:HERMES_HOME) { $env:HERMES_HOME } else { Join-Path $HomeDir '.hermes' }

function Normalize-Agent([string]$Name) {
  switch ($Name.ToLowerInvariant()) {
    'agents' { 'agents' } 'codex' { 'agents' } 'antigravity' { 'agents' }
    'claude' { 'claude-code' } 'claude-code' { 'claude-code' }
    'cursor' { 'cursor' }
    'gemini' { 'gemini-cli' } 'gemini-cli' { 'gemini-cli' }
    'opencode' { 'opencode' }
    'windsurf' { 'windsurf' }
    'copilot' { 'copilot' } 'github-copilot' { 'copilot' }
    'hermes' { 'hermes' } 'hermes-agent' { 'hermes' }
    'roo' { 'roo' } 'roo-code' { 'roo' }
    'cline' { 'cline' }
    default { '' }
  }
}

function Get-AgentTarget([string]$Name) {
  if ($Scope -eq 'project') {
    switch ($Name) {
      'agents' { Join-Path $ProjectDir ".agents\skills\$SkillName" }
      'claude-code' { Join-Path $ProjectDir ".claude\skills\$SkillName" }
      'cursor' { Join-Path $ProjectDir ".cursor\skills\$SkillName" }
      'gemini-cli' { Join-Path $ProjectDir ".gemini\skills\$SkillName" }
      'opencode' { Join-Path $ProjectDir ".opencode\skills\$SkillName" }
      'windsurf' { Join-Path $ProjectDir ".windsurf\skills\$SkillName" }
      'copilot' { Join-Path $ProjectDir ".github\skills\$SkillName" }
      'hermes' { Join-Path $ProjectDir ".hermes\skills\$SkillName" }
      'roo' { Join-Path $ProjectDir ".roo\skills\$SkillName" }
      'cline' { Join-Path $ProjectDir ".cline\skills\$SkillName" }
    }
  } else {
    switch ($Name) {
      'agents' { Join-Path $HomeDir ".agents\skills\$SkillName" }
      'claude-code' { Join-Path $HomeDir ".claude\skills\$SkillName" }
      'cursor' { Join-Path $HomeDir ".cursor\skills\$SkillName" }
      'gemini-cli' { Join-Path $HomeDir ".gemini\skills\$SkillName" }
      'opencode' { Join-Path $Xdg "opencode\skills\$SkillName" }
      'windsurf' { Join-Path $HomeDir ".codeium\windsurf\skills\$SkillName" }
      'copilot' { Join-Path $HomeDir ".copilot\skills\$SkillName" }
      'hermes' { Join-Path $HermesHome "skills\$SkillName" }
      'roo' { Join-Path $HomeDir ".roo\skills\$SkillName" }
      'cline' { Join-Path $HomeDir ".cline\skills\$SkillName" }
    }
  }
}

function Copy-Payload([string]$Src, [string]$Dst) {
  New-Item -ItemType Directory -Path $Dst -Force | Out-Null
  $items = @('SKILL.md', 'engineering-guide.md', 'INSTALL.md', 'LICENSE', 'README.md', 'package.json', 'package-lock.json', 'tsconfig.json', 'modes', 'references', 'templates', 'contracts', 'scripts', 'tool')
  foreach ($item in $items) {
    $from = Join-Path $Src $item
    if (Test-Path -LiteralPath $from) {
      Copy-Item -LiteralPath $from -Destination (Join-Path $Dst $item) -Recurse -Force
    }
  }
  foreach ($drop in @('node_modules', 'dist', 'assets', 'examples', 'docs', '.git')) {
    $p = Join-Path $Dst $drop
    if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force }
  }
}

if ($ListAgents) {
  foreach ($a in $AllAgents) { Write-Host ("{0,-12} {1}" -f $a, (Get-AgentTarget $a)) }
  exit 0
}

$CanonicalDir = Get-AgentTarget 'agents'
$ManifestPath = Join-Path $CanonicalDir $ManifestName

if ($Uninstall) {
  if (Test-Path -LiteralPath $ManifestPath) {
    foreach ($line in Get-Content -LiteralPath $ManifestPath) {
      if ($line -and (Test-Path -LiteralPath $line)) {
        if ($DryRun) { Write-Host "[dry-run] Would remove $line" }
        else { Remove-Item -LiteralPath $line -Recurse -Force; Write-Host "Removed $line" }
      }
    }
  }
  if (Test-Path -LiteralPath $CanonicalDir) {
    if ($DryRun) { Write-Host "[dry-run] Would remove $CanonicalDir" }
    else { Remove-Item -LiteralPath $CanonicalDir -Recurse -Force; Write-Host "Removed $CanonicalDir" }
  }
  exit 0
}

$Selected = New-Object System.Collections.Generic.List[string]
if ($All -or $env:TS_RAILS_ALL -eq '1') {
  foreach ($a in $AllAgents) { $Selected.Add($a) }
} elseif ($Agent.Count -gt 0 -or $env:TS_RAILS_AGENTS) {
  $raw = @()
  foreach ($item in $Agent) { $raw += ($item -split ',') }
  if ($env:TS_RAILS_AGENTS) { $raw += ($env:TS_RAILS_AGENTS -split ',') }
  foreach ($r in $raw) {
    $n = Normalize-Agent $r.Trim()
    if (-not $n) { throw "Unknown agent: $r" }
    if (-not $Selected.Contains($n)) { $Selected.Add($n) }
  }
} else {
  $Selected.Add('agents')
}
if (-not $Selected.Contains('agents')) { $Selected.Add('agents') }

$AvailMb = 0
try {
  $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
  $AvailMb = [int][math]::Floor($os.FreePhysicalMemory / 1024)
} catch { $AvailMb = 0 }

$HeapMb = if ($MaxMemoryMb -ge 64) { $MaxMemoryMb } elseif ($AvailMb -gt 0 -and $AvailMb -lt 2048) { 512 } elseif ($AvailMb -gt 0 -and $AvailMb -lt 6144) { 1024 } else { 1024 }

if ($DryRun) {
  Write-Host "[dry-run] Canonical dir: $CanonicalDir (avail=${AvailMb}MB, heap=${HeapMb}MB)"
  foreach ($a in $Selected) { if ($a -ne 'agents') { Write-Host "[dry-run] Target ($a): $(Get-AgentTarget $a)" } }
  exit 0
}

$TmpRoot = $null
try {
  if ($Source) {
    $PayloadSrc = (Resolve-Path $Source).Path
  } else {
    $TmpRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("ts-rails-install-" + [System.Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $TmpRoot -Force | Out-Null
    $ZipPath = Join-Path $TmpRoot 'repo.zip'
    Invoke-WebRequest -Uri "https://codeload.github.com/$RepoOwner/$RepoName/zip/$Ref" -OutFile $ZipPath -UseBasicParsing
    Expand-Archive -Path $ZipPath -DestinationPath $TmpRoot -Force
    $Extracted = Get-ChildItem -Path $TmpRoot -Directory | Select-Object -First 1
    if (-not $Extracted -or -not (Test-Path -LiteralPath (Join-Path $Extracted.FullName 'SKILL.md'))) { throw 'Downloaded archive missing SKILL.md' }
    $PayloadSrc = $Extracted.FullName
  }

  if ((Test-Path -LiteralPath $CanonicalDir) -and -not (Test-Path -LiteralPath $ManifestPath) -and -not $Force) {
    throw "$CanonicalDir already exists and is not managed by this installer. Pass -Force to overwrite."
  }
  if (Test-Path -LiteralPath $CanonicalDir) { Remove-Item -LiteralPath $CanonicalDir -Recurse -Force }
  Copy-Payload -Src $PayloadSrc -Dst $CanonicalDir
  Set-Content -LiteralPath $ManifestPath -Value '' -Encoding UTF8

  $Managed = New-Object System.Collections.Generic.List[string]
  foreach ($a in $Selected) {
    if ($a -eq 'agents') { continue }
    $Target = Get-AgentTarget $a
    if (Test-Path -LiteralPath $Target) {
      if ($Force) { Remove-Item -LiteralPath $Target -Recurse -Force }
      else { Write-Warning "Skipping existing path: $Target (pass -Force to replace)"; continue }
    }
    $Parent = Split-Path -Parent $Target
    New-Item -ItemType Directory -Path $Parent -Force | Out-Null
    if ($Copy -or $env:TS_RAILS_COPY -eq '1') {
      Copy-Payload -Src $CanonicalDir -Dst $Target
    } else {
      New-Item -ItemType Junction -Path $Target -Target $CanonicalDir | Out-Null
    }
    $Managed.Add($Target)
  }
  Set-Content -LiteralPath $ManifestPath -Value $Managed -Encoding UTF8

  if ($WithTool -or $env:TS_RAILS_WITH_TOOL -eq '1') {
    if (-not $Force -and $AvailMb -gt 0 -and $AvailMb -lt $MinToolAvailMb) {
      Write-Warning "Only $AvailMb MB free RAM (< $MinToolAvailMb MB); skipping tool build."
    } elseif ((Get-Command node -ErrorAction SilentlyContinue) -and (Get-Command npm -ErrorAction SilentlyContinue)) {
      $env:NODE_OPTIONS = "--max-old-space-size=$HeapMb"
      & npm --prefix $CanonicalDir ci --ignore-scripts
      if ($LASTEXITCODE -ne 0) { throw "npm ci failed ($LASTEXITCODE)" }
      & npm --prefix $CanonicalDir run build
      if ($LASTEXITCODE -ne 0) { throw "npm run build failed ($LASTEXITCODE)" }
    } else {
      Write-Warning 'node/npm not found on PATH; skipping tool build.'
    }
  }
  Write-Host "Installed $SkillName to $CanonicalDir"
} finally {
  if ($TmpRoot -and (Test-Path -LiteralPath $TmpRoot)) {
    Remove-Item -LiteralPath $TmpRoot -Recurse -Force
  }
}
