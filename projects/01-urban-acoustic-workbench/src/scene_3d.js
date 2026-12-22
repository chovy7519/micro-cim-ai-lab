// ============================================================================
// ARCHITECTURAL 1:1 REAL-SCALE 3D DIGITAL TWIN ENGINE (Three.js)
// Strict Z_scale = 1.0 default | Daylight Studio & Night Acoustic Dual Themes
// GPU-Instanced 0-树木 Multi-Tier Forest + 3D Earthen Berm + Crafted Barriers
// ============================================================================
window.AcousticScene3D = (function() {
  let DATA = null;
  let renderer, scene, camera, controls;
  let sunLight, hemiLight, fillLight;
  let rootWorld; // scaled vertically by zScale (default STRICT 1.0!)
  let zScale = 1.0;
  let theme = "daylight"; // "daylight" | "night"
  let facadeMode = "acoustic"; // "acoustic" | "studio_white"

  // Dynamic Scene Groups
  let gPodiums, gBuildings, gRoads, gBarriers, gLandscape, gV1Barrier, gHeatmap, gSection, gTraffic, gSelection, gLabels;

  // References for fast real-time updates
  let bldgEntries = []; // { id, idx, data, group, floorMeshes: [], origFloors, curFloors }
  let podiumMeshes = [];
  let treeData = []; // pre-sampled trees inside 22 0-树木 polygons
  let instTrunks, instTrunksWhite, instCamphorMain, instCamphorSub, instDeciduous, instHedgeWall;
  let bermGroup;
  let heatmapMesh, heatmapCanvas, heatmapCtx, heatmapTex;
  let sectionGroup, sectionMesh, sectionCanvas, sectionCtx, sectionTex, sectionFrame;
  let trafficParticles = null; // InstancedMesh of dynamic animated vehicles
  let accelHaloMesh = null;    // InstancedMesh of bidirectional toll-exit full-throttle acoustic burst halos
  let accelHaloData = [];
  let trafficItems = [];
  let animClock = 0;
  let selectedBldgIdx = -1;
  let highlightWire = null;
  let probeMarker = null;
  let raycaster = new THREE.Raycaster();
  let mouse = new THREE.Vector2();
  let onPickCallback = null;
  let lastParams = null;
  let lastBldgFloors = null;
  let lastFloorsSig = "{}";
  let camAnim = null;
  let groundPlaneMesh = null;

  // Color ramp helpers matching Python ISO/HJ colormap
  function noiseToRGB(db) {
    const stops = [
      [40, [27, 120, 55]],
      [45, [90, 174, 97]],
      [50, [166, 219, 160]],
      [55, [254, 224, 139]],
      [60, [253, 174, 97]],
      [65, [244, 109, 67]],
      [70, [215, 48, 39]],
      [75, [165, 0, 38]],
      [80, [94, 0, 79]],
    ];
    if (db <= stops[0][0]) return stops[0][1];
    for (let i = 0; i < stops.length - 1; i++) {
      if (db <= stops[i + 1][0]) {
        const t = (db - stops[i][0]) / (stops[i + 1][0] - stops[i][0]);
        const a = stops[i][1], b = stops[i + 1][1];
        return [
          Math.round(a[0] + t * (b[0] - a[0])),
          Math.round(a[1] + t * (b[1] - a[1])),
          Math.round(a[2] + t * (b[2] - a[2])),
        ];
      }
    }
    return stops[stops.length - 1][1];
  }

  function deltaToRGB(val, mode) {
    // mode: delta_s1 (neg=blue quiet), delta_toll (pos=red hotspot), delta_tree (neg=green quiet)
    if (mode === "delta_toll") {
      // -1.5 (blue) -> 0 (transparent white) -> +4.5 (crimson)
      if (val >= 0) {
        const t = Math.min(1, val / 4.5);
        return [Math.round(255 - 30 * t), Math.round(245 - 210 * t), Math.round(235 - 210 * t), Math.round(45 + 195 * Math.pow(t, 0.75))];
      } else {
        const t = Math.min(1, -val / 2.0);
        return [Math.round(230 - 180 * t), Math.round(240 - 110 * t), 255, Math.round(40 + 140 * t)];
      }
    }
    if (mode === "delta_tree") {
      const drop = Math.max(0, -val);
      const t = Math.min(1, drop / 5.5);
      return [Math.round(240 - 220 * t), Math.round(253 - 115 * t), Math.round(244 - 190 * t), Math.round(35 + 195 * Math.pow(t, 0.7))];
    }
    // delta_s1: negative = noise reduction (deep ocean blue), positive = louder (amber/red)
    if (val <= 0) {
      const t = Math.min(1, -val / 12.0);
      return [Math.round(240 - 215 * t), Math.round(249 - 175 * t), Math.round(255 - 85 * t), Math.round(35 + 195 * Math.pow(t, 0.7))];
    } else {
      const t = Math.min(1, val / 6.0);
      return [245, Math.round(220 - 175 * t), Math.round(190 - 165 * t), Math.round(45 + 175 * t)];
    }
  }

  // Convert local CAD-centered (x, y) to Three.js XZ (x, -y) -> Shape in XY then rotateX(-PI/2)!
  // Note: When Shape is drawn with (x, y) and rotated by rotateX(-PI/2):
  //   (x, y, z_extrude) -> (x, z_extrude, -y) !!
  // THAT MEANS shape.moveTo(local_x, local_y) with ExtrudeGeometry depth=H rotated by -PI/2 around X
  // maps EXACTLY to Three.js (X = local_x, Y = 0..H, Z = -local_y)!! ZERO SIGN BUGS!!
  function makeExtrudedPolygon(outer, holes, height) {
    const shape = new THREE.Shape();
    for (let i = 0; i < outer.length; i++) {
      if (i === 0) shape.moveTo(outer[i][0], outer[i][1]);
      else shape.lineTo(outer[i][0], outer[i][1]);
    }
    shape.closePath();
    if (holes && holes.length) {
      for (const h of holes) {
        if (h.length < 3) continue;
        const path = new THREE.Path();
        for (let i = 0; i < h.length; i++) {
          if (i === 0) path.moveTo(h[i][0], h[i][1]);
          else path.lineTo(h[i][0], h[i][1]);
        }
        path.closePath();
        shape.holes.push(path);
      }
    }
    const geo = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
    geo.rotateX(-Math.PI / 2);
    geo.computeVertexNormals();
    return geo;
  }

  function makeFlatPolygon(outer, yLevel) {
    const shape = new THREE.Shape();
    for (let i = 0; i < outer.length; i++) {
      if (i === 0) shape.moveTo(outer[i][0], outer[i][1]);
      else shape.lineTo(outer[i][0], outer[i][1]);
    }
    shape.closePath();
    const geo = new THREE.ShapeGeometry(shape);
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, yLevel, 0);
    return geo;
  }

  function makeRibbonGeometry(pts3, halfWidthFn, thickness = 1.2) {
    // pts3: [[lx, ly, z, hw], ...] -> 3D extruded road deck box with top & side & bottom faces
    const positions = [], normals = [], indices = [];
    const n = pts3.length;
    for (let i = 0; i < n; i++) {
      const p = pts3[i];
      const p0 = pts3[Math.max(0, i - 1)];
      const p1 = pts3[Math.min(n - 1, i + 1)];
      const tx = p1[0] - p0[0], ty = p1[1] - p0[1];
      const L = Math.hypot(tx, ty) + 1e-9;
      const nx = -ty / L, ny = tx / L; // left normal in local XY
      const hw = halfWidthFn(p);
      const lx = p[0] + nx * hw, ly = p[1] + ny * hw;
      const rx = p[0] - nx * hw, ry = p[1] - ny * hw;
      const zTop = p[2], zBot = Math.max(-0.2, p[2] - thickness);
      // 4 vertices per cross section: 0=TopLeft, 1=TopRight, 2=BotRight, 3=BotLeft
      positions.push(
        lx, zTop, -ly,
        rx, zTop, -ry,
        rx, zBot, -ry,
        lx, zBot, -ly
      );
    }
    for (let i = 0; i < n - 1; i++) {
      const a = i * 4, b = (i + 1) * 4;
      // Top surface (0,1 -> b0,b1)
      indices.push(a+0, a+1, b+1, a+0, b+1, b+0);
      // Right side (1,2)
      indices.push(a+1, a+2, b+2, a+1, b+2, b+1);
      // Bottom surface (2,3)
      indices.push(a+2, a+3, b+3, a+2, b+3, b+2);
      // Left side (3,0)
      indices.push(a+3, a+0, b+0, a+3, b+0, b+3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  function makeCenterStripe(pts3, yOffset = 0.08) {
    const pos = [];
    for (let i = 0; i < pts3.length; i++) {
      pos.push(pts3[i][0], pts3[i][2] + yOffset, -pts3[i][1]);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    return geo;
  }

  // ---- Build Static Architectural Base (Ground, Rivers, Context Roads, Vacant Redlines) ----
  function buildBaseEnvironment() {
    // Large architectural studio plinth
    const gGeo = new THREE.PlaneGeometry(5200, 4400);
    gGeo.rotateX(-Math.PI / 2);
    const gMat = new THREE.MeshStandardMaterial({ color: 0xe6ebf0, roughness: 0.94, metalness: 0.0 });
    groundPlaneMesh = new THREE.Mesh(gGeo, gMat);
    groundPlaneMesh.position.set(0, -0.15, -120);
    groundPlaneMesh.receiveShadow = true;
    groundPlaneMesh.name = "GROUND_BASE";
    rootWorld.add(groundPlaneMesh);

    // Subtle architectural coordinate grid (200m spacing)
    const grid = new THREE.GridHelper(3600, 36, 0xcbd5e1, 0xdbe3ec);
    grid.position.set(0, -0.08, -120);
    grid.material.opacity = 0.35;
    grid.material.transparent = true;
    rootWorld.add(grid);

    // 3 0-河道 Waterways (shimmering architectural water)
    const riverMat = new THREE.MeshPhysicalMaterial({
      color: 0x38bdf8, roughness: 0.16, metalness: 0.15, clearcoat: 0.9, clearcoatRoughness: 0.12
    });
    const bankMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.85 });
    for (const r of DATA.rivers) {
      const rm = new THREE.Mesh(makeFlatPolygon(r.outer, 0.12), riverMat);
      rm.receiveShadow = true;
      rootWorld.add(rm);
      // Subtle embankment edge
      const pts = r.outer.map(p => new THREE.Vector3(p[0], 0.25, -p[1]));
      pts.push(pts[0].clone());
      const lgeo = new THREE.BufferGeometry().setFromPoints(pts);
      rootWorld.add(new THREE.Line(lgeo, new THREE.LineBasicMaterial({ color: 0x0284c7, opacity: 0.75, transparent: true })));
    }

    // 22 0-树木 Greenbelt Lawn Carpet Base (toggled when bare ground mode!)
    const lawnMat = new THREE.MeshStandardMaterial({ color: 0x86efac, roughness: 0.95 });
    const gLawn = new THREE.Group();
    gLawn.name = "GREENBELT_CARPET";
    for (const t of DATA.trees) {
      const tm = new THREE.Mesh(makeFlatPolygon(t.outer, 0.08), lawnMat);
      tm.receiveShadow = true;
      gLawn.add(tm);
    }
    gLandscape.add(gLawn);

    // Middle-Zone Existing Parcels EX-M1 & EX-M2 subtle architectural reference boundary (no overlapping purple fill!)
    const parcelLineMat = new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.42 });
    for (const vp of DATA.vacant) {
      const pts = vp.outer.map(p => new THREE.Vector3(p[0], 0.25, -p[1]));
      pts.push(pts[0].clone());
      rootWorld.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), parcelLineMat));
    }

    // Context municipal road network (subtle light gray architectural linework, zero noise emission)
    const ctxLineMat = new THREE.LineBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.42 });
    for (const ln of DATA.roads.context) {
      const pts = ln.map(p => new THREE.Vector3(p[0], 0.05, -p[1]));
      rootWorld.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), ctxLineMat));
    }
  }

  // ---- Build 5 Raised +6m Podium Slabs + 4 Carved Sunken Courtyards ----
  function buildPodiums(podH = 6.0) {
    while (gPodiums.children.length) gPodiums.remove(gPodiums.children[0]);
    podiumMeshes = [];
    const podTopMat = new THREE.MeshStandardMaterial({ color: 0xeae4d8, roughness: 0.82 });
    const scFloorMat = new THREE.MeshStandardMaterial({ color: 0x86efac, roughness: 0.9 });
    const scRimMat = new THREE.MeshStandardMaterial({ color: 0x0f766e, roughness: 0.6 });

    for (const p of DATA.podiums) {
      if (podH > 0.2) {
        const mesh = new THREE.Mesh(makeExtrudedPolygon(p.outer, p.holes, podH), podTopMat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData = { kind: "podium", id: p.id, name: p.name };
        gPodiums.add(mesh);
        podiumMeshes.push(mesh);
      }
    }
    // Subtle courtyard ground plane without red highlight rim or pin marker
    for (const sc of DATA.sunken) {
      for (const ring of sc.openings) {
        const lawn = new THREE.Mesh(makeFlatPolygon(ring, 0.20), scFloorMat);
        lawn.receiveShadow = true;
        gPodiums.add(lawn);
      }
    }
  }

  // ---- Build All 179 Multi-Floor Architectural Buildings ----
  function buildBuildingEntry(b, bIdx, podH, flOverride) {
    const flCount = flOverride != null ? flOverride : b.fl;
    const zb = b.pod ? podH : b.zb;
    const grp = new THREE.Group();
    grp.userData = { kind: "building", bldgIdx: bIdx, id: b.id };
    const floorMeshes = [];
    const baseGeo = makeExtrudedPolygon(b.fp, null, b.fh * 0.94);

    for (let f = 1; f <= flCount; f++) {
      const mat = new THREE.MeshStandardMaterial({
        color: b.tp === 1 ? 0xf8fafc : (b.tp === 2 ? 0x8e98a6 : 0xcbd5e1),
        roughness: b.tp === 2 ? 0.68 : 0.55,
        metalness: 0.05,
      });
      const m = new THREE.Mesh(baseGeo, mat);
      m.position.y = zb + (f - 1) * b.fh;
      m.castShadow = true;
      m.receiveShadow = true;
      m.userData = { kind: "building", bldgIdx: bIdx, id: b.id, floor: f };
      grp.add(m);
      floorMeshes.push(m);
    }
    // Crisp architectural rooftop parapet cap! (Height-trimmed residential buildings get subtle amber parapet highlight)
    const isTrimmed = (b.tp === 1 && flCount < b.fl);
    const roofGeo = makeExtrudedPolygon(b.fp, null, isTrimmed ? 0.85 : 0.55);
    const roofCap = new THREE.Mesh(
      roofGeo,
      new THREE.MeshStandardMaterial({
        color: isTrimmed ? 0xfef3c7 : (b.tp === 2 ? 0x64748b : 0xdbe2ea),
        roughness: isTrimmed ? 0.52 : 0.7,
      })
    );
    roofCap.position.y = zb + flCount * b.fh;
    roofCap.castShadow = true;
    roofCap.receiveShadow = true;
    roofCap.userData = { kind: "building", bldgIdx: bIdx, id: b.id, floor: flCount };
    grp.add(roofCap);

    if (isTrimmed) {
      const trimWire = new THREE.LineSegments(
        new THREE.EdgesGeometry(roofGeo),
        new THREE.LineBasicMaterial({ color: 0xf59e0b })
      );
      trimWire.position.y = zb + flCount * b.fh + 0.04;
      trimWire.raycast = function() {}; // keep 1:1 floor picking unaffected
      grp.add(trimWire);
    }

    return { id: b.id, idx: bIdx, data: b, group: grp, floorMeshes, roofCap, curFloors: flCount, isTrimmed };
  }

  function buildAllBuildings(podH = 6.0, floorsOverride = null) {
    while (gBuildings.children.length) gBuildings.remove(gBuildings.children[0]);
    bldgEntries = [];
    for (let i = 0; i < DATA.buildings.length; i++) {
      const b = DATA.buildings[i];
      const ov = floorsOverride ? floorsOverride[b.id] : null;
      const entry = buildBuildingEntry(b, i, podH, ov);
      gBuildings.add(entry.group);
      bldgEntries.push(entry);
    }
    if (selectedBldgIdx >= 0) updateSelectionHalo();
  }

  function updateSingleBuildingHeight(bIdx, newFloors, podH) {
    lastFloorsSig = null;
    const old = bldgEntries[bIdx];
    gBuildings.remove(old.group);
    const entry = buildBuildingEntry(old.data, bIdx, podH, newFloors);
    gBuildings.add(entry.group);
    bldgEntries[bIdx] = entry;
    if (selectedBldgIdx === bIdx) updateSelectionHalo();
  }

  // ---- Build Crafted 3D Highways, Viaduct Box-Girders + T-Piers + Toll Station Canopy ----
  function buildRoadsAndBridges() {
    const matAsphalt = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.88 });
    const matViaduct = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.78 });
    const matPier    = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.72 });
    const matCanopy  = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.25 });
    const matTruss   = new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.4, metalness: 0.6 });
    const matBooth   = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.5 });

    // 1. HW Expressway Deck (widening accurately into the multi-lane Toll Station Plaza!)
    const g50Pts = DATA.roads.g50;
    const g50Mesh = new THREE.Mesh(makeRibbonGeometry(g50Pts, p => p[3], 1.1), matAsphalt);
    g50Mesh.receiveShadow = true;
    g50Mesh.castShadow = true;
    gRoads.add(g50Mesh);
    gRoads.add(new THREE.Line(makeCenterStripe(g50Pts, 0.12), new THREE.LineBasicMaterial({ color: 0xfacc15 })));

    // Bridge piers under HW East climbing elevated section (where z > 2.2 m)
    for (let i = 0; i < g50Pts.length; i += 2) {
      const p = g50Pts[i];
      if (p[2] > 2.2) {
        const h = p[2] - 0.8;
        const pier = new THREE.Mesh(new THREE.BoxGeometry(3.2, h, 3.2), matPier);
        pier.position.set(p[0], h / 2, -p[1]);
        pier.castShadow = true;
        gRoads.add(pier);
      }
    }

    // Iconic Architectural Toll Station Canopy at s_toll_center!
    const sToll = DATA.roads.s_toll;
    let tcIdx = 0, bestD = 1e9;
    for (let i = 0; i < g50Pts.length; i++) {
      const d = Math.abs(g50Pts[i][4] - sToll);
      if (d < bestD) { bestD = d; tcIdx = i; }
    }
    const tc = g50Pts[tcIdx], tcN = g50Pts[Math.min(g50Pts.length - 1, tcIdx + 1)];
    const tollYaw = Math.atan2(-(tcN[1] - tc[1]), tcN[0] - tc[0]); // Three.js Y-rotation
    const tollGrp = new THREE.Group();
    tollGrp.position.set(tc[0], tc[2], -tc[1]);
    tollGrp.rotation.y = -tollYaw;
    // Main aerodynamic space-frame toll roof canopy spanning 86 m wide x 26 m deep!
    const roof = new THREE.Mesh(new THREE.BoxGeometry(24, 1.8, 86), matCanopy);
    roof.position.y = 8.4;
    roof.castShadow = true;
    tollGrp.add(roof);
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(24.6, 1.0, 86.6), matTruss);
    fascia.position.y = 8.5;
    tollGrp.add(fascia);
    // 10 Toll booth islands & columns across the multi-lane plaza
    for (let z = -38; z <= 38; z += 8.4) {
      const col = new THREE.Mesh(new THREE.BoxGeometry(2.2, 7.6, 1.1), matPier);
      col.position.set(0, 3.8, z);
      tollGrp.add(col);
      const island = new THREE.Mesh(new THREE.BoxGeometry(14, 0.9, 1.6), matPier);
      island.position.set(0, 0.45, z);
      tollGrp.add(island);
      const booth = new THREE.Mesh(new THREE.BoxGeometry(3.4, 2.6, 1.5), matBooth);
      booth.position.set(0, 1.9, z);
      tollGrp.add(booth);
    }
    gRoads.add(tollGrp);

    // 2. Jiamin Elevated Viaduct (Box-girder deck 26m wide, 2.2m structural depth + rhythmic concrete T-piers!)
    const jmPts = DATA.roads.jiamin;
    const jmMesh = new THREE.Mesh(makeRibbonGeometry(jmPts, () => 13.0, 2.2), matViaduct);
    jmMesh.castShadow = true;
    jmMesh.receiveShadow = true;
    gRoads.add(jmMesh);
    gRoads.add(new THREE.Line(makeCenterStripe(jmPts, 0.14), new THREE.LineBasicMaterial({ color: 0x38bdf8 })));

    // Concrete T-piers every ~40 m along Jiamin Elevated!
    for (let i = 1; i < jmPts.length - 1; i += 2) {
      const p = jmPts[i], pN = jmPts[i + 1];
      const yaw = Math.atan2(-(pN[1] - p[1]), pN[0] - p[0]);
      const pierH = p[2] - 2.1;
      const tGrp = new THREE.Group();
      tGrp.position.set(p[0], 0, -p[1]);
      tGrp.rotation.y = -yaw;
      const stem = new THREE.Mesh(new THREE.BoxGeometry(2.4, pierH, 4.2), matPier);
      stem.position.y = pierH / 2;
      stem.castShadow = true;
      tGrp.add(stem);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.6, 16.0), matPier);
      cap.position.y = pierH - 0.6;
      tGrp.add(cap);
      gRoads.add(tGrp);
    }

    // 3. Satellite-Matched 6 Curved Elevated Interchange Ramps (Twin Concentric SW Loops + 4 Slip Ramps!)
    for (const r of DATA.roads.ramps) {
      const rMesh = new THREE.Mesh(makeRibbonGeometry(r.pts, () => 5.4, 1.45), matViaduct);
      rMesh.castShadow = true;
      rMesh.receiveShadow = true;
      gRoads.add(rMesh);
      const isLoop = r.id && r.id.startsWith("LOOP");
      gRoads.add(new THREE.Line(makeCenterStripe(r.pts, 0.14), new THREE.LineBasicMaterial({ color: isLoop ? 0xf59e0b : 0x38bdf8 })));
      for (let i = 1; i < r.pts.length - 1; i += 3) {
        const p = r.pts[i];
        const ph = Math.max(2.0, p[2] - 1.35);
        const cyl = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.22, ph, 10), matPier);
        cyl.position.set(p[0], ph / 2, -p[1]);
        cyl.castShadow = true;
        gRoads.add(cyl);
      }
    }

    // 4. Dynamic Physics-Coupled Vehicle Flow + Bidirectional Toll Full-Throttle Burst System!
    buildTrafficFlowSystem();
  }

  function buildTrafficFlowSystem() {
    trafficItems = [];
    function samplePath(pts, count, laneOff, dirSign, trunkKind) {
      for (let k = 0; k < count; k++) {
        const h1 = ((k * 37 + 13) % 100) / 100;
        const h2 = ((k * 53 + 7) % 100) / 100;
        trafficItems.push({
          pts,
          u: (k + 0.5 * h1) / count,
          laneOff,
          dirSign,
          trunkKind, // 0=HW, 1=Jiamin, 2=Ramp
          speedScale: 0.86 + 0.28 * h1,
          etcRank: h2,          // compared live against etc_ratio!
          laneSpread: (h1 - 0.5) * 2.0, // -1..+1 fan across multi-lane toll plaza!
          isHeavy: (k % 4 === 0),       // 25% freight trucks vs passenger cars
          flowRank: k / count,          // compared live against flow slider!
        });
      }
    }
    samplePath(DATA.roads.g50, 64, -8.5, +1, 0); // HW Eastbound
    samplePath(DATA.roads.g50, 64, +8.5, -1, 0); // HW Westbound
    samplePath(DATA.roads.jiamin, 36, -6.5, +1, 1);
    samplePath(DATA.roads.jiamin, 36, +6.5, -1, 1);
    for (const r of DATA.roads.ramps) samplePath(r.pts, 10, 0.0, +1, 2);

    const carGeo = new THREE.BoxGeometry(5.2, 1.5, 2.3);
    const carMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    trafficParticles = new THREE.InstancedMesh(carGeo, carMat, trafficItems.length);
    const initCol = new THREE.Color(0xfef08a);
    for (let i = 0; i < trafficItems.length; i++) trafficParticles.setColorAt(i, initCol);
    trafficParticles.instanceColor.needsUpdate = true;
    gTraffic.add(trafficParticles);

    // Bidirectional Toll-Exit Full-Throttle Acoustic Burst Halos (Eastbound + Westbound exit corridors!)
    // Visually pulses & intensifies directly with accel_intensity (0.0 = hidden -> 1.5 = blazing fiery burst!)
    accelHaloData = [];
    const g50Pts = DATA.roads.g50;
    const sToll = DATA.roads.s_toll;
    function sampleHWAtS(sTarget, latOff) {
      let best = 0;
      for (let i = 0; i < g50Pts.length - 1; i++) {
        if (g50Pts[i + 1][4] >= sTarget) { best = i; break; }
        best = i;
      }
      const a = g50Pts[best], b = g50Pts[Math.min(g50Pts.length - 1, best + 1)];
      const f = Math.max(0, Math.min(1, (sTarget - a[4]) / Math.max(1e-6, b[4] - a[4])));
      const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) + 1e-9;
      const nx = -dy / L, ny = dx / L;
      return {
        x: a[0] + f * dx + nx * latOff,
        y: a[1] + f * dy + ny * latOff,
        z: a[2] + f * (b[2] - a[2]) + 1.2,
        yaw: -Math.atan2(-dy, dx),
      };
    }
    // 8 sleek acoustic energy wave ripples along East exit (+55..+365m, south lanes) + 8 along West exit (-55..-365m, north lanes)
    for (const dirSign of [+1, -1]) {
      const lat = dirSign > 0 ? -11.5 : +11.5;
      for (let k = 0; k < 8; k++) {
        const u0 = k / 8;
        const ds = 55 + u0 * 315;
        const pt = sampleHWAtS(sToll + dirSign * ds, lat);
        accelHaloData.push({ dirSign, phase: u0, lat, sBase: sToll, sampleFn: sampleHWAtS, pt });
      }
    }
    const haloGeo = new THREE.RingGeometry(2.6, 3.4, 24);
    haloGeo.rotateX(-Math.PI / 2);
    const haloMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
    accelHaloMesh = new THREE.InstancedMesh(haloGeo, haloMat, accelHaloData.length);
    const hCol = new THREE.Color(0xff4500);
    for (let i = 0; i < accelHaloData.length; i++) accelHaloMesh.setColorAt(i, hCol);
    accelHaloMesh.instanceColor.needsUpdate = true;
    gTraffic.add(accelHaloMesh);
  }

  const _dummy = new THREE.Object3D();
  const _colTmp = new THREE.Color();
  const _colCruiseDayE = new THREE.Color(0x0284c7);
  const _colCruiseDayW = new THREE.Color(0x0f766e);
  const _colCruiseNgtE = new THREE.Color(0xfef08a);
  const _colCruiseNgtW = new THREE.Color(0xf87171);
  const _colBrake      = new THREE.Color(0xdc2626);
  const _colETC        = new THREE.Color(0x06b6d4);
  const _colMTC        = new THREE.Color(0xf59e0b);
  const _colBurstMid   = new THREE.Color(0xf97316);
  const _colBurstMax   = new THREE.Color(0xff1e00);

  function animateTraffic(dt) {
    if (!trafficParticles || !lastParams) return;
    animClock += dt;
    const sToll = DATA.roads.s_toll;
    const tollOn = !!lastParams.toll_enabled;
    const etcRatio = lastParams.etc_ratio != null ? lastParams.etc_ratio : 0.72;
    const accelInt = lastParams.accel_intensity != null ? lastParams.accel_intensity : 1.0;
    const isNight = (theme === "night");

    // Active flow ratios (so flow sliders visibly scale vehicle density!)
    const g50Frac = Math.max(0.18, Math.min(1.0, lastParams.g50_flow / 5500));
    const jmFrac  = Math.max(0.18, Math.min(1.0, lastParams.jm_flow  / 4800));
    const rmpFrac = Math.max(0.22, Math.min(1.0, lastParams.rmp_flow / 1600));

    for (let i = 0; i < trafficItems.length; i++) {
      const it = trafficItems[i];
      const activeLim = it.trunkKind === 0 ? g50Frac : (it.trunkKind === 1 ? jmFrac : rmpFrac);
      if (it.flowRank > activeLim) {
        _dummy.position.set(0, -500, 0);
        _dummy.scale.set(0.0001, 0.0001, 0.0001);
        _dummy.updateMatrix();
        trafficParticles.setMatrixAt(i, _dummy.matrix);
        continue;
      }

      const pts = it.pts;
      let baseSpd = it.trunkKind === 0 ? (lastParams.g50_speed / 2600)
                  : (it.trunkKind === 1 ? (lastParams.jm_speed / 2400) : (lastParams.rmp_speed / 1350));

      const idxF = it.u * (pts.length - 1);
      const i0 = Math.min(pts.length - 2, Math.floor(idxF));
      const frac = idxF - i0;
      const a = pts[i0], b = pts[i0 + 1];
      const ms = a[4] + frac * (b[4] - a[4]);

      let speedMult = 1.0;
      let burstFactor = 0.0;
      let zoneTag = 0; // 0=cruise, 1=brake, 2=plaza, 3=exit_accel
      const isETC = it.etcRank < etcRatio;

      if (it.trunkKind === 0 && tollOn) {
        const dsDir = it.dirSign * (ms - sToll);
        if (dsDir >= -210 && dsDir < -40) {
          // Upstream braking deceleration zone!
          zoneTag = 1;
          const u = (dsDir + 210) / 170; // 0 -> 1 approaching booth
          const vPlazaFrac = isETC ? 0.36 : 0.14;
          speedMult = 1.0 * (1 - u) + vPlazaFrac * u;
        } else if (dsDir >= -40 && dsDir <= 40) {
          // Toll booth plaza: ETC glides, MTC crawls/stops!
          zoneTag = 2;
          speedMult = isETC ? 0.36 : (0.10 + 0.06 * Math.abs(Math.sin(animClock * 3.0 + i)));
        } else if (dsDir > 40 && dsDir <= 400) {
          // DOWNSTREAM FULL-THROTTLE EXIT ACCELERATION ZONE (COUPLED DIRECTLY TO accel_intensity!)
          zoneTag = 3;
          const u = (dsDir - 40) / 360;
          const vStart = isETC ? 0.38 : 0.16;
          // At accelInt=0.0: sluggish slow crawl recovery; at accelInt=1.5: explosive full-throttle surge!
          const accelPow = Math.max(0.32, 1.55 - 0.78 * accelInt);
          const surgePeak = 1.0 + 0.62 * accelInt;
          const bell = u > 0 ? Math.pow((u / 0.34) * Math.exp(1.0 - u / 0.34), 1.2) : 0.0;
          speedMult = vStart + (surgePeak - vStart) * Math.pow(u, accelPow);
          burstFactor = Math.min(1.8, accelInt * bell * (isETC ? 0.85 : 1.35));
        }
      }

      it.u = (it.u + it.dirSign * baseSpd * speedMult * it.speedScale * dt + 1.0) % 1.0;

      const nf = it.u * (pts.length - 1);
      const k0 = Math.min(pts.length - 2, Math.floor(nf));
      const f = nf - k0;
      const p0 = pts[k0], p1 = pts[k0 + 1];
      const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
      const L = Math.hypot(dx, dy) + 1e-9;
      const nx = -dy / L, ny = dx / L;
      const mhw = p0[3] + f * (p1[3] - p0[3]);

      // Spread laterally across widened toll plaza lanes!
      let off = it.laneOff;
      if (it.trunkKind === 0) {
        const plazaSpread = Math.max(0, mhw - 16.0);
        const halfBase = Math.min(16.0, Math.max(8.5, mhw * 0.42));
        off = Math.sign(it.laneOff) * halfBase + it.laneSpread * (3.5 + plazaSpread * 0.42);
      }

      const lx = p0[0] + f * dx + nx * off;
      const ly = p0[1] + f * dy + ny * off;
      const lz = p0[2] + f * (p1[2] - p0[2]) + (it.isHeavy ? 1.55 : 0.95);

      // Dynamic length elongation & height scaling during full-throttle acceleration!
      let lenScale = (isNight ? 1.45 : 1.0) * (it.isHeavy ? 1.75 : 1.0);
      let hScaleV  = it.isHeavy ? 1.9 : 1.0;
      let wScaleV  = it.isHeavy ? 1.15 : 1.0;
      if (zoneTag === 3 && burstFactor > 0.02) {
        lenScale *= (1.0 + 1.85 * burstFactor);
        wScaleV  *= (1.0 + 0.35 * burstFactor);
      }

      _dummy.position.set(lx, lz, -ly);
      _dummy.rotation.set(0, -Math.atan2(-dy, dx), 0);
      _dummy.scale.set(lenScale, hScaleV, wScaleV);
      _dummy.updateMatrix();
      trafficParticles.setMatrixAt(i, _dummy.matrix);

      // Live zone-reactive vehicle color (Cruise -> Brake Red -> ETC Cyan / MTC Amber -> Blazing Full-Throttle Crimson!)
      if (zoneTag === 1) {
        _colTmp.copy(_colBrake);
      } else if (zoneTag === 2) {
        _colTmp.copy(isETC ? _colETC : _colMTC);
      } else if (zoneTag === 3 && burstFactor > 0.05) {
        const tB = Math.min(1.0, burstFactor / 1.15);
        _colTmp.copy(_colBurstMid).lerp(_colBurstMax, tB);
      } else {
        _colTmp.copy(it.dirSign > 0 ? (isNight ? _colCruiseNgtE : _colCruiseDayE) : (isNight ? _colCruiseNgtW : _colCruiseDayW));
      }
      trafficParticles.setColorAt(i, _colTmp);
    }
    trafficParticles.instanceMatrix.needsUpdate = true;
    trafficParticles.instanceColor.needsUpdate = true;

    // Animate bidirectional full-throttle acoustic burst halos along BOTH toll exits!
    if (accelHaloMesh) {
      const showHalos = tollOn && accelInt > 0.03;
      accelHaloMesh.visible = showHalos;
      if (showHalos) {
        const pulseRate = 0.22 + 0.55 * accelInt;
        for (let i = 0; i < accelHaloData.length; i++) {
          const hd = accelHaloData[i];
          const u = (hd.phase + animClock * pulseRate) % 1.0;
          const ds = 50 + u * 330;
          const bell = Math.pow((u / 0.34) * Math.exp(1.0 - u / 0.34), 1.2);
          const pt = hd.sampleFn(hd.sBase + hd.dirSign * ds, hd.lat);
          const rad = (0.55 + 1.45 * accelInt) * (0.45 + 1.15 * bell);
          _dummy.position.set(pt.x, pt.z, -pt.y);
          _dummy.rotation.set(0, pt.yaw, 0);
          _dummy.scale.set(rad * 1.45, 1.0, rad * 0.95);
          _dummy.updateMatrix();
          accelHaloMesh.setMatrixAt(i, _dummy.matrix);
          _colTmp.copy(_colBurstMid).lerp(_colBurstMax, Math.min(1.0, accelInt * 0.72 * bell));
          accelHaloMesh.setColorAt(i, _colTmp);
        }
        accelHaloMesh.instanceMatrix.needsUpdate = true;
        accelHaloMesh.instanceColor.needsUpdate = true;
        accelHaloMesh.material.opacity = Math.min(0.88, 0.28 + 0.42 * accelInt);
      }
    }
  }

  // ---- Spatial HW 5-Zone Chainage Helper (1:1 match with worker_solver.js) ----
  function projHWS(x, y) {
    const pts = DATA.roads.g50;
    let bestD = 1e18, bestS = 0;
    for (let i = 0; i < pts.length; i++) {
      const dx = x - pts[i][0], dy = y - pts[i][1];
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; bestS = pts[i][4]; }
    }
    return bestS;
  }
  function zoneOfHWS(s) {
    if (s < 340) return "Z0";
    if (s < 1660) return "Z1";
    if (s < 2000) return "Z2";
    if (s < 2660) return "Z3";
    return "Z4";
  }
  function splitLineByHWZone(line) {
    // Splits a polyline into contiguous runs [{ zone, pts }] with shared endpoints so adjacent segments meet cleanly
    const runs = [];
    if (!line || line.length < 2) return runs;
    let curZone = zoneOfHWS(0.5 * (projHWS(line[0][0], line[0][1]) + projHWS(line[1][0], line[1][1])));
    let curPts = [line[0], line[1]];
    for (let i = 1; i < line.length - 1; i++) {
      const sm = 0.5 * (projHWS(line[i][0], line[i][1]) + projHWS(line[i + 1][0], line[i + 1][1]));
      const z = zoneOfHWS(sm);
      if (z === curZone) {
        curPts.push(line[i + 1]);
      } else {
        runs.push({ zone: curZone, pts: curPts });
        curZone = z;
        curPts = [line[i], line[i + 1]];
      }
    }
    runs.push({ zone: curZone, pts: curPts });
    return runs;
  }

  // ---- Build High-Craft Architectural 3D Sound Barriers (Real-Time Segmented Morphing!) ----
  function rebuildBarriers3D(params) {
    while (gBarriers.children.length) {
      const c = gBarriers.children[0];
      gBarriers.remove(c);
      if (c.geometry) c.geometry.dispose();
    }
    const matConc  = new THREE.MeshStandardMaterial({ color: 0xdbe3ec, roughness: 0.72 });
    const matSteel = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.65, roughness: 0.35 });
    const matLouv  = new THREE.MeshStandardMaterial({ color: 0x0f766e, metalness: 0.35, roughness: 0.45 });
    const matGlass = new THREE.MeshPhysicalMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.45, roughness: 0.15, side: THREE.DoubleSide });

    function makeWallStrip(pts3, yBot, yTop, mat, inwardShiftTop = 0.0, inwardSign = 1.0) {
      const pos = [], idx = [];
      for (let i = 0; i < pts3.length; i++) {
        const p = pts3[i];
        const p0 = pts3[Math.max(0, i - 1)], p1 = pts3[Math.min(pts3.length - 1, i + 1)];
        const tx = p1[0] - p0[0], ty = p1[1] - p0[1], L = Math.hypot(tx, ty) + 1e-9;
        const nx = -ty / L, ny = tx / L;
        const sh = -inwardSign * inwardShiftTop;
        pos.push(
          p[0], p[2] + yBot, -p[1],
          p[0] + nx * sh, p[2] + yTop, -(p[1] + ny * sh)
        );
      }
      for (let i = 0; i < pts3.length - 1; i++) {
        const a = i * 2, b = (i + 1) * 2;
        idx.push(a, a+1, b+1, a, b+1, b, a, b+1, a+1, a, b, b+1);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      return mesh;
    }

    function addCraftedBarrier(line, bType, h, inwardSign) {
      // Concrete crash jersey wall base (0 .. 1.0m) always present
      gBarriers.add(makeWallStrip(line, 0.0, Math.min(1.05, h), matConc, 0, inwardSign));
      if (bType === "none" || h <= 1.05) return;

      const hMain = h - 1.05;
      const hLow = hMain * 0.46;
      const hGl  = hMain * 0.38;
      // Lower metallic absorptive louver module
      gBarriers.add(makeWallStrip(line, 1.05, 1.05 + hLow, matLouv, 0, inwardSign));
      // Middle transparent acrylic glazing band!
      gBarriers.add(makeWallStrip(line, 1.05 + hLow, 1.05 + hLow + hGl, matGlass, 0, inwardSign));
      // Upper acoustic cap strip
      gBarriers.add(makeWallStrip(line, 1.05 + hLow + hGl, h, matLouv, 0, inwardSign));

      // Cantilever top arm OR Curved Semi-Enclosed Hood!
      if (bType === "cantilever") {
        gBarriers.add(makeWallStrip(line, h, h + 1.0, matLouv, 2.2, inwardSign));
      } else if (bType === "semi_enclosed") {
        // Multi-segment curved overhanging semi-enclosed acoustic hood!
        const steps = [
          [h, h + 1.4, 0.0, 2.2, matLouv],
          [h + 1.4, h + 2.35, 2.2, 5.2, matGlass],
          [h + 2.35, h + 2.7, 5.2, 7.6, matLouv],
        ];
        for (const st of steps) {
          const pos = [], idx = [];
          for (let i = 0; i < line.length; i++) {
            const p = line[i];
            const p0 = line[Math.max(0, i - 1)], p1 = line[Math.min(line.length - 1, i + 1)];
            const tx = p1[0] - p0[0], ty = p1[1] - p0[1], L = Math.hypot(tx, ty) + 1e-9;
            const nx = -ty / L, ny = tx / L;
            const s0 = -inwardSign * st[2], s1 = -inwardSign * st[3];
            pos.push(
              p[0] + nx * s0, p[2] + st[0], -(p[1] + ny * s0),
              p[0] + nx * s1, p[2] + st[1], -(p[1] + ny * s1)
            );
          }
          for (let i = 0; i < line.length - 1; i++) {
            const a = i * 2, b = (i + 1) * 2;
            idx.push(a, a+1, b+1, a, b+1, b, a, b+1, a+1, a, b, b+1);
          }
          const geo = new THREE.BufferGeometry();
          geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
          geo.setIndex(idx);
          geo.computeVertexNormals();
          gBarriers.add(new THREE.Mesh(geo, st[4]));
        }
      }

      // GPU-instanced H-beam steel posts every vertex (~20 m) along the barrier!
      const pGeo = new THREE.BoxGeometry(0.45, h, 0.45);
      const posts = new THREE.InstancedMesh(pGeo, matSteel, line.length);
      for (let i = 0; i < line.length; i++) {
        _dummy.position.set(line[i][0], line[i][2] + h / 2, -line[i][1]);
        _dummy.rotation.set(0, 0, 0);
        _dummy.scale.set(1, 1, 1);
        _dummy.updateMatrix();
        posts.setMatrixAt(i, _dummy.matrix);
      }
      posts.instanceMatrix.needsUpdate = true;
      gBarriers.add(posts);
    }

    const al = DATA.alignments;
    // Render HW north barrier strictly segment-by-segment (Z0..Z4) so non-impacted zones visibly have ZERO redundant barriers!
    const g50z = params.g50_zones || {
      Z0: { bt: params.g50_barrier_type, bh: params.g50_barrier_h },
      Z1: { bt: params.g50_barrier_type, bh: params.g50_barrier_h },
      Z2: { bt: params.g50_barrier_type, bh: params.g50_barrier_h },
      Z3: { bt: params.g50_barrier_type, bh: params.g50_barrier_h },
      Z4: { bt: params.g50_barrier_type, bh: params.g50_barrier_h },
    };
    const g50Runs = splitLineByHWZone(al.g50_bar);
    for (const run of g50Runs) {
      const cfg = g50z[run.zone] || { bt: "none", bh: 1.0 };
      addCraftedBarrier(run.pts, cfg.bt || "none", cfg.bh != null ? cfg.bh : 1.0, +1.0);
    }
    addCraftedBarrier(al.jm_bar,  params.jm_barrier_type,  params.jm_barrier_h,  -1.0);
    for (const rl of al.rmp_bars) {
      addCraftedBarrier(rl, params.rmp_barrier_type, params.rmp_barrier_h, +1.0);
    }
  }

  // ---- Build GPU-Instanced Multi-Tier 3D Evergreen Forest (0-树木) + 3D Earthen Berm ----
  function pointInRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi)) inside = !inside;
    }
    return inside;
  }

  function distToPolyline2D(x, y, line) {
    let best = 1e9;
    for (let i = 0; i < line.length; i += 2) {
      const d = Math.hypot(x - line[i][0], y - line[i][1]);
      if (d < best) best = d;
    }
    return best;
  }

  function initSoundproofLandscape3D() {
    // Authentic Site Highway & Frontage Road Vegetation (calibrated to real street-view photos!):
    //  - ZERO conical Christmas-tree cedars!
    //  - 68% Multi-lobed Broadleaf Evergreen 香樟 (Camphor, 10.5m canopy top, wide umbrella crown, 1.2m whitewashed base along frontage edge!)
    //  - 14% Sparse Taller Deciduous Broadleaf Accents (transitional olive-ochre canopy matching HW street-view!)
    //  - Continuous Dense 2.5-3.8m Roadside Broadleaf Evergreen Hedge/Shrub Wall along highway edges + understory shrubs!
    let seed = 202604;
    function rand() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }

    treeData = [];
    const g50Berm = DATA.alignments.g50_berm;
    const jmBerm  = DATA.alignments.jm_berm;
    const g50Bar  = DATA.alignments.g50_bar;
    const jmBar   = DATA.alignments.jm_bar;

    for (const t of DATA.trees) {
      const ring = t.outer;
      let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
      for (const p of ring) {
        if (p[0] < minx) minx = p[0]; if (p[0] > maxx) maxx = p[0];
        if (p[1] < miny) miny = p[1]; if (p[1] > maxy) maxy = p[1];
      }
      // Natural jittered sampling every ~9.2 m -> ~3,400 realistic trees & roadside hedges across 27.72 ha!
      const step = 9.2;
      for (let x = minx + 2; x < maxx - 2; x += step) {
        for (let y = miny + 2; y < maxy - 2; y += step) {
          const jx = x + (rand() - 0.5) * 6.2;
          const jy = y + (rand() - 0.5) * 6.2;
          if (!pointInRing(jx, jy, ring)) continue;
          const dHWBerm = distToPolyline2D(jx, jy, g50Berm);
          const dJmBerm  = distToPolyline2D(jx, jy, jmBerm);
          const dBerm = Math.min(dHWBerm, dJmBerm);
          const dRoad = Math.min(distToPolyline2D(jx, jy, g50Bar),  distToPolyline2D(jx, jy, jmBar));
          const bermFactor = dBerm < 14.0 ? Math.max(0.0, 1.0 - (dBerm / 14.0) ** 1.6) : 0.0;
          const bermZone = bermFactor > 0.01 ? (dHWBerm <= dJmBerm ? zoneOfHWS(projHWS(jx, jy)) : "jm") : null;
          const isRoadEdge = dRoad < 18.0;
          const isFrontageSide = dRoad > 42.0 && dRoad < 85.0; // north frontage road side -> whitewashed trunks!
          const tier = rand();
          // Along immediate highway edge: dense continuous broadleaf hedge wall + overarching camphors!
          const kind = (isRoadEdge && tier < 0.45) ? 2 : (tier < 0.72 ? 0 : (tier < 0.86 ? 1 : 2));
          treeData.push({
            x: jx, y: jy, bermFactor, bermZone, isRoadEdge, isFrontageSide,
            kind, // 0=broadleaf 香樟, 1=sparse deciduous broadleaf, 2=dense broadleaf shrub/hedge
            scaleBase: 0.80 + rand() * 0.42,
            rot: rand() * Math.PI * 2,
            lobeDx: (rand() - 0.5) * 2.6,
            lobeDz: (rand() - 0.5) * 2.6,
            rank: rand(),
            shade: rand(),
          });
        }
      }
    }

    const camphors  = treeData.filter(d => d.kind === 0);
    const deciduous = treeData.filter(d => d.kind === 1);
    const hedges    = treeData.filter(d => d.kind === 2);
    const tallTrees = treeData.filter(d => d.kind !== 2);
    const whiteTrees = tallTrees.filter(d => d.isFrontageSide);

    const trunkGeo = new THREE.CylinderGeometry(0.24, 0.38, 1.0, 5);
    trunkGeo.translate(0, 0.5, 0);
    instTrunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x4b3b2f, roughness: 0.94 }), tallTrees.length);

    const wTrunkGeo = new THREE.CylinderGeometry(0.32, 0.40, 1.25, 5);
    wTrunkGeo.translate(0, 0.625, 0);
    instTrunksWhite = new THREE.InstancedMesh(wTrunkGeo, new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.86 }), Math.max(1, whiteTrees.length));

    // Broad, rounded-umbrella 香樟 canopy (2 overlapping organic lobes per tree!)
    const camGeo = new THREE.DodecahedronGeometry(1.0, 1);
    camGeo.scale(1.26, 0.74, 1.24);
    instCamphorMain = new THREE.InstancedMesh(camGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.84 }), camphors.length);
    instCamphorMain.castShadow = true;

    const camSubGeo = new THREE.DodecahedronGeometry(0.78, 1);
    camSubGeo.scale(1.20, 0.78, 1.18);
    instCamphorSub = new THREE.InstancedMesh(camSubGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 }), camphors.length);

    // Sparse slightly taller deciduous broadleaf accent crowns
    const decGeo = new THREE.DodecahedronGeometry(0.95, 1);
    decGeo.scale(1.02, 1.16, 1.02);
    instDeciduous = new THREE.InstancedMesh(decGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88 }), Math.max(1, deciduous.length));
    instDeciduous.castShadow = true;

    // Dense continuous roadside broadleaf evergreen shrub / hedge wall!
    const hedgeGeo = new THREE.DodecahedronGeometry(1.0, 0);
    hedgeGeo.scale(1.42, 0.82, 1.42);
    instHedgeWall = new THREE.InstancedMesh(hedgeGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.90 }), Math.max(1, hedges.length));

    // Authentic Site Highway Botanical Palette (deep olive-camphor greens, warm transitional deciduous, dark roadside hedge)
    const cPalMain = [0x274c23, 0x2f5a27, 0x39682c, 0x2c5224, 0x355f2a].map(c => new THREE.Color(c));
    const cPalSub  = [0x3b6c2e, 0x487d34, 0x356229, 0x528838].map(c => new THREE.Color(c));
    const dPal     = [0x5e6939, 0x6f7445, 0x7d754c, 0x506134].map(c => new THREE.Color(c));
    const hPal     = [0x203e1c, 0x284b22, 0x325728, 0x3b4d28].map(c => new THREE.Color(c));

    camphors.forEach((d, i) => {
      instCamphorMain.setColorAt(i, cPalMain[Math.floor(d.shade * cPalMain.length)]);
      instCamphorSub.setColorAt(i, cPalSub[Math.floor(((d.shade * 7.3) % 1) * cPalSub.length)]);
    });
    deciduous.forEach((d, i) => instDeciduous.setColorAt(i, dPal[Math.floor(d.shade * dPal.length)]));
    hedges.forEach((d, i)    => instHedgeWall.setColorAt(i, hPal[Math.floor(d.shade * hPal.length)]));
    instCamphorMain.instanceColor.needsUpdate = true;
    instCamphorSub.instanceColor.needsUpdate = true;
    instDeciduous.instanceColor.needsUpdate = true;
    instHedgeWall.instanceColor.needsUpdate = true;

    instTrunks.userData      = { list: tallTrees };
    instTrunksWhite.userData = { list: whiteTrees };
    instCamphorMain.userData = { list: camphors };
    instCamphorSub.userData  = { list: camphors };
    instDeciduous.userData   = { list: deciduous };
    instHedgeWall.userData   = { list: hedges };

    gLandscape.add(instTrunks, instTrunksWhite, instCamphorMain, instCamphorSub, instDeciduous, instHedgeWall);
    bermGroup = new THREE.Group();
    gLandscape.add(bermGroup);
  }

  function updateSoundproofLandscape3D(params) {
    const enabled = !!params.greenbelt_enabled;
    gLandscape.visible = enabled;
    if (!enabled) return;

    const bermH = params.berm_h;
    const crestH = params.crest_screen_h;
    const canH = params.canopy_h;
    const dens = params.canopy_density;
    const bmZones = params.berm_zones || { Z0: false, Z1: true, Z2: false, Z3: true, Z4: false, jm: false };
    const treeY0 = (d) => (d.bermZone && bmZones[d.bermZone]) ? (d.bermFactor * bermH) : 0.0;
    // Calibrated strictly to 10.5 m real Site Highway 香樟 canopy top!
    const hScale = canH / 10.5;

    const tall = instTrunks.userData.list;
    for (let i = 0; i < tall.length; i++) {
      const d = tall[i];
      const vis = d.rank <= Math.max(0.10, dens);
      const y0 = treeY0(d);
      const th = vis ? (4.4 * d.scaleBase * hScale) : 0.0001;
      _dummy.position.set(d.x, y0, -d.y);
      _dummy.rotation.set(0, d.rot, 0);
      _dummy.scale.set(vis ? d.scaleBase : 0.0001, th, vis ? d.scaleBase : 0.0001);
      _dummy.updateMatrix();
      instTrunks.setMatrixAt(i, _dummy.matrix);
    }
    instTrunks.instanceMatrix.needsUpdate = true;

    const wTall = instTrunksWhite.userData.list;
    for (let i = 0; i < wTall.length; i++) {
      const d = wTall[i];
      const vis = d.rank <= Math.max(0.10, dens);
      const y0 = treeY0(d);
      _dummy.position.set(d.x, y0, -d.y);
      _dummy.rotation.set(0, d.rot, 0);
      _dummy.scale.set(vis ? d.scaleBase : 0.0001, vis ? 1.0 : 0.0001, vis ? d.scaleBase : 0.0001);
      _dummy.updateMatrix();
      instTrunksWhite.setMatrixAt(i, _dummy.matrix);
    }
    instTrunksWhite.instanceMatrix.needsUpdate = true;

    const camps = instCamphorMain.userData.list;
    for (let i = 0; i < camps.length; i++) {
      const d = camps[i];
      const vis = d.rank <= Math.max(0.10, dens);
      const y0 = treeY0(d);
      // Crown center at ~6.8 m + radius ~3.5 m -> canopy top right at ~10.5 m at hScale=1.0!
      const r = vis ? (4.1 * d.scaleBase * (0.82 + 0.18 * hScale)) : 0.0001;
      _dummy.position.set(d.x, y0 + 6.6 * d.scaleBase * hScale, -d.y);
      _dummy.rotation.set(0, d.rot, 0);
      _dummy.scale.set(r, r * (0.90 + 0.10 * hScale), r);
      _dummy.updateMatrix();
      instCamphorMain.setMatrixAt(i, _dummy.matrix);

      // Secondary upper offset broadleaf lobe for organic mature 香樟 crown silhouette!
      const r2 = vis ? (3.5 * d.scaleBase * (0.82 + 0.18 * hScale)) : 0.0001;
      _dummy.position.set(d.x + d.lobeDx, y0 + 7.6 * d.scaleBase * hScale, -(d.y + d.lobeDz));
      _dummy.rotation.set(0, d.rot + 1.2, 0);
      _dummy.scale.set(r2, r2 * (0.92 + 0.08 * hScale), r2);
      _dummy.updateMatrix();
      instCamphorSub.setMatrixAt(i, _dummy.matrix);
    }
    instCamphorMain.instanceMatrix.needsUpdate = true;
    instCamphorSub.instanceMatrix.needsUpdate = true;

    const decs = instDeciduous.userData.list;
    for (let i = 0; i < decs.length; i++) {
      const d = decs[i];
      const vis = d.rank <= Math.max(0.10, dens);
      const y0 = treeY0(d);
      const r = vis ? (3.4 * d.scaleBase * (0.85 + 0.15 * hScale)) : 0.0001;
      _dummy.position.set(d.x, y0 + 7.8 * d.scaleBase * hScale, -d.y);
      _dummy.rotation.set(0, d.rot, 0);
      _dummy.scale.set(r, r * (0.95 + 0.15 * hScale), r);
      _dummy.updateMatrix();
      instDeciduous.setMatrixAt(i, _dummy.matrix);
    }
    instDeciduous.instanceMatrix.needsUpdate = true;

    const hdgs = instHedgeWall.userData.list;
    for (let i = 0; i < hdgs.length; i++) {
      const d = hdgs[i];
      const vis = d.rank <= Math.max(0.18, dens + 0.15);
      const y0 = treeY0(d);
      // Continuous dense 2.6-3.8 m roadside broadleaf hedge wall (matching HW street-view!)
      const r = vis ? ((d.isRoadEdge ? 3.2 : 2.5) * d.scaleBase) : 0.0001;
      const hy = d.isRoadEdge ? 2.1 : 1.5;
      _dummy.position.set(d.x, y0 + hy * d.scaleBase, -d.y);
      _dummy.rotation.set(0, d.rot, 0);
      _dummy.scale.set(r, r * (d.isRoadEdge ? 0.92 : 0.72), r);
      _dummy.updateMatrix();
      instHedgeWall.setMatrixAt(i, _dummy.matrix);
    }
    instHedgeWall.instanceMatrix.needsUpdate = true;

    // 2. Rebuild 3D Trapezoidal Sculpted Earthen Berm Micro-Terrain + Crest Landscape Screen ONLY on active zones!
    while (bermGroup.children.length) {
      const c = bermGroup.children[0];
      bermGroup.remove(c);
      if (c.geometry) c.geometry.dispose();
    }
    if (bermH > 0.15 || crestH > 0.15) {
      const bermMat = new THREE.MeshStandardMaterial({ color: 0x4d7c0f, roughness: 0.92 });
      const crestMat = new THREE.MeshStandardMaterial({ color: 0x065f46, roughness: 0.65 });
      const activeBermLines = [];
      for (const run of splitLineByHWZone(DATA.alignments.g50_berm)) {
        if (bmZones[run.zone]) activeBermLines.push(run.pts);
      }
      if (bmZones.jm) activeBermLines.push(DATA.alignments.jm_berm);
      for (const line of activeBermLines) {
        if (bermH > 0.15) {
          // Trapezoidal cross section: base half-width 14m, flat crest half-width 3.2m, height = bermH
          const pos = [], idx = [];
          for (let i = 0; i < line.length; i++) {
            const p = line[i];
            const p0 = line[Math.max(0, i - 1)], p1 = line[Math.min(line.length - 1, i + 1)];
            const tx = p1[0] - p0[0], ty = p1[1] - p0[1], L = Math.hypot(tx, ty) + 1e-9;
            const nx = -ty / L, ny = tx / L;
            // 4 points across slope: LeftToe(-14), LeftCrest(-3.2), RightCrest(+3.2), RightToe(+14)
            pos.push(
              p[0] - nx * 14.0, 0.06, -(p[1] - ny * 14.0),
              p[0] - nx * 3.2,  bermH, -(p[1] - ny * 3.2),
              p[0] + nx * 3.2,  bermH, -(p[1] + ny * 3.2),
              p[0] + nx * 14.0, 0.06, -(p[1] + ny * 14.0)
            );
          }
          for (let i = 0; i < line.length - 1; i++) {
            const a = i * 4, b = (i + 1) * 4;
            for (let s = 0; s < 3; s++) {
              idx.push(a+s, a+s+1, b+s+1, a+s, b+s+1, b+s);
            }
          }
          const geo = new THREE.BufferGeometry();
          geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
          geo.setIndex(idx);
          geo.computeVertexNormals();
          const m = new THREE.Mesh(geo, bermMat);
          m.receiveShadow = true;
          m.castShadow = true;
          bermGroup.add(m);
        }
        if (crestH > 0.15) {
          // Vegetated ecological acoustic screen along berm crest!
          const pos = [], idx = [];
          for (let i = 0; i < line.length; i++) {
            const p = line[i];
            pos.push(p[0], bermH, -p[1], p[0], bermH + crestH, -p[1]);
          }
          for (let i = 0; i < line.length - 1; i++) {
            const a = i * 2, b = (i + 1) * 2;
            idx.push(a, a+1, b+1, a, b+1, b, a, b+1, a+1, a, b, b+1);
          }
          const geo = new THREE.BufferGeometry();
          geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
          geo.setIndex(idx);
          geo.computeVertexNormals();
          bermGroup.add(new THREE.Mesh(geo, crestMat));
        }
      }
    }
  }

  // ---- Live Urban-Renewal Height Scaling for Real Existing EX-M1 Front-Row Buildings ----
  function updateExM1Scale3D(scale) {
    const s = scale != null ? scale : 1.0;
    for (let i = 0; i < bldgEntries.length; i++) {
      const ent = bldgEntries[i];
      if (ent.data.cl === "EX-M1") {
        ent.group.visible = (s >= 0.05);
        ent.group.scale.y = Math.max(0.01, s);
      }
    }
  }

  // ---- Horizontal Acoustic Heatmap Overlay Plane ----
  function initHeatmapPlane() {
    heatmapCanvas = document.createElement("canvas");
    heatmapCanvas.width = 256;
    heatmapCanvas.height = 200;
    heatmapCtx = heatmapCanvas.getContext("2d");
    heatmapTex = new THREE.CanvasTexture(heatmapCanvas);
    heatmapTex.minFilter = THREE.LinearFilter;
    heatmapTex.magFilter = THREE.LinearFilter;

    const w = 1280 - (-1320); // 2600 m
    const h = 1160 - (-840);  // 2000 m
    const geo = new THREE.PlaneGeometry(w, h);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: heatmapTex, transparent: true, opacity: 0.68, depthWrite: false, side: THREE.DoubleSide
    });
    heatmapMesh = new THREE.Mesh(geo, mat);
    heatmapMesh.position.set((-1320 + 1280) / 2, 7.5, -((-840 + 1160) / 2));
    gHeatmap.add(heatmapMesh);
  }

  function updateHeatmapTexture(gridData, zSlice, visible) {
    heatmapMesh.visible = visible;
    heatmapMesh.position.y = zSlice;
    if (!gridData || !visible) return;
    const { vals, nx, ny, mode } = gridData;
    const tmp = document.createElement("canvas");
    tmp.width = nx; tmp.height = ny;
    const tctx = tmp.getContext("2d");
    const img = tctx.createImageData(nx, ny);
    for (let j = 0; j < ny; j++) {
      // Canvas row 0 is top -> corresponds to max Y (north), so flip j!
      const srcRow = ny - 1 - j;
      for (let i = 0; i < nx; i++) {
        const v = vals[srcRow * nx + i];
        const p = (j * nx + i) * 4;
        if (mode === "abs") {
          const rgb = noiseToRGB(v);
          img.data[p] = rgb[0]; img.data[p+1] = rgb[1]; img.data[p+2] = rgb[2];
          img.data[p+3] = v < 43 ? 95 : 195;
        } else {
          const rgba = deltaToRGB(v, mode);
          img.data[p] = rgba[0]; img.data[p+1] = rgba[1]; img.data[p+2] = rgba[2]; img.data[p+3] = rgba[3];
        }
      }
    }
    tctx.putImageData(img, 0, 0);
    heatmapCtx.clearRect(0, 0, heatmapCanvas.width, heatmapCanvas.height);
    heatmapCtx.imageSmoothingEnabled = true;
    heatmapCtx.drawImage(tmp, 0, 0, heatmapCanvas.width, heatmapCanvas.height);

    // Subtle crisp contour isolines (every 5 dB for abs mode)
    if (mode === "abs") {
      heatmapCtx.strokeStyle = "rgba(15, 23, 42, 0.28)";
      heatmapCtx.lineWidth = 1;
      const sx = heatmapCanvas.width / (nx - 1), sy = heatmapCanvas.height / (ny - 1);
      for (const lvl of [50, 55, 60, 65, 70]) {
        heatmapCtx.beginPath();
        for (let j = 0; j < ny - 1; j++) {
          const sr = ny - 1 - j;
          for (let i = 0; i < nx - 1; i++) {
            const v00 = vals[sr * nx + i], v10 = vals[sr * nx + i + 1], v01 = vals[(sr - 1) * nx + i];
            if ((v00 < lvl) !== (v10 < lvl)) {
              const x = (i + (lvl - v00) / (v10 - v00)) * sx;
              heatmapCtx.moveTo(x, j * sy); heatmapCtx.lineTo(x, (j + 1) * sy);
            }
            if ((v00 < lvl) !== (v01 < lvl)) {
              const y = (j + (lvl - v00) / (v01 - v00)) * sy;
              heatmapCtx.moveTo(i * sx, y); heatmapCtx.lineTo((i + 1) * sx, y);
            }
          }
        }
        heatmapCtx.stroke();
      }
    }
    heatmapTex.needsUpdate = true;
  }

  // ---- Draggable Live 3D Vertical Cross-Section Plane ----
  function initLiveSectionPlane() {
    sectionCanvas = document.createElement("canvas");
    sectionCanvas.width = 512;
    sectionCanvas.height = 192;
    sectionCtx = sectionCanvas.getContext("2d");
    sectionTex = new THREE.CanvasTexture(sectionCanvas);
    sectionTex.minFilter = THREE.LinearFilter;
    sectionTex.magFilter = THREE.LinearFilter;

    sectionGroup = new THREE.Group();
    sectionGroup.visible = false;
    const mat = new THREE.MeshBasicMaterial({ map: sectionTex, transparent: true, opacity: 0.84, side: THREE.DoubleSide, depthWrite: false });
    sectionMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    sectionGroup.add(sectionMesh);

    const frameGeo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1));
    sectionFrame = new THREE.LineSegments(frameGeo, new THREE.LineBasicMaterial({ color: 0x06b6d4, linewidth: 2 }));
    sectionGroup.add(sectionFrame);
    gSection.add(sectionGroup);
  }

  function updateLiveSection3D(secCfg, secData) {
    if (!secCfg || !secCfg.enabled) {
      sectionGroup.visible = false;
      return;
    }
    sectionGroup.visible = true;
    const p0 = secCfg.p0, p1 = secCfg.p1, zMax = secCfg.zMax;
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
    const len = Math.hypot(dx, dy);
    const mx = 0.5 * (p0[0] + p1[0]), my = 0.5 * (p0[1] + p1[1]);
    sectionGroup.position.set(mx, zMax / 2, -my);
    sectionGroup.rotation.y = -Math.atan2(-dy, dx);
    sectionMesh.scale.set(len, zMax, 1);
    sectionFrame.scale.set(len, zMax, 1);

    if (!secData) return;
    const { vals, nH, nZ } = secData;
    const tmp = document.createElement("canvas");
    tmp.width = nH; tmp.height = nZ;
    const tctx = tmp.getContext("2d");
    const img = tctx.createImageData(nH, nZ);
    for (let k = 0; k < nZ; k++) {
      const sr = nZ - 1 - k; // top row = zMax
      for (let i = 0; i < nH; i++) {
        const rgb = noiseToRGB(vals[sr * nH + i]);
        const p = (k * nH + i) * 4;
        img.data[p] = rgb[0]; img.data[p+1] = rgb[1]; img.data[p+2] = rgb[2]; img.data[p+3] = 215;
      }
    }
    tctx.putImageData(img, 0, 0);
    sectionCtx.clearRect(0, 0, sectionCanvas.width, sectionCanvas.height);
    sectionCtx.drawImage(tmp, 0, 0, sectionCanvas.width, sectionCanvas.height);

    // Paint crisp height grid lines (10m, 20m, 30m, 40m, 50m) & contour levels directly onto slice!
    sectionCtx.strokeStyle = "rgba(255,255,255,0.45)";
    sectionCtx.fillStyle = "rgba(255,255,255,0.92)";
    sectionCtx.font = "bold 11px sans-serif";
    for (let z = 10; z <= 50; z += 10) {
      const y = (1 - z / zMax) * sectionCanvas.height;
      sectionCtx.beginPath(); sectionCtx.moveTo(0, y); sectionCtx.lineTo(sectionCanvas.width, y); sectionCtx.stroke();
      sectionCtx.fillText(`+${z}m`, 8, y - 3);
    }
    // 55 dB & 65 dB isolines
    const sx = sectionCanvas.width / (nH - 1), sy = sectionCanvas.height / (nZ - 1);
    for (const [lvl, col] of [[50, "#e0f2fe"], [55, "#ffffff"], [65, "#fef08a"]]) {
      sectionCtx.strokeStyle = col;
      sectionCtx.lineWidth = 1.6;
      sectionCtx.beginPath();
      for (let k = 0; k < nZ - 1; k++) {
        const sr = nZ - 1 - k;
        for (let i = 0; i < nH - 1; i++) {
          const v00 = vals[sr * nH + i], v10 = vals[sr * nH + i + 1], v01 = vals[(sr - 1) * nH + i];
          if ((v00 < lvl) !== (v10 < lvl)) {
            const x = (i + (lvl - v00) / (v10 - v00)) * sx;
            sectionCtx.moveTo(x, k * sy); sectionCtx.lineTo(x, (k + 1) * sy);
          }
          if ((v00 < lvl) !== (v01 < lvl)) {
            const y = (k + (lvl - v00) / (v01 - v00)) * sy;
            sectionCtx.moveTo(i * sx, y); sectionCtx.lineTo((i + 1) * sx, y);
          }
        }
      }
      sectionCtx.stroke();
    }
    sectionTex.needsUpdate = true;
  }

  // ---- Colorize Every Floor of All 179 Buildings Live! ----
  function updateBuildingColors(bldgFloors) {
    if (bldgFloors) lastBldgFloors = bldgFloors;
    if (!lastBldgFloors) return;
    for (let i = 0; i < bldgEntries.length; i++) {
      const ent = bldgEntries[i];
      const arr = lastBldgFloors[i];
      if (!arr) continue;
      for (let f = 0; f < ent.floorMeshes.length; f++) {
        const m = ent.floorMeshes[f];
        if (facadeMode === "studio_white") {
          m.material.color.setHex(ent.data.tp === 1 ? 0xf8fafc : (ent.data.tp === 2 ? 0x8e98a6 : 0xcbd5e1));
          m.material.emissive.setHex(0x000000);
        } else {
          const lp = arr[Math.min(f, arr.length - 1)];
          const rgb = noiseToRGB(lp);
          m.material.color.setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
          if (theme === "night" && lp > 65.0) {
            m.material.emissive.setRGB(rgb[0] / 620, rgb[1] / 620, rgb[2] / 620);
          } else {
            m.material.emissive.setHex(0x000000);
          }
        }
      }
    }
  }

  function updateSelectionHalo() {
    while (gSelection.children.length) gSelection.remove(gSelection.children[0]);
    if (selectedBldgIdx < 0 || !bldgEntries[selectedBldgIdx]) return;
    const ent = bldgEntries[selectedBldgIdx];
    const zb = ent.data.pod ? (lastParams ? lastParams.podium_h : 6.0) : ent.data.zb;
    const h = ent.curFloors * ent.data.fh + 0.6;
    const geo = new THREE.EdgesGeometry(makeExtrudedPolygon(ent.data.fp, null, h));
    highlightWire = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x06b6d4, linewidth: 2 }));
    highlightWire.position.y = zb;
    gSelection.add(highlightWire);
  }

  function placeProbeMarker(lx, ly, z) {
    if (!probeMarker) {
      const grp = new THREE.Group();
      const sph = new THREE.Mesh(new THREE.SphereGeometry(4.2, 16, 16), new THREE.MeshBasicMaterial({ color: 0x06b6d4 }));
      const ring = new THREE.Mesh(new THREE.RingGeometry(6.0, 9.0, 24), new THREE.MeshBasicMaterial({ color: 0x06b6d4, side: THREE.DoubleSide }));
      ring.rotation.x = -Math.PI / 2;
      grp.add(sph, ring);
      probeMarker = grp;
      rootWorld.add(probeMarker);
    }
    probeMarker.visible = true;
    probeMarker.position.set(lx, z, -ly);
  }

  // ---- Dual Theme Switch (Architectural Studio Daylight <-> Night Acoustic Analysis) ----
  function applyTheme(t) {
    theme = t;
    if (t === "daylight") {
      scene.background = new THREE.Color(0xeaf0f6);
      scene.fog = new THREE.FogExp2(0xeaf0f6, 0.000075);
      hemiLight.intensity = 0.88;
      hemiLight.color.setHex(0xffffff);
      hemiLight.groundColor.setHex(0xcbd5e1);
      sunLight.intensity = 1.08;
      sunLight.color.setHex(0xfffaf0);
      if (groundPlaneMesh) groundPlaneMesh.material.color.setHex(0xe2e8f0);
      if (heatmapMesh) heatmapMesh.material.opacity = 0.50;
    } else {
      scene.background = new THREE.Color(0x09101f);
      scene.fog = new THREE.FogExp2(0x09101f, 0.00010);
      hemiLight.intensity = 0.44;
      hemiLight.color.setHex(0x64748b);
      hemiLight.groundColor.setHex(0x0f172a);
      sunLight.intensity = 0.52;
      sunLight.color.setHex(0x93c5fd);
      if (groundPlaneMesh) groundPlaneMesh.material.color.setHex(0x111a2e);
      if (heatmapMesh) heatmapMesh.material.opacity = 0.78;
    }
    updateBuildingColors(null);
  }

  // ---- Camera Presets ----
  function setCameraView(preset) {
    camAnim = null;
    const views = {
      overview:  { pos: [-720, 520, 1080],  tgt: [-20, 20, -40] },
      g50_toll:  { pos: [260, 195, 670],    tgt: [75, 14, 210] },
      jiamin_e2: { pos: [1420, 290, 160],   tgt: [660, 18, -220] },
      sunken_w2: { pos: [-490, 140, 540],   tgt: [-619, 10, 365] },
      top_plan:  { pos: [0, 2050, 120],     tgt: [0, 0, -80] },
      se_ramp:   { pos: [1480, 385, 440],   tgt: [1065, 16, -25] },
    };
    const v = views[preset] || views.overview;
    camera.position.set(v.pos[0], v.pos[1], v.pos[2]);
    controls.target.set(v.tgt[0], v.tgt[1], v.tgt[2]);
    controls.update();
  }

  function handlePointerClick(ev) {
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(mouse, camera);

    // First test buildings
    const bHits = raycaster.intersectObjects(gBuildings.children, true);
    if (bHits.length > 0) {
      const h = bHits[0];
      const ud = h.object.userData;
      if (ud && ud.kind === "building") {
        selectedBldgIdx = ud.bldgIdx;
        updateSelectionHalo();
        const lx = h.point.x, ly = -h.point.z, lz = h.point.y / zScale;
        placeProbeMarker(lx, ly, lz);
        if (onPickCallback) onPickCallback({ kind: "building", bldgIdx: ud.bldgIdx, floor: ud.floor || 1, x: lx, y: ly, z: lz });
        return;
      }
    }
    // Otherwise test podiums / sunken / ground
    const otherHits = raycaster.intersectObjects([gPodiums, groundPlaneMesh], true);
    if (otherHits.length > 0) {
      const h = otherHits[0];
      const lx = h.point.x, ly = -h.point.z, lz = Math.max(1.5, h.point.y / zScale + 1.5);
      placeProbeMarker(lx, ly, lz);
      const ud = h.object.userData || {};
      if (onPickCallback) onPickCallback({ kind: ud.kind || "ground", id: ud.id || null, name: ud.name || "场地测点", x: lx, y: ly, z: lz });
    }
  }

  let pointerDownPos = [0, 0];
  let lastFrameTime = performance.now();

  function animate() {
    requestAnimationFrame(animate);
    const now = performance.now();
    const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
    lastFrameTime = now;
    if (camAnim) {
      camAnim.t = Math.min(1, camAnim.t + dt / camAnim.dur);
      const e = 1 - Math.pow(1 - camAnim.t, 3);
      camera.position.lerpVectors(camAnim.p0, camAnim.p1, e);
      controls.target.lerpVectors(camAnim.t0, camAnim.t1, e);
      if (camAnim.t >= 1) camAnim = null;
    }
    animateTraffic(dt);
    controls.update();
    renderer.render(scene, camera);
  }

  return {
    init(container, siteData, initParams, pickCb) {
      DATA = siteData;
      lastParams = initParams;
      onPickCallback = pickCb;

      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      renderer.setSize(container.clientWidth, container.clientHeight);
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.06;
      container.appendChild(renderer.domElement);

      scene = new THREE.Scene();
      camera = new THREE.PerspectiveCamera(44, container.clientWidth / container.clientHeight, 4, 9000);
      controls = new THREE.OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.maxPolarAngle = Math.PI * 0.485;
      controls.minDistance = 45;
      controls.maxDistance = 3800;
      controls.addEventListener("start", () => { camAnim = null; });

      hemiLight = new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 0.88);
      scene.add(hemiLight);
      sunLight = new THREE.DirectionalLight(0xfffaf0, 1.05);
      sunLight.position.set(800, 1300, 950);
      sunLight.castShadow = true;
      sunLight.shadow.mapSize.width = 2048;
      sunLight.shadow.mapSize.height = 2048;
      sunLight.shadow.camera.left = -1500; sunLight.shadow.camera.right = 1500;
      sunLight.shadow.camera.top = 1400;   sunLight.shadow.camera.bottom = -1400;
      sunLight.shadow.camera.near = 200;   sunLight.shadow.camera.far = 3600;
      sunLight.shadow.bias = -0.0005;
      scene.add(sunLight);
      fillLight = new THREE.DirectionalLight(0xdbeafe, 0.35);
      fillLight.position.set(-900, 500, -700);
      scene.add(fillLight);

      rootWorld = new THREE.Group();
      scene.add(rootWorld);

      gPodiums   = new THREE.Group(); rootWorld.add(gPodiums);
      gBuildings = new THREE.Group(); rootWorld.add(gBuildings);
      gRoads     = new THREE.Group(); rootWorld.add(gRoads);
      gBarriers  = new THREE.Group(); rootWorld.add(gBarriers);
      gLandscape = new THREE.Group(); rootWorld.add(gLandscape);
      gV1Barrier = new THREE.Group(); rootWorld.add(gV1Barrier);
      gHeatmap   = new THREE.Group(); rootWorld.add(gHeatmap);
      gSection   = new THREE.Group(); rootWorld.add(gSection);
      gTraffic   = new THREE.Group(); rootWorld.add(gTraffic);
      gSelection = new THREE.Group(); rootWorld.add(gSelection);

      buildBaseEnvironment();
      buildPodiums(initParams.podium_h);
      buildAllBuildings(initParams.podium_h, null);
      buildRoadsAndBridges();
      rebuildBarriers3D(initParams);
      initSoundproofLandscape3D();
      updateSoundproofLandscape3D(initParams);
      updateExM1Scale3D(initParams.ex_m1_scale);
      initHeatmapPlane();
      initLiveSectionPlane();
      applyTheme("daylight");
      setCameraView("overview");

      renderer.domElement.addEventListener("pointerdown", e => { pointerDownPos = [e.clientX, e.clientY]; });
      renderer.domElement.addEventListener("pointerup", e => {
        if (Math.hypot(e.clientX - pointerDownPos[0], e.clientY - pointerDownPos[1]) < 5) handlePointerClick(e);
      });
      window.addEventListener("resize", () => {
        camera.aspect = container.clientWidth / Math.max(1, container.clientHeight);
        camera.updateProjectionMatrix();
        renderer.setSize(container.clientWidth, container.clientHeight);
      });

      animate();
    },
    setZScale(s) {
      zScale = s;
      rootWorld.scale.set(1, s, 1);
    },
    setTheme(t) { applyTheme(t); },
    setFacadeMode(m) { facadeMode = m; updateBuildingColors(null); },
    setCameraView,
    syncParams3D(params, floorsOverride, prevPodiumH) {
      lastParams = params;
      rebuildBarriers3D(params);
      updateSoundproofLandscape3D(params);
      const floorsSig = JSON.stringify(floorsOverride || {});
      if (prevPodiumH !== params.podium_h) {
        buildPodiums(params.podium_h);
        buildAllBuildings(params.podium_h, floorsOverride);
        lastFloorsSig = floorsSig;
        updateExM1Scale3D(params.ex_m1_scale);
        updateBuildingColors(null);
      } else if (floorsSig !== lastFloorsSig) {
        buildAllBuildings(params.podium_h, floorsOverride);
        lastFloorsSig = floorsSig;
        updateExM1Scale3D(params.ex_m1_scale);
        updateBuildingColors(null);
      } else {
        updateExM1Scale3D(params.ex_m1_scale);
      }
    },
    rebuildAllBuildings(podH, floorsOverride) {
      lastFloorsSig = JSON.stringify(floorsOverride || {});
      buildAllBuildings(podH, floorsOverride);
      updateExM1Scale3D(lastParams ? lastParams.ex_m1_scale : 1.0);
      updateBuildingColors(null);
    },
    updateSingleBuildingHeight,
    updateBuildingColors,
    updateHeatmapTexture,
    updateLiveSection3D,
    selectBuilding(bIdx, flyCamera = false) {
      selectedBldgIdx = bIdx;
      updateSelectionHalo();
      if (bIdx >= 0 && bldgEntries[bIdx]) {
        const ent = bldgEntries[bIdx];
        const b = ent.data;
        const zb = b.pod ? (lastParams ? lastParams.podium_h : 6.0) : b.zb;
        const midY = (zb + ent.curFloors * b.fh * 0.55) * zScale;
        const tgt = new THREE.Vector3(b.c[0], midY, -b.c[1]);
        if (flyCamera) {
          const destPos = new THREE.Vector3(b.c[0] + 150, midY + 135, -b.c[1] + 220);
          camAnim = {
            t: 0, dur: 0.48,
            p0: camera.position.clone(), p1: destPos,
            t0: controls.target.clone(), t1: tgt,
          };
        } else {
          camAnim = null;
          controls.target.copy(tgt);
          controls.update();
        }
      }
    },
    getSelectedBldgIdx() { return selectedBldgIdx; },
    getCameraState() { return { pos: camera.position.toArray(), tgt: controls.target.toArray(), zScale }; },
  };
})();
