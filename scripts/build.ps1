# Windows equivalent of build.sh. Run from PowerShell after activating emsdk.
param([string]$Only = '')   # e.g. .\scripts\build.ps1 jsonparser builds only the matching modules
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

if (-not (Get-Command emcc -ErrorAction SilentlyContinue)) {
    throw "emcc not found. Run: C:\emsdk\emsdk_env.ps1"
}

$want = (Get-Content .emscripten-version).Trim()
$have = ((emcc --version | Select-Object -First 1) -replace '.*?(\d+\.\d+\.\d+).*', '$1')
if ($want -ne $have) { Write-Warning "pinned Emscripten is $want but you have $have" }

# Every libs/<name>/include directory goes on the include path.
$inc = @()
if (Test-Path libs) {
    foreach ($d in Get-ChildItem libs -Directory) {
        if (Test-Path "libs/$($d.Name)/include") { $inc += "-Ilibs/$($d.Name)/include" }
    }
}

$out = "site/wasm"
New-Item -ItemType Directory -Force $out | Out-Null

# Keeps the folder layout: wasm/lrucache/lrucache.cpp -> site/wasm/lrucache/lrucache.js
$wasmRoot = (Resolve-Path wasm).Path
foreach ($src in Get-ChildItem wasm -Filter *.cpp -Recurse | Sort-Object FullName) {
    if ($Only -and $src.FullName -notlike "*$Only*") { continue }
    $name = $src.BaseName
    $rel = $src.FullName.Substring($wasmRoot.Length).TrimStart('\', '/') -replace '\\', '/'
    $relDir = [System.IO.Path]::GetDirectoryName($rel) -replace '\\', '/'
    $dest = if ($relDir) { "$out/$relDir" } else { $out }
    New-Item -ItemType Directory -Force $dest | Out-Null
    Write-Host "building $rel"
    # Modules named *_verify inject exceptions, so they need C++ exceptions enabled.
    $extra = @()
    if ($name -like '*_verify') { $extra += '-fwasm-exceptions' }
    # A library folder may carry a build.conf (sources=, include=, exceptions=, flags=); see docs/ADDING_A_LIBRARY.md.
    $srcs = @()
    $conf = if ($relDir) { "wasm/$relDir/build.conf" } else { $null }
    if ($conf -and (Test-Path $conf)) {
        foreach ($line in Get-Content $conf) {
            if ($line -match '^\s*(#|$)') { continue }
            $key, $val = $line -split '=', 2
            switch ($key) {
                'sources'    { $srcs += (Get-ChildItem $val -Filter *.cpp -Recurse | Sort-Object FullName | ForEach-Object { $_.FullName }) }
                'include'    { $extra += '-include'; $extra += $val }
                'exceptions' { if ($val -eq 'true') { $extra += '-fwasm-exceptions' } }
                'flags'      { $extra += ($val -split '\s+' | Where-Object { $_ }) }
            }
        }
    }
    emcc "wasm/$rel" $srcs -o "$dest/$name.js" `
        -std=c++23 -O2 -Wall -Wextra `
        $inc $extra `
        "-sMODULARIZE=1" "-sEXPORT_ES6=1" "-sWASM_BIGINT=1" `
        "-sEXPORT_NAME=create_$name" `
        "-sENVIRONMENT=web,worker,node" `
        "-sEXPORTED_RUNTIME_METHODS=ccall,cwrap" `
        "-sALLOW_MEMORY_GROWTH=1"
    if ($LASTEXITCODE -ne 0) { throw "build failed for $name" }
}
Write-Host "done -> $out"
