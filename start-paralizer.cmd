@echo off
REM repo-parallelizer — Windows server launcher
REM Starts the GUI server directly (no CLI menu). Suitable as a taskbar or desktop shortcut target.
REM Usage: start-paralizer.cmd
title Paralizer
cd /d "%~dp0"

REM Auto-setup: install dependencies and build if needed
if not exist "node_modules" (
    echo Installing dependencies...
    call npm install
    if errorlevel 1 (
        echo npm install failed.
        pause
        exit /b 1
    )
)

REM Rebuild when dist\ is missing or older than src\ (see scripts\ensure-build.js)
node scripts\ensure-build.js
if errorlevel 1 (
    pause
    exit /b 1
)

node dist\index.js serve %*

REM Keep the window open if the server exited with an error (e.g. port already in use)
if errorlevel 1 (
    echo.
    echo The server stopped with an error.
    pause
    exit /b 1
)
