@echo off
cd /d C:\Temp
"{{jlink_exe_path}}" -CommandFile C:\Temp\rtt_read.jlink -NoGUI 1 > C:\Temp\rtt_out.txt 2>&1
