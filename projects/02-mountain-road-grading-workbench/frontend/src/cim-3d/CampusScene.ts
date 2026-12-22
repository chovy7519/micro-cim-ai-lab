import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { interpEdgeXYAtS, interpTerrainAtS } from "../engine/physicsClient";
import type {
  CampusCIMProject,
  ComplianceStatus,
  ControlPoint,
  FullPhysicsEvaluation,
  RoadEdge,
  SpatialLens,
  SubSegmentEval,
} from "../types/cim";

export interface SceneHoverInfo {
  screenX: number;
  screenY: number;
  title: string;
  lines: string[];
}

export interface SceneCallbacks {
  onSelectEdge: (edgeId: string) => void;
  onSelectCp: (cpId: string) => void;
  onAddPIAtEdge: (edgeId: string, stationM: number) => void;
  onHover: (info: SceneHoverInfo | null) => void;
}

interface FlowParticle {
  mesh: THREE.Mesh;
  pts: THREE.Vector3[];
  cumLen: number[];
  totalLen: number;
  speed: number;
  phase: number;
}

interface PulseBeacon {
  ring: THREE.Mesh;
  baseScale: number;
  phase: number;
}

const STATUS_COLORS: Record<ComplianceStatus, number> = {
  ok: 0x10b981,
  comfort_warn: 0xf59e0b,
  drainage_warn: 0x38bdf8,
  over_limit: 0xef4444,
  extreme: 0xdc2626,
  terrain_only: 0x64748b,
};

function terrainHypsometricColor(t: number): THREE.Color {
  // Architectural muted sage-slate topographic ramp (calm, high legibility under road ribbons)
  const c0 = new THREE.Color(0x131d26); // low valley ~53m
  const c1 = new THREE.Color(0x1f2e38); // mid-low ~70m
  const c2 = new THREE.Color(0x2d3f44); // mid hill ~86m
  const c3 = new THREE.Color(0x435453); // upper ridge ~102m
  const c4 = new THREE.Color(0x5b6961); // peak ~118m
  const u = Math.max(0, Math.min(1, t));
  if (u < 0.25) return c0.clone().lerp(c1, u / 0.25);
  if (u < 0.5) return c1.clone().lerp(c2, (u - 0.25) / 0.25);
  if (u < 0.75) return c2.clone().lerp(c3, (u - 0.5) / 0.25);
  return c3.clone().lerp(c4, (u - 0.75) / 0.25);
}

export class CampusSceneEngine {
  private container: HTMLElement;
  private callbacks: SceneCallbacks;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private perspCamera: THREE.PerspectiveCamera;
  private orthoCamera: THREE.OrthographicCamera;
  private activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private controls: OrbitControls;

  private project: CampusCIMProject | null = null;
  private zBase = 50.0;
  private exaggeration = 2.0;
  private activeLens: SpatialLens = "slope";
  private interactionTool: "select" | "add_pi" = "select";

  // Layer groups
  private terrainGroup = new THREE.Group();
  private contourGroup = new THREE.Group();
  private contextGroup = new THREE.Group();
  private redlineGroup = new THREE.Group();
  private roadGroup = new THREE.Group();
  private curtainGroup = new THREE.Group();
  private cpGroup = new THREE.Group();
  private sitePadGroup = new THREE.Group();
  private lensFxGroup = new THREE.Group();

  // Animated FX lists
  private flowParticles: FlowParticle[] = [];
  private pulseBeacons: PulseBeacon[] = [];

  // Label overlays container
  private labelOverlay: HTMLDivElement;
  private labelElements: { el: HTMLDivElement; worldPos: THREE.Vector3 }[] = [];

  // Picking & camera fly state
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private pointerDownPos = { x: 0, y: 0 };
  private pickableRoads: THREE.Object3D[] = [];
  private pickableCps: THREE.Object3D[] = [];

  private flyAnim: {
    startPos: THREE.Vector3;
    endPos: THREE.Vector3;
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
    startTime: number;
    duration: number;
  } | null = null;

  private rafId = 0;
  private clock = new THREE.Clock();
  private resizeObserver: ResizeObserver;
  private disposed = false;

  // Cached latest dynamic state for exaggeration rebuilds
  private lastCps: ControlPoint[] = [];
  private lastEval: FullPhysicsEvaluation | null = null;
  private lastSelectedCorridorId: string | null = null;
  private lastSelectedEdgeId: string | null = null;
  private lastSelectedCpId: string | null = null;

  constructor(container: HTMLElement, callbacks: SceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    const w = Math.max(container.clientWidth, 300);
    const h = Math.max(container.clientHeight, 300);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.setClearColor(0x090d12, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);

    // Floating crisp HTML overlay for municipal road names & selected badges
    this.labelOverlay = document.createElement("div");
    this.labelOverlay.style.cssText =
      "position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:5;";
    container.appendChild(this.labelOverlay);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x090d12, 0.00028);

    this.perspCamera = new THREE.PerspectiveCamera(44, w / h, 1, 8000);
    this.perspCamera.position.set(160, 680, 740);

    const aspect = w / h;
    const frustum = 680;
    this.orthoCamera = new THREE.OrthographicCamera(
      -frustum * aspect,
      frustum * aspect,
      frustum,
      -frustum,
      -3000,
      5000
    );
    this.orthoCamera.position.set(0, 1200, 0.01);
    this.orthoCamera.lookAt(0, 0, 0);

    this.activeCamera = this.perspCamera;

    this.controls = new OrbitControls(this.activeCamera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.maxPolarAngle = Math.PI * 0.485;
    this.controls.minDistance = 40;
    this.controls.maxDistance = 2400;
    this.controls.target.set(0, 40, 0);

    // Architectural studio lighting
    const hemi = new THREE.HemisphereLight(0xcbe2f6, 0x19232c, 0.95);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff4e0, 1.35);
    sun.position.set(520, 880, 420);
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(0x60a5fa, 0.4);
    rim.position.set(-600, 420, -480);
    this.scene.add(rim);

    // Subtle ground reference grid below terrain
    const grid = new THREE.GridHelper(2400, 48, 0x1e293b, 0x131b24);
    grid.position.y = -4;
    this.scene.add(grid);

    this.scene.add(
      this.terrainGroup,
      this.contourGroup,
      this.contextGroup,
      this.redlineGroup,
      this.roadGroup,
      this.curtainGroup,
      this.cpGroup,
      this.sitePadGroup,
      this.lensFxGroup
    );

    // Events
    const dom = this.renderer.domElement;
    dom.addEventListener("pointerdown", this.onPointerDown);
    dom.addEventListener("pointerup", this.onPointerUp);
    dom.addEventListener("pointermove", this.onPointerMove);
    dom.addEventListener("pointerleave", this.onPointerLeave);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.animate();
  }

  private toY(elev: number): number {
    return (elev - this.zBase) * this.exaggeration;
  }

  private toVec3(x: number, yCad: number, elev: number, lift = 0): THREE.Vector3 {
    return new THREE.Vector3(x, this.toY(elev) + lift, -yCad);
  }

  private clearGroup(g: THREE.Group): void {
    while (g.children.length > 0) {
      const child = g.children[0];
      g.remove(child);
      child.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
        const mat = (obj as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
    }
  }

  public loadProject(project: CampusCIMProject): void {
    this.project = project;
    this.zBase = project.terrain.z_min - 1.0;
    this.buildStaticTerrainAndContext();
    this.buildSitePads();

    // Frame the campus cleanly on initial boot
    const centerY = this.toY((project.terrain.z_min + project.terrain.z_max) * 0.5);
    this.controls.target.set(0, centerY, 0);
    this.perspCamera.position.set(120, centerY + 620, 760);
    this.controls.update();
  }

  private buildStaticTerrainAndContext(): void {
    if (!this.project) return;
    const { terrain, context } = this.project;

    // 1. DEM Mesh
    this.clearGroup(this.terrainGroup);
    const { nx, ny, x_min, x_max, y_min, y_max, z_min, z_max, z_values } = terrain;
    const geom = new THREE.BufferGeometry();
    const pos = new Float32Array(nx * ny * 3);
    const col = new Float32Array(nx * ny * 3);
    const zSpan = Math.max(1.0, z_max - z_min);

    for (let j = 0; j < ny; j++) {
      const yCad = y_min + (j / (ny - 1)) * (y_max - y_min);
      for (let i = 0; i < nx; i++) {
        const xCad = x_min + (i / (nx - 1)) * (x_max - x_min);
        const idx = j * nx + i;
        const z = z_values[idx];
        pos[idx * 3] = xCad;
        pos[idx * 3 + 1] = this.toY(z);
        pos[idx * 3 + 2] = -yCad;

        const c = terrainHypsometricColor((z - z_min) / zSpan);
        col[idx * 3] = c.r;
        col[idx * 3 + 1] = c.g;
        col[idx * 3 + 2] = c.b;
      }
    }

    const indices: number[] = [];
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = j * nx + i;
        const b = a + 1;
        const c = (j + 1) * nx + i;
        const d = c + 1;
        indices.push(a, b, d, a, d, c);
      }
    }
    geom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geom.setAttribute("color", new THREE.BufferAttribute(col, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();

    const terrMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.04,
      flatShading: false,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    const terrMesh = new THREE.Mesh(geom, terrMat);
    this.terrainGroup.add(terrMesh);

    // 2. Contours (batched LineSegments for single-draw-call performance!)
    this.clearGroup(this.contourGroup);
    const minorPts: number[] = [];
    const majorPts: number[] = [];
    for (const ct of context.contours) {
      const target = ct.major ? majorPts : minorPts;
      const y3d = this.toY(ct.z) + 0.35;
      for (let i = 0; i < ct.points.length - 1; i++) {
        const [x0, y0] = ct.points[i];
        const [x1, y1] = ct.points[i + 1];
        target.push(x0, y3d, -y0, x1, y3d, -y1);
      }
    }
    if (minorPts.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(minorPts, 3));
      this.contourGroup.add(
        new THREE.LineSegments(
          g,
          new THREE.LineBasicMaterial({ color: 0x3b4d5c, transparent: true, opacity: 0.35 })
        )
      );
    }
    if (majorPts.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(majorPts, 3));
      this.contourGroup.add(
        new THREE.LineSegments(
          g,
          new THREE.LineBasicMaterial({ color: 0x6c869a, transparent: true, opacity: 0.65 })
        )
      );
    }

    // 3. Site boundary (0用地红线) + municipal roads (道路)
    this.clearGroup(this.contextGroup);
    if (context.site_boundary.length >= 2) {
      const bPts = context.site_boundary.map(([x, y, z]) => this.toVec3(x, y, z, 0.8));
      const bg = new THREE.BufferGeometry().setFromPoints(bPts);
      this.contextGroup.add(
        new THREE.Line(
          bg,
          new THREE.LineBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.92 })
        )
      );
    }

    const muniVerts: number[] = [];
    for (const poly of context.municipal_roads) {
      for (let i = 0; i < poly.length - 1; i++) {
        const [x0, y0, z0] = poly[i];
        const [x1, y1, z1] = poly[i + 1];
        muniVerts.push(x0, this.toY(z0) + 0.45, -y0, x1, this.toY(z1) + 0.45, -y1);
      }
    }
    if (muniVerts.length) {
      const mg = new THREE.BufferGeometry();
      mg.setAttribute("position", new THREE.Float32BufferAttribute(muniVerts, 3));
      this.contextGroup.add(
        new THREE.LineSegments(
          mg,
          new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.55 })
        )
      );
    }

    // 4. 00-RD-红线 draped curb lines
    this.clearGroup(this.redlineGroup);
    const redVerts: number[] = [];
    for (const poly of context.road_edges) {
      for (let i = 0; i < poly.length - 1; i++) {
        const [x0, y0, z0] = poly[i];
        const [x1, y1, z1] = poly[i + 1];
        redVerts.push(x0, this.toY(z0) + 0.5, -y0, x1, this.toY(z1) + 0.5, -y1);
      }
    }
    if (redVerts.length) {
      const rg = new THREE.BufferGeometry();
      rg.setAttribute("position", new THREE.Float32BufferAttribute(redVerts, 3));
      this.redlineGroup.add(
        new THREE.LineSegments(
          rg,
          new THREE.LineBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.28 })
        )
      );
    }

    // 5. Floating HTML road name labels (市政东大道 / 西南环山路)
    this.labelOverlay.innerHTML = "";
    this.labelElements = [];
    for (const lbl of context.municipal_labels) {
      if (lbl.text.includes("绿化")) continue;
      const el = document.createElement("div");
      el.className =
        "px-2 py-0.5 rounded bg-[#0f172a]/85 border border-slate-600/60 text-[11px] font-medium text-slate-200 tracking-wide whitespace-nowrap shadow";
      el.textContent = lbl.text;
      el.style.position = "absolute";
      el.style.transform = "translate(-50%, -50%)";
      this.labelOverlay.appendChild(el);
      this.labelElements.push({
        el,
        worldPos: this.toVec3(lbl.x, lbl.y, lbl.z, 12),
      });
    }
  }

  private buildSitePads(): void {
    if (!this.project) return;
    this.clearGroup(this.sitePadGroup);
    const pads = this.project.site_pads;
    if (!pads.length) return;

    const stemPts: number[] = [];
    const plateGeom = new THREE.CylinderGeometry(3.2, 3.2, 0.8, 12);

    for (const p of pads) {
      const isFill = p.cut_fill_m >= 0;
      const absDiff = Math.abs(p.cut_fill_m);
      const color = absDiff > 2.5 ? (isFill ? 0x38bdf8 : 0xf43f5e) : 0x94a3b8;
      const mat = new THREE.MeshStandardMaterial({
        color,
        roughness: 0.4,
        metalness: 0.2,
        transparent: true,
        opacity: 0.78,
      });
      const mesh = new THREE.Mesh(plateGeom, mat);
      mesh.position.copy(this.toVec3(p.x, p.y, p.design_z, 0.8));
      this.sitePadGroup.add(mesh);

      const y0 = this.toY(p.terrain_z);
      const y1 = this.toY(p.design_z) + 0.8;
      stemPts.push(p.x, y0, -p.y, p.x, y1, -p.y);
    }

    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.Float32BufferAttribute(stemPts, 3));
    this.sitePadGroup.add(
      new THREE.LineSegments(
        sg,
        new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.45 })
      )
    );
  }

  private sampleSubsegRibbonPoints(
    edge: RoadEdge,
    sub: SubSegmentEval
  ): { x: number; y: number; zRoad: number; zTerr: number; s: number }[] {
    const pts: { x: number; y: number; zRoad: number; zTerr: number; s: number }[] = [];
    const stations: number[] = [sub.s_start];
    for (const samp of edge.samples) {
      if (samp.s > sub.s_start + 0.2 && samp.s < sub.s_end - 0.2) stations.push(samp.s);
    }
    stations.push(sub.s_end);

    for (const s of stations) {
      const [x, y] = interpEdgeXYAtS(edge, s);
      const zTerr = interpTerrainAtS(edge, s);
      const frac = (s - sub.s_start) / Math.max(sub.length_m, 1e-3);
      const zRoad =
        sub.mode === "designed"
          ? sub.z_start + frac * (sub.z_end - sub.z_start)
          : zTerr;
      pts.push({ x, y, zRoad, zTerr, s });
    }
    return pts;
  }

  private colorForSubsegment(
    sub: SubSegmentEval,
    ev: FullPhysicsEvaluation,
    edge: RoadEdge
  ): { hex: number; opacity: number } {
    if (this.activeLens === "slope") {
      if (sub.mode === "terrain_only") {
        if (sub.terrain_max_local_grade_pct > 11) return { hex: 0xb91c1c, opacity: 0.58 };
        if (sub.terrain_max_local_grade_pct > 8) return { hex: 0xd97706, opacity: 0.55 };
        return { hex: 0x64748b, opacity: 0.42 };
      }
      return { hex: STATUS_COLORS[sub.status] ?? 0x10b981, opacity: 0.96 };
    }

    if (this.activeLens === "hydrology") {
      if (sub.mode === "terrain_only") return { hex: 0x334155, opacity: 0.35 };
      if (sub.status === "drainage_warn") return { hex: 0x38bdf8, opacity: 0.98 };
      const trapIds = new Set(ev.hydrology.ponding_traps.map((t) => t.cp_id));
      const feedsTrap =
        (sub.flow_dir === 1 && trapIds.has(sub.end_cp_id)) ||
        (sub.flow_dir === -1 && trapIds.has(sub.start_cp_id));
      if (feedsTrap) return { hex: 0xe879f9, opacity: 0.96 };
      return { hex: 0x06b6d4, opacity: 0.85 };
    }

    if (this.activeLens === "geotech") {
      if (sub.mode === "terrain_only") return { hex: 0x334155, opacity: 0.32 };
      if (sub.retaining_wall_len_m > 1.0) return { hex: 0xf43f5e, opacity: 0.96 };
      const maxCf = Math.max(sub.max_cut_m, sub.max_fill_m);
      if (maxCf > 1.5) return { hex: 0xf59e0b, opacity: 0.92 };
      return { hex: 0x10b981, opacity: 0.88 };
    }

    // Mobility lens
    if (ev.mobility.bottleneck_edge_ids.includes(edge.id)) {
      return { hex: 0xef4444, opacity: 0.98 };
    }
    const uReach = ev.mobility.node_reach[edge.u];
    const vReach = ev.mobility.node_reach[edge.v];
    if (uReach?.bike_comfortable && vReach?.bike_comfortable) {
      return { hex: 0x10b981, opacity: 0.95 };
    }
    if (uReach?.wheelchair_reachable && vReach?.wheelchair_reachable) {
      return { hex: 0xf59e0b, opacity: 0.92 };
    }
    return { hex: 0x7f1d1d, opacity: 0.72 };
  }

  public updateDynamicState(params: {
    controlPoints: ControlPoint[];
    evaluation: FullPhysicsEvaluation;
    activeLens: SpatialLens;
    selectedCorridorId: string | null;
    selectedEdgeId: string | null;
    selectedCpId: string | null;
  }): void {
    if (!this.project) return;
    this.lastCps = params.controlPoints;
    this.lastEval = params.evaluation;
    this.activeLens = params.activeLens;
    this.lastSelectedCorridorId = params.selectedCorridorId;
    this.lastSelectedEdgeId = params.selectedEdgeId;
    this.lastSelectedCpId = params.selectedCpId;

    this.clearGroup(this.roadGroup);
    this.clearGroup(this.curtainGroup);
    this.clearGroup(this.cpGroup);
    this.clearGroup(this.lensFxGroup);
    this.pickableRoads = [];
    this.pickableCps = [];
    this.flowParticles = [];
    this.pulseBeacons = [];

    const edgeMap = new Map(this.project.edges.map((e) => [e.id, e]));
    const ev = params.evaluation;

    // 1. Road Ribbons + 3D Cut/Fill Curtains
    const cutPositions: number[] = [];
    const fillPositions: number[] = [];

    for (const sub of ev.subsegments) {
      const edge = edgeMap.get(sub.edge_id);
      if (!edge) continue;
      const samples = this.sampleSubsegRibbonPoints(edge, sub);
      if (samples.length < 2) continue;

      const isSelectedCorr = sub.corridor_id === params.selectedCorridorId;
      const isSelectedEdge = sub.edge_id === params.selectedEdgeId;
      const halfW = Math.max(2.2, edge.width_m * 0.45) * (isSelectedCorr ? 1.15 : 1.0);
      const lift = sub.mode === "designed" ? 1.1 : 0.75;

      const positions: number[] = [];
      const indices: number[] = [];
      const leftPts: THREE.Vector3[] = [];
      const rightPts: THREE.Vector3[] = [];
      const center3D: THREE.Vector3[] = [];

      for (let i = 0; i < samples.length; i++) {
        const cur = samples[i];
        const prev = samples[Math.max(0, i - 1)];
        const nxt = samples[Math.min(samples.length - 1, i + 1)];
        let dx = nxt.x - prev.x;
        let dy = nxt.y - prev.y;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        // Normal perpendicular in XY plane
        const nx = -dy;
        const ny = dx;

        const yRoad = this.toY(cur.zRoad) + lift;
        const lp = new THREE.Vector3(cur.x + nx * halfW, yRoad, -(cur.y + ny * halfW));
        const rp = new THREE.Vector3(cur.x - nx * halfW, yRoad, -(cur.y - ny * halfW));
        leftPts.push(lp);
        rightPts.push(rp);
        center3D.push(new THREE.Vector3(cur.x, yRoad + 0.6, -cur.y));

        positions.push(lp.x, lp.y, lp.z, rp.x, rp.y, rp.z);
        if (i < samples.length - 1) {
          const base = i * 2;
          indices.push(base, base + 1, base + 3, base, base + 3, base + 2);
        }

        // Build Cut/Fill Curtain quads on both sides for designed segments
        if (sub.mode === "designed" && i < samples.length - 1) {
          const curNxt = samples[i + 1];
          const avgDiff = 0.5 * (cur.zRoad - cur.zTerr + (curNxt.zRoad - curNxt.zTerr));
          if (Math.abs(avgDiff) > 0.15) {
            const targetBuf = avgDiff < 0 ? cutPositions : fillPositions;
            const yt0 = this.toY(cur.zTerr);
            const yt1 = this.toY(curNxt.zTerr);
            const yr0 = yRoad;
            const yr1 = this.toY(curNxt.zRoad) + lift;

            // Compute next edge normals cleanly
            const prev2 = samples[i];
            const nxt2 = samples[Math.min(samples.length - 1, i + 2)];
            let dx2 = nxt2.x - prev2.x;
            let dy2 = nxt2.y - prev2.y;
            const l2 = Math.hypot(dx2, dy2) || 1;
            const nx2 = -dy2 / l2;
            const ny2 = dx2 / l2;

            for (const side of [-1, 1]) {
              const ax = cur.x + side * nx * halfW;
              const az = -(cur.y + side * ny * halfW);
              const bx = curNxt.x + side * nx2 * halfW;
              const bz = -(curNxt.y + side * ny2 * halfW);
              targetBuf.push(
                ax, yr0, az,
                bx, yr1, bz,
                bx, yt1, bz,
                ax, yr0, az,
                bx, yt1, bz,
                ax, yt0, az
              );
            }
          }
        }
      }

      const { hex, opacity } = this.colorForSubsegment(sub, ev, edge);
      const rGeom = new THREE.BufferGeometry();
      rGeom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      rGeom.setIndex(indices);
      rGeom.computeVertexNormals();

      const rMat = new THREE.MeshStandardMaterial({
        color: hex,
        emissive: isSelectedEdge ? hex : isSelectedCorr ? hex : 0x000000,
        emissiveIntensity: isSelectedEdge ? 0.45 : isSelectedCorr ? 0.22 : 0.06,
        roughness: 0.45,
        metalness: 0.12,
        transparent: opacity < 0.95,
        opacity,
        side: THREE.DoubleSide,
      });

      const mesh = new THREE.Mesh(rGeom, rMat);
      mesh.userData = {
        kind: "subsegment",
        edgeId: sub.edge_id,
        corridorId: sub.corridor_id,
        sub,
      };
      this.roadGroup.add(mesh);
      this.pickableRoads.push(mesh);

      // Selected corridor bright white rail highlight
      if (isSelectedCorr) {
        const railGeom = new THREE.BufferGeometry().setFromPoints(center3D);
        this.roadGroup.add(
          new THREE.Line(
            railGeom,
            new THREE.LineBasicMaterial({ color: 0xf8fafc, transparent: true, opacity: 0.9 })
          )
        );
      }

      // Hydrology lens: spawn animated downhill runoff particles!
      if (this.activeLens === "hydrology" && sub.mode === "designed" && sub.flow_dir !== 0 && center3D.length >= 2) {
        const flowPts = sub.flow_dir === 1 ? center3D : [...center3D].reverse();
        const cumLen = [0];
        for (let k = 1; k < flowPts.length; k++) {
          cumLen.push(cumLen[k - 1] + flowPts[k].distanceTo(flowPts[k - 1]));
        }
        const totL = cumLen[cumLen.length - 1];
        if (totL > 8) {
          const count = Math.max(1, Math.min(4, Math.floor(totL / 45)));
          const dropGeom = new THREE.SphereGeometry(2.1, 8, 8);
          const dropMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
          for (let p = 0; p < count; p++) {
            const m = new THREE.Mesh(dropGeom, dropMat);
            this.lensFxGroup.add(m);
            this.flowParticles.push({
              mesh: m,
              pts: flowPts,
              cumLen,
              totalLen: totL,
              speed: 14 + sub.abs_grade_pct * 4.5,
              phase: p / count,
            });
          }
        }
      }
    }

    // Batched Cut & Fill Curtain meshes (2 draw calls total for the whole campus!)
    const curtainAlpha = this.activeLens === "geotech" ? 0.58 : 0.36;
    if (cutPositions.length) {
      const cg = new THREE.BufferGeometry();
      cg.setAttribute("position", new THREE.Float32BufferAttribute(cutPositions, 3));
      cg.computeVertexNormals();
      this.curtainGroup.add(
        new THREE.Mesh(
          cg,
          new THREE.MeshBasicMaterial({
            color: 0xf43f5e,
            transparent: true,
            opacity: curtainAlpha,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        )
      );
    }
    if (fillPositions.length) {
      const fg = new THREE.BufferGeometry();
      fg.setAttribute("position", new THREE.Float32BufferAttribute(fillPositions, 3));
      fg.computeVertexNormals();
      this.curtainGroup.add(
        new THREE.Mesh(
          fg,
          new THREE.MeshBasicMaterial({
            color: 0x0ea5e9,
            transparent: true,
            opacity: curtainAlpha,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        )
      );
    }

    // 2. Interactive 3D Control Point Pins
    const stemLinePts: number[] = [];
    const sphereGeom = new THREE.SphereGeometry(3.4, 14, 14);
    const diamondGeom = new THREE.OctahedronGeometry(3.9, 0);
    const ringGeom = new THREE.RingGeometry(4.6, 6.2, 20);
    ringGeom.rotateX(-Math.PI / 2);

    for (const cp of params.controlPoints) {
      const isSelected = cp.id === params.selectedCpId;
      const headColor = cp.locked
        ? 0xf59e0b
        : cp.source === "user" || cp.source === "auto_pi"
          ? 0x38bdf8
          : cp.source === "optimized"
            ? 0xa78bfa
            : 0xf1f5f9;

      const mat = new THREE.MeshStandardMaterial({
        color: headColor,
        emissive: isSelected ? 0xffffff : headColor,
        emissiveIntensity: isSelected ? 0.7 : 0.25,
        roughness: 0.25,
        metalness: 0.3,
      });

      const geom = cp.kind === "edge_pi" ? diamondGeom : sphereGeom;
      const head = new THREE.Mesh(geom, mat);
      const headPos = this.toVec3(cp.x, cp.y, cp.design_z, 3.6);
      head.position.copy(headPos);
      if (isSelected) head.scale.setScalar(1.42);
      head.userData = { kind: "cp", cp };
      this.cpGroup.add(head);
      this.pickableCps.push(head);

      if (cp.locked || isSelected) {
        const rMat = new THREE.MeshBasicMaterial({
          color: isSelected ? 0xffffff : 0xf59e0b,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.9,
        });
        const ring = new THREE.Mesh(ringGeom, rMat);
        ring.position.copy(headPos);
        this.cpGroup.add(ring);
      }

      stemLinePts.push(cp.x, this.toY(cp.terrain_z), -cp.y, headPos.x, headPos.y, headPos.z);
    }

    if (stemLinePts.length) {
      const sg = new THREE.BufferGeometry();
      sg.setAttribute("position", new THREE.Float32BufferAttribute(stemLinePts, 3));
      this.cpGroup.add(
        new THREE.LineSegments(
          sg,
          new THREE.LineBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.6 })
        )
      );
    }

    // 3. Lens-Specific 3D Spatial Overlays
    if (this.activeLens === "hydrology") {
      // Pulsing beacons on V-sag ponding traps
      const beaconRing = new THREE.RingGeometry(5, 8.5, 28);
      beaconRing.rotateX(-Math.PI / 2);
      for (let i = 0; i < ev.hydrology.ponding_traps.length; i++) {
        const trap = ev.hydrology.ponding_traps[i];
        const bMat = new THREE.MeshBasicMaterial({
          color: trap.severity === "high" ? 0xf43f5e : 0xe879f9,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.85,
        });
        const rMesh = new THREE.Mesh(beaconRing, bMat);
        rMesh.position.copy(this.toVec3(trap.x, trap.y, trap.z, 2.2));
        this.lensFxGroup.add(rMesh);
        this.pulseBeacons.push({ ring: rMesh, baseScale: 1.0, phase: i * 0.8 });
      }
    } else if (this.activeLens === "geotech") {
      // 3D Road-to-Site-Pad Bridge Tie Lines!
      const okLines: number[] = [];
      const warnLines: number[] = [];
      for (const tie of ev.geotech.pad_ties) {
        const p0 = this.toVec3(tie.road_x, tie.road_y, tie.road_z, 1.8);
        const p1 = this.toVec3(tie.pad_x, tie.pad_y, tie.pad_z, 1.8);
        const target = tie.cliff_warn ? warnLines : okLines;
        target.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
      }
      if (okLines.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(okLines, 3));
        this.lensFxGroup.add(
          new THREE.LineSegments(
            g,
            new THREE.LineBasicMaterial({ color: 0x10b981, transparent: true, opacity: 0.55 })
          )
        );
      }
      if (warnLines.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(warnLines, 3));
        this.lensFxGroup.add(
          new THREE.LineSegments(
            g,
            new THREE.LineBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.95 })
          )
        );
      }
    } else if (this.activeLens === "mobility") {
      // Campus Gate beacons
      const gateRing = new THREE.RingGeometry(6, 9.5, 28);
      gateRing.rotateX(-Math.PI / 2);
      const cpByNode = new Map(params.controlPoints.filter((c) => c.node_id).map((c) => [c.node_id!, c]));
      for (let i = 0; i < this.project.nodes.length; i++) {
        const nd = this.project.nodes[i];
        if (!nd.is_municipal_gate) continue;
        const z = cpByNode.get(nd.id)?.design_z ?? nd.terrain_z;
        const gm = new THREE.Mesh(
          gateRing,
          new THREE.MeshBasicMaterial({
            color: 0x10b981,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.9,
          })
        );
        gm.position.copy(this.toVec3(nd.x, nd.y, z, 2.4));
        this.lensFxGroup.add(gm);
        this.pulseBeacons.push({ ring: gm, baseScale: 1.0, phase: i * 0.7 });
      }
    }
  }

  public setExaggeration(v: number): void {
    if (Math.abs(v - this.exaggeration) < 1e-3) return;
    this.exaggeration = v;
    if (this.project) {
      this.buildStaticTerrainAndContext();
      this.buildSitePads();
      if (this.lastEval) {
        this.updateDynamicState({
          controlPoints: this.lastCps,
          evaluation: this.lastEval,
          activeLens: this.activeLens,
          selectedCorridorId: this.lastSelectedCorridorId,
          selectedEdgeId: this.lastSelectedEdgeId,
          selectedCpId: this.lastSelectedCpId,
        });
      }
    }
  }

  public setLayerVisibility(opts: {
    showContours: boolean;
    showCurtains: boolean;
    showSitePads: boolean;
    showRedlines: boolean;
  }): void {
    this.contourGroup.visible = opts.showContours;
    this.curtainGroup.visible = opts.showCurtains;
    this.sitePadGroup.visible = opts.showSitePads;
    this.redlineGroup.visible = opts.showRedlines;
  }

  public setInteractionTool(tool: "select" | "add_pi"): void {
    this.interactionTool = tool;
    this.renderer.domElement.style.cursor = tool === "add_pi" ? "crosshair" : "grab";
  }

  public setCameraMode(mode: "3d" | "2d"): void {
    const prevTarget = this.controls.target.clone();
    if (mode === "2d") {
      this.orthoCamera.position.set(prevTarget.x, 1400, prevTarget.z + 0.01);
      this.orthoCamera.zoom = 1.0;
      this.orthoCamera.updateProjectionMatrix();
      this.activeCamera = this.orthoCamera;
      this.controls.object = this.orthoCamera;
      this.controls.enableRotate = false;
      this.controls.target.set(prevTarget.x, prevTarget.y, prevTarget.z);
    } else {
      this.perspCamera.position.set(prevTarget.x + 120, prevTarget.y + 560, prevTarget.z + 640);
      this.activeCamera = this.perspCamera;
      this.controls.object = this.perspCamera;
      this.controls.enableRotate = true;
      this.controls.target.copy(prevTarget);
    }
    this.controls.update();
  }

  public flyTo(xCad: number, yCad: number, elev: number, dist = 160): void {
    const tgt = this.toVec3(xCad, yCad, elev, 2);
    if (this.activeCamera === this.orthoCamera) {
      this.orthoCamera.position.set(tgt.x, 1400, tgt.z + 0.01);
      this.orthoCamera.zoom = 2.6;
      this.orthoCamera.updateProjectionMatrix();
      this.controls.target.copy(tgt);
      this.controls.update();
      return;
    }
    const endPos = new THREE.Vector3(tgt.x + dist * 0.45, tgt.y + dist * 0.85, tgt.z + dist * 0.95);
    this.flyAnim = {
      startPos: this.perspCamera.position.clone(),
      endPos,
      startTarget: this.controls.target.clone(),
      endTarget: tgt,
      startTime: performance.now(),
      duration: 620,
    };
  }

  private updatePointer(e: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private onPointerDown = (e: PointerEvent): void => {
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
  };

  private onPointerUp = (e: PointerEvent): void => {
    const moved = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
    if (moved > 5 || e.button !== 0) return;

    this.updatePointer(e);
    this.raycaster.setFromCamera(this.pointer, this.activeCamera);

    // 1. In normal mode, prioritize CP pins
    if (this.interactionTool === "select") {
      const cpHits = this.raycaster.intersectObjects(this.pickableCps, false);
      if (cpHits.length) {
        const cp = cpHits[0].object.userData.cp as ControlPoint;
        this.callbacks.onSelectCp(cp.id);
        return;
      }
    }

    // 2. Intersect road ribbons
    const roadHits = this.raycaster.intersectObjects(this.pickableRoads, false);
    if (roadHits.length) {
      const hit = roadHits[0];
      const ud = hit.object.userData as { edgeId: string; sub: SubSegmentEval };
      if (this.interactionTool === "add_pi" && this.project) {
        const edge = this.project.edges.find((x) => x.id === ud.edgeId);
        if (edge) {
          const hitX = hit.point.x;
          const hitYCad = -hit.point.z;
          // Project onto closest dense sample station
          let bestS = edge.length_m * 0.5;
          let bestD = Infinity;
          for (const samp of edge.samples) {
            const d = Math.hypot(samp.x - hitX, samp.y - hitYCad);
            if (d < bestD) {
              bestD = d;
              bestS = samp.s;
            }
          }
          this.callbacks.onAddPIAtEdge(edge.id, bestS);
          return;
        }
      }
      this.callbacks.onSelectEdge(ud.edgeId);
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (e.buttons !== 0) {
      this.callbacks.onHover(null);
      return;
    }
    this.updatePointer(e);
    this.raycaster.setFromCamera(this.pointer, this.activeCamera);

    const cpHits = this.raycaster.intersectObjects(this.pickableCps, false);
    if (cpHits.length) {
      const cp = cpHits[0].object.userData.cp as ControlPoint;
      const cf = cp.design_z - cp.terrain_z;
      this.callbacks.onHover({
        screenX: e.clientX,
        screenY: e.clientY,
        title: `${cp.label ?? cp.id}${cp.locked ? " [已锁定]" : ""}`,
        lines: [
          `设计标高: ${cp.design_z.toFixed(2)} m`,
          `原地形高: ${cp.terrain_z.toFixed(2)} m`,
          `填挖高差: ${cf >= 0 ? "+" : ""}${cf.toFixed(2)} m (${cf >= 0 ? "填" : "挖"})`,
        ],
      });
      return;
    }

    const roadHits = this.raycaster.intersectObjects(this.pickableRoads, false);
    if (roadHits.length) {
      const sub = roadHits[0].object.userData.sub as SubSegmentEval;
      const modeLbl = sub.mode === "designed" ? "设计段" : "原地形未标段";
      const lines =
        sub.mode === "designed"
          ? [
              `设计纵坡: ${sub.signed_grade_pct >= 0 ? "+" : ""}${sub.signed_grade_pct.toFixed(2)}% · 长 ${sub.length_m.toFixed(1)}m`,
              `挖方 ${sub.cut_m3.toFixed(0)} m³ / 填方 ${sub.fill_m3.toFixed(0)} m³`,
              sub.reasons[0] ?? "满足当前国标纵坡规范",
            ]
          : [
              `原地形局部最陡: ${sub.terrain_max_local_grade_pct.toFixed(1)}% · 段长 ${sub.length_m.toFixed(1)}m`,
              this.interactionTool === "add_pi" ? "点击此处立即插入新变坡点" : "切换「沿路补点」或一键智能分坡",
            ];
      this.callbacks.onHover({
        screenX: e.clientX,
        screenY: e.clientY,
        title: `${sub.corridor_id} / ${sub.edge_id} · ${modeLbl}`,
        lines,
      });
      return;
    }

    this.callbacks.onHover(null);
  };

  private onPointerLeave = (): void => {
    this.callbacks.onHover(null);
  };

  private handleResize(): void {
    if (this.disposed) return;
    const w = Math.max(this.container.clientWidth, 300);
    const h = Math.max(this.container.clientHeight, 300);
    this.renderer.setSize(w, h);
    this.perspCamera.aspect = w / h;
    this.perspCamera.updateProjectionMatrix();
    const frustum = 680;
    const aspect = w / h;
    this.orthoCamera.left = -frustum * aspect;
    this.orthoCamera.right = frustum * aspect;
    this.orthoCamera.top = frustum;
    this.orthoCamera.bottom = -frustum;
    this.orthoCamera.updateProjectionMatrix();
  }

  private animate = (): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.animate);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const now = performance.now();

    // Smooth camera fly-to
    if (this.flyAnim) {
      const tRaw = (now - this.flyAnim.startTime) / this.flyAnim.duration;
      const t = Math.min(1, tRaw);
      const ease = 1 - Math.pow(1 - t, 3);
      this.perspCamera.position.lerpVectors(this.flyAnim.startPos, this.flyAnim.endPos, ease);
      this.controls.target.lerpVectors(this.flyAnim.startTarget, this.flyAnim.endTarget, ease);
      if (t >= 1) this.flyAnim = null;
    }

    // Animate downhill stormwater flow droplets in Hydrology lens
    for (const fp of this.flowParticles) {
      fp.phase = (fp.phase + (fp.speed * dt) / Math.max(fp.totalLen, 1)) % 1;
      const targetS = fp.phase * fp.totalLen;
      let idx = 0;
      while (idx < fp.cumLen.length - 2 && fp.cumLen[idx + 1] < targetS) idx++;
      const segLen = Math.max(fp.cumLen[idx + 1] - fp.cumLen[idx], 1e-4);
      const f = (targetS - fp.cumLen[idx]) / segLen;
      fp.mesh.position.lerpVectors(fp.pts[idx], fp.pts[idx + 1], f);
    }

    // Animate pulsing beacons (ponding traps / gates)
    const tSec = now * 0.0025;
    for (const b of this.pulseBeacons) {
      const s = b.baseScale * (1.0 + 0.55 * ((Math.sin(tSec * 2 + b.phase) + 1) * 0.5));
      b.ring.scale.set(s, s, s);
      const mat = b.ring.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.9 - 0.55 * ((Math.sin(tSec * 2 + b.phase) + 1) * 0.5);
    }

    this.controls.update();
    this.renderer.render(this.scene, this.activeCamera);

    // Project floating HTML municipal road labels
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    for (const item of this.labelElements) {
      const proj = item.worldPos.clone().project(this.activeCamera);
      if (proj.z > 1 || proj.z < -1) {
        item.el.style.display = "none";
      } else {
        item.el.style.display = "block";
        item.el.style.left = `${(proj.x * 0.5 + 0.5) * w}px`;
        item.el.style.top = `${(-proj.y * 0.5 + 0.5) * h}px`;
      }
    }
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    const dom = this.renderer.domElement;
    dom.removeEventListener("pointerdown", this.onPointerDown);
    dom.removeEventListener("pointerup", this.onPointerUp);
    dom.removeEventListener("pointermove", this.onPointerMove);
    dom.removeEventListener("pointerleave", this.onPointerLeave);
    this.controls.dispose();
    this.renderer.dispose();
    dom.remove();
    this.labelOverlay.remove();
  }
}
