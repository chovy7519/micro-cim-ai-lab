# 山地校园规划示范区 · AI-Native 微 CIM 道路坡度底座 一键启动脚本
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host " 山地校园规划示范区 · 微 CIM 空间约束道路坡度优化引擎" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

Write-Host "[1/2] 启动 Python FastAPI 空间约束求解后端 (http://127.0.0.1:8000)..." -ForegroundColor Green
$backendProc = Start-Process -FilePath "python" `
    -ArgumentList "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000" `
    -WorkingDirectory (Join-Path $root "backend") `
    -PassThru

Write-Host "[2/2] 启动 React + Three.js 空间雕塑工作台 (http://127.0.0.1:5173)..." -ForegroundColor Green
$frontendProc = Start-Process -FilePath "npm.cmd" `
    -ArgumentList "run", "dev" `
    -WorkingDirectory (Join-Path $root "frontend") `
    -PassThru

Start-Sleep -Seconds 3
Write-Host ""
Write-Host "服务已就绪！请在浏览器访问：http://127.0.0.1:5173" -ForegroundColor Yellow
Write-Host "后端 API 文档：http://127.0.0.1:8000/docs" -ForegroundColor DarkGray
Write-Host "按 Ctrl+C 退出时请关闭弹出的两个服务窗口。" -ForegroundColor DarkGray
