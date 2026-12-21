@echo off
cd /d C:\Temp
"{{jlink_exe_path}}" -CommandFile C:\Temp\flash.jlink -NoGUI 1
echo === WAIT {{wait_sec}}s ===
timeout /t {{wait_sec}} /nobreak >nul
echo === DIAG ===
"{{jlink_exe_path}}" -CommandFile C:\Temp\diag.jlink -NoGUI 1 > C:\Temp\diag.txt 2>&1
echo === DONE ===
