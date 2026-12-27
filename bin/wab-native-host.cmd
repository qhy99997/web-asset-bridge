@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
set "NODE_BIN="
if exist "C:\Program Files\nodejs\node.exe" set "NODE_BIN=C:\Program Files\nodejs\node.exe"
if not defined NODE_BIN if exist "%APPDATA%\fnm\aliases\default\node.exe" set "NODE_BIN=%APPDATA%\fnm\aliases\default\node.exe"
if not defined NODE_BIN set "NODE_BIN=node"
"%NODE_BIN%" "%SCRIPT_DIR%wab-native-host.mjs" %*
