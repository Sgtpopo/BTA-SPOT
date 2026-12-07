@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

:: 1. Locate PHP executable
set "PHP_EXE="
where php >nul 2>&1
if %errorlevel%==0 (
    set "PHP_EXE=php"
) else (
    for %%P in (
        "C:\php\php.exe"
        "C:\xampp\php\php.exe"
    ) do (
        if exist %%P set "PHP_EXE=%%~P"
    )
    if not defined PHP_EXE (
        for /d %%D in ("C:\laragon\bin\php\php*") do (
            if exist "%%D\php.exe" set "PHP_EXE=%%D\php.exe"
        )
    )
    if not defined PHP_EXE (
        for /d %%D in ("C:\wamp64\bin\php\php*") do (
            if exist "%%D\php.exe" set "PHP_EXE=%%D\php.exe"
        )
    )
)

if not defined PHP_EXE (
    echo [ERROR] PHP was not found in PATH or common install folders.
    echo Please install PHP 8.1+ with pdo_pgsql, curl, gd, and fileinfo enabled.
    pause
    exit /b 1
)

:: 2. Create .env from .env.example if missing
if not exist ".env" (
    if exist ".env.example" (
        copy ".env.example" ".env" >nul
        echo Created .env from .env.example. Configure your PostgreSQL credentials in .env before signing in.
    )
)

:: 3. Start BTA-SPOT server
netstat -ano | findstr ":8000 " | findstr "LISTENING" >nul 2>&1
if errorlevel 1 (
    echo Starting BTA-SPOT on http://127.0.0.1:8000 ...
    start "BTA-SPOT Server (8000)" cmd /k ""%PHP_EXE%" -d upload_max_filesize=10M -d post_max_size=32M -d max_file_uploads=20 -S 127.0.0.1:8000 -t public public\router.php"
) else (
    echo BTA-SPOT is already listening on http://127.0.0.1:8000.
)

timeout /t 2 /nobreak >nul
start http://127.0.0.1:8000/

echo BTA-SPOT Portal: http://127.0.0.1:8000/
echo Close the server window when finished.
