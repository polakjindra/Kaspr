@echo off
rem Double-click to set Kaspr up on this computer. Safe to run again.
setlocal
cd /d "%~dp0"
title Install Kaspr

where node >nul 2>nul
if errorlevel 1 goto nonode

node install.mjs
if errorlevel 1 goto failed
goto done

:nonode
echo.
echo Kaspr needs Node.js 22 or newer, and it is not installed.
where winget >nul 2>nul
if errorlevel 1 goto manual
set /p ANSWER=Install it now with winget? [y/N]
if /i not "%ANSWER%"=="y" goto manual
winget install OpenJS.NodeJS.LTS
echo.
echo Node.js is installed. Close this window and double-click "Install Kaspr" again,
echo so that Windows picks it up.
goto done

:manual
echo.
echo Get it from https://nodejs.org (the LTS version), then double-click this file again.
start "" https://nodejs.org
goto done

:failed
echo.
echo Setup stopped. The message above says why. You can run this file again.

:done
echo.
pause
endlocal
