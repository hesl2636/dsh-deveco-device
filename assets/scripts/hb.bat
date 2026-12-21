@echo off
setlocal EnableExtensions

if "%~1"=="" (
  echo [OHOS_ERROR] usage: %~nx0 ^<OHOS_ROOT^> [hb-args...]
  echo [OHOS_ERROR]        or: %~nx0 build [hb-args...] ^(OHOS_ROOT = this script's dir^)
  echo [OHOS_ERROR] e.g.   %~nx0 D:\openharmony build -f
  exit /b 1
)

if /i "%~1"=="build" (
  rem first arg is an hb subcommand: default OHOS_ROOT to this script's directory
  set "OHOS_ROOT=%~dp0"
) else (
  set "OHOS_ROOT=%~1"
  shift
)

:: normalize to an absolute path (the cwd changes below)
for %%I in ("%OHOS_ROOT%") do set "OHOS_ROOT=%%~fI"
if "%OHOS_ROOT:~-1%"=="\" set "OHOS_ROOT=%OHOS_ROOT:~0,-1%"

if not exist "%OHOS_ROOT%\" (
  echo [OHOS_ERROR] OHOS_ROOT not found: %OHOS_ROOT%
  exit /b 1
)

:: shift does not update %*, so rebuild the remaining arguments
set "HB_ARGS="
:collect_args
if "%~1"=="" goto :run
set "HB_ARGS=%HB_ARGS% %~1"
shift
goto :collect_args
:run

pushd "%OHOS_ROOT%"
"%OHOS_ROOT%\prebuilts\python\windows-x86\3.11.9\bin\python.exe" "%OHOS_ROOT%\build\hb\hb\__main__.py" %HB_ARGS%
set "OHOS_RC=%ERRORLEVEL%"
popd

exit /b %OHOS_RC%