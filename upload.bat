@echo off
rem Builds betaU (build.cmd) and uploads production\betaU-<version>.zip to romva (Upwork -> Tokens upload).
rem Another server: upload.bat http://localhost:4000  (or set ROMVA_URL).
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed or not on PATH. & goto :end)
node tools\build.mjs
if %errorlevel% neq 0 (echo. & echo Build FAILED, nothing uploaded. & goto :end)
echo.
node tools\upload.mjs %1
rem Any code but 0 is a failure (a crash gives a large or negative one, which "if errorlevel 1" missed).
if %errorlevel% neq 0 goto :end
echo.
echo Upload done.
:end
rem Keep the window open when double-clicked.
echo %cmdcmdline% | find /i "/c" >nul && pause
endlocal
