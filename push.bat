@echo off
cd /d "%~dp0"
echo ================================
echo   Push local code to GitHub
echo ================================

rem Step 1: commit any working-tree changes first.
git add -A
git diff --cached --quiet
if %errorlevel% equ 0 goto check
git commit -m "update %date:~0,10% %time:~0,5%"
if errorlevel 1 goto fail

:check
rem Step 2: then look for unpushed commits.
rem Checking only the staging area is not enough: changes may already be
rem committed, so the staging area is empty while commits still sit locally.
set AHEAD=0
for /f %%i in ('git rev-list --count origin/main..HEAD 2^>nul') do set AHEAD=%%i
if "%AHEAD%"=="0" goto nothing

git push origin main
if errorlevel 1 goto fail
echo.
echo [OK] Pushed %AHEAD% commit(s) to GitHub.
echo.
pause
exit /b 0

:nothing
echo [i] Nothing to push. Already up to date.
echo.
pause
exit /b 0

:fail
echo.
echo [FAIL] Push failed. Check your network or SSH key.
echo.
pause
exit /b 1
