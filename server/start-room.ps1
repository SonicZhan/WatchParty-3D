param([ValidateRange(1,65535)][int]$Port=41732,[switch]$ShowLogin)
$ErrorActionPreference='Stop'
$env:ROOM_PORT=[string]$Port
if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules/ws/package.json'))) {
    & npm.cmd ci --prefix $PSScriptRoot --omit=dev --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
$entry=Join-Path $PSScriptRoot 'room.mjs'
if ($ShowLogin) { & node $entry --show-login } else { & node $entry }
exit $LASTEXITCODE
