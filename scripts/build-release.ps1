# 一键生成 uTools 发布目录与离线安装包（.upx）
# 用法：pwsh -File scripts\build-release.ps1 1.0.2
#       pwsh -File scripts\build-release.ps1 1.0.2 -OutRoot D:\Tools\Python_Program\TapKey-publish
[CmdletBinding()]
param(
    # 版本号，例如 1.0.2
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string]$Version,

    # 发布目录的根路径，默认与仓库同级：<仓库父目录>\TapKey-publish
    [string]$OutRoot = '',

    # 只导出干净目录，不生成 .upx
    [switch]$SkipPackage
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $OutRoot) {
    $OutRoot = Join-Path (Split-Path -Parent $repoRoot) 'TapKey-publish'
}

# 运行期需要打进插件包的文件（.git / .trae / .screenshots 等不会被导出）
$packageFiles = @(
    'plugin.json',
    'index.html',
    'preload.js',
    'picker.html',
    'picker-preload.js',
    'logo.png',
    'native-click.exe',
    'native-click.ps1'
)

$missing = @()
foreach ($name in $packageFiles) {
    if (-not (Test-Path (Join-Path $repoRoot $name))) { $missing += $name }
}
if ($missing.Count -gt 0) {
    throw "缺少发布文件：$($missing -join ', ')"
}

# 有未提交改动时提醒，避免发布内容与 tag 不一致
try {
    $dirty = & git -C $repoRoot status --porcelain 2>$null
    if ($dirty) {
        Write-Warning '当前仓库有未提交的改动，发布内容可能不对应任何 tag。'
    }
} catch {
    Write-Warning '无法读取 git 状态，跳过检查。'
}

# 1. 导出干净目录：不含 .git，uTools 开发者工具可直接选择该目录发布
$publishDir = Join-Path $OutRoot $Version
if (Test-Path $publishDir) { Remove-Item $publishDir -Recurse -Force }
New-Item -ItemType Directory -Force $publishDir | Out-Null

foreach ($name in $packageFiles) {
    Copy-Item -LiteralPath (Join-Path $repoRoot $name) -Destination $publishDir
}
Write-Host "已导出发布目录：$publishDir" -ForegroundColor Green

# 2. 生成离线安装包 dist\TapKey-v<Version>.upx
$upxPath = ''
if (-not $SkipPackage) {
    $distDir = Join-Path $repoRoot 'dist'
    New-Item -ItemType Directory -Force $distDir | Out-Null
    $upxPath = Join-Path $distDir "TapKey-v$Version.upx"
    if (Test-Path $upxPath) { Remove-Item $upxPath -Force }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::Open($upxPath, 'Create')
    try {
        foreach ($name in $packageFiles) {
            [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $zip,
                (Join-Path $publishDir $name),
                $name,
                [System.IO.Compression.CompressionLevel]::Optimal
            ) | Out-Null
        }
    } finally {
        $zip.Dispose()
    }
    Write-Host "已生成离线安装包：$upxPath" -ForegroundColor Green
}

Write-Host ''
Write-Host '下一步：'
Write-Host "1. uTools 开发者工具 → 发布新版，版本号填 $Version"
Write-Host "2. 打包目录选择：$publishDir"
if ($upxPath) {
    Write-Host "3. 需要上传 GitHub 发行版时，使用：$upxPath"
}
