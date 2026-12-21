@echo off
chcp 65001 >nul
rem ============================================================
rem  chipSea Windows environment setup (Global / Persistent)
rem  Usage: setenv_win.bat [OHOS_ROOT] [User/Machine]
rem  Machine 需要管理员权限；默认 User。
rem ============================================================

rem ---------- OHOS_ROOT ----------
if "%~1"=="" (
    set "OHOS_ROOT=%~dp0"
) else (
    set "OHOS_ROOT=%~1"
)
if "%OHOS_ROOT:~-1%"=="\" set "OHOS_ROOT=%OHOS_ROOT:~0,-1%"
rem --------- OHOS_ROOT 绝对化，并安全去掉末尾反斜杠；C:\ 不会被改成 C:。------------
if "%~1"=="" (
    for %%I in ("%~dp0.") do set "OHOS_ROOT=%%~fI"
) else (
    for %%I in ("%~1") do set "OHOS_ROOT=%%~fI"
)
if "%OHOS_ROOT:~-1%"=="\" if not "%OHOS_ROOT:~1,2%"==":\" set "OHOS_ROOT=%OHOS_ROOT:~0,-1%"

rem ---------- 作用域：User = 当前用户；Machine = 所有用户(需管理员) ----------
set "SCOPE=User"

rem ---------- Python ----------
set "OHOS_PYTHON=%OHOS_ROOT%\prebuilts\python\windows-x86\3.11.9\bin\python.exe"

if not exist "%OHOS_PYTHON%" for %%I in (python.exe) do if not "%%~$PATH:I"=="" set "OHOS_PYTHON=%%~$PATH:I"
if not exist "%OHOS_PYTHON%" set "OHOS_PYTHON="

rem ---------- ARM GNU toolchain ----------
set "OHOS_ARM_GNU_BIN=%OHOS_ROOT%\prebuilts\gcc\windows-x86\arm\arm-none-eabi-13.3.rel1\bin"
if not exist "%OHOS_ARM_GNU_BIN%\arm-none-eabi-gcc.exe" for %%I in (arm-none-eabi-gcc.exe) do if not "%%~$PATH:I"=="" set "OHOS_ARM_GNU_BIN=%%~dpI"
if not exist "%OHOS_ARM_GNU_BIN%\arm-none-eabi-gcc.exe" set "OHOS_ARM_GNU_BIN="
if defined OHOS_ARM_GNU_BIN if "%OHOS_ARM_GNU_BIN:~-1%"=="\" set "OHOS_ARM_GNU_BIN=%OHOS_ARM_GNU_BIN:~0,-1%"

rem ---------- ccache ----------
set "OHOS_CCACHE_BIN="
if exist "%OHOS_ROOT%\prebuilts\build-tools\windows-x86\bin\ccache.exe" set "OHOS_CCACHE_BIN=%OHOS_ROOT%\prebuilts\build-tools\windows-x86\bin"
if not defined OHOS_CCACHE_BIN for %%I in (ccache.exe) do if not "%%~$PATH:I"=="" set "OHOS_CCACHE_BIN=%%~dpI"
if defined OHOS_CCACHE_BIN if "%OHOS_CCACHE_BIN:~-1%"=="\" set "OHOS_CCACHE_BIN=%OHOS_CCACHE_BIN:~0,-1%"

rem ---------- ccache runtime ----------
if not defined CCACHE_BASE set "CCACHE_BASE=%OHOS_ROOT%"
if not defined CCACHE_MAXSIZE set "CCACHE_MAXSIZE=20G"

rem 作用域开关：User 不加参数；Machine 加 /m
if /i "%SCOPE%"=="Machine" (
    set "SETX_SCOPE=/m"
) else (
    set "SETX_SCOPE="
)

setx OHOS_ROOT        "%OHOS_ROOT%"        %SETX_SCOPE% >nul
if defined OHOS_PYTHON      setx OHOS_PYTHON      "%OHOS_PYTHON%"      %SETX_SCOPE% >nul
if defined OHOS_ARM_GNU_BIN setx OHOS_ARM_GNU_BIN "%OHOS_ARM_GNU_BIN%" %SETX_SCOPE% >nul
if defined OHOS_CCACHE_BIN  setx OHOS_CCACHE_BIN  "%OHOS_CCACHE_BIN%"  %SETX_SCOPE% >nul
setx CCACHE_BASE      "%CCACHE_BASE%"      %SETX_SCOPE% >nul
setx CCACHE_MAXSIZE   "%CCACHE_MAXSIZE%"   %SETX_SCOPE% >nul
setx PYTHONUTF8       1                    %SETX_SCOPE% >nul
setx PYTHONIOENCODING "utf-8"              %SETX_SCOPE% >nul
setx PYTHONDONTWRITEBYTECODE 1             %SETX_SCOPE% >nul

rem ---------- PATH 持久化：PowerShell 安全追加（带简单去重） ----------
set "TOOL_PATHS="
if defined OHOS_PYTHON for %%I in ("%OHOS_PYTHON%") do set "TOOL_PATHS=%%~dpI"
if exist "%OHOS_ROOT%\prebuilts\build-tools\windows-x86\bin" (
    set "TOOL_PATHS=%TOOL_PATHS%;%OHOS_ROOT%\prebuilts\build-tools\windows-x86\bin"
)
if defined OHOS_ARM_GNU_BIN set "TOOL_PATHS=%TOOL_PATHS%;%OHOS_ARM_GNU_BIN%"
if defined OHOS_CCACHE_BIN set "TOOL_PATHS=%TOOL_PATHS%;%OHOS_CCACHE_BIN%"

if defined TOOL_PATHS (
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
      "$scope='%SCOPE%';" ^
      "$add='%TOOL_PATHS%';" ^
      "$cur=[Environment]::GetEnvironmentVariable('Path',$scope);" ^
      "if(-not $cur){$cur=''};" ^
      "$arr=$cur -split ';' | Where-Object {$_ -ne ''};" ^
      "$new=$arr;" ^
      "foreach($p in ($add -split ';')){ if($p -and ($new -notcontains $p)){ $new += $p } };" ^
      "[Environment]::SetEnvironmentVariable('Path', ($new -join ';'), $scope)"
)

rem ============================================================
rem  当前会话立即生效（set，不影响持久化）
rem ============================================================
if defined OHOS_PYTHON for %%I in ("%OHOS_PYTHON%") do set "PATH=%%~dpI;%PATH%"
if exist "%OHOS_ROOT%\prebuilts\build-tools\windows-x86\bin" set "PATH=%OHOS_ROOT%\prebuilts\build-tools\windows-x86\bin;%PATH%"
if defined OHOS_ARM_GNU_BIN set "PATH=%OHOS_ARM_GNU_BIN%;%PATH%"
if defined OHOS_CCACHE_BIN set "PATH=%OHOS_CCACHE_BIN%;%PATH%"

rem ---------- encoding ----------
chcp 65001 >nul
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "PYTHONDONTWRITEBYTECODE=1"

echo [OHOS] 持久化作用域 : %SCOPE%
echo [OHOS] OHOS_ROOT      = %OHOS_ROOT%
echo [OHOS] OHOS_PYTHON    = %OHOS_PYTHON%
echo [OHOS] OHOS_ARM_GNU_BIN = %OHOS_ARM_GNU_BIN%
echo [OHOS] OHOS_CCACHE_BIN  = %OHOS_CCACHE_BIN%
echo [OHOS] 请新开一个 CMD 窗口验证全局持久化效果。
echo [OHOS] --- locate tools in current session ---
where gn.exe 2>nul
where ninja.exe 2>nul
where python.exe 2>nul
where arm-none-eabi-gcc.exe 2>nul
where ccache.exe 2>nul

echo ===== python --version
python --version 2>nul