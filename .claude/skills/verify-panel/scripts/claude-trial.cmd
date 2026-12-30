@echo off
chcp 65001 >nul
title Agent Console trial: claude
node "%~dp0cli-trial.mjs" --agent claude %*
echo.
pause
