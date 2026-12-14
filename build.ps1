[CmdletBinding()]
param([switch]$Offline,[string]$MavenRepo,[string]$NpmCache)
$ErrorActionPreference='Stop'
Push-Location $PSScriptRoot
try {
    $flags=@('ci','--ignore-scripts','--no-audit','--no-fund')
    $options=@('-B','-ntp','-f','backend/pom.xml')
    if ($Offline) {$options+='-o'; $flags+='--offline'}
    if ($MavenRepo) {$options+="-Dmaven.repo.local=$MavenRepo"}
    if ($NpmCache) {$flags+="--cache=$NpmCache"}
    Push-Location frontend
    try {
        & npm.cmd @flags
        if ($LASTEXITCODE -ne 0) {throw 'npm ci failed'}
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) {throw 'Frontend failed'}
    } finally {Pop-Location}
    if (Test-Path -LiteralPath backend/target) { $options+='clean' }
    & mvn.cmd @options package
    if ($LASTEXITCODE -ne 0) {throw 'Backend failed'}
    Get-FileHash -LiteralPath backend/target/fleetdesk.jar
} finally { Pop-Location }
