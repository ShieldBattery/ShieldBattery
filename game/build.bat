@rem Main ways to call this are "build.bat debug" and "build.bat release".
@rem Builds the 64-bit DLL (what the app injects by default) unless "x86" is
@rem passed to build the 32-bit one instead.
@echo off

SETLOCAL
set startdir=%CD%
set scriptroot=%~dp0

@rem Arguments
set cargoflags=
set target=--target x86_64-pc-windows-msvc
set is64=1

:next-arg
if "%1"=="" goto args-done
if /i "%1"=="debug"         set cargoflags=&goto arg-ok
if /i "%1"=="release"       set cargoflags=--release&goto arg-ok
if /i "%1"=="x86_64"        set target=--target x86_64-pc-windows-msvc&set is64=1&goto arg-ok
if /i "%1"=="x86"           set target=--target i686-pc-windows-msvc&set is64=0&goto arg-ok

echo Warning: ignoring invalid command line option `%1`.

:arg-ok
shift
goto next-arg

:args-done

@rem init dist directory and it's files excluding the Rust DLL
if not exist "%scriptroot%\dist" mkdir "%scriptroot%\dist"
if not exist "%scriptroot%\dist\d3dcompiler_47.dll" (
  if exist "%ProgramFiles(x86)%\Windows Kits\8.1\Redist\D3D\x86\d3dcompiler_47.dll" (
    xcopy "%ProgramFiles(x86)%\Windows Kits\8.1\Redist\D3D\x86\d3dcompiler_47.dll" "%scriptroot%\dist" /y /f /c
  ) else (
    if exist "%ProgramFiles(x86)%\Windows Kits\10\Redist\D3D\x86\d3dcompiler_47.dll" (
      xcopy "%ProgramFiles(x86)%\Windows Kits\10\Redist\D3D\x86\d3dcompiler_47.dll" "%scriptroot%\dist" /y /f /c
    ) else (
      echo Warning: Could not find d3dcompiler_47.dll. Visual Studio / Windows SDK may need to be installed.
    )
  )
)

xcopy "%scriptroot%\..\tools\sb_init.dll" "%scriptroot%\dist" /y /f /c
xcopy "%scriptroot%\..\tools\sb_init_64.dll" "%scriptroot%\dist" /y /f /c
xcopy "%scriptroot%\..\tools\SB_INIT_BINARY_LICENSE.txt" "%scriptroot%\dist" /y /f /c
if errorlevel 1 goto exit

@rem fonts the game DLL loads from disk at runtime (large CJK fallbacks that are not embedded)
xcopy "%scriptroot%\files\fonts\dynamic\*.ttf" "%scriptroot%\dist\fonts\" /y /f /c /i

@rem build the DLL
cd "%scriptroot%"
cargo build %target% %cargoflags%
if errorlevel 1 goto exit

@rem this did xcopy before, but xcopy isn't good for renaming the 64-bit dll,
@rem so mimicking xcopy with echo + copy
if [%is64%]==[1] (
    if [%cargoflags%]==[--release] (
        set copysrc=%scriptroot%\target\x86_64-pc-windows-msvc\release\shieldbattery.dll
    ) else (
        set copysrc=%scriptroot%\target\x86_64-pc-windows-msvc\debug\shieldbattery.dll
    )
    set copytgt=%scriptroot%\dist\shieldbattery_64.dll
) else (
    if [%cargoflags%]==[--release] (
        set copysrc=%scriptroot%\target\i686-pc-windows-msvc\release\shieldbattery.dll
    ) else (
        set copysrc=%scriptroot%\target\i686-pc-windows-msvc\debug\shieldbattery.dll
    )
    set copytgt=%scriptroot%\dist\shieldbattery.dll
)
echo %copysrc% -^> %copytgt%
copy "%copysrc%" "%copytgt%" /y
if errorlevel 1 goto exit

@rem the app runs battlenet-launch-catcher.exe itself, so it only needs the app's own (64-bit)
@rem architecture
if [%is64%]==[1] (
    cargo build -p battlenet-launch-catcher %target% %cargoflags%
    if errorlevel 1 goto exit
    if [%cargoflags%]==[--release] (
        set catchersrc=%scriptroot%\target\x86_64-pc-windows-msvc\release\battlenet-launch-catcher.exe
    ) else (
        set catchersrc=%scriptroot%\target\x86_64-pc-windows-msvc\debug\battlenet-launch-catcher.exe
    )
)
if [%is64%]==[1] (
    echo %catchersrc% -^> %scriptroot%\dist\battlenet-launch-catcher.exe
    copy "%catchersrc%" "%scriptroot%\dist\battlenet-launch-catcher.exe" /y
    if errorlevel 1 goto exit
)

@rem the license notices for everything the DLL includes ship next to it. Only release builds
@rem generate them, so debug builds don't need cargo-about installed
if [%cargoflags%]==[--release] call :notices

:exit
set OLDERROR=%ERRORLEVEL%
cd "%startdir%"
exit /b %OLDERROR%

:notices
setlocal enabledelayedexpansion
cargo about --version >nul 2>&1
if errorlevel 1 (
  echo Error: release builds need cargo-about to generate license notices. Install it with:
  echo   cargo install --locked cargo-about --features cli
  exit /b 1
)
@rem --fail makes a dependency whose license can't be determined an error rather than silently
@rem leaving it out of the notices
cargo about generate --locked --fail -o "%scriptroot%\target\crate-notices.txt" "%scriptroot%\about.hbs"
if errorlevel 1 exit /b 1
(
  type "%scriptroot%\target\crate-notices.txt"
  for %%f in ("%scriptroot%\files\fonts\*-LICENSE.txt" "%scriptroot%\files\fonts\dynamic\*-LICENSE.txt") do (
    set fontname=%%~nf
    echo.
    echo ================================================================================
    echo Font: !fontname:-LICENSE=!
    echo --------------------------------------------------------------------------------
    echo.
    type "%%f"
  )
  for %%f in ("%scriptroot%\files\icons\*-LICENSE.txt") do (
    set iconsname=%%~nf
    echo.
    echo ================================================================================
    echo Icons: !iconsname:-LICENSE=!
    echo --------------------------------------------------------------------------------
    echo.
    type "%%f"
  )
  for %%f in ("%scriptroot%\files\sounds\*-LICENSE.txt") do (
    set soundsname=%%~nf
    echo.
    echo ================================================================================
    echo Sounds: !soundsname:-LICENSE=!
    echo --------------------------------------------------------------------------------
    echo.
    type "%%f"
  )
) >"%scriptroot%\dist\THIRD_PARTY_NOTICES.txt"
echo Wrote %scriptroot%\dist\THIRD_PARTY_NOTICES.txt
exit /b 0
