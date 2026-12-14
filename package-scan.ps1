$ErrorActionPreference='Stop'
Push-Location $PSScriptRoot
try {
    $jdk=Join-Path $env:JAVA_HOME 'bin'
    $ready=(New-Item -ItemType Directory -Force -Path '..\.cache\java5\rcscan').FullName
    $classes=(New-Item -ItemType Directory -Force -Path '..\.cache\java5\scan-launcher').FullName
    & "$jdk\javac.exe" -encoding UTF-8 -d $classes deploy/windows/ReviewLauncher.java
    if ($LASTEXITCODE -ne 0) {throw 'Failed to compile launcher'}
    & "$jdk\jar.exe" --create --file "$ready\launcher.jar" --main-class ReviewLauncher -C $classes ReviewLauncher.class -C $classes 'ReviewLauncher$1.class'
    if ($LASTEXITCODE -ne 0) {throw 'Failed to package launcher'}
    Copy-Item -LiteralPath 'backend/target/fleetdesk.jar' -Destination "$ready\fleetdesk.jar"
    python qa/stage.py
    if ($LASTEXITCODE -ne 0) {throw 'Failed to stage local test'}
} finally { Pop-Location }
