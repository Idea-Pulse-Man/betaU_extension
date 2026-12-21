@echo off
rem Builds the betaU release into production\ (production\betaU = unpacked, production\betaU-<version>.zip = upload on romva).
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed or not on PATH. & goto :end)
node tools\build.mjs
if %errorlevel% neq 0 (echo. & echo Build FAILED.) else (echo. & echo Build done: %~dp0production)
:end
rem Keep the window open when double-clicked.
echo %cmdcmdline% | find /i "/c" >nul && pause
endlocal
