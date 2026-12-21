@echo off
rem DevEco Device Code: toolchain re-check.
rem The Environment page runs this file; it only locates a Node runtime and starts
rem toolchain-inspect.js that sits next to it. It is also safe to run by hand.
rem
rem Usage: toolchain-inspect.bat [--root <project dir>] [--format json|default]
rem Env:  DEVECO_NODE              node.exe (or an Electron binary with ELECTRON_RUN_AS_NODE)
rem       DEVECO_INSPECT_ROOT     project directory when --root is omitted
rem       DEVECO_INSPECT_ENV_PATHS directories added by the environment script, ';' separated
setlocal EnableExtensions

set "JS=%~dp0toolchain-inspect.js"
if not exist "%JS%" (
  echo {"ok":false,"data":null,"errors":["inspect script not found: %JS%"],"next_actions":[]}
  exit /b 1
)

set "NODE_BIN=%DEVECO_NODE%"
if not defined NODE_BIN (
  for /f "delims=" %%i in ('where node 2^>nul') do (
    if not defined NODE_BIN set "NODE_BIN=%%i"
  )
)
if not defined NODE_BIN (
  echo {"ok":false,"data":null,"errors":["Node.js not found: install Node.js, or run this script from DevEco Device Code"],"next_actions":[]}
  exit /b 1
)

"%NODE_BIN%" "%JS%" --format json %*
exit /b %ERRORLEVEL%
