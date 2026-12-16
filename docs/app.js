import * as duckdb from "https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/+esm";

const GH_OWNER = "AwaludinTaufiq";
const GH_REPO = "Audy";
const GH_DATA_PATH = "data/parquet";
const IDB_NAME = "audy_parquet_lakehouse_v1";
const IDB_STORE = "files";
const LS_PAT_KEY = "audy_gh_pat";

const state = {
  db: null,
  conn: null,
  hasAccounting: false,
  hasInvAdj: false,
  hasRevenue: false,
  hasInv: false,
  isDemo: false,
  cogsPage: 0,
  invPage: 0,
  pageSize: 100,
  charts: {},
  lastSqlRows: [],
  lastSqlCols: [],
  lastForecastRows: [],
  lastMetaUtc: null,
  periodOptions: { month: [], quarter: [], year: [] },
  branchToPt: new Map(),
  ms: {},
};

const fmtIDR = (v) =>
  new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(v || 0));

const fmtNum = (v) =>
  new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 }).format(Number(v || 0));

const fmtPct = (v) =>
  `${new Intl.NumberFormat("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(v || 0))}%`;

const escHtml = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function sqlQuote(str) {
  return `'${String(str).replaceAll("'", "''")}'`;
}

function setStatus(text, isDemo = false) {
  const pill = document.getElementById("dataStatusPill");
  pill.textContent = text;
  pill.className = isDemo ? "pill demo" : "pill";
}

function setSyncNote(text) {
  document.getElementById("autoSyncStatus").textContent = text;
}

// --- Multi-Select Component ---
class MultiSelect {
  constructor(containerId, placeholderAll, onChange) {
    this.container = document.getElementById(containerId);
    this.placeholderAll = placeholderAll;
    this.onChange = onChange;
    this.options = [];
    this.selected = new Set();
    this._renderShell();
  }

  _renderShell() {
    this.container.innerHTML = `
      <button type="button" class="ms-trigger">
        <span class="ms-label">${escHtml(this.placeholderAll)}</span>
        <span>▾</span>
      </button>
      <div class="ms-dropdown">
        <input type="text" class="ms-search" placeholder="Cari..." />
        <div class="ms-actions">
          <button type="button" class="btn btn-sm ms-all">Pilih Semua</button>
          <button type="button" class="btn btn-sm ms-clear">Reset (Semua)</button>
        </div>
        <div class="ms-list"></div>
      </div>
    `;
    this.trigger = this.container.querySelector(".ms-trigger");
    this.labelEl = this.container.querySelector(".ms-label");
    this.dropdown = this.container.querySelector(".ms-dropdown");
    this.searchEl = this.container.querySelector(".ms-search");
    this.listEl = this.container.querySelector(".ms-list");

    this.trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      const wasOpen = this.container.classList.contains("open");
      document.querySelectorAll(".ms-wrap.open").forEach((el) => el.classList.remove("open"));
      if (!wasOpen) {
        this.container.classList.add("open");
        this.searchEl.focus();
      }
    });

    this.dropdown.addEventListener("click", (e) => e.stopPropagation());
    this.searchEl.addEventListener("input", () => this._renderItems());

    this.container.querySelector(".ms-all").addEventListener("click", () => {
      const q = this.searchEl.value.trim().toLowerCase();
      this.options
        .filter((o) => !q || o.toLowerCase().includes(q))
        .forEach((o) => this.selected.add(o));
      this._renderItems();
      this._updateLabel();
      this.onChange(this.getSelected());
    });

    this.container.querySelector(".ms-clear").addEventListener("click", () => {
      this.selected.clear();
      this._renderItems();
      this._updateLabel();
      this.onChange(this.getSelected());
    });
  }

  setOptions(opts, preserveSelected = true) {
    this.options = [...opts];
    if (!preserveSelected) {
      this.selected.clear();
    } else {
      const optSet = new Set(this.options);
      this.selected = new Set([...this.selected].filter((v) => optSet.has(v)));
    }
    this._renderItems();
    this._updateLabel();
  }

  setSelected(values, silent = false) {
    const optSet = new Set(this.options);
    this.selected = new Set(values.filter((v) => optSet.has(v)));
    this._renderItems();
    this._updateLabel();
    if (!silent) this.onChange(this.getSelected());
  }

  getSelected() {
    return [...this.selected];
  }

  _renderItems() {
    const q = this.searchEl.value.trim().toLowerCase();
    const filtered = this.options.filter((o) => !q || o.toLowerCase().includes(q));
    this.listEl.innerHTML = filtered
      .map((o) => {
        const chk = this.selected.has(o) ? "checked" : "";
        return `<label class="ms-item"><input type="checkbox" value="${escHtml(o)}" ${chk} /><span>${escHtml(o)}</span></label>`;
      })
      .join("");

    this.listEl.querySelectorAll("input[type='checkbox']").forEach((cb) => {
      cb.addEventListener("change", () => {
        if (cb.checked) this.selected.add(cb.value);
        else this.selected.delete(cb.value);
        this._updateLabel();
        this.onChange(this.getSelected());
      });
    });
  }

  _updateLabel() {
    const n = this.selected.size;
    if (n === 0) {
      this.labelEl.textContent = `${this.placeholderAll} (${this.options.length})`;
    } else if (n === 1) {
      this.labelEl.textContent = [...this.selected][0];
    } else {
      this.labelEl.textContent = `${n} dipilih (${[...this.selected][0]}...)`;
    }
  }
}

document.addEventListener("click", () => {
  document.querySelectorAll(".ms-wrap.open").forEach((el) => el.classList.remove("open"));
});

// --- IndexedDB Helpers for Instant Auto-Update Cache ---
function openIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const req = tx.objectStore(IDB_STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, val) {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// --- DuckDB Init & Query ---
async function initDuckDB() {
  if (state.conn) return;
  setStatus("Memuat DuckDB-Wasm...");
  const bundles = duckdb.getJsDelivrBundles();
  const bundle = await duckdb.selectBundle(bundles);
  const workerUrl = URL.createObjectURL(
    new Blob([`importScripts("${bundle.mainWorker}");`], { type: "text/javascript" })
  );
  const worker = new Worker(workerUrl);
  const logger = new duckdb.ConsoleLogger();
  const db = new duckdb.AsyncDuckDB(logger, worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  URL.revokeObjectURL(workerUrl);

  state.db = db;
  state.conn = await db.connect();
}

async function queryRows(sql) {
  const res = await state.conn.query(sql);
  const cols = res.schema.fields.map((f) => f.name);
  const rows = [];
  for (let i = 0; i < res.numRows; i++) {
    const obj = {};
    for (const c of cols) {
      const val = res.getChild(c).get(i);
      obj[c] = typeof val === "bigint" ? Number(val) : val;
    }
    rows.push(obj);
  }
  return { cols, rows };
}

function activeCogsTable() {
  const src = document.getElementById("filterSource").value;
  if (src === "accounting" && state.hasAccounting) return "fact_cogs_accounting";
  if (state.hasInvAdj) return "fact_cogs_inv_adj";
  if (state.hasAccounting) return "fact_cogs_accounting";
  return null;
}

function getFilters() {
  return {
    source: document.getElementById("filterSource").value,
    periodMode: document.getElementById("filterPeriodMode").value,
    periodValues: state.ms.period.getSelected(),
    dateFrom: document.getElementById("filterDateFrom").value,
    dateTo: document.getElementById("filterDateTo").value,
    branches: state.ms.branch.getSelected(),
    pts: state.ms.pt.getSelected(),
    categories: state.ms.category.getSelected(),
    itemClass: document.getElementById("filterItemClass").value,
    direction: document.getElementById("filterDirection").value,
    search: document.getElementById("filterSearch").value.trim(),
    exclOpening: document.getElementById("filterExclOpening").checked,
  };
}

function sqlInList(col, arr) {
  if (!arr || arr.length === 0) return null;
  return `${col} IN (${arr.map(sqlQuote).join(", ")})`;
}

function buildPeriodWhere(f) {
  const parts = [];
  if (f.periodMode === "custom") {
    if (f.dateFrom) parts.push(`tx_date >= DATE ${sqlQuote(f.dateFrom)}`);
    if (f.dateTo) parts.push(`tx_date <= DATE ${sqlQuote(f.dateTo)}`);
  } else if (f.periodValues.length > 0) {
    const col = f.periodMode === "month" ? "year_month" : f.periodMode === "quarter" ? "quarter" : "year";
    parts.push(sqlInList(col, f.periodValues));
  }
  return parts;
}

function buildCogsWhere(f) {
  const parts = ["1=1", ...buildPeriodWhere(f)];
  const brCond = sqlInList("branch_short", f.branches);
  if (brCond) parts.push(brCond);
  const ptCond = sqlInList("pt_short", f.pts);
  if (ptCond) parts.push(ptCond);
  const catCond = sqlInList("categ_group", f.categories);
  if (catCond) parts.push(catCond);

  if (f.itemClass === "BHP") parts.push(`COALESCE(is_bhp_tag, FALSE)`);
  else if (f.itemClass === "BTHP") parts.push(`COALESCE(is_bthp_tag, FALSE)`);
  else if (f.itemClass === "MAINAN") parts.push(`COALESCE(is_mainan, FALSE)`);
  else if (f.itemClass === "OTHER") parts.push(`NOT COALESCE(is_bhp_tag, FALSE) AND NOT COALESCE(is_bthp_tag, FALSE) AND NOT COALESCE(is_mainan, FALSE)`);

  if (f.direction !== "ALL") parts.push(`direction = ${sqlQuote(f.direction)}`);
  if (f.exclOpening) parts.push(`NOT COALESCE(is_opening_or_revert, FALSE)`);
  if (f.search) {
    const pat = sqlQuote(`%${f.search.toLowerCase()}%`);
    parts.push(
      `(LOWER(COALESCE(sku, '')) LIKE ${pat} OR LOWER(COALESCE(product_name, '')) LIKE ${pat} OR LOWER(COALESCE(reference, '')) LIKE ${pat} OR LOWER(COALESCE(du_name, '')) LIKE ${pat})`
    );
  }
  return parts.join(" AND ");
}

function buildRevenueWhere(f) {
  const parts = ["1=1", ...buildPeriodWhere(f)];
  const brCond = sqlInList("branch_short", f.branches);
  if (brCond) parts.push(brCond);
  const ptCond = sqlInList("pt_short", f.pts);
  if (ptCond) parts.push(ptCond);
  return parts.join(" AND ");
}

function buildInvWhere(f, velocityOverride = null) {
  const parts = ["1=1"];
  const brCond = sqlInList("branch_short", f.branches);
  if (brCond) parts.push(brCond);
  const ptCond = sqlInList("pt_short", f.pts);
  if (ptCond) parts.push(ptCond);
  const catCond = sqlInList("categ_group", f.categories);
  if (catCond) parts.push(catCond);
  if (f.search) {
    const pat = sqlQuote(`%${f.search.toLowerCase()}%`);
    parts.push(
      `(LOWER(COALESCE(sku, '')) LIKE ${pat} OR LOWER(COALESCE(product_name, '')) LIKE ${pat} OR LOWER(COALESCE(location_name, '')) LIKE ${pat})`
    );
  }
  const vel = velocityOverride || document.getElementById("filterInvVelocity")?.value || "ALL";
  if (vel === "EXPIRED") parts.push(`COALESCE(is_expired_loc, FALSE)`);
  else if (vel !== "ALL") parts.push(`COALESCE(velocity_tag, 'Normal') = ${sqlQuote(vel)}`);
  return parts.join(" AND ");
}

function getChart(id) {
  if (!state.charts[id]) {
    state.charts[id] = echarts.init(document.getElementById(id));
  }
  return state.charts[id];
}

function chartColors() {
  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  return {
    text: isLight ? "#334155" : "#cbd5e1",
    grid: isLight ? "#e2e8f0" : "#243240",
  };
}

function updatePeriodOptions() {
  const mode = document.getElementById("filterPeriodMode").value;
  const periodWrap = document.getElementById("periodValueWrap");
  const fromWrap = document.getElementById("dateFromWrap");
  const toWrap = document.getElementById("dateToWrap");
  const label = document.getElementById("periodValueLabel");

  if (mode === "custom") {
    periodWrap.style.display = "none";
    fromWrap.style.display = "block";
    toWrap.style.display = "block";
    return;
  }
  periodWrap.style.display = "block";
  fromWrap.style.display = "none";
  toWrap.style.display = "none";

  const labels = {
    month: ["Pilih Bulan (Multi-Pilih)", "Semua Bulan"],
    quarter: ["Pilih Kuartal (Multi-Pilih)", "Semua Kuartal"],
    year: ["Pilih Tahun (Multi-Pilih)", "Semua Tahun"],
  };
  label.textContent = labels[mode][0];
  state.ms.period.placeholderAll = labels[mode][1];
  state.ms.period.setOptions(state.periodOptions[mode] || [], false);
}

async function populateFilterOptions() {
  const branchSet = new Set();
  const ptSet = new Set();
  const catSet = new Set();
  state.branchToPt = new Map();

  const tbl = activeCogsTable();
  const srcSel = document.getElementById("filterSource");
  if (srcSel.value === "accounting" && !state.hasAccounting && state.hasInvAdj) srcSel.value = "inv_adj";
  else if (srcSel.value === "inv_adj" && !state.hasInvAdj && state.hasAccounting) srcSel.value = "accounting";

  const addBranchPt = (rows) => {
    for (const r of rows) {
      if (!r.branch_short || !r.pt_short) continue;
      branchSet.add(r.branch_short);
      ptSet.add(r.pt_short);
      if (!state.branchToPt.has(r.branch_short)) state.branchToPt.set(r.branch_short, new Set());
      state.branchToPt.get(r.branch_short).add(r.pt_short);
    }
  };

  if (tbl) {
    const bp = await queryRows(`SELECT DISTINCT branch_short, pt_short FROM ${tbl}`);
    addBranchPt(bp.rows);

    const cats = await queryRows(`SELECT DISTINCT categ_group FROM ${tbl} WHERE categ_group IS NOT NULL ORDER BY 1`);
    cats.rows.forEach((r) => catSet.add(r.categ_group));

    const months = await queryRows(`SELECT DISTINCT year_month FROM ${tbl} WHERE year_month IS NOT NULL ORDER BY 1 DESC`);
    const quarters = await queryRows(`SELECT DISTINCT quarter FROM ${tbl} WHERE quarter IS NOT NULL ORDER BY 1 DESC`);
    const years = await queryRows(`SELECT DISTINCT year FROM ${tbl} WHERE year IS NOT NULL ORDER BY 1 DESC`);
    state.periodOptions.month = months.rows.map((r) => r.year_month);
    state.periodOptions.quarter = quarters.rows.map((r) => r.quarter);
    state.periodOptions.year = years.rows.map((r) => r.year);

    const dates = await queryRows(`SELECT MIN(tx_date)::VARCHAR AS dmin, MAX(tx_date)::VARCHAR AS dmax FROM ${tbl}`);
    if (dates.rows[0]?.dmin) {
      document.getElementById("filterDateFrom").value = dates.rows[0].dmin.slice(0, 10);
      document.getElementById("filterDateTo").value = dates.rows[0].dmax.slice(0, 10);
    }
  }

  if (state.hasInv) {
    const bp = await queryRows(`SELECT DISTINCT branch_short, pt_short FROM fact_inventory_onhand`);
    addBranchPt(bp.rows);
    const cats = await queryRows(`SELECT DISTINCT categ_group FROM fact_inventory_onhand WHERE categ_group IS NOT NULL ORDER BY 1`);
    cats.rows.forEach((r) => catSet.add(r.categ_group));
  }

  if (state.hasRevenue) {
    const bp = await queryRows(`SELECT DISTINCT branch_short, pt_short FROM fact_revenue_daily`);
    addBranchPt(bp.rows);
  }

  state.ms.branch.setOptions([...branchSet].sort(), true);
  state.ms.pt.setOptions([...ptSet].sort(), true);
  state.ms.category.setOptions([...catSet].sort(), true);
  updatePeriodOptions();
}

function handleBranchSelectionChange(selectedBranches) {
  if (selectedBranches.length > 0) {
    const pts = new Set();
    for (const b of selectedBranches) {
      const mapped = state.branchToPt.get(b);
      if (mapped) mapped.forEach((p) => pts.add(p));
    }
    state.ms.pt.setSelected([...pts], true);
  } else {
    state.ms.pt.setSelected([], true);
  }
}

async function refreshAllViews() {
  const tbl = activeCogsTable();
  if (!tbl && !state.hasInv) return;

  const f = getFilters();
  const cogsWhere = buildCogsWhere(f);
  const revWhere = buildRevenueWhere(f);
  const invWhere = buildInvWhere(f, "ALL");
  const palette = chartColors();

  // 1. Revenue KPI
  let totalRev = 0;
  if (state.hasRevenue) {
    const { rows } = await queryRows(`
      SELECT CAST(COALESCE(SUM(revenue_amount), 0) AS DOUBLE) AS rev, COUNT(*) AS cnt
      FROM fact_revenue_daily WHERE ${revWhere}
    `);
    totalRev = Number(rows[0]?.rev || 0);
    document.getElementById("kpiRevenue").textContent = fmtIDR(totalRev);
  } else {
    document.getElementById("kpiRevenue").textContent = "Rp 0,00";
  }

  // 2. COGS, Qty, BHP/BTHP/Mainan KPIs
  if (tbl) {
    document.getElementById("kpiNetCogsLabel").textContent =
      tbl === "fact_cogs_accounting" ? "Total Net COGS (5102.02)" : "Total Net COGS (Inv. Adj. Fisik)";

    const { rows } = await queryRows(`
      SELECT
        COUNT(*) AS cnt,
        CAST(COALESCE(SUM(cogs_value), 0) AS DOUBLE) AS net_cogs,
        CAST(COALESCE(SUM(cogs_qty), 0) AS DOUBLE) AS total_qty,
        CAST(COALESCE(SUM(CASE WHEN COALESCE(is_bhp_tag, FALSE) THEN cogs_value ELSE 0 END), 0) AS DOUBLE) AS bhp_val,
        CAST(COALESCE(SUM(CASE WHEN COALESCE(is_bthp_tag, FALSE) THEN cogs_value ELSE 0 END), 0) AS DOUBLE) AS bthp_val,
        CAST(COALESCE(SUM(CASE WHEN COALESCE(is_mainan, FALSE) THEN cogs_value ELSE 0 END), 0) AS DOUBLE) AS mainan_val
      FROM ${tbl} WHERE ${cogsWhere}
    `);
    const r = rows[0] || {};
    const cogs = Number(r.net_cogs || 0);
    const bhp = Number(r.bhp_val || 0);
    const bthp = Number(r.bthp_val || 0);
    const mainan = Number(r.mainan_val || 0);

    document.getElementById("kpiNetCogs").textContent = fmtIDR(cogs);
    document.getElementById("kpiNetCogsSub").textContent = `${fmtNum(r.cnt)} baris transaksi`;
    document.getElementById("kpiTotalQty").textContent = fmtNum(r.total_qty);

    const pct = (x) => (totalRev > 0 ? (x / totalRev) * 100 : 0);
    document.getElementById("kpiPctCogsRev").textContent = totalRev > 0 ? fmtPct(pct(cogs)) : "-";
    document.getElementById("kpiPctBhpRev").textContent = totalRev > 0 ? fmtPct(pct(bhp)) : "-";
    document.getElementById("kpiPctBhpRevSub").textContent = `${fmtIDR(bhp)} (Tag BHP)`;
    document.getElementById("kpiPctBthpRev").textContent = totalRev > 0 ? fmtPct(pct(bthp)) : "-";
    document.getElementById("kpiPctBthpRevSub").textContent = `${fmtIDR(bthp)} (Tag BTHP)`;
    document.getElementById("kpiPctMainanRev").textContent = totalRev > 0 ? fmtPct(pct(mainan)) : "-";
    document.getElementById("kpiPctMainanRevSub").textContent = `${fmtIDR(mainan)} (Item Mainan)`;
  }

  if (state.hasInv) {
    const { rows } = await queryRows(`
      SELECT
        CAST(COALESCE(SUM(quantity), 0) AS DOUBLE) AS qty,
        CAST(COALESCE(SUM(inventory_value), 0) AS DOUBLE) AS val
      FROM fact_inventory_onhand WHERE ${invWhere}
    `);
    document.getElementById("kpiOnHandVal").textContent = fmtIDR(rows[0]?.val || 0);
    document.getElementById("kpiOnHandSub").textContent = `Qty: ${fmtNum(rows[0]?.qty || 0)} unit`;
  }

  // 3. Trend Chart (Revenue vs COGS + % COGS/Rev)
  if (tbl) {
    const grp = f.periodMode === "quarter" ? "quarter" : f.periodMode === "year" ? "year" : "year_month";
    const revJoin = state.hasRevenue
      ? `LEFT JOIN (SELECT ${grp} AS pk, CAST(SUM(revenue_amount) AS DOUBLE) AS rev FROM fact_revenue_daily WHERE ${revWhere} GROUP BY 1) r ON c.pk = r.pk`
      : "";
    const { rows } = await queryRows(`
      SELECT
        c.pk,
        c.cogs,
        CAST(COALESCE(${state.hasRevenue ? "r.rev" : "0"}, 0) AS DOUBLE) AS rev
      FROM (
        SELECT ${grp} AS pk, CAST(SUM(cogs_value) AS DOUBLE) AS cogs
        FROM ${tbl} WHERE ${cogsWhere}
        GROUP BY 1
      ) c
      ${revJoin}
      ORDER BY 1
    `);

    getChart("chartMonthly").setOption({
      tooltip: { trigger: "axis" },
      legend: { textStyle: { color: palette.text } },
      grid: { left: 82, right: 64, top: 40, bottom: 35 },
      xAxis: { type: "category", data: rows.map((r) => r.pk), axisLabel: { color: palette.text } },
      yAxis: [
        {
          type: "value",
          name: "IDR",
          axisLabel: { color: palette.text, formatter: (v) => (v / 1e6).toFixed(0) + " jt" },
          splitLine: { lineStyle: { color: palette.grid } },
        },
        {
          type: "value",
          name: "% COGS/Rev",
          axisLabel: { color: palette.text, formatter: (v) => v.toFixed(1) + "%" },
          splitLine: { show: false },
        },
      ],
      series: [
        { name: "Revenue", type: "bar", data: rows.map((r) => Number(r.rev.toFixed(2))), itemStyle: { color: "#38bdf8" } },
        { name: "Net COGS", type: "bar", data: rows.map((r) => Number(r.cogs.toFixed(2))), itemStyle: { color: "#14b8a6" } },
        {
          name: "% COGS / Revenue",
          type: "line",
          yAxisIndex: 1,
          smooth: true,
          data: rows.map((r) => (r.rev > 0 ? Number(((r.cogs / r.rev) * 100).toFixed(2)) : 0)),
          itemStyle: { color: "#f59e0b" },
          lineStyle: { width: 3 },
        },
      ],
    });

    // Branch COGS + Ratio Charts
    const brSql = state.hasRevenue
      ? `
        SELECT
          c.branch_short,
          c.cogs,
          CAST(COALESCE(r.rev, 0) AS DOUBLE) AS rev,
          CASE WHEN COALESCE(r.rev, 0) > 0 THEN (c.cogs / r.rev) * 100.0 ELSE 0.0 END AS ratio
        FROM (SELECT branch_short, CAST(SUM(cogs_value) AS DOUBLE) AS cogs FROM ${tbl} WHERE ${cogsWhere} GROUP BY 1) c
        LEFT JOIN (SELECT branch_short, CAST(SUM(revenue_amount) AS DOUBLE) AS rev FROM fact_revenue_daily WHERE ${revWhere} GROUP BY 1) r
          ON c.branch_short = r.branch_short
      `
      : `SELECT branch_short, CAST(SUM(cogs_value) AS DOUBLE) AS cogs, 0.0 AS rev, 0.0 AS ratio FROM ${tbl} WHERE ${cogsWhere} GROUP BY 1`;

    const brAll = await queryRows(brSql);
    const topCogs = [...brAll.rows].sort((a, b) => b.cogs - a.cogs).slice(0, 30).reverse();
    getChart("chartBranchCogs").setOption({
      tooltip: { trigger: "axis" },
      grid: { left: 175, right: 32, top: 14, bottom: 28 },
      xAxis: {
        type: "value",
        axisLabel: { color: palette.text, formatter: (v) => (v / 1e6).toFixed(0) + " jt" },
        splitLine: { lineStyle: { color: palette.grid } },
      },
      yAxis: { type: "category", data: topCogs.map((r) => r.branch_short), axisLabel: { color: palette.text, fontSize: 11 } },
      series: [{ type: "bar", data: topCogs.map((r) => Number(r.cogs.toFixed(2))), itemStyle: { color: "#14b8a6", borderRadius: [0, 4, 4, 0] } }],
    });

    const topRatio = [...brAll.rows].filter((r) => r.rev > 0).sort((a, b) => b.ratio - a.ratio).slice(0, 30).reverse();
    getChart("chartBranchRatio").setOption({
      tooltip: { trigger: "axis", valueFormatter: (v) => `${v}%` },
      grid: { left: 175, right: 32, top: 14, bottom: 28 },
      xAxis: {
        type: "value",
        axisLabel: { color: palette.text, formatter: (v) => v + "%" },
        splitLine: { lineStyle: { color: palette.grid } },
      },
      yAxis: { type: "category", data: topRatio.map((r) => r.branch_short), axisLabel: { color: palette.text, fontSize: 11 } },
      series: [{ type: "bar", data: topRatio.map((r) => Number(r.ratio.toFixed(2))), itemStyle: { color: "#f59e0b", borderRadius: [0, 4, 4, 0] } }],
    });

    // Category Donut & BHP/BTHP/Mainan Mix
    const cats = await queryRows(`
      SELECT categ_group, CAST(SUM(cogs_value) AS DOUBLE) AS net_cogs
      FROM ${tbl} WHERE ${cogsWhere}
      GROUP BY categ_group HAVING SUM(cogs_value) > 0 ORDER BY net_cogs DESC LIMIT 12
    `);
    getChart("chartCategory").setOption({
      tooltip: { trigger: "item" },
      series: [{ type: "pie", radius: ["44%", "74%"], label: { color: palette.text, formatter: "{b}: {d}%" }, data: cats.rows.map((r) => ({ name: r.categ_group, value: Number(r.net_cogs.toFixed(2)) })) }],
    });

    const mix = await queryRows(`
      SELECT COALESCE(item_class, 'Lainnya') AS cls, CAST(SUM(cogs_value) AS DOUBLE) AS net_cogs
      FROM ${tbl} WHERE ${cogsWhere}
      GROUP BY 1 HAVING SUM(cogs_value) > 0 ORDER BY net_cogs DESC
    `);
    getChart("chartClassMix").setOption({
      tooltip: { trigger: "item" },
      series: [{ type: "pie", radius: ["44%", "74%"], label: { color: palette.text, formatter: "{b}: {d}%" }, data: mix.rows.map((r) => ({ name: r.cls, value: Number(r.net_cogs.toFixed(2)) })) }],
    });
  }

  await refreshCogsDetailViews();
  await refreshInventoryViews();
  await refreshForecastView();
}

// --- Analisa Detail COGS (3 Bagian) ---
async function refreshCogsDetailViews() {
  const tbl = activeCogsTable();
  if (!tbl) return;
  const f = getFilters();
  const cogsWhere = buildCogsWhere(f);
  const revWhere = buildRevenueWhere(f);
  const palette = chartColors();

  // Bagian 1: Summary COGS per Cabang (with Revenue & % BHP/BTHP/Mainan)
  const revJoin = state.hasRevenue
    ? `LEFT JOIN (SELECT branch_short, CAST(SUM(revenue_amount) AS DOUBLE) AS rev FROM fact_revenue_daily WHERE ${revWhere} GROUP BY 1) r ON c.branch_short = r.branch_short`
    : "";
  const sumRes = await queryRows(`
    SELECT
      c.branch_short,
      c.pt_short,
      CAST(COALESCE(${state.hasRevenue ? "r.rev" : "0"}, 0) AS DOUBLE) AS rev,
      c.cogs,
      c.qty,
      c.bhp,
      c.bthp,
      c.mainan
    FROM (
      SELECT
        branch_short,
        ANY_VALUE(pt_short) AS pt_short,
        CAST(SUM(cogs_value) AS DOUBLE) AS cogs,
        CAST(SUM(cogs_qty) AS DOUBLE) AS qty,
        CAST(SUM(CASE WHEN COALESCE(is_bhp_tag, FALSE) THEN cogs_value ELSE 0 END) AS DOUBLE) AS bhp,
        CAST(SUM(CASE WHEN COALESCE(is_bthp_tag, FALSE) THEN cogs_value ELSE 0 END) AS DOUBLE) AS bthp,
        CAST(SUM(CASE WHEN COALESCE(is_mainan, FALSE) THEN cogs_value ELSE 0 END) AS DOUBLE) AS mainan
      FROM ${tbl} WHERE ${cogsWhere}
      GROUP BY branch_short
    ) c
    ${revJoin}
    ORDER BY c.cogs DESC
  `);

  document.getElementById("cogsSummaryBody").innerHTML = sumRes.rows
    .map((r) => {
      const p = (x) => (r.rev > 0 ? fmtPct((x / r.rev) * 100) : "-");
      return `
        <tr>
          <td><strong>${escHtml(r.branch_short)}</strong></td>
          <td>${escHtml(r.pt_short)}</td>
          <td class="num">${fmtIDR(r.rev)}</td>
          <td class="num"><strong>${fmtIDR(r.cogs)}</strong></td>
          <td class="num">${fmtNum(r.qty)}</td>
          <td class="num"><strong>${p(r.cogs)}</strong></td>
          <td class="num">${fmtIDR(r.bhp)}</td>
          <td class="num">${p(r.bhp)}</td>
          <td class="num">${fmtIDR(r.bthp)}</td>
          <td class="num">${p(r.bthp)}</td>
          <td class="num">${fmtIDR(r.mainan)}</td>
          <td class="num">${p(r.mainan)}</td>
        </tr>`;
    })
    .join("");

  // Bagian 2: Rincian per DU / Ruangan
  const duAgg = await queryRows(`
    SELECT
      COALESCE(NULLIF(du_name, ''), 'Lainnya') AS du_name,
      CAST(SUM(cogs_value) AS DOUBLE) AS cogs
    FROM ${tbl} WHERE ${cogsWhere}
    GROUP BY 1 ORDER BY cogs DESC LIMIT 20
  `);
  const duRev = [...duAgg.rows].reverse();
  getChart("chartDu").setOption({
    tooltip: { trigger: "axis" },
    grid: { left: 170, right: 30, top: 14, bottom: 28 },
    xAxis: { type: "value", axisLabel: { color: palette.text, formatter: (v) => (v / 1e6).toFixed(1) + " jt" }, splitLine: { lineStyle: { color: palette.grid } } },
    yAxis: { type: "category", data: duRev.map((r) => r.du_name), axisLabel: { color: palette.text } },
    series: [{ type: "bar", data: duRev.map((r) => Number(r.cogs.toFixed(2))), itemStyle: { color: "#a78bfa", borderRadius: [0, 4, 4, 0] } }],
  });

  const duRows = await queryRows(`
    WITH tot AS (SELECT CAST(COALESCE(SUM(cogs_value), 0) AS DOUBLE) AS grand FROM ${tbl} WHERE ${cogsWhere})
    SELECT
      branch_short,
      ANY_VALUE(pt_short) AS pt_short,
      COALESCE(NULLIF(du_name, ''), 'Lainnya') AS du_name,
      COUNT(*) AS tx,
      CAST(SUM(cogs_qty) AS DOUBLE) AS qty,
      CAST(SUM(cogs_value) AS DOUBLE) AS cogs,
      CAST(SUM(CASE WHEN COALESCE(is_bhp_tag, FALSE) THEN cogs_value ELSE 0 END) AS DOUBLE) AS bhp,
      CAST(SUM(CASE WHEN COALESCE(is_bthp_tag, FALSE) THEN cogs_value ELSE 0 END) AS DOUBLE) AS bthp,
      CAST(SUM(CASE WHEN COALESCE(is_mainan, FALSE) THEN cogs_value ELSE 0 END) AS DOUBLE) AS mainan,
      MAX(tot.grand) AS grand
    FROM ${tbl}, tot WHERE ${cogsWhere}
    GROUP BY branch_short, 3
    ORDER BY cogs DESC LIMIT 500
  `);
  document.getElementById("cogsDuBody").innerHTML = duRows.rows
    .map(
      (r) => `
      <tr>
        <td><strong>${escHtml(r.branch_short)}</strong></td>
        <td>${escHtml(r.pt_short)}</td>
        <td><span class="badge purple">${escHtml(r.du_name)}</span></td>
        <td class="num">${fmtNum(r.tx)}</td>
        <td class="num">${fmtNum(r.qty)}</td>
        <td class="num"><strong>${fmtIDR(r.cogs)}</strong></td>
        <td class="num">${r.grand > 0 ? fmtPct((r.cogs / r.grand) * 100) : "-"}</td>
        <td class="num">${fmtIDR(r.bhp)}</td>
        <td class="num">${fmtIDR(r.bthp)}</td>
        <td class="num">${fmtIDR(r.mainan)}</td>
      </tr>`
    )
    .join("");

  // Bagian 3: Rincian per Item
  const topP = await queryRows(`
    SELECT COALESCE(NULLIF(sku,''), 'NO-SKU') || ' — ' || LEFT(COALESCE(product_name,''), 38) AS label, CAST(SUM(cogs_value) AS DOUBLE) AS net_cogs
    FROM ${tbl} WHERE ${cogsWhere}
    GROUP BY 1 ORDER BY net_cogs DESC LIMIT 20
  `);
  const revP = [...topP.rows].reverse();
  getChart("chartTopProducts").setOption({
    tooltip: { trigger: "axis" },
    grid: { left: 260, right: 30, top: 12, bottom: 28 },
    xAxis: { type: "value", axisLabel: { color: palette.text, formatter: (v) => (v / 1e6).toFixed(1) + " jt" }, splitLine: { lineStyle: { color: palette.grid } } },
    yAxis: { type: "category", data: revP.map((r) => r.label), axisLabel: { color: palette.text, fontSize: 11 } },
    series: [{ type: "bar", data: revP.map((r) => Number(r.net_cogs.toFixed(2))), itemStyle: { color: "#38bdf8", borderRadius: [0, 4, 4, 0] } }],
  });

  const itemAgg = await queryRows(`
    WITH tot AS (SELECT CAST(COALESCE(SUM(cogs_value), 0) AS DOUBLE) AS grand FROM ${tbl} WHERE ${cogsWhere})
    SELECT
      sku,
      ANY_VALUE(product_name) AS product_name,
      ANY_VALUE(COALESCE(item_class, 'Lainnya')) AS item_class,
      ANY_VALUE(categ_group) AS categ_group,
      ANY_VALUE(uom_name) AS uom_name,
      COUNT(*) AS tx,
      CAST(SUM(cogs_qty) AS DOUBLE) AS qty,
      CAST(AVG(unit_cost) AS DOUBLE) AS avg_cost,
      CAST(SUM(cogs_value) AS DOUBLE) AS cogs,
      MAX(tot.grand) AS grand
    FROM ${tbl}, tot WHERE ${cogsWhere}
    GROUP BY sku
    ORDER BY cogs DESC LIMIT 500
  `);
  document.getElementById("cogsItemsBody").innerHTML = itemAgg.rows
    .map(
      (r) => `
      <tr>
        <td>${escHtml(r.sku)}</td>
        <td>${escHtml(r.product_name)}</td>
        <td><span class="badge info">${escHtml(r.item_class)}</span></td>
        <td>${escHtml(r.categ_group)}</td>
        <td>${escHtml(r.uom_name)}</td>
        <td class="num">${fmtNum(r.tx)}</td>
        <td class="num">${fmtNum(r.qty)}</td>
        <td class="num">${fmtIDR(r.avg_cost)}</td>
        <td class="num"><strong>${fmtIDR(r.cogs)}</strong></td>
        <td class="num">${r.grand > 0 ? fmtPct((r.cogs / r.grand) * 100) : "-"}</td>
      </tr>`
    )
    .join("");

  await refreshCogsTxPage();
}

async function refreshCogsTxPage() {
  const tbl = activeCogsTable();
  if (!tbl) return;
  const where = buildCogsWhere(getFilters());
  const offset = state.cogsPage * state.pageSize;
  const { rows } = await queryRows(`
    SELECT
      STRFTIME(tx_at_wib, '%Y-%m-%d') AS dt,
      branch_short,
      pt_short,
      COALESCE(du_name, branch_location) AS du_loc,
      direction,
      COALESCE(item_class, 'Lainnya') AS item_class,
      sku,
      product_name,
      categ_group,
      cogs_qty,
      uom_name,
      unit_cost,
      cogs_value,
      reference
    FROM ${tbl} WHERE ${where}
    ORDER BY tx_at_wib DESC
    LIMIT ${state.pageSize} OFFSET ${offset}
  `);

  document.getElementById("cogsTableBody").innerHTML = rows
    .map(
      (r) => `
      <tr>
        <td>${escHtml(r.dt)}</td>
        <td><strong>${escHtml(r.branch_short)}</strong></td>
        <td>${escHtml(r.pt_short)}</td>
        <td>${escHtml(r.du_loc)}</td>
        <td><span class="badge ${r.direction === "COGS_OUT" ? "out" : "in"}">${escHtml(r.direction)}</span></td>
        <td>${escHtml(r.item_class)}</td>
        <td>${escHtml(r.sku)}</td>
        <td>${escHtml(r.product_name)}</td>
        <td>${escHtml(r.categ_group)}</td>
        <td class="num">${fmtNum(r.cogs_qty)}</td>
        <td>${escHtml(r.uom_name)}</td>
        <td class="num">${fmtIDR(r.unit_cost)}</td>
        <td class="num"><strong>${fmtIDR(r.cogs_value)}</strong></td>
        <td>${escHtml(r.reference)}</td>
      </tr>`
    )
    .join("");
  document.getElementById("cogsPageInfo").textContent = `Halaman ${state.cogsPage + 1} (${rows.length} baris)`;
}

// --- Enhanced Inventory On-Hand ---
async function refreshInventoryViews() {
  if (!state.hasInv) return;
  const tbl = activeCogsTable();
  const f = getFilters();
  const invAllWhere = buildInvWhere(f, "ALL");
  const invDetailWhere = buildInvWhere(f);
  const palette = chartColors();

  // KPIs
  const kpi = await queryRows(`
    SELECT
      CAST(COALESCE(SUM(inventory_value), 0) AS DOUBLE) AS total_val,
      COUNT(DISTINCT product_id) AS skus,
      CAST(COALESCE(SUM(CASE WHEN COALESCE(velocity_tag,'Normal') = 'Deadstock' THEN inventory_value ELSE 0 END), 0) AS DOUBLE) AS dead_val,
      CAST(COALESCE(SUM(CASE WHEN COALESCE(velocity_tag,'Normal') = 'Slow' THEN inventory_value ELSE 0 END), 0) AS DOUBLE) AS slow_val,
      CAST(COALESCE(SUM(CASE WHEN COALESCE(is_expired_loc, FALSE) THEN inventory_value ELSE 0 END), 0) AS DOUBLE) AS exp_val
    FROM fact_inventory_onhand WHERE ${invAllWhere}
  `);
  const kr = kpi.rows[0] || {};
  document.getElementById("invKpiTotal").textContent = fmtIDR(kr.total_val);
  document.getElementById("invKpiTotalSub").textContent = `${fmtNum(kr.skus)} SKU unik`;
  document.getElementById("invKpiDead").textContent = fmtIDR(kr.dead_val);
  document.getElementById("invKpiSlow").textContent = fmtIDR(kr.slow_val);
  document.getElementById("invKpiExpired").textContent = fmtIDR(kr.exp_val);

  // Compute Avg Monthly COGS burn rate (last 3 months with non-opening transactions) per branch
  let avgBurnMap = new Map();
  let totalAvgBurn = 0;
  if (tbl) {
    const brCond = sqlInList("branch_short", f.branches);
    const ptCond = sqlInList("pt_short", f.pts);
    const burnWhere = ["NOT COALESCE(is_opening_or_revert, FALSE)"];
    if (brCond) burnWhere.push(brCond);
    if (ptCond) burnWhere.push(ptCond);

    const burnRes = await queryRows(`
      WITH recent_months AS (
        SELECT DISTINCT year_month FROM ${tbl}
        WHERE NOT COALESCE(is_opening_or_revert, FALSE) AND year_month IS NOT NULL
        ORDER BY 1 DESC LIMIT 3
      ),
      m_cnt AS (SELECT GREATEST(COUNT(*), 1) AS n FROM recent_months)
      SELECT
        c.branch_short,
        CAST(SUM(c.cogs_value) / MAX(m_cnt.n) AS DOUBLE) AS avg_monthly_cogs
      FROM ${tbl} c, m_cnt
      WHERE c.year_month IN (SELECT year_month FROM recent_months)
        AND ${burnWhere.join(" AND ")}
      GROUP BY c.branch_short
    `);
    for (const r of burnRes.rows) {
      avgBurnMap.set(r.branch_short, Number(r.avg_monthly_cogs || 0));
      totalAvgBurn += Number(r.avg_monthly_cogs || 0);
    }
  }
  const overallCov = totalAvgBurn > 0 ? Number(kr.total_val || 0) / totalAvgBurn : 0;
  document.getElementById("invKpiCoverage").textContent = overallCov > 0 ? `${overallCov.toFixed(1)} Bulan` : "-";

  // Chart 1: Branch Inventory
  const invBr = await queryRows(`
    SELECT branch_short, CAST(SUM(inventory_value) AS DOUBLE) AS val
    FROM fact_inventory_onhand WHERE ${invAllWhere}
    GROUP BY branch_short ORDER BY val DESC LIMIT 30
  `);
  const invRev = [...invBr.rows].reverse();
  getChart("chartBranchInv").setOption({
    tooltip: { trigger: "axis" },
    grid: { left: 175, right: 32, top: 14, bottom: 28 },
    xAxis: { type: "value", axisLabel: { color: palette.text, formatter: (v) => (v / 1e6).toFixed(0) + " jt" }, splitLine: { lineStyle: { color: palette.grid } } },
    yAxis: { type: "category", data: invRev.map((r) => r.branch_short), axisLabel: { color: palette.text, fontSize: 11 } },
    series: [{ type: "bar", data: invRev.map((r) => Number(r.val.toFixed(2))), itemStyle: { color: "#f59e0b", borderRadius: [0, 4, 4, 0] } }],
  });

  // Chart 2: Velocity breakdown
  const velRes = await queryRows(`
    SELECT COALESCE(velocity_tag, 'Normal') AS vel, CAST(SUM(inventory_value) AS DOUBLE) AS val
    FROM fact_inventory_onhand WHERE ${invAllWhere}
    GROUP BY 1 ORDER BY val DESC
  `);
  getChart("chartInvVelocity").setOption({
    tooltip: { trigger: "item" },
    series: [{ type: "pie", radius: ["44%", "74%"], label: { color: palette.text, formatter: "{b}: {d}%" }, data: velRes.rows.map((r) => ({ name: r.vel, value: Number(r.val.toFixed(2)) })) }],
  });

  // Health Matrix Table
  const summary = await queryRows(`
    SELECT
      branch_short,
      ANY_VALUE(pt_short) AS pt_short,
      COUNT(DISTINCT product_id) AS skus,
      CAST(SUM(quantity) AS DOUBLE) AS qty,
      CAST(SUM(inventory_value) AS DOUBLE) AS inv_val,
      CAST(SUM(CASE WHEN COALESCE(velocity_tag,'Normal') = 'Deadstock' THEN inventory_value ELSE 0 END) AS DOUBLE) AS dead_val,
      CAST(SUM(CASE WHEN COALESCE(is_expired_loc, FALSE) THEN inventory_value ELSE 0 END) AS DOUBLE) AS exp_val
    FROM fact_inventory_onhand WHERE ${invAllWhere}
    GROUP BY branch_short ORDER BY inv_val DESC
  `);

  document.getElementById("invSummaryBody").innerHTML = summary.rows
    .map((r) => {
      const burn = avgBurnMap.get(r.branch_short) || 0;
      const cov = burn > 0 ? r.inv_val / burn : 0;
      let statusBadge = `<span class="badge healthy">Sehat</span>`;
      if (cov > 6) statusBadge = `<span class="badge overstock">Overstock (&gt;6 bln)</span>`;
      else if (burn > 0 && cov < 1) statusBadge = `<span class="badge out">Low Stock (&lt;1 bln)</span>`;
      else if (burn === 0) statusBadge = `<span class="badge info">No Burn Data</span>`;
      return `
        <tr>
          <td><strong>${escHtml(r.branch_short)}</strong></td>
          <td>${escHtml(r.pt_short)}</td>
          <td class="num">${fmtNum(r.skus)}</td>
          <td class="num">${fmtNum(r.qty)}</td>
          <td class="num"><strong>${fmtIDR(r.inv_val)}</strong></td>
          <td class="num">${fmtIDR(burn)}</td>
          <td class="num">${cov > 0 ? cov.toFixed(1) + " bln" : "-"}</td>
          <td class="num">${fmtIDR(r.dead_val)}</td>
          <td class="num">${fmtIDR(r.exp_val)}</td>
          <td>${statusBadge}</td>
        </tr>`;
    })
    .join("");

  // Detail Table
  const offset = state.invPage * state.pageSize;
  const detail = await queryRows(`
    SELECT branch_short, pt_short, location_name, COALESCE(velocity_tag, 'Normal') AS velocity_tag,
           COALESCE(item_class, 'Lainnya') AS item_class, sku, product_name, categ_group,
           COALESCE(lot_name, '-') AS lot_name, quantity, available_quantity, unit_value, inventory_value
    FROM fact_inventory_onhand WHERE ${invDetailWhere}
    ORDER BY inventory_value DESC LIMIT ${state.pageSize} OFFSET ${offset}
  `);
  document.getElementById("invDetailBody").innerHTML = detail.rows
    .map((r) => {
      const vCls = r.velocity_tag === "Deadstock" ? "deadstock" : r.velocity_tag === "Slow" ? "slow" : r.velocity_tag === "Fast" ? "fast" : "info";
      return `
        <tr>
          <td><strong>${escHtml(r.branch_short)}</strong></td>
          <td>${escHtml(r.pt_short)}</td>
          <td>${escHtml(r.location_name)}</td>
          <td><span class="badge ${vCls}">${escHtml(r.velocity_tag)}</span></td>
          <td>${escHtml(r.item_class)}</td>
          <td>${escHtml(r.sku)}</td>
          <td>${escHtml(r.product_name)}</td>
          <td>${escHtml(r.categ_group)}</td>
          <td>${escHtml(r.lot_name)}</td>
          <td class="num">${fmtNum(r.quantity)}</td>
          <td class="num">${fmtNum(r.available_quantity)}</td>
          <td class="num">${fmtIDR(r.unit_value)}</td>
          <td class="num"><strong>${fmtIDR(r.inventory_value)}</strong></td>
        </tr>`;
    })
    .join("");
  document.getElementById("invPageInfo").textContent = `Halaman ${state.invPage + 1} (${detail.rows.length} baris)`;
}

// --- Forecast (WMA + Linear Regression) ---
function linearForecastNext(series, horizon) {
  const n = series.length;
  if (n === 0) return Array(horizon).fill(0);
  if (n === 1) return Array(horizon).fill(series[0]);

  // Linear regression slope & intercept
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    sx += i;
    sy += series[i];
    sxx += i * i;
    sxy += i * series[i];
  }
  const denom = n * sxx - sx * sx;
  const slope = denom !== 0 ? (n * sxy - sx * sy) / denom : 0;
  const intercept = (sy - slope * sx) / n;

  // Weighted moving average of last up to 3 points
  const tail = series.slice(-3);
  const weights = tail.length === 3 ? [0.2, 0.3, 0.5] : tail.length === 2 ? [0.4, 0.6] : [1.0];
  const wma = tail.reduce((acc, v, idx) => acc + v * weights[idx], 0);

  const out = [];
  for (let h = 1; h <= horizon; h++) {
    const regVal = intercept + slope * (n - 1 + h);
    // Blend 60% WMA anchor + 40% linear trend for stability on volatile clinic stock opname data
    const blended = Math.max(0, 0.6 * (wma + slope * h * 0.5) + 0.4 * regVal);
    out.push(blended);
  }
  return out;
}

function nextMonthKeys(lastYm, count) {
  let [y, m] = lastYm.split("-").map(Number);
  const out = [];
  for (let i = 0; i < count; i++) {
    m++;
    if (m > 12) { m = 1; y++; }
    out.push(`${y}-${String(m).padStart(2, "0")}`);
  }
  return out;
}

async function refreshForecastView() {
  const tbl = activeCogsTable();
  if (!tbl) return;

  const f = getFilters();
  const cogsWhere = buildCogsWhere(f);
  const revWhere = buildRevenueWhere(f);
  const horizon = Number(document.getElementById("fcHorizon").value || 6);
  const revGrowthPct = Number(document.getElementById("fcRevGrowth").value || 0) / 100;
  const cogsEffPct = Number(document.getElementById("fcCogsEff").value || 0) / 100;
  const palette = chartColors();

  const revJoin = state.hasRevenue
    ? `LEFT JOIN (SELECT year_month, CAST(SUM(revenue_amount) AS DOUBLE) AS rev FROM fact_revenue_daily WHERE ${revWhere} GROUP BY 1) r ON c.year_month = r.year_month`
    : "";

  const histRes = await queryRows(`
    SELECT
      c.year_month,
      c.cogs,
      c.bhp,
      c.bthp,
      c.mainan,
      CAST(COALESCE(${state.hasRevenue ? "r.rev" : "0"}, 0) AS DOUBLE) AS rev
    FROM (
      SELECT
        year_month,
        CAST(SUM(cogs_value) AS DOUBLE) AS cogs,
        CAST(SUM(CASE WHEN COALESCE(is_bhp_tag, FALSE) THEN cogs_value ELSE 0 END) AS DOUBLE) AS bhp,
        CAST(SUM(CASE WHEN COALESCE(is_bthp_tag, FALSE) THEN cogs_value ELSE 0 END) AS DOUBLE) AS bthp,
        CAST(SUM(CASE WHEN COALESCE(is_mainan, FALSE) THEN cogs_value ELSE 0 END) AS DOUBLE) AS mainan
      FROM ${tbl} WHERE ${cogsWhere} AND year_month IS NOT NULL
      GROUP BY year_month
    ) c
    ${revJoin}
    ORDER BY c.year_month ASC
  `);

  const hist = histRes.rows;
  if (hist.length === 0) return;

  // Exclude partial trailing month if its volume is < 5% of median (e.g. partial Oct/Nov migration rows)
  const sortedCogs = [...hist].map((h) => h.cogs).sort((a, b) => a - b);
  const medCogs = sortedCogs[Math.floor(sortedCogs.length / 2)] || 0;
  const cleanHist = hist.filter((h, idx) => !(idx === hist.length - 1 && medCogs > 0 && h.cogs < medCogs * 0.05));
  const baseHist = cleanHist.length >= 2 ? cleanHist : hist;

  const fcCogsBase = linearForecastNext(baseHist.map((h) => h.cogs), horizon);
  const fcRevBase = linearForecastNext(baseHist.map((h) => h.rev), horizon);
  const fcBhpBase = linearForecastNext(baseHist.map((h) => h.bhp), horizon);
  const fcBthpBase = linearForecastNext(baseHist.map((h) => h.bthp), horizon);
  const fcMainanBase = linearForecastNext(baseHist.map((h) => h.mainan), horizon);

  const lastYm = baseHist[baseHist.length - 1].year_month;
  const futureYms = nextMonthKeys(lastYm, horizon);

  const combined = baseHist.map((h) => ({
    year_month: h.year_month,
    type: "Aktual",
    rev: h.rev,
    cogs: h.cogs,
    bhp: h.bhp,
    bthp: h.bthp,
    mainan: h.mainan,
  }));

  let sumFcCogs = 0, sumFcRev = 0, sumFcBhp = 0, sumFcBthp = 0, sumFcMainan = 0;
  for (let i = 0; i < horizon; i++) {
    const revMult = Math.pow(1 + revGrowthPct, i + 1);
    const cogsMult = (1 - cogsEffPct) * (revGrowthPct !== 0 ? revMult : 1);
    const row = {
      year_month: futureYms[i],
      type: "Forecast",
      rev: fcRevBase[i] * revMult,
      cogs: Math.max(0, fcCogsBase[i] * cogsMult),
      bhp: Math.max(0, fcBhpBase[i] * cogsMult),
      bthp: Math.max(0, fcBthpBase[i] * cogsMult),
      mainan: Math.max(0, fcMainanBase[i] * cogsMult),
    };
    combined.push(row);
    sumFcCogs += row.cogs;
    sumFcRev += row.rev;
    sumFcBhp += row.bhp;
    sumFcBthp += row.bthp;
    sumFcMainan += row.mainan;
  }

  state.lastForecastRows = combined;
  const avgFcCogs = sumFcCogs / horizon;
  const avgFcRev = sumFcRev / horizon;
  const fcRatio = sumFcRev > 0 ? (sumFcCogs / sumFcRev) * 100 : 0;

  document.getElementById("fcKpiCogs").textContent = fmtIDR(sumFcCogs);
  document.getElementById("fcKpiCogsSub").textContent = `Rata-rata / bln: ${fmtIDR(avgFcCogs)}`;
  document.getElementById("fcKpiRev").textContent = fmtIDR(sumFcRev);
  document.getElementById("fcKpiRevSub").textContent = `Rata-rata / bln: ${fmtIDR(avgFcRev)}`;
  document.getElementById("fcKpiPct").textContent = sumFcRev > 0 ? fmtPct(fcRatio) : "-";
  document.getElementById("fcKpiPctSub").textContent = `BHP: ${fmtIDR(sumFcBhp)} · BTHP: ${fmtIDR(sumFcBthp)} · Mainan: ${fmtIDR(sumFcMainan)}`;

  if (state.hasInv) {
    const invValRes = await queryRows(`SELECT CAST(COALESCE(SUM(inventory_value), 0) AS DOUBLE) AS v FROM fact_inventory_onhand WHERE ${buildInvWhere(f, "ALL")}`);
    const invVal = Number(invValRes.rows[0]?.v || 0);
    const monthsLeft = avgFcCogs > 0 ? invVal / avgFcCogs : 0;
    document.getElementById("fcKpiStockMonths").textContent = monthsLeft > 0 ? `${monthsLeft.toFixed(1)} Bulan` : "-";
  }

  getChart("chartForecast").setOption({
    tooltip: { trigger: "axis" },
    legend: { textStyle: { color: palette.text } },
    grid: { left: 82, right: 64, top: 40, bottom: 35 },
    xAxis: { type: "category", data: combined.map((r) => r.year_month), axisLabel: { color: palette.text } },
    yAxis: [
      { type: "value", name: "IDR", axisLabel: { color: palette.text, formatter: (v) => (v / 1e6).toFixed(0) + " jt" }, splitLine: { lineStyle: { color: palette.grid } } },
      { type: "value", name: "% COGS/Rev", axisLabel: { color: palette.text, formatter: (v) => v.toFixed(1) + "%" }, splitLine: { show: false } },
    ],
    series: [
      {
        name: "Revenue (Aktual)",
        type: "line",
        data: combined.map((r) => (r.type === "Aktual" ? Number(r.rev.toFixed(2)) : null)),
        itemStyle: { color: "#38bdf8" },
        lineStyle: { width: 3 },
      },
      {
        name: "Revenue (Forecast)",
        type: "line",
        data: combined.map((r, idx) => (r.type === "Forecast" || idx === baseHist.length - 1 ? Number(r.rev.toFixed(2)) : null)),
        itemStyle: { color: "#38bdf8" },
        lineStyle: { width: 3, type: "dashed" },
      },
      {
        name: "COGS (Aktual)",
        type: "line",
        data: combined.map((r) => (r.type === "Aktual" ? Number(r.cogs.toFixed(2)) : null)),
        itemStyle: { color: "#14b8a6" },
        lineStyle: { width: 3 },
      },
      {
        name: "COGS (Forecast)",
        type: "line",
        data: combined.map((r, idx) => (r.type === "Forecast" || idx === baseHist.length - 1 ? Number(r.cogs.toFixed(2)) : null)),
        itemStyle: { color: "#f43f5e" },
        lineStyle: { width: 3, type: "dashed" },
      },
      {
        name: "% COGS / Revenue",
        type: "line",
        yAxisIndex: 1,
        data: combined.map((r) => (r.rev > 0 ? Number(((r.cogs / r.rev) * 100).toFixed(2)) : 0)),
        itemStyle: { color: "#f59e0b" },
      },
    ],
  });

  document.getElementById("forecastTableBody").innerHTML = combined
    .slice()
    .reverse()
    .map((r) => {
      const pct = r.rev > 0 ? fmtPct((r.cogs / r.rev) * 100) : "-";
      const badge = r.type === "Forecast" ? `<span class="badge warn">Forecast</span>` : `<span class="badge in">Aktual</span>`;
      return `
        <tr>
          <td><strong>${escHtml(r.year_month)}</strong></td>
          <td>${badge}</td>
          <td class="num">${fmtIDR(r.rev)}</td>
          <td class="num"><strong>${fmtIDR(r.cogs)}</strong></td>
          <td class="num">${pct}</td>
          <td class="num">${fmtIDR(r.bhp)}</td>
          <td class="num">${fmtIDR(r.bthp)}</td>
          <td class="num">${fmtIDR(r.mainan)}</td>
        </tr>`;
    })
    .join("");
}

function downloadCsv(filename, cols, rows) {
  const escapeCsv = (val) => {
    const s = String(val ?? "");
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const lines = [cols.map(escapeCsv).join(",")];
  for (const r of rows) {
    lines.push(cols.map((c) => escapeCsv(r[c])).join(","));
  }
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

async function normalizeView(viewName) {
  const info = await queryRows(`DESCRIBE ${viewName}`);
  const colSet = new Set(info.rows.map((r) => r.column_name));
  const extras = [];
  if (!colSet.has("year")) extras.push("STRFTIME(tx_date, '%Y') AS year");
  if (!colSet.has("quarter")) extras.push("STRFTIME(tx_date, '%Y') || '-Q' || QUARTER(tx_date)::VARCHAR AS quarter");
  if (!colSet.has("pt_short") && colSet.has("company_name")) extras.push("company_name AS pt_short");
  if (!colSet.has("du_name")) extras.push("COALESCE(branch_location, 'Lainnya') AS du_name");
  if (!colSet.has("item_class")) extras.push("'Lainnya' AS item_class");
  if (!colSet.has("is_bhp_tag")) extras.push("FALSE AS is_bhp_tag");
  if (!colSet.has("is_bthp_tag")) extras.push("FALSE AS is_bthp_tag");
  if (!colSet.has("is_mainan")) extras.push("(LOWER(COALESCE(product_name,'')) LIKE '%mainan%') AS is_mainan");
  if (extras.length > 0) {
    await state.conn.query(`CREATE OR REPLACE VIEW ${viewName} AS SELECT *, ${extras.join(", ")} FROM ${viewName}_raw;`);
  }
}

async function registerParquetEntries(entries, meta = null) {
  await initDuckDB();
  const invAdjFiles = [];
  const accFiles = [];
  const revFiles = [];
  const invFiles = [];

  for (const { name, buffer } of entries) {
    const base = name.split("/").pop();
    if (!base.endsWith(".parquet")) continue;
    await state.db.registerFileBuffer(base, new Uint8Array(buffer));
    if (base === "fact_cogs_inv_adj_all.parquet" || /^\d{4}-\d{2}\.parquet$/.test(base)) invAdjFiles.push(base);
    else if (base === "fact_cogs_accounting.parquet") accFiles.push(base);
    else if (base === "fact_revenue_daily.parquet") revFiles.push(base);
    else if (base === "fact_inventory_onhand.parquet") invFiles.push(base);
  }

  state.hasAccounting = false;
  state.hasInvAdj = false;
  state.hasRevenue = false;
  state.hasInv = false;

  if (accFiles.length > 0) {
    await state.conn.query(`CREATE OR REPLACE VIEW fact_cogs_accounting_raw AS SELECT * FROM read_parquet(${sqlQuote(accFiles[0])});`);
    await state.conn.query(`CREATE OR REPLACE VIEW fact_cogs_accounting AS SELECT * FROM fact_cogs_accounting_raw;`);
    await normalizeView("fact_cogs_accounting");
    state.hasAccounting = true;
  }

  const hasAll = invAdjFiles.includes("fact_cogs_inv_adj_all.parquet");
  const selectedInvAdj = hasAll ? ["fact_cogs_inv_adj_all.parquet"] : invAdjFiles;
  if (selectedInvAdj.length > 0) {
    const listSql = selectedInvAdj.map(sqlQuote).join(", ");
    await state.conn.query(`CREATE OR REPLACE VIEW fact_cogs_inv_adj_raw AS SELECT * FROM read_parquet([${listSql}]);`);
    await state.conn.query(`CREATE OR REPLACE VIEW fact_cogs_inv_adj AS SELECT * FROM fact_cogs_inv_adj_raw;`);
    await normalizeView("fact_cogs_inv_adj");
    state.hasInvAdj = true;
  }

  if (revFiles.length > 0) {
    await state.conn.query(`CREATE OR REPLACE VIEW fact_revenue_daily AS SELECT * FROM read_parquet(${sqlQuote(revFiles[0])});`);
    state.hasRevenue = true;
  }

  if (invFiles.length > 0) {
    await state.conn.query(`CREATE OR REPLACE VIEW fact_inventory_onhand_raw AS SELECT * FROM read_parquet(${sqlQuote(invFiles[0])});`);
    const info = await queryRows(`DESCRIBE fact_inventory_onhand_raw`);
    const colSet = new Set(info.rows.map((r) => r.column_name));
    const extras = [];
    if (!colSet.has("pt_short") && colSet.has("company_name")) extras.push("company_name AS pt_short");
    if (!colSet.has("velocity_tag")) extras.push("'Normal' AS velocity_tag");
    if (!colSet.has("item_class")) extras.push("'Lainnya' AS item_class");
    if (!colSet.has("is_expired_loc")) extras.push("(LOWER(COALESCE(location_name,'')) LIKE '%expired%') AS is_expired_loc");
    const sel = extras.length > 0 ? `*, ${extras.join(", ")}` : "*";
    await state.conn.query(`CREATE OR REPLACE VIEW fact_inventory_onhand AS SELECT ${sel} FROM fact_inventory_onhand_raw;`);
    state.hasInv = true;
  }

  if (!state.hasAccounting && !state.hasInvAdj && !state.hasInv) {
    throw new Error("Tidak ditemukan file Parquet yang valid.");
  }

  state.isDemo = false;
  const loadedCount = accFiles.length + selectedInvAdj.length + revFiles.length + invFiles.length;
  setStatus(`Parquet Aktif (${loadedCount} file)`);
  if (meta?.generated_at_utc) {
    state.lastMetaUtc = meta.generated_at_utc;
    const pill = document.getElementById("lastSyncPill");
    pill.style.display = "inline-flex";
    pill.textContent = `Update: ${new Date(meta.generated_at_utc).toLocaleString("id-ID")}`;
  }

  await populateFilterOptions();
  await refreshAllViews();
}

// --- Auto-Update from GitHub Private Repo or Same-Origin ---
async function fetchGhRaw(token, repoPath) {
  const url = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/${repoPath}`;
  const resp = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github.raw+json",
    },
    cache: "no-store",
  });
  if (!resp.ok) {
    throw new Error(`GitHub API ${resp.status} untuk ${repoPath}`);
  }
  return resp;
}

async function checkAndAutoSync(forceDownload = false) {
  const token = localStorage.getItem(LS_PAT_KEY);
  if (!token) {
    // Try loading cached IndexedDB data if available
    const cached = await idbGet("bundle");
    if (cached?.entries?.length) {
      setSyncNote("Memuat data tersimpan dari cache browser (masukkan GitHub PAT untuk cek update terbaru).");
      await registerParquetEntries(cached.entries, cached.meta);
    }
    return;
  }

  try {
    setSyncNote("Memeriksa data terbaru di AwaludinTaufiq/Audy...");
    const metaResp = await fetchGhRaw(token, `${GH_DATA_PATH}/metadata.json`);
    const remoteMeta = await metaResp.json();
    const cached = await idbGet("bundle");

    if (!forceDownload && cached?.meta?.generated_at_utc === remoteMeta.generated_at_utc && cached?.entries?.length) {
      if (!state.hasAccounting && !state.hasInvAdj) {
        await registerParquetEntries(cached.entries, cached.meta);
      }
      setSyncNote(`Data sudah paling baru (${new Date(remoteMeta.generated_at_utc).toLocaleString("id-ID")}).`);
      return;
    }

    setStatus("Mengunduh Parquet terbaru...");
    setSyncNote("Ditemukan data baru! Mengunduh file Parquet dari GitHub...");
    const targets = [
      "fact_cogs_accounting.parquet",
      "fact_cogs_inv_adj_all.parquet",
      "fact_revenue_daily.parquet",
      "fact_inventory_onhand.parquet",
    ];
    const entries = [];
    for (const fname of targets) {
      try {
        const r = await fetchGhRaw(token, `${GH_DATA_PATH}/${fname}`);
        entries.push({ name: fname, buffer: await r.arrayBuffer() });
      } catch (e) {
        console.warn(`Optional/missing file ${fname}:`, e);
      }
    }
    if (entries.length === 0) throw new Error("Belum ada file Parquet di data/parquet/ pada repo Audy.");

    await idbSet("bundle", { meta: remoteMeta, entries });
    await registerParquetEntries(entries, remoteMeta);
    setSyncNote(`Berhasil auto-sync data terbaru (${new Date(remoteMeta.generated_at_utc).toLocaleString("id-ID")}).`);
  } catch (err) {
    console.warn("Auto-sync error:", err);
    setSyncNote(`Auto-sync: ${err.message}`);
    const cached = await idbGet("bundle");
    if (cached?.entries?.length && !state.hasAccounting && !state.hasInvAdj) {
      await registerParquetEntries(cached.entries, cached.meta);
    }
  }
}

async function handleFiles(fileList) {
  try {
    setStatus("Membaca file Parquet/ZIP...");
    const entries = [];
    let meta = null;
    for (const file of fileList) {
      if (file.name.toLowerCase().endsWith(".zip")) {
        const zip = await JSZip.loadAsync(await file.arrayBuffer());
        for (const [path, entry] of Object.entries(zip.files)) {
          if (entry.dir) continue;
          if (path.endsWith(".parquet")) entries.push({ name: path, buffer: await entry.async("arraybuffer") });
          else if (path.endsWith("metadata.json")) meta = JSON.parse(await entry.async("string"));
        }
      } else if (file.name.toLowerCase().endsWith(".parquet")) {
        entries.push({ name: file.name, buffer: await file.arrayBuffer() });
      }
    }
    if (entries.length > 0) {
      await idbSet("bundle", { meta, entries });
      await registerParquetEntries(entries, meta);
    }
  } catch (err) {
    console.error(err);
    setStatus("Gagal memuat file");
    alert(err.message || String(err));
  }
}

async function tryAutoLoadSameOrigin() {
  try {
    const probe = await fetch("./data/metadata.json", { method: "HEAD" });
    if (probe.ok) {
      const meta = await (await fetch("./data/metadata.json")).json();
      const entries = [];
      for (const fname of ["fact_cogs_accounting.parquet", "fact_cogs_inv_adj_all.parquet", "fact_revenue_daily.parquet", "fact_inventory_onhand.parquet"]) {
        const r = await fetch(`./data/${fname}`);
        if (r.ok) entries.push({ name: fname, buffer: await r.arrayBuffer() });
      }
      if (entries.length > 0) {
        await registerParquetEntries(entries, meta);
        return;
      }
    }
  } catch {
    // Expected when data/ is not on public repo
  }
  await checkAndAutoSync(false);
}

async function loadDemoData() {
  await initDuckDB();
  setStatus("Membuat data simulasi...", true);

  await state.conn.query(`
    CREATE OR REPLACE TABLE fact_cogs_accounting AS
    WITH branches AS (
      SELECT * FROM (VALUES
        ('PONDOK BAMBU', 'PONDOK BAMBU'),
        ('TEBET', 'PONDOK BAMBU'),
        ('MUARA KARANG', 'PONDOK BAMBU'),
        ('BSD', 'BSD'),
        ('KEMANG', 'KEMANG'),
        ('CINERE', 'CINERE'),
        ('KELAPA GADING', 'KELAPA GADING'),
        ('BEKASI', 'BEKASI')
      ) AS t(branch_short, pt_short)
    ),
    months AS (
      SELECT * FROM (VALUES
        ('2025', '2025-Q4', '2025-12', DATE '2025-12-15'),
        ('2026', '2026-Q1', '2026-03', DATE '2026-03-15'),
        ('2026', '2026-Q2', '2026-06', DATE '2026-06-15'),
        ('2026', '2026-Q3', '2026-07', DATE '2026-07-15'),
        ('2026', '2026-Q3', '2026-08', DATE '2026-08-15'),
        ('2026', '2026-Q3', '2026-09', DATE '2026-09-15')
      ) AS m(year, quarter, year_month, tx_date)
    ),
    items AS (
      SELECT * FROM (VALUES
        ('BDS0089', 'Saliva Ejector AMI Transparan', 'ALAT BAHAN DENTAL STANDAR', 'BHP', TRUE, FALSE, FALSE, 'DU1', 'Piece', 550.0, 240.0),
        ('APD0048', 'Alkohol Antiseptik 70% - 1 Liter', 'ALAT PELINDUNG DIRI', 'BHP', TRUE, FALSE, FALSE, 'DU2', 'Botol', 24500.0, 12.0),
        ('PDE0293', 'Composite Refill Instrument Ivoclar', 'PENAMBALAN DAN ENDODONTIC', 'BTHP', FALSE, TRUE, FALSE, 'DU3', 'Piece', 185000.0, 3.0),
        ('ABU0037', 'Mainan Anak Laki-Laki', 'ALAT BAHAN UMUM', 'Mainan', TRUE, FALSE, TRUE, 'RCP Non Aksesoris', 'Piece', 21000.0, 15.0)
      ) AS i(sku, product_name, categ_group, item_class, is_bhp_tag, is_bthp_tag, is_mainan, du_name, uom_name, unit_cost, base_qty)
    )
    SELECT
      ROW_NUMBER() OVER () AS aml_id,
      CAST(m.tx_date AS TIMESTAMP) AS tx_at_wib,
      m.tx_date,
      m.year,
      m.quarter,
      m.year_month,
      b.branch_short,
      b.pt_short,
      b.branch_short || '/' || i.du_name AS branch_location,
      i.du_name,
      i.sku,
      i.product_name,
      i.categ_group,
      i.item_class,
      i.is_bhp_tag,
      i.is_bthp_tag,
      i.is_mainan,
      i.uom_name,
      'COGS_OUT' AS direction,
      CAST(i.base_qty AS DOUBLE) AS cogs_qty,
      CAST(i.unit_cost AS DOUBLE) AS unit_cost,
      CAST(i.base_qty * i.unit_cost * 35 AS DOUBLE) AS cogs_value,
      FALSE AS is_opening_or_revert,
      'DEMO 5102.02 ' || m.year_month AS reference
    FROM branches b CROSS JOIN months m CROSS JOIN items i;
  `);

  await state.conn.query(`CREATE OR REPLACE TABLE fact_cogs_inv_adj AS SELECT * FROM fact_cogs_accounting;`);

  await state.conn.query(`
    CREATE OR REPLACE TABLE fact_revenue_daily AS
    WITH branches AS (
      SELECT * FROM (VALUES
        ('PONDOK BAMBU', 'PONDOK BAMBU', 2231639211.26),
        ('TEBET', 'PONDOK BAMBU', 1420000000.0),
        ('MUARA KARANG', 'PONDOK BAMBU', 1180000000.0),
        ('BSD', 'BSD', 1950000000.0),
        ('KEMANG', 'KEMANG', 1760000000.0),
        ('CINERE', 'CINERE', 1320000000.0),
        ('KELAPA GADING', 'KELAPA GADING', 1680000000.0),
        ('BEKASI', 'BEKASI', 1410000000.0)
      ) AS t(branch_short, pt_short, rev)
    ),
    months AS (
      SELECT * FROM (VALUES
        ('2025', '2025-Q4', '2025-12', DATE '2025-12-15'),
        ('2026', '2026-Q1', '2026-03', DATE '2026-03-15'),
        ('2026', '2026-Q2', '2026-06', DATE '2026-06-15'),
        ('2026', '2026-Q3', '2026-07', DATE '2026-07-15'),
        ('2026', '2026-Q3', '2026-08', DATE '2026-08-15'),
        ('2026', '2026-Q3', '2026-09', DATE '2026-09-15')
      ) AS m(year, quarter, year_month, tx_date)
    )
    SELECT m.tx_date, m.year, m.quarter, m.year_month, b.branch_short, b.pt_short, CAST(b.rev AS DOUBLE) AS revenue_amount
    FROM branches b CROSS JOIN months m;
  `);

  await state.conn.query(`
    CREATE OR REPLACE TABLE fact_inventory_onhand AS
    SELECT
      ROW_NUMBER() OVER () AS quant_id,
      branch_short,
      pt_short,
      branch_short || '/' || loc AS location_name,
      ROW_NUMBER() OVER () AS product_id,
      'DEMO-' || ROW_NUMBER() OVER () AS sku,
      'Stok Simulasi ' || vel AS product_name,
      'ALAT BAHAN DENTAL STANDAR' AS categ_group,
      'BHP' AS item_class,
      vel AS velocity_tag,
      (loc = 'WH Expired') AS is_expired_loc,
      'N/A' AS lot_name,
      CAST(1250.0 AS DOUBLE) AS quantity,
      CAST(1200.0 AS DOUBLE) AS available_quantity,
      CAST(45000.0 AS DOUBLE) AS unit_value,
      CAST(val AS DOUBLE) AS inventory_value
    FROM (VALUES
      ('PONDOK BAMBU', 'PONDOK BAMBU', 'Stock', 'Fast', 420000000.0),
      ('PONDOK BAMBU', 'PONDOK BAMBU', 'WH Expired', 'Deadstock', 35000000.0),
      ('TEBET', 'PONDOK BAMBU', 'Stock', 'Slow', 320000000.0),
      ('MUARA KARANG', 'PONDOK BAMBU', 'Stock', 'Fast', 295000000.0),
      ('BSD', 'BSD', 'Stock', 'Fast', 480000000.0),
      ('KEMANG', 'KEMANG', 'Stock', 'Deadstock', 410000000.0),
      ('CINERE', 'CINERE', 'Stock', 'Normal', 350000000.0),
      ('KELAPA GADING', 'KELAPA GADING', 'Stock', 'Slow', 390000000.0),
      ('BEKASI', 'BEKASI', 'Stock', 'Fast', 310000000.0)
    ) AS t(branch_short, pt_short, loc, vel, val);
  `);

  state.hasAccounting = true;
  state.hasInvAdj = true;
  state.hasRevenue = true;
  state.hasInv = true;
  state.isDemo = true;
  setStatus("DEMO MODE (Data Simulasi)", true);
  await populateFilterOptions();
  await refreshAllViews();
}

function wireEvents() {
  state.ms.period = new MultiSelect("msPeriod", "Semua Bulan", () => {
    state.cogsPage = 0;
    refreshAllViews();
  });
  state.ms.branch = new MultiSelect("msBranch", "Semua Cabang", (selected) => {
    handleBranchSelectionChange(selected);
    state.cogsPage = 0;
    state.invPage = 0;
    refreshAllViews();
  });
  state.ms.pt = new MultiSelect("msPt", "Semua PT", () => {
    state.cogsPage = 0;
    state.invPage = 0;
    refreshAllViews();
  });
  state.ms.category = new MultiSelect("msCategory", "Semua Kategori", () => {
    state.cogsPage = 0;
    state.invPage = 0;
    refreshAllViews();
  });

  const savedPat = localStorage.getItem(LS_PAT_KEY);
  if (savedPat) document.getElementById("ghPatInput").value = savedPat;

  document.getElementById("btnSavePatSync").addEventListener("click", async () => {
    const val = document.getElementById("ghPatInput").value.trim();
    if (!val) return alert("Masukkan GitHub Token (Personal Access Token) terlebih dahulu.");
    localStorage.setItem(LS_PAT_KEY, val);
    await checkAndAutoSync(true);
  });

  document.getElementById("btnClearPat").addEventListener("click", () => {
    localStorage.removeItem(LS_PAT_KEY);
    document.getElementById("ghPatInput").value = "";
    setSyncNote("Token dihapus dari browser.");
  });

  document.getElementById("btnCheckUpdates").addEventListener("click", () => checkAndAutoSync(false));

  const fileInput = document.getElementById("fileInput");
  const dropzone = document.getElementById("dropzone");
  document.getElementById("btnPickFiles").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", (e) => handleFiles(e.target.files));
  dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("dragover"); });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    handleFiles(e.dataTransfer.files);
  });

  document.getElementById("btnLoadDemo").addEventListener("click", loadDemoData);
  document.getElementById("filterPeriodMode").addEventListener("change", () => {
    updatePeriodOptions();
    state.cogsPage = 0;
    refreshAllViews();
  });
  document.getElementById("filterSource").addEventListener("change", async () => {
    state.cogsPage = 0;
    await populateFilterOptions();
    await refreshAllViews();
  });
  document.getElementById("btnApplyFilters").addEventListener("click", () => {
    state.cogsPage = 0;
    state.invPage = 0;
    refreshAllViews();
  });
  document.getElementById("filterInvVelocity").addEventListener("change", () => {
    state.invPage = 0;
    refreshInventoryViews();
  });
  document.getElementById("btnRunForecast").addEventListener("click", refreshForecastView);

  // Main Tabs
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
      Object.values(state.charts).forEach((c) => c.resize());
    });
  });

  // Sub-tabs (3 Bagian Analisa Detail COGS)
  document.querySelectorAll(".subtab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".subtab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".subtab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`subtab-${btn.dataset.subtab}`).classList.add("active");
      Object.values(state.charts).forEach((c) => c.resize());
    });
  });

  document.getElementById("themeToggle").addEventListener("click", (e) => {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    document.documentElement.setAttribute("data-theme", isLight ? "dark" : "light");
    e.target.textContent = isLight ? "Mode Terang" : "Mode Gelap";
    refreshAllViews();
  });

  document.getElementById("cogsPrevPage").addEventListener("click", () => { if (state.cogsPage > 0) { state.cogsPage--; refreshCogsTxPage(); } });
  document.getElementById("cogsNextPage").addEventListener("click", () => { state.cogsPage++; refreshCogsTxPage(); });
  document.getElementById("invPrevPage").addEventListener("click", () => { if (state.invPage > 0) { state.invPage--; refreshInventoryViews(); } });
  document.getElementById("invNextPage").addEventListener("click", () => { state.invPage++; refreshInventoryViews(); });

  // CSV Exports
  document.getElementById("btnExportSummaryCsv").addEventListener("click", () => {
    const rows = [...document.querySelectorAll("#cogsSummaryBody tr")].map((tr) => {
      const tds = [...tr.querySelectorAll("td")].map((td) => td.textContent);
      return { Cabang: tds[0], PT: tds[1], Revenue: tds[2], COGS: tds[3], Qty: tds[4], Pct_COGS: tds[5], BHP: tds[6], Pct_BHP: tds[7], BTHP: tds[8], Pct_BTHP: tds[9], Mainan: tds[10], Pct_Mainan: tds[11] };
    });
    if (rows.length) downloadCsv("audy_cogs_summary.csv", Object.keys(rows[0]), rows);
  });

  document.getElementById("btnExportDuCsv").addEventListener("click", () => {
    const rows = [...document.querySelectorAll("#cogsDuBody tr")].map((tr) => {
      const tds = [...tr.querySelectorAll("td")].map((td) => td.textContent);
      return { Cabang: tds[0], PT: tds[1], DU: tds[2], Transaksi: tds[3], Qty: tds[4], COGS: tds[5], Pct_Total: tds[6], BHP: tds[7], BTHP: tds[8], Mainan: tds[9] };
    });
    if (rows.length) downloadCsv("audy_cogs_per_du.csv", Object.keys(rows[0]), rows);
  });

  document.getElementById("btnExportItemsCsv").addEventListener("click", () => {
    const rows = [...document.querySelectorAll("#cogsItemsBody tr")].map((tr) => {
      const tds = [...tr.querySelectorAll("td")].map((td) => td.textContent);
      return { SKU: tds[0], Produk: tds[1], Kelompok: tds[2], Kategori: tds[3], UoM: tds[4], Transaksi: tds[5], Qty: tds[6], AvgCost: tds[7], COGS: tds[8], Pct: tds[9] };
    });
    if (rows.length) downloadCsv("audy_cogs_per_item.csv", Object.keys(rows[0]), rows);
  });

  document.getElementById("btnExportCogsCsv").addEventListener("click", async () => {
    const tbl = activeCogsTable();
    if (!tbl) return;
    const { cols, rows } = await queryRows(`
      SELECT STRFTIME(tx_at_wib, '%Y-%m-%d') AS tx_date, year, quarter, year_month, branch_short, pt_short, du_name,
             direction, item_class, sku, product_name, categ_group, cogs_qty, uom_name, unit_cost, cogs_value, reference
      FROM ${tbl} WHERE ${buildCogsWhere(getFilters())} ORDER BY tx_at_wib DESC LIMIT 100000
    `);
    downloadCsv("audy_cogs_transaksi_detail.csv", cols, rows);
  });

  document.getElementById("btnExportInvSummaryCsv").addEventListener("click", () => {
    const rows = [...document.querySelectorAll("#invSummaryBody tr")].map((tr) => {
      const tds = [...tr.querySelectorAll("td")].map((td) => td.textContent);
      return { Cabang: tds[0], PT: tds[1], SKU: tds[2], Qty: tds[3], Inventory_Value: tds[4], Avg_COGS_Bln: tds[5], Coverage: tds[6], Deadstock: tds[7], Expired_Loc: tds[8], Status: tds[9] };
    });
    if (rows.length) downloadCsv("audy_inventory_health_summary.csv", Object.keys(rows[0]), rows);
  });

  document.getElementById("btnExportInvCsv").addEventListener("click", async () => {
    if (!state.hasInv) return;
    const { cols, rows } = await queryRows(`
      SELECT branch_short, pt_short, location_name, velocity_tag, item_class, sku, product_name, categ_group, lot_name,
             quantity, available_quantity, unit_value, inventory_value
      FROM fact_inventory_onhand WHERE ${buildInvWhere(getFilters())} ORDER BY inventory_value DESC
    `);
    downloadCsv("audy_inventory_onhand_detail.csv", cols, rows);
  });

  document.getElementById("btnExportForecastCsv").addEventListener("click", () => {
    if (!state.lastForecastRows.length) return;
    downloadCsv("audy_cogs_revenue_forecast.csv", ["year_month", "type", "rev", "cogs", "bhp", "bthp", "mainan"], state.lastForecastRows);
  });

  document.querySelectorAll(".sql-preset").forEach((b) => {
    b.addEventListener("click", () => { document.getElementById("sqlInput").value = b.dataset.sql; });
  });

  document.getElementById("btnRunSql").addEventListener("click", async () => {
    if (!state.conn) return alert("Muat file Parquet atau Data Demo terlebih dahulu.");
    const sql = document.getElementById("sqlInput").value.trim();
    if (!sql) return;
    try {
      const t0 = performance.now();
      const { cols, rows } = await queryRows(sql);
      const ms = Math.round(performance.now() - t0);
      state.lastSqlCols = cols;
      state.lastSqlRows = rows;
      document.getElementById("sqlStatus").textContent = `${rows.length} baris dikembalikan dalam ${ms} ms`;
      document.getElementById("sqlResultHead").innerHTML = `<tr>${cols.map((c) => `<th>${escHtml(c)}</th>`).join("")}</tr>`;
      document.getElementById("sqlResultBody").innerHTML = rows.slice(0, 500).map((r) => `<tr>${cols.map((c) => `<td>${escHtml(r[c])}</td>`).join("")}</tr>`).join("");
    } catch (err) {
      document.getElementById("sqlStatus").textContent = `Error: ${err.message}`;
    }
  });

  document.getElementById("btnExportSqlCsv").addEventListener("click", () => {
    if (!state.lastSqlRows.length) return;
    downloadCsv("audy_sql_result.csv", state.lastSqlCols, state.lastSqlRows);
  });

  window.addEventListener("resize", () => Object.values(state.charts).forEach((c) => c.resize()));
}

wireEvents();
tryAutoLoadSameOrigin();
// Poll every 5 minutes for newly extracted Parquet data when GitHub token is saved
setInterval(() => {
  if (localStorage.getItem(LS_PAT_KEY) && !state.isDemo) {
    checkAndAutoSync(false);
  }
}, 5 * 60 * 1000);
