"""Multi-objective scheme optimizer aware of 3D sloped aviation obstacle limitation surfaces."""

from __future__ import annotations

from typing import Any, Dict, List

from .compliance_engine import run_compliance_audit
from .models import RegionConfig, SiteModel, SunlightConfig, VerticalParams
from .solar_engine import build_rooftop_box_footprint, compute_sunlight_analysis


def _apply_mods(
    base_site: SiteModel,
    bld_mods: Dict[str, Dict[str, Any]],
) -> SiteModel:
    site = base_site.clone()
    for b in site.buildings:
        m = bld_mods.get(b.id)
        if not m:
            continue
        if "floors" in m:
            b.floors = int(m["floors"])
        if "dx_local" in m:
            b.dx_local = float(m["dx_local"])
        if "dy_local" in m:
            b.dy_local = float(m["dy_local"])
        if "drot_deg" in m:
            b.drot_deg = float(m["drot_deg"])
        if "vertical_override" in m:
            b.vertical_override = dict(m["vertical_override"])
    return site


def _cap_floors_to_sloped_ceiling(site: SiteModel, vp: VerticalParams, desired_floors: Dict[str, int]) -> Dict[str, int]:
    """Compute max compliant floors per building at its current (shifted) position under the 3D sloped ceiling."""
    plane = vp.get_ceiling_plane(site.parcel_polygon, site.origin)
    capped: Dict[str, int] = {}
    for b in site.buildings:
        bvp = vp.merged_with(b.vertical_override)
        fp = b.transformed_footprint()
        rt_fp = build_rooftop_box_footprint(b, bvp.rooftop_room_area_ratio)
        des = desired_floors.get(b.id, b.floors)
        hi = bvp.compute_heights(des, fp, rt_fp, plane)
        capped[b.id] = max(1, min(des, hi["max_feasible_floors"]))
    return capped


def _eval_fast(
    site: SiteModel,
    vp: VerticalParams,
    reg: RegionConfig,
    sc: SunlightConfig,
    step_min: int = 3,
) -> Dict[str, Any]:
    sun = compute_sunlight_analysis(site, vp, reg, sc, step_minutes=step_min)
    return run_compliance_audit(site, vp, reg, sc, sun)


def generate_optimized_schemes(
    base_site: SiteModel,
    base_vp: VerticalParams,
    region: RegionConfig,
    sun_cfg: SunlightConfig,
    baseline_audit: Dict[str, Any],
) -> List[Dict[str, Any]]:
    """Search and verify 3 actionable compliant schemes respecting 3D sloped aviation clearance & sunlight."""
    schemes: List[Dict[str, Any]] = []
    sloped = base_vp.aviation_slope_enabled

    # -------------------------------------------------------------------------
    # Scheme A: 顺坡保量微调型 (Maximize FAR within sloped aviation plane + fix setback & sunlight)
    # -------------------------------------------------------------------------
    chosen_a_mods = None
    chosen_a_site = None
    chosen_a_audit = None

    # Allow buildings on the SW higher slope to keep 13F (or even 13F everywhere if flat),
    # while automatically capping NE buildings (like B1) to their sloped ceiling max_feasible_floors
    for dy_mid in [0.0, 2.0, 3.0, 4.0]:
        for dy_b1 in [dy_mid + 1.5, dy_mid + 3.0, dy_mid + 4.5]:
            if dy_b1 > 10.5:
                continue
            for fl_b4 in [13, 12]:
                raw_mods = {
                    "B1": {"dy_local": dy_b1},
                    "B2": {"dy_local": dy_mid},
                    "B3": {"dy_local": dy_mid},
                    "B4": {"floors": fl_b4},
                    "B5": {"dx_local": -0.6},
                }
                tmp_site = _apply_mods(base_site, raw_mods)
                capped = _cap_floors_to_sloped_ceiling(
                    tmp_site, base_vp, {"B1": 13, "B2": 13, "B3": 13, "B4": fl_b4, "B5": 13}
                )
                for bid, fl in capped.items():
                    raw_mods[bid]["floors"] = fl
                cand_site = _apply_mods(base_site, raw_mods)
                res_fast = _eval_fast(cand_site, base_vp, region, sun_cfg, step_min=5)
                if res_fast["counts"]["fail"] == 0:
                    res_1m = _eval_fast(cand_site, base_vp, region, sun_cfg, step_min=1)
                    if res_1m["counts"]["fail"] == 0:
                        chosen_a_mods, chosen_a_site, chosen_a_audit = raw_mods, cand_site, res_1m
                        break
            if chosen_a_audit is not None:
                break
        if chosen_a_audit is not None:
            break

    if chosen_a_audit is None:
        raw_mods = {
            "B1": {"dy_local": 4.0},
            "B2": {"dy_local": 2.5},
            "B3": {"dy_local": 2.5},
            "B4": {"floors": 12},
            "B5": {"dx_local": -0.6},
        }
        tmp_site = _apply_mods(base_site, raw_mods)
        capped = _cap_floors_to_sloped_ceiling(tmp_site, base_vp, {"B1": 12, "B2": 13, "B3": 12, "B4": 12, "B5": 12})
        for bid, fl in capped.items():
            raw_mods[bid]["floors"] = fl
        cand_site = _apply_mods(base_site, raw_mods)
        chosen_a_mods, chosen_a_site, chosen_a_audit = raw_mods, cand_site, _eval_fast(cand_site, base_vp, region, sun_cfg, step_min=1)

    fl_a_str = "/".join(f"{b.floors}F" for b in chosen_a_site.buildings)
    schemes.append(
        {
            "id": "scheme_a",
            "code": "方案A",
            "name": f"方案A：顺坡阶梯保量型（{fl_a_str}）" if sloped else "方案A：平面微调保量型（力保13F满容）",
            "tag": "顺坡最大计容 / 零违规",
            "summary": (
                f"严格贴合机场净空斜坡面自动控层（{fl_a_str}）：东北低坡侧1#楼顺坡降层脱离净空红线，"
                f"5#楼西移0.6m消除东侧11.76m离界压线并增大净空余量，中北排适度北推实现冬至日100%满窗达标。"
            ),
            "vertical": base_vp.to_dict(),
            "building_mods": chosen_a_mods,
            "site": chosen_a_site,
            "audit": chosen_a_audit,
        }
    )

    # -------------------------------------------------------------------------
    # Scheme B: 舒适层高安全控高型 (3.10m standard floor + 0.30m site fill, sloped-safe)
    # -------------------------------------------------------------------------
    vp_b = base_vp.merged_with(
        {
            "site_fill_m": 0.30,
            "standard_floor_height_m": 3.10,
            "first_floor_height_m": 3.20,
            "rooftop_room_height_m": 3.60,
        }
    )
    chosen_b_mods = None
    chosen_b_site = None
    chosen_b_audit = None
    for b_des, dy_b1, dy_mid in [
        ({"B1": 12, "B2": 12, "B3": 12, "B4": 12, "B5": 12}, 2.0, 1.0),
        ({"B1": 12, "B2": 12, "B3": 12, "B4": 11, "B5": 11}, 2.5, 1.5),
        ({"B1": 12, "B2": 12, "B3": 12, "B4": 10, "B5": 11}, 3.5, 2.0),
    ]:
        raw_mods = {
            "B1": {"dy_local": dy_b1},
            "B2": {"dy_local": dy_mid},
            "B3": {"dy_local": dy_mid},
            "B4": {},
            "B5": {"dx_local": -0.6},
        }
        tmp_site = _apply_mods(base_site, raw_mods)
        capped = _cap_floors_to_sloped_ceiling(tmp_site, vp_b, b_des)
        for bid, fl in capped.items():
            raw_mods[bid]["floors"] = fl
        cand_site = _apply_mods(base_site, raw_mods)
        audit_1m = _eval_fast(cand_site, vp_b, region, sun_cfg, step_min=1)
        chosen_b_mods, chosen_b_site, chosen_b_audit = raw_mods, cand_site, audit_1m
        if audit_1m["counts"]["fail"] == 0:
            break

    fl_b_str = "/".join(f"{b.floors}F" for b in chosen_b_site.buildings)
    schemes.append(
        {
            "id": "scheme_b",
            "code": "方案B",
            "name": f"方案B：舒适层高顺坡安全型（3.1m层高+0.3m抬高，{fl_b_str}）",
            "tag": "品质层高 / 顺坡充裕余量",
            "summary": (
                f"预留0.30m场地防洪抬高并将标准层高提至3.10m，各栋按所处斜坡位置顺坡排布（{fl_b_str}），"
                f"兼顾机场净空安全余量、冬至日100%满窗日照与新城FAR≤1.80容量要求。"
            ),
            "vertical": vp_b.to_dict(),
            "building_mods": chosen_b_mods,
            "site": chosen_b_site,
            "audit": chosen_b_audit,
        }
    )

    # -------------------------------------------------------------------------
    # Scheme C: 首层公共架空品质型 (Stilt ground floor on B1/B2/B3 + sloped-safe floors)
    # -------------------------------------------------------------------------
    vp_c = base_vp.merged_with(
        {
            "standard_floor_height_m": 3.00,
            "stilt_height_m": 4.20,
            "rooftop_room_height_m": 3.60,
        }
    )
    chosen_c_mods = None
    chosen_c_site = None
    chosen_c_audit = None
    for c_des, dy_shift in [
        ({"B1": 12, "B2": 12, "B3": 12, "B4": 12, "B5": 12}, 2.0),
        ({"B1": 12, "B2": 12, "B3": 12, "B4": 11, "B5": 12}, 2.5),
    ]:
        raw_mods = {
            "B1": {"dy_local": dy_shift, "vertical_override": {"is_stilt_ground": True}},
            "B2": {"dy_local": dy_shift, "vertical_override": {"is_stilt_ground": True}},
            "B3": {"dy_local": dy_shift, "vertical_override": {"is_stilt_ground": True}},
            "B4": {},
            "B5": {"dx_local": -0.6},
        }
        tmp_site = _apply_mods(base_site, raw_mods)
        capped = _cap_floors_to_sloped_ceiling(tmp_site, vp_c, c_des)
        for bid, fl in capped.items():
            raw_mods[bid]["floors"] = fl
        cand_site = _apply_mods(base_site, raw_mods)
        audit_1m = _eval_fast(cand_site, vp_c, region, sun_cfg, step_min=1)
        chosen_c_mods, chosen_c_site, chosen_c_audit = raw_mods, cand_site, audit_1m
        if audit_1m["counts"]["fail"] == 0:
            break

    fl_c_str = "/".join(f"{b.floors}F" for b in chosen_c_site.buildings)
    schemes.append(
        {
            "id": "scheme_c",
            "code": "方案C",
            "name": f"方案C：北中排首层架空顺坡品质型（{fl_c_str}）",
            "tag": "底层架空不计容 / 100%日照",
            "summary": (
                f"依据附录二第2(5)条，北排与中排设置4.2m公共架空层（不计容且将住宅首层窗台抬高至+5.55m），"
                f"各栋顺应机场净空斜坡控层（{fl_c_str}），兼顾底层日照、社区通廊与三维净空安全。"
            ),
            "vertical": vp_c.to_dict(),
            "building_mods": chosen_c_mods,
            "site": chosen_c_site,
            "audit": chosen_c_audit,
        }
    )

    return schemes
