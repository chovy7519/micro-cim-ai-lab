from __future__ import annotations

import os
from pathlib import Path

WORKSPACE_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = Path(__file__).resolve().parents[1]
CACHE_DIR = BACKEND_ROOT / ".cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)

DEFAULT_SNAPSHOT_PATH = WORKSPACE_ROOT / "data" / "campus_site_desensitized.json"
DEFAULT_CAD_PATH = (
    Path(os.environ["CAMPUS_CAD_PATH"]) if os.environ.get("CAMPUS_CAD_PATH") else None
)

# Optional AutoCAD Core Console candidate paths (used only when importing local .dwg files)
ACCORECONSOLE_CANDIDATES = [
    os.environ.get("ACCORECONSOLE_PATH", ""),
    r"C:\Program Files\Autodesk\AutoCAD 2025\accoreconsole.exe",
    r"C:\Program Files\Autodesk\AutoCAD 2024\accoreconsole.exe",
    r"C:\Program Files\Autodesk\AutoCAD 2023\accoreconsole.exe",
    r"C:\Program Files\Autodesk\AutoCAD 2020\accoreconsole.exe",
]

PROJECT_META = {
    "id": "hillside-campus-road-grading",
    "name": "山地校园规划示范区",
    "subtitle": "微 CIM 空间约束数字底座 · 道路坡度与多物理场优化引擎",
    "location": "华南某丘陵山地规划示范区（坐标与高程基准已脱敏）",
    "crs_note": "局部米制平面坐标（X/Y 原点归零、相对高程 H0=0.00m 脱敏，保留 1:1 真实尺度）",
}


def find_accoreconsole() -> Path | None:
    for p in ACCORECONSOLE_CANDIDATES:
        if p and Path(p).is_file():
            return Path(p)
    return None
