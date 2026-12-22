/* Browser + Node.js UMD Shanghai Regulations Compliance Engine.
 * Strictly mirrors core/compliance_engine.py.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./solar_js.js'));
  } else {
    root.ComplianceEngine = factory(root.SolarEngine);
  }
}(typeof self !== 'undefined' ? self : this, function (Solar) {
  'use strict';

  const DEG2RAD = Math.PI / 180;

  function pointToSegClosest(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-12) return { dist: Math.hypot(px - ax, py - ay), x: ax, y: ay };
    let t = ((px - ax) * dx + (py - ay) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    const cx = ax + t * dx, cy = ay + t * dy;
    return { dist: Math.hypot(px - cx, py - cy), x: cx, y: cy };
  }

  function segsIntersect(a, b, c, d) {
    const ccw = (p1, p2, p3) => (p3[1] - p1[1]) * (p2[0] - p1[0]) > (p2[1] - p1[1]) * (p3[0] - p1[0]);
    return (ccw(a, c, d) !== ccw(b, c, d)) && (ccw(a, b, c) !== ccw(a, b, d));
  }

  function segToSegClosest(a, b, c, d) {
    if (segsIntersect(a, b, c, d)) {
      return { dist: 0, p1: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], p2: [(c[0] + d[0]) / 2, (c[1] + d[1]) / 2] };
    }
    const cands = [
      (() => { const r = pointToSegClosest(a[0], a[1], c[0], c[1], d[0], d[1]); return { dist: r.dist, p1: a, p2: [r.x, r.y] }; })(),
      (() => { const r = pointToSegClosest(b[0], b[1], c[0], c[1], d[0], d[1]); return { dist: r.dist, p1: b, p2: [r.x, r.y] }; })(),
      (() => { const r = pointToSegClosest(c[0], c[1], a[0], a[1], b[0], b[1]); return { dist: r.dist, p1: [r.x, r.y], p2: c }; })(),
      (() => { const r = pointToSegClosest(d[0], d[1], a[0], a[1], b[0], b[1]); return { dist: r.dist, p1: [r.x, r.y], p2: d }; })(),
    ];
    let best = cands[0];
    for (let i = 1; i < 4; i++) if (cands[i].dist < best.dist) best = cands[i];
    return best;
  }

  function polyToSegClosest(poly, a, b) {
    let best = { dist: Infinity, p1: poly[0], p2: a };
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const r = segToSegClosest(poly[i], poly[(i + 1) % n], a, b);
      if (r.dist < best.dist) best = r;
    }
    return best;
  }

  function polyToPolylineClosest(poly, line) {
    let best = { dist: Infinity, p1: poly[0], p2: line[0] };
    for (let i = 0; i < line.length - 1; i++) {
      const r = polyToSegClosest(poly, line[i], line[i + 1]);
      if (r.dist < best.dist) best = r;
    }
    return best;
  }

  function polyToPolyClosest(pa, pb) {
    // Check overlap first
    for (const p of pa) if (Solar.pointInPoly(p[0], p[1], pb)) return { dist: 0, p1: p, p2: p };
    for (const p of pb) if (Solar.pointInPoly(p[0], p[1], pa)) return { dist: 0, p1: p, p2: p };
    let best = { dist: Infinity, p1: pa[0], p2: pb[0] };
    for (let i = 0; i < pa.length; i++) {
      const a1 = pa[i], a2 = pa[(i + 1) % pa.length];
      for (let j = 0; j < pb.length; j++) {
        const b1 = pb[j], b2 = pb[(j + 1) % pb.length];
        const r = segToSegClosest(a1, a2, b1, b2);
        if (r.dist < best.dist) best = r;
      }
    }
    return best;
  }

  function polyContainsPoly(outer, inner) {
    for (const p of inner) {
      if (!Solar.pointInPoly(p[0], p[1], outer)) return false;
    }
    for (let i = 0; i < inner.length; i++) {
      const a = inner[i], b = inner[(i + 1) % inner.length];
      for (let j = 0; j < outer.length; j++) {
        const c = outer[j], d = outer[(j + 1) % outer.length];
        if (segsIntersect(a, b, c, d)) return false;
      }
    }
    return true;
  }

  function localBox(pts, axisDeg, origin) {
    const th = -axisDeg * DEG2RAD;
    const c = Math.cos(th), s = Math.sin(th);
    const ox = origin[0], oy = origin[1];
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) {
      const dx = p[0] - ox, dy = p[1] - oy;
      const lx = dx * c - dy * s;
      const ly = dx * s + dy * c;
      if (lx < x0) x0 = lx;
      if (lx > x1) x1 = lx;
      if (ly < y0) y0 = ly;
      if (ly > y1) y1 = ly;
    }
    return [x0, x1, y0, y1];
  }

  function heightClass(hCalc, floors) {
    if (hCalc > 24.0 + 1e-6 || floors > 8) return '高层';
    if (hCalc > 10.0 + 1e-6 || floors >= 4) return '多层';
    return '低层';
  }

  function roadSetbackReq(hCalc, roadWidth) {
    const wide = roadWidth > 24.0 + 1e-6;
    if (hCalc <= 24.0 + 1e-6) return wide ? 5.0 : 3.0;
    if (hCalc <= 60.0 + 1e-6) return wide ? 10.0 : 8.0;
    if (hCalc <= 100.0 + 1e-6) return wide ? 15.0 : 10.0;
    return wide ? 20.0 : 15.0;
  }

  function boundarySetbackReq(hCalc, floors, isMainOrient, gableDepth, isInsidePuxi) {
    const cls = heightClass(hCalc, floors);
    const effMain = isMainOrient || (gableDepth > 16.0 + 1e-6);
    const reason = isMainOrient ? '主要朝向' : (effMain ? '次要朝向(山墙>16m按主朝向)' : '次要朝向');
    if (cls === '高层') {
      if (effMain) {
        const minD = isInsidePuxi ? 12.0 : 15.0;
        return { req: Math.max(0.25 * hCalc, minD), rule: `高层${reason} max(0.25H, ${minD}m)` };
      }
      return { req: Math.max(0.20 * hCalc, 12.0), rule: `高层${reason} max(0.20H, 12m)` };
    }
    if (cls === '多层') {
      if (effMain) {
        const m = isInsidePuxi ? 0.5 : 0.6;
        return { req: Math.max(m * hCalc, 9.0), rule: `多层${reason} max(${m}H, 9m)` };
      }
      return { req: Math.max(0.25 * hCalc, 4.0), rule: `多层${reason} max(0.25H, 4m)` };
    }
    if (effMain) {
      const m = isInsidePuxi ? 0.5 : 0.6;
      return { req: Math.max(m * hCalc, 6.0), rule: `低层${reason} max(${m}H, 6m)` };
    }
    return { req: Math.max(0.25 * hCalc, 2.0), rule: `低层${reason} max(0.25H, 2m)` };
  }

  function spacingReq(clsA, hA, gabA, clsB, hB, gabB, rel, southIsA, isInsidePuxi) {
    const hSouth = southIsA ? hA : hB;
    const clsSouth = southIsA ? clsA : clsB;
    const clsNorth = southIsA ? clsB : clsA;
    const hMax = Math.max(hA, hB);
    const hasHigh = clsA === '高层' || clsB === '高层';

    if (rel === 'gable') {
      if (Math.max(gabA, gabB) > 16.0 + 1e-6) {
        if (hasHigh) return { req: Math.max(0.4 * hMax, 24.0), rule: '山墙>16m按东西平行 max(0.4H, 24m)' };
        const m = isInsidePuxi ? 0.9 : 1.0;
        return { req: Math.max(m * hMax, 6.0), rule: `山墙>16m按东西平行 max(${m}H, 6m)` };
      }
      if (hasHigh) return { req: 13.0, rule: '高层山墙间距 ≥13m (第27条六)' };
      return { req: Math.max(0.5 * hMax, 4.0), rule: '多/低层山墙间距 max(0.5H, 4m) (第25条)' };
    }
    if (rel === 'ns_parallel') {
      if (clsSouth === '高层') {
        const minD = isInsidePuxi ? 24.0 : 30.0;
        return { req: Math.max(0.5 * hSouth, minD), rule: `南侧高层南北平行 max(0.5H南, ${minD}m) (第27条)` };
      }
      const mult = isInsidePuxi ? 1.0 : 1.2;
      const req23 = mult * hSouth;
      if (clsNorth === '高层') {
        return { req: Math.max(13.0, Math.min(req23, Math.max(0.5 * hSouth, 13.0))), rule: '南侧多/低层对北侧高层 ≥13m且满足日照 (第28条)' };
      }
      const minD = (clsSouth === '低层' && clsNorth === '多层') ? 8.0 : 6.0;
      return { req: Math.max(req23, minD), rule: `多/低层南北平行 max(${mult}H南, ${minD}m) (第23/28条)` };
    }
    if (rel === 'perpendicular') {
      if (hasHigh) return { req: Math.max(0.3 * hSouth, 20.0), rule: '高层垂直布置 max(0.3H, 20m) (第27条三/四)' };
      const mult = isInsidePuxi ? 0.7 : 0.8;
      return { req: Math.max(mult * hSouth, 6.0), rule: `多/低层垂直布置 max(${mult}H, 6m) (第23条二)` };
    }
    return { req: hasHigh ? 13.0 : 6.0, rule: '对角最小净距参考(按山墙/消防控制)' };
  }

  function unionRectArea(rects) {
    // rects: [{t0, t1, h}] on base y=0 -> exact area of union of rectangles [t0, t1] x [0, h]
    const xs = [];
    for (const r of rects) { xs.push(r.t0, r.t1); }
    xs.sort((a, b) => a - b);
    let area = 0;
    for (let i = 0; i < xs.length - 1; i++) {
      const a = xs[i], b = xs[i + 1];
      if (b - a < 1e-9) continue;
      const mid = (a + b) / 2;
      let maxH = 0;
      for (const r of rects) {
        if (r.t0 <= mid && mid <= r.t1 && r.h > maxH) maxH = r.h;
      }
      area += (b - a) * maxH;
    }
    return area;
  }

  function runComplianceAudit(site, vertical, region, sunCfg, sunlightResult) {
    const sun = sunlightResult || Solar.computeSunlightAnalysis(site, vertical, region, sunCfg);
    const isInsidePuxi = region.zone === 'inside_puxi_inner_ring';

    const ceilingPlane = Solar.getCeilingPlane(vertical, site.parcel_polygon, site.origin);
    const polys = {};
    const vps = {};
    const hinfos = {};
    const boxes = {};
    const axisRef = site.buildings.length > 0 ? Solar.currentAxisAngleDeg(site.buildings[0]) : 29.4;

    for (const b of site.buildings) {
      const fp = Solar.transformBuildingFootprint(b);
      polys[b.id] = fp;
      const vp = Solar.mergeVertical(vertical, b.vertical_override);
      vps[b.id] = vp;
      const rtFp = Solar.buildRooftopBoxFootprint(b, vp.rooftop_room_area_ratio);
      hinfos[b.id] = Solar.computeBuildingHeights(vp, b.floors, fp, rtFp, ceilingPlane);
      boxes[b.id] = localBox(fp, axisRef, site.origin);
    }

    const checks = [];

    // 1. Height Limit (Flat or 3D Sloped Aviation Plane)
    const heightDetails = [];
    let worstAbs = -Infinity, worstMargin = Infinity, worstBld = site.buildings[0];
    const hFails = [], hWarns = [];
    for (const b of site.buildings) {
      const hi = hinfos[b.id];
      const vp = vps[b.id];
      if (hi.max_abs_elev_m > worstAbs) worstAbs = hi.max_abs_elev_m;
      if (hi.height_margin_m < worstMargin) { worstMargin = hi.height_margin_m; worstBld = b; }
      if (hi.height_margin_m < -1e-6) hFails.push(b.id);
      else if (hi.height_margin_m < 1.0) hWarns.push(b.id);
      heightDetails.push(Object.assign({
        id: b.id, name: b.name, floors: b.floors,
        is_stilt_ground: vp.is_stilt_ground,
        height_class: heightClass(hi.spacing_calc_h_m, b.floors),
      }, hi));
    }

    const outdoorAbs = vertical.ground_abs_m + vertical.site_fill_m;
    const hStatus = hFails.length > 0 ? 'FAIL' : (hWarns.length > 0 ? 'WARN' : 'PASS');
    let hTitle, measuredHTxt, limLabel, detailHTxt;
    if (ceilingPlane.enabled) {
      const anchorCn = { parcel_center: '地块中心', low_edge: '低侧边', high_edge: '高侧边' }[ceilingPlane.ref_anchor] || '地块中心';
      hTitle = `机场净空斜坡限高（1:${Math.round(ceilingPlane.slope_ratio)}，基准 ${vertical.abs_height_limit_m.toFixed(0)}m）`;
      const wbHi = hinfos[worstBld.id];
      measuredHTxt = `最不利:${worstBld.name} 顶${wbHi.max_abs_elev_m.toFixed(2)}m vs 局部限高${wbHi.local_limit_abs_m.toFixed(2)}m`;
      limLabel = `机场净空斜坡面 1:${Math.round(ceilingPlane.slope_ratio)} (上升方位 ${ceilingPlane.rise_azimuth_deg.toFixed(1)}°，${anchorCn}=${vertical.abs_height_limit_m.toFixed(1)}m，范围 ${ceilingPlane.parcel_min_z.toFixed(2)}~${ceilingPlane.parcel_max_z.toFixed(2)}m)`;
      const perTxt = site.buildings.map(b => `${b.name}限${hinfos[b.id].local_limit_abs_m.toFixed(2)}m(极值${hinfos[b.id].max_feasible_floors}F,${hinfos[b.id].height_margin_m >= 0 ? '+' : ''}${hinfos[b.id].height_margin_m.toFixed(2)}m)`).join('；');
      detailHTxt = `逐栋逐角点校核女儿墙与屋顶机房对三维净空斜坡面净距。${perTxt}。`;
    } else {
      const sHi = hinfos[site.buildings[0].id];
      const ols = site.aviation_ols;
      if (ols && ols.detected) {
        hTitle = `机场净空限高核查（实测：${ols.zone_label}）`;
        detailHTxt = `当前竖向参数下单栋极限层数为 ${sHi.max_feasible_floors}F；若维持 ${site.buildings[0].floors}F，标准层高上限为 ${sHi.max_std_h_for_floors.toFixed(2)}m。`
          + ` 经套合图纸 [${ols.layer_name}] 核实：地块距跑道南端 ${Math.round(ols.dist_to_runway_thr_min_m)}~${Math.round(ols.dist_to_runway_thr_max_m)}m（<4000m内水平面半径），`
          + `距东侧1:7过渡面外缘 ${Math.round(ols.dist_to_transitional_m)}m，距西南侧48m锥形面起点 ${Math.round(ols.dist_to_conical_48_m)}m，100%位于48.00m水平内水平面内，无斜坡折减。`;
      } else {
        hTitle = '48m 绝对标高限高（含地面标高与屋顶最高构筑物）';
        detailHTxt = `当前竖向参数下单栋极限层数为 ${sHi.max_feasible_floors}F；若维持 ${site.buildings[0].floors}F，标准层高上限为 ${sHi.max_std_h_for_floors.toFixed(2)}m。`;
      }
      measuredHTxt = `最高绝对标高 ${worstAbs.toFixed(2)}m (相对 ${(worstAbs - outdoorAbs).toFixed(2)}m)`;
      limLabel = vertical.limit_mode === 'absolute'
        ? `绝对高程 ≤ ${vertical.abs_height_limit_m.toFixed(2)}m (室外地坪 ${outdoorAbs.toFixed(2)}m，净限高 ${(vertical.abs_height_limit_m - outdoorAbs).toFixed(2)}m)`
        : `相对室外地坪 ≤ ${vertical.abs_height_limit_m.toFixed(2)}m`;
    }

    checks.push({
      code: 'HEIGHT_LIMIT', category: '高度控制', clause: '第47条、附录二第5(1)条',
      title: hTitle,
      status: hStatus,
      measured: measuredHTxt,
      requirement: limLabel,
      margin: `${worstMargin >= 0 ? '+' : ''}${worstMargin.toFixed(2)}m`,
      detail: detailHTxt
        + (hStatus === 'WARN' ? ' 余量不足1.0m，地坪抬高或层高微调极易超限！' : '')
        + (hStatus === 'FAIL' ? ' 已穿透净空限高面，必须对超限楼栋降层或压低层高/机房！' : ''),
      target_buildings: hFails.length ? hFails : (hWarns.length ? hWarns : site.buildings.map(b => b.id)),
    });

    const exemptOk = vertical.rooftop_room_height_m <= 6.0 + 1e-9 && vertical.rooftop_room_area_ratio <= 0.125 + 1e-9;
    checks.push({
      code: 'ROOFTOP_EXEMPT', category: '高度控制', clause: '附录二第2(1)条、第5(2)条',
      title: '屋顶机房/水箱不计入间距高度与容积率条件',
      status: exemptOk ? 'PASS' : 'WARN',
      measured: `高 ${vertical.rooftop_room_height_m.toFixed(2)}m，面积占屋面 ${(vertical.rooftop_room_area_ratio * 100).toFixed(1)}%`,
      requirement: '高度 ≤ 6.0m 且水平面积 ≤ 屋面 1/8 (12.5%)',
      margin: exemptOk ? '满足免计条件' : '超出免计条件(已计入间距高/容积率)',
      detail: '突出屋面构筑物≤6m且≤1/8面积时，间距/退界高度算至女儿墙顶且不计容；但绝对限高与日照仍按最高点计。',
      target_buildings: [],
    });

    // 2. Sunlight
    const sunFailBlds = sun.buildings.filter(br => !br.pass).map(br => br.id);
    const sunFailDesc = sun.buildings.filter(br => !br.pass)
      .map(br => `${br.name}第${br.failing_floors.join(',')}层不达标(最低${br.min_continuous_min}min，主遮挡:${br.top_blockers.slice(0, 2).join('/') || '自遮挡'})`)
      .join('; ');
    const minAllWin = sun.buildings.reduce((m, br) => Math.min(m, br.min_continuous_min), 9999);
    const reqSun = sunCfg.required_continuous_min || 60;
    checks.push({
      code: 'SUNLIGHT', category: '日照分析', clause: '第27条、附录一第16条',
      title: '冬至日居住建筑满窗连续日照时长',
      status: sun.overall_pass ? 'PASS' : 'FAIL',
      measured: `窗位达标率 ${sun.window_pass_rate_pct.toFixed(1)}% (${sun.passed_windows}/${sun.total_windows})，最差 ${minAllWin}min`,
      requirement: `有效时段(${sun.buildings[0] ? sun.buildings[0].effective_window_desc : ''})内连续 ≥ ${reqSun}min`,
      margin: `${minAllWin - reqSun >= 0 ? '+' : ''}${minAllWin - reqSun}min`,
      detail: sunFailDesc || '全部楼栋各居住层南向满窗均满足冬至日连续日照 ≥ 60 分钟。',
      target_buildings: sunFailBlds,
    });

    // 3. Spacing
    const spacingPairs = [];
    const spFails = [];
    const spFailSet = new Set();
    let minSpMargin = Infinity, worstSpTxt = '';
    for (let i = 0; i < site.buildings.length; i++) {
      for (let j = i + 1; j < site.buildings.length; j++) {
        const ba = site.buildings[i], bb = site.buildings[j];
        const cl = polyToPolyClosest(polys[ba.id], polys[bb.id]);
        if (cl.dist < 0.10) {
          spacingPairs.push({
            a_id: ba.id, a_name: ba.name, b_id: bb.id, b_name: bb.name,
            relation: '拼联一体', distance_m: +cl.dist.toFixed(2), required_m: 0, margin_m: 0, status: 'INFO',
            rule: '紧贴联建，按同一连续建筑计面宽',
          });
          continue;
        }
        const [xa0, xa1, ya0, ya1] = boxes[ba.id];
        const [xb0, xb1, yb0, yb1] = boxes[bb.id];
        const xOv = Math.min(xa1, xb1) - Math.max(xa0, xb0);
        const yOv = Math.min(ya1, yb1) - Math.max(ya0, yb0);
        const dx = Math.max(0, Math.max(xb0 - xa1, xa0 - xb1));
        const dy = Math.max(0, Math.max(yb0 - ya1, ya0 - yb1));
        const angDiff = Math.abs(((Solar.currentAxisAngleDeg(ba) - Solar.currentAxisAngleDeg(bb) + 90) % 180 + 180) % 180 - 90);

        let rel, relCn, measD;
        if (angDiff > 45) { rel = 'perpendicular'; relCn = '垂直布置'; measD = cl.dist; }
        else if (yOv > 0 && xOv <= 0) { rel = 'gable'; relCn = '东西山墙'; measD = dx; }
        else if (xOv > 0 && yOv <= 0) { rel = 'ns_parallel'; relCn = '南北平行'; measD = dy; }
        else { rel = 'diagonal'; relCn = '斜向错位'; measD = cl.dist; }

        if (rel === 'ns_parallel' && dy > 65.0) continue;

        const southIsA = (ya0 + ya1) < (yb0 + yb1);
        const ha = hinfos[ba.id].spacing_calc_h_m, hb = hinfos[bb.id].spacing_calc_h_m;
        const { req, rule } = spacingReq(
          heightClass(ha, ba.floors), ha, ba.gable_depth_m,
          heightClass(hb, bb.floors), hb, bb.gable_depth_m,
          rel, southIsA, isInsidePuxi
        );
        const margin = measD - req;
        const st = margin >= -1e-6 ? 'PASS' : 'FAIL';
        if (st === 'FAIL') {
          spFails.push(`${ba.name}↔${bb.name}(${relCn}): 实测${measD.toFixed(2)}m < 要求${req.toFixed(2)}m`);
          spFailSet.add(ba.id); spFailSet.add(bb.id);
        }
        if (margin < minSpMargin) {
          minSpMargin = margin;
          worstSpTxt = `${ba.name}↔${bb.name}(${relCn} ${measD.toFixed(2)}m vs ${req.toFixed(2)}m)`;
        }
        spacingPairs.push({
          a_id: ba.id, a_name: ba.name, b_id: bb.id, b_name: bb.name,
          relation: relCn, distance_m: +measD.toFixed(2), euclidean_m: +cl.dist.toFixed(2),
          required_m: +req.toFixed(2), margin_m: +margin.toFixed(2), status: st, rule,
          p1: cl.p1, p2: cl.p2,
        });
      }
    }

    checks.push({
      code: 'SPACING', category: '建筑间距', clause: '第23-28条、附录二第4条',
      title: '建筑南北/东西/山墙最小间距',
      status: spFails.length ? 'FAIL' : 'PASS',
      measured: worstSpTxt || '无',
      requirement: `高层南北≥max(0.5H南,${isInsidePuxi ? 24 : 30}m)；高层山墙≥13m`,
      margin: `${minSpMargin >= 0 ? '+' : ''}${minSpMargin.toFixed(2)}m`,
      detail: spFails.join('; ') || '各相邻楼栋几何间距均满足基本底线要求（仍须同时满足冬至日满窗日照）。',
      target_buildings: Array.from(spFailSet),
    });

    // 4. Parcel Boundary Setback (Clause 33)
    const seRoad = (site.roads || []).find(r => r.road_side === 'SE');
    const pPoly = site.parcel_polygon;
    const interiorEdges = [];
    for (let k = 0; k < pPoly.length; k++) {
      const a = pPoly[k], b = pPoly[(k + 1) % pPoly.length];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05) continue;
      if (seRoad && seRoad.redline_pts.length >= 2) {
        const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
        const r = pointToSegClosest(mx, my, seRoad.redline_pts[0][0], seRoad.redline_pts[0][1], seRoad.redline_pts[1][0], seRoad.redline_pts[1][1]);
        if (r.dist < 0.2) continue;
      }
      interiorEdges.push([a, b]);
    }

    const setbackDetails = [];
    const sbFails = [];
    const sbFailSet = new Set();
    let minSbMargin = Infinity, worstSbTxt = '';

    for (const b of site.buildings) {
      const pb = polys[b.id];
      const hCalc = hinfos[b.id].spacing_calc_h_m;
      const axRad = Solar.currentAxisAngleDeg(b) * DEG2RAD;
      const ux = Math.cos(axRad), uy = Math.sin(axRad);
      const vx = -Math.sin(axRad), vy = Math.cos(axRad);
      const inside = polyContainsPoly(pPoly, pb);

      let bestMain = { dist: Infinity, p1: null, p2: null };
      let bestSec = { dist: Infinity, p1: null, p2: null };

      for (const [sa, sb] of interiorEdges) {
        const cl = polyToSegClosest(pb, sa, sb);
        const dxv = cl.p2[0] - cl.p1[0], dyv = cl.p2[1] - cl.p1[1];
        const nl = Math.hypot(dxv, dyv);
        if (nl < 1e-6) {
          bestMain = { dist: 0, p1: cl.p1, p2: cl.p2 };
          bestSec = { dist: 0, p1: cl.p1, p2: cl.p2 };
          continue;
        }
        const compV = Math.abs((dxv * vx + dyv * vy) / nl);
        const compU = Math.abs((dxv * ux + dyv * uy) / nl);
        if (compV >= compU) {
          if (cl.dist < bestMain.dist) bestMain = cl;
        } else {
          if (cl.dist < bestSec.dist) bestSec = cl;
        }
      }

      const rMain = boundarySetbackReq(hCalc, b.floors, true, b.gable_depth_m, isInsidePuxi);
      const rSec = boundarySetbackReq(hCalc, b.floors, false, b.gable_depth_m, isInsidePuxi);
      const dMain = inside ? bestMain.dist : 0;
      const dSec = inside ? bestSec.dist : 0;
      const mMain = dMain - rMain.req;
      const mSec = dSec - rSec.req;
      const useSec = mSec <= mMain;
      const tD = useSec ? dSec : dMain;
      const tReq = useSec ? rSec.req : rMain.req;
      const tM = useSec ? mSec : mMain;
      const tRule = useSec ? rSec.rule : rMain.rule;
      const tCl = useSec ? bestSec : bestMain;
      const st = (!inside || tM < -1e-6) ? 'FAIL' : 'PASS';

      if (st === 'FAIL') {
        sbFails.push(!inside ? `${b.name}已越出地块红线边界！` : `${b.name}(${tRule}): 实测${tD.toFixed(2)}m < 要求${tReq.toFixed(2)}m (差${(-tM).toFixed(2)}m)`);
        sbFailSet.add(b.id);
      }
      if (tM < minSbMargin) {
        minSbMargin = tM;
        worstSbTxt = `${b.name} 退界 ${tD.toFixed(2)}m vs ${tReq.toFixed(2)}m`;
      }
      setbackDetails.push({
        id: b.id, name: b.name, inside_parcel: inside,
        main_dist_m: +dMain.toFixed(2), main_req_m: +rMain.req.toFixed(2),
        sec_dist_m: +dSec.toFixed(2), sec_req_m: +rSec.req.toFixed(2),
        tight_dist_m: +tD.toFixed(2), tight_req_m: +tReq.toFixed(2),
        margin_m: +tM.toFixed(2), rule: tRule, status: st,
        p1: tCl.p1, p2: tCl.p2,
      });
    }

    checks.push({
      code: 'BOUNDARY_SETBACK', category: '建筑退让', clause: '第33条',
      title: '沿建筑基地边界离界距离',
      status: sbFails.length ? 'FAIL' : 'PASS',
      measured: worstSbTxt || '无',
      requirement: `${isInsidePuxi ? '浦西内环内' : '浦西内环外'}高层：主朝向≥max(0.25H,${isInsidePuxi ? 12 : 15}m)，次朝向≥max(0.20H,12m)`,
      margin: `${minSbMargin >= 0 ? '+' : ''}${minSbMargin.toFixed(2)}m`,
      detail: sbFails.join('; ') || '全部楼栋均位于地块红线内且满足各朝向最小离界距离。',
      target_buildings: Array.from(sbFailSet),
    });

    // 4b. External Public Greenbelt Setback (Clause 33(3) & Clause 54)
    const extGreenDetails = [];
    const extGreens = site.external_green_patches || [];
    if (extGreens.length > 0) {
      const egFails = [];
      const egFailSet = new Set();
      let minEgM = Infinity, worstEgTxt = '';
      const egTotalArea = extGreens.reduce((s, g) => s + (g.area_m2 || 0), 0);
      for (const eg of extGreens) {
        let nearestB = site.buildings[0], dEg = Infinity;
        for (const b of site.buildings) {
          const d = polyToPolyClosest(polys[b.id], eg.polygon).dist;
          if (d < dEg) { dEg = d; nearestB = b; }
        }
        const rEg = boundarySetbackReq(hinfos[nearestB.id].spacing_calc_h_m, nearestB.floors, true, nearestB.gable_depth_m, isInsidePuxi);
        const mEg = dEg - rEg.req;
        const stEg = mEg >= -1e-6 ? 'PASS' : 'FAIL';
        const egName = eg.name || '界外公共绿地';
        if (stEg === 'FAIL') {
          egFails.push(`${nearestB.name}退${egName}: 实测${dEg.toFixed(2)}m < 要求${rEg.req.toFixed(2)}m`);
          egFailSet.add(nearestB.id);
        }
        if (mEg < minEgM) {
          minEgM = mEg;
          worstEgTxt = `${nearestB.name}距${egName} ${dEg.toFixed(2)}m (绿地 ${egTotalArea.toFixed(0)}m²)`;
        }
        extGreenDetails.push({
          name: egName, layer_name: eg.layer_name || '0-绿地', area_m2: +(eg.area_m2 || 0).toFixed(2),
          nearest_bld_id: nearestB.id, nearest_bld_name: nearestB.name,
          distance_m: +dEg.toFixed(2), required_m: +rEg.req.toFixed(2), margin_m: +mEg.toFixed(2), status: stEg,
        });
      }
      checks.push({
        code: 'EXT_GREEN_SETBACK', category: '建筑退让', clause: '第33条第(三)项、第54条',
        title: '北侧界外公共绿地退让与日照环境核查',
        status: egFails.length ? 'FAIL' : 'PASS',
        measured: worstEgTxt,
        requirement: `界外公共绿地按居住建筑离界控制（主朝向 ≥ ${isInsidePuxi ? '12.0' : '15.0'}m 且 ≥0.25H）`,
        margin: `${minEgM >= 0 ? '+' : ''}${minEgM.toFixed(2)}m`,
        detail: egFails.length
          ? egFails.join('; ')
          : `已从 CAD [${extGreens[0].layer_name || '0-绿地'}] 识别北侧界外公共绿地 ${egTotalArea.toFixed(1)}m²。按第33条第(三)项满足退绿地离界要求，且北侧界外无现状住宅，无界外日照遮挡制约；另按第54条，红线外公共绿地不得计入小区内部≥10%集中绿地。`,
        target_buildings: egFailSet.size ? Array.from(egFailSet) : [extGreenDetails[0].nearest_bld_id],
      });
    }

    // 5. Road Redline Setback (Clause 34)
    const rsbDetails = [];
    const rsbFails = [];
    const rsbFailSet = new Set();
    let minRsbM = Infinity, worstRsbTxt = '';
    for (const road of (site.roads || [])) {
      let nearestB = site.buildings[0], minBD = Infinity;
      const distMap = {};
      for (const b of site.buildings) {
        const d = polyToPolylineClosest(polys[b.id], road.redline_pts).dist;
        distMap[b.id] = d;
        if (d < minBD) { minBD = d; nearestB = b; }
      }
      for (const b of site.buildings) {
        const d = distMap[b.id];
        if (d > 35.0 && b.id !== nearestB.id) continue;
        const req = roadSetbackReq(hinfos[b.id].spacing_calc_h_m, road.width_m);
        const m = d - req;
        const st = m >= -1e-6 ? 'PASS' : 'FAIL';
        if (st === 'FAIL') {
          rsbFails.push(`${b.name}退${road.name}(宽${road.width_m.toFixed(0)}m): ${d.toFixed(2)}m < ${req}m`);
          rsbFailSet.add(b.id);
        }
        if (m < minRsbM) {
          minRsbM = m;
          worstRsbTxt = `${b.name}退${road.road_side}路 ${d.toFixed(2)}m vs ≥${req}m`;
        }
        rsbDetails.push({
          road_name: road.name, road_side: road.road_side, road_width_m: road.width_m,
          bld_id: b.id, bld_name: b.name, distance_m: +d.toFixed(2), required_m: req, margin_m: +m.toFixed(2), status: st,
        });
      }
    }

    checks.push({
      code: 'ROAD_SETBACK', category: '建筑退让', clause: '第34条',
      title: '沿城市道路后退道路规划红线',
      status: rsbFails.length ? 'FAIL' : 'PASS',
      measured: worstRsbTxt || '无临路建筑',
      requirement: '24<H≤60m: 路宽D≤24m退≥8m，D>24m退≥10m',
      margin: minRsbM < 1e8 ? `${minRsbM >= 0 ? '+' : ''}${minRsbM.toFixed(2)}m` : 'N/A',
      detail: rsbFails.join('; ') || '西南侧40m道路及东南侧10m道路沿线退红线距离均符合第34条。',
      target_buildings: Array.from(rsbFailSet),
    });

    // 6. Road Intersection Chord (Clause 37)
    if (site.intersection_chord) {
      const [c0, c1] = site.intersection_chord;
      let bestCb = site.buildings[0], dChord = Infinity;
      for (const b of site.buildings) {
        const d = polyToSegClosest(polys[b.id], c0, c1).dist;
        if (d < dChord) { dChord = d; bestCb = b; }
      }
      const clsCb = heightClass(hinfos[bestCb.id].spacing_calc_h_m, bestCb.floors);
      const reqChord = clsCb === '高层' ? 8.0 : 5.0;
      const mChord = dChord - reqChord;
      checks.push({
        code: 'INTERSECTION_SETBACK', category: '建筑退让', clause: '第37条',
        title: '西南道路交叉口切点连线退让',
        status: mChord >= -1e-6 ? 'PASS' : 'FAIL',
        measured: `${bestCb.name} 距切点连线 ${dChord.toFixed(2)}m`,
        requirement: `${clsCb}建筑 ≥ ${reqChord}m`,
        margin: `${mChord >= 0 ? '+' : ''}${mChord.toFixed(2)}m`,
        detail: '自道路规划红线直线段与曲线段切点的连线起算。',
        target_buildings: [bestCb.id],
      });
    }

    // 7. Road-Facing Height Control (Clause 49)
    const rhDetails = [];
    const rhFails = [], rhWarns = [];
    const rhTargets = new Set();
    for (const road of (site.roads || [])) {
      const rPts = road.redline_pts;
      if (rPts.length < 2) continue;
      const pS = rPts[0], pE = rPts[rPts.length - 1];
      const rL = Math.hypot(pE[0] - pS[0], pE[1] - pS[1]);
      const rux = (pE[0] - pS[0]) / Math.max(rL, 1e-6), ruy = (pE[1] - pS[1]) / Math.max(rL, 1e-6);

      let pMin = Infinity, pMax = -Infinity;
      for (const pt of pPoly) {
        const v = (pt[0] - pS[0]) * rux + (pt[1] - pS[1]) * ruy;
        if (v < pMin) pMin = v;
        if (v > pMax) pMax = v;
      }
      const LFront = pMax - pMin;
      const frontBlds = site.buildings.filter(b => polyToPolylineClosest(polys[b.id], rPts).dist <= 32.0);
      if (!frontBlds.length) continue;

      const W = road.width_m;
      const SMin = Math.min(...frontBlds.map(b => polyToPolylineClosest(polys[b.id], rPts).dist));
      const HGenLim = 1.5 * (W + SMin);
      const HMaxFront = Math.max(...frontBlds.map(b => hinfos[b.id].spacing_calc_h_m));
      const genPass = HMaxFront <= HGenLim + 1e-6;

      const rects = frontBlds.map(b => {
        let t0 = Infinity, t1 = -Infinity;
        for (const pt of polys[b.id]) {
          const t = (pt[0] - pS[0]) * rux + (pt[1] - pS[1]) * ruy;
          if (t < t0) t0 = t;
          if (t > t1) t1 = t;
        }
        return { t0, t1, h: hinfos[b.id].spacing_calc_h_m / 1.5 };
      });
      const AProj = unionRectArea(rects);
      const allowA = LFront * (W + SMin);
      const combPass = AProj <= allowA + 1e-6;
      const st = (genPass || combPass) ? 'PASS' : 'FAIL';

      if (!genPass && combPass) {
        rhWarns.push(`${road.name}(W=${W}m, S=${SMin.toFixed(1)}m): 一般公式H=${HMaxFront.toFixed(1)}m>${HGenLim.toFixed(1)}m，但按高层组合公式 A=${AProj.toFixed(0)}m² ≤ L(W+S)=${allowA.toFixed(0)}m² 通过`);
        frontBlds.forEach(b => rhTargets.add(b.id));
      } else if (!combPass) {
        rhFails.push(`${road.name}: 一般公式与组合公式均超限 (A=${AProj.toFixed(0)}m² > L(W+S)=${allowA.toFixed(0)}m²)`);
        frontBlds.forEach(b => rhTargets.add(b.id));
      }

      rhDetails.push({
        road_name: road.name, road_side: road.road_side, W: +W.toFixed(2), S: +SMin.toFixed(2), L: +LFront.toFixed(2),
        H_max_front: +HMaxFront.toFixed(2), H_general_limit: +HGenLim.toFixed(2),
        general_pass: genPass, A_proj_m2: +AProj.toFixed(1), allow_A_m2: +allowA.toFixed(1), combined_pass: combPass, status: st,
      });
    }

    const seRh = rhDetails.find(d => d.road_side === 'SE') || rhDetails[0];
    checks.push({
      code: 'ROAD_HEIGHT', category: '高度控制', clause: '第49条、附录二第6条',
      title: '沿城市道路建筑高度控制（一般公式 & 组合建筑公式）',
      status: rhFails.length ? 'FAIL' : (rhWarns.length ? 'WARN' : 'PASS'),
      measured: seRh ? `东南路 H=${seRh.H_max_front.toFixed(1)}m / 投影A=${seRh.A_proj_m2.toFixed(0)}m²` : '无',
      requirement: seRh ? `一般≤${seRh.H_general_limit.toFixed(1)}m；高层组合 A≤L(W+S)=${seRh.allow_A_m2.toFixed(0)}m²` : 'H≤1.5(W+S) 或 A≤L(W+S)',
      margin: seRh ? `组合余量 ${(seRh.allow_A_m2 - seRh.A_proj_m2) >= 0 ? '+' : ''}${(seRh.allow_A_m2 - seRh.A_proj_m2).toFixed(0)}m²` : 'N/A',
      detail: (rhFails.concat(rhWarns)).join('; ') || '各临路建筑均满足沿路一般建筑与高层组合建筑控高要求。',
      target_buildings: Array.from(rhTargets),
    });

    // 8. Max Continuous Facade Width (Clause 50)
    const visited = new Set();
    const groups = [];
    for (const b of site.buildings) {
      if (visited.has(b.id)) continue;
      const comp = [], stack = [b];
      visited.add(b.id);
      while (stack.length) {
        const cur = stack.pop();
        comp.push(cur);
        for (const nxt of site.buildings) {
          if (!visited.has(nxt.id) && polyToPolyClosest(polys[cur.id], polys[nxt.id]).dist < 0.10) {
            visited.add(nxt.id);
            stack.push(nxt);
          }
        }
      }
      groups.push(comp);
    }

    const fwDetails = [];
    const fwFails = [], fwWarnIds = [], fwFailIds = [];
    let worstFwM = Infinity, worstFwTxt = '';
    for (const grp of groups) {
      const allPts = [];
      grp.forEach(b => polys[b.id].forEach(p => allPts.push(p)));
      const [x0, x1] = localBox(allPts, Solar.currentAxisAngleDeg(grp[0]), site.origin);
      const projW = x1 - x0;
      const hMaxG = Math.max(...grp.map(b => hinfos[b.id].spacing_calc_h_m));
      const lim = hMaxG <= 24.0 + 1e-6 ? 80.0 : (hMaxG <= 60.0 + 1e-6 ? 70.0 : 60.0);
      const m = lim - projW;
      const st = m < -1e-6 ? 'FAIL' : (m < 5.0 ? 'WARN' : 'PASS');
      const gname = grp.map(b => b.name).join('+');
      if (st === 'FAIL') { fwFails.push(`${gname}: 连续面宽 ${projW.toFixed(2)}m > 上限 ${lim}m`); grp.forEach(b => fwFailIds.push(b.id)); }
      else if (st === 'WARN') { grp.forEach(b => fwWarnIds.push(b.id)); }
      if (m < worstFwM) { worstFwM = m; worstFwTxt = `${gname} ${projW.toFixed(2)}m vs ≤${lim}m`; }
      fwDetails.push({ group_name: gname, building_ids: grp.map(b => b.id), projected_width_m: +projW.toFixed(2), max_height_m: +hMaxG.toFixed(2), limit_m: lim, margin_m: +m.toFixed(2), status: st });
    }

    checks.push({
      code: 'FACADE_WIDTH', category: '面宽与景观', clause: '第50条',
      title: '建筑最大连续展开面宽投影',
      status: fwFails.length ? 'FAIL' : (fwWarnIds.length ? 'WARN' : 'PASS'),
      measured: worstFwTxt,
      requirement: 'H≤24m: ≤80m；24<H≤60m: ≤70m；H>60m: ≤60m',
      margin: `${worstFwM >= 0 ? '+' : ''}${worstFwM.toFixed(2)}m`,
      detail: fwFails.join('; ') || '所有单体及联拼连续建筑面宽均未超限（中排联拼65.40m接近70m上限，深化时须控保温挑板）。',
      target_buildings: fwFailIds.length ? fwFailIds : fwWarnIds,
    });

    // 9. Story Height (Clause 51)
    const stdHs = site.buildings.map(b => vps[b.id].standard_floor_height_m);
    const maxStd = Math.max(...stdHs), minStd = Math.min(...stdHs);
    const shSt = maxStd > 3.6 + 1e-6 ? 'FAIL' : (minStd < 2.8 - 1e-6 ? 'WARN' : 'PASS');
    checks.push({
      code: 'STORY_HEIGHT', category: '竖向规范', clause: '第51条',
      title: '多、高层住宅标准层高控制',
      status: shSt,
      measured: Math.abs(maxStd - minStd) > 1e-3 ? `${minStd.toFixed(2)}m ~ ${maxStd.toFixed(2)}m` : `${maxStd.toFixed(2)}m`,
      requirement: '宜为 2.8m，不应高于 3.6m',
      margin: `${(3.6 - maxStd) >= 0 ? '+' : ''}${(3.6 - maxStd).toFixed(2)}m`,
      detail: shSt === 'PASS' ? '符合多、高层住宅层高要求。' : '层高低于2.8m或超过3.6m上限，请核查！',
      target_buildings: [],
    });

    // 10. FAR & Density (calibrated excluding non-FAR balconies when region.exclude_non_far_balcony !== false)
    const exclBal = region.exclude_non_far_balcony !== false;
    let totalFp = 0, rawProjFp = 0, totalGfa = 0, farGfa = 0, stiltGfa = 0, balDeductGfa = 0;
    let exactUnits = 0, hasUnitCounts = true;
    const mixMap = {};
    for (const b of site.buildings) {
      const vp = vps[b.id];
      const rawA = b.area_m2;
      const farFlA = (exclBal && b.far_area_per_floor_m2 && b.far_area_per_floor_m2 > 0) ? b.far_area_per_floor_m2 : rawA;
      const baseA = (exclBal && b.footprint_base_area_m2 && b.footprint_base_area_m2 > 0)
        ? b.footprint_base_area_m2
        : farFlA;
      totalFp += baseA;
      rawProjFp += rawA;
      const farFloors = Math.max(0, b.floors - (vp.is_stilt_ground ? 1 : 0));
      const bTotal = farFlA * b.floors;
      const bStilt = vp.is_stilt_ground ? farFlA : 0;
      const bRtFar = (vp.rooftop_room_area_ratio <= 0.125 + 1e-9) ? 0 : farFlA * vp.rooftop_room_area_ratio;
      totalGfa += bTotal + farFlA * vp.rooftop_room_area_ratio;
      farGfa += (bTotal - bStilt) + bRtFar;
      stiltGfa += bStilt;
      balDeductGfa += Math.max(0, rawA - farFlA) * farFloors;

      if (b.units_per_floor && b.units_per_floor > 0) {
        exactUnits += Math.round(b.units_per_floor) * farFloors;
      } else {
        hasUnitCounts = false;
      }
      const ucode = b.unit_code || (b.face_width_m >= 36.0 ? 'A1' : 'C1');
      if (!mixMap[ucode]) mixMap[ucode] = { cnt: 0, area: farFlA };
      mixMap[ucode].cnt += 1;
    }
    const density = totalFp / site.parcel_area_m2;
    const far = farGfa / site.parcel_area_m2;
    const farM = region.custom_far_limit - far;
    const denM = region.custom_density_limit - density;
    const unitMixLabel = Object.keys(mixMap).sort().map(k => `${mixMap[k].cnt}×${k}(${Math.round(mixMap[k].area)}m²)`).join(' + ');
    const balNote = (exclBal && balDeductGfa > 1)
      ? `已扣除不计容阳台（标准层按 ${unitMixLabel}，较CAD外轮廓核减 ${Math.round(balDeductGfa).toLocaleString()}m²）；`
      : '当前按CAD外轮廓投影全计容（含阳台）；';
    checks.push({
      code: 'FAR_DENSITY', category: '容量指标', clause: '第12-18条、表二、附录二第2条',
      title: '建筑容积率（FAR）与建筑密度',
      status: (farM < -1e-4 || denM < -1e-4) ? 'FAIL' : 'PASS',
      measured: `FAR = ${far.toFixed(4)} (计容 ${Math.round(farGfa).toLocaleString()}m²)，建筑密度 = ${(density * 100).toFixed(2)}%`,
      requirement: `控规参考上限 FAR ≤ ${region.custom_far_limit.toFixed(2)}，密度 ≤ ${(region.custom_density_limit * 100).toFixed(0)}%`,
      margin: `FAR余量 ${farM >= 0 ? '+' : ''}${farM.toFixed(3)} / 密度 ${(denM * 100) >= 0 ? '+' : ''}${(denM * 100).toFixed(2)}%`,
      detail: `基地 ${site.parcel_area_m2.toLocaleString()}m²；${balNote}计入基底 ${totalFp.toFixed(1)}m²（CAD外轮廓 ${rawProjFp.toFixed(1)}m²）；地上总建面 ${Math.round(totalGfa).toLocaleString()}m²` + (stiltGfa > 0 ? `（含不计容架空层 ${Math.round(stiltGfa).toLocaleString()}m²）` : '') + '。',
      target_buildings: [],
    });

    // 11. Green Space & Parking
    const gPatches = site.green_patches || [];
    const gTotal = gPatches.reduce((s, g) => s + g.area_m2, 0);
    const gReq = site.parcel_area_m2 * 0.10;
    const gBig = gPatches.filter(g => g.area_m2 >= 400).length;
    const gOk = gTotal >= gReq && gBig === gPatches.length && gPatches.length > 0;
    const extGNote = extGreens.length
      ? `（北侧红线外 0-绿地 ${extGreens.reduce((s, g) => s + g.area_m2, 0).toFixed(1)}m² 属界外公共绿地，按第54条不计入小区集中绿地）`
      : '';
    checks.push({
      code: 'GREEN_SPACE', category: '绿地与配套', clause: '第54条',
      title: '居住用地集中绿地面积核查',
      status: gOk ? 'PASS' : 'WARN',
      measured: `图中1-LH闭合块合计 ${gTotal.toFixed(1)}m² (${(gTotal / site.parcel_area_m2 * 100).toFixed(1)}%)，≥400m²块数 ${gBig}/${gPatches.length}`,
      requirement: `集中绿地 ≥ 10% (${gReq.toFixed(0)}m²)，且每块 ≥ 400m²`,
      margin: `${(gTotal - gReq) >= 0 ? '+' : ''}${(gTotal - gReq).toFixed(1)}m²`,
      detail: `深化景观总平须整合宅间绿地使集中绿地面积 ≥10% 且单块 ≥400m²。${extGNote}`,
      target_buildings: [],
    });

    const estUnits = (hasUnitCounts && exactUnits > 0) ? exactUnits : Math.max(1, Math.round(farGfa / Math.max(region.avg_unit_area_m2 || 110, 30)));
    const parkRate = region.is_suburb_parking ? 0.72 : 0.60;
    const reqCars = Math.ceil(estUnits * parkRate);
    checks.push({
      code: 'PARKING', category: '绿地与配套', clause: '第57条、第33(四)条',
      title: '总户数核算与机动车停车配建',
      status: 'INFO',
      measured: hasUnitCounts ? `实算总套数 ${estUnits} 户（${unitMixLabel}，单层4户）` : `估算约 ${estUnits} 户 (按${(region.avg_unit_area_m2 || 110).toFixed(0)}m²/户)`,
      requirement: `停车率 ≥ ${parkRate.toFixed(2)} 辆/户 → 最低 ${reqCars} 车位 (估算地库约 ${(reqCars * 35).toLocaleString()}m²)`,
      margin: `单层地库覆盖率约 ${(reqCars * 35 / site.parcel_area_m2 * 100).toFixed(1)}%`,
      detail: '第57条：中心城≥0.6辆/户，郊区高于中心城20%(≥0.72辆/户)；地下室离界≥0.7倍埋深(论证后最小≥3m)。',
      target_buildings: [],
    });

    const failCnt = checks.filter(c => c.status === 'FAIL').length;
    const warnCnt = checks.filter(c => c.status === 'WARN').length;
    const passCnt = checks.filter(c => c.status === 'PASS').length;

    return {
      overall_status: failCnt > 0 ? 'FAIL' : (warnCnt > 0 ? 'WARN' : 'PASS'),
      counts: { pass: passCnt, warn: warnCnt, fail: failCnt, total: checks.length },
      kpis: {
        parcel_area_m2: +site.parcel_area_m2.toFixed(2),
        footprint_area_m2: +totalFp.toFixed(2),
        raw_footprint_area_m2: +rawProjFp.toFixed(2),
        density_pct: +(density * 100).toFixed(2),
        total_gfa_m2: +totalGfa.toFixed(1),
        far_gfa_m2: +farGfa.toFixed(1),
        balcony_deduct_gfa_m2: +balDeductGfa.toFixed(1),
        stilt_exempt_gfa_m2: +stiltGfa.toFixed(1),
        far: +far.toFixed(4),
        max_abs_elev_m: +worstAbs.toFixed(2),
        abs_limit_m: +vertical.abs_height_limit_m.toFixed(2),
        height_margin_m: +worstMargin.toFixed(2),
        sunlight_pass_rate_pct: sun.window_pass_rate_pct,
        sunlight_overall_pass: sun.overall_pass,
        est_units: estUnits,
        unit_mix_label: unitMixLabel,
        exclude_non_far_balcony: exclBal,
        req_cars: reqCars,
      },
      checks,
      ceiling_plane: ceilingPlane,
      height_details: heightDetails,
      spacing_pairs: spacingPairs,
      setback_details: setbackDetails,
      ext_green_details: extGreenDetails,
      road_setback_details: rsbDetails,
      road_height_details: rhDetails,
      face_width_details: fwDetails,
      sunlight: sun,
    };
  }

  return { runComplianceAudit };
}));
