/* Browser zero-dependency ASCII DXF exporter & importer preserving exact CAD world coordinates. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./solar_js.js'));
  } else {
    root.DxfIO = factory(root.SolarEngine);
  }
}(typeof self !== 'undefined' ? self : this, function (Solar) {
  'use strict';

  function emitPolyline(lines, layer, pts, closed, color) {
    if (!pts || pts.length < 2) return;
    lines.push('0', 'POLYLINE', '8', layer, '62', String(color || 7), '66', '1', '70', closed ? '1' : '0');
    for (const p of pts) {
      lines.push('0', 'VERTEX', '8', layer, '10', p[0].toFixed(4), '20', p[1].toFixed(4), '30', '0.0');
    }
    lines.push('0', 'SEQEND', '8', layer);
  }

  function emitText(lines, layer, x, y, height, text, color) {
    lines.push(
      '0', 'TEXT', '8', layer, '62', String(color || 7),
      '10', x.toFixed(4), '20', y.toFixed(4), '30', '0.0',
      '40', height.toFixed(2), '1', text
    );
  }

  function exportSchemeToDXFString(site, vertical, audit, title, originalParcelPolygon) {
    const lines = [];
    lines.push('0', 'SECTION', '2', 'HEADER');
    lines.push('9', '$ACADVER', '1', 'AC1009'); // R12 universal ASCII compatibility
    lines.push('9', '$INSUNITS', '70', '6');
    lines.push('0', 'ENDSEC');

    lines.push('0', 'SECTION', '2', 'ENTITIES');

    // Roads (including shifted SE road redline!)
    (site.road_redlines_raw || []).forEach(r => emitPolyline(lines, '0-R_ROAD_REDLINE', r, false, 1));
    (site.roads || []).forEach(rd => {
      if (rd.road_side === 'SE' && rd.redline_pts && rd.redline_pts.length >= 2) {
        emitPolyline(lines, '0-R_ROAD_SE_SHIFTED', rd.redline_pts, false, 1);
      }
    });
    (site.road_centerlines_raw || []).forEach(c => emitPolyline(lines, '0-R_ROAD_CENTER', c, false, 8));

    // Original parcel reference + current (possibly shifted) parcel boundary
    if (originalParcelPolygon && originalParcelPolygon.length >= 3) {
      emitPolyline(lines, '0-SITE_ORIGINAL_REF', originalParcelPolygon, true, 9);
    }
    emitPolyline(lines, '0-SITE_BOUNDARY', site.parcel_polygon, true, 6);

    // Fire lane & green patches
    if (site.fire_lane_polygon && site.fire_lane_polygon.length >= 3) {
      emitPolyline(lines, '2-FIRE_LANE', site.fire_lane_polygon, true, 40);
    }
    (site.green_patches || []).forEach(g => emitPolyline(lines, '2-GREEN_PATCH', g.polygon, true, 3));
    (site.external_green_patches || []).forEach(g => emitPolyline(lines, '0-EXT_PUBLIC_GREEN', g.polygon, true, 85));

    // Original ghost footprints + modified buildings
    const hMap = {};
    (audit.height_details || []).forEach(h => { hMap[h.id] = h; });
    const sMap = {};
    (audit.sunlight && audit.sunlight.buildings || []).forEach(s => { sMap[s.id] = s; });

    for (const b of site.buildings) {
      emitPolyline(lines, '1-JZ_ORIGINAL_REF', b.base_footprint, true, 9);
      const fp = Solar.transformBuildingFootprint(b);
      emitPolyline(lines, '1-JZ_SIMULATED', fp, true, 5);
      const [cx, cy] = Solar.transformedCentroid(b);
      const hi = hMap[b.id] || {};
      const si = sMap[b.id] || {};
      const stilt = hi.is_stilt_ground ? ' STILT' : '';
      emitText(lines, '1-CS_LABELS', cx - 8, cy + 1.5, 2.8, `${b.id} ${b.floors}F${stilt}`, 7);
      emitText(lines, '1-CS_LABELS', cx - 10, cy - 2.2, 2.2, `Z=${(hi.max_abs_elev_m || 0).toFixed(2)}m SUN=${(si.pass_rate_pct || 0).toFixed(0)}%`, 3);
    }

    // Spacing lines
    for (const sp of (audit.spacing_pairs || [])) {
      if (sp.p1 && sp.p2 && (sp.relation === '南北平行' || sp.relation === '东西山墙')) {
        lines.push(
          '0', 'LINE', '8', '2-SPACING_DIM', '62', sp.status === 'FAIL' ? '1' : '4',
          '10', sp.p1[0].toFixed(4), '20', sp.p1[1].toFixed(4), '30', '0.0',
          '11', sp.p2[0].toFixed(4), '21', sp.p2[1].toFixed(4), '31', '0.0'
        );
        emitText(lines, '2-SPACING_DIM', (sp.p1[0] + sp.p2[0]) / 2, (sp.p1[1] + sp.p2[1]) / 2, 2.2, `${sp.distance_m.toFixed(1)}m`, 4);
      }
    }

    // Summary title text
    let minX = Infinity, maxY = -Infinity;
    for (const p of site.parcel_polygon) {
      if (p[0] < minX) minX = p[0];
      if (p[1] > maxY) maxY = p[1];
    }
    const k = audit.kpis || {};
    emitText(lines, '1-CS_LABELS', minX, maxY + 14, 3.0, `SCHEME: ${title || 'SIMULATED'} | FAR=${(k.far || 0).toFixed(3)} | Zmax=${(k.max_abs_elev_m || 0).toFixed(2)}m | SUN=${(k.sunlight_pass_rate_pct || 0).toFixed(1)}%`, 7);

    lines.push('0', 'ENDSEC', '0', 'EOF');
    return lines.join('\r\n');
  }

  function polyArea(pts) {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(a) / 2;
  }

  function ensureCCW(pts) {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return a < 0 ? pts.slice().reverse() : pts;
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

  function parseDXFText(dxfText, existingSite) {
    // Lightweight ASCII DXF parser for LWPOLYLINE / POLYLINE / TEXT to refresh buildings in-browser
    const raw = dxfText.split(/\r?\n/);
    const pairs = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      pairs.push([parseInt(raw[i].trim(), 10), raw[i + 1].trim()]);
    }

    let inEntities = false;
    const lwpolys = [];
    const texts = [];
    let i = 0;
    while (i < pairs.length) {
      const [code, val] = pairs[i];
      if (code === 2 && val === 'ENTITIES') { inEntities = true; i++; continue; }
      if (code === 0 && val === 'ENDSEC' && inEntities) { break; }
      if (!inEntities) { i++; continue; }

      if (code === 0 && val === 'LWPOLYLINE') {
        let layer = '0', closed = false, pts = [], curX = null;
        i++;
        while (i < pairs.length && pairs[i][0] !== 0) {
          const [c, v] = pairs[i];
          if (c === 8) layer = v;
          else if (c === 70) closed = (parseInt(v, 10) & 1) === 1;
          else if (c === 10) curX = parseFloat(v);
          else if (c === 20 && curX !== null) { pts.push([curX, parseFloat(v)]); curX = null; }
          i++;
        }
        if (pts.length >= 3 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 0.05) {
          closed = true;
          pts.pop();
        }
        lwpolys.push({ layer, closed, pts });
        continue;
      }

      if (code === 0 && val === 'POLYLINE') {
        let layer = '0', closed = false, pts = [];
        i++;
        while (i < pairs.length && pairs[i][0] !== 0) {
          if (pairs[i][0] === 8) layer = pairs[i][1];
          if (pairs[i][0] === 70) closed = (parseInt(pairs[i][1], 10) & 1) === 1;
          i++;
        }
        while (i < pairs.length && !(pairs[i][0] === 0 && pairs[i][1] === 'SEQEND')) {
          if (pairs[i][0] === 0 && pairs[i][1] === 'VERTEX') {
            let x = 0, y = 0;
            i++;
            while (i < pairs.length && pairs[i][0] !== 0) {
              if (pairs[i][0] === 10) x = parseFloat(pairs[i][1]);
              if (pairs[i][0] === 20) y = parseFloat(pairs[i][1]);
              i++;
            }
            pts.push([x, y]);
          } else { i++; }
        }
        lwpolys.push({ layer, closed, pts });
        i++;
        continue;
      }

      if (code === 0 && (val === 'TEXT' || val === 'MTEXT')) {
        let layer = '0', x = 0, y = 0, txt = '';
        i++;
        while (i < pairs.length && pairs[i][0] !== 0) {
          const [c, v] = pairs[i];
          if (c === 8) layer = v;
          else if (c === 10) x = parseFloat(v);
          else if (c === 20) y = parseFloat(v);
          else if (c === 1) txt += v;
          i++;
        }
        const m = txt.match(/(\d+)\s*[Ff层]/);
        if (m) texts.push({ x, y, label: m[0], floors: parseInt(m[1], 10) });
        continue;
      }
      i++;
    }

    const jzClosed = lwpolys
      .filter(p => p.closed && p.pts.length >= 3 && (/JZ|建筑|SIMULATED|SITE/i.test(p.layer)) && !/ORIGINAL_REF/i.test(p.layer))
      .map(p => ({ layer: p.layer, pts: ensureCCW(p.pts), area: polyArea(p.pts) }))
      .filter(p => p.area > 20);

    if (jzClosed.length < 2) {
      throw new Error('未能从 DXF 中识别到有效的用地红线与建筑轮廓（请确认建筑图层包含 JZ 或 建筑 字样）。');
    }

    jzClosed.sort((a, b) => b.area - a.area);
    const parcel = jzClosed[0];
    const origin = polyCentroid(parcel.pts);
    const newSite = JSON.parse(JSON.stringify(existingSite));
    newSite.parcel_polygon = parcel.pts;
    newSite.parcel_area_m2 = +parcel.area.toFixed(2);
    newSite.origin = origin;

    // Extract buildings
    const blds = jzClosed.slice(1).map((item, idx) => {
      const c = polyCentroid(item.pts);
      // Dominant edge angle
      let bestL = 0, bestAng = 29.4;
      for (let k = 0; k < item.pts.length; k++) {
        const a = item.pts[k], b = item.pts[(k + 1) % item.pts.length];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (l > bestL) {
          bestL = l;
          bestAng = ((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI) % 180 + 180) % 180;
        }
      }
      // Nearest floor label
      let fl = 13, lbl = '13F', bestD = Infinity;
      for (const t of texts) {
        const d = Math.hypot(t.x - c[0], t.y - c[1]);
        if (d < bestD) { bestD = d; fl = t.floors; lbl = t.label; }
      }
      const rad = -bestAng * Math.PI / 180;
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of item.pts) {
        const dx = p[0] - c[0], dy = p[1] - c[1];
        const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
        const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
        x0 = Math.min(x0, lx); x1 = Math.max(x1, lx);
        y0 = Math.min(y0, ly); y1 = Math.max(y1, ly);
      }
      const southAz = bestAng <= 90 ? bestAng : bestAng - 180;
      return {
        id: `B${idx + 1}`,
        name: `${idx + 1}#楼`,
        cad_entity_idx: idx,
        cad_label: lbl,
        floors: fl,
        base_footprint: item.pts,
        centroid: c,
        area_m2: +item.area.toFixed(2),
        axis_angle_deg: +bestAng.toFixed(3),
        south_azimuth_deg: +southAz.toFixed(3),
        face_width_m: +(x1 - x0).toFixed(2),
        gable_depth_m: +(y1 - y0).toFixed(2),
        row_name: '导入楼栋',
        dx_local: 0, dy_local: 0, drot_deg: 0,
        vertical_override: null,
        merged_group: null,
      };
    });

    newSite.buildings = blds;
    return newSite;
  }

  return { exportSchemeToDXFString, parseDXFText };
}));
