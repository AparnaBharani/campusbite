@echo off
setlocal
cd /d "%~dp0"

echo Installing Campus Connect backend dependencies...
python -m pip install -r backend\requirements.txt
if errorlevel 1 exit /b %errorlevel%

echo Installing Campus Connect frontend dependencies...
call npm --prefix frontend install
if errorlevel 1 exit /b %errorlevel%

echo Starting FastAPI at http://localhost:8000
start "Campus Connect Backend" /D "%~dp0" cmd /k "python -m uvicorn main:app --app-dir backend --host 0.0.0.0 --port 8000"
echo Starting Vite at http://localhost:5173
start "Campus Connect Frontend" /D "%~dp0frontend" cmd /k "npm run dev -- --host 0.0.0.0"
echo Both server windows have been opened.
endlocal
