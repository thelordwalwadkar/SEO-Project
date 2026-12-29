@echo off
cd /d "%~dp0"
py -c "import openpyxl" 2>nul || py -m pip install -r requirements.txt
start "" http://localhost:8795
py build.py --serve
pause
