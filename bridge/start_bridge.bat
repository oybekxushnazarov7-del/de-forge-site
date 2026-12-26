@echo off
title DE Forge Bridge
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
    py -3 de_forge_bridge.py %*
    goto done
)
where python >nul 2>nul
if %errorlevel%==0 (
    python de_forge_bridge.py %*
    goto done
)
echo Python was not found on this computer.
echo Install Python 3.11 or newer from https://www.python.org/downloads/ and tick "Add python.exe to PATH" in the installer.
:done
echo.
pause
