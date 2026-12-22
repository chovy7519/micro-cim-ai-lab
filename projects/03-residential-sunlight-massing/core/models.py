"""Unified data models for CAD geometry, vertical parameters, aviation sloped ceiling, sunlight analysis, and compliance auditing."""

from __future__ import annotations

import copy
import math
from dataclasses import dataclass, field, asdict
from typing import Any, Dict, List, Optional, Tuple


Point2D = Tuple[float, float]


@dataclass
class VerticalParams:
    """Global or per-building vertical elevation, height, and aviation sloped-ceiling parameters."""

    ground_abs_m: float = 4.0
    site_fill_m: float = 0.0
    abs_height_limit_m: float = 48.0
    limit_mode: str = "absolute"  # "absolute" or "relative"

    # Aviation Obstacle Limitation Surface (机场净空斜坡面 — defaults to flat 48m Inner Horizontal per official CAD OLS)
    aviation_slope_enabled: bool = False
    aviation_slope_ratio: float = 20.0  # 1:R (e.g., 20=1:20 Conical, 7=1:7 Transitional, 50=1:50 Approach)
    aviation_rise_azimuth_deg: float = 218.8
    aviation_ref_anchor: str = "parcel_center"

    indoor_outdoor_diff_m: float = 0.45
    first_floor_height_m: float = 3.10
    is_stilt_ground: bool = False
    stilt_height_m: float = 4.20
    standard_floor_height_m: float = 3.00
    parapet_height_m: float = 1.20
    rooftop_room_height_m: float = 3.60
    rooftop_room_area_ratio: float = 0.10

    @property
    def outdoor_abs_m(self) -> float:
        return self.ground_abs_m + self.site_fill_m

    @property
    def effective_first_floor_h(self) -> float:
        return self.stilt_height_m if self.is_stilt_ground else self.first_floor_height_m

    @property
    def rooftop_exempt_from_spacing(self) -> bool:
        """Appendix 2 Clause 5(2): <= 6m high and <= 1/8 roof area is exempt from spacing height."""
        return self.rooftop_room_height_m <= 6.0 + 1e-9 and self.rooftop_room_area_ratio <= 0.125 + 1e-9

    @property
    def rooftop_exempt_from_far(self) -> bool:
        """Appendix 2 Clause 2(1): rooftop room <= 1/8 standard floor area is exempt from FAR."""
        return self.rooftop_room_area_ratio <= 0.125 + 1e-9

    def get_ceiling_plane(
        self,
        parcel_polygon: Optional[List[Point2D]] = None,
        origin: Optional[Point2D] = None,
    ) -> Dict[str, Any]:
        """Return exact linear 3D height-limit plane Z_lim(x, y) = z_center + gx*(x - ox) + gy*(y - oy)."""
        base_z = self.abs_height_limit_m if self.limit_mode == "absolute" else (self.outdoor_abs_m + self.abs_height_limit_m)
        ox, oy = origin if origin is not None else (0.0, 0.0)

        if not self.aviation_slope_enabled or self.aviation_slope_ratio <= 0.0 or not parcel_polygon:
            return {
                "enabled": False,
                "ox": ox,
                "oy": oy,
                "gx": 0.0,
                "gy": 0.0,
                "z_center": base_z,
                "parcel_min_z": base_z,
                "parcel_max_z": base_z,
                "parcel_span_m": 0.0,
                "slope_ratio": self.aviation_slope_ratio,
                "rise_azimuth_deg": self.aviation_rise_azimuth_deg,
                "ref_anchor": self.aviation_ref_anchor,
            }

        az_rad = math.radians(self.aviation_rise_azimuth_deg)
        # Compass bearing CW from North: East = sin(az), North = cos(az)
        ux = math.sin(az_rad)
        uy = math.cos(az_rad)
        slope = 1.0 / max(1.0, float(self.aviation_slope_ratio))
        gx = ux * slope
        gy = uy * slope

        # Signed projection s along rise direction across parcel boundary
        s_vals = [(p[0] - ox) * ux + (p[1] - oy) * uy for p in parcel_polygon]
        s_min = min(s_vals)
        s_max = max(s_vals)

        if self.aviation_ref_anchor == "low_edge":
            s0 = s_min
        elif self.aviation_ref_anchor == "high_edge":
            s0 = s_max
        else:
            s0 = 0.0

        z_center = base_z - s0 * slope
        parcel_min_z = z_center + s_min * slope
        parcel_max_z = z_center + s_max * slope
        return {
            "enabled": True,
            "ox": ox,
            "oy": oy,
            "gx": gx,
            "gy": gy,
            "z_center": round(z_center, 4),
            "parcel_min_z": round(parcel_min_z, 3),
            "parcel_max_z": round(parcel_max_z, 3),
            "parcel_span_m": round(s_max - s_min, 2),
            "slope_ratio": float(self.aviation_slope_ratio),
            "rise_azimuth_deg": float(self.aviation_rise_azimuth_deg),
            "ref_anchor": self.aviation_ref_anchor,
        }

    def eval_ceiling_z(self, x: float, y: float, plane: Dict[str, Any]) -> float:
        return plane["z_center"] + plane["gx"] * (x - plane["ox"]) + plane["gy"] * (y - plane["oy"])

    def compute_heights(
        self,
        floors: int,
        footprint_pts: Optional[List[Point2D]] = None,
        rooftop_pts: Optional[List[Point2D]] = None,
        ceiling_plane: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, float]:
        """Compute regulatory height definitions and exact 3D sloped-plane clearance margin."""
        floors = max(1, int(floors))
        first_h = self.effective_first_floor_h
        roof_slab_rel = self.indoor_outdoor_diff_m + first_h + max(0, floors - 1) * self.standard_floor_height_m
        parapet_top_rel = roof_slab_rel + self.parapet_height_m
        rooftop_top_rel = roof_slab_rel + max(self.parapet_height_m, self.rooftop_room_height_m)

        parapet_top_abs = self.outdoor_abs_m + parapet_top_rel
        max_abs_elev = self.outdoor_abs_m + rooftop_top_rel
        spacing_calc_h = parapet_top_rel if self.rooftop_exempt_from_spacing else rooftop_top_rel

        # Evaluate sloped or flat ceiling at every corner of parapet and rooftop structure!
        crit_pt: Optional[Point2D] = None
        crit_part = "屋顶机房"
        if ceiling_plane is not None and ceiling_plane.get("enabled") and footprint_pts:
            best_margin = 1e9
            best_lim_z = ceiling_plane["z_center"]
            best_bld_z = max_abs_elev

            # 1) Check every corner of parapet outline against Z_lim(x, y)
            for pt in footprint_pts:
                zl = self.eval_ceiling_z(pt[0], pt[1], ceiling_plane)
                m = zl - parapet_top_abs
                if m < best_margin:
                    best_margin = m
                    best_lim_z = zl
                    best_bld_z = parapet_top_abs
                    crit_pt = pt
                    crit_part = "女儿墙顶"

            # 2) Check every corner of rooftop machine room against Z_lim(x, y)
            if self.rooftop_room_height_m > self.parapet_height_m + 0.01:
                rt_check_pts = rooftop_pts if rooftop_pts else footprint_pts
                for pt in rt_check_pts:
                    zl = self.eval_ceiling_z(pt[0], pt[1], ceiling_plane)
                    m = zl - max_abs_elev
                    if m < best_margin:
                        best_margin = m
                        best_lim_z = zl
                        best_bld_z = max_abs_elev
                        crit_pt = pt
                        crit_part = "屋顶机房顶"

            local_limit_abs = best_lim_z
            margin_m = best_margin
            # For feasible floors under sloped plane: check against tightest rooftop/parapet limit
            parapet_min_lim = min(self.eval_ceiling_z(p[0], p[1], ceiling_plane) for p in footprint_pts)
            rt_min_lim = (
                min(self.eval_ceiling_z(p[0], p[1], ceiling_plane) for p in (rooftop_pts or footprint_pts))
                if self.rooftop_room_height_m > self.parapet_height_m + 0.01
                else parapet_min_lim
            )
            # Effective relative cap at tightest constraint
            eff_cap_parapet = parapet_min_lim - self.outdoor_abs_m - self.parapet_height_m
            eff_cap_rt = rt_min_lim - self.outdoor_abs_m - max(self.parapet_height_m, self.rooftop_room_height_m)
            eff_slab_cap = min(eff_cap_parapet, eff_cap_rt)
            limit_ref_rel = local_limit_abs - self.outdoor_abs_m
            avail_for_floors = eff_slab_cap - self.indoor_outdoor_diff_m - first_h
            local_min_lim = parapet_min_lim
            local_max_lim = max(self.eval_ceiling_z(p[0], p[1], ceiling_plane) for p in footprint_pts)
        else:
            if self.limit_mode == "absolute":
                local_limit_abs = self.abs_height_limit_m
                limit_ref_rel = self.abs_height_limit_m - self.outdoor_abs_m
                margin_m = self.abs_height_limit_m - max_abs_elev
            else:
                local_limit_abs = self.outdoor_abs_m + self.abs_height_limit_m
                limit_ref_rel = self.abs_height_limit_m
                margin_m = self.abs_height_limit_m - rooftop_top_rel
            local_min_lim = local_limit_abs
            local_max_lim = local_limit_abs
            avail_for_floors = limit_ref_rel - self.indoor_outdoor_diff_m - max(self.parapet_height_m, self.rooftop_room_height_m) - first_h

        if avail_for_floors < 0:
            max_feasible_floors = 0
        else:
            max_feasible_floors = 1 + int(math.floor((avail_for_floors + 1e-9) / self.standard_floor_height_m))

        if floors > 1:
            max_std_h_for_floors = avail_for_floors / (floors - 1)
        else:
            max_std_h_for_floors = 99.0

        return {
            "outdoor_abs_m": round(self.outdoor_abs_m, 3),
            "roof_slab_rel_m": round(roof_slab_rel, 3),
            "parapet_top_rel_m": round(parapet_top_rel, 3),
            "rooftop_top_rel_m": round(rooftop_top_rel, 3),
            "parapet_top_abs_m": round(parapet_top_abs, 3),
            "max_abs_elev_m": round(max_abs_elev, 3),
            "spacing_calc_h_m": round(spacing_calc_h, 3),
            "local_limit_abs_m": round(local_limit_abs, 3),
            "local_limit_min_m": round(local_min_lim, 3),
            "local_limit_max_m": round(local_max_lim, 3),
            "limit_avail_rel_m": round(limit_ref_rel, 3),
            "height_margin_m": round(margin_m, 3),
            "crit_part": crit_part,
            "crit_pt": [round(crit_pt[0], 3), round(crit_pt[1], 3)] if crit_pt else None,
            "max_feasible_floors": max_feasible_floors,
            "max_std_h_for_floors": round(max_std_h_for_floors, 3),
            "rooftop_exempt_spacing": self.rooftop_exempt_from_spacing,
            "rooftop_exempt_far": self.rooftop_exempt_from_far,
        }

    def merged_with(self, override: Optional[Dict[str, Any]]) -> "VerticalParams":
        if not override:
            return self
        data = asdict(self)
        for k, v in override.items():
            if k in data and v is not None:
                data[k] = v
        return VerticalParams(**data)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_config(cls, cfg: Dict[str, Any]) -> "VerticalParams":
        elev = cfg.get("elevation", {})
        vd = cfg.get("vertical_defaults", {})
        return cls(
            ground_abs_m=float(elev.get("ground_abs_m", 4.0)),
            site_fill_m=float(elev.get("site_fill_m", 0.0)),
            abs_height_limit_m=float(elev.get("abs_height_limit_m", 48.0)),
            limit_mode=str(elev.get("limit_mode", "absolute")),
            aviation_slope_enabled=bool(elev.get("aviation_slope_enabled", False)),
            aviation_slope_ratio=float(elev.get("aviation_slope_ratio", 20.0)),
            aviation_rise_azimuth_deg=float(elev.get("aviation_rise_azimuth_deg", 218.8)),
            aviation_ref_anchor=str(elev.get("aviation_ref_anchor", "parcel_center")),
            indoor_outdoor_diff_m=float(vd.get("indoor_outdoor_diff_m", 0.45)),
            first_floor_height_m=float(vd.get("first_floor_height_m", 3.10)),
            is_stilt_ground=bool(vd.get("is_stilt_ground", False)),
            stilt_height_m=float(vd.get("stilt_height_m", 4.20)),
            standard_floor_height_m=float(vd.get("standard_floor_height_m", 3.00)),
            parapet_height_m=float(vd.get("parapet_height_m", 1.20)),
            rooftop_room_height_m=float(vd.get("rooftop_room_height_m", 3.60)),
            rooftop_room_area_ratio=float(vd.get("rooftop_room_area_ratio", 0.10)),
        )


@dataclass
class RegionConfig:
    zone: str = "outside_puxi_inner_ring"
    sub_zone: str = "between_inner_outer"
    lat: float = 31.2333
    lon: float = 121.47
    custom_far_limit: float = 2.0
    custom_density_limit: float = 0.25
    avg_unit_area_m2: float = 110.0
    is_suburb_parking: bool = True
    exclude_non_far_balcony: bool = True

    @property
    def is_inside_puxi(self) -> bool:
        return self.zone == "inside_puxi_inner_ring"

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_config(cls, cfg: Dict[str, Any]) -> "RegionConfig":
        r = cfg.get("region", {})
        return cls(
            zone=str(r.get("zone", "outside_puxi_inner_ring")),
            sub_zone=str(r.get("sub_zone", "between_inner_outer")),
            lat=float(r.get("lat", 31.2333)),
            lon=float(r.get("lon", 121.47)),
            custom_far_limit=float(r.get("custom_far_limit", 2.0)),
            custom_density_limit=float(r.get("custom_density_limit", 0.25)),
            avg_unit_area_m2=float(r.get("avg_unit_area_m2", 110.0)),
            is_suburb_parking=bool(r.get("is_suburb_parking", True)),
            exclude_non_far_balcony=bool(r.get("exclude_non_far_balcony", True)),
        )


@dataclass
class SunlightConfig:
    declination_deg: float = -23.4333
    window_sill_m: float = 0.90
    window_width_m: float = 1.80
    window_sample_spacing_m: float = 3.60
    min_incidence_deg: float = 15.0
    step_minutes: int = 1
    required_continuous_min: int = 60
    full_window_mode: bool = True
    include_rooftop_shade: bool = True

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_config(cls, cfg: Dict[str, Any]) -> "SunlightConfig":
        s = cfg.get("sunlight", {})
        return cls(
            declination_deg=float(s.get("declination_deg", -23.4333)),
            window_sill_m=float(s.get("window_sill_m", 0.90)),
            window_width_m=float(s.get("window_width_m", 1.80)),
            window_sample_spacing_m=float(s.get("window_sample_spacing_m", 3.60)),
            min_incidence_deg=float(s.get("min_incidence_deg", 15.0)),
            step_minutes=int(s.get("step_minutes", 1)),
            required_continuous_min=int(s.get("required_continuous_min", 60)),
            full_window_mode=bool(s.get("full_window_mode", True)),
            include_rooftop_shade=bool(s.get("include_rooftop_shade", True)),
        )


@dataclass
class BuildingModel:
    """Single residential building entity extracted from CAD."""

    id: str
    name: str
    cad_entity_idx: int
    cad_label: str
    floors: int
    base_footprint: List[Point2D]
    centroid: Point2D
    area_m2: float
    axis_angle_deg: float
    south_azimuth_deg: float
    face_width_m: float
    gable_depth_m: float
    row_name: str
    dx_local: float = 0.0
    dy_local: float = 0.0
    drot_deg: float = 0.0
    vertical_override: Optional[Dict[str, Any]] = None
    merged_group: Optional[str] = None
    unit_code: str = ""
    unit_type: str = ""
    far_area_per_floor_m2: Optional[float] = None
    footprint_base_area_m2: Optional[float] = None
    units_per_floor: int = 4

    def effective_far_area_per_floor(self, exclude_balcony: bool = True) -> float:
        if exclude_balcony and self.far_area_per_floor_m2 is not None and self.far_area_per_floor_m2 > 0:
            return float(self.far_area_per_floor_m2)
        return float(self.area_m2)

    def effective_base_area(self, exclude_balcony: bool = True) -> float:
        if exclude_balcony and self.footprint_base_area_m2 is not None and self.footprint_base_area_m2 > 0:
            return float(self.footprint_base_area_m2)
        if exclude_balcony and self.far_area_per_floor_m2 is not None and self.far_area_per_floor_m2 > 0:
            return float(self.far_area_per_floor_m2)
        return float(self.area_m2)

    def transformed_footprint(self) -> List[Point2D]:
        if abs(self.dx_local) < 1e-9 and abs(self.dy_local) < 1e-9 and abs(self.drot_deg) < 1e-9:
            return list(self.base_footprint)
        th = math.radians(self.axis_angle_deg)
        ux, uy = math.cos(th), math.sin(th)
        vx, vy = -math.sin(th), math.cos(th)
        tx = self.dx_local * ux + self.dy_local * vx
        ty = self.dx_local * uy + self.dy_local * vy

        cx, cy = self.centroid
        dr = math.radians(self.drot_deg)
        cdr, sdr = math.cos(dr), math.sin(dr)
        out: List[Point2D] = []
        for x, y in self.base_footprint:
            rx, ry = x - cx, y - cy
            nx = cx + rx * cdr - ry * sdr + tx
            ny = cy + rx * sdr + ry * cdr + ty
            out.append((nx, ny))
        return out

    def transformed_centroid(self) -> Point2D:
        th = math.radians(self.axis_angle_deg)
        ux, uy = math.cos(th), math.sin(th)
        vx, vy = -math.sin(th), math.cos(th)
        return (
            self.centroid[0] + self.dx_local * ux + self.dy_local * vx,
            self.centroid[1] + self.dx_local * uy + self.dy_local * vy,
        )

    def current_axis_angle_deg(self) -> float:
        return (self.axis_angle_deg + self.drot_deg) % 180.0

    def current_south_azimuth_deg(self) -> float:
        a = self.axis_angle_deg + self.drot_deg
        while a > 90.0:
            a -= 180.0
        while a <= -90.0:
            a += 180.0
        return a

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        d["footprint"] = [[round(x, 4), round(y, 4)] for x, y in self.transformed_footprint()]
        d["base_footprint"] = [[round(x, 4), round(y, 4)] for x, y in self.base_footprint]
        c = self.transformed_centroid()
        d["current_centroid"] = [round(c[0], 4), round(c[1], 4)]
        d["current_south_azimuth_deg"] = round(self.current_south_azimuth_deg(), 3)
        return d


@dataclass
class RoadSegment:
    name: str
    width_m: float
    redline_pts: List[Point2D]
    centerline_pts: Optional[List[Point2D]] = None
    road_side: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "width_m": round(self.width_m, 3),
            "road_side": self.road_side,
            "redline_pts": [[round(x, 4), round(y, 4)] for x, y in self.redline_pts],
            "centerline_pts": [[round(x, 4), round(y, 4)] for x, y in self.centerline_pts] if self.centerline_pts else None,
        }


@dataclass
class GreenPatch:
    cad_entity_idx: int
    polygon: List[Point2D]
    area_m2: float
    centroid: Point2D
    layer_name: str = ""
    name: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return {
            "cad_entity_idx": self.cad_entity_idx,
            "area_m2": round(self.area_m2, 2),
            "centroid": [round(self.centroid[0], 4), round(self.centroid[1], 4)],
            "polygon": [[round(x, 4), round(y, 4)] for x, y in self.polygon],
            "layer_name": self.layer_name,
            "name": self.name,
        }


@dataclass
class ExternalObstacle:
    id: str
    name: str
    footprint: List[Point2D]
    base_abs_m: float
    height_m: float
    building_type: str = "residential"

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "footprint": [[round(x, 4), round(y, 4)] for x, y in self.footprint],
            "base_abs_m": round(self.base_abs_m, 3),
            "height_m": round(self.height_m, 3),
            "building_type": self.building_type,
        }


@dataclass
class AviationOLSInfo:
    """Official airport obstacle limitation surface geometry & zone verdict parsed from CAD."""

    detected: bool = False
    layer_name: str = ""
    zone_type: str = "unknown"  # "inner_horizontal", "conical", "transitional", "approach"
    zone_label: str = "未检测到机场净空图层"
    limit_elev_m: float = 48.0
    is_sloped_at_parcel: bool = False
    slope_ratio_at_parcel: float = 0.0
    dist_to_runway_thr_min_m: float = 0.0
    dist_to_runway_thr_max_m: float = 0.0
    dist_to_transitional_m: float = 0.0
    dist_to_conical_48_m: float = 0.0
    inner_horizontal_radius_m: float = 4000.0
    conical_slope_ratio: float = 20.0
    runway_centerlines: List[List[Point2D]] = field(default_factory=list)
    transitional_edges: List[List[Point2D]] = field(default_factory=list)
    contour_curves: List[Dict[str, Any]] = field(default_factory=list)  # [{elev_m, pts}]
    other_curves: List[List[Point2D]] = field(default_factory=list)
    texts: List[Dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "detected": self.detected,
            "layer_name": self.layer_name,
            "zone_type": self.zone_type,
            "zone_label": self.zone_label,
            "limit_elev_m": round(self.limit_elev_m, 2),
            "is_sloped_at_parcel": self.is_sloped_at_parcel,
            "slope_ratio_at_parcel": round(self.slope_ratio_at_parcel, 2),
            "dist_to_runway_thr_min_m": round(self.dist_to_runway_thr_min_m, 1),
            "dist_to_runway_thr_max_m": round(self.dist_to_runway_thr_max_m, 1),
            "dist_to_transitional_m": round(self.dist_to_transitional_m, 1),
            "dist_to_conical_48_m": round(self.dist_to_conical_48_m, 1),
            "inner_horizontal_radius_m": round(self.inner_horizontal_radius_m, 1),
            "conical_slope_ratio": round(self.conical_slope_ratio, 1),
        }


@dataclass
class SiteModel:
    source_file: str
    origin: Point2D
    parcel_polygon: List[Point2D]
    parcel_area_m2: float
    buildings: List[BuildingModel]
    roads: List[RoadSegment]
    road_redlines_raw: List[List[Point2D]]
    road_centerlines_raw: List[List[Point2D]]
    intersection_chord: Optional[Tuple[Point2D, Point2D]]
    fire_lane_polygon: List[Point2D]
    fire_lane_area_m2: float
    green_patches: List[GreenPatch]
    landscape_lines: List[List[Point2D]]
    external_green_patches: List[GreenPatch] = field(default_factory=list)
    external_obstacles: List[ExternalObstacle] = field(default_factory=list)
    aviation_ols: Optional[AviationOLSInfo] = None

    def clone(self) -> "SiteModel":
        return copy.deepcopy(self)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "source_file": self.source_file,
            "origin": [round(self.origin[0], 4), round(self.origin[1], 4)],
            "parcel_area_m2": round(self.parcel_area_m2, 2),
            "parcel_polygon": [[round(x, 4), round(y, 4)] for x, y in self.parcel_polygon],
            "buildings": [b.to_dict() for b in self.buildings],
            "roads": [r.to_dict() for r in self.roads],
            "road_redlines_raw": [[[round(x, 4), round(y, 4)] for x, y in line] for line in self.road_redlines_raw],
            "road_centerlines_raw": [[[round(x, 4), round(y, 4)] for x, y in line] for line in self.road_centerlines_raw],
            "intersection_chord": (
                [[round(self.intersection_chord[0][0], 4), round(self.intersection_chord[0][1], 4)],
                 [round(self.intersection_chord[1][0], 4), round(self.intersection_chord[1][1], 4)]]
                if self.intersection_chord
                else None
            ),
            "fire_lane_polygon": [[round(x, 4), round(y, 4)] for x, y in self.fire_lane_polygon],
            "fire_lane_area_m2": round(self.fire_lane_area_m2, 2),
            "green_patches": [g.to_dict() for g in self.green_patches],
            "external_green_patches": [g.to_dict() for g in self.external_green_patches],
            "landscape_lines": [[[round(x, 4), round(y, 4)] for x, y in line] for line in self.landscape_lines],
            "external_obstacles": [o.to_dict() for o in self.external_obstacles],
            "aviation_ols": self.aviation_ols.to_dict() if self.aviation_ols else None,
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "SiteModel":
        """Reconstruct a SiteModel from an anonymized site_geometry.json dictionary."""
        def to_pts(arr):
            return [(float(p[0]), float(p[1])) for p in (arr or [])]

        buildings = [
            BuildingModel(
                id=str(b["id"]),
                name=str(b["name"]),
                cad_entity_idx=int(b.get("cad_entity_idx", -1)),
                cad_label=str(b.get("cad_label", f"{b['floors']}F")),
                floors=int(b["floors"]),
                base_footprint=to_pts(b["base_footprint"]),
                centroid=(float(b["centroid"][0]), float(b["centroid"][1])),
                area_m2=float(b["area_m2"]),
                axis_angle_deg=float(b["axis_angle_deg"]),
                south_azimuth_deg=float(b["south_azimuth_deg"]),
                face_width_m=float(b["face_width_m"]),
                gable_depth_m=float(b["gable_depth_m"]),
                row_name=str(b.get("row_name", "")),
                dx_local=float(b.get("dx_local", 0.0)),
                dy_local=float(b.get("dy_local", 0.0)),
                drot_deg=float(b.get("drot_deg", 0.0)),
                vertical_override=copy.deepcopy(b.get("vertical_override")),
                merged_group=b.get("merged_group"),
                unit_code=str(b.get("unit_code", "")),
                unit_type=str(b.get("unit_type", "")),
                far_area_per_floor_m2=(float(b["far_area_per_floor_m2"]) if b.get("far_area_per_floor_m2") is not None else None),
                footprint_base_area_m2=(float(b["footprint_base_area_m2"]) if b.get("footprint_base_area_m2") is not None else None),
                units_per_floor=int(b.get("units_per_floor", 4)),
            )
            for b in data.get("buildings", [])
        ]
        roads = [
            RoadSegment(
                name=str(r["name"]),
                width_m=float(r["width_m"]),
                redline_pts=to_pts(r["redline_pts"]),
                centerline_pts=to_pts(r["centerline_pts"]) if r.get("centerline_pts") else None,
                road_side=str(r.get("road_side", "")),
            )
            for r in data.get("roads", [])
        ]
        def parse_greens(items):
            return [
                GreenPatch(
                    cad_entity_idx=int(g.get("cad_entity_idx", -1)),
                    polygon=to_pts(g["polygon"]),
                    area_m2=float(g["area_m2"]),
                    centroid=(float(g["centroid"][0]), float(g["centroid"][1])),
                    layer_name=str(g.get("layer_name", "")),
                    name=str(g.get("name", "")),
                )
                for g in (items or [])
            ]
        obstacles = [
            ExternalObstacle(
                id=str(o["id"]),
                name=str(o["name"]),
                footprint=to_pts(o["footprint"]),
                base_abs_m=float(o["base_abs_m"]),
                height_m=float(o["height_m"]),
                building_type=str(o.get("building_type", "residential")),
            )
            for o in data.get("external_obstacles", [])
        ]
        ols_raw = data.get("aviation_ols")
        ols_obj = None
        if ols_raw:
            ols_obj = AviationOLSInfo(
                detected=bool(ols_raw.get("detected", False)),
                layer_name=str(ols_raw.get("layer_name", "")),
                zone_type=str(ols_raw.get("zone_type", "unknown")),
                zone_label=str(ols_raw.get("zone_label", "")),
                limit_elev_m=float(ols_raw.get("limit_elev_m", 48.0)),
                is_sloped_at_parcel=bool(ols_raw.get("is_sloped_at_parcel", False)),
                slope_ratio_at_parcel=float(ols_raw.get("slope_ratio_at_parcel", 0.0)),
                dist_to_runway_thr_min_m=float(ols_raw.get("dist_to_runway_thr_min_m", 0.0)),
                dist_to_runway_thr_max_m=float(ols_raw.get("dist_to_runway_thr_max_m", 0.0)),
                dist_to_transitional_m=float(ols_raw.get("dist_to_transitional_m", 0.0)),
                dist_to_conical_48_m=float(ols_raw.get("dist_to_conical_48_m", 0.0)),
                inner_horizontal_radius_m=float(ols_raw.get("inner_horizontal_radius_m", 4000.0)),
                conical_slope_ratio=float(ols_raw.get("conical_slope_ratio", 20.0)),
                runway_centerlines=[to_pts(ln) for ln in ols_raw.get("runway_centerlines", [])],
                transitional_edges=[to_pts(ln) for ln in ols_raw.get("transitional_edges", [])],
                contour_curves=[
                    {"pts": to_pts(c["pts"]), "dist_to_parcel": float(c.get("dist_to_parcel", 0.0)), "is_arc": bool(c.get("is_arc", True))}
                    for c in ols_raw.get("contour_curves", [])
                ],
                other_curves=[to_pts(ln) for ln in ols_raw.get("other_curves", [])],
                texts=list(ols_raw.get("texts", [])),
            )
        chord_raw = data.get("intersection_chord")
        chord = (
            ((float(chord_raw[0][0]), float(chord_raw[0][1])), (float(chord_raw[1][0]), float(chord_raw[1][1])))
            if chord_raw
            else None
        )
        return cls(
            source_file=str(data.get("source_file", "demo_parcel_sanitized.json")),
            origin=(float(data["origin"][0]), float(data["origin"][1])),
            parcel_polygon=to_pts(data["parcel_polygon"]),
            parcel_area_m2=float(data["parcel_area_m2"]),
            buildings=buildings,
            roads=roads,
            road_redlines_raw=[to_pts(ln) for ln in data.get("road_redlines_raw", [])],
            road_centerlines_raw=[to_pts(ln) for ln in data.get("road_centerlines_raw", [])],
            intersection_chord=chord,
            fire_lane_polygon=to_pts(data.get("fire_lane_polygon", [])),
            fire_lane_area_m2=float(data.get("fire_lane_area_m2", 0.0)),
            green_patches=parse_greens(data.get("green_patches", [])),
            external_green_patches=parse_greens(data.get("external_green_patches", [])),
            landscape_lines=[to_pts(ln) for ln in data.get("landscape_lines", [])],
            external_obstacles=obstacles,
            aviation_ols=ols_obj,
        )


@dataclass
class ComplianceCheckItem:
    code: str
    category: str
    clause: str
    title: str
    status: str
    measured: str
    requirement: str
    margin: str
    detail: str
    target_buildings: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)
