<#
.SYNOPSIS
RAM-safe PowerShell wrapper for ts-rails-audit.

.DESCRIPTION
Detects live available RAM, sets NODE_OPTIONS --max-old-space-size, refuses to
launch under critically low RAM, builds dist/ lazily if node_modules exists,
and adds --low-memory on low-memory profiles unless overridden.
All wrapper notices are written to stderr so stdout stays clean for structured output.
#>

[CmdletBinding(PositionalBinding = $false)]
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$AuditArgs = @()
)

$ErrorActionPreference = 'Stop'
$CriticalAvailMb = 384

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$SkillDir = (Resolve-Path (Join-Path $ScriptDir '..')).Path
$CliEntry = Join-Path $SkillDir 'scripts\ts-rails-audit.cjs'
$BuiltCli = Join-Path $SkillDir 'dist\tool\src\cli.js'

function Write-Notice {
  param([string]$Message)
  [Console]::Error.WriteLine($Message)
}

function Clamp-Int {
  param([int]$Value, [int]$Min, [int]$Max)
  if ($Value -lt $Min) { return $Min }
  if ($Value -gt $Max) { return $Max }
  return $Value
}

function Get-SystemMemoryMb {
  try {
    $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
    $totalMb = [int][math]::Floor($os.TotalVisibleMemorySize / 1024)
    $availMb = [int][math]::Floor($os.FreePhysicalMemory / 1024)
    return @{ TotalMb = $totalMb; AvailMb = $availMb }
  } catch {
    return @{ TotalMb = 0; AvailMb = 0 }
  }
}

function Get-MemoryProfile {
  param([int]$TotalMb, [int]$AvailMb)
  if ($TotalMb -le 0 -or $AvailMb -le 0) {
    return @{ Profile = 'medium'; HeapMb = 1024; RecommendedJobs = 2 }
  }
  $quarter = [int][math]::Floor($AvailMb / 4)
  if ($AvailMb -lt 2048 -or $TotalMb -le 8192) {
    return @{ Profile = 'low'; HeapMb = (Clamp-Int $quarter 256 512); RecommendedJobs = 1 }
  }
  if ($AvailMb -lt 6144) {
    return @{ Profile = 'medium'; HeapMb = (Clamp-Int $quarter 512 1024); RecommendedJobs = 2 }
  }
  return @{ Profile = 'high'; HeapMb = (Clamp-Int $quarter 1024 2048); RecommendedJobs = 4 }
}

if (-not (Test-Path -LiteralPath $CliEntry)) {
  Write-Notice "Error: audit entry point not found at $CliEntry"
  exit 1
}

$mem = Get-SystemMemoryMb
$prof = Get-MemoryProfile -TotalMb $mem.TotalMb -AvailMb $mem.AvailMb
$heapMb = $prof.HeapMb

if ($env:TS_RAILS_MAX_MEM_MB) {
  $parsed = 0
  if (-not [int]::TryParse($env:TS_RAILS_MAX_MEM_MB, [ref]$parsed) -or $parsed -lt 64) {
    Write-Notice 'Error: TS_RAILS_MAX_MEM_MB must be an integer >= 64.'
    exit 64
  }
  $heapMb = $parsed
}

if ($env:TS_RAILS_PRINT_MEMORY -eq '1') {
  Write-Notice ("total_mb={0} avail_mb={1} profile={2} heap_mb={3} recommended_jobs={4}" -f $mem.TotalMb, $mem.AvailMb, $prof.Profile, $heapMb, $prof.RecommendedJobs)
  exit 0
}

$hasHelp = $AuditArgs -contains '-h' -or $AuditArgs -contains '--help'
$hasMode = ($AuditArgs | Where-Object { $_ -eq '--mode' -or $_ -like '--mode=*' }).Count -gt 0
$hasMaxMem = ($AuditArgs | Where-Object { $_ -eq '--max-memory-mb' -or $_ -like '--max-memory-mb=*' }).Count -gt 0
$hasLowMem = $AuditArgs -contains '--low-memory'
$subcmd = if ($AuditArgs.Count -gt 0) { $AuditArgs[0] } else { '' }

if (-not $hasHelp -and $env:TS_RAILS_FORCE_MEM -ne '1' -and $mem.AvailMb -gt 0 -and $mem.AvailMb -lt $CriticalAvailMb) {
  Write-Notice ("Error: only {0} MB RAM available (minimum {1} MB to launch Node safely)." -f $mem.AvailMb, $CriticalAvailMb)
  Write-Notice 'Free memory and retry, or set $env:TS_RAILS_FORCE_MEM="1" to override.'
  exit 75
}

$runtimePref = if ($env:TS_RAILS_RUNTIME) { $env:TS_RAILS_RUNTIME.ToLowerInvariant() } else { 'auto' }
$selectedRuntime = ''
switch ($runtimePref) {
  'auto' {
    if (Get-Command node -ErrorAction SilentlyContinue) { $selectedRuntime = 'node' }
    elseif (Get-Command deno -ErrorAction SilentlyContinue) { $selectedRuntime = 'deno' }
  }
  'node' { if (Get-Command node -ErrorAction SilentlyContinue) { $selectedRuntime = 'node' } }
  'deno' { if (Get-Command deno -ErrorAction SilentlyContinue) { $selectedRuntime = 'deno' } }
  default {
    Write-Notice "Error: TS_RAILS_RUNTIME must be auto, node, or deno (got $runtimePref)."
    exit 64
  }
}
if (-not $selectedRuntime) {
  Write-Notice "Error: neither node nor deno found for TS_RAILS_RUNTIME=$runtimePref."
  exit 127
}

if (-not $hasHelp -and -not (Test-Path -LiteralPath $BuiltCli)) {
  if ($selectedRuntime -eq 'node' -and (Test-Path -LiteralPath (Join-Path $SkillDir 'node_modules')) -and (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Notice "[ts-rails] Building auditor inside $SkillDir..."
    $env:NODE_OPTIONS = "--max-old-space-size=$heapMb"
    & npm --prefix $SkillDir run build 1>&2
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  } else {
    Write-Notice "Error: auditor dependencies/build missing in $SkillDir."
    Write-Notice "Run: Set-Location '$SkillDir'; npm ci --ignore-scripts; npm run build"
    exit 1
  }
}

if ($mem.TotalMb -gt 0 -and $mem.AvailMb -gt 0) {
  Write-Notice ("[ts-rails] RAM: {0} MB free / {1} MB total | profile={2} | heap={3} MB | runtime={4} | recommended -j {5}" -f $mem.AvailMb, $mem.TotalMb, $prof.Profile, $heapMb, $selectedRuntime, $prof.RecommendedJobs)
} else {
  Write-Notice ("[ts-rails] RAM: unknown | profile={0} | heap={1} MB | runtime={2} | recommended -j {3}" -f $prof.Profile, $heapMb, $selectedRuntime, $prof.RecommendedJobs)
}

$finalArgs = @($AuditArgs)
$skipMemFlags = @('gate', 'trace', 'deps', 'deno-perms', 'db-check', 'env-check', 'rules', 'explain', 'doctor', 'init', 'watch', 'mcp') -contains $subcmd
if (-not $hasHelp -and -not $skipMemFlags) {
  if (-not $hasMaxMem) { $finalArgs += @('--max-memory-mb', "$heapMb") }
  if ($prof.Profile -eq 'low' -and -not $hasMode -and -not $hasLowMem) {
    Write-Notice '[ts-rails] Low-memory profile: adding --low-memory to stay in syntax mode.'
    $finalArgs += '--low-memory'
  }
}

if ($selectedRuntime -eq 'deno') {
  & deno run --no-prompt --allow-read --allow-env --allow-write --allow-run "--v8-flags=--max-old-space-size=$heapMb" $CliEntry @finalArgs
  exit $LASTEXITCODE
}

if ($env:NODE_OPTIONS) {
  $env:NODE_OPTIONS = "$($env:NODE_OPTIONS) --max-old-space-size=$heapMb"
} else {
  $env:NODE_OPTIONS = "--max-old-space-size=$heapMb"
}

& node $CliEntry @finalArgs
exit $LASTEXITCODE
