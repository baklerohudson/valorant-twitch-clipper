@echo off
title VTC - Valorant Twitch Clipper
cd /d "%~dp0"
node scripts\launch-app.mjs
if errorlevel 1 (
  echo.
  echo VTC failed to start. Press any key to close.
  pause >nul
)
