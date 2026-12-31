$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Run only on a disposable GitHub-hosted Windows runner.'
}
$verb = 'HKCU:\Software\Classes\Directory\shell\enWriter.Book'
$target = Join-Path $env:RUNNER_TEMP 'enWriter install test'
$setup = @(Get-ChildItem 'dist/enWriter Setup *.exe')
if ($setup.Count -ne 1 -or (Test-Path $target) -or (Test-Path $verb)) {
    throw 'Expected one installer and a clean profile.'
}
function Invoke-SetupProcess($file, $arguments) {
    $result = Start-Process -FilePath $file -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
    if ($result.ExitCode -ne 0) { throw "$file failed with exit code $($result.ExitCode)" }
}
# NSIS requires /D last, without quotes even for paths containing spaces.
Invoke-SetupProcess $setup[0].FullName "/S /currentuser /D=$target"
$exe = Join-Path $target 'enWriter.exe'
if (!(Test-Path $exe)) { throw 'Missing installed executable' }
$action = Get-Item $verb
if ($action.GetValue('') -ne 'Open with enWriter' -or
    $action.GetValue('AppliesTo') -ne 'System.FileName:~>".mwt"') { throw 'Incorrect Explorer action or scope' }
if ((Get-Item "$verb\command").GetValue('') -ne ('"{0}" "%1"' -f $exe)) {
    throw 'Incorrect Explorer command or argument quoting'
}
Invoke-SetupProcess (Join-Path $target 'Uninstall enWriter.exe') '/S /currentuser'
if ((Test-Path $verb) -or (Test-Path $exe)) { throw 'Uninstall left a folder action or executable' }
