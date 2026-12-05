@echo off
chcp 65001 >nul
cd /d "%~dp0"
node install.js --uninstall %*
if %errorlevel% neq 0 (
    echo.
    echo [Failed] Please check the error above.
    pause
    exit /b %errorlevel%
)
echo.
timeout /t 3 >nul
