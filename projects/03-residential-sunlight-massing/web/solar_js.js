/* Browser + Node.js UMD Winter Solstice 3D full-window sunlight engine.
 * Strictly mirrors core/solar_engine.py & core/models.py.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SolarEngine = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEG2RAD = Math.PI / 180;
  const RAD2DEG = 180 / Math.PI;

  function roundHalfUp(val) {
    return Math.floor(Math.abs(val) + 0.5);
  }

  function formatHM(hourFloat) {
    const totalMin = Math.round(hourFloat * 60);
    const h = String(Math.floor(totalMin / 60)).padStart(2, '0');
    const m = String(totalMin % 60).padStart(2, '0');
    return h + ':' + m;
  }

  function getEffectiveSunlightWindow(southAzimuthDeg) {
    const absDeg = roundHalfUp(southAzimuthDeg);
    const isEast = southAzimuthDeg >= 0;
    const signedDeg = isEast ? absDeg : -absDeg;
    if (absDeg === 0) return { startH: 9.0, endH: 15.0, roundedDeg: 0, desc: '正南向 (9:00~15:00)' };
    if (absDeg <= 15) {
      return { startH: 9.0, endH: 15.0, roundedDeg: signedDeg, desc: `南偏${isEast ? '东' : '西'}${absDeg}° (9:00~15:00)` };
    }
    if (absDeg <= 30) {
      return isEast
        ? { startH: 9.0, endH: 14.5, roundedDeg: signedDeg, desc: `南偏东${absDeg}° (9:00~14:30)` }
        : { startH: 9.5, endH: 15.0, roundedDeg: signedDeg, desc: `南偏西${absDeg}° (9:30~15:00)` };
    }
    if (absDeg <= 45) {
      return isEast
        ? { startH: 9.0, endH: 13.5, roundedDeg: signedDeg, desc: `南偏东${absDeg}° (9:00~13:30)` }
        : { startH: 10.5, endH: 15.0, roundedDeg: signedDeg, desc: `南偏西${absDeg}° (10:30~15:00)` };
    }
    if (absDeg <= 60) {
      return isEast
        ? { startH: 9.0, endH: 12.5, roundedDeg: signedDeg, desc: `南偏东${absDeg}° (9:00~12:30)` }
        : { startH: 11.5, endH: 15.0, roundedDeg: signedDeg, desc: `南偏西${absDeg}° (11:30~15:00)` };
    }
    if (absDeg <= 75) {
      return isEast
        ? { startH: 9.0, endH: 11.5, roundedDeg: signedDeg, desc: `南偏东${absDeg}° (9:00~11:30)` }
        : { startH: 12.5, endH: 15.0, roundedDeg: signedDeg, desc: `南偏西${absDeg}° (12:30~15:00)` };
    }
    if (absDeg <= 90) {
      return isEast
        ? { startH: 9.0, endH: 10.5, roundedDeg: signedDeg, desc: `南偏东${absDeg}° (9:00~10:30)` }
        : { startH: 13.5, endH: 15.0, roundedDeg: signedDeg, desc: `南偏西${absDeg}° (13:30~15:00)` };
    }
    return { startH: 0, endH: 0, roundedDeg: signedDeg, desc: '超90°不作日照分析' };
  }

  function sunVectorTST(hourTST, latDeg = 31.2333, decDeg = -23.4333) {
    const phi = latDeg * DEG2RAD;
    const dec = decDeg * DEG2RAD;
    const omega = 15.0 * (hourTST - 12.0) * DEG2RAD;

    const sx = -Math.cos(dec) * Math.sin(omega);
    const sy = Math.cos(phi) * Math.sin(dec) - Math.sin(phi) * Math.cos(dec) * Math.cos(omega);
    const sz = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(omega);
    const altDeg = Math.asin(Math.max(-1, Math.min(1, sz))) * RAD2DEG;
    const azFromSouthDeg = Math.atan2(-sx, -sy) * RAD2DEG;
    return { sx, sy, sz, altDeg, azFromSouthDeg };
  }

  function mergeVertical(baseVp, override) {
    if (!override) return Object.assign({}, baseVp);
    const merged = Object.assign({}, baseVp);
    for (const k of Object.keys(override)) {
      if (override[k] !== null && override[k] !== undefined) {
        merged[k] = override[k];
      }
    }
    return merged;
  }

  function getCeilingPlane(vp, parcelPolygon, origin) {
    const outdoorAbs = vp.ground_abs_m + vp.site_fill_m;
    const baseZ = vp.limit_mode === 'absolute' ? vp.abs_height_limit_m : (outdoorAbs + vp.abs_height_limit_m);
    const ox = origin ? origin[0] : 0;
    const oy = origin ? origin[1] : 0;

    if (!vp.aviation_slope_enabled || !(vp.aviation_slope_ratio > 0) || !parcelPolygon || !parcelPolygon.length) {
      return {
        enabled: false, ox, oy, gx: 0, gy: 0, z_center: baseZ,
        parcel_min_z: baseZ, parcel_max_z: baseZ, parcel_span_m: 0,
        slope_ratio: vp.aviation_slope_ratio || 20,
        rise_azimuth_deg: vp.aviation_rise_azimuth_deg || 218.8,
        ref_anchor: vp.aviation_ref_anchor || 'parcel_center',
      };
    }

    const azRad = (vp.aviation_rise_azimuth_deg || 0) * DEG2RAD;
    const ux = Math.sin(azRad), uy = Math.cos(azRad);
    const slope = 1.0 / Math.max(1.0, vp.aviation_slope_ratio);
    const gx = ux * slope, gy = uy * slope;

    let sMin = Infinity, sMax = -Infinity;
    for (const p of parcelPolygon) {
      const s = (p[0] - ox) * ux + (p[1] - oy) * uy;
      if (s < sMin) sMin = s;
      if (s > sMax) sMax = s;
    }
    const anchor = vp.aviation_ref_anchor || 'parcel_center';
    const s0 = anchor === 'low_edge' ? sMin : (anchor === 'high_edge' ? sMax : 0.0);
    const zCenter = baseZ - s0 * slope;
    const pMinZ = zCenter + sMin * slope;
    const pMaxZ = zCenter + sMax * slope;
    return {
      enabled: true, ox, oy, gx, gy,
      z_center: +zCenter.toFixed(4),
      parcel_min_z: +pMinZ.toFixed(3),
      parcel_max_z: +pMaxZ.toFixed(3),
      parcel_span_m: +(sMax - sMin).toFixed(2),
      slope_ratio: +vp.aviation_slope_ratio,
      rise_azimuth_deg: +(vp.aviation_rise_azimuth_deg || 0),
      ref_anchor: anchor,
    };
  }

  function evalCeilingZ(x, y, plane) {
    return plane.z_center + plane.gx * (x - plane.ox) + plane.gy * (y - plane.oy);
  }

  function computeBuildingHeights(vp, floors, footprintPts, rooftopPts, ceilingPlane) {
    const fl = Math.max(1, Math.round(floors));
    const outdoorAbs = vp.ground_abs_m + vp.site_fill_m;
    const firstH = vp.is_stilt_ground ? vp.stilt_height_m : vp.first_floor_height_m;
    const roofSlabRel = vp.indoor_outdoor_diff_m + firstH + Math.max(0, fl - 1) * vp.standard_floor_height_m;
    const parapetTopRel = roofSlabRel + vp.parapet_height_m;
    const rooftopTopRel = roofSlabRel + Math.max(vp.parapet_height_m, vp.rooftop_room_height_m);
    const parapetTopAbs = outdoorAbs + parapetTopRel;
    const maxAbsElev = outdoorAbs + rooftopTopRel;
    const rooftopExemptSpacing = vp.rooftop_room_height_m <= 6.0 + 1e-9 && vp.rooftop_room_area_ratio <= 0.125 + 1e-9;
    const rooftopExemptFar = vp.rooftop_room_area_ratio <= 0.125 + 1e-9;
    const spacingCalcH = rooftopExemptSpacing ? parapetTopRel : rooftopTopRel;

    let localLimitAbs, localMinLim, localMaxLim, limitRefRel, marginM, avail;
    let critPart = '屋顶机房', critPt = null;

    if (ceilingPlane && ceilingPlane.enabled && footprintPts && footprintPts.length) {
      let bestMargin = Infinity, bestLim = ceilingPlane.z_center;
      let parapetMinLim = Infinity, parapetMaxLim = -Infinity;
      for (const pt of footprintPts) {
        const zl = evalCeilingZ(pt[0], pt[1], ceilingPlane);
        if (zl < parapetMinLim) parapetMinLim = zl;
        if (zl > parapetMaxLim) parapetMaxLim = zl;
        const m = zl - parapetTopAbs;
        if (m < bestMargin) {
          bestMargin = m; bestLim = zl; critPt = pt; critPart = '女儿墙顶';
        }
      }
      let rtMinLim = parapetMinLim;
      if (vp.rooftop_room_height_m > vp.parapet_height_m + 0.01) {
        const rtPts = (rooftopPts && rooftopPts.length) ? rooftopPts : footprintPts;
        rtMinLim = Infinity;
        for (const pt of rtPts) {
          const zl = evalCeilingZ(pt[0], pt[1], ceilingPlane);
          if (zl < rtMinLim) rtMinLim = zl;
          const m = zl - maxAbsElev;
          if (m < bestMargin) {
            bestMargin = m; bestLim = zl; critPt = pt; critPart = '屋顶机房顶';
          }
        }
      }
      localLimitAbs = bestLim;
      localMinLim = parapetMinLim;
      localMaxLim = parapetMaxLim;
      marginM = bestMargin;
      limitRefRel = localLimitAbs - outdoorAbs;
      const effCapParapet = parapetMinLim - outdoorAbs - vp.parapet_height_m;
      const effCapRt = rtMinLim - outdoorAbs - Math.max(vp.parapet_height_m, vp.rooftop_room_height_m);
      avail = Math.min(effCapParapet, effCapRt) - vp.indoor_outdoor_diff_m - firstH;
    } else {
      localLimitAbs = vp.limit_mode === 'absolute' ? vp.abs_height_limit_m : (outdoorAbs + vp.abs_height_limit_m);
      localMinLim = localLimitAbs;
      localMaxLim = localLimitAbs;
      limitRefRel = vp.limit_mode === 'absolute' ? (vp.abs_height_limit_m - outdoorAbs) : vp.abs_height_limit_m;
      marginM = vp.limit_mode === 'absolute' ? (vp.abs_height_limit_m - maxAbsElev) : (vp.abs_height_limit_m - rooftopTopRel);
      avail = limitRefRel - vp.indoor_outdoor_diff_m - Math.max(vp.parapet_height_m, vp.rooftop_room_height_m) - firstH;
    }

    const maxFeasibleFloors = avail < 0 ? 0 : 1 + Math.floor((avail + 1e-9) / vp.standard_floor_height_m);
    const maxStdHForFloors = fl > 1 ? avail / (fl - 1) : 99.0;

    return {
      outdoor_abs_m: +outdoorAbs.toFixed(3),
      roof_slab_rel_m: +roofSlabRel.toFixed(3),
      parapet_top_rel_m: +parapetTopRel.toFixed(3),
      rooftop_top_rel_m: +rooftopTopRel.toFixed(3),
      parapet_top_abs_m: +parapetTopAbs.toFixed(3),
      max_abs_elev_m: +maxAbsElev.toFixed(3),
      spacing_calc_h_m: +spacingCalcH.toFixed(3),
      local_limit_abs_m: +localLimitAbs.toFixed(3),
      local_limit_min_m: +localMinLim.toFixed(3),
      local_limit_max_m: +localMaxLim.toFixed(3),
      limit_avail_rel_m: +limitRefRel.toFixed(3),
      height_margin_m: +marginM.toFixed(3),
      crit_part: critPart,
      crit_pt: critPt ? [+critPt[0].toFixed(3), +critPt[1].toFixed(3)] : null,
      max_feasible_floors: maxFeasibleFloors,
      max_std_h_for_floors: +maxStdHForFloors.toFixed(3),
      rooftop_exempt_spacing: rooftopExemptSpacing,
      rooftop_exempt_far: rooftopExemptFar,
    };
  }

  function currentAxisAngleDeg(bld) {
    return ((bld.axis_angle_deg + (bld.drot_deg || 0)) % 180 + 180) % 180;
  }

  function currentSouthAzimuthDeg(bld) {
    let a = bld.axis_angle_deg + (bld.drot_deg || 0);
    while (a > 90) a -= 180;
    while (a <= -90) a += 180;
    return a;
  }

  function transformBuildingFootprint(bld) {
    const dxL = bld.dx_local || 0;
    const dyL = bld.dy_local || 0;
    const drot = bld.drot_deg || 0;
    const basePts = bld.base_footprint;
    if (Math.abs(dxL) < 1e-9 && Math.abs(dyL) < 1e-9 && Math.abs(drot) < 1e-9) {
      return basePts.map(p => [p[0], p[1]]);
    }
    const th = bld.axis_angle_deg * DEG2RAD;
    const ux = Math.cos(th), uy = Math.sin(th);
    const vx = -Math.sin(th), vy = Math.cos(th);
    const tx = dxL * ux + dyL * vx;
    const ty = dxL * uy + dyL * vy;
    const cx = bld.centroid[0], cy = bld.centroid[1];
    const dr = drot * DEG2RAD;
    const cdr = Math.cos(dr), sdr = Math.sin(dr);
    return basePts.map(p => {
      const rx = p[0] - cx, ry = p[1] - cy;
      return [
        cx + rx * cdr - ry * sdr + tx,
        cy + rx * sdr + ry * cdr + ty,
      ];
    });
  }

  function transformedCentroid(bld) {
    const dxL = bld.dx_local || 0;
    const dyL = bld.dy_local || 0;
    const th = bld.axis_angle_deg * DEG2RAD;
    const ux = Math.cos(th), uy = Math.sin(th);
    const vx = -Math.sin(th), vy = Math.cos(th);
    return [
      bld.centroid[0] + dxL * ux + dyL * vx,
      bld.centroid[1] + dxL * uy + dyL * vy,
    ];
  }

  function buildRooftopBoxFootprint(bld, areaRatio) {
    const pts = transformBuildingFootprint(bld);
    const [cx, cy] = transformedCentroid(bld);
    const axisRad = currentAxisAngleDeg(bld) * DEG2RAD;
    const ux = Math.cos(axisRad), uy = Math.sin(axisRad);
    const vx = -Math.sin(axisRad), vy = Math.cos(axisRad);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
      const lx = (p[0] - cx) * ux + (p[1] - cy) * uy;
      const ly = (p[0] - cx) * vx + (p[1] - cy) * vy;
      if (lx < minX) minX = lx;
      if (lx > maxX) maxX = lx;
      if (ly < minY) minY = ly;
      if (ly > maxY) maxY = ly;
    }

    const ratio = Math.max(0.01, Math.min(0.50, areaRatio));
    const targetArea = Math.max(4.0, bld.area_m2 * ratio);
    const boxD = Math.min((maxY - minY) * 0.48, Math.sqrt(targetArea / 1.8));
    const boxW = Math.min((maxX - minX) * 0.70, targetArea / Math.max(boxD, 1.0));

    const lxMid = 0.5 * (minX + maxX);
    let lyMid = 0.5 * (minY + maxY) + 0.12 * (maxY - minY);
    lyMid = Math.min(lyMid, maxY - 0.8 - boxD / 2);
    lyMid = Math.max(lyMid, minY + 0.8 + boxD / 2);

    const corners = [
      [lxMid - boxW / 2, lyMid - boxD / 2],
      [lxMid + boxW / 2, lyMid - boxD / 2],
      [lxMid + boxW / 2, lyMid + boxD / 2],
      [lxMid - boxW / 2, lyMid + boxD / 2],
    ];
    return corners.map(([lx, ly]) => [cx + lx * ux + ly * vx, cy + lx * uy + ly * vy]);
  }

  function makePrism(ownerId, ownerName, poly, zMin, zMax, isRooftop) {
    const n = poly.length;
    const ax = new Float64Array(n);
    const ay = new Float64Array(n);
    const dx = new Float64Array(n);
    const dy = new Float64Array(n);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      ax[i] = a[0]; ay[i] = a[1];
      dx[i] = b[0] - a[0]; dy[i] = b[1] - a[1];
      if (a[0] < minX) minX = a[0];
      if (a[0] > maxX) maxX = a[0];
      if (a[1] < minY) minY = a[1];
      if (a[1] > maxY) maxY = a[1];
    }
    return { ownerId, ownerName, poly, zMin, zMax, isRooftop: !!isRooftop, n, ax, ay, dx, dy, minX, minY, maxX, maxY };
  }

  function pointInPoly(px, py, poly) {
    let inside = false;
    const n = poly.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = poly[i][0], yi = poly[i][1];
      const xj = poly[j][0], yj = poly[j][1];
      if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi + 1e-18) + xi)) {
        inside = !inside;
      }
    }
    return inside;
  }

  function extractSouthWindows2D(bld, winWidth = 1.80, sampleSpacing = 3.60) {
    const pts = transformBuildingFootprint(bld);
    const axisRad = currentAxisAngleDeg(bld) * DEG2RAD;
    const snx = Math.sin(axisRad), sny = -Math.cos(axisRad);
    const ux = Math.cos(axisRad), uy = Math.sin(axisRad);
    const [cx, cy] = transformedCentroid(bld);
    const windows = [];
    const n = pts.length;

    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const ex = b[0] - a[0], ey = b[1] - a[1];
      const segLen = Math.hypot(ex, ey);
      if (segLen < 2.2) continue;
      const nx = ey / segLen, ny = -ex / segLen;
      if (nx * snx + ny * sny < 0.85) continue;

      const tx = ex / segLen, ty = ey / segLen;
      const margin = 0.45;
      const usable = segLen - 2 * margin;
      let centers, effW;
      if (usable < winWidth) {
        centers = [segLen / 2];
        effW = Math.min(winWidth, Math.max(0.8, segLen - 0.4));
      } else {
        const count = Math.max(1, Math.round(usable / sampleSpacing));
        const step = usable / count;
        centers = [];
        for (let k = 0; k < count; k++) centers.push(margin + (k + 0.5) * step);
        effW = winWidth;
      }

      const outOffset = 0.03;
      for (const sPos of centers) {
        const mx = a[0] + tx * sPos + nx * outOffset;
        const my = a[1] + ty * sPos + ny * outOffset;
        const hw = effW / 2;
        const localU = (mx - cx) * ux + (my - cy) * uy;
        windows.push({
          left: [mx - tx * hw, my - ty * hw],
          mid: [mx, my],
          right: [mx + tx * hw, my + ty * hw],
          normal: [nx, ny],
          tangent: [tx, ty],
          width_m: +effW.toFixed(2),
          local_u: +localU.toFixed(2),
        });
      }
    }

    windows.sort((a, b) => a.local_u - b.local_u);
    windows.forEach((w, idx) => { w.bay_index = idx + 1; });
    return windows;
  }

  function computeSunlightAnalysis(site, vertical, region, sunCfg, stepOverride) {
    const dtMin = Math.max(1, Math.round(stepOverride || sunCfg.step_minutes || 1));
    const prisms = [];
    const bldVp = {};
    const bldH = {};

    for (const b of site.buildings) {
      const vp = mergeVertical(vertical, b.vertical_override);
      bldVp[b.id] = vp;
      const hi = computeBuildingHeights(vp, b.floors);
      bldH[b.id] = hi;
      const fp = transformBuildingFootprint(b);
      prisms.push(makePrism(b.id, b.name, fp, hi.outdoor_abs_m, hi.parapet_top_abs_m, false));
      if (sunCfg.include_rooftop_shade && vp.rooftop_room_height_m > vp.parapet_height_m + 0.01) {
        const rtPoly = buildRooftopBoxFootprint(b, vp.rooftop_room_area_ratio);
        prisms.push(makePrism(b.id, `${b.name}屋顶机房`, rtPoly, hi.parapet_top_abs_m - 0.1, hi.max_abs_elev_m, true));
      }
    }

    if (site.external_obstacles) {
      for (const obs of site.external_obstacles) {
        prisms.push(makePrism(obs.id, obs.name, obs.footprint, obs.base_abs_m, obs.base_abs_m + obs.height_m, false));
      }
    }

    const minIncSin = Math.sin((sunCfg.min_incidence_deg || 15.0) * DEG2RAD);
    const reqMin = sunCfg.required_continuous_min || 60;
    const buildingResults = [];
    let totalWindows = 0, passedWindows = 0, totalFloors = 0, passedFloors = 0;

    for (const b of site.buildings) {
      const vp = bldVp[b.id];
      const southAz = currentSouthAzimuthDeg(b);
      const effWin = getEffectiveSunlightWindow(southAz);
      const startM = Math.round(effWin.startH * 60);
      const endM = Math.round(effWin.endH * 60);
      const maxWinMin = endM - startM;

      const sampleMinutes = [];
      for (let m = startM; m <= endM; m += dtMin) sampleMinutes.push(m);
      const T = sampleMinutes.length;

      const sxArr = new Float64Array(T);
      const syArr = new Float64Array(T);
      const szArr = new Float64Array(T);
      for (let ti = 0; ti < T; ti++) {
        const sv = sunVectorTST(sampleMinutes[ti] / 60, region.lat, sunCfg.declination_deg);
        sxArr[ti] = sv.sx; syArr[ti] = sv.sy; szArr[ti] = sv.sz;
      }

      const win2d = extractSouthWindows2D(b, sunCfg.window_width_m, sunCfg.window_sample_spacing_m);
      const startFloor = vp.is_stilt_ground ? 2 : 1;
      const firstH = vp.is_stilt_ground ? vp.stilt_height_m : vp.first_floor_height_m;
      const outdoorAbs = vp.ground_abs_m + vp.site_fill_m;
      const resFloors = [];
      const pzArr = [];
      for (let fl = startFloor; fl <= b.floors; fl++) {
        resFloors.push(fl);
        const baseRel = fl === 1
          ? vp.indoor_outdoor_diff_m
          : vp.indoor_outdoor_diff_m + firstH + (fl - 2) * vp.standard_floor_height_m;
        pzArr.push(outdoorAbs + baseRel + sunCfg.window_sill_m);
      }
      const F = resFloors.length;
      const floorWinGrid = Array.from({ length: F }, () => []);
      const bldBlockers = {};

      // Pre-allocate edge hit buffer per (pt, prism) for fast reuse
      for (const w of win2d) {
        const nx = w.normal[0], ny = w.normal[1];
        const incOk = new Uint8Array(T);
        for (let ti = 0; ti < T; ti++) {
          incOk[ti] = (szArr[ti] > 1e-4 && (sxArr[ti] * nx + syArr[ti] * ny) >= minIncSin) ? 1 : 0;
        }
        const ptsToTest = sunCfg.full_window_mode ? [w.left, w.mid, w.right] : [w.mid];
        const blockerIdx = new Int16Array(F * T);
        blockerIdx.fill(-1);

        for (const ptXY of ptsToTest) {
          const px = ptXY[0], py = ptXY[1];
          for (let pIdx = 0; pIdx < prisms.length; pIdx++) {
            const pr = prisms[pIdx];
            // Quick skip if lowest floor is above prism top
            if (F === 0 || pzArr[0] >= pr.zMax - 1e-4) continue;

            for (let ti = 0; ti < T; ti++) {
              if (!incOk[ti]) continue;
              const sx = sxArr[ti], sy = syArr[ti], sz = szArr[ti];

              // Compute 2D ray-edge crossings ONCE across all F floors for this (pt, prism, time)
              let hitCount = 0;
              // Inline max 8 hits is plenty for 16-vertex prism
              let h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0;
              let extraHits = null;
              for (let ei = 0; ei < pr.n; ei++) {
                const denom = sx * pr.dy[ei] - sy * pr.dx[ei];
                if (Math.abs(denom) <= 1e-10) continue;
                const qx = pr.ax[ei] - px;
                const qy = pr.ay[ei] - py;
                const t = (qx * pr.dy[ei] - qy * pr.dx[ei]) / denom;
                if (t < 0.02) continue;
                const u = (qx * sy - qy * sx) / denom;
                if (u < -1e-7 || u > 1.0 + 1e-7) continue;
                if (hitCount === 0) h0 = t;
                else if (hitCount === 1) h1 = t;
                else if (hitCount === 2) h2 = t;
                else if (hitCount === 3) h3 = t;
                else if (hitCount === 4) h4 = t;
                else if (hitCount === 5) h5 = t;
                else {
                  if (!extraHits) extraHits = [];
                  extraHits.push(t);
                }
                hitCount++;
              }

              // Test each floor against cached edge crossings + cap fallback
              for (let fi = 0; fi < F; fi++) {
                const cell = fi * T + ti;
                if (blockerIdx[cell] !== -1) continue;
                const pz = pzArr[fi];
                if (pz >= pr.zMax - 1e-4) continue;
                const tTop = (pr.zMax - pz) / sz;
                const tBot = Math.max(0.02, (pr.zMin - pz) / sz);
                if (tBot > tTop) continue;

                let hit = false;
                if (hitCount > 0 && h0 >= tBot && h0 <= tTop) hit = true;
                else if (hitCount > 1 && h1 >= tBot && h1 <= tTop) hit = true;
                else if (hitCount > 2 && h2 >= tBot && h2 <= tTop) hit = true;
                else if (hitCount > 3 && h3 >= tBot && h3 <= tTop) hit = true;
                else if (hitCount > 4 && h4 >= tBot && h4 <= tTop) hit = true;
                else if (hitCount > 5 && h5 >= tBot && h5 <= tTop) hit = true;
                else if (extraHits) {
                  for (let k = 0; k < extraHits.length; k++) {
                    if (extraHits[k] >= tBot && extraHits[k] <= tTop) { hit = true; break; }
                  }
                }

                if (!hit) {
                  const x1 = px + tTop * sx, y1 = py + tTop * sy;
                  if (x1 >= pr.minX && x1 <= pr.maxX && y1 >= pr.minY && y1 <= pr.maxY && pointInPoly(x1, y1, pr.poly)) {
                    hit = true;
                  } else if (pr.isRooftop) {
                    const x0 = px + tBot * sx, y0 = py + tBot * sy;
                    if (x0 >= pr.minX && x0 <= pr.maxX && y0 >= pr.minY && y0 <= pr.maxY && pointInPoly(x0, y0, pr.poly)) {
                      hit = true;
                    }
                  }
                }

                if (hit) blockerIdx[cell] = pIdx;
              }
            }
          }
        }

        // Summarize runs per floor
        for (let fi = 0; fi < F; fi++) {
          const offset = fi * T;
          let maxCont = 0, totalLit = 0, runStart = -1;
          let bestS = -1, bestE = -1;
          const localBlocker = {};

          for (let ti = 0; ti < T; ti++) {
            const bIdx = blockerIdx[offset + ti];
            const isLit = incOk[ti] === 1 && bIdx === -1;
            if (isLit) {
              totalLit += dtMin;
              if (runStart < 0) runStart = ti;
            } else {
              if (incOk[ti] === 1 && bIdx >= 0) {
                const nm = prisms[bIdx].ownerName;
                localBlocker[nm] = (localBlocker[nm] || 0) + dtMin;
                bldBlockers[nm] = (bldBlockers[nm] || 0) + dtMin;
              }
              if (runStart >= 0) {
                const rMin = (ti - runStart) * dtMin;
                if (rMin > maxCont) {
                  maxCont = rMin;
                  bestS = sampleMinutes[runStart];
                  bestE = sampleMinutes[ti - 1];
                }
                runStart = -1;
              }
            }
          }
          if (runStart >= 0) {
            const rMin = (T - runStart) * dtMin;
            if (rMin > maxCont) {
              maxCont = rMin;
              bestS = sampleMinutes[runStart];
              bestE = sampleMinutes[T - 1];
            }
          }

          maxCont = Math.min(maxCont, maxWinMin);
          totalLit = Math.min(totalLit, maxWinMin);
          let mainBlocker = null, maxBlkVal = 0;
          for (const nm of Object.keys(localBlocker)) {
            if (localBlocker[nm] > maxBlkVal) { maxBlkVal = localBlocker[nm]; mainBlocker = nm; }
          }

          floorWinGrid[fi].push({
            bay_index: w.bay_index,
            mid: [+w.mid[0].toFixed(3), +w.mid[1].toFixed(3)],
            normal: w.normal,
            tangent: w.tangent,
            width_m: w.width_m,
            sill_abs_z: +pzArr[fi].toFixed(3),
            max_continuous_min: maxCont,
            total_lit_min: totalLit,
            pass: maxCont >= reqMin,
            best_span: bestS >= 0 ? `${formatHM(bestS / 60)}~${formatHM(bestE / 60)}` : '无有效日照',
            main_blocker: mainBlocker,
          });
        }
      }

      const floorDetails = [];
      let bldPass = 0, bldTotal = 0, bldMin = 9999;
      for (let fi = 0; fi < F; fi++) {
        const fw = floorWinGrid[fi];
        let fpCnt = 0, fMin = 9999;
        for (const w of fw) {
          if (w.pass) fpCnt++;
          if (w.max_continuous_min < fMin) fMin = w.max_continuous_min;
        }
        const fAll = fpCnt === fw.length && fw.length > 0;
        bldTotal += fw.length;
        bldPass += fpCnt;
        totalWindows += fw.length;
        passedWindows += fpCnt;
        if (fMin < bldMin) bldMin = fMin;
        totalFloors++;
        if (fAll) passedFloors++;

        floorDetails.push({
          floor: resFloors[fi],
          sill_abs_z: +pzArr[fi].toFixed(3),
          min_continuous_min: fw.length > 0 ? fMin : 0,
          pass_windows: fpCnt,
          total_windows: fw.length,
          pass: fAll,
          windows: fw,
        });
      }

      const failingFloors = floorDetails.filter(f => !f.pass).map(f => f.floor);
      const topBlockers = Object.entries(bldBlockers).sort((a, b) => b[1] - a[1]).slice(0, 3).map(e => e[0]);

      buildingResults.push({
        id: b.id,
        name: b.name,
        floors: b.floors,
        is_stilt_ground: vp.is_stilt_ground,
        start_res_floor: startFloor,
        south_azimuth_deg: +southAz.toFixed(2),
        rounded_azimuth_deg: effWin.roundedDeg,
        effective_window_desc: effWin.desc,
        effective_start_h: effWin.startH,
        effective_end_h: effWin.endH,
        pass_windows: bldPass,
        total_windows: bldTotal,
        pass_rate_pct: +(100 * bldPass / Math.max(1, bldTotal)).toFixed(1),
        min_continuous_min: bldTotal > 0 ? bldMin : 0,
        failing_floors: failingFloors,
        pass: failingFloors.length === 0,
        top_blockers: topBlockers,
        floor_details: floorDetails,
      });
    }

    return {
      lat: region.lat,
      declination_deg: sunCfg.declination_deg,
      step_minutes: dtMin,
      required_continuous_min: reqMin,
      full_window_mode: sunCfg.full_window_mode,
      include_rooftop_shade: sunCfg.include_rooftop_shade,
      overall_pass: passedWindows === totalWindows && totalWindows > 0,
      passed_windows: passedWindows,
      total_windows: totalWindows,
      window_pass_rate_pct: +(100 * passedWindows / Math.max(1, totalWindows)).toFixed(1),
      passed_floors: passedFloors,
      total_floors: totalFloors,
      buildings: buildingResults,
    };
  }

  return {
    getEffectiveSunlightWindow,
    sunVectorTST,
    formatHM,
    mergeVertical,
    getCeilingPlane,
    evalCeilingZ,
    computeBuildingHeights,
    currentAxisAngleDeg,
    currentSouthAzimuthDeg,
    transformBuildingFootprint,
    transformedCentroid,
    buildRooftopBoxFootprint,
    extractSouthWindows2D,
    computeSunlightAnalysis,
    pointInPoly,
  };
}));
