// ============================================================================
// 3 INTERACTIVE ARCHITECTURAL 3D DETAIL CUTAWAY INSPECTORS
// Dedicated high-craft rotatable Three.js studio with live animated acoustic rays
// ============================================================================
window.DetailCutawayInspector = (function() {
  let renderer = null, scene = null, camera = null, controls = null;
  let animId = null, container = null;
  let activeNode = 1;
  let rayParticles = [];
  let rootGroup = null;

  function clearGroup(g) {
    while (g.children.length > 0) {
      const c = g.children[0];
      g.remove(c);
      if (c.geometry) c.geometry.dispose();
      if (c.material) {
        if (Array.isArray(c.material)) c.material.forEach(m => m.dispose());
        else c.material.dispose();
      }
    }
    rayParticles = [];
  }

  function addRayPath(points, colorHex, speed, count, radius = 0.14) {
    const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(p[0], p[1], p[2])), false, "catmullrom", 0.08);
    const tubeGeo = new THREE.TubeGeometry(curve, 48, 0.045, 6, false);
    const tubeMat = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.42 });
    rootGroup.add(new THREE.Mesh(tubeGeo, tubeMat));

    const sphGeo = new THREE.SphereGeometry(radius, 10, 10);
    const sphMat = new THREE.MeshBasicMaterial({ color: colorHex });
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(sphGeo, sphMat);
      rootGroup.add(m);
      rayParticles.push({ mesh: m, curve, t: i / count, speed });
    }
  }

  // NODE 1: Cantilever / Semi-Enclosed Sound Barrier Structural Cutaway
  function buildNode1(params) {
    const z1 = (params.g50_zones && params.g50_zones.Z1) ? params.g50_zones.Z1 : { bt: params.g50_barrier_type, bh: params.g50_barrier_h };
    const bType = z1.bt === "none" ? "cantilever" : z1.bt;
    const hBar = Math.max(3.0, Math.min(6.5, z1.bh > 1.5 ? z1.bh : 4.5));
    const matAsphalt = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.88 });
    const matConc    = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.72 });
    const matSteel   = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.75, roughness: 0.35 });
    const matLouver  = new THREE.MeshStandardMaterial({ color: 0x0f766e, metalness: 0.45, roughness: 0.4 });
    const matGlass   = new THREE.MeshPhysicalMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.46, roughness: 0.12, metalness: 0.1 });
    const matGrass   = new THREE.MeshStandardMaterial({ color: 0x4ade80, roughness: 0.9 });

    // Highway deck + porous OGFC wearing layer + subgrade
    const deck = new THREE.Mesh(new THREE.BoxGeometry(11, 0.8, 12), matAsphalt);
    deck.position.set(-4.5, -0.4, 0);
    rootGroup.add(deck);
    const soil = new THREE.Mesh(new THREE.BoxGeometry(10, 0.8, 12), matGrass);
    soil.position.set(6.0, -0.4, 0);
    rootGroup.add(soil);

    // Styled vehicle silhouette on highway lane (heavy truck!)
    const truckCab = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.5, 2.6), new THREE.MeshStandardMaterial({ color: 0xe11d48, roughness: 0.4 }));
    truckCab.position.set(-4.8, 1.5, 2.2);
    rootGroup.add(truckCab);
    const truckBox = new THREE.Mesh(new THREE.BoxGeometry(2.5, 3.1, 6.2), new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5 }));
    truckBox.position.set(-4.8, 1.85, -2.4);
    rootGroup.add(truckBox);

    // Concrete jersey crash barrier base (0..1.05m)
    const jersey = new THREE.Mesh(new THREE.BoxGeometry(0.65, 1.05, 11.6), matConc);
    jersey.position.set(0.8, 0.525, 0);
    rootGroup.add(jersey);

    // H-beam steel posts spaced every 2.8 m
    for (let z = -4.2; z <= 4.3; z += 2.8) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.24, hBar, 0.22), matSteel);
      post.position.set(0.8, hBar / 2, z);
      rootGroup.add(post);
      // Flange ribs
      const fl1 = new THREE.Mesh(new THREE.BoxGeometry(0.32, hBar, 0.06), matSteel);
      fl1.position.set(0.8, hBar / 2, z - 0.1);
      rootGroup.add(fl1);
      const fl2 = fl1.clone(); fl2.position.z = z + 0.1; rootGroup.add(fl2);

      // Cantilever or curved semi-enclosed upper arm
      if (bType === "cantilever") {
        const arm = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.20, 0.22), matSteel);
        arm.position.set(-0.05, hBar + 0.55, z);
        arm.rotation.z = -0.52;
        rootGroup.add(arm);
      } else if (bType === "semi_enclosed") {
        for (let a = 0; a < 6; a++) {
          const ang = (a / 5) * Math.PI * 0.46;
          const r = 4.6;
          const seg = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.22, 0.24), matSteel);
          seg.position.set(0.8 - r * (1 - Math.cos(ang)), hBar + r * Math.sin(ang) * 0.55, z);
          seg.rotation.z = -ang;
          rootGroup.add(seg);
        }
      }
    }

    // Lower perforated metallic absorptive louver cassettes (1.05 .. 1.05 + 0.45*(hBar-1.05))
    const hLower = (hBar - 1.05) * 0.48;
    const lowerPanel = new THREE.Mesh(new THREE.BoxGeometry(0.14, hLower, 11.4), matLouver);
    lowerPanel.position.set(0.8, 1.05 + hLower / 2, 0);
    rootGroup.add(lowerPanel);
    // Horizontal acoustic micro-slats
    for (let y = 1.25; y < 1.05 + hLower; y += 0.28) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.06, 11.4), matSteel);
      slat.position.set(0.78, y, 0);
      rootGroup.add(slat);
    }

    // Middle transparent acrylic sound-insulation glazing band!
    const hGlass = (hBar - 1.05) * 0.36;
    const glass = new THREE.Mesh(new THREE.BoxGeometry(0.08, hGlass, 11.4), matGlass);
    glass.position.set(0.8, 1.05 + hLower + hGlass / 2, 0);
    rootGroup.add(glass);

    // Upper absorptive cap module
    const hTop = (hBar - 1.05) * 0.16;
    const topMod = new THREE.Mesh(new THREE.BoxGeometry(0.16, hTop, 11.4), matLouver);
    topMod.position.set(0.8, hBar - hTop / 2, 0);
    rootGroup.add(topMod);

    // Cantilever / Semi-enclosed canopy skin
    if (bType === "cantilever") {
      const cantSkin = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.12, 11.4), matLouver);
      cantSkin.position.set(-0.05, hBar + 0.55, 0);
      cantSkin.rotation.z = -0.52;
      rootGroup.add(cantSkin);
    } else if (bType === "semi_enclosed") {
      const curvePts = [];
      for (let i = 0; i <= 12; i++) {
        const ang = (i / 12) * Math.PI * 0.46;
        curvePts.push(new THREE.Vector2(0.8 - 4.6 * (1 - Math.cos(ang)), hBar + 4.6 * Math.sin(ang) * 0.55));
      }
      for (let i = 0; i < curvePts.length - 1; i++) {
        const p0 = curvePts[i], p1 = curvePts[i + 1];
        const len = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const m = new THREE.Mesh(new THREE.BoxGeometry(len + 0.05, 0.1, 11.4), i % 2 === 0 ? matGlass : matLouver);
        m.position.set((p0.x + p1.x) / 2, (p0.y + p1.y) / 2, 0);
        m.rotation.z = Math.atan2(p1.y - p0.y, p1.x - p0.x);
        rootGroup.add(m);
      }
    }

    // Animated Acoustic Wave Particles!
    // 1. Direct absorbed ray (amber -> stops at louver panel!)
    addRayPath([[-3.5, 1.4, 0.4], [0.65, 2.0, 0.4]], 0xf59e0b, 0.42, 4, 0.16);
    // 2. Top-edge Maekawa diffracted ray (red -> bends over top lip -> turns calm teal in shadow zone!)
    const lipX = bType === "semi_enclosed" ? -3.4 : (bType === "cantilever" ? -0.9 : 0.8);
    const lipY = bType === "semi_enclosed" ? hBar + 2.6 : (bType === "cantilever" ? hBar + 1.05 : hBar + 0.15);
    addRayPath([[-3.5, 1.6, 0], [lipX, lipY, 0]], 0xef4444, 0.40, 4, 0.16);
    addRayPath([[lipX, lipY, 0], [4.5, 3.2, 0], [9.2, 1.6, 0]], 0x0ea5e9, 0.34, 5, 0.13);
    // 3. High-elevation unshielded grazing ray
    addRayPath([[-3.5, 1.6, -0.5], [lipX, lipY + 0.8, -0.5], [9.5, hBar + 3.6, -0.5]], 0xf97316, 0.36, 4, 0.13);

    camera.position.set(7.5, 7.5, 13.5);
    controls.target.set(0.5, 2.8, 0);
  }

  // NODE 2: Ecological Earthen Berm + Crest Landscape Screen + Multi-Layer Forest Cutaway
  function buildNode2(params) {
    const bermH = Math.max(1.8, params.berm_h > 0.4 ? params.berm_h : 3.0);
    const crestH = Math.max(1.0, params.crest_screen_h > 0.2 ? params.crest_screen_h : 1.5);
    const matRoad  = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.88 });
    const matSoil  = new THREE.MeshStandardMaterial({ color: 0x78553a, roughness: 0.92 });
    const matGrass = new THREE.MeshStandardMaterial({ color: 0x4ade80, roughness: 0.85 });
    const matWalk  = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.7 });
    const matTrunk = new THREE.MeshStandardMaterial({ color: 0x5c4033, roughness: 0.9 });
    const matLeaf1 = new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.8 });
    const matLeaf2 = new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.82 });
    const matScreen = new THREE.MeshStandardMaterial({ color: 0x065f46, roughness: 0.65 });

    // Ground slab & expressway
    const road = new THREE.Mesh(new THREE.BoxGeometry(7, 0.6, 12), matRoad);
    road.position.set(-9.0, -0.3, 0);
    rootGroup.add(road);
    const baseG = new THREE.Mesh(new THREE.BoxGeometry(20, 0.6, 12), matGrass);
    baseG.position.set(4.5, -0.3, 0);
    rootGroup.add(baseG);

    // Sculpted 3D Trapezoidal Earthen Berm Profile (extruded along Z)
    const shape = new THREE.Shape();
    shape.moveTo(-4.8, 0);
    shape.lineTo(-1.2, bermH);
    shape.lineTo(1.6, bermH);
    shape.lineTo(6.2, 0);
    shape.closePath();
    const bermGeo = new THREE.ExtrudeGeometry(shape, { depth: 11.4, bevelEnabled: false });
    bermGeo.translate(0, 0, -5.7);
    const bermMesh = new THREE.Mesh(bermGeo, matSoil);
    rootGroup.add(bermMesh);
    // Green grass turf blanket over berm slopes
    const turfShape = new THREE.Shape();
    turfShape.moveTo(-4.85, 0.02);
    turfShape.lineTo(-1.2, bermH + 0.16);
    turfShape.lineTo(1.6, bermH + 0.16);
    turfShape.lineTo(6.25, 0.02);
    turfShape.lineTo(6.0, 0);
    turfShape.lineTo(1.5, bermH);
    turfShape.lineTo(-1.1, bermH);
    turfShape.lineTo(-4.6, 0);
    const turfGeo = new THREE.ExtrudeGeometry(turfShape, { depth: 11.45, bevelEnabled: false });
    turfGeo.translate(0, 0, -5.725);
    rootGroup.add(new THREE.Mesh(turfGeo, matGrass));

    // Crest vegetated acoustic landscape screen (gabion/wood-slat + vine wall!)
    const screen = new THREE.Mesh(new THREE.BoxGeometry(0.32, crestH, 11.2), matScreen);
    screen.position.set(0.1, bermH + crestH / 2, 0);
    rootGroup.add(screen);

    // Community strolling pathway along back slope
    const walk = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.14, 11.4), matWalk);
    walk.position.set(7.6, 0.08, 0);
    rootGroup.add(walk);

    // Authentic Site Highway Botanical Vegetation:
    // Dense 2.8m roadside broadleaf hedge wall + multi-lobed evergreen 香樟 (with 1.2m whitewashed trunk collar on frontage side!) + sparse deciduous accent
    const matWhitewash = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.85 });
    const matHedge = new THREE.MeshStandardMaterial({ color: 0x264821, roughness: 0.92 });
    const matCamDark = new THREE.MeshStandardMaterial({ color: 0x2d5a27, roughness: 0.84 });
    const matCamLit  = new THREE.MeshStandardMaterial({ color: 0x3f7531, roughness: 0.80 });
    const matDecid   = new THREE.MeshStandardMaterial({ color: 0x6b7042, roughness: 0.86 });

    function addBroadleafCamphor(x, y, z, h, whitewashed = false) {
      if (whitewashed) {
        const wBase = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.23, 1.2, 7), matWhitewash);
        wBase.position.set(x, y + 0.6, z);
        rootGroup.add(wBase);
      }
      const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.21, h * 0.48, 7), matTrunk);
      tr.position.set(x, y + h * 0.24, z);
      rootGroup.add(tr);
      // Two overlapping wide-umbrella broadleaf foliage lobes (authentic 香樟 silhouette!)
      const c1 = new THREE.Mesh(new THREE.DodecahedronGeometry(h * 0.34, 1), matCamDark);
      c1.scale.set(1.25, 0.78, 1.22);
      c1.position.set(x - 0.35, y + h * 0.64, z + 0.25);
      rootGroup.add(c1);
      const c2 = new THREE.Mesh(new THREE.DodecahedronGeometry(h * 0.28, 1), matCamLit);
      c2.scale.set(1.18, 0.76, 1.15);
      c2.position.set(x + 0.45, y + h * 0.76, z - 0.3);
      rootGroup.add(c2);
    }
    function addDeciduousAccent(x, y, z, h) {
      const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.20, h * 0.52, 7), matTrunk);
      tr.position.set(x, y + h * 0.26, z);
      rootGroup.add(tr);
      const cr = new THREE.Mesh(new THREE.DodecahedronGeometry(h * 0.30, 1), matDecid);
      cr.scale.set(1.05, 1.12, 1.05);
      cr.position.set(x, y + h * 0.74, z);
      rootGroup.add(cr);
    }

    // Continuous 2.5m dense roadside broadleaf evergreen hedge wall along highway edge (matching HW street-view!)
    const hedgeBox = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.5, 11.2), matHedge);
    hedgeBox.position.set(-4.1, 1.25, 0);
    rootGroup.add(hedgeBox);
    for (let z = -4.6; z <= 4.7; z += 1.9) {
      const puff = new THREE.Mesh(new THREE.DodecahedronGeometry(1.15, 0), matHedge);
      puff.scale.set(1.1, 0.9, 1.1);
      puff.position.set(-4.1, 2.35, z);
      rootGroup.add(puff);
    }

    for (let z = -4.2; z <= 4.3; z += 3.0) {
      addBroadleafCamphor(-2.1, bermH * 0.68, z + 0.5, 5.4, false);
      addBroadleafCamphor(1.6,  bermH,        z - 0.4, 7.2, false);
      addBroadleafCamphor(4.6,  bermH * 0.35, z + 0.6, 6.4, true); // frontage road whitewashed trunk!
    }
    addDeciduousAccent(-0.8, bermH * 0.92, -3.5, 7.6);
    addDeciduousAccent(2.8,  bermH * 0.72,  3.2, 7.4);

    // Residential facade slice on far right (showing 1F-4F shielded vs high floor!)
    const bldg = new THREE.Mesh(new THREE.BoxGeometry(2.8, 12.0, 10.0), new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.6 }));
    bldg.position.set(12.2, 6.0, 0);
    rootGroup.add(bldg);

    // Animated rays:
    // Low-mid ray blocked by Berm + Crest Screen + Canopy -> turns calm green/blue at 1F–3F!
    addRayPath([[-8.5, 1.5, 0], [0.1, bermH + crestH + 0.15, 0]], 0xef4444, 0.38, 4, 0.16);
    addRayPath([[0.1, bermH + crestH + 0.15, 0], [5.8, bermH + 1.5, 0], [10.7, 2.5, 0]], 0x10b981, 0.32, 5, 0.13);
    // High-floor ray clearing flat forest -> passes over canopy toward upper floors (amber warning!)
    addRayPath([[-8.5, 1.5, -1.2], [1.2, bermH + 6.5, -1.2], [10.7, 10.6, -1.2]], 0xf59e0b, 0.38, 5, 0.14);

    camera.position.set(3.5, 9.5, 18.5);
    controls.target.set(1.5, 3.6, 0);
  }

  // NODE 3: 6m Podium + Sunken Courtyard Absorptive Rim + Acoustic Laminated Ventilated Window
  function buildNode3(params) {
    const podH = Math.max(4.0, params.podium_h > 0.5 ? params.podium_h : 6.0);
    const matConc  = new THREE.MeshStandardMaterial({ color: 0xdbeafe, roughness: 0.65 });
    const matSlab  = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.75 });
    const matAbs   = new THREE.MeshStandardMaterial({ color: 0x0f766e, roughness: 0.55 });
    const matGrass = new THREE.MeshStandardMaterial({ color: 0x4ade80, roughness: 0.85 });
    const matWall  = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5 });
    const matGlass = new THREE.MeshPhysicalMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.42, roughness: 0.1 });
    const matWood  = new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.7 });

    // Ground basement floor (z = 0)
    const floor = new THREE.Mesh(new THREE.BoxGeometry(20, 0.6, 12), matSlab);
    floor.position.set(0, -0.3, 0);
    rootGroup.add(floor);

    // Left 6m Podium Wing (highway side) & Right 6m Podium Wing framing the Sunken Courtyard Pit!
    const podL = new THREE.Mesh(new THREE.BoxGeometry(6.2, podH, 11.4), matConc);
    podL.position.set(-6.5, podH / 2, 0);
    rootGroup.add(podL);
    const podR = new THREE.Mesh(new THREE.BoxGeometry(6.8, podH, 11.4), matConc);
    podR.position.set(6.2, podH / 2, 0);
    rootGroup.add(podR);

    // Acoustic absorptive parapet rim + micro-perforated soffit along sunken courtyard edges!
    const rimL = new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.25, 11.4), matAbs);
    rimL.position.set(-3.55, podH + 0.55, 0);
    rootGroup.add(rimL);
    const soffit = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.25, 11.4), matAbs);
    soffit.position.set(-3.1, podH - 0.12, 0);
    rootGroup.add(soffit);

    // Sunken Courtyard tranquil garden below (steps, greenery, benches -> calm shadow zone!)
    const lawn = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.25, 10.6), matGrass);
    lawn.position.set(-0.3, 0.125, 0);
    rootGroup.add(lawn);
    for (let z = -3; z <= 3; z += 3) {
      const bench = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.45, 1.8), matWood);
      bench.position.set(0.6, 0.45, z);
      rootGroup.add(bench);
    }
    const scTree = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, 2.2, 7), matWood);
    scTree.position.set(-1.3, 1.2, -1.8); rootGroup.add(scTree);
    const scCr = new THREE.Mesh(new THREE.DodecahedronGeometry(1.25, 1), new THREE.MeshStandardMaterial({ color: 0x16a34a }));
    scCr.position.set(-1.3, 2.8, -1.8); rootGroup.add(scCr);

    // Residential apartment bedroom cutaway on top of right podium (showing laminated double/triple glazing + trickle vent!)
    const roomFloor = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.3, 9.0), matSlab);
    roomFloor.position.set(6.4, podH + 0.15, 0);
    rootGroup.add(roomFloor);
    const roomCeil = roomFloor.clone(); roomCeil.position.y = podH + 3.4; rootGroup.add(roomCeil);
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(0.3, 3.2, 9.0), matWall);
    backWall.position.set(9.1, podH + 1.8, 0); rootGroup.add(backWall);

    // Facade wall with oversized acoustic double-laminated window cross-section!
    const wallBot = new THREE.Mesh(new THREE.BoxGeometry(0.35, 1.0, 9.0), matWall);
    wallBot.position.set(3.8, podH + 0.65, 0); rootGroup.add(wallBot);
    const wallTop = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.6, 9.0), matWall);
    wallTop.position.set(3.8, podH + 3.1, 0); rootGroup.add(wallTop);
    // Double glazing panes + air cavity + silenced acoustic ventilator box at head!
    const pane1 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.8, 8.2), matGlass);
    pane1.position.set(3.68, podH + 2.0, 0); rootGroup.add(pane1);
    const pane2 = pane1.clone(); pane2.position.x = 3.92; rootGroup.add(pane2);
    const ventBox = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.28, 3.6), matAbs);
    ventBox.position.set(3.8, podH + 2.95, 0); rootGroup.add(ventBox);

    // Bed silhouette inside calm bedroom (<= 37 dB!)
    const bed = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.55, 2.4), new THREE.MeshStandardMaterial({ color: 0xe0f2fe }));
    bed.position.set(7.2, podH + 0.58, 0); rootGroup.add(bed);

    // Animated Acoustic Rays:
    // 1. Podium Rim Diffraction into Sunken Courtyard ("上吵下静": red outside -> deep calm emerald inside pit!)
    addRayPath([[-9.2, podH + 2.2, 0.6], [-3.55, podH + 1.25, 0.6]], 0xef4444, 0.40, 4, 0.16);
    addRayPath([[-3.55, podH + 1.25, 0.6], [-1.2, podH * 0.55, 0.6], [0.5, 1.3, 0.6]], 0x10b981, 0.30, 5, 0.12);
    // 2. Facade Glazing Acoustic Chain (65 dB outdoor -> -30~35 dB Rw+Ctr -> <=37 dB calm blue indoor!)
    addRayPath([[-9.2, podH + 3.2, -0.4], [3.6, podH + 2.0, -0.4]], 0xf97316, 0.40, 5, 0.16);
    addRayPath([[4.0, podH + 2.0, -0.4], [7.2, podH + 1.3, -0.4]], 0x38bdf8, 0.26, 3, 0.10);

    camera.position.set(1.5, podH + 7.5, 18.0);
    controls.target.set(0.5, podH * 0.68, 0);
  }

  function initRenderer(el) {
    container = el;
    if (renderer) return;
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.shadowMap.enabled = true;
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf1f5f9);
    camera = new THREE.PerspectiveCamera(42, el.clientWidth / Math.max(1, el.clientHeight), 0.2, 200);
    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;

    const hemi = new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 0.92);
    scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xfffbeb, 0.95);
    dir.position.set(12, 22, 16);
    scene.add(dir);

    rootGroup = new THREE.Group();
    scene.add(rootGroup);
    el.innerHTML = "";
    el.appendChild(renderer.domElement);
  }

  function loop() {
    animId = requestAnimationFrame(loop);
    for (let i = 0; i < rayParticles.length; i++) {
      const rp = rayParticles[i];
      rp.t = (rp.t + rp.speed * 0.016) % 1.0;
      rp.curve.getPointAt(rp.t, rp.mesh.position);
    }
    controls.update();
    renderer.render(scene, camera);
  }

  return {
    open(el, nodeIdx, params) {
      initRenderer(el);
      activeNode = nodeIdx;
      const w = el.clientWidth || 640, h = el.clientHeight || 380;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      clearGroup(rootGroup);
      if (nodeIdx === 1) buildNode1(params);
      else if (nodeIdx === 2) buildNode2(params);
      else buildNode3(params);
      controls.update();
      if (!animId) loop();
    },
    close() {
      if (animId) { cancelAnimationFrame(animId); animId = null; }
    },
    getNodeMeta(nodeIdx, params) {
      if (nodeIdx === 1) {
        const z1 = (params.g50_zones && params.g50_zones.Z1) ? params.g50_zones.Z1 : { bt: params.g50_barrier_type, bh: params.g50_barrier_h };
        return {
          title: "节点 ① · 折臂 / 半封闭声屏障构造剖析（W1–W3 核心段 Z1）",
          desc: `底部 1.05 m 混凝土防撞墙 + H 型钢立柱 + 微孔吸声金属百叶模块 + 中段隔声亚克力透明屏 + 顶部折臂/弧形半封闭吸声罩。当前 Z1 核心段参数：高度 ${(z1.bh || 1.0).toFixed(1)} m，构型 ${z1.bt || "none"}。红/橙粒为直达入射声，吸声百叶吸收部分反射能量，顶缘形成 Maekawa 绕射声程差 δ 后在背侧形成蓝色声影区（衰减 8–18 dB）。`,
          legend: [["#ef4444", "直达绕射入射声"], ["#f59e0b", "吸声百叶吸收衰减"], ["#0ea5e9", "屏后 Maekawa 声影区"]],
        };
      }
      if (nodeIdx === 2) {
        return {
          title: "节点 ② · 生态隔音土丘 + 坡顶景观屏 + 实测香樟/厚灌木复层林带断面",
          desc: `解析“平地密林对高层衰减弱，土丘+坡顶屏+复层林带协同强”：据高速及北侧支路实拍标定，现状 0-树木 为 10.5 m 高常绿阔叶香樟 + 2.5–3.8 m 连续临路浓密灌木绿篱（辅以少量落叶乔木，支路侧树干涂白 1.2 m），平地声线在 4F 以上即越冠；在绿带内构筑 ${Math.max(1.8, params.berm_h || 3.0).toFixed(1)} m 缓坡生态土丘 + ${Math.max(1.0, params.crest_screen_h || 1.5).toFixed(1)} m 坡顶生态声障后，几何绕射刃口大幅抬升，1F–6F 综合降噪跃升至 5–8 dB。`,
          legend: [["#ef4444", "干线直达声"], ["#10b981", "土丘+香樟灌木协同声影(1F–5F)"], ["#f59e0b", "越冠高层入射声(需声屏障/梯级控高协同)"]],
        };
      }
      return {
        title: "节点 ③ · 6 m 抬板声影与住宅梯级控高规划剖析",
        desc: `展示干线高噪立面与抬板下沉空间的垂直声学梯度：6 m 抬板边缘对下沉庭院形成显著 Maekawa 绕射声影，而抬板之上住宅随楼层升高逐步脱离土丘与声屏障声影区。配合「建筑规划」中的住宅逐栋梯级控高工具，可精准约束临路首排建筑高度，确保每栋每层满足 GB 3096-2008 2 类区 ≤60 dB(A) 规划控制目标。`,
        legend: [["#ef4444", "干线高噪直达入射声"], ["#10b981", "抬板边缘绕射声影区"], ["#38bdf8", "控高后 2 类区达标楼层"]],
      };
    }
  };
})();
