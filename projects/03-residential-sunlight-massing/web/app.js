/* Interactive 3D Shanghai Land Parcel Massing & Compliance Simulator Controller */
(function () {
  'use strict';

  const Solar = window.SolarEngine;
  const Comp = window.ComplianceEngine;
  const DxfIO = window.DxfIO;
  const Massing = window.MassingEngine;

  // =========================================================================
  // 1. State Initialization
  // =========================================================================
  const BUNDLE = window.__INITIAL_BUNDLE__;
  if (!BUNDLE) {
    document.body.innerHTML = '<div style="padding:40px;font-family:sans-serif;">未检测到内嵌地块数据，请先运行 <code>python run_audit.py</code> 生成完整离线模拟器。</div>';
    return;
  }

  let baseSite = JSON.parse(JSON.stringify(BUNDLE.site));
  let state = {
    site: JSON.parse(JSON.stringify(BUNDLE.site)),
    vertical: JSON.parse(JSON.stringify(BUNDLE.vertical)),
    region: JSON.parse(JSON.stringify(BUNDLE.region)),
    sunCfg: JSON.parse(JSON.stringify(BUNDLE.sunlight_cfg)),
    activeSchemeId: 'baseline',
    selectedBldId: BUNDLE.site.buildings[0].id,
    sunHour: 12.0,
    playingSun: false,
    dragMode: false,
    layers: {
      ceiling: true,
      heatmap: true,
      shadows: true,
      setback: true,
      roadplane: false,
      labels: true,
    },
    highlightBlds: new Set(),
    snapshots: [], // user-saved + preset schemes
    audit: null,
    southEdgeShift: 0.0,
    massingSchemes: [],
    activeMassingId: null,
    scanRows: [],
  };

  // Seed preset schemes (Baseline + A/B/C from Python optimizer)
  state.snapshots = [
    {
      id: 'baseline',
      code: '现状13F基线',
      name: '现状 CAD 方案（13F基线）',
      vertical: JSON.parse(JSON.stringify(BUNDLE.vertical)),
      building_mods: {},
      kpis: BUNDLE.baseline_audit.kpis,
      counts: BUNDLE.baseline_audit.counts,
    },
    ...(BUNDLE.schemes || []).map(s => ({
      id: s.id,
      code: s.code + (s.id === 'scheme_a' ? ' 保量' : s.id === 'scheme_b' ? ' 舒适控高' : ' 首层架空'),
      name: s.name,
      vertical: JSON.parse(JSON.stringify(s.vertical)),
      building_mods: JSON.parse(JSON.stringify(s.building_mods)),
      kpis: s.kpis,
      counts: s.counts,
    })),
  ];

  // =========================================================================
  // 2. Three.js 3D Scene Setup
  // =========================================================================
  const host = document.getElementById('canvas-host');
  const labelLayer = document.getElementById('label-layer');
  const tooltipEl = document.getElementById('win-tooltip');

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xeef3f8);
  scene.fog = new THREE.Fog(0xeef3f8, 380, 950);

  const camera = new THREE.PerspectiveCamera(42, host.clientWidth / host.clientHeight, 0.5, 2000);
  camera.position.set(135, 130, 165);

  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(host.clientWidth, host.clientHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.localClippingEnabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  host.appendChild(renderer.domElement);

  const controls = new THREE.OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI / 2 - 0.02;
  controls.minDistance = 30;
  controls.maxDistance = 650;
  controls.target.set(0, 18, 0);

  // Lighting
  const hemiLight = new THREE.HemisphereLight(0xf8fbff, 0x94a3b8, 0.65);
  scene.add(hemiLight);

  const dirLight = new THREE.DirectionalLight(0xfff8eb, 1.15);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.width = 2048;
  dirLight.shadow.mapSize.height = 2048;
  dirLight.shadow.camera.near = 10;
  dirLight.shadow.camera.far = 600;
  const dCam = 180;
  dirLight.shadow.camera.left = -dCam;
  dirLight.shadow.camera.right = dCam;
  dirLight.shadow.camera.top = dCam;
  dirLight.shadow.camera.bottom = -dCam;
  dirLight.shadow.bias = -0.0005;
  scene.add(dirLight);
  scene.add(dirLight.target);

  // Scene Groups
  const siteGroup = new THREE.Group();
  const bldGroup = new THREE.Group();
  const heatmapGroup = new THREE.Group();
  const ceilingGroup = new THREE.Group();
  const setbackGroup = new THREE.Group();
  const roadPlaneGroup = new THREE.Group();
  const sunArcGroup = new THREE.Group();
  const obsGroup = new THREE.Group();
  const spacingGroup = new THREE.Group();

  scene.add(siteGroup, bldGroup, heatmapGroup, ceilingGroup, setbackGroup, roadPlaneGroup, sunArcGroup, obsGroup, spacingGroup);

  // Sun sphere indicator
  const sunSphere = new THREE.Mesh(
    new THREE.SphereGeometry(4.2, 20, 20),
    new THREE.MeshBasicMaterial({ color: 0xf59e0b })
  );
  scene.add(sunSphere);

  // Coordinate helper: CAD ENU (x=East, y=North, z=AbsElev) -> Three.js (x=East, y=Up, z=-North)
  function to3D(xCad, yCad, zAbs) {
    return new THREE.Vector3(xCad - state.site.origin[0], zAbs, -(yCad - state.site.origin[1]));
  }

  function makeExtrudedPolyMesh(pts2d, zBottom, height, material, addEdges) {
    if (!pts2d || pts2d.length < 3 || height <= 0.01) return null;
    const ox = state.site.origin[0], oy = state.site.origin[1];
    const shape = new THREE.Shape();
    shape.moveTo(pts2d[0][0] - ox, pts2d[0][1] - oy);
    for (let i = 1; i < pts2d.length; i++) {
      shape.lineTo(pts2d[i][0] - ox, pts2d[i][1] - oy);
    }
    shape.closePath();
    const geom = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments: 1 });
    const mesh = new THREE.Mesh(geom, material);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = zBottom;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (addEdges) {
      const edgeLine = new THREE.LineSegments(
        new THREE.EdgesGeometry(geom, 20),
        new THREE.LineBasicMaterial({ color: 0x1e293b, transparent: true, opacity: 0.35 })
      );
      mesh.add(edgeLine);
    }
    return mesh;
  }

  function clearGroup(grp) {
    while (grp.children.length > 0) {
      const ch = grp.children[0];
      grp.remove(ch);
      if (ch.geometry) ch.geometry.dispose();
      if (ch.material) {
        if (Array.isArray(ch.material)) ch.material.forEach(m => m.dispose());
        else ch.material.dispose();
      }
    }
  }

  // =========================================================================
  // 3. Static Site, Roads, Ceiling Plane, Setbacks & Sun Arc Builders
  // =========================================================================
  let boundaryLabelAnchors = [];

  function rebuildSiteBase() {
    clearGroup(siteGroup);
    clearGroup(setbackGroup);
    clearGroup(roadPlaneGroup);
    clearGroup(sunArcGroup);
    boundaryLabelAnchors = [];

    const zGround = state.vertical.ground_abs_m;
    const zOutdoor = state.vertical.ground_abs_m + state.vertical.site_fill_m;

    // Wide terrain base plane at zGround
    const groundGeo = new THREE.PlaneGeometry(760, 760);
    const groundMat = new THREE.MeshStandardMaterial({ color: 0xe6ecf2, roughness: 0.95, metalness: 0.0 });
    const groundMesh = new THREE.Mesh(groundGeo, groundMat);
    groundMesh.rotation.x = -Math.PI / 2;
    groundMesh.position.y = zGround - 0.15;
    groundMesh.receiveShadow = true;
    siteGroup.add(groundMesh);

    const grid = new THREE.GridHelper(500, 50, 0xcbd5e1, 0xdce4ee);
    grid.position.y = zGround - 0.12;
    siteGroup.add(grid);

    // Elevation vertical ruler pole on east corner (+0m, +4m, +24m, +48m)
    const poleX = 95, poleZ = -65;
    const poleGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(poleX, 0, poleZ),
      new THREE.Vector3(poleX, Math.max(55, state.vertical.abs_height_limit_m + 6), poleZ),
    ]);
    siteGroup.add(new THREE.Line(poleGeo, new THREE.LineBasicMaterial({ color: 0x475569 })));
    [0, zGround, zOutdoor + 24, state.vertical.abs_height_limit_m].forEach((zh, idx) => {
      const tick = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(poleX - 3, zh, poleZ),
          new THREE.Vector3(poleX + 3, zh, poleZ),
        ]),
        new THREE.LineBasicMaterial({ color: idx === 3 ? 0xdc2626 : 0x334155 })
      );
      siteGroup.add(tick);
    });

    // Parcel plinth (from zGround to zOutdoor)
    const plinthH = Math.max(0.25, zOutdoor - zGround + 0.15);
    const parcelMesh = makeExtrudedPolyMesh(
      state.site.parcel_polygon,
      zGround - 0.10,
      plinthH,
      new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.9 }),
      false
    );
    if (parcelMesh) {
      parcelMesh.castShadow = false;
      parcelMesh.receiveShadow = true;
      siteGroup.add(parcelMesh);
    }

    // Parcel boundary glowing indigo outline
    const pPts = state.site.parcel_polygon.map(p => to3D(p[0], p[1], zOutdoor + 0.12));
    pPts.push(pPts[0].clone());
    siteGroup.add(new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(pPts),
      new THREE.LineBasicMaterial({ color: 0x4f46e5, linewidth: 2 })
    ));

    // When south boundary has been shifted, draw original parcel reference + shift arrow + moved SE road ribbon
    const dySouth = state.southEdgeShift || 0;
    if (Math.abs(dySouth) > 0.01 && baseSite && baseSite.parcel_polygon && baseSite.parcel_polygon.length >= 3) {
      const origPts = baseSite.parcel_polygon.map(p => to3D(p[0], p[1], zOutdoor + 0.18));
      origPts.push(origPts[0].clone());
      const origLn = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(origPts),
        new THREE.LineDashedMaterial({ color: 0x0284c7, dashSize: 3.5, gapSize: 2.0 })
      );
      origLn.computeLineDistances();
      siteGroup.add(origLn);

      const axDeg = (baseSite.buildings && baseSite.buildings[0]) ? baseSite.buildings[0].axis_angle_deg : 29.394;
      const th = axDeg * Math.PI / 180;
      const ux = Math.cos(th), uy = Math.sin(th);
      const vx = -Math.sin(th), vy = Math.cos(th);
      const ox = baseSite.origin[0], oy = baseSite.origin[1];
      const toLocal = p => [(p[0] - ox) * ux + (p[1] - oy) * uy, (p[0] - ox) * vx + (p[1] - oy) * vy];
      const toWorld = lp => [ox + lp[0] * ux + lp[1] * vx, oy + lp[0] * uy + lp[1] * vy];

      const origLocal = baseSite.parcel_polygon.map(toLocal);
      const minY = Math.min(...origLocal.map(p => p[1]));
      const curLocal = state.site.parcel_polygon.map(toLocal);
      const curMinY = Math.min(...curLocal.map(p => p[1]));
      const curSouthV = curLocal.filter(p => Math.abs(p[1] - curMinY) < 0.25);
      const midLX = curSouthV.length >= 2
        ? 0.5 * (Math.min(...curSouthV.map(p => p[0])) + Math.max(...curSouthV.map(p => p[0])))
        : 0;
      const pOrigW = toWorld([midLX, minY]);
      const pShiftW = toWorld([midLX, curMinY]);
      const aStart = to3D(pOrigW[0], pOrigW[1], zOutdoor + 0.85);
      const aEnd = to3D(pShiftW[0], pShiftW[1], zOutdoor + 0.85);
      const aVec = aEnd.clone().sub(aStart);
      const aLen = aVec.length();
      if (aLen > 0.2) {
        siteGroup.add(new THREE.ArrowHelper(
          aVec.clone().normalize(), aStart, aLen, 0x0284c7,
          Math.min(5.0, aLen * 0.45), Math.min(3.5, aLen * 0.30)
        ));
        boundaryLabelAnchors.push({
          pos: aStart.clone().lerp(aEnd, 0.5).add(new THREE.Vector3(0, 1.8, 0)),
          html: `南边界 ${dySouth > 0 ? '北缩 +' : '南扩 '}${dySouth.toFixed(1)}m`,
          cls: 'tag-3d dim',
        });
      }

      // Highlight shifted SE 10m road ribbon & dual redlines
      const seRoadMoved = (state.site.roads || []).find(r => r.road_side === 'SE');
      if (seRoadMoved && seRoadMoved.redline_pts && seRoadMoved.redline_pts.length >= 2) {
        const ra = seRoadMoved.redline_pts[0], rb = seRoadMoved.redline_pts[seRoadMoved.redline_pts.length - 1];
        const W = seRoadMoved.width_m || 10.0;
        const ra2 = [ra[0] - vx * W, ra[1] - vy * W];
        const rb2 = [rb[0] - vx * W, rb[1] - vy * W];
        const q0 = to3D(ra[0], ra[1], zGround + 0.14);
        const q1 = to3D(rb[0], rb[1], zGround + 0.14);
        const q2 = to3D(rb2[0], rb2[1], zGround + 0.14);
        const q3 = to3D(ra2[0], ra2[1], zGround + 0.14);
        const roadGeo = new THREE.BufferGeometry();
        roadGeo.setAttribute('position', new THREE.Float32BufferAttribute([
          q0.x, q0.y, q0.z, q1.x, q1.y, q1.z, q2.x, q2.y, q2.z,
          q0.x, q0.y, q0.z, q2.x, q2.y, q2.z, q3.x, q3.y, q3.z,
        ], 3));
        roadGeo.computeVertexNormals();
        siteGroup.add(new THREE.Mesh(
          roadGeo,
          new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.14, side: THREE.DoubleSide, depthWrite: false })
        ));
        siteGroup.add(new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([q0, q1]),
          new THREE.LineBasicMaterial({ color: 0xe11d48 })
        ));
        siteGroup.add(new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([q3, q2]),
          new THREE.LineBasicMaterial({ color: 0xe11d48 })
        ));
      }
    }

    // Green patches (internal residential 1-LH)
    for (const g of (state.site.green_patches || [])) {
      const gm = makeExtrudedPolyMesh(
        g.polygon, zOutdoor + 0.02, 0.12,
        new THREE.MeshStandardMaterial({ color: 0x86efac, roughness: 0.9 }), false
      );
      if (gm) { gm.castShadow = false; siteGroup.add(gm); }
    }

    // External public greenbelt parcels (e.g. 0-绿地 on north boundary, Clause 33(3) & 54)
    for (const eg of (state.site.external_green_patches || [])) {
      const egMesh = makeExtrudedPolyMesh(
        eg.polygon, zGround - 0.06, Math.max(0.22, zOutdoor - zGround + 0.16),
        new THREE.MeshStandardMaterial({ color: 0x34d399, roughness: 0.88, transparent: true, opacity: 0.82 }), false
      );
      if (egMesh) { egMesh.castShadow = false; egMesh.receiveShadow = true; siteGroup.add(egMesh); }
      const egPts = eg.polygon.map(p => to3D(p[0], p[1], zOutdoor + 0.20));
      egPts.push(egPts[0].clone());
      const egLn = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(egPts),
        new THREE.LineDashedMaterial({ color: 0x047857, dashSize: 3.0, gapSize: 1.8 })
      );
      egLn.computeLineDistances();
      siteGroup.add(egLn);
      if (eg.centroid) {
        boundaryLabelAnchors.push({
          pos: to3D(eg.centroid[0], eg.centroid[1], zOutdoor + 2.6),
          html: `🌿 ${eg.name || '北侧公共绿地'} ${Math.round(eg.area_m2 || 0)}m² · 退界≥15m`,
          cls: 'tag-3d green',
        });
      }
    }

    // Fire lane outline
    if (state.site.fire_lane_polygon && state.site.fire_lane_polygon.length >= 3) {
      const fPts = state.site.fire_lane_polygon.map(p => to3D(p[0], p[1], zOutdoor + 0.14));
      fPts.push(fPts[0].clone());
      siteGroup.add(new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(fPts),
        new THREE.LineBasicMaterial({ color: 0xd97706, transparent: true, opacity: 0.7 })
      ));
    }

    // Roads (redlines + centerlines)
    const roadAlpha = Math.abs(state.southEdgeShift || 0) > 0.01 ? 0.35 : 1.0;
    for (const rline of (state.site.road_redlines_raw || [])) {
      const pts = rline.map(p => to3D(p[0], p[1], zGround + 0.08));
      siteGroup.add(new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: 0xe11d48, transparent: roadAlpha < 1, opacity: roadAlpha })
      ));
    }
    for (const cline of (state.site.road_centerlines_raw || [])) {
      const pts = cline.map(p => to3D(p[0], p[1], zGround + 0.08));
      const ln = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineDashedMaterial({ color: 0x64748b, dashSize: 4, gapSize: 3 })
      );
      ln.computeLineDistances();
      siteGroup.add(ln);
    }

    // Intersection chord (Clause 37)
    if (state.site.intersection_chord) {
      const [c0, c1] = state.site.intersection_chord;
      setbackGroup.add(new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([to3D(c0[0], c0[1], zOutdoor + 0.35), to3D(c1[0], c1[1], zOutdoor + 0.35)]),
        new THREE.LineBasicMaterial({ color: 0xbe123c })
      ));
    }

    // Approximate inset setback guide lines (-12m orange, -15m red) along straight edges of parcel
    const pPoly = state.site.parcel_polygon;
    const isInside = state.region.zone === 'inside_puxi_inner_ring';
    const sbDists = [
      { d: 12.0, col: 0xf97316 },
      { d: isInside ? 12.0 : 15.0, col: 0xef4444 },
    ];
    for (const sb of sbDists) {
      for (let i = 0; i < pPoly.length; i++) {
        const a = pPoly[i], b = pPoly[(i + 1) % pPoly.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 15.0) continue;
        // Inward normal for CCW polygon is (-dy, dx)/L
        const inx = -(b[1] - a[1]) / len, iny = (b[0] - a[0]) / len;
        const p1 = to3D(a[0] + inx * sb.d, a[1] + iny * sb.d, zOutdoor + 0.25);
        const p2 = to3D(b[0] + inx * sb.d, b[1] + iny * sb.d, zOutdoor + 0.25);
        const ln = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([p1, p2]),
          new THREE.LineDashedMaterial({ color: sb.col, dashSize: 2.5, gapSize: 2.0 })
        );
        ln.computeLineDistances();
        setbackGroup.add(ln);
      }
    }

    // Clause 49 Road-Facing 1:1.5 (56.3 deg) Control Sightline Plane along SE 10m Road
    const seRoad = (state.site.roads || []).find(r => r.road_side === 'SE');
    if (seRoad && seRoad.redline_pts.length >= 2) {
      const a = seRoad.redline_pts[0], b = seRoad.redline_pts[seRoad.redline_pts.length - 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      // Direction toward parcel (NW): rotate road vector CCW or check centroid
      const dx = (b[0] - a[0]) / len, dy = (b[1] - a[1]) / len;
      let nx = -dy, ny = dx;
      const midx = (a[0] + b[0]) / 2, midy = (a[1] + b[1]) / 2;
      if ((state.site.origin[0] - midx) * nx + (state.site.origin[1] - midy) * ny < 0) { nx = -nx; ny = -ny; }
      const W = seRoad.width_m;
      // Plane starts at opposite curb (-W along n) at zOutdoor, rises at 1.5:1 for 36m horiz -> 54m high
      const run = 36.0;
      const rise = run * 1.5;
      const p00 = to3D(a[0] - nx * W, a[1] - ny * W, zOutdoor);
      const p10 = to3D(b[0] - nx * W, b[1] - ny * W, zOutdoor);
      const p11 = to3D(b[0] + nx * (run - W), b[1] + ny * (run - W), zOutdoor + rise);
      const p01 = to3D(a[0] + nx * (run - W), a[1] + ny * (run - W), zOutdoor + rise);
      const planeGeo = new THREE.BufferGeometry();
      planeGeo.setAttribute('position', new THREE.Float32BufferAttribute([
        p00.x, p00.y, p00.z, p10.x, p10.y, p10.z, p11.x, p11.y, p11.z,
        p00.x, p00.y, p00.z, p11.x, p11.y, p11.z, p01.x, p01.y, p01.z,
      ], 3));
      planeGeo.computeVertexNormals();
      roadPlaneGroup.add(new THREE.Mesh(
        planeGeo,
        new THREE.MeshBasicMaterial({ color: 0x0ea5e9, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false })
      ));
      roadPlaneGroup.add(new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([p00, p10, p11, p01, p00]),
        new THREE.LineBasicMaterial({ color: 0x0284c7, transparent: true, opacity: 0.7 })
      ));
    }

    // Winter Solstice Solar Path Arc
    const arcPts = [];
    const radius = 190;
    for (let h = 8.0; h <= 16.01; h += 0.25) {
      const sv = Solar.sunVectorTST(h, state.region.lat, state.sunCfg.declination_deg);
      if (sv.sz > 0) {
        arcPts.push(new THREE.Vector3(sv.sx * radius, zOutdoor + sv.sz * radius, -sv.sy * radius));
      }
    }
    if (arcPts.length >= 2) {
      const arcLn = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(arcPts),
        new THREE.LineDashedMaterial({ color: 0xf59e0b, dashSize: 4, gapSize: 3, transparent: true, opacity: 0.7 })
      );
      arcLn.computeLineDistances();
      sunArcGroup.add(arcLn);
    }

    // North Arrow on Ground
    const na = new THREE.ArrowHelper(new THREE.Vector3(0, 0, -1), new THREE.Vector3(88, zOutdoor + 0.4, -40), 22, 0x0f172a, 6, 4);
    siteGroup.add(na);
  }

  let ceilingLabelAnchors = [];

  function makeThreeClipPlanes(plane) {
    // 3D equation: y = z_center + gx * x - gy * z
    // Keep BELOW:  gx * x - y - gy * z + z_center >= 0
    // Keep ABOVE: -gx * x + y + gy * z - z_center >= 0
    const len = Math.hypot(plane.gx, 1.0, plane.gy);
    const clipBelow = new THREE.Plane(new THREE.Vector3(plane.gx / len, -1.0 / len, -plane.gy / len), plane.z_center / len);
    const clipAbove = new THREE.Plane(new THREE.Vector3(-plane.gx / len, 1.0 / len, plane.gy / len), -plane.z_center / len);
    return { clipBelow, clipAbove };
  }

  function rebuildCeilingPlane() {
    clearGroup(ceilingGroup);
    ceilingLabelAnchors = [];
    const plane = Solar.getCeilingPlane(state.vertical, state.site.parcel_polygon, state.site.origin);
    const ox = state.site.origin[0], oy = state.site.origin[1];
    const pts = state.site.parcel_polygon;

    // 1) Translucent tilted red ceiling polygon over exact parcel footprint
    const shape = new THREE.Shape();
    shape.moveTo(pts[0][0] - ox, pts[0][1] - oy);
    for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0] - ox, pts[i][1] - oy);
    shape.closePath();

    const sGeo = new THREE.ShapeGeometry(shape);
    const posAttr = sGeo.attributes.position;
    // Transform local shape (lx, ly, 0) -> world 3D (lx, evalCeilingZ(ox+lx, oy+ly), -ly)
    for (let i = 0; i < posAttr.count; i++) {
      const lx = posAttr.getX(i), ly = posAttr.getY(i);
      const zElev = Solar.evalCeilingZ(ox + lx, oy + ly, plane);
      posAttr.setXYZ(i, lx, zElev, -ly);
    }
    sGeo.computeVertexNormals();
    ceilingGroup.add(new THREE.Mesh(
      sGeo,
      new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false })
    ));

    // Parcel border on tilted plane
    const borderPts = pts.map(p => to3D(p[0], p[1], Solar.evalCeilingZ(p[0], p[1], plane)));
    borderPts.push(borderPts[0].clone());
    const bLn = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(borderPts),
      new THREE.LineDashedMaterial({ color: 0xdc2626, dashSize: 3.5, gapSize: 2.0 })
    );
    bLn.computeLineDistances();
    ceilingGroup.add(bLn);

    // 2) Extended tilted wireframe grid (200m x 200m)
    const half = 105, step = 15;
    const gridPos = [];
    for (let u = -half; u <= half; u += step) {
      gridPos.push(u, Solar.evalCeilingZ(ox + u, oy - half, plane), half);
      gridPos.push(u, Solar.evalCeilingZ(ox + u, oy + half, plane), -half);
      gridPos.push(-half, Solar.evalCeilingZ(ox - half, oy + u, plane), -u);
      gridPos.push(half, Solar.evalCeilingZ(ox + half, oy + u, plane), -u);
    }
    const gGeo = new THREE.BufferGeometry();
    gGeo.setAttribute('position', new THREE.Float32BufferAttribute(gridPos, 3));
    ceilingGroup.add(new THREE.LineSegments(
      gGeo,
      new THREE.LineBasicMaterial({ color: 0xf87171, transparent: true, opacity: 0.24 })
    ));

    // 3) If sloped: draw bold 2m elevation contour lines & Airport Direction Arrow!
    if (plane.enabled) {
      const azRad = plane.rise_azimuth_deg * Math.PI / 180;
      const ux = Math.sin(azRad), uy = Math.cos(azRad); // rise direction
      const tx = -uy, ty = ux; // perpendicular contour direction
      const slope = 1.0 / Math.max(1.0, plane.slope_ratio);
      const minC = Math.ceil(plane.parcel_min_z / 2) * 2;
      const maxC = Math.floor(plane.parcel_max_z / 2) * 2;
      for (let zc = minC; zc <= maxC; zc += 2) {
        const sPos = (zc - plane.z_center) / slope;
        const cxC = ox + ux * sPos, cyC = oy + uy * sPos;
        const pA = to3D(cxC - tx * 95, cyC - ty * 95, zc + 0.08);
        const pB = to3D(cxC + tx * 95, cyC + ty * 95, zc + 0.08);
        const is48 = Math.abs(zc - state.vertical.abs_height_limit_m) < 0.1;
        ceilingGroup.add(new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([pA, pB]),
          new THREE.LineBasicMaterial({ color: is48 ? 0x991b1b : 0xef4444, transparent: true, opacity: is48 ? 0.95 : 0.55 })
        ));
        ceilingLabelAnchors.push({
          pos: to3D(cxC + tx * 72, cyC + ty * 72, zc + 0.6),
          html: `净空 ${zc.toFixed(0)}m`,
          cls: 'tag-3d dim fail',
        });
      }

      // Down-slope arrow pointing toward Airport (opposite of rise_azimuth!)
      const downDir3D = new THREE.Vector3(-ux, 0, uy).normalize();
      const arrowStartCadX = ox - ux * 35 + tx * 62;
      const arrowStartCadY = oy - uy * 35 + ty * 62;
      const zArr = Solar.evalCeilingZ(arrowStartCadX, arrowStartCadY, plane) + 1.5;
      const arrowOrigin = to3D(arrowStartCadX, arrowStartCadY, zArr);
      ceilingGroup.add(new THREE.ArrowHelper(downDir3D, arrowOrigin, 34, 0xdc2626, 8, 5));
      ceilingLabelAnchors.push({
        pos: arrowOrigin.clone().addScaledVector(downDir3D, 38),
        html: `✈ 机场跑道方向 (净空走低 1:${Math.round(plane.slope_ratio)})`,
        cls: 'tag-3d alert',
      });
    }
  }

  // =========================================================================
  // 4. Buildings, Heatmap Window Tiles, Obstacles & 3D Labels
  // =========================================================================
  let buildingHitMeshes = [];
  let windowHitMeshes = [];
  let labelAnchors = [];

  function sunColorHex(minCont) {
    if (minCont < (state.sunCfg.required_continuous_min || 60)) return 0xef4444;
    if (minCont < 90) return 0xf59e0b;
    if (minCont < 150) return 0x4ade80;
    return 0x15803d;
  }

  function rebuildBuildingsAndHeatmap() {
    clearGroup(bldGroup);
    clearGroup(heatmapGroup);
    clearGroup(obsGroup);
    clearGroup(spacingGroup);
    buildingHitMeshes = [];
    windowHitMeshes = [];
    labelAnchors = [];

    const audit = state.audit;
    const hMap = {};
    (audit.height_details || []).forEach(h => { hMap[h.id] = h; });
    const sMap = {};
    (audit.sunlight.buildings || []).forEach(s => { sMap[s.id] = s; });

    const zOutdoor = state.vertical.ground_abs_m + state.vertical.site_fill_m;
    const ceilingPlane = audit.ceiling_plane || Solar.getCeilingPlane(state.vertical, state.site.parcel_polygon, state.site.origin);
    const { clipBelow, clipAbove } = makeThreeClipPlanes(ceilingPlane);

    for (const b of state.site.buildings) {
      const vp = Solar.mergeVertical(state.vertical, b.vertical_override);
      const hi = hMap[b.id];
      const si = sMap[b.id];
      const fp = Solar.transformBuildingFootprint(b);
      const isSel = b.id === state.selectedBldId;
      const isHi = state.highlightBlds.has(b.id);
      const overLim = hi.height_margin_m < -1e-4;

      // Ground plinth (outdoor -> indoor)
      const baseColor = overLim ? 0xfee2e2 : (isSel ? 0xdbeafe : (isHi ? 0xfef3c7 : 0xf1f5f9));
      const bodyMat = new THREE.MeshStandardMaterial({
        color: baseColor,
        roughness: 0.72,
        metalness: 0.05,
        emissive: isSel ? 0x1d4ed8 : (isHi ? 0xd97706 : 0x000000),
        emissiveIntensity: isSel ? 0.14 : (isHi ? 0.18 : 0.0),
        clippingPlanes: [clipBelow],
      });
      const overBodyMat = new THREE.MeshStandardMaterial({
        color: 0xef4444,
        roughness: 0.35,
        emissive: 0x991b1b,
        emissiveIntensity: 0.42,
        clippingPlanes: [clipAbove],
      });

      const firstH = vp.is_stilt_ground ? vp.stilt_height_m : vp.first_floor_height_m;
      const resBodyBottom = vp.is_stilt_ground
        ? (zOutdoor + vp.indoor_outdoor_diff_m + firstH)
        : zOutdoor;
      const bodyTop = hi.parapet_top_abs_m;

      // If stilt ground floor, draw recessed dark core + columns for unmistakable architectural read!
      if (vp.is_stilt_ground) {
        const corePoly = Solar.buildRooftopBoxFootprint(b, 0.28);
        const coreMesh = makeExtrudedPolyMesh(
          corePoly, zOutdoor, vp.indoor_outdoor_diff_m + firstH,
          new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.85 }), true
        );
        if (coreMesh) { coreMesh.userData = { bldId: b.id }; bldGroup.add(coreMesh); }

        const colMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.6 });
        const colGeo = new THREE.BoxGeometry(0.65, firstH + vp.indoor_outdoor_diff_m, 0.65);
        for (const pt of fp) {
          const cm = new THREE.Mesh(colGeo, colMat);
          const v3 = to3D(pt[0], pt[1], zOutdoor + (firstH + vp.indoor_outdoor_diff_m) / 2);
          cm.position.copy(v3);
          cm.castShadow = true;
          bldGroup.add(cm);
        }
      }

      // Main building mass sliced cleanly by the exact 3D sloped aviation clipping plane!
      if (bodyTop > resBodyBottom + 0.05) {
        const mainMesh = makeExtrudedPolyMesh(fp, resBodyBottom, bodyTop - resBodyBottom, bodyMat, true);
        if (mainMesh) {
          mainMesh.userData = { bldId: b.id };
          bldGroup.add(mainMesh);
          buildingHitMeshes.push(mainMesh);
        }
        if (bodyTop > hi.local_limit_min_m + 0.01) {
          const overMesh = makeExtrudedPolyMesh(fp, resBodyBottom, bodyTop - resBodyBottom, overBodyMat, false);
          if (overMesh) {
            overMesh.userData = { bldId: b.id };
            bldGroup.add(overMesh);
          }
        }
      }

      // Horizontal floor slab bands for architectural scale
      for (let fl = 1; fl <= b.floors; fl++) {
        const zFl = zOutdoor + vp.indoor_outdoor_diff_m + (fl === 1 ? firstH : firstH + (fl - 1) * vp.standard_floor_height_m);
        const fPts = fp.map(p => to3D(p[0], p[1], zFl));
        fPts.push(fPts[0].clone());
        bldGroup.add(new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(fPts),
          new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.25 })
        ));
      }

      // Rooftop machine room / staircase box (also hardware-sliced at exact sloped plane!)
      if (vp.rooftop_room_height_m > vp.parapet_height_m + 0.05) {
        const rtPoly = Solar.buildRooftopBoxFootprint(b, vp.rooftop_room_area_ratio);
        const rtH = hi.max_abs_elev_m - hi.parapet_top_abs_m;
        const rtMatBelow = new THREE.MeshStandardMaterial({
          color: 0x64748b, roughness: 0.65, clippingPlanes: [clipBelow],
        });
        const rtMesh = makeExtrudedPolyMesh(rtPoly, hi.parapet_top_abs_m, rtH, rtMatBelow, true);
        if (rtMesh) {
          rtMesh.userData = { bldId: b.id };
          bldGroup.add(rtMesh);
          buildingHitMeshes.push(rtMesh);
        }
        if (overLim) {
          const rtOver = makeExtrudedPolyMesh(rtPoly, hi.parapet_top_abs_m, rtH, overBodyMat, false);
          if (rtOver) { rtOver.userData = { bldId: b.id }; bldGroup.add(rtOver); }
        }
      }

      // South facade 3D window heatmap tiles
      if (si && si.floor_details) {
        for (const flObj of si.floor_details) {
          for (const w of flObj.windows) {
            const colHex = sunColorHex(w.max_continuous_min);
            const tileH = Math.min(1.65, vp.standard_floor_height_m * 0.58);
            const hw = (w.width_m || 1.8) * 0.48;
            const tx = w.tangent[0], ty = w.tangent[1];
            const nx = w.normal[0], ny = w.normal[1];
            const mx = w.mid[0] + nx * 0.12, my = w.mid[1] + ny * 0.12;
            const z0 = w.sill_abs_z, z1 = w.sill_abs_z + tileH;

            const p0 = to3D(mx - tx * hw, my - ty * hw, z0);
            const p1 = to3D(mx + tx * hw, my + ty * hw, z0);
            const p2 = to3D(mx + tx * hw, my + ty * hw, z1);
            const p3 = to3D(mx - tx * hw, my - ty * hw, z1);

            const qGeo = new THREE.BufferGeometry();
            qGeo.setAttribute('position', new THREE.Float32BufferAttribute([
              p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z,
              p0.x, p0.y, p0.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z,
            ], 3));
            qGeo.computeVertexNormals();
            const qMesh = new THREE.Mesh(
              qGeo,
              new THREE.MeshBasicMaterial({ color: colHex, side: THREE.DoubleSide })
            );
            qMesh.userData = {
              isWindow: true,
              bldName: b.name,
              floor: flObj.floor,
              win: w,
            };
            heatmapGroup.add(qMesh);
            windowHitMeshes.push(qMesh);
          }
        }
      }

      // Floating 3D label anchor above roof
      const [cx, cy] = Solar.transformedCentroid(b);
      const alertText = overLim ? `穿净空+${(-hi.height_margin_m).toFixed(2)}m` : (!si.pass ? `日照不足(${si.min_continuous_min}m)` : '');
      const limTag = ceilingPlane.enabled ? `/限${hi.local_limit_abs_m.toFixed(1)}m` : '';
      labelAnchors.push({
        pos: to3D(cx, cy, hi.max_abs_elev_m + 3.0),
        html: `${b.name} ${b.floors}F · ${hi.max_abs_elev_m.toFixed(1)}m${limTag}${alertText ? ' ⚠' + alertText : ''}`,
        cls: (overLim || !si.pass) ? 'tag-3d alert' : 'tag-3d',
      });
    }

    // External simulated obstacles
    for (const obs of (state.site.external_obstacles || [])) {
      const om = makeExtrudedPolyMesh(
        obs.footprint, obs.base_abs_m, obs.height_m,
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.85, transparent: true, opacity: 0.78 }), true
      );
      if (om) obsGroup.add(om);
    }

    // Pairwise spacing dimension lines on ground
    for (const sp of (audit.spacing_pairs || [])) {
      if (sp.p1 && sp.p2 && (sp.relation === '南北平行' || sp.relation === '东西山墙')) {
        const a = to3D(sp.p1[0], sp.p1[1], zOutdoor + 0.45);
        const b = to3D(sp.p2[0], sp.p2[1], zOutdoor + 0.45);
        spacingGroup.add(new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([a, b]),
          new THREE.LineBasicMaterial({ color: sp.status === 'FAIL' ? 0xdc2626 : 0x0f766e })
        ));
        labelAnchors.push({
          pos: new THREE.Vector3((a.x + b.x) / 2, zOutdoor + 1.0, (a.z + b.z) / 2),
          html: `${sp.distance_m.toFixed(1)}m`,
          cls: sp.status === 'FAIL' ? 'tag-3d dim fail' : 'tag-3d dim',
        });
      }
    }

    applyLayerVisibility();
  }

  function applyLayerVisibility() {
    ceilingGroup.visible = state.layers.ceiling;
    heatmapGroup.visible = state.layers.heatmap;
    dirLight.castShadow = state.layers.shadows;
    setbackGroup.visible = state.layers.setback;
    roadPlaneGroup.visible = state.layers.roadplane;
    spacingGroup.visible = state.layers.labels;
    labelLayer.style.display = state.layers.labels ? 'block' : 'none';
    document.getElementById('sun-legend').style.display = state.layers.heatmap ? 'block' : 'none';
  }

  function updateSunLighting() {
    const sv = Solar.sunVectorTST(state.sunHour, state.region.lat, state.sunCfg.declination_deg);
    const zOutdoor = state.vertical.ground_abs_m + state.vertical.site_fill_m;
    const dist = 220;
    const sunPos = new THREE.Vector3(sv.sx * dist, zOutdoor + Math.max(4, sv.sz * dist), -sv.sy * dist);
    dirLight.position.copy(sunPos);
    dirLight.target.position.set(0, zOutdoor, 0);
    dirLight.intensity = sv.sz > 0.05 ? 1.15 : 0.15;

    const arcR = 190;
    sunSphere.position.set(sv.sx * arcR, zOutdoor + sv.sz * arcR, -sv.sy * arcR);
    sunSphere.visible = sv.sz > 0;

    document.getElementById('sun-time-txt').textContent = `冬至 ${Solar.formatHM(state.sunHour)}`;
    const azDir = sv.azFromSouthDeg < -0.1 ? `南偏东 ${Math.abs(sv.azFromSouthDeg).toFixed(1)}°`
      : (sv.azFromSouthDeg > 0.1 ? `南偏西 ${sv.azFromSouthDeg.toFixed(1)}°` : '正南 0.0°');
    document.getElementById('sun-angle-txt').textContent = `高度角 ${sv.altDeg.toFixed(1)}° · ${azDir}`;
  }

  function updateFloatingLabels() {
    if (!state.layers.labels) return;
    const w = host.clientWidth, h = host.clientHeight;
    const allAnchors = labelAnchors.concat(boundaryLabelAnchors, state.layers.ceiling ? ceilingLabelAnchors : []);
    let html = '';
    for (const a of allAnchors) {
      const p = a.pos.clone().project(camera);
      if (p.z > 1) continue;
      const x = (p.x * 0.5 + 0.5) * w;
      const y = (-p.y * 0.5 + 0.5) * h;
      if (x < -80 || x > w + 80 || y < -40 || y > h + 40) continue;
      html += `<div class="${a.cls}" style="left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;">${a.html}</div>`;
    }
    labelLayer.innerHTML = html;
  }

  // =========================================================================
  // 5. Core Recalculation & UI Sync
  // =========================================================================
  let refineTimer = null;

  function recompute(fastStep) {
    const step = fastStep || parseInt(document.getElementById('ctrl-step-min').value, 10) || 1;
    const sun = Solar.computeSunlightAnalysis(state.site, state.vertical, state.region, state.sunCfg, step);
    state.audit = Comp.runComplianceAudit(state.site, state.vertical, state.region, state.sunCfg, sun);
    rebuildCeilingPlane();
    rebuildBuildingsAndHeatmap();
    renderDashboard();
    renderVerticalUI();
    renderSouthBoundaryUI();
    renderSelectedBuildingUI();
    renderEffectiveTimeBand();
  }

  function scheduleRefine() {
    if (refineTimer) clearTimeout(refineTimer);
    refineTimer = setTimeout(() => {
      const targetStep = parseInt(document.getElementById('ctrl-step-min').value, 10) || 1;
      recompute(targetStep);
    }, 260);
  }

  function renderEffectiveTimeBand() {
    const br = state.audit && state.audit.sunlight.buildings[0];
    if (!br) return;
    const leftPct = ((br.effective_start_h - 8.0) / 8.0) * 100;
    const widthPct = ((br.effective_end_h - br.effective_start_h) / 8.0) * 100;
    const band = document.getElementById('eff-band');
    band.style.left = `${leftPct}%`;
    band.style.width = `${widthPct}%`;
  }

  function saveCurrentSnapshot() {
    const idx = state.snapshots.length - 3;
    const id = 'custom_' + Date.now();
    const mods = {};
    state.site.buildings.forEach(b => {
      mods[b.id] = { floors: b.floors, dx_local: b.dx_local, dy_local: b.dy_local, drot_deg: b.drot_deg, vertical_override: b.vertical_override ? JSON.parse(JSON.stringify(b.vertical_override)) : null };
    });
    const dy = state.southEdgeShift || 0;
    const shiftSuffix = Math.abs(dy) > 0.05 ? `(南${dy > 0 ? '+' : ''}${dy.toFixed(1)}m)` : '';
    state.snapshots.push({
      id,
      code: `快照#${idx}${shiftSuffix}`,
      name: `用户方案快照 #${idx}${shiftSuffix ? ' ' + shiftSuffix : ''}`,
      south_edge_shift_m: dy,
      vertical: JSON.parse(JSON.stringify(state.vertical)),
      building_mods: mods,
      custom_buildings: JSON.parse(JSON.stringify(state.site.buildings)),
      kpis: JSON.parse(JSON.stringify(state.audit.kpis)),
      counts: JSON.parse(JSON.stringify(state.audit.counts)),
    });
    state.activeSchemeId = id;
    renderSchemeBar();
    renderCompareTable();
    showToast('已保存当前方案快照至对比栏');
  }

  function renderSchemeBar() {
    const bar = document.getElementById('scheme-bar');
    bar.innerHTML = state.snapshots.map(s =>
      `<button class="scheme-pill ${s.id === state.activeSchemeId ? 'active' : ''}" data-sid="${s.id}">${s.code}</button>`
    ).join('') + `<button class="scheme-pill" id="btn-save-snap">+ 快照</button>`;

    bar.querySelectorAll('[data-sid]').forEach(btn => {
      btn.addEventListener('click', () => loadSnapshot(btn.dataset.sid));
    });
    document.getElementById('btn-save-snap').addEventListener('click', saveCurrentSnapshot);
  }

  function loadSnapshot(sid) {
    const snap = state.snapshots.find(s => s.id === sid);
    if (!snap) return;
    state.activeSchemeId = sid;
    state.activeMassingId = null;
    state.southEdgeShift = snap.south_edge_shift_m || 0;
    state.vertical = JSON.parse(JSON.stringify(snap.vertical));
    state.site = Massing ? Massing.shiftSiteSouthBoundary(baseSite, state.southEdgeShift) : JSON.parse(JSON.stringify(baseSite));
    if (snap.custom_buildings && snap.custom_buildings.length) {
      state.site.buildings = JSON.parse(JSON.stringify(snap.custom_buildings));
    } else {
      for (const b of state.site.buildings) {
        const m = snap.building_mods && snap.building_mods[b.id];
        if (!m) continue;
        if (m.floors !== undefined) b.floors = m.floors;
        if (m.dx_local !== undefined) b.dx_local = m.dx_local;
        if (m.dy_local !== undefined) b.dy_local = m.dy_local;
        if (m.drot_deg !== undefined) b.drot_deg = m.drot_deg;
        if (m.vertical_override !== undefined) b.vertical_override = m.vertical_override ? JSON.parse(JSON.stringify(m.vertical_override)) : null;
      }
    }
    if (!state.site.buildings.some(b => b.id === state.selectedBldId) && state.site.buildings.length) {
      state.selectedBldId = state.site.buildings[0].id;
    }
    state.highlightBlds.clear();
    syncSlidersFromState();
    rebuildSiteBase();
    recompute(1);
    updateSunLighting();
    renderSchemeBar();
    renderMassingCards();
    showToast(`已切换至：${snap.name}`);
  }

  function syncSlidersFromState() {
    const v = state.vertical;
    document.getElementById('ctrl-limit-mode').value = v.limit_mode;
    document.getElementById('ctrl-ground').value = v.ground_abs_m;
    document.getElementById('ctrl-fill').value = v.site_fill_m;
    document.getElementById('ctrl-limit').value = v.abs_height_limit_m;
    document.getElementById('ctrl-slope-on').checked = !!v.aviation_slope_enabled;
    const rVal = v.aviation_slope_ratio || 20;
    document.getElementById('ctrl-slope-r').value = rVal;
    document.getElementById('ctrl-slope-preset').value = ['7', '20', '40', '50'].includes(String(Math.round(rVal))) ? String(Math.round(rVal)) : 'custom';
    document.getElementById('ctrl-slope-az').value = v.aviation_rise_azimuth_deg !== undefined ? v.aviation_rise_azimuth_deg : 218.8;
    document.getElementById('ctrl-slope-anchor').value = v.aviation_ref_anchor || 'parcel_center';
    document.getElementById('ctrl-io').value = v.indoor_outdoor_diff_m;
    document.getElementById('ctrl-stdh').value = v.standard_floor_height_m;
    document.getElementById('ctrl-firsth').value = v.first_floor_height_m;
    document.getElementById('ctrl-stilt').checked = !!v.is_stilt_ground;
    document.getElementById('ctrl-stilth').value = v.stilt_height_m;
    document.getElementById('ctrl-parapet').value = v.parapet_height_m;
    document.getElementById('ctrl-rt-h').value = v.rooftop_room_height_m;
    document.getElementById('ctrl-rt-r').value = (v.rooftop_room_area_ratio * 100).toFixed(1);
    document.getElementById('ctrl-zone').value = state.region.zone;
    document.getElementById('ctrl-far-lim').value = state.region.custom_far_limit;
    document.getElementById('ctrl-den-lim').value = Math.round(state.region.custom_density_limit * 100);
    document.getElementById('val-far-lim').textContent = state.region.custom_far_limit.toFixed(2);
    document.getElementById('val-den-lim').textContent = Math.round(state.region.custom_density_limit * 100) + '%';
    const exclBalEl = document.getElementById('ctrl-excl-balcony');
    if (exclBalEl) exclBalEl.checked = state.region.exclude_non_far_balcony !== false;
    const latSel = document.getElementById('ctrl-lat');
    const latStr = state.region.lat.toFixed(4);
    if ([...latSel.options].some(o => o.value === latStr)) latSel.value = latStr;
  }

  function compassDirCN(deg) {
    const dirs = ['正北', '东北', '正东', '东南', '正南', '西南', '正西', '西北'];
    return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
  }

  function renderVerticalUI() {
    const v = state.vertical;
    const cp = state.audit.ceiling_plane || Solar.getCeilingPlane(v, state.site.parcel_polygon, state.site.origin);
    document.getElementById('val-ground').textContent = v.ground_abs_m.toFixed(2) + ' m';
    document.getElementById('val-fill').textContent = '+' + v.site_fill_m.toFixed(2) + ' m';
    document.getElementById('val-limit').textContent = v.abs_height_limit_m.toFixed(2) + ' m';
    const rVal = v.aviation_slope_ratio || 20;
    document.getElementById('val-slope-r').textContent = `1 : ${Math.round(rVal)} (${(100 / rVal).toFixed(1)}%)`;
    const az = v.aviation_rise_azimuth_deg !== undefined ? v.aviation_rise_azimuth_deg : 218.8;
    document.getElementById('val-slope-az').textContent = `${az.toFixed(1)}° (${compassDirCN(az)}升)`;
    const rangeBox = document.getElementById('slope-range-readout');
    const slopeBody = document.getElementById('slope-controls-body');
    const olsBadge = document.getElementById('cad-ols-badge');
    const ols = state.site.aviation_ols;
    if (ols && ols.detected) {
      olsBadge.style.display = 'block';
      olsBadge.innerHTML =
        `<strong>✅ CAD 实测 [${ols.layer_name}]</strong><br>` +
        `<strong>${ols.zone_label}</strong><br>` +
        `距跑道南端 ${Math.round(ols.dist_to_runway_thr_min_m)}~${Math.round(ols.dist_to_runway_thr_max_m)}m (&lt;4000m) · ` +
        `距1:7过渡面 ${Math.round(ols.dist_to_transitional_m)}m · 距48m锥形弧 ${Math.round(ols.dist_to_conical_48_m)}m`;
      document.getElementById('top-subtitle').textContent =
        `${state.region.lon.toFixed(2)}°E, ${state.region.lat.toFixed(2)}°N · 现状地面+${v.ground_abs_m.toFixed(1)}m / CAD实测：${ols.zone_label}`;
    } else {
      olsBadge.style.display = 'none';
    }
    slopeBody.style.display = cp.enabled ? 'block' : 'none';
    if (cp.enabled) {
      rangeBox.style.display = 'block';
      rangeBox.textContent = `模拟斜坡范围：${cp.parcel_min_z.toFixed(2)}m (${compassDirCN(az + 180)}低) → ${cp.parcel_max_z.toFixed(2)}m (${compassDirCN(az)}高)`;
    } else {
      rangeBox.style.display = 'none';
    }
    document.getElementById('val-io').textContent = v.indoor_outdoor_diff_m.toFixed(2) + ' m';
    document.getElementById('val-stdh').textContent = v.standard_floor_height_m.toFixed(2) + ' m';
    document.getElementById('val-firsth').textContent = v.first_floor_height_m.toFixed(2) + ' m';
    document.getElementById('val-stilth').textContent = v.stilt_height_m.toFixed(2) + ' m';
    document.getElementById('val-parapet').textContent = v.parapet_height_m.toFixed(2) + ' m';
    document.getElementById('val-rt-h').textContent = v.rooftop_room_height_m.toFixed(2) + ' m';
    const rtPct = v.rooftop_room_area_ratio * 100;
    const rtEl = document.getElementById('val-rt-r');
    rtEl.textContent = rtPct.toFixed(1) + '%' + (rtPct > 12.5 ? ' (超1/8!)' : '');
    rtEl.className = 'field-val ' + (rtPct > 12.5 ? 'danger' : 'ok');

    // Render stacked height budget bar for the MOST CONSTRAINED building under sloped or flat ceiling
    const critical = state.audit.height_details.reduce((a, b) => a.height_margin_m < b.height_margin_m ? a : b);
    const scaleMax = Math.max(54, v.abs_height_limit_m + 6, critical.max_abs_elev_m + 2);
    const segs = [
      { label: '地面', val: v.ground_abs_m + v.site_fill_m, col: '#94a3b8' },
      { label: '主体层高', val: critical.roof_slab_rel_m, col: '#3b82f6' },
      { label: '女儿墙', val: v.parapet_height_m, col: '#f59e0b' },
      { label: '屋顶机房', val: Math.max(0, v.rooftop_room_height_m - v.parapet_height_m), col: critical.height_margin_m < 0 ? '#dc2626' : '#8b5cf6' },
    ];
    const limPos = critical.local_limit_abs_m / scaleMax * 100;
    document.getElementById('h-budget-bar').innerHTML =
      segs.map(s => `<div class="h-seg" style="width:${(s.val / scaleMax * 100).toFixed(2)}%;background:${s.col};" title="${s.label}: ${s.val.toFixed(2)}m"></div>`).join('')
      + `<div class="h-limit-marker" style="left:${Math.min(99, limPos).toFixed(2)}%;" title="${critical.name}局部限高 ${critical.local_limit_abs_m.toFixed(2)}m"></div>`;
    document.getElementById('h-budget-legend').innerHTML =
      segs.map(s => `<span><i class="h-dot" style="background:${s.col};"></i>${s.label} ${s.val.toFixed(1)}m</span>`).join('')
      + `<span style="color:${critical.height_margin_m < 0 ? '#dc2626' : '#15803d'};font-weight:700;">最不利${critical.name} 顶${critical.max_abs_elev_m.toFixed(2)}m/限${critical.local_limit_abs_m.toFixed(2)}m (${critical.height_margin_m >= 0 ? '余' : '超'}${Math.abs(critical.height_margin_m).toFixed(2)}m)</span>`;
  }

  function renderSelectedBuildingUI() {
    const grid = document.getElementById('bld-grid');
    const hMap = {}, sMap = {};
    state.audit.height_details.forEach(h => hMap[h.id] = h);
    state.audit.sunlight.buildings.forEach(s => sMap[s.id] = s);

    grid.innerHTML = state.site.buildings.map(b => {
      const hi = hMap[b.id], si = sMap[b.id];
      const bad = hi.height_margin_m < 0 || !si.pass;
      return `<button class="bld-chip ${b.id === state.selectedBldId ? 'selected' : ''}" data-bid="${b.id}">
        <div class="b-name"><span>${b.name}</span><span style="color:${bad ? '#dc2626' : '#15803d'};">${b.floors}F</span></div>
        <div class="b-meta">顶${hi.max_abs_elev_m.toFixed(1)}m · 日照${si.min_continuous_min}m</div>
      </button>`;
    }).join('');
    grid.querySelectorAll('[data-bid]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedBldId = btn.dataset.bid;
        rebuildBuildingsAndHeatmap();
        renderSelectedBuildingUI();
      });
    });

    const b = state.site.buildings.find(x => x.id === state.selectedBldId) || state.site.buildings[0];
    if (!b) return;
    state.selectedBldId = b.id;
    const vp = Solar.mergeVertical(state.vertical, b.vertical_override);
    const hi = hMap[b.id], si = sMap[b.id];
    const exclBal = state.region.exclude_non_far_balcony !== false;
    const effFarFl = (exclBal && b.far_area_per_floor_m2) ? b.far_area_per_floor_m2 : b.area_m2;
    const uTag = b.unit_type ? `${b.unit_type} · ` : '';
    document.getElementById('sel-bld-title').textContent = `${b.name}（${uTag}${Math.round(effFarFl)}m²/层）`;
    document.getElementById('val-sel-fl').textContent = `${b.floors}F`;
    const farAreaIn = document.getElementById('ctrl-sel-far-area');
    const unitsIn = document.getElementById('ctrl-sel-units');
    if (farAreaIn) farAreaIn.value = Math.round(b.far_area_per_floor_m2 || b.area_m2);
    if (unitsIn) unitsIn.value = b.units_per_floor || 4;
    document.getElementById('ctrl-sel-stilt').checked = !!vp.is_stilt_ground;
    document.getElementById('ctrl-sel-dx').value = b.dx_local || 0;
    document.getElementById('ctrl-sel-dy').value = b.dy_local || 0;
    document.getElementById('ctrl-sel-rot').value = b.drot_deg || 0;
    document.getElementById('val-sel-dx').textContent = `${(b.dx_local || 0).toFixed(1)} m`;
    document.getElementById('val-sel-dy').textContent = `${(b.dy_local || 0).toFixed(1)} m`;
    document.getElementById('val-sel-rot').textContent = `${(b.drot_deg || 0).toFixed(1)}°`;
    const bldFarTotal = effFarFl * Math.max(0, b.floors - (vp.is_stilt_ground ? 1 : 0));
    const bldUnits = (b.units_per_floor || 4) * Math.max(0, b.floors - (vp.is_stilt_ground ? 1 : 0));
    document.getElementById('sel-bld-stats').innerHTML =
      `户型/计容：<strong>${b.unit_type || '标准小高层'}</strong> · 计容 <strong>${Math.round(effFarFl)}m²/层</strong>（CAD轮廓${b.area_m2.toFixed(0)}m²）· 本栋 <strong>${Math.round(bldFarTotal).toLocaleString()}m² / ${bldUnits}套</strong><br>` +
      `朝向：<strong>${si.effective_window_desc}</strong><br>` +
      `局部净空限高：<strong>${hi.local_limit_abs_m.toFixed(2)}m</strong>（范围 ${hi.local_limit_min_m.toFixed(1)}~${hi.local_limit_max_m.toFixed(1)}m，顺坡极限 <strong>${hi.max_feasible_floors}F</strong>）<br>` +
      `最高绝对标高：<strong>${hi.max_abs_elev_m.toFixed(2)}m</strong>（${hi.height_margin_m >= 0 ? '余量 +' : '超限 '}${hi.height_margin_m.toFixed(2)}m）<br>` +
      `本栋日照：<strong>${si.pass_rate_pct}%</strong>（最差 ${si.min_continuous_min}min${si.failing_floors.length ? '，不达标:' + si.failing_floors.join(',') + 'F' : ''}）`;
  }

  function renderDashboard() {
    const a = state.audit;
    const k = a.kpis;
    const banner = document.getElementById('dash-banner');
    const stCls = a.overall_status.toLowerCase();
    banner.className = `status-banner ${stCls}`;
    document.getElementById('dash-banner-text').textContent =
      a.counts.fail > 0 ? `存在 ${a.counts.fail} 项强制规范不达标` : (a.counts.warn > 0 ? `0 项不达标 · ${a.counts.warn} 项预警提示` : '全部规划指标合规通过');
    document.getElementById('dash-banner-counts').textContent = `${a.counts.pass}P / ${a.counts.warn}W / ${a.counts.fail}F`;

    const hCls = k.height_margin_m < 0 ? 'fail' : (k.height_margin_m < 1.0 ? 'warn' : 'pass');
    const sCls = k.sunlight_overall_pass ? 'pass' : 'fail';
    const fCls = k.far > state.region.custom_far_limit + 1e-4 ? 'fail' : 'pass';
    const dCls = k.density_pct > state.region.custom_density_limit * 100 + 1e-4 ? 'fail' : 'pass';

    const cp = a.ceiling_plane;
    const hKpiTitle = cp && cp.enabled ? `净空斜坡余量 (1:${Math.round(cp.slope_ratio)})` : `最高绝对标高 (限${k.abs_limit_m}m)`;
    const hKpiVal = cp && cp.enabled ? `${k.height_margin_m >= 0 ? '+' : ''}${k.height_margin_m.toFixed(2)}m` : `${k.max_abs_elev_m.toFixed(2)}m`;
    const hKpiSub = cp && cp.enabled ? `地块限高 ${cp.parcel_min_z.toFixed(1)}~${cp.parcel_max_z.toFixed(1)}m` : `余量 ${k.height_margin_m >= 0 ? '+' : ''}${k.height_margin_m.toFixed(2)}m`;

    document.getElementById('kpi-grid').innerHTML = `
      <div class="kpi-mini ${hCls}">
        <div class="k-lbl">${hKpiTitle}</div>
        <div class="k-val">${hKpiVal}</div>
        <div class="k-sub">${hKpiSub}</div>
      </div>
      <div class="kpi-mini ${sCls}">
        <div class="k-lbl">冬至日照达标率</div>
        <div class="k-val">${k.sunlight_pass_rate_pct.toFixed(1)}%</div>
        <div class="k-sub">${a.sunlight.passed_windows}/${a.sunlight.total_windows} 窗达标</div>
      </div>
      <div class="kpi-mini ${fCls}">
        <div class="k-lbl">容积率 FAR${k.exclude_non_far_balcony ? ' (扣阳台)' : ' (含阳台)'}</div>
        <div class="k-val">${k.far.toFixed(4)}</div>
        <div class="k-sub">计容 ${Math.round(k.far_gfa_m2).toLocaleString()}m² · 基底 ${Math.round(k.footprint_area_m2).toLocaleString()}m²</div>
      </div>
      <div class="kpi-mini ${dCls}">
        <div class="k-lbl">建筑密度 / 总户数</div>
        <div class="k-val">${k.density_pct.toFixed(2)}%</div>
        <div class="k-sub">${k.est_units}户 · ≥${k.req_cars}车位</div>
      </div>`;

    const list = document.getElementById('check-list');
    list.innerHTML = a.checks.map((c, idx) => {
      const cls = c.status.toLowerCase();
      const bTxt = { PASS: '通过', WARN: '预警', FAIL: '不达标', INFO: '参考' }[c.status] || c.status;
      return `<div class="check-item ${cls}" data-cidx="${idx}">
        <div class="ci-top">
          <div>
            <div class="ci-title">${c.title}</div>
            <div class="ci-clause">${c.category} · ${c.clause}</div>
          </div>
          <span class="badge ${cls}">${bTxt}</span>
        </div>
        <div class="ci-nums">实测：<strong>${c.measured}</strong>｜余量：<strong>${c.margin}</strong></div>
        <div class="ci-detail">${c.detail}</div>
      </div>`;
    }).join('');

    list.querySelectorAll('.check-item').forEach(el => {
      el.addEventListener('click', () => {
        const c = a.checks[parseInt(el.dataset.cidx, 10)];
        state.highlightBlds = new Set(c.target_buildings || []);
        if (c.target_buildings && c.target_buildings.length > 0) {
          state.selectedBldId = c.target_buildings[0];
          const b = state.site.buildings.find(x => x.id === state.selectedBldId);
          if (b) {
            const [cx, cy] = Solar.transformedCentroid(b);
            const t = to3D(cx, cy, state.vertical.ground_abs_m + 16);
            controls.target.copy(t);
          }
        }
        rebuildBuildingsAndHeatmap();
        renderSelectedBuildingUI();
      });
    });

    renderCompareTable();
  }

  function getSnapshotFloorsLabel(snap) {
    const dy = snap.south_edge_shift_m || 0;
    const prefix = Math.abs(dy) > 0.05 ? `[南${dy > 0 ? '+' : ''}${dy.toFixed(0)}m] ` : '';
    if (snap.custom_buildings && snap.custom_buildings.length) {
      return prefix + snap.custom_buildings.map(b => {
        const stilt = (b.vertical_override && b.vertical_override.is_stilt_ground !== undefined)
          ? b.vertical_override.is_stilt_ground
          : !!snap.vertical.is_stilt_ground;
        return `${b.floors}F${stilt ? '(空)' : ''}`;
      }).join('/');
    }
    return prefix + baseSite.buildings.map(b => {
      const m = snap.building_mods && snap.building_mods[b.id];
      const fl = (m && m.floors !== undefined) ? m.floors : b.floors;
      const stilt = (m && m.vertical_override && m.vertical_override.is_stilt_ground !== undefined)
        ? m.vertical_override.is_stilt_ground
        : !!snap.vertical.is_stilt_ground;
      return `${fl}F${stilt ? '(空)' : ''}`;
    }).join('/');
  }

  function renderCompareTable() {
    const tbody = document.querySelector('#compare-table tbody');
    const curK = state.audit.kpis, curC = state.audit.counts;
    const rows = state.snapshots.map(s => `
      <tr class="${s.id === state.activeSchemeId ? 'active-row' : ''}" data-pick-sid="${s.id}" title="点击切换至：${s.name}">
        <td>${s.id === state.activeSchemeId ? '● ' : ''}${s.code}</td>
        <td>${s.kpis.max_abs_elev_m.toFixed(1)}m</td>
        <td style="color:${s.kpis.sunlight_overall_pass ? '#15803d' : '#dc2626'};">${s.kpis.sunlight_pass_rate_pct.toFixed(1)}%</td>
        <td>${s.kpis.far.toFixed(2)}</td>
        <td style="color:${s.counts.fail > 0 ? '#dc2626' : '#15803d'};font-weight:700;">${s.counts.fail}</td>
      </tr>`).join('');
    tbody.innerHTML = rows + `
      <tr class="live-row">
        <td>当前实时</td>
        <td style="color:${curK.height_margin_m < 0 ? '#dc2626' : '#0f172a'};">${curK.max_abs_elev_m.toFixed(1)}m</td>
        <td style="color:${curK.sunlight_overall_pass ? '#15803d' : '#dc2626'};">${curK.sunlight_pass_rate_pct.toFixed(1)}%</td>
        <td>${curK.far.toFixed(2)}</td>
        <td style="color:${curC.fail > 0 ? '#dc2626' : '#15803d'};">${curC.fail}</td>
      </tr>`;

    tbody.querySelectorAll('[data-pick-sid]').forEach(tr => {
      tr.addEventListener('click', () => loadSnapshot(tr.dataset.pickSid));
    });

    // Also render wide comparison modal table
    const mTbody = document.querySelector('#modal-compare-table tbody');
    if (!mTbody) return;
    const baseGfa = state.snapshots[0] ? state.snapshots[0].kpis.far_gfa_m2 : curK.far_gfa_m2;
    const fmtDelta = (gfa) => {
      const d = Math.round(gfa - baseGfa);
      if (Math.abs(d) < 5) return '<span class="delta-zero">0 m²</span>';
      return d > 0 ? `<span class="delta-pos">+${d.toLocaleString()} m²</span>` : `<span class="delta-neg">${d.toLocaleString()} m²</span>`;
    };

    const modalRows = state.snapshots.map(s => {
      const k = s.kpis, c = s.counts, v = s.vertical;
      const isCustom = s.id.startsWith('custom_');
      return `<tr class="${s.id === state.activeSchemeId ? 'active-row' : ''}">
        <td><strong>${s.name}</strong></td>
        <td>${getSnapshotFloorsLabel(s)}</td>
        <td>${v.standard_floor_height_m.toFixed(2)}m / +${(v.ground_abs_m + v.site_fill_m).toFixed(2)}m</td>
        <td style="color:${k.height_margin_m < 0 ? '#dc2626' : (k.height_margin_m < 1 ? '#b45309' : '#15803d')};font-weight:700;">
          ${k.max_abs_elev_m.toFixed(2)}m (${k.height_margin_m >= 0 ? '+' : ''}${k.height_margin_m.toFixed(2)}m)
        </td>
        <td style="color:${k.sunlight_overall_pass ? '#15803d' : '#dc2626'};font-weight:700;">${k.sunlight_pass_rate_pct.toFixed(1)}%</td>
        <td>${Math.round(k.far_gfa_m2).toLocaleString()} m² (${fmtDelta(k.far_gfa_m2)})</td>
        <td><strong>${k.far.toFixed(3)}</strong></td>
        <td>${k.density_pct.toFixed(1)}%</td>
        <td><span class="badge ${c.fail > 0 ? 'fail' : 'pass'}">${c.fail}F / ${c.warn}W</span></td>
        <td>
          <button class="btn light sm" data-modal-pick="${s.id}">${s.id === state.activeSchemeId ? '当前方案' : '切换预览'}</button>
          ${isCustom ? `<button class="btn light sm" data-modal-del="${s.id}" style="color:#dc2626;">删</button>` : ''}
        </td>
      </tr>`;
    }).join('');

    const curDy = state.southEdgeShift || 0;
    const curPrefix = Math.abs(curDy) > 0.05 ? `[南${curDy > 0 ? '+' : ''}${curDy.toFixed(0)}m] ` : '';
    const curFlLbl = curPrefix + state.site.buildings.map(b => {
      const vp = Solar.mergeVertical(state.vertical, b.vertical_override);
      return `${b.floors}F${vp.is_stilt_ground ? '(空)' : ''}`;
    }).join('/');

    mTbody.innerHTML = modalRows + `
      <tr class="live-row">
        <td><strong>★ 当前 3D 实时状态</strong></td>
        <td>${curFlLbl}</td>
        <td>${state.vertical.standard_floor_height_m.toFixed(2)}m / +${(state.vertical.ground_abs_m + state.vertical.site_fill_m).toFixed(2)}m</td>
        <td style="color:${curK.height_margin_m < 0 ? '#dc2626' : (curK.height_margin_m < 1 ? '#b45309' : '#15803d')};font-weight:700;">
          ${curK.max_abs_elev_m.toFixed(2)}m (${curK.height_margin_m >= 0 ? '+' : ''}${curK.height_margin_m.toFixed(2)}m)
        </td>
        <td style="color:${curK.sunlight_overall_pass ? '#15803d' : '#dc2626'};font-weight:700;">${curK.sunlight_pass_rate_pct.toFixed(1)}%</td>
        <td>${Math.round(curK.far_gfa_m2).toLocaleString()} m² (${fmtDelta(curK.far_gfa_m2)})</td>
        <td><strong>${curK.far.toFixed(3)}</strong></td>
        <td>${curK.density_pct.toFixed(1)}%</td>
        <td><span class="badge ${curC.fail > 0 ? 'fail' : 'pass'}">${curC.fail}F / ${curC.warn}W</span></td>
        <td><button class="btn primary sm" id="btn-modal-row-export">导出 DXF</button></td>
      </tr>`;

    mTbody.querySelectorAll('[data-modal-pick]').forEach(btn => {
      btn.addEventListener('click', () => {
        loadSnapshot(btn.dataset.modalPick);
        document.getElementById('compare-modal').classList.remove('open');
      });
    });
    mTbody.querySelectorAll('[data-modal-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.snapshots = state.snapshots.filter(x => x.id !== btn.dataset.modalDel);
        renderSchemeBar();
        renderCompareTable();
      });
    });
    const expBtn = document.getElementById('btn-modal-row-export');
    if (expBtn) expBtn.addEventListener('click', () => document.getElementById('btn-export-dxf').click());
  }

  // =========================================================================
  // 5b. South-Boundary Shift & Automated Strong-Layout (强排) Controller
  // =========================================================================
  function renderSouthBoundaryUI() {
    const slider = document.getElementById('ctrl-south-shift');
    const valEl = document.getElementById('val-south-shift');
    const areaEl = document.getElementById('south-area-readout');
    if (!slider || !valEl || !areaEl) return;

    const dy = state.southEdgeShift || 0;
    slider.value = dy;
    if (Math.abs(dy) < 0.05) {
      valEl.textContent = '0.0 m (原红线)';
      valEl.className = 'field-val';
    } else if (dy > 0) {
      valEl.textContent = `+${dy.toFixed(1)} m (向北内缩)`;
      valEl.className = 'field-val danger';
    } else {
      valEl.textContent = `${dy.toFixed(1)} m (向南外扩)`;
      valEl.className = 'field-val ok';
    }

    const area = state.site.parcel_area_m2 || 0;
    const baseArea = baseSite.parcel_area_m2 || area;
    const delta = area - baseArea;
    const pct = baseArea > 0 ? (delta / baseArea) * 100 : 0;
    const maxLegalGfa = area * (state.region.custom_far_limit || 2.0);
    const deltaColor = Math.abs(delta) < 1 ? '#475569' : (delta > 0 ? '#15803d' : '#dc2626');
    const deltaTxt = Math.abs(delta) < 1 ? '0 m² (0.0%)' : `${delta > 0 ? '+' : ''}${delta.toFixed(1)} m² (${delta > 0 ? '+' : ''}${pct.toFixed(1)}%)`;

    areaEl.innerHTML =
      `当前用地面积：<strong>${area.toLocaleString(undefined, { maximumFractionDigits: 1 })} m²</strong>（<strong style="color:${deltaColor};">${deltaTxt}</strong>）<br>` +
      `按 FAR≤${(state.region.custom_far_limit || 2.0).toFixed(2)} 上限：合法计容上限 <strong>${Math.round(maxLegalGfa).toLocaleString()} m²</strong> · 当前 <strong>${state.site.buildings.length} 栋</strong>`;
  }

  function applySouthShift(dySouth, fastStep) {
    if (!Massing) return;
    state.southEdgeShift = Math.round(dySouth * 10) / 10;
    const shifted = Massing.shiftSiteSouthBoundary(baseSite, state.southEdgeShift);
    shifted.buildings = state.site.buildings;
    shifted.external_obstacles = state.site.external_obstacles || [];
    state.site = shifted;
    state.activeMassingId = null;
    state.activeSchemeId = null;
    renderSouthBoundaryUI();
    rebuildSiteBase();
    recompute(fastStep || 5);
    renderSchemeBar();
    renderMassingCards();
  }

  function applyMassingScheme(ms) {
    if (!ms) return;
    state.southEdgeShift = ms.south_edge_shift_m || 0;
    state.vertical = JSON.parse(JSON.stringify(ms.vertical));
    state.site = JSON.parse(JSON.stringify(ms.site));
    state.selectedBldId = (state.site.buildings[0] && state.site.buildings[0].id) || state.selectedBldId;
    state.activeMassingId = ms.id;
    state.activeSchemeId = null;
    state.highlightBlds.clear();
    syncSlidersFromState();
    rebuildSiteBase();
    recompute(1);
    updateSunLighting();
    renderSchemeBar();
    renderMassingCards();
    showToast(`已切换 3D 预览：${ms.name}`);
  }

  function addMassingSchemeToCompare(ms) {
    if (!ms) return;
    const snapId = 'custom_' + ms.id;
    const payload = {
      id: snapId,
      code: ms.code,
      name: ms.name,
      south_edge_shift_m: ms.south_edge_shift_m || 0,
      vertical: JSON.parse(JSON.stringify(ms.vertical)),
      building_mods: {},
      custom_buildings: JSON.parse(JSON.stringify(ms.site.buildings)),
      kpis: JSON.parse(JSON.stringify(ms.audit.kpis)),
      counts: JSON.parse(JSON.stringify(ms.audit.counts)),
    };
    const existingIdx = state.snapshots.findIndex(s => s.id === snapId);
    if (existingIdx >= 0) state.snapshots[existingIdx] = payload;
    else state.snapshots.push(payload);
    state.activeSchemeId = snapId;
    renderSchemeBar();
    renderCompareTable();
    showToast(`已加入多方案实时对比表：${ms.code}`);
  }

  function renderMassingCards() {
    const box = document.getElementById('massing-results');
    if (!box) return;
    if (!state.massingSchemes || !state.massingSchemes.length) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = state.massingSchemes.map((ms, idx) => {
      const k = ms.audit.kpis, c = ms.audit.counts;
      const flStr = ms.site.buildings.map(b => `${b.floors}F`).join('/');
      const isAct = ms.id === state.activeMassingId;
      return `<div class="massing-card ${isAct ? 'active' : ''}">
        <div class="mc-head">
          <span>${ms.code}</span>
          <span class="badge ${c.fail === 0 ? 'pass' : 'fail'}">${c.fail === 0 ? '0 FAIL' : c.fail + ' FAIL'}</span>
        </div>
        <div class="mc-meta">
          ${ms.site.buildings.length}栋 (${flStr}) · ${k.unit_mix_label || ms.tag} · ${k.est_units}套<br>
          计容 <strong>${Math.round(k.far_gfa_m2).toLocaleString()}m²</strong> · FAR <strong>${k.far.toFixed(3)}</strong> · 密度 ${k.density_pct.toFixed(2)}% · 日照 <strong style="color:${k.sunlight_overall_pass ? '#15803d' : '#dc2626'};">${k.sunlight_pass_rate_pct.toFixed(1)}%</strong>
        </div>
        <div class="mc-actions">
          <button class="btn ${isAct ? 'active-mode' : 'primary'} sm" data-m-prev="${idx}">${isAct ? '当前预览中' : '预览 3D'}</button>
          <button class="btn light sm" data-m-add="${idx}">+ 加入对比</button>
        </div>
      </div>`;
    }).join('');

    box.querySelectorAll('[data-m-prev]').forEach(btn => {
      btn.addEventListener('click', () => applyMassingScheme(state.massingSchemes[parseInt(btn.dataset.mPrev, 10)]));
    });
    box.querySelectorAll('[data-m-add]').forEach(btn => {
      btn.addEventListener('click', () => addMassingSchemeToCompare(state.massingSchemes[parseInt(btn.dataset.mAdd, 10)]));
    });
  }

  function renderScanTable() {
    const box = document.getElementById('scan-results');
    if (!box) return;
    if (!state.scanRows || !state.scanRows.length) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = `<table class="scan-table">
      <thead><tr><th>平移</th><th>用地</th><th>栋数</th><th>计容m²</th><th>FAR</th><th>日照/项</th></tr></thead>
      <tbody>${state.scanRows.map((r, idx) => {
        const lbl = r.dy_south_m === 0 ? '0m' : (r.dy_south_m > 0 ? `+${r.dy_south_m}m` : `${r.dy_south_m}m`);
        return `<tr data-scan-idx="${idx}" title="点击预览该南边界下的最优强排方案">
          <td><strong>${lbl}</strong></td>
          <td>${Math.round(r.parcel_area_m2).toLocaleString()}</td>
          <td>${r.bld_count}栋</td>
          <td><strong>${Math.round(r.far_gfa_m2).toLocaleString()}</strong></td>
          <td>${r.far.toFixed(2)}</td>
          <td style="color:${r.fail_count === 0 ? '#15803d' : '#dc2626'};font-weight:700;">${r.sunlight_pct.toFixed(0)}%/${r.fail_count}F</td>
        </tr>`;
      }).join('')}</tbody>
    </table>
    <div style="font-size:10.5px;color:var(--muted);margin-top:4px;">点击任意一行即可将对应南边界与最优强排加载至 3D 视口</div>`;

    box.querySelectorAll('[data-scan-idx]').forEach(tr => {
      tr.addEventListener('click', () => {
        const row = state.scanRows[parseInt(tr.dataset.scanIdx, 10)];
        if (row && row.scheme) {
          state.massingSchemes = [row.scheme];
          applyMassingScheme(row.scheme);
          const statusEl = document.getElementById('massing-status');
          if (statusEl) statusEl.textContent = `已加载扫描行（南边界 ${row.dy_south_m >= 0 ? '+' : ''}${row.dy_south_m}m）最优强排；可再点击上方按钮生成全部 4 套变体。`;
        }
      });
    });
  }

  function renderObsList() {
    const el = document.getElementById('obs-list');
    const list = state.site.external_obstacles || [];
    if (!list.length) {
      el.innerHTML = '<div style="font-size:11px;color:#94a3b8;text-align:center;padding:6px 0;">暂无外部遮挡楼栋</div>';
      return;
    }
    el.innerHTML = list.map((o, idx) => `
      <div class="obs-item">
        <span><strong>${o.name}</strong> (高${o.height_m}m, 基底+${o.base_abs_m}m)</span>
        <button class="btn light sm" data-del-obs="${idx}">删除</button>
      </div>`).join('');
    el.querySelectorAll('[data-del-obs]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.site.external_obstacles.splice(parseInt(btn.dataset.delObs, 10), 1);
        renderObsList();
        recompute(1);
      });
    });
  }

  // =========================================================================
  // 6. Raycasting: Hover Tooltip, Building Click Selection & 3D Drag Mode
  // =========================================================================
  const raycaster = new THREE.Raycaster();
  const mouse = new THREE.Vector2();
  const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  let isDraggingBld = false;
  let dragStartWorld = new THREE.Vector3();
  let dragStartDx = 0, dragStartDy = 0;

  function setMouseNDC(ev) {
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    return rect;
  }

  renderer.domElement.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    setMouseNDC(ev);
    raycaster.setFromCamera(mouse, camera);
    const hits = raycaster.intersectObjects(buildingHitMeshes, false);
    if (hits.length > 0 && hits[0].object.userData.bldId) {
      const bid = hits[0].object.userData.bldId;
      if (state.selectedBldId !== bid) {
        state.selectedBldId = bid;
        rebuildBuildingsAndHeatmap();
        renderSelectedBuildingUI();
      }
      if (state.dragMode) {
        const b = state.site.buildings.find(x => x.id === bid);
        dragPlane.constant = -(state.vertical.ground_abs_m + state.vertical.site_fill_m);
        if (raycaster.ray.intersectPlane(dragPlane, dragStartWorld)) {
          isDraggingBld = true;
          dragStartDx = b.dx_local || 0;
          dragStartDy = b.dy_local || 0;
          controls.enabled = false;
        }
      }
    }
  });

  renderer.domElement.addEventListener('pointermove', (ev) => {
    const rect = setMouseNDC(ev);
    raycaster.setFromCamera(mouse, camera);

    if (isDraggingBld) {
      const curPt = new THREE.Vector3();
      if (raycaster.ray.intersectPlane(dragPlane, curPt)) {
        const b = state.site.buildings.find(x => x.id === state.selectedBldId);
        // Convert Three.js delta (dx, dz) -> CAD ENU delta (dx, -dz)
        const dCadX = curPt.x - dragStartWorld.x;
        const dCadY = -(curPt.z - dragStartWorld.z);
        const th = b.axis_angle_deg * Math.PI / 180;
        const ux = Math.cos(th), uy = Math.sin(th);
        const vx = -Math.sin(th), vy = Math.cos(th);
        const dLocalX = Math.round((dragStartDx + dCadX * ux + dCadY * uy) * 2) / 2;
        const dLocalY = Math.round((dragStartDy + dCadX * vx + dCadY * vy) * 2) / 2;
        b.dx_local = Math.max(-20, Math.min(20, dLocalX));
        b.dy_local = Math.max(-20, Math.min(20, dLocalY));
        recompute(5);
      }
      tooltipEl.style.display = 'none';
      return;
    }

    // Window heatmap tooltip inspection
    if (state.layers.heatmap) {
      const wHits = raycaster.intersectObjects(windowHitMeshes, false);
      if (wHits.length > 0) {
        const ud = wHits[0].object.userData;
        const w = ud.win;
        const passTag = w.pass ? '<span style="color:#4ade80;font-weight:700;">达标 PASS</span>' : '<span style="color:#f87171;font-weight:700;">不达标 FAIL</span>';
        tooltipEl.innerHTML =
          `<div><strong>${ud.bldName} · ${ud.floor}F · W${w.bay_index}窗</strong></div>` +
          `<div>连续满窗日照：<strong>${w.max_continuous_min} 分钟</strong>（${passTag}）</div>` +
          `<div>累计日照：${w.total_lit_min} 分钟｜最佳时段：${w.best_span}</div>` +
          `<div>窗台绝对标高：+${w.sill_abs_z.toFixed(2)}m</div>` +
          `<div>主要遮挡源：${w.main_blocker || '无遮挡'}</div>`;
        tooltipEl.style.left = Math.min(rect.width - 230, ev.clientX - rect.left + 14) + 'px';
        tooltipEl.style.top = Math.max(10, ev.clientY - rect.top - 90) + 'px';
        tooltipEl.style.display = 'block';
        return;
      }
    }
    tooltipEl.style.display = 'none';
  });

  window.addEventListener('pointerup', () => {
    if (isDraggingBld) {
      isDraggingBld = false;
      controls.enabled = true;
      recompute(1);
    }
  });

  // =========================================================================
  // 7. Wire Up All Controls & Events
  // =========================================================================
  function showToast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 2400);
  }

  // Compare Strip Toggle & Wide Comparison Modal
  const compareModal = document.getElementById('compare-modal');
  const openModal = () => { renderCompareTable(); compareModal.classList.add('open'); };
  document.getElementById('btn-open-compare').addEventListener('click', openModal);
  document.getElementById('btn-expand-compare').addEventListener('click', openModal);
  document.getElementById('btn-close-compare').addEventListener('click', () => compareModal.classList.remove('open'));
  compareModal.addEventListener('click', (e) => { if (e.target === compareModal) compareModal.classList.remove('open'); });
  document.getElementById('btn-modal-save-snap').addEventListener('click', saveCurrentSnapshot);
  document.getElementById('btn-toggle-compare').addEventListener('click', (e) => {
    const wrap = document.getElementById('compare-table-wrap');
    const hidden = wrap.style.display === 'none';
    wrap.style.display = hidden ? 'block' : 'none';
    e.target.textContent = hidden ? '收起' : '展开';
  });

  // Left Tabs
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    });
  });

  // Vertical sliders
  function bindVSlider(id, prop, scale = 1, rebuildBase = false) {
    document.getElementById(id).addEventListener('input', (e) => {
      state.vertical[prop] = parseFloat(e.target.value) / scale;
      if (rebuildBase) rebuildSiteBase();
      recompute(5);
      updateSunLighting();
      scheduleRefine();
    });
  }
  bindVSlider('ctrl-ground', 'ground_abs_m', 1, true);
  bindVSlider('ctrl-fill', 'site_fill_m', 1, true);
  bindVSlider('ctrl-limit', 'abs_height_limit_m', 1, true);
  bindVSlider('ctrl-io', 'indoor_outdoor_diff_m');
  bindVSlider('ctrl-stdh', 'standard_floor_height_m');
  bindVSlider('ctrl-firsth', 'first_floor_height_m');
  bindVSlider('ctrl-stilth', 'stilt_height_m');
  bindVSlider('ctrl-parapet', 'parapet_height_m');
  bindVSlider('ctrl-rt-h', 'rooftop_room_height_m');
  bindVSlider('ctrl-rt-r', 'rooftop_room_area_ratio', 100);

  document.getElementById('ctrl-limit-mode').addEventListener('change', (e) => {
    state.vertical.limit_mode = e.target.value;
    recompute(1);
  });
  document.getElementById('ctrl-slope-on').addEventListener('change', (e) => {
    state.vertical.aviation_slope_enabled = e.target.checked;
    recompute(1);
  });
  document.getElementById('ctrl-slope-preset').addEventListener('change', (e) => {
    if (e.target.value !== 'custom') {
      state.vertical.aviation_slope_ratio = parseFloat(e.target.value);
      document.getElementById('ctrl-slope-r').value = state.vertical.aviation_slope_ratio;
      recompute(1);
    }
  });
  document.getElementById('ctrl-slope-r').addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    state.vertical.aviation_slope_ratio = val;
    document.getElementById('ctrl-slope-preset').value = ['7', '20', '40', '50'].includes(String(Math.round(val))) ? String(Math.round(val)) : 'custom';
    recompute(5); scheduleRefine();
  });
  document.getElementById('ctrl-slope-az').addEventListener('input', (e) => {
    state.vertical.aviation_rise_azimuth_deg = parseFloat(e.target.value);
    recompute(5); scheduleRefine();
  });
  document.querySelectorAll('[data-az]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.vertical.aviation_rise_azimuth_deg = parseFloat(btn.dataset.az);
      document.getElementById('ctrl-slope-az').value = state.vertical.aviation_rise_azimuth_deg;
      recompute(1);
    });
  });
  document.getElementById('ctrl-slope-anchor').addEventListener('change', (e) => {
    state.vertical.aviation_ref_anchor = e.target.value;
    recompute(1);
  });
  document.getElementById('ctrl-stilt').addEventListener('change', (e) => {
    state.vertical.is_stilt_ground = e.target.checked;
    // Clear individual overrides when global switch toggled
    state.site.buildings.forEach(b => { if (b.vertical_override) delete b.vertical_override.is_stilt_ground; });
    recompute(1);
  });

  // Per-building controls
  function getSelBld() { return state.site.buildings.find(b => b.id === state.selectedBldId); }
  document.getElementById('btn-fl-minus').addEventListener('click', () => {
    const b = getSelBld();
    if (b.floors > 1) { b.floors--; recompute(1); }
  });
  document.getElementById('btn-fl-plus').addEventListener('click', () => {
    const b = getSelBld();
    if (b.floors < 24) { b.floors++; recompute(1); }
  });
  document.getElementById('ctrl-sel-stilt').addEventListener('change', (e) => {
    const b = getSelBld();
    b.vertical_override = Object.assign({}, b.vertical_override || {}, { is_stilt_ground: e.target.checked });
    recompute(1);
  });
  const farAreaInput = document.getElementById('ctrl-sel-far-area');
  if (farAreaInput) {
    farAreaInput.addEventListener('change', (e) => {
      const b = getSelBld();
      const v = parseFloat(e.target.value);
      if (b && v >= 50 && v <= 2000) {
        b.far_area_per_floor_m2 = v;
        b.footprint_base_area_m2 = v;
        recompute(1);
      }
    });
  }
  const unitsInput = document.getElementById('ctrl-sel-units');
  if (unitsInput) {
    unitsInput.addEventListener('change', (e) => {
      const b = getSelBld();
      const v = parseInt(e.target.value, 10);
      if (b && v >= 1 && v <= 20) {
        b.units_per_floor = v;
        recompute(1);
      }
    });
  }
  ['dx', 'dy', 'rot'].forEach(k => {
    const prop = k === 'rot' ? 'drot_deg' : (k + '_local');
    document.getElementById('ctrl-sel-' + k).addEventListener('input', (e) => {
      const b = getSelBld();
      b[prop] = parseFloat(e.target.value);
      recompute(5);
      scheduleRefine();
    });
  });
  document.getElementById('btn-reset-one').addEventListener('click', () => {
    const b = getSelBld();
    if (!b) return;
    const orig = baseSite.buildings.find(x => x.id === b.id);
    if (orig) {
      b.floors = orig.floors;
      b.far_area_per_floor_m2 = orig.far_area_per_floor_m2;
      b.footprint_base_area_m2 = orig.footprint_base_area_m2;
      b.units_per_floor = orig.units_per_floor;
    }
    b.dx_local = 0; b.dy_local = 0; b.drot_deg = 0; b.vertical_override = null;
    recompute(1);
  });
  document.getElementById('btn-reset-all').addEventListener('click', () => loadSnapshot('baseline'));

  // South Boundary Shift & Auto Strong-Layout Controls
  const southSlider = document.getElementById('ctrl-south-shift');
  if (southSlider) {
    southSlider.addEventListener('input', (e) => {
      applySouthShift(parseFloat(e.target.value), 5);
      scheduleRefine();
    });
  }
  document.querySelectorAll('[data-sshift]').forEach(btn => {
    btn.addEventListener('click', () => applySouthShift(parseFloat(btn.dataset.sshift), 1));
  });
  const btnResetSouth = document.getElementById('btn-reset-south');
  if (btnResetSouth) btnResetSouth.addEventListener('click', () => applySouthShift(0, 1));

  const sbSouthSlider = document.getElementById('ctrl-sb-south');
  if (sbSouthSlider) {
    sbSouthSlider.addEventListener('input', (e) => {
      document.getElementById('val-sb-south').textContent = parseFloat(e.target.value).toFixed(1) + ' m';
    });
  }

  const btnRunMassing = document.getElementById('btn-run-massing');
  if (btnRunMassing) {
    btnRunMassing.addEventListener('click', () => {
      if (!Massing) return;
      const statusEl = document.getElementById('massing-status');
      btnRunMassing.disabled = true;
      statusEl.textContent = '⏳ 正在按当前南边界自动排栋 + 1分钟冬至日照优化，请稍候...';
      setTimeout(() => {
        try {
          const respectFar = document.getElementById('ctrl-massing-far').checked;
          const sbSouth = parseFloat(document.getElementById('ctrl-sb-south').value) || 8.3;
          const t0 = performance.now();
          const schemes = Massing.autoGenerateMassingSchemes(
            baseSite, state.southEdgeShift, state.vertical, state.region, state.sunCfg,
            { respectFar, sbSouth }
          );
          const dt = Math.round(performance.now() - t0);
          state.massingSchemes = schemes;
          const passCnt = schemes.filter(s => s.audit.counts.fail === 0).length;
          statusEl.textContent = `✅ 自动强排完成（耗时 ${dt}ms）：生成 ${schemes.length} 套方案（${passCnt} 套 0-FAIL 达标），已预览「${schemes[0].code}」。`;
          applyMassingScheme(schemes[0]);
        } catch (err) {
          statusEl.textContent = '❌ 强排求解出错：' + err.message;
        } finally {
          btnRunMassing.disabled = false;
        }
      }, 25);
    });
  }

  const btnRunScan = document.getElementById('btn-run-scan');
  if (btnRunScan) {
    btnRunScan.addEventListener('click', () => {
      if (!Massing) return;
      btnRunScan.disabled = true;
      const origTxt = btnRunScan.textContent;
      btnRunScan.textContent = '⏳ 正在扫描 -20m ~ +20m 最优强排...';
      setTimeout(() => {
        try {
          const respectFar = document.getElementById('ctrl-massing-far').checked;
          const sbSouth = parseFloat(document.getElementById('ctrl-sb-south').value) || 8.3;
          state.scanRows = Massing.scanSouthBoundaryElasticity(
            baseSite, [-20, -10, 0, 10, 20], state.vertical, state.region, state.sunCfg,
            { respectFar, sbSouth }
          );
          renderScanTable();
          showToast('已完成 5 组南边界弹性强排扫描，点击表格行可预览 3D');
        } catch (err) {
          showToast('弹性扫描失败：' + err.message);
        } finally {
          btnRunScan.disabled = false;
          btnRunScan.textContent = origTxt;
        }
      }, 25);
    });
  }

  document.getElementById('btn-drag-mode').addEventListener('click', (e) => {
    state.dragMode = !state.dragMode;
    e.target.textContent = state.dragMode ? '已开启(左键拖楼)' : '关闭中';
    e.target.className = state.dragMode ? 'btn active-mode sm' : 'btn light sm';
    showToast(state.dragMode ? '拖楼模式已开启：按住左键拖拽3D楼栋即可平移' : '已切换回自由视角旋转');
  });

  // Environment / Sunlight / Obstacles
  document.getElementById('ctrl-zone').addEventListener('change', (e) => {
    state.region.zone = e.target.value;
    rebuildSiteBase();
    recompute(1);
  });
  document.getElementById('ctrl-far-lim').addEventListener('input', (e) => {
    state.region.custom_far_limit = parseFloat(e.target.value);
    document.getElementById('val-far-lim').textContent = state.region.custom_far_limit.toFixed(2);
    recompute(5); scheduleRefine();
  });
  document.getElementById('ctrl-den-lim').addEventListener('input', (e) => {
    state.region.custom_density_limit = parseFloat(e.target.value) / 100;
    document.getElementById('val-den-lim').textContent = e.target.value + '%';
    recompute(5); scheduleRefine();
  });
  const exclBalChk = document.getElementById('ctrl-excl-balcony');
  if (exclBalChk) {
    exclBalChk.addEventListener('change', (e) => {
      state.region.exclude_non_far_balcony = e.target.checked;
      recompute(1);
      showToast(e.target.checked ? '已切换：扣除不计容阳台（按 A1=440 / C1=320 m² 计容）' : '已切换：按 CAD 外轮廓全计容（含阳台）');
    });
  }
  document.getElementById('ctrl-lat').addEventListener('change', (e) => {
    state.region.lat = parseFloat(e.target.value);
    rebuildSiteBase();
    updateSunLighting();
    recompute(1);
  });
  document.getElementById('ctrl-full-win').addEventListener('change', (e) => {
    state.sunCfg.full_window_mode = e.target.checked;
    recompute(1);
  });
  document.getElementById('ctrl-rt-shade').addEventListener('change', (e) => {
    state.sunCfg.include_rooftop_shade = e.target.checked;
    recompute(1);
  });
  document.getElementById('ctrl-step-min').addEventListener('change', () => recompute());

  document.getElementById('btn-add-obs').addEventListener('click', () => {
    const side = document.getElementById('obs-side').value;
    const h = parseFloat(document.getElementById('obs-h').value) || 40;
    const ox = state.site.origin[0], oy = state.site.origin[1];
    const ax = 29.4 * Math.PI / 180;
    const ux = Math.cos(ax), uy = Math.sin(ax);
    const vx = -Math.sin(ax), vy = Math.cos(ax);
    let lx = 0, ly = -90, bw = 42, bd = 14, nm = '南侧模拟楼';
    if (side === 'W') { lx = -90; ly = -10; bw = 14; bd = 40; nm = '西侧模拟楼'; }
    else if (side === 'E') { lx = 75; ly = -20; bw = 14; bd = 40; nm = '东侧模拟楼'; }
    const corners = [
      [lx - bw / 2, ly - bd / 2], [lx + bw / 2, ly - bd / 2],
      [lx + bw / 2, ly + bd / 2], [lx - bw / 2, ly + bd / 2],
    ].map(([x, y]) => [ox + x * ux + y * vx, oy + x * uy + y * vy]);
    state.site.external_obstacles = state.site.external_obstacles || [];
    state.site.external_obstacles.push({
      id: 'OBS_' + (state.site.external_obstacles.length + 1),
      name: `${nm}#${state.site.external_obstacles.length + 1}`,
      footprint: corners,
      base_abs_m: state.vertical.ground_abs_m,
      height_m: h,
      building_type: 'residential',
    });
    renderObsList();
    recompute(1);
    showToast(`已添加${nm}，已重算外部遮挡日照`);
  });

  // Camera Presets
  const camPresets = {
    iso: { pos: [135, 130, 165], target: [0, 18, 0] },
    top: { pos: [0, 290, 0.1], target: [0, 4, 0] },
    south: { pos: [90, 38, 175], target: [0, 22, 0] },
    west: { pos: [-175, 42, 90], target: [0, 22, 0] },
  };
  document.querySelectorAll('[data-cam]').forEach(btn => {
    btn.addEventListener('click', () => {
      const p = camPresets[btn.dataset.cam];
      camera.position.set(p.pos[0], p.pos[1], p.pos[2]);
      controls.target.set(p.target[0], p.target[1], p.target[2]);
      controls.update();
    });
  });

  // Layer toggles
  function bindToggle(btnId, layerKey, activeClass = 'on') {
    document.getElementById(btnId).addEventListener('click', (e) => {
      state.layers[layerKey] = !state.layers[layerKey];
      e.target.classList.toggle(activeClass, state.layers[layerKey]);
      applyLayerVisibility();
    });
  }
  bindToggle('tog-ceiling', 'ceiling', 'on-red');
  bindToggle('tog-heatmap', 'heatmap');
  bindToggle('tog-shadows', 'shadows');
  bindToggle('tog-setback', 'setback');
  bindToggle('tog-roadplane', 'roadplane');
  bindToggle('tog-labels', 'labels');

  // Time scrubber & animation
  const sunSlider = document.getElementById('ctrl-sun-hour');
  sunSlider.addEventListener('input', (e) => {
    state.sunHour = parseFloat(e.target.value);
    updateSunLighting();
  });
  document.querySelectorAll('[data-hr]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.sunHour = parseFloat(btn.dataset.hr);
      sunSlider.value = state.sunHour;
      updateSunLighting();
    });
  });
  document.getElementById('btn-play-sun').addEventListener('click', (e) => {
    state.playingSun = !state.playingSun;
    e.target.textContent = state.playingSun ? '⏸ 暂停' : '▶ 播放日照';
  });

  // DXF Import / Export & JSON Export
  function downloadText(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  document.getElementById('btn-export-dxf').addEventListener('click', () => {
    const tag = state.activeSchemeId || state.activeMassingId || 'custom';
    const dxf = DxfIO.exportSchemeToDXFString(state.site, state.vertical, state.audit, tag, baseSite.parcel_polygon);
    downloadText(`地块优化方案_${tag}.dxf`, dxf, 'application/dxf');
    showToast('已导出原坐标系标准 CAD (.dxf) 文件（含平移后红线与原红线参考）');
  });

  document.getElementById('btn-export-json').addEventListener('click', () => {
    const payload = {
      exported_at: new Date().toISOString(),
      south_edge_shift_m: state.southEdgeShift,
      parcel_area_m2: state.site.parcel_area_m2,
      vertical: state.vertical,
      region: state.region,
      buildings: state.site.buildings.map(b => ({
        id: b.id, name: b.name, floors: b.floors, dx_local: b.dx_local, dy_local: b.dy_local, drot_deg: b.drot_deg, vertical_override: b.vertical_override,
      })),
      kpis: state.audit.kpis,
      checks: state.audit.checks,
    };
    const tag = state.activeSchemeId || state.activeMassingId || 'custom';
    downloadText(`地块核查摘要_${tag}.json`, JSON.stringify(payload, null, 2), 'application/json');
    showToast('已导出当前方案参数与合规核查摘要 JSON');
  });

  const dxfInput = document.getElementById('dxf-file-input');
  document.getElementById('btn-import-dxf').addEventListener('click', () => dxfInput.click());
  dxfInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = DxfIO.parseDXFText(reader.result, state.site);
        baseSite = JSON.parse(JSON.stringify(parsed));
        state.site = parsed;
        state.southEdgeShift = 0.0;
        state.massingSchemes = [];
        state.activeMassingId = null;
        state.scanRows = [];
        state.selectedBldId = parsed.buildings[0].id;
        rebuildSiteBase();
        recompute(1);
        renderMassingCards();
        renderScanTable();
        showToast(`成功导入 ${file.name}（识别 ${parsed.buildings.length} 栋建筑）`);
      } catch (err) {
        alert('DXF 解析失败：' + err.message);
      }
    };
    reader.readAsText(file, 'utf-8');
    dxfInput.value = '';
  });

  // =========================================================================
  // 8. Resize & Render Loop
  // =========================================================================
  window.addEventListener('resize', () => {
    const w = host.clientWidth, h = host.clientHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  });

  let lastTs = performance.now();
  function animate(ts) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.1, (ts - lastTs) / 1000);
    lastTs = ts;
    if (state.playingSun) {
      state.sunHour += dt * 0.75; // ~0.75 hr per second
      if (state.sunHour > 15.5) state.sunHour = 8.5;
      sunSlider.value = state.sunHour.toFixed(2);
      updateSunLighting();
    }
    controls.update();
    renderer.render(scene, camera);
    updateFloatingLabels();
  }

  // Boot!
  syncSlidersFromState();
  rebuildSiteBase();
  recompute(1);
  updateSunLighting();
  renderSchemeBar();
  renderObsList();
  requestAnimationFrame(animate);
})();
