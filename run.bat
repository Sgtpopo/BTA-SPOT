@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

:: 1. Find PHP executable automatically
set "PHP_EXE="
where php >nul 2>&1
if %errorlevel%==0 (
    set "PHP_EXE=php"
) else (
    for %%P in (
        "D:\php\php.exe"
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
    echo Please install PHP 8.0+ or add php.exe to your system PATH.
    pause
    exit /b 1
)

echo Using PHP: %PHP_EXE%

:: 2. Create .env from .env.example if missing
if not exist ".env" (
    if exist ".env.example" (
        copy ".env.example" ".env" >nul
        echo Created .env from .env.example. Make sure your PostgreSQL credentials are set in .env.
    )
)

:: 2b. If local project PostgreSQL cluster (.temp-db\pgdata) is configured on 55432, ensure it is running
findstr /c:"DB_PORT=55432" ".env" >nul 2>&1
if %errorlevel%==0 (
    if exist ".temp-db\pgdata" (
        set "PG_CTL=D:\Postgre\bin\pg_ctl.exe"
        where pg_ctl >nul 2>&1 && set "PG_CTL=pg_ctl"
        if exist "!PG_CTL!" (
            "!PG_CTL!" -D ".temp-db\pgdata" status >nul 2>&1
            if errorlevel 1 (
                echo Starting local PostgreSQL on 127.0.0.1:55432 ...
                "!PG_CTL!" -D ".temp-db\pgdata" -l ".temp-db\pg.log" -o "-p 55432 -h 127.0.0.1" start
            ) else (
                echo Local PostgreSQL is already running on 127.0.0.1:55432.
            )
        )
    )
)

:: 2c. If local semantic matching stub (:8100) is configured and present, ensure it is running
findstr /c:"SEMANTIC_SERVICE_URL=http://127.0.0.1:8100" ".env" >nul 2>&1
if %errorlevel%==0 (
    if exist ".temp-services\temp_semantic_stub.py" (
        netstat -ano | findstr ":8100 " | findstr "LISTENING" >nul 2>&1
        if errorlevel 1 (
            set "PY_EXE=C:\Python315\python.exe"
            where python >nul 2>&1 && set "PY_EXE=python"
            echo Starting semantic matching stub on http://127.0.0.1:8100 ...
            start "BTA-SPOT Semantic Stub (8100)" cmd /k ""!PY_EXE!" ".temp-services\temp_semantic_stub.py""
        ) else (
            echo Semantic matching stub is already listening on 127.0.0.1:8100.
        )
    )
)

:: 3. Start unified BTA-SPOT PHP server
netstat -ano | findstr ":8000 " | findstr "LISTENING" >nul 2>&1
if errorlevel 1 (
    echo Starting BTA-SPOT Server on http://127.0.0.1:8000 ...
    start "BTA-SPOT Server (8000)" cmd /k ""%PHP_EXE%" -d upload_max_filesize=10M -d post_max_size=32M -d max_file_uploads=20 -S 127.0.0.1:8000 -t public public\router.php"
) else (
    echo BTA-SPOT Server is already listening on 127.0.0.1:8000.
)

timeout /t 2 /nobreak >nul
start http://127.0.0.1:8000/

echo BTA-SPOT Portal: http://127.0.0.1:8000/
echo Close the server window when finished.
