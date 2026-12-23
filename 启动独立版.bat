@echo off
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
  py -3 server_no_cache.py --open
) else (
  python server_no_cache.py --open
)
pause
