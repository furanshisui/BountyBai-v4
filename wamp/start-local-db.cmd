@echo off
setlocal
set "DB_INSTANCE=%LOCALAPPDATA%\BountyBai\mariadb"
set "DB_SERVER=%DB_INSTANCE%\engine\mariadb-11.4.10-winx64\bin\mariadbd.exe"
if not exist "%DB_INSTANCE%\local.ini" goto missing
if not exist "%DB_SERVER%" goto missing
"%DB_SERVER%" --defaults-file="%DB_INSTANCE%\local.ini" --console
exit /b %ERRORLEVEL%

:missing
echo This Windows profile does not have the BountyBai portable database.
echo See the Wampserver setup section in README.md.
exit /b 1
