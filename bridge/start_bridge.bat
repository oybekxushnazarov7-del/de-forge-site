@echo off
title DE Forge Bridge
cd /d "%~dp0"
rem Use the first Python that really starts (an uninstalled version can leave a broken launcher entry behind).
set "PYEXE="
py -3 -c "import sys" >nul 2>nul && goto use_py
python -c "import sys" >nul 2>nul && set "PYEXE=python"
if defined PYEXE goto use_exe
for /d %%D in ("%LocalAppData%\Programs\Python\Python3*" "%LocalAppData%\Python\pythoncore-3*" "%ProgramFiles%\Python3*" "C:\Python3*") do (
    "%%~D\python.exe" -c "import sys" >nul 2>nul && set "PYEXE=%%~D\python.exe"
)
if defined PYEXE goto use_exe
echo Python was not found on this computer.
echo Install Python 3.11 or newer from https://www.python.org/downloads/ and tick "Add python.exe to PATH" in the installer.
goto done
:use_py
py -3 de_forge_bridge.py %*
goto done
:use_exe
"%PYEXE%" de_forge_bridge.py %*
:done
echo.
pause
