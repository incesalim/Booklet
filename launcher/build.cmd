@echo off
rem Build the portable Booklet launcher with the .NET Framework compiler
rem that ships with Windows. Run from this folder (launcher\).
setlocal
set CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe
if not exist "%CSC%" set CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe
if not exist "%CSC%" (
  echo No .NET Framework csc.exe found - install .NET Framework 4.x. & exit /b 1
)
"%CSC%" /nologo /target:winexe /optimize+ /win32icon:"..\booklet.ico" /out:"..\Booklet.exe" /r:System.Windows.Forms.dll BookletLauncher.cs
if errorlevel 1 (echo Build failed. & exit /b 1)
echo Built ..\Booklet.exe
