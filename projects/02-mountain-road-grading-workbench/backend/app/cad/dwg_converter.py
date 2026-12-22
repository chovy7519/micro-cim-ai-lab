from __future__ import annotations

import hashlib
import shutil
import subprocess
import tempfile
from pathlib import Path

from app.config import CACHE_DIR, find_accoreconsole


def convert_dwg_to_dxf(dwg_path: Path, force: bool = False) -> Path:
    """Losslessly convert a DWG file to cached DXF 2018 via AutoCAD Core Console (/readonly).

    Never modifies or locks the original DWG file. Uses (mtime, size, path) hash caching so
    subsequent boots take < 10ms. Uses an ASCII-safe staging path for AutoCAD .scr scripts
    so Chinese workspace folder names never trigger encoding errors.
    """
    dwg_path = Path(dwg_path).resolve()
    if not dwg_path.is_file():
        raise FileNotFoundError(f"CAD file not found: {dwg_path}")

    if dwg_path.suffix.lower() == ".dxf":
        return dwg_path

    stat = dwg_path.stat()
    key = hashlib.sha256(
        f"{dwg_path}|{stat.st_size}|{stat.st_mtime_ns}".encode("utf-8")
    ).hexdigest()[:16]
    cached_dxf = CACHE_DIR / f"campus_{key}.dxf"

    if cached_dxf.is_file() and cached_dxf.stat().st_size > 1024 and not force:
        return cached_dxf

    console = find_accoreconsole()
    if console is None:
        raise RuntimeError(
            "未检测到本机 AutoCAD accoreconsole.exe，无法直接转换 .dwg 文件。"
            "请设置环境变量 ACCORECONSOLE_PATH 或导出 .dxf 文件。"
        )

    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    # Stage output & script inside an ASCII-safe system temp directory
    stage_dir = Path(tempfile.mkdtemp(prefix="cim_dwg_"))
    stage_dxf = stage_dir / f"out_{key}.dxf"
    scr_path = stage_dir / f"conv_{key}.scr"

    try:
        scr_path.write_text(
            f"_DXFOUT\n{stage_dxf.as_posix()}\nV\n2018\n16\n_QUIT\n",
            encoding="ascii",
        )
        proc = subprocess.run(
            [
                str(console),
                "/i",
                str(dwg_path),
                "/readonly",
                "/s",
                str(scr_path),
                "/l",
                "zh-CN",
            ],
            capture_output=True,
            timeout=120,
            check=False,
        )
        if not stage_dxf.is_file() or stage_dxf.stat().st_size < 1024:
            stderr = proc.stderr.decode("utf-16le", errors="ignore") or proc.stdout.decode(
                "utf-16le", errors="ignore"
            )
            raise RuntimeError(
                f"AutoCAD Core Console 转换 DXF 失败 (exit={proc.returncode}): {stderr[-500:]}"
            )
        shutil.move(str(stage_dxf), str(cached_dxf))
    finally:
        shutil.rmtree(stage_dir, ignore_errors=True)

    return cached_dxf
