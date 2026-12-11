<#
.SYNOPSIS
Publishes the current version as a GitHub Release, where running copies of the app find it and offer the update.

.DESCRIPTION
Run it after the release is committed, tagged v<version> and pushed (git push --follow-tags). It reads version
from package.json, checks that tag v<version> is on GitHub and creates the Release for it. Copies of the app
update by fetching that tag with git, so no files are attached.

The notes are the version's section of CHANGELOG.md ("## [1.1.0] - ..."), and the app shows them under
"What's new", so write that section for the people using the app.

It signs in with the GitHub credential git already uses for pushing. Running it again for the same version
updates the notes of the existing Release.

.EXAMPLE
powershell -ExecutionPolicy Bypass -File scripts/publish-release.ps1
#>
param(
    # Release notes; defaults to the version's section of CHANGELOG.md.
    [string]$Notes
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
# Talk to git in UTF-8 without a byte-order mark: git credential rejects input that starts with a BOM
# ("refusing to work with credential missing protocol field").
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
[Console]::InputEncoding = $utf8
$OutputEncoding = $utf8

$repo = 'umang988/trading'
$root = Split-Path -Parent $PSScriptRoot

$version = (Get-Content (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
if (-not $version) { throw 'No version in package.json.' }
$tag = "v$version"

git -C $root ls-remote --exit-code --tags origin "refs/tags/$tag" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Tag $tag is not on GitHub. Commit, tag it and run git push --follow-tags first." }

if (-not $Notes) {
    $changelog = @(Get-Content (Join-Path $root 'CHANGELOG.md') -Encoding UTF8)
    $heading = '^## \[' + [regex]::Escape($version) + '\]'
    $start = -1
    for ($i = 0; $i -lt $changelog.Count; $i++) {
        if ($changelog[$i] -match $heading) { $start = $i; break }
    }
    if ($start -lt 0) { throw "CHANGELOG.md has no '## [$version]' section. Move the Unreleased items into one first." }
    $section = @()
    for ($i = $start + 1; $i -lt $changelog.Count; $i++) {
        # The next version's heading, or the compare links at the bottom, end the section.
        if ($changelog[$i] -match '^## ' -or $changelog[$i] -match '^\[[^\]]+\]: ') { break }
        $section += $changelog[$i]
    }
    $Notes = ($section -join "`n").Trim()
}

$credential = "protocol=https`nhost=github.com`n`n" | git credential fill
$token = ($credential | Where-Object { $_ -like 'password=*' } | Select-Object -First 1) -replace '^password=', ''
if (-not $token) { throw 'git has no GitHub sign-in to use. Push once from this computer, then try again.' }
$headers = @{
    Authorization = "Bearer $token"
    Accept = 'application/vnd.github+json'
    'User-Agent' = 'trading-insight-release'
}
$api = "https://api.github.com/repos/$repo"

try {
    $release = Invoke-RestMethod -Uri "$api/releases/tags/$tag" -Headers $headers
    $json = [Text.Encoding]::UTF8.GetBytes((@{ body = $Notes } | ConvertTo-Json))
    $release = Invoke-RestMethod -Method Patch -Uri "$api/releases/$($release.id)" -Headers $headers -Body $json -ContentType 'application/json; charset=utf-8'
    Write-Output "Release $tag already existed; updated its notes."
} catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 404) { throw }
    $fields = @{ tag_name = $tag; name = "Trading Insight $version"; body = $Notes }
    $json = [Text.Encoding]::UTF8.GetBytes(($fields | ConvertTo-Json))
    $release = Invoke-RestMethod -Method Post -Uri "$api/releases" -Headers $headers -Body $json -ContentType 'application/json; charset=utf-8'
}

Write-Output "Published $($release.html_url)"
Write-Output 'Running copies of the app offer the update within 6 hours, or at once from Check for updates.'
