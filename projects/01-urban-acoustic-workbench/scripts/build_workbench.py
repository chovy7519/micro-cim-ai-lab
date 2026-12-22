"""
Self-Contained Offline Workbench Compiler (Portable Relative Paths).
Bundles modular HTML/CSS/JS + Three.js UMD + OrbitControls + desensitized workbench_bundle.json
into a single 100% offline runnable HTML at docs/01-urban-acoustic-workbench/index.html.
"""
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
PROJ_DIR   = SCRIPT_DIR.parent
REPO_ROOT  = PROJ_DIR.parent.parent
SRC_DIR    = PROJ_DIR / "src"
VENDOR_DIR = SRC_DIR / "vendor"
MODEL_DIR  = PROJ_DIR / "data" / "model"
OUT_HTML   = REPO_ROOT / "docs" / "01-urban-acoustic-workbench" / "index.html"


def read_text(p: Path) -> str:
    return p.read_text(encoding="utf-8")


def safe_inline(s: str) -> str:
    return s.replace("</script>", "<\\/script>")


def main():
    tpl = read_text(SRC_DIR / "template.html")
    css = read_text(SRC_DIR / "styles.css")
    three_js = read_text(VENDOR_DIR / "three.min.js")
    orbit_js = read_text(VENDOR_DIR / "OrbitControls.js")
    bundle_json = read_text(MODEL_DIR / "workbench_bundle.json")
    worker_js = read_text(SRC_DIR / "worker_solver.js")
    cutaway_js = read_text(SRC_DIR / "cutaways.js")
    scene_js = read_text(SRC_DIR / "scene_3d.js")
    ui_js = read_text(SRC_DIR / "ui_controller.js")

    html = (
        tpl
        .replace("/*__INLINE_CSS__*/", css)
        .replace("/*__THREE_MIN_JS__*/", safe_inline(three_js))
        .replace("/*__ORBIT_CONTROLS_JS__*/", safe_inline(orbit_js))
        .replace("/*__SITE_DATA_JSON__*/", safe_inline(bundle_json))
        .replace("/*__WORKER_SOLVER_JS__*/", safe_inline(worker_js))
        .replace("/*__CUTAWAYS_JS__*/", safe_inline(cutaway_js))
        .replace("/*__SCENE_3D_JS__*/", safe_inline(scene_js))
        .replace("/*__UI_CONTROLLER_JS__*/", safe_inline(ui_js))
    )
    OUT_HTML.parent.mkdir(parents=True, exist_ok=True)
    OUT_HTML.write_text(html, encoding="utf-8")
    print(f"Built 100% offline workbench: {OUT_HTML} ({OUT_HTML.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
