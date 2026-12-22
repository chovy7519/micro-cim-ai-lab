// ============================================================================
// MAIN UI CONTROLLER: Residential Planning Oriented 3D Acoustic, Zoned Mitigation,
// BOQ Unit-Length CAPEX & Height-Opt Studio
// ============================================================================
(function() {
  const DATA = window.SITE_DATA;
  const ZIDS = ["Z0", "Z1", "Z2", "Z3", "Z4"];
  const DEFAULT_RATES = {
    vertical: 0.45, cantilever: 0.65, semi_enclosed: 1.40,
    berm: 0.16, crest: 0.12, canopy: 0.035,
    ogfc_g50: 0.35, sma_g50: 0.17, ogfc_other: 0.25, sma_other: 0.12,
  };
  let worker = null;
  let reqSeq = 0;
  let optReqSeq = 0;
  let pendingTimer = null;
  let currentParams = null;
  let floorsOverride = {};
  let heatmapMode = "abs";
  let heatmapVisible = true;
  let zSlice = 7.5;
  let sectionCfg = { enabled: false, orient: "g50", posNorm: 0.50, zMax: 56.0, nH: 56, nZ: 22, p0: [0,0], p1: [0,0] };
  let lastSolved = null;
  let snapshots = [];
  let activePreset = "S1";
  let optCfg = { targetDb: 60.0, mode: "all_floors", minFloors: 1, checkBothDayNight: true };

  function cloneZones(z) {
    const out = {};
    for (const k of ZIDS) out[k] = { bt: z[k].bt, bh: z[k].bh };
    return out;
  }
  function cloneBermZones(b) {
    return { Z0: !!b.Z0, Z1: !!b.Z1, Z2: !!b.Z2, Z3: !!b.Z3, Z4: !!b.Z4, jm: !!b.jm };
  }

  // Exact 3D self-consistent residential height overrides under Exact 3D Fermat Diffraction (every floor <= 60.0 dB in BOTH Day & Night, with Z2 barrier active)
  const PRESET_FLOORS_S4 = {
    "W1-01": 6, "W1-02": 6, "W1-03": 6, "W1-04": 6, "W1-05": 12, "W1-06": 13, "W1-07": 10, "W1-08": 10, "W1-09": 9, "W1-11": 9,
    "W2-01": 6, "W2-02": 6, "W2-03": 6, "W2-04": 10, "W2-05": 6, "W2-06": 10, "W2-07": 7, "W2-08": 10, "W2-10": 10,
    "W2-11": 7, "W2-12": 7, "W2-14": 10, "W2-15": 7, "W2-18": 10, "W2-19": 6, "W2-22": 10, "W2-24": 10, "W2-25": 10,
    "W3-01": 5, "W3-02": 5, "W3-03": 5, "W3-04": 9, "W3-05": 8, "W3-06": 4, "W3-07": 7, "W3-08": 3, "W3-10": 6,
    "W3-11": 3, "W3-13": 5, "W3-16": 10, "W3-17": 5, "W3-18": 9, "W3-21": 9, "W3-24": 8, "W3-27": 10,
    "E1-01": 7, "E1-02": 8, "E1-03": 10, "E1-05": 9, "E1-06": 8, "E1-09": 9, "E1-14": 9, "E1-18": 8
  };
  const PRESET_FLOORS_S5 = {
    "W1-01": 9, "W1-02": 9, "W1-03": 9, "W1-04": 9, "W1-09": 13,
    "W2-01": 9, "W2-02": 9, "W2-03": 9, "W2-05": 9, "W2-07": 9, "W2-11": 9, "W2-12": 9, "W2-15": 10, "W2-19": 10,
    "W3-01": 8, "W3-02": 8, "W3-03": 7, "W3-06": 6, "W3-07": 10, "W3-08": 5, "W3-10": 8, "W3-11": 4, "W3-13": 7, "W3-17": 7,
    "E1-01": 8, "E1-02": 10, "E1-05": 10, "E1-06": 10, "E1-09": 10, "E1-14": 10, "E1-18": 10
  };
  const PRESET_FLOORS_S6 = {
    "W1-01": 11, "W1-02": 11, "W1-03": 10, "W1-04": 10,
    "W3-01": 9, "W3-02": 9, "W3-03": 8, "W3-06": 7, "W3-08": 6, "W3-11": 6, "W3-13": 9, "W3-17": 9
  };

  // Spatial Zone-Targeted S1-S6 Presets (Z0-Z3 graduated barriers including Z2 toll/existing zone; Z4 interchange, Jiamin & SE ramps barrier-free)
  const PRESETS = {
    S1: {
      name: "S1 现状基准",
      over: {
        greenbelt_enabled: true, berm_h: 0, crest_screen_h: 0, canopy_h: 10.5, canopy_density: 0.72,
        berm_zones: { Z0: false, Z1: false, Z2: false, Z3: false, Z4: false, jm: false },
        g50_zones: { Z0:{bt:"none",bh:1.0}, Z1:{bt:"none",bh:1.0}, Z2:{bt:"none",bh:1.0}, Z3:{bt:"none",bh:1.0}, Z4:{bt:"none",bh:1.0} },
        jm_barrier_type: "none", jm_barrier_h: 1.0, rmp_barrier_type: "none", rmp_barrier_h: 1.0,
        pavement: "asphalt", pavement_scope: "res_core", ex_m1_scale: 1.0,
      },
      floorsOverride: {},
    },
    S2: {
      name: "S2 生态景观",
      over: {
        greenbelt_enabled: true, berm_h: 3.0, crest_screen_h: 1.5, canopy_h: 13.0, canopy_density: 0.90,
        berm_zones: { Z0: false, Z1: true, Z2: false, Z3: true, Z4: false, jm: false },
        g50_zones: { Z0:{bt:"none",bh:1.0}, Z1:{bt:"none",bh:1.0}, Z2:{bt:"none",bh:1.0}, Z3:{bt:"none",bh:1.0}, Z4:{bt:"none",bh:1.0} },
        jm_barrier_type: "none", jm_barrier_h: 1.0, rmp_barrier_type: "none", rmp_barrier_h: 1.0,
        pavement: "ogfc", pavement_scope: "res_core", ex_m1_scale: 1.0,
      },
      floorsOverride: {},
    },
    S3: {
      name: "S3 分段工程",
      over: {
        greenbelt_enabled: true, berm_h: 2.5, crest_screen_h: 1.5, canopy_h: 13.0, canopy_density: 0.88,
        berm_zones: { Z0: false, Z1: true, Z2: false, Z3: true, Z4: false, jm: false },
        g50_zones: { Z0:{bt:"vertical",bh:4.0}, Z1:{bt:"cantilever",bh:4.5}, Z2:{bt:"vertical",bh:4.0}, Z3:{bt:"vertical",bh:4.0}, Z4:{bt:"none",bh:1.0} },
        jm_barrier_type: "none", jm_barrier_h: 1.0, rmp_barrier_type: "none", rmp_barrier_h: 1.0,
        pavement: "ogfc", pavement_scope: "res_ext", ex_m1_scale: 1.0,
      },
      floorsOverride: {},
    },
    S4: {
      name: "S4 协同控高",
      over: {
        greenbelt_enabled: true, berm_h: 3.0, crest_screen_h: 1.5, canopy_h: 13.5, canopy_density: 0.90,
        berm_zones: { Z0: false, Z1: true, Z2: false, Z3: true, Z4: false, jm: false },
        g50_zones: { Z0:{bt:"vertical",bh:4.0}, Z1:{bt:"cantilever",bh:5.5}, Z2:{bt:"vertical",bh:4.0}, Z3:{bt:"cantilever",bh:4.5}, Z4:{bt:"none",bh:1.0} },
        jm_barrier_type: "none", jm_barrier_h: 1.0, rmp_barrier_type: "none", rmp_barrier_h: 1.0,
        pavement: "ogfc", pavement_scope: "res_ext", ex_m1_scale: 1.0,
      },
      floorsOverride: PRESET_FLOORS_S4,
    },
    S5: {
      name: "S5 核心保容（推荐）",
      over: {
        greenbelt_enabled: true, berm_h: 3.5, crest_screen_h: 1.5, canopy_h: 14.5, canopy_density: 0.95,
        berm_zones: { Z0: false, Z1: true, Z2: false, Z3: true, Z4: false, jm: false },
        g50_zones: { Z0:{bt:"cantilever",bh:4.5}, Z1:{bt:"semi_enclosed",bh:5.5}, Z2:{bt:"vertical",bh:4.5}, Z3:{bt:"cantilever",bh:5.5}, Z4:{bt:"none",bh:1.0} },
        jm_barrier_type: "none", jm_barrier_h: 1.0, rmp_barrier_type: "none", rmp_barrier_h: 1.0,
        pavement: "ogfc", pavement_scope: "res_ext", ex_m1_scale: 1.0,
      },
      floorsOverride: PRESET_FLOORS_S5,
    },
    S6: {
      name: "S6 极致保容",
      over: {
        greenbelt_enabled: true, berm_h: 4.0, crest_screen_h: 2.5, canopy_h: 14.5, canopy_density: 0.95,
        berm_zones: { Z0: false, Z1: true, Z2: false, Z3: true, Z4: false, jm: false },
        g50_zones: { Z0:{bt:"cantilever",bh:5.0}, Z1:{bt:"semi_enclosed",bh:6.5}, Z2:{bt:"semi_enclosed",bh:6.5}, Z3:{bt:"semi_enclosed",bh:5.5}, Z4:{bt:"none",bh:1.0} },
        jm_barrier_type: "none", jm_barrier_h: 1.0, rmp_barrier_type: "none", rmp_barrier_h: 1.0,
        pavement: "ogfc", pavement_scope: "res_ext", ex_m1_scale: 1.0,
      },
      floorsOverride: PRESET_FLOORS_S6,
    },
  };

  function periodDefaults(period) {
    if (period === "night") {
      return {
        period: "night", g50_flow: 1550, g50_heavy_pct: 36, g50_med_pct: 12, g50_speed: 75,
        jm_flow: 850, jm_heavy_pct: 2, jm_med_pct: 5, jm_speed: 70,
        rmp_flow: 400, rmp_heavy_pct: 16, rmp_med_pct: 10, rmp_speed: 45,
      };
    }
    if (period === "peak") {
      return {
        period: "peak", g50_flow: 5800, g50_heavy_pct: 10, g50_med_pct: 10, g50_speed: 75,
        jm_flow: 5400, jm_heavy_pct: 2, jm_med_pct: 6, jm_speed: 60,
        rmp_flow: 1850, rmp_heavy_pct: 5, rmp_med_pct: 8, rmp_speed: 40,
      };
    }
    return {
      period: "day", g50_flow: 4500, g50_heavy_pct: 12, g50_med_pct: 10, g50_speed: 80,
      jm_flow: 4000, jm_heavy_pct: 2, jm_med_pct: 6, jm_speed: 70,
      rmp_flow: 1300, rmp_heavy_pct: 6, rmp_med_pct: 8, rmp_speed: 45,
    };
  }

  function makeInitParams() {
    return Object.assign(periodDefaults("day"), {
      toll_enabled: true, etc_ratio: 0.72, accel_intensity: 0.50,
      pavement: "asphalt", pavement_scope: "res_core", night_inversion: true,
      g50_barrier_type: "none", g50_barrier_h: 1.0, g50_barrier_abs: 0.75,
      g50_zones: cloneZones(PRESETS.S1.over.g50_zones),
      jm_barrier_type: "none",  jm_barrier_h: 1.0,  jm_barrier_abs: 0.75,
      rmp_barrier_type: "none", rmp_barrier_h: 1.0, rmp_barrier_abs: 0.75,
      greenbelt_enabled: true, berm_h: 0.0, crest_screen_h: 0.0, canopy_h: 10.5, canopy_density: 0.72,
      berm_zones: cloneBermZones(PRESETS.S1.over.berm_zones),
      unit_rates: Object.assign({}, DEFAULT_RATES),
      podium_h: 6.0, ex_m1_scale: 1.0,
    });
  }

  function computeSectionEndpoints() {
    const t = sectionCfg.posNorm;
    if (sectionCfg.orient === "g50") {
      const cx = -1020 + t * 1650;
      const cy = -720 + t * 610;
      sectionCfg.p0 = [cx - (-0.348) * 180, cy - 0.937 * 180];
      sectionCfg.p1 = [cx + (-0.348) * 440, cy + 0.937 * 440];
    } else {
      const cy = 820 - t * 920;
      const cx = 690 + t * 440;
      sectionCfg.p0 = [cx + 0.895 * 110, cy + 0.446 * 110];
      sectionCfg.p1 = [cx - 0.895 * 560, cy - 0.446 * 560];
    }
  }

  function $(id) { return document.getElementById(id); }

  function updateColorbarLabel() {
    const bar = $("cb-grad"), minEl = $("cb-min"), midEl = $("cb-mid"), maxEl = $("cb-max");
    if (heatmapMode === "abs") {
      bar.style.background = "linear-gradient(90deg, #1b7837, #5aae61, #a6dba0, #fee08b, #fdae61, #f46d43, #d73027, #a50026)";
      minEl.textContent = "40 dB"; midEl.textContent = "60 dB"; maxEl.textContent = "80 dB(A)";
    } else if (heatmapMode === "delta_toll") {
      bar.style.background = "linear-gradient(90deg, #3b82f6, #f8fafc, #f97316, #dc2626)";
      minEl.textContent = "-1.5"; midEl.textContent = "收费站 ΔL"; maxEl.textContent = "+4.5 dB";
    } else if (heatmapMode === "delta_tree") {
      bar.style.background = "linear-gradient(90deg, #f8fafc, #86efac, #16a34a, #064e3b)";
      minEl.textContent = "0 dB"; midEl.textContent = "0-树木净降噪"; maxEl.textContent = "-5.5 dB";
    } else {
      bar.style.background = "linear-gradient(90deg, #1e3a8a, #0ea5e9, #f8fafc, #f97316)";
      minEl.textContent = "-12 dB"; midEl.textContent = "相对S1 ΔL"; maxEl.textContent = "+4 dB";
    }
  }

  function syncControlsFromParams() {
    const map = [
      ["sl-g50-flow", "val-g50-flow", currentParams.g50_flow, v => `${Math.round(v)} 辆/h`],
      ["sl-g50-hv",   "val-g50-hv",   currentParams.g50_heavy_pct, v => `${v.toFixed(0)}%`],
      ["sl-g50-spd",  "val-g50-spd",  currentParams.g50_speed, v => `${Math.round(v)} km/h`],
      ["sl-jm-flow",  "val-jm-flow",  currentParams.jm_flow, v => `${Math.round(v)} 辆/h`],
      ["sl-jm-hv",    "val-jm-hv",    currentParams.jm_heavy_pct, v => `${v.toFixed(0)}%`],
      ["sl-jm-spd",   "val-jm-spd",   currentParams.jm_speed, v => `${Math.round(v)} km/h`],
      ["sl-rmp-flow", "val-rmp-flow", currentParams.rmp_flow, v => `${Math.round(v)} 辆/h`],
      ["sl-etc",      "val-etc",      Math.round(currentParams.etc_ratio * 100), v => `${v}%`],
      ["sl-accel",    "val-accel",    currentParams.accel_intensity, v => `${v.toFixed(2)}x`],
      ["sl-jm-bh",    "val-jm-bh",    currentParams.jm_barrier_h, v => `${v.toFixed(1)} m`],
      ["sl-rmp-bh",   "val-rmp-bh",   currentParams.rmp_barrier_h, v => `${v.toFixed(1)} m`],
      ["sl-berm-h",   "val-berm-h",   currentParams.berm_h, v => `${v.toFixed(1)} m`],
      ["sl-crest-h",  "val-crest-h",  currentParams.crest_screen_h, v => `${v.toFixed(1)} m`],
      ["sl-canopy-h", "val-canopy-h", currentParams.canopy_h, v => `${v.toFixed(1)} m`],
      ["sl-canopy-d", "val-canopy-d", Math.round(currentParams.canopy_density * 100), v => `${v}%`],
      ["sl-exm1-sc",  "val-exm1-sc",  Math.round(currentParams.ex_m1_scale * 100), v => v < 5 ? "0% (拆除对照)" : `${v}% (${v === 100 ? "现状实景" : (v > 100 ? "更新提容" : "减低对照")})`],
    ];
    for (const [sid, vid, val, fmt] of map) {
      if ($(sid)) $(sid).value = val;
      if ($(vid)) $(vid).textContent = fmt(val);
    }
    $("chk-toll").checked = currentParams.toll_enabled;
    $("chk-inv").checked  = currentParams.night_inversion;
    $("sel-pav").value    = currentParams.pavement;
    if ($("sel-pav-scope")) $("sel-pav-scope").value = currentParams.pavement_scope || "res_core";
    $("sel-jm-bt").value  = currentParams.jm_barrier_type;
    $("sel-rmp-bt").value = currentParams.rmp_barrier_type;

    // Sync 5-Zone HW barrier controls
    for (const z of ZIDS) {
      const cfg = currentParams.g50_zones[z] || { bt: "none", bh: 1.0 };
      const sel = document.querySelector(`[data-zbt="${z}"]`);
      const sl = document.querySelector(`[data-zbh="${z}"]`);
      const hv = document.querySelector(`[data-zhv="${z}"]`);
      const row = document.querySelector(`[data-zrow="${z}"]`);
      if (sel) sel.value = cfg.bt;
      if (sl) { sl.value = cfg.bh; sl.disabled = (cfg.bt === "none"); }
      if (hv) hv.textContent = `${Number(cfg.bh).toFixed(1)}m`;
      if (row) row.classList.toggle("zone-active", cfg.bt !== "none");
    }

    // Sync berm zone checkboxes
    const bmz = currentParams.berm_zones || {};
    for (const k of ["Z1", "Z3", "Z2", "jm"]) {
      const el = $(`chk-bm-${k}`);
      if (el) el.checked = !!bmz[k];
    }

    // Sync editable unit rates
    const ur = currentParams.unit_rates || DEFAULT_RATES;
    if ($("rate-vertical"))   $("rate-vertical").value   = ur.vertical;
    if ($("rate-cantilever")) $("rate-cantilever").value = ur.cantilever;
    if ($("rate-semi"))       $("rate-semi").value       = ur.semi_enclosed;
    if ($("rate-berm"))       $("rate-berm").value       = ur.berm;
    if ($("rate-crest"))      $("rate-crest").value      = ur.crest;
    if ($("rate-ogfc"))       $("rate-ogfc").value       = ur.ogfc_g50;

    document.querySelectorAll("[data-period]").forEach(b => b.classList.toggle("active", b.dataset.period === currentParams.period));
    document.querySelectorAll("[data-podium]").forEach(b => b.classList.toggle("active", Number(b.dataset.podium) === currentParams.podium_h));
    document.querySelectorAll("[data-preset]").forEach(b => b.classList.toggle("active", b.dataset.preset === activePreset));
    const gMode = !currentParams.greenbelt_enabled ? "bare" : ((currentParams.berm_h > 0.2 || currentParams.crest_screen_h > 0.2 || currentParams.canopy_h > 11.2) ? "upgrade" : "existing");
    document.querySelectorAll("[data-greenmode]").forEach(b => b.classList.toggle("active", b.dataset.greenmode === gMode));
  }

  function scheduleSolve(immediate = false, includeGrid = true) {
    if (pendingTimer) clearTimeout(pendingTimer);
    const run = () => {
      if (!worker) return;
      computeSectionEndpoints();
      const id = ++reqSeq;
      $("solver-status").textContent = "求解中...";
      worker.postMessage({
        type: "SOLVE",
        reqId: id,
        params: currentParams,
        floorsOverride,
        heatmapMode,
        zSlice,
        sectionCfg,
        computeGrid: includeGrid && heatmapVisible,
      });
    };
    if (immediate) run(); else pendingTimer = setTimeout(run, 45);
  }

  function renderBOQ(cb) {
    if (!cb) return;
    const btShort = { none: "无", vertical: "直", cantilever: "折", semi_enclosed: "半罩" };
    // Update Tab 2 per-zone cost badges & header
    if ($("lbl-g50-bar-len")) $("lbl-g50-bar-len").textContent = `实建 ${cb.g50BarLen}m / 3137m`;
    if ($("lbl-berm-len"))    $("lbl-berm-len").textContent    = `实建 ${cb.bermLen} m`;
    if ($("val-pav-len"))     $("val-pav-len").textContent     = `${cb.pavLen} m`;

    const activeZoneTags = [];
    for (const zi of (cb.g50ZoneItems || [])) {
      const cEl = document.querySelector(`[data-zcost="${zi.id}"]`);
      if (cEl) {
        cEl.textContent = `${zi.cost}万`;
        cEl.style.color = zi.cost > 0 ? "var(--accent)" : "var(--text-muted)";
      }
      if (zi.bt !== "none") activeZoneTags.push(`${zi.id}${btShort[zi.bt]}${zi.bh.toFixed(1)}`);
    }

    if ($("boq-summary-tag")) {
      $("boq-summary-tag").textContent = cb.total === 0
        ? "展开参考"
        : `屏${cb.g50BarLen}m · 仅供参考`;
    }

    const tbl = $("tbl-boq");
    if (tbl) {
      const g50Desc = activeZoneTags.length ? `<br><small style="color:var(--text-muted);font-weight:400">${activeZoneTags.join(" / ")}</small>` : "";
      tbl.innerHTML = [
        `<tr><td>南侧高速分段声屏障${g50Desc}</td><td>${cb.g50BarLen.toLocaleString()} m</td><td>${cb.g50Bar.toLocaleString()}</td></tr>`,
        `<tr><td>临住区土丘与绿带</td><td>${cb.bermLen.toLocaleString()} m</td><td>${cb.landscape.toLocaleString()}</td></tr>`,
        `<tr><td>分段低噪路面 (${currentParams.pavement.toUpperCase()})</td><td>${cb.pavLen.toLocaleString()} m</td><td>${cb.pavement.toLocaleString()}</td></tr>`,
        `<tr><td>东侧高架/立交声屏障</td><td>${cb.jmRmpBarLen.toLocaleString()} m</td><td>${cb.jmRmpBar.toLocaleString()}</td></tr>`,
        `<tr style="background:var(--accent-soft)"><td><b>估算参考合计</b></td><td><b>—</b></td><td><b style="color:var(--accent)">约 ${cb.total.toLocaleString()} 万</b></td></tr>`,
      ].join("");
    }
    const sw = $("boq-saved-wrap");
    if (sw) {
      if (cb.savedVsFull > 50) {
        sw.innerHTML = `<div class="boq-saved-pill">相对全线一刀切约省 ${(100 * cb.savedVsFull / Math.max(1, cb.fullUniformEst)).toFixed(0)}%（仅作相对比选参考）</div>`;
      } else {
        sw.innerHTML = "";
      }
    }
  }

  function renderTrimmedTable(res) {
    const tbody = $("tbl-trimmed");
    const tag = $("trim-count-tag");
    const selIdx = AcousticScene3D.getSelectedBldgIdx();
    const trimmed = res.bldgStats
      .filter(s => s.tp === 1 && s.flDelta !== 0)
      .sort((a, b) => (a.flDelta - b.flDelta) || a.id.localeCompare(b.id));

    tag.textContent = trimmed.length ? `${trimmed.length}栋调整 · 点击飞镜` : `0栋调整 · 原规划层高`;

    if (!trimmed.length) {
      const over60 = res.kpi.resBldgCount - res.kpi.bldgsAllUnder60;
      const msg = over60 > 0
        ? `当前未控高（<b>${over60} 栋</b>存在 &gt;60 dB 楼层），可切换 S4–S6 或在「建筑规划」一键反算`
        : `原规划层高下全部 138 栋均已 ≤60.0 dB，无需控高`;
      tbody.innerHTML = `<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:7px 4px;line-height:1.45">${msg}</td></tr>`;
      return;
    }

    tbody.innerHTML = trimmed.map(s => {
      const pkCol = s.max <= 60.0 ? "#15803d" : (s.max <= 65.0 ? "#d97706" : "#dc2626");
      const selCls = s.idx === selIdx ? " selected" : "";
      const gfaStr = `${s.gfaDelta >= 0 ? "+" : ""}${s.gfaDelta.toLocaleString()}㎡`;
      return `<tr class="trim-row${selCls}" data-bidx="${s.idx}">`
        + `<td>${s.id}</td>`
        + `<td>${s.origFl}→<b>${s.fl}F</b></td>`
        + `<td style="color:var(--text-sub)">${gfaStr}</td>`
        + `<td style="color:${pkCol};font-weight:700">${s.max.toFixed(1)}</td>`
        + `</tr>`;
    }).join("");

    tbody.querySelectorAll(".trim-row").forEach(tr => {
      tr.addEventListener("click", () => {
        const bIdx = parseInt(tr.dataset.bidx, 10);
        if (!isNaN(bIdx)) focusBuildingByIndex(bIdx, true);
      });
    });
  }

  function focusBuildingByIndex(bIdx, flyCamera = true) {
    if (bIdx < 0 || bIdx >= DATA.buildings.length) return;
    AcousticScene3D.selectBuilding(bIdx, flyCamera);
    renderSelectedBuilding(bIdx);
    if (lastSolved) renderTrimmedTable(lastSolved);
    if (flyCamera && $("bldg-inspector-body")) {
      $("bldg-inspector-body").scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    const b = DATA.buildings[bIdx];
    const st = lastSolved ? lastSolved.bldgStats[bIdx] : null;
    const fl = st ? st.wFl : 1;
    const zb = b.pod ? currentParams.podium_h : b.zb;
    const z = zb + (fl - 0.5) * b.fh;
    const pr = b.pr && b.pr.length ? b.pr[0] : b.c;
    worker.postMessage({
      type: "PROBE",
      x: pr[0], y: pr[1], z,
      params: currentParams,
      floorsOverride,
      bldgIdx: bIdx,
    });
  }

  function renderKPIs(res) {
    const k = res.kpi;
    const isNight = currentParams.period === "night";
    const s1Base = k.s1BaseMean != null ? k.s1BaseMean : (isNight ? 58.0 : 60.4);
    const dVsS1 = k.resMean - s1Base;

    // KPI 1: Primary Class-2 compliance rate
    const p2El = $("kpi-pass2");
    p2El.textContent = `${k.pass2Pct.toFixed(1)}%`;
    p2El.style.color = k.pass2Pct >= 99.9 ? "var(--ok)" : (k.pass2Pct >= (isNight ? 50 : 80) ? "var(--accent)" : (k.pass2Pct >= (isNight ? 20 : 60) ? "var(--warn)" : "var(--danger)"));
    $("kpi-pass2-sub").textContent = isNight
      ? `≤60dB ${k.pass60Pct.toFixed(1)}% · 4a ${k.pass4aPct.toFixed(1)}%`
      : `${k.bldgsAllUnder60}/${k.resBldgCount}栋≤60 · 4a ${k.pass4aPct.toFixed(0)}%`;

    // KPI 2: Site mean / peak dB
    $("kpi-mean").textContent = `${k.resMean.toFixed(1)} / ${k.resMax.toFixed(1)}`;
    $("kpi-mean").style.color = k.resMax <= 60.0 ? "var(--ok)" : (k.resMean <= 55.0 ? "var(--accent)" : (k.resMean <= 60.0 ? "var(--warn)" : "var(--danger)"));
    $("kpi-delta").textContent = `较 S1: ${dVsS1 >= 0 ? "+" : ""}${dVsS1.toFixed(1)} dB · ${k.resFloors}层`;

    // KPI 3: Residential GFA retention & height control
    $("kpi-gfa").textContent = `${k.gfaRetainPct.toFixed(1)}%`;
    $("kpi-gfa").style.color = k.gfaRetainPct >= 93 ? "var(--ok)" : (k.gfaRetainPct >= 86 ? "var(--accent-2)" : "var(--warn)");
    const flD = k.floorsDelta === 0 ? "0栋调整" : `调${k.trimmedCount}栋(${k.floorsDelta >= 0 ? "+" : ""}${k.floorsDelta}层)`;
    $("kpi-gfa-sub").textContent = `${(k.gfaCur / 1e4).toFixed(2)}/${(k.gfaOrig / 1e4).toFixed(2)}万㎡ · ${flD}`;

    // KPI 4: Cost Estimate Reference (kept humble & paired with built meters; detailed BOQ & custom rates remain at bottom)
    const cb = k.capexBreakdown;
    const capEl = $("kpi-capex");
    if (capEl) {
      capEl.textContent = cb.total === 0 ? "0 万" : `~${cb.total.toLocaleString()} 万`;
      capEl.style.color = cb.total === 0 ? "var(--text-main)" : (cb.total <= 5000 ? "var(--ok)" : (cb.total <= 7000 ? "var(--accent)" : "var(--warn)"));
    }
    if ($("kpi-capex-sub")) {
      const barTotLen = cb.g50BarLen + cb.jmRmpBarLen;
      $("kpi-capex-sub").textContent = barTotLen > 0 || cb.bermLen > 0
        ? `屏 ${barTotLen.toLocaleString()}m · 土丘 ${cb.bermLen.toLocaleString()}m`
        : `现状无新增工程措施`;
    }

    renderBOQ(cb);

    // Class-2 Noise Level Distribution Stacked Bar
    const c2 = k.class2Bands || [0, 0, 0, 0];
    const tot = Math.max(1, c2[0] + c2[1] + c2[2] + c2[3]);
    $("c2-b1").style.width = `${100 * c2[0] / tot}%`;
    $("c2-b2").style.width = `${100 * c2[1] / tot}%`;
    $("c2-b3").style.width = `${100 * c2[2] / tot}%`;
    $("c2-b4").style.width = `${100 * c2[3] / tot}%`;
    $("c2-t1").textContent = `≤50dB(夜达标): ${c2[0]}层`;
    $("c2-t2").textContent = `50-60dB(昼达标): ${c2[1]}层`;
    $("c2-t3").textContent = `60-65dB(轻超): ${c2[2]}层`;
    $("c2-t4").textContent = `>65dB(重超): ${c2[3]}层`;
    $("c2-bldg-tag").textContent = `全层≤60: ${k.bldgsAllUnder60}/${k.resBldgCount}栋`;

    renderTrimmedTable(res);

    // Cluster summary table
    const clBody = $("tbl-clusters");
    clBody.innerHTML = ["W1", "W2", "W3", "E1", "E2", "N1", "EX-M1", "EX-M2", "EX-M3"].map(c => {
      const o = k.clusters[c] || { mean: 0, max: 0, pass2Pct: 0 };
      const pkCol = o.max <= 60.0 ? "#15803d" : (o.mean <= 60.0 ? "#d97706" : "#dc2626");
      const tag = c.startsWith("EX-") ? `${c} <small style="color:var(--text-muted)">现状</small>` : c;
      return `<tr><td>${tag}</td><td>${o.mean.toFixed(1)}</td><td style="color:${pkCol};font-weight:700">${o.max.toFixed(1)}</td><td>${o.pass2Pct.toFixed(0)}%</td></tr>`;
    }).join("");

    const scBody = $("tbl-sunken");
    scBody.innerHTML = res.vacantRes.map(v =>
      `<tr><td style="color:#334155;font-weight:700">${v.id} 现状区</td><td>${v.z75.toFixed(1)} dB</td><td>${v.z18.toFixed(1)} dB</td><td>${v.id === "EX-M1" ? "前排临路" : "二排受遮"}</td></tr>`
    ).join("");

    const selIdx = AcousticScene3D.getSelectedBldgIdx();
    if (selIdx >= 0) renderSelectedBuilding(selIdx);
  }

  function renderSelectedBuilding(bIdx) {
    if (!lastSolved || bIdx < 0) return;
    const b = DATA.buildings[bIdx];
    const st = lastSolved.bldgStats[bIdx];
    const fls = lastSolved.bldgFloors[bIdx];
    const isNight = currentParams.period === "night";
    $("bldg-inspector-empty").style.display = "none";
    $("bldg-inspector-body").style.display = "block";

    const roleLbl = b.tp === 1 ? "规划住宅" : (b.tp === 2 ? "现状建筑" : "社区公建");
    $("bi-title").textContent = `${b.id} (${b.cl} · ${roleLbl})`;
    const flInfo = st.flDelta !== 0
      ? `原${st.origFl}F→现${st.fl}F (${st.gfaDelta >= 0 ? "+" : ""}${st.gfaDelta.toLocaleString()}㎡)`
      : `原规划 ${st.fl}F (${(st.area * st.fl).toLocaleString()}㎡)`;
    $("bi-meta").textContent = `距高速 ${b.dg}m | 距高架 ${b.dj}m | ${flInfo} | 峰 ${st.wFl}F (${st.max.toFixed(1)} dB)`;
    $("sl-single-fl").value = st.fl;
    $("val-single-fl").textContent = `${st.fl}F (${(st.fl * b.fh).toFixed(0)}m)`;
    $("btn-single-opt").style.display = (b.tp === 1) ? "block" : "none";

    const chart = $("bi-floors");
    let html = "";
    for (let f = 0; f < fls.length; f++) {
      const v = fls[f];
      const pct = Math.min(100, Math.max(8, (v - 38) / 40 * 100));
      const col = v <= 50 ? "#16a34a" : (v <= 55 ? "#65a30d" : (v <= 60 ? "#eab308" : (v <= 65 ? "#f97316" : "#dc2626")));
      let badgeCls = "ok", badgeTxt = "达标";
      if (isNight) {
        if (v <= 50.0) { badgeCls = "ok"; badgeTxt = "2类夜"; }
        else if (v <= 60.0) { badgeCls = "warn"; badgeTxt = "≤60"; }
        else { badgeCls = "over"; badgeTxt = "超60"; }
      } else {
        if (v <= 60.0) { badgeCls = "ok"; badgeTxt = "2类昼"; }
        else { badgeCls = "over"; badgeTxt = "超60"; }
      }
      html += `<div class="fl-row"><span class="fl-lbl">${f+1}F</span><div class="fl-bar-wrap"><div class="fl-bar" style="width:${pct}%;background:${col}"></div></div><span class="fl-val" style="color:${col}">${v.toFixed(1)}</span><span class="fl-badge ${badgeCls}">${badgeTxt}</span></div>`;
    }
    chart.innerHTML = html;
  }

  function renderSnapshots() {
    const body = $("tbl-snapshots");
    if (!snapshots.length) {
      body.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-muted)">点击「保存方案快照」记录多组对比</td></tr>`;
      return;
    }
    body.innerHTML = snapshots.map(s =>
      `<tr><td>${s.label}</td><td><b>${s.pass2}%</b></td><td>${s.mean}/${s.max}</td><td>${s.gfaPct}%</td><td>${s.barLen}</td></tr>`
    ).join("");
  }

  function exportCSV() {
    if (!lastSolved) return;
    const lim2 = currentParams.period === "night" ? 50.0 : 60.0;
    const lim4a = currentParams.period === "night" ? 55.0 : 70.0;
    const cb = lastSolved.kpi.capexBreakdown;
    const rows = [[
      "building_id", "cluster", "type", "orig_floors", "opt_floors", "floor_delta",
      "area_m2", "gfa_delta_m2", "floor", "Lp_dBA", "pass_class2", "pass_class4a",
      "capex_total_wan", "g50_bar_len_m", "berm_len_m", "pav_len_m"
    ]];
    for (let i = 0; i < DATA.buildings.length; i++) {
      const b = DATA.buildings[i];
      const st = lastSolved.bldgStats[i];
      const arr = lastSolved.bldgFloors[i];
      const tpName = b.tp === 1 ? "residential" : (b.tp === 2 ? "existing" : "public");
      for (let f = 0; f < arr.length; f++) {
        const lp = arr[f];
        rows.push([
          b.id, b.cl, tpName, st.origFl, st.fl, st.flDelta,
          st.area, st.gfaDelta, f + 1, lp.toFixed(2),
          lp <= lim2 ? 1 : 0, lp <= lim4a ? 1 : 0,
          cb.total, cb.g50BarLen, cb.bermLen, cb.pavLen
        ]);
      }
    }
    const csv = "\uFEFF" + rows.map(r => r.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `住区精准降噪与控高明细_${activePreset}_${currentParams.period}.csv`;
    a.click();
  }

  function runAutoHeightOptimization(singleBldgIdx = -1, overrideCfg = null) {
    if (!worker) return;
    const cfg = Object.assign({}, optCfg, overrideCfg || {});
    const reqId = ++optReqSeq;
    $("solver-status").textContent = singleBldgIdx >= 0 ? "本栋控高反算中..." : "全区控高反算中...";
    if (singleBldgIdx < 0) {
      $("btn-auto-opt").disabled = true;
      $("opt-result-box").innerHTML = `正在以 <b>≤${cfg.targetDb} dB</b> (${cfg.mode === "all_floors" ? "每层峰值" : "单栋均值"}) 执行三维遮挡自洽迭代求解...`;
    }
    worker.postMessage({
      type: "AUTO_OPT_HEIGHTS",
      reqId,
      params: currentParams,
      currentFloorsOverride: floorsOverride,
      targetDb: cfg.targetDb,
      mode: cfg.mode,
      minFloors: singleBldgIdx >= 0 ? 1 : cfg.minFloors,
      checkBothDayNight: cfg.checkBothDayNight,
      singleBldgIdx,
    });
  }

  function bindEvents() {
    // Tabs
    document.querySelectorAll(".tab-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
        document.querySelectorAll(".tab-pane").forEach(p => p.classList.remove("active"));
        btn.classList.add("active");
        $("tab-" + btn.dataset.tab).classList.add("active");
      });
    });

    // Presets S1..S6 (deep-clones g50_zones & berm_zones & floorsOverride!)
    document.querySelectorAll("[data-preset]").forEach(btn => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.preset;
        const preset = PRESETS[key];
        if (!preset) return;
        activePreset = key;
        const prevPod = currentParams.podium_h;
        Object.assign(currentParams, preset.over, {
          g50_zones: cloneZones(preset.over.g50_zones),
          berm_zones: cloneBermZones(preset.over.berm_zones),
        });
        floorsOverride = Object.assign({}, preset.floorsOverride || {});
        const nTrim = Object.keys(floorsOverride).length;
        $("opt-result-box").innerHTML = nTrim > 0
          ? `已加载 <b>${preset.name}</b> 分段精准降噪与控高表（调整 <b>${nTrim} 栋</b>住宅，实现 138 栋全层昼夜 ≤60.0 dB）。`
          : `已加载 <b>${preset.name}</b>（全部 138 栋住宅保持原规划层高，未进行控高削减）。`;
        syncControlsFromParams();
        AcousticScene3D.syncParams3D(currentParams, floorsOverride, prevPod);
        scheduleSolve(true, true);
      });
    });

    // Period switcher
    document.querySelectorAll("[data-period]").forEach(btn => {
      btn.addEventListener("click", () => {
        Object.assign(currentParams, periodDefaults(btn.dataset.period));
        syncControlsFromParams();
        scheduleSolve(true, true);
      });
    });

    // Sliders binding helper
    function bindSlider(id, key, scale = 1, rebuild3D = false, autoBermZone = false) {
      const el = $(id);
      if (!el) return;
      el.addEventListener("input", () => {
        activePreset = "CUSTOM";
        const prevPod = currentParams.podium_h;
        currentParams[key] = parseFloat(el.value) * scale;
        // If user raises berm/crest height from 0 while all berm zones are unchecked, automatically enable residential Z1+Z3!
        if (autoBermZone && currentParams[key] > 0.05) {
          const bmz = currentParams.berm_zones;
          if (!bmz.Z1 && !bmz.Z2 && !bmz.Z3 && !bmz.jm) {
            bmz.Z1 = true; bmz.Z3 = true;
          }
        }
        syncControlsFromParams();
        if (rebuild3D) AcousticScene3D.syncParams3D(currentParams, floorsOverride, prevPod);
        scheduleSolve(false, true);
      });
    }
    bindSlider("sl-g50-flow", "g50_flow");
    bindSlider("sl-g50-hv",   "g50_heavy_pct");
    bindSlider("sl-g50-spd",  "g50_speed");
    bindSlider("sl-jm-flow",  "jm_flow");
    bindSlider("sl-jm-hv",    "jm_heavy_pct");
    bindSlider("sl-jm-spd",   "jm_speed");
    bindSlider("sl-rmp-flow", "rmp_flow");
    bindSlider("sl-etc",      "etc_ratio", 0.01);
    bindSlider("sl-accel",    "accel_intensity");
    bindSlider("sl-jm-bh",    "jm_barrier_h",  1, true);
    bindSlider("sl-rmp-bh",   "rmp_barrier_h", 1, true);
    bindSlider("sl-berm-h",   "berm_h",        1, true, true);
    bindSlider("sl-crest-h",  "crest_screen_h",1, true, true);
    bindSlider("sl-canopy-h", "canopy_h",      1, true);
    bindSlider("sl-canopy-d", "canopy_density",0.01, true);
    bindSlider("sl-exm1-sc",  "ex_m1_scale",   0.01, true);

    $("chk-toll").addEventListener("change", e => { currentParams.toll_enabled = e.target.checked; scheduleSolve(true, true); });
    $("chk-inv").addEventListener("change",  e => { currentParams.night_inversion = e.target.checked; scheduleSolve(true, true); });
    $("sel-pav").addEventListener("change",  e => { activePreset = "CUSTOM"; currentParams.pavement = e.target.value; syncControlsFromParams(); scheduleSolve(true, true); });
    if ($("sel-pav-scope")) {
      $("sel-pav-scope").addEventListener("change", e => {
        activePreset = "CUSTOM";
        currentParams.pavement_scope = e.target.value;
        syncControlsFromParams();
        scheduleSolve(true, true);
      });
    }

    // 5-Zone HW Segmented Barrier Controls!
    document.querySelectorAll("[data-zbt]").forEach(sel => {
      sel.addEventListener("change", () => {
        activePreset = "CUSTOM";
        const z = sel.dataset.zbt;
        const bt = sel.value;
        const cur = currentParams.g50_zones[z];
        cur.bt = bt;
        if (bt === "none") cur.bh = 1.0;
        else if (cur.bh < 2.5) cur.bh = bt === "semi_enclosed" ? 5.5 : (bt === "cantilever" ? 4.5 : 4.0);
        syncControlsFromParams();
        AcousticScene3D.syncParams3D(currentParams, floorsOverride, currentParams.podium_h);
        scheduleSolve(true, true);
      });
    });
    document.querySelectorAll("[data-zbh]").forEach(sl => {
      sl.addEventListener("input", () => {
        activePreset = "CUSTOM";
        const z = sl.dataset.zbh;
        currentParams.g50_zones[z].bh = parseFloat(sl.value);
        syncControlsFromParams();
        AcousticScene3D.syncParams3D(currentParams, floorsOverride, currentParams.podium_h);
        scheduleSolve(false, true);
      });
    });

    function applyHwZonesQuick(zonesObj) {
      activePreset = "CUSTOM";
      currentParams.g50_zones = cloneZones(zonesObj);
      syncControlsFromParams();
      AcousticScene3D.syncParams3D(currentParams, floorsOverride, currentParams.podium_h);
      scheduleSolve(true, true);
    }
    $("btn-z-smart").addEventListener("click", () => applyHwZonesQuick({
      Z0:{bt:"vertical",bh:4.0}, Z1:{bt:"cantilever",bh:5.5}, Z2:{bt:"vertical",bh:4.0}, Z3:{bt:"cantilever",bh:4.5}, Z4:{bt:"none",bh:1.0}
    }));
    $("btn-z-core").addEventListener("click", () => applyHwZonesQuick({
      Z0:{bt:"cantilever",bh:4.5}, Z1:{bt:"semi_enclosed",bh:5.5}, Z2:{bt:"vertical",bh:4.5}, Z3:{bt:"cantilever",bh:5.5}, Z4:{bt:"none",bh:1.0}
    }));
    $("btn-z-uniform").addEventListener("click", () => {
      const z1 = currentParams.g50_zones.Z1;
      const bt = z1.bt === "none" ? "cantilever" : z1.bt;
      const bh = z1.bt === "none" ? 5.5 : z1.bh;
      applyHwZonesQuick({ Z0:{bt,bh}, Z1:{bt,bh}, Z2:{bt,bh}, Z3:{bt,bh}, Z4:{bt,bh} });
    });
    $("btn-z-clear").addEventListener("click", () => applyHwZonesQuick({
      Z0:{bt:"none",bh:1.0}, Z1:{bt:"none",bh:1.0}, Z2:{bt:"none",bh:1.0}, Z3:{bt:"none",bh:1.0}, Z4:{bt:"none",bh:1.0}
    }));

    function bindBarrierType(selId, typeKey, hKey) {
      $(selId).addEventListener("change", e => {
        activePreset = "CUSTOM";
        const v = e.target.value;
        currentParams[typeKey] = v;
        if (v === "none") currentParams[hKey] = 1.0;
        else if (currentParams[hKey] < 2.5) currentParams[hKey] = v === "semi_enclosed" ? 5.5 : 4.5;
        syncControlsFromParams();
        AcousticScene3D.syncParams3D(currentParams, floorsOverride, currentParams.podium_h);
        scheduleSolve(true, true);
      });
    }
    bindBarrierType("sel-jm-bt",  "jm_barrier_type",  "jm_barrier_h");
    bindBarrierType("sel-rmp-bt", "rmp_barrier_type", "rmp_barrier_h");

    // Berm Zone Checkboxes
    for (const k of ["Z1", "Z3", "Z2", "jm"]) {
      const el = $(`chk-bm-${k}`);
      if (el) {
        el.addEventListener("change", () => {
          activePreset = "CUSTOM";
          currentParams.berm_zones[k] = el.checked;
          if (el.checked && currentParams.berm_h < 0.2 && currentParams.crest_screen_h < 0.2) {
            currentParams.berm_h = 3.0; currentParams.crest_screen_h = 1.5;
          }
          syncControlsFromParams();
          AcousticScene3D.syncParams3D(currentParams, floorsOverride, currentParams.podium_h);
          scheduleSolve(true, true);
        });
      }
    }

    // Greenbelt 1-click mode
    document.querySelectorAll("[data-greenmode]").forEach(btn => {
      btn.addEventListener("click", () => {
        activePreset = "CUSTOM";
        const m = btn.dataset.greenmode;
        if (m === "bare") {
          currentParams.greenbelt_enabled = false;
        } else if (m === "existing") {
          currentParams.greenbelt_enabled = true; currentParams.berm_h = 0; currentParams.crest_screen_h = 0; currentParams.canopy_h = 10.5; currentParams.canopy_density = 0.72;
          currentParams.berm_zones = { Z0:false, Z1:false, Z2:false, Z3:false, Z4:false, jm:false };
        } else {
          currentParams.greenbelt_enabled = true; currentParams.berm_h = 3.0; currentParams.crest_screen_h = 1.5; currentParams.canopy_h = 13.0; currentParams.canopy_density = 0.90;
          currentParams.berm_zones = { Z0:false, Z1:true, Z2:false, Z3:true, Z4:false, jm:false };
        }
        syncControlsFromParams();
        AcousticScene3D.syncParams3D(currentParams, floorsOverride, currentParams.podium_h);
        scheduleSolve(true, true);
      });
    });

    // Editable BOQ Unit Prices
    function bindRate(id, key) {
      const el = $(id);
      if (!el) return;
      el.addEventListener("input", () => {
        const v = parseFloat(el.value);
        if (!isNaN(v) && v > 0) {
          currentParams.unit_rates[key] = v;
          if (key === "ogfc_g50") currentParams.unit_rates.ogfc_other = +(v * 0.71).toFixed(2);
          scheduleSolve(false, false);
        }
      });
    }
    bindRate("rate-vertical",   "vertical");
    bindRate("rate-cantilever", "cantilever");
    bindRate("rate-semi",       "semi_enclosed");
    bindRate("rate-berm",       "berm");
    bindRate("rate-crest",      "crest");
    bindRate("rate-ogfc",       "ogfc_g50");
    $("btn-reset-rates").addEventListener("click", () => {
      currentParams.unit_rates = Object.assign({}, DEFAULT_RATES);
      syncControlsFromParams();
      scheduleSolve(true, false);
    });

    // Auto Height Optimizer Controls
    document.querySelectorAll("[data-opt-target]").forEach(btn => {
      btn.addEventListener("click", () => {
        optCfg.targetDb = Number(btn.dataset.optTarget);
        document.querySelectorAll("[data-opt-target]").forEach(b => b.classList.toggle("active", Number(b.dataset.optTarget) === optCfg.targetDb));
      });
    });
    document.querySelectorAll("[data-opt-mode]").forEach(btn => {
      btn.addEventListener("click", () => {
        optCfg.mode = btn.dataset.optMode;
        document.querySelectorAll("[data-opt-mode]").forEach(b => b.classList.toggle("active", b.dataset.optMode === optCfg.mode));
      });
    });
    document.querySelectorAll("[data-opt-minfl]").forEach(btn => {
      btn.addEventListener("click", () => {
        optCfg.minFloors = Number(btn.dataset.optMinfl);
        document.querySelectorAll("[data-opt-minfl]").forEach(b => b.classList.toggle("active", Number(b.dataset.optMinfl) === optCfg.minFloors));
      });
    });
    $("chk-opt-both").addEventListener("change", e => { optCfg.checkBothDayNight = e.target.checked; });
    $("btn-auto-opt").addEventListener("click", () => runAutoHeightOptimization(-1));
    $("btn-single-opt").addEventListener("click", () => {
      const idx = AcousticScene3D.getSelectedBldgIdx();
      if (idx >= 0) runAutoHeightOptimization(idx, { targetDb: 60.0, mode: "all_floors", minFloors: 1 });
    });

    // Podium height switcher
    document.querySelectorAll("[data-podium]").forEach(btn => {
      btn.addEventListener("click", () => {
        const prev = currentParams.podium_h;
        currentParams.podium_h = Number(btn.dataset.podium);
        syncControlsFromParams();
        AcousticScene3D.syncParams3D(currentParams, floorsOverride, prev);
        scheduleSolve(true, true);
      });
    });

    // Cluster / Whole-Site Building Height Editor
    $("sl-cluster-fl").addEventListener("input", e => {
      activePreset = "CUSTOM";
      const fl = parseInt(e.target.value, 10);
      $("val-cluster-fl").textContent = `${fl}F`;
      const target = $("sel-cluster-target").value;
      for (const b of DATA.buildings) {
        if (b.tp === 1 && (target === "ALL" || b.cl === target)) {
          if (fl === b.fl) delete floorsOverride[b.id];
          else floorsOverride[b.id] = fl;
        }
      }
      syncControlsFromParams();
      AcousticScene3D.rebuildAllBuildings(currentParams.podium_h, floorsOverride);
      scheduleSolve(false, true);
    });
    $("btn-reset-floors").addEventListener("click", () => {
      floorsOverride = {};
      if (activePreset === "S4" || activePreset === "S5" || activePreset === "S6") activePreset = "CUSTOM";
      $("opt-result-box").innerHTML = "已恢复全部 138 栋住宅的 SketchUp 1:1 原规划层高（计容建面留存 100.0%）。";
      syncControlsFromParams();
      AcousticScene3D.rebuildAllBuildings(currentParams.podium_h, floorsOverride);
      scheduleSolve(true, true);
    });

    // Single Clicked Building Floor Slider
    $("sl-single-fl").addEventListener("input", e => {
      const idx = AcousticScene3D.getSelectedBldgIdx();
      if (idx < 0) return;
      activePreset = "CUSTOM";
      const fl = parseInt(e.target.value, 10);
      const b = DATA.buildings[idx];
      if (fl === b.fl) delete floorsOverride[b.id];
      else floorsOverride[b.id] = fl;
      $("val-single-fl").textContent = `${fl}F (${(fl * b.fh).toFixed(0)}m)`;
      syncControlsFromParams();
      AcousticScene3D.updateSingleBuildingHeight(idx, fl, currentParams.podium_h);
      scheduleSolve(false, true);
    });

    // Heatmap Mode & Height Slice
    $("sel-hm-mode").addEventListener("change", e => {
      heatmapMode = e.target.value;
      updateColorbarLabel();
      scheduleSolve(true, true);
    });
    $("btn-toll-delta").addEventListener("click", () => {
      heatmapMode = (heatmapMode === "delta_toll") ? "abs" : "delta_toll";
      $("sel-hm-mode").value = heatmapMode;
      $("btn-toll-delta").classList.toggle("active", heatmapMode === "delta_toll");
      updateColorbarLabel();
      scheduleSolve(true, true);
    });
    $("chk-hm-vis").addEventListener("change", e => {
      heatmapVisible = e.target.checked;
      if (!heatmapVisible) AcousticScene3D.updateHeatmapTexture(null, zSlice, false);
      else scheduleSolve(true, true);
    });
    document.querySelectorAll("[data-zslice]").forEach(btn => {
      btn.addEventListener("click", () => {
        zSlice = Number(btn.dataset.zslice);
        document.querySelectorAll("[data-zslice]").forEach(b => b.classList.toggle("active", Number(b.dataset.zslice) === zSlice));
        scheduleSolve(true, true);
      });
    });

    // Live Draggable 3D Cross-Section Plane
    $("chk-section").addEventListener("change", e => {
      sectionCfg.enabled = e.target.checked;
      computeSectionEndpoints();
      if (!sectionCfg.enabled) AcousticScene3D.updateLiveSection3D(sectionCfg, null);
      else scheduleSolve(true, false);
    });
    $("sel-sec-orient").addEventListener("change", e => {
      sectionCfg.orient = e.target.value;
      computeSectionEndpoints();
      if (sectionCfg.enabled) scheduleSolve(true, false);
    });
    $("sl-sec-pos").addEventListener("input", e => {
      sectionCfg.posNorm = parseFloat(e.target.value) / 100.0;
      $("val-sec-pos").textContent = `${e.target.value}%`;
      if (!sectionCfg.enabled) { sectionCfg.enabled = true; $("chk-section").checked = true; }
      computeSectionEndpoints();
      scheduleSolve(false, false);
    });

    // Theme & Z_scale & Facade Mode
    $("btn-theme").addEventListener("click", () => {
      const isNight = !document.body.classList.contains("theme-night");
      document.body.classList.toggle("theme-night", isNight);
      AcousticScene3D.setTheme(isNight ? "night" : "daylight");
      $("btn-theme").textContent = isNight ? "☀ 切换日光沙盘" : "🌙 切换夜间声场";
    });
    $("sel-zscale").addEventListener("change", e => { AcousticScene3D.setZScale(parseFloat(e.target.value)); });
    $("sel-facade-mode").addEventListener("change", e => { AcousticScene3D.setFacadeMode(e.target.value); });
    $("btn-toggle-panels").addEventListener("click", () => {
      $("left-panel").classList.toggle("collapsed");
      $("right-panel").classList.toggle("collapsed");
    });
    // ---- High-Resolution Composite Presentation PNG Exporter (3D + Header + Data Panel + Legend) ----
    function drawRoundRect(ctx, x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }

    function renderCompositeReportDataURL() {
      const glCvs = document.querySelector("#viewport canvas");
      if (!glCvs) return null;
      const aspect = glCvs.height / Math.max(1, glCvs.width);
      const outW = 2400;
      const outH = Math.max(1320, Math.min(1680, Math.round(outW * aspect)));
      const out = document.createElement("canvas");
      out.width = outW;
      out.height = outH;
      const ctx = out.getContext("2d");

      const isDark = document.body.classList.contains("theme-night");
      const C = isDark ? {
        panel: "rgba(12, 20, 38, 0.92)", card: "rgba(22, 33, 58, 0.94)", box: "rgba(15, 23, 42, 0.96)",
        border: "rgba(148, 163, 184, 0.28)", text: "#f1f5f9", sub: "#cbd5e1", muted: "#94a3b8",
        accent: "#14b8a6", accent2: "#38bdf8", ok: "#22c55e", warn: "#f59e0b", danger: "#f87171",
        soft: "rgba(20, 184, 166, 0.16)"
      } : {
        panel: "rgba(252, 253, 255, 0.93)", card: "rgba(244, 247, 251, 0.95)", box: "#ffffff",
        border: "rgba(15, 23, 42, 0.14)", text: "#0f172a", sub: "#334155", muted: "#64748b",
        accent: "#0f766e", accent2: "#0284c7", ok: "#15803d", warn: "#d97706", danger: "#dc2626",
        soft: "rgba(15, 118, 110, 0.11)"
      };
      const fontSans = '"Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif';
      const fontMono = 'Consolas, "SFMono-Regular", ui-monospace, monospace';

      // 1. Draw full 3D WebGL scene at high quality
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.fillStyle = isDark ? "#09101f" : "#eaf0f6";
      ctx.fillRect(0, 0, outW, outH);
      ctx.drawImage(glCvs, 0, 0, outW, outH);

      if (!lastSolved) return out.toDataURL("image/png");
      const k = lastSolved.kpi;
      const cb = k.capexBreakdown;
      const isNight = currentParams.period === "night";
      const pName = activePreset === "CUSTOM" ? "自定义方案" : (PRESETS[activePreset] ? PRESETS[activePreset].name : activePreset);
      const perLbl = isNight ? "夜间 (GB 3096 2类 ≤50 dB)" : (currentParams.period === "peak" ? "早晚高峰 (2类 ≤60 dB)" : "昼间 (GB 3096 2类 ≤60 dB)");
      const btShort = { none: "免设", vertical: "直立", cantilever: "折臂", semi_enclosed: "半罩" };
      const zSummary = ZIDS.map(z => {
        const c = currentParams.g50_zones[z];
        return c.bt === "none" ? `${z}免` : `${z}${btShort[c.bt]}${Number(c.bh).toFixed(1)}m`;
      }).join(" · ");
      const pavName = { asphalt: "普通沥青", sma: "SMA(-2.0dB)", ogfc: "OGFC(-3.5dB)" }[currentParams.pavement] || currentParams.pavement;
      const s1Base = k.s1BaseMean != null ? k.s1BaseMean : (isNight ? 58.0 : 60.4);
      const dVsS1 = k.resMean - s1Base;

      // 2. Top Architectural Header Bar
      const pad = 28;
      const hdrH = 102;
      ctx.save();
      ctx.shadowColor = "rgba(15,23,42,0.14)"; ctx.shadowBlur = 24; ctx.shadowOffsetY = 6;
      drawRoundRect(ctx, pad, 22, outW - pad * 2, hdrH, 16);
      ctx.fillStyle = C.panel; ctx.fill();
      ctx.restore();
      drawRoundRect(ctx, pad, 22, outW - pad * 2, hdrH, 16);
      ctx.strokeStyle = C.border; ctx.lineWidth = 1.5; ctx.stroke();

      // Brand badge
      const gradDot = ctx.createLinearGradient(pad + 18, 40, pad + 72, 94);
      gradDot.addColorStop(0, "#0f766e"); gradDot.addColorStop(1, "#0284c7");
      drawRoundRect(ctx, pad + 18, 44, 56, 56, 12);
      ctx.fillStyle = gradDot; ctx.fill();
      ctx.fillStyle = "#ffffff"; ctx.font = `800 24px ${fontSans}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText("3D", pad + 46, 73);

      // Title + Scenario pill
      ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
      ctx.fillStyle = C.text; ctx.font = `700 28px ${fontSans}`;
      ctx.fillText("住区规划导向 · 三维交通噪声与控高优化仿真", pad + 90, 68);

      const pillTxt = `${pName}  |  ${perLbl}`;
      ctx.font = `700 18px ${fontSans}`;
      const pillW = ctx.measureText(pillTxt).width + 32;
      drawRoundRect(ctx, outW - pad - pillW - 18, 38, pillW, 38, 19);
      ctx.fillStyle = C.soft; ctx.fill();
      ctx.fillStyle = C.accent; ctx.textAlign = "center";
      ctx.fillText(pillTxt, outW - pad - pillW / 2 - 18, 63);

      // Config summary subtitle line
      ctx.textAlign = "left";
      ctx.fillStyle = C.sub; ctx.font = `500 16.5px ${fontSans}`;
      const cfgLine = `南侧高速: ${Math.round(currentParams.g50_flow)}辆/h · 大货${Math.round(currentParams.g50_heavy_pct)}% · ${Math.round(currentParams.g50_speed)}km/h · 路面${pavName}(${cb.pavLen}m)  |  声屏障(${cb.g50BarLen}m): ${zSummary}  |  土丘${currentParams.berm_h.toFixed(1)}m+坡顶${currentParams.crest_screen_h.toFixed(1)}m(${cb.bermLen}m)`;
      ctx.fillText(cfgLine, pad + 90, 104, outW - pad * 2 - 120);

      // 3. Right Floating Data Summary Panel
      const rpW = 556;
      const rpX = outW - pad - rpW;
      const rpY = 140;
      const rpH = outH - rpY - 96;
      ctx.save();
      ctx.shadowColor = "rgba(15,23,42,0.16)"; ctx.shadowBlur = 28; ctx.shadowOffsetY = 8;
      drawRoundRect(ctx, rpX, rpY, rpW, rpH, 16);
      ctx.fillStyle = C.panel; ctx.fill();
      ctx.restore();
      drawRoundRect(ctx, rpX, rpY, rpW, rpH, 16);
      ctx.strokeStyle = C.border; ctx.lineWidth = 1.5; ctx.stroke();

      let cy = rpY + 18;
      const innerX = rpX + 18;
      const innerW = rpW - 36;

      // 3a. 4 KPI Boxes (2x2)
      const kpiW = (innerW - 12) / 2;
      const kpiH = 104;
      const kpis = [
        {
          lbl: "2 类区楼层达标率 (主)",
          val: `${k.pass2Pct.toFixed(1)}%`,
          sub: isNight ? `≤60dB ${k.pass60Pct.toFixed(1)}% · 4a ${k.pass4aPct.toFixed(1)}%` : `${k.bldgsAllUnder60}/${k.resBldgCount}栋≤60 · 4a ${k.pass4aPct.toFixed(0)}%`,
          col: k.pass2Pct >= 99.9 ? C.ok : (k.pass2Pct >= 80 ? C.accent : C.danger),
          primary: true,
        },
        {
          lbl: "全区住宅均噪 / 峰值 (dB)",
          val: `${k.resMean.toFixed(1)} / ${k.resMax.toFixed(1)}`,
          sub: `较 S1: ${dVsS1 >= 0 ? "+" : ""}${dVsS1.toFixed(1)} dB · ${k.resFloors}层`,
          col: k.resMax <= 60.0 ? C.ok : (k.resMean <= 60.0 ? C.warn : C.danger),
        },
        {
          lbl: "住宅控高与建面留存",
          val: `${k.gfaRetainPct.toFixed(1)}%`,
          sub: `${(k.gfaCur/1e4).toFixed(2)}/${(k.gfaOrig/1e4).toFixed(2)}万㎡ · ${k.floorsDelta === 0 ? "0栋调整" : `调${k.trimmedCount}栋(${k.floorsDelta}层)`}`,
          col: k.gfaRetainPct >= 93 ? C.ok : C.accent2,
        },
        {
          lbl: "造价估算参考",
          val: cb.total === 0 ? "0 万" : `~${cb.total.toLocaleString()} 万`,
          sub: (cb.g50BarLen + cb.jmRmpBarLen) > 0 || cb.bermLen > 0
            ? `屏 ${(cb.g50BarLen + cb.jmRmpBarLen).toLocaleString()}m · 土丘 ${cb.bermLen.toLocaleString()}m`
            : "现状无新增工程措施",
          col: cb.total === 0 ? C.text : (cb.total <= 5000 ? C.ok : (cb.total <= 7000 ? C.accent : C.warn)),
        },
      ];
      for (let i = 0; i < 4; i++) {
        const bx = innerX + (i % 2) * (kpiW + 12);
        const by = cy + Math.floor(i / 2) * (kpiH + 10);
        drawRoundRect(ctx, bx, by, kpiW, kpiH, 12);
        ctx.fillStyle = kpis[i].primary ? C.soft : C.box;
        ctx.fill();
        ctx.strokeStyle = kpis[i].primary ? C.accent : C.border;
        ctx.lineWidth = kpis[i].primary ? 1.5 : 1;
        ctx.stroke();
        ctx.textAlign = "left";
        ctx.fillStyle = C.muted; ctx.font = `600 15px ${fontSans}`;
        ctx.fillText(kpis[i].lbl, bx + 14, by + 26);
        ctx.fillStyle = kpis[i].col; ctx.font = `800 28px ${fontMono}`;
        ctx.fillText(kpis[i].val, bx + 14, by + 64);
        ctx.fillStyle = C.sub; ctx.font = `500 14px ${fontSans}`;
        ctx.fillText(kpis[i].sub, bx + 14, by + 90, kpiW - 24);
      }
      cy += kpiH * 2 + 24;

      // 3b. Class-2 Distribution Bar Card
      const c2H = 114;
      drawRoundRect(ctx, innerX, cy, innerW, c2H, 12);
      ctx.fillStyle = C.card; ctx.fill(); ctx.strokeStyle = C.border; ctx.lineWidth = 1; ctx.stroke();
      ctx.textAlign = "left"; ctx.fillStyle = C.text; ctx.font = `700 17px ${fontSans}`;
      ctx.fillText("住宅楼层 2 类声级分布", innerX + 14, cy + 26);
      ctx.textAlign = "right"; ctx.fillStyle = C.accent; ctx.font = `700 15px ${fontSans}`;
      ctx.fillText(`全层≤60: ${k.bldgsAllUnder60}/${k.resBldgCount}栋`, innerX + innerW - 14, cy + 26);

      const c2 = k.class2Bands || [0, 0, 0, 0];
      const c2Tot = Math.max(1, c2[0] + c2[1] + c2[2] + c2[3]);
      const barCols = ["#16a34a", "#84cc16", "#f97316", "#dc2626"];
      const barX = innerX + 14, barY = cy + 38, barW = innerW - 28, barH = 16;
      ctx.save();
      drawRoundRect(ctx, barX, barY, barW, barH, 8);
      ctx.clip();
      let ox = barX;
      for (let i = 0; i < 4; i++) {
        const w = barW * (c2[i] / c2Tot);
        if (w > 0) { ctx.fillStyle = barCols[i]; ctx.fillRect(ox, barY, w + 0.5, barH); ox += w; }
      }
      ctx.restore();
      const legTxts = [`≤50dB(夜达标): ${c2[0]}层`, `50-60dB(昼达标): ${c2[1]}层`, `60-65dB(轻超): ${c2[2]}层`, `>65dB(重超): ${c2[3]}层`];
      ctx.textAlign = "left"; ctx.font = `500 14.5px ${fontSans}`;
      for (let i = 0; i < 4; i++) {
        const lx = innerX + 16 + (i % 2) * (innerW / 2 - 8);
        const ly = cy + 78 + Math.floor(i / 2) * 24;
        ctx.fillStyle = barCols[i]; ctx.fillRect(lx, ly - 11, 11, 11);
        ctx.fillStyle = C.sub; ctx.fillText(legTxts[i], lx + 17, ly);
      }
      cy += c2H + 14;

      // 3c. Cluster Summary Table Card (W1..N1 + EX-M1/M2)
      const clKeys = ["W1", "W2", "W3", "E1", "E2", "N1", "EX-M1", "EX-M2"];
      const rowH = 29;
      const clH = 66 + clKeys.length * rowH;
      drawRoundRect(ctx, innerX, cy, innerW, clH, 12);
      ctx.fillStyle = C.card; ctx.fill(); ctx.strokeStyle = C.border; ctx.lineWidth = 1; ctx.stroke();
      ctx.textAlign = "left"; ctx.fillStyle = C.text; ctx.font = `700 17px ${fontSans}`;
      ctx.fillText("各片区受噪与 2 类达标监控", innerX + 14, cy + 27);

      const colsX = [innerX + 14, innerX + 240, innerX + 370, innerX + innerW - 14];
      ctx.fillStyle = C.muted; ctx.font = `600 14px ${fontSans}`;
      ctx.textAlign = "left";  ctx.fillText("片区", colsX[0], cy + 52);
      ctx.textAlign = "right"; ctx.fillText("均值 dB", colsX[1], cy + 52);
      ctx.fillText("峰值 dB", colsX[2], cy + 52);
      ctx.fillText("2类达标", colsX[3], cy + 52);
      ctx.strokeStyle = C.border; ctx.beginPath(); ctx.moveTo(innerX + 12, cy + 60); ctx.lineTo(innerX + innerW - 12, cy + 60); ctx.stroke();

      for (let i = 0; i < clKeys.length; i++) {
        const ck = clKeys[i];
        const o = k.clusters[ck] || { mean: 0, max: 0, pass2Pct: 0 };
        const ry = cy + 82 + i * rowH;
        if (i % 2 === 1) { ctx.fillStyle = isDark ? "rgba(255,255,255,0.03)" : "rgba(15,23,42,0.025)"; ctx.fillRect(innerX + 10, ry - 19, innerW - 20, rowH - 2); }
        ctx.textAlign = "left"; ctx.fillStyle = C.text; ctx.font = `700 15px ${fontSans}`;
        ctx.fillText(ck.startsWith("EX-") ? `${ck} (现状)` : ck, colsX[0], ry);
        ctx.textAlign = "right"; ctx.font = `600 15px ${fontMono}`;
        ctx.fillStyle = C.sub; ctx.fillText(o.mean.toFixed(1), colsX[1], ry);
        ctx.fillStyle = o.max <= 60.0 ? C.ok : (o.mean <= 60.0 ? C.warn : C.danger);
        ctx.font = `700 15px ${fontMono}`; ctx.fillText(o.max.toFixed(1), colsX[2], ry);
        ctx.fillStyle = o.pass2Pct >= 99.9 ? C.ok : C.sub;
        ctx.fillText(`${o.pass2Pct.toFixed(0)}%`, colsX[3], ry);
      }
      cy += clH + 14;

      // 3d. Remaining Bottom Card: Trimmed Buildings Summary (or Selected Building Floor Chart!)
      const remH = (rpY + rpH - 16) - cy;
      if (remH > 110) {
        drawRoundRect(ctx, innerX, cy, innerW, remH, 12);
        ctx.fillStyle = C.card; ctx.fill(); ctx.strokeStyle = C.border; ctx.lineWidth = 1; ctx.stroke();

        const selIdx = AcousticScene3D.getSelectedBldgIdx();
        const trimmed = lastSolved.bldgStats.filter(s => s.tp === 1 && s.flDelta !== 0).sort((a, b) => (a.flDelta - b.flDelta) || a.id.localeCompare(b.id));

        if (selIdx >= 0 && lastSolved.bldgFloors[selIdx]) {
          const b = DATA.buildings[selIdx], st = lastSolved.bldgStats[selIdx], fls = lastSolved.bldgFloors[selIdx];
          ctx.textAlign = "left"; ctx.fillStyle = C.accent; ctx.font = `700 17px ${fontSans}`;
          ctx.fillText(`单栋逐层探针 · ${b.id} (${b.cl})`, innerX + 14, cy + 27);
          ctx.textAlign = "right"; ctx.fillStyle = C.muted; ctx.font = `600 14px ${fontSans}`;
          ctx.fillText(`原${st.origFl}F→现${st.fl}F · 峰${st.max.toFixed(1)}dB`, innerX + innerW - 14, cy + 27);
          const maxRows = Math.max(1, Math.min(fls.length, Math.floor((remH - 46) / 22)));
          const step = Math.max(1, Math.ceil(fls.length / maxRows));
          let rIdx = 0;
          for (let f = fls.length - 1; f >= 0 && rIdx < maxRows; f -= step, rIdx++) {
            const v = fls[f], ry = cy + 54 + rIdx * 22;
            const col = v <= 50 ? "#16a34a" : (v <= 55 ? "#65a30d" : (v <= 60 ? "#eab308" : (v <= 65 ? "#f97316" : "#dc2626")));
            ctx.textAlign = "right"; ctx.fillStyle = C.muted; ctx.font = `600 13.5px ${fontMono}`;
            ctx.fillText(`${f + 1}F`, innerX + 46, ry);
            const bw = innerW - 146, pct = Math.min(1, Math.max(0.08, (v - 38) / 40));
            ctx.fillStyle = isDark ? "rgba(148,163,184,0.18)" : "rgba(15,23,42,0.09)";
            ctx.fillRect(innerX + 54, ry - 11, bw, 12);
            ctx.fillStyle = col; ctx.fillRect(innerX + 54, ry - 11, bw * pct, 12);
            ctx.textAlign = "right"; ctx.fillStyle = col; ctx.font = `700 13.5px ${fontMono}`;
            ctx.fillText(`${v.toFixed(1)} dB`, innerX + innerW - 14, ry);
          }
        } else {
          ctx.textAlign = "left"; ctx.fillStyle = C.text; ctx.font = `700 17px ${fontSans}`;
          ctx.fillText("控高调整楼栋明细", innerX + 14, cy + 27);
          ctx.textAlign = "right"; ctx.fillStyle = C.accent; ctx.font = `700 14.5px ${fontSans}`;
          ctx.fillText(trimmed.length ? `共调整 ${trimmed.length} 栋 (${k.floorsDelta}层)` : "原规划未控高", innerX + innerW - 14, cy + 27);
          if (!trimmed.length) {
            ctx.textAlign = "center"; ctx.fillStyle = C.muted; ctx.font = `500 15px ${fontSans}`;
            const over60 = k.resBldgCount - k.bldgsAllUnder60;
            ctx.fillText(over60 > 0 ? `原规划未控高，当前 ${over60} 栋存在 >60 dB 楼层` : "原规划层高全部 138 栋均 ≤60.0 dB", innerX + innerW / 2, cy + remH / 2 + 10);
          } else {
            ctx.fillStyle = C.muted; ctx.font = `600 13.5px ${fontSans}`;
            ctx.textAlign = "left";  ctx.fillText("楼栋", innerX + 14, cy + 50);
            ctx.textAlign = "right"; ctx.fillText("原→新层", innerX + 230, cy + 50);
            ctx.fillText("建面变化", innerX + 375, cy + 50);
            ctx.fillText("调后峰dB", innerX + innerW - 14, cy + 50);
            ctx.strokeStyle = C.border; ctx.beginPath(); ctx.moveTo(innerX + 12, cy + 57); ctx.lineTo(innerX + innerW - 12, cy + 57); ctx.stroke();
            const maxRows = Math.max(1, Math.floor((remH - 84) / 26));
            const showN = Math.min(trimmed.length, maxRows);
            for (let i = 0; i < showN; i++) {
              const s = trimmed[i], ry = cy + 80 + i * 26;
              ctx.textAlign = "left"; ctx.fillStyle = C.text; ctx.font = `700 14.5px ${fontSans}`;
              ctx.fillText(s.id, innerX + 14, ry);
              ctx.textAlign = "right"; ctx.fillStyle = C.sub; ctx.font = `600 14.5px ${fontMono}`;
              ctx.fillText(`${s.origFl}→${s.fl}F`, innerX + 230, ry);
              ctx.fillText(`${s.gfaDelta.toLocaleString()}㎡`, innerX + 375, ry);
              ctx.fillStyle = s.max <= 60.0 ? C.ok : C.danger; ctx.font = `700 14.5px ${fontMono}`;
              ctx.fillText(s.max.toFixed(1), innerX + innerW - 14, ry);
            }
            if (trimmed.length > showN) {
              ctx.textAlign = "center"; ctx.fillStyle = C.muted; ctx.font = `500 13.5px ${fontSans}`;
              ctx.fillText(`… 其余 ${trimmed.length - showN} 栋详见导出 CSV 清单`, innerX + innerW / 2, cy + remH - 12);
            }
          }
        }
      }

      // 4. Bottom Colorbar & Metadata Footer Bar
      const ftH = 58;
      const ftY = outH - ftH - 22;
      ctx.save();
      ctx.shadowColor = "rgba(15,23,42,0.12)"; ctx.shadowBlur = 18; ctx.shadowOffsetY = 4;
      drawRoundRect(ctx, pad, ftY, outW - pad * 2, ftH, 14);
      ctx.fillStyle = C.panel; ctx.fill();
      ctx.restore();
      drawRoundRect(ctx, pad, ftY, outW - pad * 2, ftH, 14);
      ctx.strokeStyle = C.border; ctx.lineWidth = 1.5; ctx.stroke();

      const hmLabelMap = { abs: `绝对声级 Leq (Z=${zSlice}m)`, delta_s1: `较现状S1 ΔL (Z=${zSlice}m)`, delta_toll: `收费站 ΔL热点 (Z=${zSlice}m)`, delta_tree: `0-树木净降噪 (Z=${zSlice}m)` };
      ctx.textAlign = "left"; ctx.fillStyle = C.text; ctx.font = `700 16px ${fontSans}`;
      ctx.fillText(hmLabelMap[heatmapMode] || "声级分布", pad + 20, ftY + 35);

      const cbX = pad + 290, cbY = ftY + 21, cbW = 420, cbH = 16;
      ctx.fillStyle = C.sub; ctx.font = `600 15px ${fontMono}`; ctx.textAlign = "right";
      ctx.fillText($("cb-min").textContent, cbX - 12, ftY + 35);
      const gBar = ctx.createLinearGradient(cbX, cbY, cbX + cbW, cbY);
      if (heatmapMode === "abs") {
        ["#1b7837","#5aae61","#a6dba0","#fee08b","#fdae61","#f46d43","#d73027","#a50026"].forEach((c, idx, arr) => gBar.addColorStop(idx / (arr.length - 1), c));
      } else if (heatmapMode === "delta_toll") {
        ["#3b82f6","#f8fafc","#f97316","#dc2626"].forEach((c, idx, arr) => gBar.addColorStop(idx / (arr.length - 1), c));
      } else if (heatmapMode === "delta_tree") {
        ["#f8fafc","#86efac","#16a34a","#064e3b"].forEach((c, idx, arr) => gBar.addColorStop(idx / (arr.length - 1), c));
      } else {
        ["#1e3a8a","#0ea5e9","#f8fafc","#f97316"].forEach((c, idx, arr) => gBar.addColorStop(idx / (arr.length - 1), c));
      }
      drawRoundRect(ctx, cbX, cbY, cbW, cbH, 8);
      ctx.fillStyle = gBar; ctx.fill();
      ctx.strokeStyle = C.border; ctx.lineWidth = 1; ctx.stroke();
      ctx.textAlign = "left"; ctx.fillStyle = C.sub;
      ctx.fillText(`${$("cb-mid").textContent}  ·  ${$("cb-max").textContent}`, cbX + cbW + 12, ftY + 35);

      ctx.textAlign = "right"; ctx.fillStyle = C.muted; ctx.font = `500 15px ${fontMono}`;
      ctx.fillText("GB 3096-2008 · HJ 2.4-2021 · ISO 9613-2 · Exact Maekawa · 1:1 Real Metric", outW - pad - 20, ftY + 35);

      return out.toDataURL("image/png");
    }

    if ($("btn-export-png")) {
      $("btn-export-png").addEventListener("click", () => {
        const url = renderCompositeReportDataURL();
        if (!url) return;
        const a = document.createElement("a");
        a.href = url;
        a.download = `住区声学仿真与数据面板_${activePreset}_${currentParams.period}.png`;
        a.click();
      });
    }
    if ($("btn-export-3d-only")) {
      $("btn-export-3d-only").addEventListener("click", () => {
        const cvs = document.querySelector("#viewport canvas");
        if (!cvs) return;
        const a = document.createElement("a");
        a.href = cvs.toDataURL("image/png");
        a.download = `住区声学纯3D视角_${activePreset}_${currentParams.period}.png`;
        a.click();
      });
    }
    window.__EXPORT_COMPOSITE_PNG__ = renderCompositeReportDataURL;

    // Camera Presets
    document.querySelectorAll("[data-cam]").forEach(btn => {
      btn.addEventListener("click", () => AcousticScene3D.setCameraView(btn.dataset.cam));
    });

    // 3 Detail Cutaway Inspectors Modal
    document.querySelectorAll("[data-cutaway]").forEach(btn => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.cutaway);
        const meta = DetailCutawayInspector.getNodeMeta(idx, currentParams);
        $("modal-title").textContent = meta.title;
        $("modal-desc").textContent = meta.desc;
        $("modal-legend").innerHTML = meta.legend.map(([col, txt]) => `<span style="--dot-col:${col}">${txt}</span>`).join("");
        $("cutaway-modal").classList.add("open");
        setTimeout(() => DetailCutawayInspector.open($("modal-canvas"), idx, currentParams), 30);
      });
    });
    $("modal-close").addEventListener("click", () => {
      $("cutaway-modal").classList.remove("open");
      DetailCutawayInspector.close();
    });
    $("cutaway-modal").addEventListener("click", e => {
      if (e.target === $("cutaway-modal")) {
        $("cutaway-modal").classList.remove("open");
        DetailCutawayInspector.close();
      }
    });

    // Snapshot & CSV Export
    $("btn-save-snap").addEventListener("click", () => {
      if (!lastSolved) return;
      const k = lastSolved.kpi;
      const cb = k.capexBreakdown;
      const pLbl = currentParams.period === "night" ? "夜" : (currentParams.period === "peak" ? "峰" : "昼");
      snapshots.push({
        label: `${activePreset}#${snapshots.length + 1}(${pLbl})`,
        pass2: k.pass2Pct.toFixed(1),
        mean: k.resMean.toFixed(1),
        max: k.resMax.toFixed(1),
        gfaPct: k.gfaRetainPct.toFixed(1),
        barLen: (cb.g50BarLen + cb.jmRmpBarLen).toLocaleString(),
      });
      renderSnapshots();
    });
    $("btn-export-csv").addEventListener("click", exportCSV);
  }

  // ---- Bootstrap Everything ----
  window.addEventListener("DOMContentLoaded", () => {
    currentParams = makeInitParams();

    const workerSrc = $("worker-source").textContent;
    const blob = new Blob([workerSrc], { type: "application/javascript" });
    worker = new Worker(URL.createObjectURL(blob));

    worker.onmessage = function(ev) {
      const msg = ev.data;
      if (msg.type === "READY") {
        $("parity-badge").textContent = `引擎已校验 Δ=${msg.parityMeanErr.toFixed(2)}dB · 1:1比例`;
        scheduleSolve(true, true);
      } else if (msg.type === "SOLVED") {
        if (msg.reqId < reqSeq) return;
        lastSolved = msg;
        $("solver-status").textContent = `实时求解 ${msg.elapsed} ms`;
        AcousticScene3D.updateBuildingColors(msg.bldgFloors);
        if (msg.grid) AcousticScene3D.updateHeatmapTexture(msg.grid, zSlice, heatmapVisible);
        if (msg.section) AcousticScene3D.updateLiveSection3D(sectionCfg, msg.section);
        renderKPIs(msg);
      } else if (msg.type === "OPT_PROGRESS") {
        if (msg.reqId < optReqSeq) return;
        $("solver-status").textContent = `控高迭代 ${msg.iter}/${msg.maxIter}...`;
      } else if (msg.type === "OPT_DONE") {
        if (msg.reqId < optReqSeq) return;
        $("btn-auto-opt").disabled = false;
        floorsOverride = msg.floorsOverride || {};
        activePreset = "CUSTOM";
        syncControlsFromParams();
        if (msg.singleBldgIdx >= 0) {
          const s = msg.summary;
          AcousticScene3D.updateSingleBuildingHeight(msg.singleBldgIdx, s.newFl, currentParams.podium_h);
          $("opt-result-box").innerHTML = `单栋控高完成：<b>${s.bldgId}</b> ${s.origFl}F → <b>${s.newFl}F</b>（调后包络峰 ${s.postMax} dB，耗时 ${s.elapsed} ms）。`;
        } else {
          const s = msg.summary;
          AcousticScene3D.rebuildAllBuildings(currentParams.podium_h, floorsOverride);
          const warnTxt = s.unmetCount > 0 ? `<br><span style="color:var(--danger)">注：有 ${s.unmetCount} 栋受最低 ${s.minFloors}F 约束仍超标，建议加强 Z1/Z3 段降噪或放宽最低层数。</span>` : "";
          $("opt-result-box").innerHTML = `反算完成（${s.iterations}轮自洽 · ${s.elapsed}ms）：调整 <b>${s.trimmedCount} 栋</b> (${s.floorsDelta >= 0 ? "+" : ""}${s.floorsDelta}层)，计容留存 <b>${s.gfaRetainPct}%</b> (${(s.gfaCur/1e4).toFixed(2)}万㎡)。${warnTxt}`;
        }
        scheduleSolve(true, true);
      } else if (msg.type === "PROBED") {
        const dS1 = msg.lp - msg.lpS1;
        $("probe-box").innerHTML = `<b>测点 (${msg.x.toFixed(0)}, ${msg.y.toFixed(0)}, Z=${msg.z.toFixed(1)}m)</b><br>`
          + `室外 <b>${msg.lp.toFixed(1)} dB</b> (较S1 ${dS1 >= 0 ? "+" : ""}${dS1.toFixed(1)} dB)<br>`
          + `<span style="color:var(--text-muted)">分源: 高速 ${msg.g50} | 高架 ${msg.jiamin} | 匝道 ${msg.ramps} dB</span>`;
      }
    };

    AcousticScene3D.init($("viewport"), DATA, currentParams, pick => {
      if (pick.kind === "building") {
        renderSelectedBuilding(pick.bldgIdx);
        if (lastSolved) renderTrimmedTable(lastSolved);
      }
      worker.postMessage({
        type: "PROBE",
        x: pick.x, y: pick.y, z: pick.z,
        params: currentParams,
        floorsOverride,
        bldgIdx: pick.kind === "building" ? pick.bldgIdx : -1,
      });
    });

    bindEvents();
    syncControlsFromParams();
    updateColorbarLabel();
    renderSnapshots();
    worker.postMessage({ type: "INIT", data: DATA });

    window.__WORKBENCH_DEBUG__ = {
      getState: () => ({
        activePreset,
        params: currentParams,
        floorsOverride: Object.assign({}, floorsOverride),
        kpi: lastSolved ? lastSolved.kpi : null,
        cam: AcousticScene3D.getCameraState(),
        parity: $("parity-badge").textContent,
        solver: $("solver-status").textContent,
      }),
      getBldgStats: () => lastSolved ? lastSolved.bldgStats : null,
      applyPreset: key => document.querySelector(`[data-preset="${key}"]`).click(),
      setPeriod: p => document.querySelector(`[data-period="${p}"]`).click(),
      runAutoOpt: cfg => runAutoHeightOptimization(-1, cfg),
      resetFloors: () => $("btn-reset-floors").click(),
      setTheme: t => { if ((t === "night") !== document.body.classList.contains("theme-night")) $("btn-theme").click(); },
      setCamera: c => AcousticScene3D.setCameraView(c),
      toggleSection: on => { $("chk-section").checked = on; $("chk-section").dispatchEvent(new Event("change")); },
      openCutaway: n => document.querySelector(`[data-cutaway="${n}"]`).click(),
      closeCutaway: () => $("modal-close").click(),
      selectBuilding: (idx, fly = false) => focusBuildingByIndex(idx, fly),
      setTollDelta: () => { heatmapMode = "delta_toll"; $("sel-hm-mode").value = "delta_toll"; updateColorbarLabel(); scheduleSolve(true, true); },
      setAccelIntensity: v => { currentParams.accel_intensity = v; syncControlsFromParams(); scheduleSolve(true, true); },
      setFacadeMode: m => { $("sel-facade-mode").value = m; AcousticScene3D.setFacadeMode(m); },
    };
  });
})();
