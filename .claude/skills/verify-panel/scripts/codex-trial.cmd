@echo off
chcp 65001 >nul
title Agent Console trial: codex
node "%~dp0cli-trial.mjs" --agent codex %*
echo.
pause
