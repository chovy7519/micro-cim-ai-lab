"""Reproducible CLI pipeline: load sanitized JSON (or optional DXF/DWG) -> 1-min sunlight & Shanghai regulations audit -> optimize -> charts, report & offline 3D workbench.

Usage:
    python run_audit.py                     # runs from anonymized data/model/site_geometry.json (zero CAD required)
    python run_audit.py path/to/layout.dxf  # audit any custom DXF (or DWG with AutoCAD configured)
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

from core.cad_parser import parse_site_from_cad
from core.compliance_engine import run_compliance_audit
from core.models import RegionConfig, SiteModel, SunlightConfig, VerticalParams
from core.optimizer import generate_optimized_schemes
from core.report_generator import generate_diagnostic_charts, generate_reports
from core.solar_engine import compute_sunlight_analysis


ROOT = Path(__file__).resolve().parent


def _safe_inline_js(js_text: str) -> str:
    return js_text.replace("</script>", "<\\/script>")


def build_offline_simulator_html(
    bundle_data: dict,
    web_dir: Path,
    out_html_path: Path,
) -> Path:
    """Package web/ sources + Three.js + embedded site JSON into a standalone offline HTML file."""
    html = (web_dir / "index.html").read_text(encoding="utf-8")

    bundle_json = json.dumps(bundle_data, ensure_ascii=False).replace("</script>", "<\\/script>")
    inline_data = f"<script>\nwindow.__INITIAL_BUNDLE__ = {bundle_json};\n</script>"
    html = html.replace("<!-- __INLINE_DATA_PLACEHOLDER__ -->", inline_data)

    script_map = [
        ('<script src="vendor/three.min.js"></script>', web_dir / "vendor" / "three.min.js"),
        ('<script src="vendor/OrbitControls.js"></script>', web_dir / "vendor" / "OrbitControls.js"),
        ('<script src="solar_js.js"></script>', web_dir / "solar_js.js"),
        ('<script src="compliance_js.js"></script>', web_dir / "compliance_js.js"),
        ('<script src="massing_js.js"></script>', web_dir / "massing_js.js"),
        ('<script src="dxf_io.js"></script>', web_dir / "dxf_io.js"),
        ('<script src="app.js"></script>', web_dir / "app.js"),
    ]
    for tag, js_path in script_map:
        if tag not in html:
            raise RuntimeError(f"Expected script tag not found in index.html: {tag}")
        js_code = _safe_inline_js(js_path.read_text(encoding="utf-8"))
        html = html.replace(tag, f"<script>\n{js_code}\n</script>")

    out_html_path.parent.mkdir(parents=True, exist_ok=True)
    out_html_path.write_text(html, encoding="utf-8")
    return out_html_path


def load_site(cad_override: str | None, cfg: dict) -> SiteModel:
    if cad_override:
        accore = cfg.get("cad", {}).get("accoreconsole_path") or None
        return parse_site_from_cad(cad_override, accore, unit_types_cfg=cfg.get("unit_types"))
    json_rel = cfg.get("cad", {}).get("input_json", "data/model/site_geometry.json")
    json_path = ROOT / json_rel
    if json_path.exists():
        data = json.loads(json_path.read_text(encoding="utf-8"))
        return SiteModel.from_dict(data)
    raise FileNotFoundError(f"Sanitized model JSON not found: {json_path}")


def run_pipeline(cad_override: str | None = None, config_path: Path | None = None) -> dict:
    t_start = time.time()
    cfg_path = config_path or (ROOT / "config.json")
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))

    charts_dir = ROOT / "charts"
    reports_dir = ROOT / "reports"
    model_dir = ROOT / "data" / "model"
    charts_dir.mkdir(parents=True, exist_ok=True)
    reports_dir.mkdir(parents=True, exist_ok=True)
    model_dir.mkdir(parents=True, exist_ok=True)

    # Publish offline 3D workbench directly to GitHub Pages docs/ when inside the monorepo
    repo_docs = ROOT.parent.parent / "docs"
    if repo_docs.is_dir():
        sim_out = repo_docs / "03-residential-sunlight-massing" / "index.html"
    else:
        sim_out = ROOT / "output" / "index.html"

    print("[1/5] 加载脱敏三维场地几何模型 ...")
    site = load_site(cad_override, cfg)
    vp = VerticalParams.from_config(cfg)
    region = RegionConfig.from_config(cfg)
    sun_cfg = SunlightConfig.from_config(cfg)
    if site.aviation_ols and site.aviation_ols.detected:
        ols = site.aviation_ols
        vp = vp.merged_with({
            "abs_height_limit_m": ols.limit_elev_m,
            "aviation_slope_enabled": ols.is_sloped_at_parcel,
            "aviation_slope_ratio": ols.slope_ratio_at_parcel if ols.is_sloped_at_parcel else vp.aviation_slope_ratio,
        })
        print(f"      已加载机场净空控制面 [{ols.layer_name}]: {ols.zone_label}")
    ext_g_area = sum(g.area_m2 for g in site.external_green_patches)
    print(
        f"      基地面积: {site.parcel_area_m2:.2f} m2 | 建筑: {len(site.buildings)} 栋 | 道路: {len(site.roads)} 条"
        + (f" | 北侧界外公共绿地: {len(site.external_green_patches)} 块 ({ext_g_area:.1f} m2)" if site.external_green_patches else "")
    )

    print("[2/5] 执行上海冬至日 1 分钟步长 3D 满窗日照与全量技术规定核查 ...")
    sun_res = compute_sunlight_analysis(site, vp, region, sun_cfg, step_minutes=sun_cfg.step_minutes)
    baseline_audit = run_compliance_audit(site, vp, region, sun_cfg, sun_res)
    kpis = baseline_audit["kpis"]
    print(
        f"      基准核查: PASS={baseline_audit['counts']['pass']} WARN={baseline_audit['counts']['warn']} FAIL={baseline_audit['counts']['fail']} | "
        f"最高标高={kpis['max_abs_elev_m']:.2f}m (余量{kpis['height_margin_m']:+.2f}m) | 日照={kpis['sunlight_pass_rate_pct']:.1f}% | FAR={kpis['far']:.4f}"
    )

    print("[3/5] 自动寻优生成 3 套合规比选方案 ...")
    schemes = generate_optimized_schemes(site, vp, region, sun_cfg, baseline_audit)
    for s in schemes:
        sk = s["audit"]["kpis"]
        print(
            f"      {s['code']}: FAIL={s['audit']['counts']['fail']} | 最高标高={sk['max_abs_elev_m']:.2f}m | "
            f"日照={sk['sunlight_pass_rate_pct']:.1f}% | FAR={sk['far']:.4f}"
        )

    print("[4/5] 绘制脱敏诊断分析图表并生成 Markdown 合规核查报告 ...")
    charts = generate_diagnostic_charts(site, vp, region, sun_cfg, baseline_audit, schemes, charts_dir)
    reports = generate_reports(site, vp, region, sun_cfg, baseline_audit, schemes, charts, reports_dir)
    # Remove bulky base64 HTML report copy in repo to keep git lean (Markdown + PNG charts are versioned cleanly)
    if reports.get("html") and Path(reports["html"]).exists():
        Path(reports["html"]).unlink()

    print("[5/5] 保存结构化数据 bundle 并打包单文件离线 3D 模拟器 ...")
    bundle = {
        "site": site.to_dict(),
        "vertical": vp.to_dict(),
        "region": region.to_dict(),
        "sunlight_cfg": sun_cfg.to_dict(),
        "baseline_audit": baseline_audit,
        "schemes": [
            {
                "id": s["id"],
                "code": s["code"],
                "name": s["name"],
                "tag": s["tag"],
                "summary": s["summary"],
                "vertical": s["vertical"],
                "building_mods": s["building_mods"],
                "kpis": s["audit"]["kpis"],
                "counts": s["audit"]["counts"],
            }
            for s in schemes
        ],
    }
    data_json_path = model_dir / "site_bundle.json"
    data_json_path.write_text(json.dumps(bundle, ensure_ascii=False, indent=2), encoding="utf-8")
    sim_path = build_offline_simulator_html(bundle, ROOT / "web", sim_out)

    elapsed = time.time() - t_start
    print(f"\n全部完成！耗时 {elapsed:.2f}s")
    print(f"  - 离线 3D 模拟器: {sim_path}")
    print(f"  - 合规核查报告(MD): {reports['md']}")
    print(f"  - 结构化数据 Bundle: {data_json_path}")
    return {"bundle": bundle, "sim_path": sim_path, "reports": reports, "charts": charts}


if __name__ == "__main__":
    arg = sys.argv[1] if len(sys.argv) > 1 else None
    run_pipeline(arg)
