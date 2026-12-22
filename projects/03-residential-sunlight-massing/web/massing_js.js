/* Browser + Node.js UMD Parametric South-Boundary Shifting & Automated Strong-Layout (强排) Solver.
 * Strictly mirrors core/massing_solver.py.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./solar_js.js'), require('./compliance_js.js'));
  } else {
    root.MassingEngine = factory(root.SolarEngine, root.ComplianceEngine);
  }
}(typeof self !== 'undefined' ? self : this, function (Solar, Comp) {
  'use strict';

  const DEG2RAD = Math.PI / 180;

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

  function polyArea(pts) {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(a) * 0.5;
  }

  function polyCentroid(pts) {
    let cx = 0, cy = 0, a = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      const f = p[0] * q[1] - q[0] * p[1];
      cx += (p[0] + q[0]) * f;
      cy += (p[1] + q[1]) * f;
      a += f;
    }
    if (Math.abs(a) < 1e-9) {
      return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
    }
    return [cx / (3 * a), cy / (3 * a)];
  }

  function clipLocalYGe(localPts, yCut) {
    if (!localPts || !localPts.length) return [];
    const out = [];
    const n = localPts.length;
    for (let i = 0; i < n; i++) {
      const a = localPts[i], b = localPts[(i + 1) % n];
      const aIn = a[1] >= yCut - 1e-9;
      const bIn = b[1] >= yCut - 1e-9;
      if (aIn && bIn) {
        out.push(b);
      } else if (aIn && !bIn) {
        const t = (yCut - a[1]) / (b[1] - a[1]);
        out.push([a[0] + t * (b[0] - a[0]), yCut]);
      } else if (!aIn && bIn) {
        const t = (yCut - a[1]) / (b[1] - a[1]);
        out.push([a[0] + t * (b[0] - a[0]), yCut]);
        out.push(b);
      }
    }
    const cleaned = [];
    for (const p of out) {
      if (!cleaned.length || Math.hypot(p[0] - cleaned[cleaned.length - 1][0], p[1] - cleaned[cleaned.length - 1][1]) > 1e-4) {
        cleaned.push(p);
      }
    }
    if (cleaned.length >= 2 && Math.hypot(cleaned[0][0] - cleaned[cleaned.length - 1][0], cleaned[0][1] - cleaned[cleaned.length - 1][1]) < 1e-4) {
      cleaned.pop();
    }
    return cleaned;
  }

  function shiftSiteSouthBoundary(baseSite, dySouthM) {
    const site = clone(baseSite);
    site.south_edge_shift_m = +(dySouthM || 0).toFixed(2);
    if (Math.abs(dySouthM || 0) < 1e-6) return site;

    const axisDeg = (baseSite.buildings && baseSite.buildings[0]) ? baseSite.buildings[0].axis_angle_deg : 29.394;
    const th = axisDeg * DEG2RAD;
    const ux = Math.cos(th), uy = Math.sin(th);
    const vx = -Math.sin(th), vy = Math.cos(th);
    const ox = baseSite.origin[0], oy = baseSite.origin[1];

    const toLocal = p => [(p[0] - ox) * ux + (p[1] - oy) * uy, (p[0] - ox) * vx + (p[1] - oy) * vy];
    const toWorld = lp => [ox + lp[0] * ux + lp[1] * vx, oy + lp[0] * uy + lp[1] * vy];

    const localPts = baseSite.parcel_polygon.map(toLocal);
    let minY = Infinity;
    for (const p of localPts) if (p[1] < minY) minY = p[1];
    const yNew = minY + dySouthM;

    let newLocal;
    if (dySouthM > 0) {
      newLocal = clipLocalYGe(localPts, yNew);
    } else {
      const n = localPts.length;
      const southIdx = [];
      for (let i = 0; i < n; i++) {
        if (Math.abs(localPts[i][1] - minY) < 0.3) southIdx.push(i);
      }
      newLocal = localPts.map(p => [p[0], p[1]]);
      if (southIdx.length >= 2) {
        let iW = southIdx[0], iE = southIdx[southIdx.length - 1];
        if (localPts[iW][0] > localPts[iE][0]) { const tmp = iW; iW = iE; iE = tmp; }
        const prevW = localPts[(iW - 1 + n) % n], curW = localPts[iW];
        const nextE = localPts[(iE + 1) % n], curE = localPts[iE];
        if (Math.abs(curW[1] - prevW[1]) > 1e-4) {
          const tw = (yNew - prevW[1]) / (curW[1] - prevW[1]);
          newLocal[iW] = [prevW[0] + tw * (curW[0] - prevW[0]), yNew];
        } else {
          newLocal[iW] = [curW[0], yNew];
        }
        if (Math.abs(curE[1] - nextE[1]) > 1e-4) {
          const te = (yNew - nextE[1]) / (curE[1] - nextE[1]);
          newLocal[iE] = [nextE[0] + te * (curE[0] - nextE[0]), yNew];
        } else {
          newLocal[iE] = [curE[0], yNew];
        }
      }
    }

    if (newLocal.length >= 3) {
      const newWorld = newLocal.map(toWorld);
      site.parcel_polygon = newWorld;
      site.parcel_area_m2 = +polyArea(newWorld).toFixed(2);
    }

    const shiftX = dySouthM * vx, shiftY = dySouthM * vy;
    for (const road of (site.roads || [])) {
      if (road.road_side === 'SE') {
        const southV = newLocal.filter(p => Math.abs(p[1] - yNew) < 0.15).sort((a, b) => a[0] - b[0]);
        if (southV.length >= 2) {
          road.redline_pts = [toWorld(southV[southV.length - 1]), toWorld(southV[0])];
        } else {
          road.redline_pts = road.redline_pts.map(p => [p[0] + shiftX, p[1] + shiftY]);
        }
      }
    }
    if (site.intersection_chord) {
      site.intersection_chord = [
        [site.intersection_chord[0][0] + shiftX, site.intersection_chord[0][1] + shiftY],
        [site.intersection_chord[1][0] + shiftX, site.intersection_chord[1][1] + shiftY],
      ];
    }
    return site;
  }

  function pointClearsInteriorEdges(px, py, localPoly, ySouth, sbSide, sbNorth) {
    if (!Solar.pointInPoly(px, py, localPoly)) return false;
    const n = localPoly.length;
    for (let i = 0; i < n; i++) {
      const a = localPoly[i], b = localPoly[(i + 1) % n];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy;
      if (l2 < 0.0025) continue;
      if (Math.abs(0.5 * (a[1] + b[1]) - ySouth) < 0.25 && Math.abs(dy) < 0.25) continue;
      const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2));
      const cx = a[0] + t * dx, cy = a[1] + t * dy;
      const vx = cx - px, vy = cy - py;
      const dist = Math.hypot(vx, vy);
      if (dist < 1e-6) return false;
      const req = Math.abs(vy) >= Math.abs(vx) ? sbNorth : sbSide;
      if (dist < req) return false;
    }
    return true;
  }

  function rowSafeXInterval(localPoly, yBot, yTop, ySouth, sbSide, sbNorth) {
    let xMinP = Infinity, xMaxP = -Infinity;
    for (const p of localPoly) {
      if (p[0] < xMinP) xMinP = p[0];
      if (p[0] > xMaxP) xMaxP = p[0];
    }
    const yMid = 0.5 * (yBot + yTop);
    const colOk = xv =>
      pointClearsInteriorEdges(xv, yBot, localPoly, ySouth, sbSide, sbNorth) &&
      pointClearsInteriorEdges(xv, yMid, localPoly, ySouth, sbSide, sbNorth) &&
      pointClearsInteriorEdges(xv, yTop, localPoly, ySouth, sbSide, sbNorth);

    let bestL = 0, bestR = -1, curL = null;
    const step = 0.5;
    let xv = xMinP + sbSide * 0.5;
    const endX = xMaxP - sbSide * 0.5;
    for (; xv <= endX; xv += step) {
      if (colOk(xv)) {
        if (curL === null) curL = xv;
      } else if (curL !== null) {
        if ((xv - step) - curL > bestR - bestL) { bestL = curL; bestR = xv - step; }
        curL = null;
      }
    }
    if (curL !== null && (xv - step) - curL > bestR - bestL) { bestL = curL; bestR = xv - step; }
    return (bestR - bestL >= 28.0) ? [bestL, bestR] : null;
  }

  function extractUnitTemplates(baseSite) {
    const axisDeg = baseSite.buildings[0].axis_angle_deg;
    const th = axisDeg * DEG2RAD;
    const ux = Math.cos(th), uy = Math.sin(th);
    const vx = -Math.sin(th), vy = Math.cos(th);
    let bWide = baseSite.buildings[0], bStd = baseSite.buildings[0];
    for (const b of baseSite.buildings) {
      if (b.face_width_m > bWide.face_width_m) bWide = b;
      if (b.face_width_m < bStd.face_width_m) bStd = b;
    }
    const makeTpl = (b, code) => {
      const [cx, cy] = b.centroid;
      const lpts = b.base_footprint.map(p => [(p[0] - cx) * ux + (p[1] - cy) * uy, (p[0] - cx) * vx + (p[1] - cy) * vy]);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of lpts) {
        if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
        if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
      }
      const mx = 0.5 * (x0 + x1), my = 0.5 * (y0 + y1);
      return {
        code,
        unit_code: b.unit_code || (code === 'WIDE' ? 'A1' : 'C1'),
        unit_type: b.unit_type || (code === 'WIDE' ? '小高层A1' : '小高层C1'),
        far_area_per_floor_m2: b.far_area_per_floor_m2 || null,
        footprint_base_area_m2: b.footprint_base_area_m2 || null,
        units_per_floor: b.units_per_floor || 4,
        local_pts: lpts.map(p => [p[0] - mx, p[1] - my]),
        width: x1 - x0,
        depth: y1 - y0,
        area_m2: b.area_m2,
      };
    };
    return { STD: makeTpl(bStd, 'STD'), WIDE: makeTpl(bWide, 'WIDE') };
  }

  function placeTemplateBuilding(tpl, bid, name, rowName, localCx, localCy, floors, origin, axisDeg, verticalOverride) {
    const th = axisDeg * DEG2RAD;
    const ux = Math.cos(th), uy = Math.sin(th);
    const vx = -Math.sin(th), vy = Math.cos(th);
    const ox = origin[0], oy = origin[1];
    const fp = tpl.local_pts.map(p => {
      const lx = localCx + p[0], ly = localCy + p[1];
      return [ox + lx * ux + ly * vx, oy + lx * uy + ly * vy];
    });
    const c = polyCentroid(fp);
    const southAz = axisDeg <= 90 ? axisDeg : axisDeg - 180;
    return {
      id: bid, name, cad_entity_idx: -1, cad_label: `${floors}F`, floors,
      base_footprint: fp, footprint: fp, centroid: c, current_centroid: c,
      area_m2: +polyArea(fp).toFixed(2),
      axis_angle_deg: axisDeg, south_azimuth_deg: southAz, current_south_azimuth_deg: southAz,
      face_width_m: +tpl.width.toFixed(2), gable_depth_m: +tpl.depth.toFixed(2),
      row_name: rowName, dx_local: 0, dy_local: 0, drot_deg: 0,
      vertical_override: verticalOverride ? clone(verticalOverride) : null,
      merged_group: null,
      unit_code: tpl.unit_code || '',
      unit_type: tpl.unit_type || '',
      far_area_per_floor_m2: tpl.far_area_per_floor_m2 || null,
      footprint_base_area_m2: tpl.footprint_base_area_m2 || null,
      units_per_floor: tpl.units_per_floor || 4,
    };
  }

  function packRowBuildings(xLeft, xRight, yCenter, rowName, templates, allowAttached, gableGap, origin, axisDeg, floors, startSeq) {
    const availW = xRight - xLeft;
    const wStd = templates.STD.width, wWide = templates.WIDE.width;
    const xMid = 0.5 * (xLeft + xRight);
    const tag = rowName[0];

    if (availW >= 2 * wWide + gableGap) {
      const gap = Math.min(24.0, Math.max(gableGap, availW - 2 * wWide));
      const span = 2 * wWide + gap;
      return [
        placeTemplateBuilding(templates.WIDE, `B${startSeq}`, `${startSeq}#楼(${tag}西)`, rowName, xMid - span / 2 + wWide / 2, yCenter, floors, origin, axisDeg),
        placeTemplateBuilding(templates.WIDE, `B${startSeq + 1}`, `${startSeq + 1}#楼(${tag}东)`, rowName, xMid + span / 2 - wWide / 2, yCenter, floors, origin, axisDeg),
      ];
    }
    if (availW >= wWide + wStd + gableGap) {
      const gap = Math.min(24.0, Math.max(gableGap, availW - wWide - wStd));
      const span = wWide + wStd + gap;
      return [
        placeTemplateBuilding(templates.WIDE, `B${startSeq}`, `${startSeq}#楼(${tag}西)`, rowName, xMid - span / 2 + wWide / 2, yCenter, floors, origin, axisDeg),
        placeTemplateBuilding(templates.STD, `B${startSeq + 1}`, `${startSeq + 1}#楼(${tag}东)`, rowName, xMid + span / 2 - wStd / 2, yCenter, floors, origin, axisDeg),
      ];
    }
    if (availW >= 2 * wStd + gableGap) {
      const gap = Math.min(24.0, Math.max(gableGap, availW - 2 * wStd));
      const span = 2 * wStd + gap;
      return [
        placeTemplateBuilding(templates.STD, `B${startSeq}`, `${startSeq}#楼(${tag}西)`, rowName, xMid - span / 2 + wStd / 2, yCenter, floors, origin, axisDeg),
        placeTemplateBuilding(templates.STD, `B${startSeq + 1}`, `${startSeq + 1}#楼(${tag}东)`, rowName, xMid + span / 2 - wStd / 2, yCenter, floors, origin, axisDeg),
      ];
    }
    if (allowAttached && availW >= 2 * wStd) {
      return [
        placeTemplateBuilding(templates.STD, `B${startSeq}`, `${startSeq}#楼(${tag}西)`, rowName, xMid - wStd / 2, yCenter, floors, origin, axisDeg),
        placeTemplateBuilding(templates.STD, `B${startSeq + 1}`, `${startSeq + 1}#楼(${tag}东)`, rowName, xMid + wStd / 2, yCenter, floors, origin, axisDeg),
      ];
    }
    if (availW >= wWide) {
      return [placeTemplateBuilding(templates.WIDE, `B${startSeq}`, `${startSeq}#楼(${tag}栋)`, rowName, xMid, yCenter, floors, origin, axisDeg)];
    }
    if (availW >= wStd) {
      return [placeTemplateBuilding(templates.STD, `B${startSeq}`, `${startSeq}#楼(${tag}栋)`, rowName, xMid, yCenter, floors, origin, axisDeg)];
    }
    return [];
  }

  function rescueCompliance(siteIn, vp, region, sunCfg, respectFar) {
    const site = clone(siteIn);
    const plane = Solar.getCeilingPlane(vp, site.parcel_polygon, site.origin);

    // 1) Cap to ceiling max feasible floors
    for (const b of site.buildings) {
      const bvp = Solar.mergeVertical(vp, b.vertical_override);
      const rt = Solar.buildRooftopBoxFootprint(b, bvp.rooftop_room_area_ratio);
      const hi = Solar.computeBuildingHeights(bvp, b.floors, Solar.transformBuildingFootprint(b), rt, plane);
      b.floors = Math.max(1, Math.min(b.floors, hi.max_feasible_floors));
    }

    // 2) Respect target FAR (trim south-most tallest first)
    if (respectFar && site.buildings.length) {
      for (let it = 0; it < 40; it++) {
        let farGfa = 0;
        for (const b of site.buildings) {
          const bvp = Solar.mergeVertical(vp, b.vertical_override);
          farGfa += b.area_m2 * (b.floors - (bvp.is_stilt_ground ? 1 : 0));
        }
        if (farGfa / site.parcel_area_m2 <= region.custom_far_limit + 1e-4) break;
        let cand = site.buildings[0];
        for (const b of site.buildings) {
          if (b.floors > cand.floors || (b.floors === cand.floors && b.centroid[1] < cand.centroid[1])) cand = b;
        }
        if (cand.floors <= 2) break;
        cand.floors--;
      }
    }

    // 3) Fast 5-min sunlight rescue loop
    for (let it = 0; it < 18; it++) {
      const sun5 = Solar.computeSunlightAnalysis(site, vp, region, sunCfg, 5);
      if (sun5.overall_pass) break;
      const scores = {};
      for (const br of sun5.buildings) {
        if (br.pass) continue;
        for (const blkNm of br.top_blockers) {
          for (const b of site.buildings) {
            if (blkNm.includes(b.name) && b.id !== br.id) {
              scores[b.id] = (scores[b.id] || 0) + br.failing_floors.length;
            }
          }
        }
      }
      const bestId = Object.keys(scores).sort((a, b) => scores[b] - scores[a])[0];
      if (!bestId) break;
      const blkB = site.buildings.find(b => b.id === bestId);
      if (!blkB || blkB.floors <= 3) break;
      blkB.floors--;
    }

    // 4) Fine 1-min verification & adjustment
    let audit = null;
    for (let it = 0; it < 10; it++) {
      const sun1 = Solar.computeSunlightAnalysis(site, vp, region, sunCfg, 1);
      audit = Comp.runComplianceAudit(site, vp, region, sunCfg, sun1);
      if (audit.counts.fail === 0) break;
      if (!sun1.overall_pass) {
        const scores = {};
        for (const br of sun1.buildings) {
          if (br.pass) continue;
          for (const blkNm of br.top_blockers) {
            for (const b of site.buildings) {
              if (blkNm.includes(b.name) && b.id !== br.id) {
                scores[b.id] = (scores[b.id] || 0) + br.failing_floors.length;
              }
            }
          }
        }
        const bestId = Object.keys(scores).sort((a, b) => scores[b] - scores[a])[0];
        if (bestId) {
          const blkB = site.buildings.find(b => b.id === bestId);
          if (blkB && blkB.floors > 3) { blkB.floors--; continue; }
        }
      }
      break;
    }
    return { site, audit };
  }

  function autoGenerateMassingSchemes(baseSite, dySouthM, baseVp, region, sunCfg, options) {
    const opts = options || {};
    const respectFar = opts.respectFar !== false;
    const shiftedSite = shiftSiteSouthBoundary(baseSite, dySouthM);
    const axisDeg = (baseSite.buildings && baseSite.buildings[0]) ? baseSite.buildings[0].axis_angle_deg : 29.394;
    const th = axisDeg * DEG2RAD;
    const ux = Math.cos(th), uy = Math.sin(th);
    const vx = -Math.sin(th), vy = Math.cos(th);
    const ox = baseSite.origin[0], oy = baseSite.origin[1];

    const localPoly = shiftedSite.parcel_polygon.map(p => [(p[0] - ox) * ux + (p[1] - oy) * uy, (p[0] - ox) * vx + (p[1] - oy) * vy]);
    let yMin = Infinity, yMax = -Infinity;
    for (const p of localPoly) { if (p[1] < yMin) yMin = p[1]; if (p[1] > yMax) yMax = p[1]; }

    const templates = extractUnitTemplates(baseSite);
    const isInside = region.zone === 'inside_puxi_inner_ring';
    const sbSouth = opts.sbSouth || 8.3;
    const sbNorth = isInside ? 12.3 : 15.3;
    const sbSide = 12.2;
    const rowDepth = templates.STD.depth;
    const minRowGap = isInside ? 24.3 : 30.3;

    function buildPackedSite(vp, allowAttached, gableGap, preferredRowGap, forcedRows, stiltNorthMid, southFloorBias) {
      let yTopLegal = yMax - sbNorth;
      for (let ys = yMax - 12.0; ys > yMin + sbSouth + rowDepth; ys -= 1.0) {
        if (rowSafeXInterval(localPoly, ys - rowDepth, ys, yMin, sbSide, sbNorth)) {
          yTopLegal = ys; break;
        }
      }
      const usableDepth = yTopLegal - (yMin + sbSouth);
      let maxNRows = 1;
      for (let nr = 4; nr >= 1; nr--) {
        if (usableDepth >= nr * rowDepth + (nr - 1) * minRowGap) { maxNRows = nr; break; }
      }
      const nRows = Math.max(1, forcedRows ? Math.min(maxNRows, forcedRows) : maxNRows);

      let rowYs;
      if (nRows === 1) {
        rowYs = [yMin + sbSouth + rowDepth / 2 + Math.max(0, (usableDepth - rowDepth) * 0.5)];
      } else {
        const maxGap = (usableDepth - nRows * rowDepth) / (nRows - 1);
        const gap = Math.max(minRowGap, Math.min(preferredRowGap, maxGap));
        const totalSpan = nRows * rowDepth + (nRows - 1) * gap;
        const yStart = yMin + sbSouth + Math.max(0, Math.min(2.0, (usableDepth - totalSpan) * 0.15));
        const sn = [];
        for (let r = 0; r < nRows; r++) sn.push(yStart + rowDepth / 2 + r * (rowDepth + gap));
        rowYs = sn.reverse();
      }

      const rnames = { 1: ['主排'], 2: ['北排', '南排'], 3: ['北排', '中排', '南排'], 4: ['北排', '中北排', '中南排', '南排'] }[nRows] || ['主排'];
      const maxFl = Solar.computeBuildingHeights(vp, 18).max_feasible_floors;
      const blds = [];
      let seq = 1;
      const placedRowYs = [];
      for (let ri = 0; ri < rowYs.length; ri++) {
        let yc = rowYs[ri];
        let bestSpan = null, bestYc = yc, bestW = -1;
        for (const dyTry of [0, -2, -4, 2, 4, -6, 6]) {
          const yCand = yc + dyTry;
          if (yCand - rowDepth / 2 < yMin + sbSouth - 1e-3) continue;
          if (placedRowYs.length && (placedRowYs[placedRowYs.length - 1] - yCand) < rowDepth + minRowGap - 0.01) continue;
          if (ri + 1 < rowYs.length && (yCand - rowYs[ri + 1]) < rowDepth + minRowGap - 0.01) continue;
          const sp = rowSafeXInterval(localPoly, yCand - rowDepth / 2, yCand + rowDepth / 2, yMin, sbSide, sbNorth);
          if (sp && (sp[1] - sp[0]) > bestW + 1.5) {
            bestW = sp[1] - sp[0]; bestSpan = sp; bestYc = yCand;
          }
        }
        if (!bestSpan) continue;
        const span = bestSpan;
        yc = bestYc;
        placedRowYs.push(yc);
        const isSouth = ri === rowYs.length - 1;
        const fl = Math.max(4, maxFl - (isSouth ? (southFloorBias || 0) : 0));
        const rowBlds = packRowBuildings(span[0], span[1], yc, rnames[ri], templates, allowAttached, gableGap, baseSite.origin, axisDeg, fl, seq);
        if (stiltNorthMid && !isSouth) {
          rowBlds.forEach(rb => { rb.vertical_override = { is_stilt_ground: true }; });
        }
        blds.push(...rowBlds);
        seq += rowBlds.length;
      }
      const cand = clone(shiftedSite);
      cand.buildings = blds;
      return cand;
    }

    function pickBest(vp, allowAttached, gableGap, prefGap, stiltNM, southBias, tryProto) {
      const cands = [];
      const cMax = buildPackedSite(vp, allowAttached, gableGap, prefGap, null, stiltNM, southBias);
      cands.push(cMax);
      if (dySouthM <= -6.0) {
        cands.push(buildPackedSite(vp, allowAttached, gableGap, 48.0, 3, stiltNM, southBias));
        cands.push(buildPackedSite(vp, allowAttached, gableGap, 38.0, 3, stiltNM, southBias));
        cands.push(buildPackedSite(vp, allowAttached, gableGap, 34.0, 4, stiltNM, southBias));
      } else {
        cands.push(buildPackedSite(vp, allowAttached, gableGap, 36.0, 3, stiltNM, southBias));
        cands.push(buildPackedSite(vp, allowAttached, gableGap, 44.0, 2, stiltNM, southBias));
        cands.push(buildPackedSite(vp, allowAttached, gableGap, 36.0, 2, stiltNM, southBias));
      }
      const nRowsMax = new Set(cMax.buildings.map(b => b.row_name)).size;
      if (nRowsMax >= 3) {
        cands.push(buildPackedSite(vp, allowAttached, gableGap, prefGap + 10.0, nRowsMax - 1, stiltNM, southBias));
      }
      if (tryProto && dySouthM <= 8.0) {
        const proto = clone(shiftedSite);
        for (const b of proto.buildings) {
          if (b.id === 'B1') b.dy_local = 5.0;
          else if (b.id === 'B2' || b.id === 'B3') b.dy_local = Math.max(3.0, dySouthM * 0.5);
          else if (b.id === 'B4') b.dy_local = Math.max(0.0, dySouthM - 1.5);
          else if (b.id === 'B5') { b.dx_local = -0.6; b.dy_local = Math.max(0.0, dySouthM - 1.5); }
          if (stiltNM && (b.id === 'B1' || b.id === 'B2' || b.id === 'B3')) {
            b.vertical_override = { is_stilt_ground: true };
          }
        }
        cands.push(proto);
      }

      let best = null, bestFail = 999, bestGfa = -1;
      for (const c of cands) {
        if (!c.buildings || !c.buildings.length) continue;
        const r = rescueCompliance(c, vp, region, sunCfg, respectFar);
        const f = r.audit.counts.fail;
        const gfa = r.audit.kpis.far_gfa_m2;
        if (f < bestFail || (f === bestFail && gfa > bestGfa)) {
          bestFail = f; bestGfa = gfa; best = r;
        }
      }
      return best;
    }

    const r1 = pickBest(baseVp, true, 13.5, 44.0, false, 0, true);
    const r2 = pickBest(baseVp, false, 18.0, 48.0, false, 0, false);
    const vp3 = Object.assign({}, baseVp, { site_fill_m: 0.30, standard_floor_height_m: 3.10, first_floor_height_m: 3.20 });
    const r3 = pickBest(vp3, true, 14.0, 44.0, false, 2, true);
    const vp4 = Object.assign({}, baseVp, { standard_floor_height_m: 3.00, stilt_height_m: 4.20 });
    const r4 = pickBest(vp4, true, 14.0, 42.0, true, 0, true);

    const shiftLbl = dySouthM === 0 ? '原界' : (dySouthM > 0 ? `北缩${dySouthM}m` : `南扩${Math.abs(dySouthM)}m`);
    return [
      {
        id: `massing_max_${dySouthM}`, code: `强排①(${shiftLbl})`,
        name: `强排① 最大计容（南界${shiftLbl} · ${r1.site.buildings.length}栋）`,
        tag: '最大合法计容', south_edge_shift_m: dySouthM, vertical: clone(baseVp), site: r1.site, audit: r1.audit,
      },
      {
        id: `massing_qual_${dySouthM}`, code: `强排②(${shiftLbl})`,
        name: `强排② 独立大间距（南界${shiftLbl} · ${r2.site.buildings.length}栋）`,
        tag: '无长拼板 / 采光优', south_edge_shift_m: dySouthM, vertical: clone(baseVp), site: r2.site, audit: r2.audit,
      },
      {
        id: `massing_step_${dySouthM}`, code: `强排③(${shiftLbl})`,
        name: `强排③ 3.1m层高+0.3m抬高（南界${shiftLbl} · ${r3.site.buildings.length}栋）`,
        tag: '品质层高 / 充裕限高', south_edge_shift_m: dySouthM, vertical: clone(vp3), site: r3.site, audit: r3.audit,
      },
      {
        id: `massing_stilt_${dySouthM}`, code: `强排④(${shiftLbl})`,
        name: `强排④ 北中排4.2m架空（南界${shiftLbl} · ${r4.site.buildings.length}栋）`,
        tag: '架空不计容 / 100%日照', south_edge_shift_m: dySouthM, vertical: clone(vp4), site: r4.site, audit: r4.audit,
      },
    ];
  }

  function scanSouthBoundaryElasticity(baseSite, shifts, baseVp, region, sunCfg, options) {
    // Quick elasticity table across multiple south boundary shifts (e.g. [-20, -10, 0, +10, +20])
    const rows = [];
    for (const dy of shifts) {
      const schemes = autoGenerateMassingSchemes(baseSite, dy, baseVp, region, sunCfg, options);
      const best = schemes[0]; // 强排① 最大计容
      rows.push({
        dy_south_m: dy,
        parcel_area_m2: best.site.parcel_area_m2,
        area_delta_m2: +(best.site.parcel_area_m2 - baseSite.parcel_area_m2).toFixed(1),
        bld_count: best.site.buildings.length,
        floors_str: best.site.buildings.map(b => `${b.floors}F`).join('/'),
        far_gfa_m2: best.audit.kpis.far_gfa_m2,
        far: best.audit.kpis.far,
        density_pct: best.audit.kpis.density_pct,
        sunlight_pct: best.audit.kpis.sunlight_pass_rate_pct,
        fail_count: best.audit.counts.fail,
        scheme: best,
      });
    }
    return rows;
  }

  return {
    shiftSiteSouthBoundary,
    autoGenerateMassingSchemes,
    scanSouthBoundaryElasticity,
    polyArea,
  };
}));
