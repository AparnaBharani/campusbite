@echo off
setlocal
cd /d "%~dp0"

echo Starting the Campus Connect React/Vite + FastAPI app (ports 5173 and 8000).
echo Do not use root "npm start" for this flow; that starts the separate legacy Express app on port 3000.

if not exist backend\.venv\Scripts\python.exe (
    echo Creating an isolated Campus Connect Python environment...
    python -m venv backend\.venv
    if errorlevel 1 exit /b 1
)

echo Installing Campus Connect backend dependencies into backend\.venv...
call backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
if errorlevel 1 exit /b %errorlevel%

echo Installing Campus Connect frontend dependencies from its lockfile...
call npm ci --prefix frontend
if errorlevel 1 exit /b %errorlevel%

findstr /C:"15433" backend\.env >nul 2>&1
if not errorlevel 1 (
    echo Detected local private DB on port 15433; starting it via setup_local.py...
    call backend\.venv\Scripts\python.exe backend\setup_local.py db --start-only
) else (
    echo Using DATABASE_URL from backend\.env (skipping port 15433 private DB starter).
)

echo Starting FastAPI at http://localhost:8000
start "Campus Connect Backend" /D "%~dp0" cmd /k "backend\.venv\Scripts\python.exe -m uvicorn main:app --app-dir backend --host 0.0.0.0 --port 8000"
echo Starting Vite at http://localhost:5173
start "Campus Connect Frontend" /D "%~dp0frontend" cmd /k "npm run dev -- --host 0.0.0.0"
echo Both server windows have been opened.
endlocal
