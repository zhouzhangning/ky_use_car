@echo off
setlocal
pushd "%~dp0"
"runtime\bin\java.exe" -jar ding-launcher.jar --stop
popd
