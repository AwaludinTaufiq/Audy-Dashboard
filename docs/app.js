import * as duckdb from "https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/+esm";

const state = {
  db: null,
  conn: null,
  hasAccounting: false,
  hasInvAdj: false,
  hasInv: false,
  isDemo: false,
  cogsPage: 0,
  invPage: 0,
  pageSize: 100,
  charts: {},
  lastSqlRows: [],
  lastSqlCols: [],
  periodOptions: { month: [], quarter: [], year: [] },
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

function activeCogsTable() {
  const src = document.getElementById("filterSource").value;
  if (src === "accounting" && state.hasAccounting) return "fact_cogs_accounting";
  if (state.hasInvAdj) return "fact_cogs_inv_adj";
  if (state.hasAccounting) return "fact_cogs_accounting";
  return null;
}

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

function getFilters() {
  return {
    source: document.getElementById("filterSource").value,
    periodMode: document.getElementById("filterPeriodMode").value,
    periodValue: document.getElementById("filterPeriodValue").value,
    dateFrom: document.getElementById("filterDateFrom").value,
    dateTo: document.getElementById("filterDateTo").value,
    branch: document.getElementById("filterBranch").value,
    pt: document.getElementById("filterPt").value,
    category: document.getElementById("filterCategory").value,
    direction: document.getElementById("filterDirection").value,
    search: document.getElementById("filterSearch").value.trim(),
    exclOpening: document.getElementById("filterExclOpening").checked,
  };
}

function buildCogsWhere(f) {
  const parts = ["1=1"];
  if (f.periodMode === "custom") {
    if (f.dateFrom) parts.push(`tx_date >= DATE ${sqlQuote(f.dateFrom)}`);
    if (f.dateTo) parts.push(`tx_date <= DATE ${sqlQuote(f.dateTo)}`);
  } else if (f.periodValue !== "ALL") {
    if (f.periodMode === "month") parts.push(`year_month = ${sqlQuote(f.periodValue)}`);
    if (f.periodMode === "quarter") parts.push(`quarter = ${sqlQuote(f.periodValue)}`);
    if (f.periodMode === "year") parts.push(`year = ${sqlQuote(f.periodValue)}`);
  }
  if (f.branch !== "ALL") parts.push(`branch_short = ${sqlQuote(f.branch)}`);
  if (f.pt !== "ALL") parts.push(`pt_short = ${sqlQuote(f.pt)}`);
  if (f.category !== "ALL") parts.push(`categ_group = ${sqlQuote(f.category)}`);
  if (f.direction !== "ALL") parts.push(`direction = ${sqlQuote(f.direction)}`);
  if (f.exclOpening) parts.push(`NOT COALESCE(is_opening_or_revert, FALSE)`);
  if (f.search) {
    const pat = sqlQuote(`%${f.search.toLowerCase()}%`);
    parts.push(
      `(LOWER(COALESCE(sku, '')) LIKE ${pat} OR LOWER(COALESCE(product_name, '')) LIKE ${pat} OR LOWER(COALESCE(reference, '')) LIKE ${pat})`
    );
  }
  return parts.join(" AND ");
}

function buildInvWhere(f) {
  const parts = ["1=1"];
  if (f.branch !== "ALL") parts.push(`branch_short = ${sqlQuote(f.branch)}`);
  if (f.pt !== "ALL") parts.push(`pt_short = ${sqlQuote(f.pt)}`);
  if (f.category !== "ALL") parts.push(`categ_group = ${sqlQuote(f.category)}`);
  if (f.search) {
    const pat = sqlQuote(`%${f.search.toLowerCase()}%`);
    parts.push(
      `(LOWER(COALESCE(sku, '')) LIKE ${pat} OR LOWER(COALESCE(product_name, '')) LIKE ${pat} OR LOWER(COALESCE(location_name, '')) LIKE ${pat})`
    );
  }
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

function updatePeriodValueOptions() {
  const mode = document.getElementById("filterPeriodMode").value;
  const periodWrap = document.getElementById("periodValueWrap");
  const fromWrap = document.getElementById("dateFromWrap");
  const toWrap = document.getElementById("dateToWrap");
  const label = document.getElementById("periodValueLabel");
  const sel = document.getElementById("filterPeriodValue");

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
    month: ["Pilih Bulan", "Semua Bulan"],
    quarter: ["Pilih Kuartal", "Semua Kuartal"],
    year: ["Pilih Tahun", "Semua Tahun"],
  };
  const [lbl, allLbl] = labels[mode];
  label.textContent = lbl;

  const opts = state.periodOptions[mode] || [];
  sel.innerHTML = `<option value="ALL">${allLbl} (${opts.length})</option>`;
  opts.forEach((v) => {
    sel.insertAdjacentHTML("beforeend", `<option value="${escHtml(v)}">${escHtml(v)}</option>`);
  });
}

async function populateFilterOptions() {
  const branchSet = new Set();
  const ptSet = new Set();
  const catSet = new Set();
  const tbl = activeCogsTable();

  // Sync source selector availability only if current choice is unavailable
  const srcSel = document.getElementById("filterSource");
  if (srcSel.value === "accounting" && !state.hasAccounting && state.hasInvAdj) {
    srcSel.value = "inv_adj";
  } else if (srcSel.value === "inv_adj" && !state.hasInvAdj && state.hasAccounting) {
    srcSel.value = "accounting";
  }

  if (tbl) {
    const branches = await queryRows(`SELECT DISTINCT branch_short FROM ${tbl} WHERE branch_short IS NOT NULL ORDER BY 1`);
    branches.rows.forEach((r) => branchSet.add(r.branch_short));

    const pts = await queryRows(`SELECT DISTINCT pt_short FROM ${tbl} WHERE pt_short IS NOT NULL ORDER BY 1`);
    pts.rows.forEach((r) => ptSet.add(r.pt_short));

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
    const branches = await queryRows(`SELECT DISTINCT branch_short FROM fact_inventory_onhand WHERE branch_short IS NOT NULL ORDER BY 1`);
    branches.rows.forEach((r) => branchSet.add(r.branch_short));
    const pts = await queryRows(`SELECT DISTINCT pt_short FROM fact_inventory_onhand WHERE pt_short IS NOT NULL ORDER BY 1`);
    pts.rows.forEach((r) => ptSet.add(r.pt_short));
    const cats = await queryRows(`SELECT DISTINCT categ_group FROM fact_inventory_onhand WHERE categ_group IS NOT NULL ORDER BY 1`);
    cats.rows.forEach((r) => catSet.add(r.categ_group));
  }

  const selBranch = document.getElementById("filterBranch");
  selBranch.innerHTML = `<option value="ALL">Semua Cabang (${branchSet.size})</option>`;
  [...branchSet].sort().forEach((b) => {
    selBranch.insertAdjacentHTML("beforeend", `<option value="${escHtml(b)}">${escHtml(b)}</option>`);
  });

  const selPt = document.getElementById("filterPt");
  selPt.innerHTML = `<option value="ALL">Semua PT (${ptSet.size})</option>`;
  [...ptSet].sort().forEach((p) => {
    selPt.insertAdjacentHTML("beforeend", `<option value="${escHtml(p)}">${escHtml(p)}</option>`);
  });

  const selCat = document.getElementById("filterCategory");
  selCat.innerHTML = `<option value="ALL">Semua Kategori (${catSet.size})</option>`;
  [...catSet].sort().forEach((c) => {
    selCat.insertAdjacentHTML("beforeend", `<option value="${escHtml(c)}">${escHtml(c)}</option>`);
  });

  updatePeriodValueOptions();
}

async function refreshAllViews() {
  const tbl = activeCogsTable();
  if (!tbl && !state.hasInv) return;

  const f = getFilters();
  const cogsWhere = buildCogsWhere(f);
  const invWhere = buildInvWhere(f);
  const palette = chartColors();

  let cogsRows = 0;
  if (tbl) {
    document.getElementById("kpiNetCogsLabel").textContent =
      tbl === "fact_cogs_accounting"
        ? "Net COGS Cabang (5102.02 Akuntansi)"
        : "Net COGS Cabang (Inv. Adjustment Fisik)";

    const { rows } = await queryRows(`
      SELECT
        COUNT(*) AS cnt,
        CAST(COALESCE(SUM(cogs_value), 0) AS DOUBLE) AS net_cogs,
        CAST(COALESCE(SUM(CASE WHEN direction = 'COGS_OUT' THEN cogs_value ELSE 0 END), 0) AS DOUBLE) AS gross_out,
        CAST(COALESCE(SUM(CASE WHEN direction = 'STOCK_IN' THEN -cogs_value ELSE 0 END), 0) AS DOUBLE) AS stock_in
      FROM ${tbl}
      WHERE ${cogsWhere}
    `);
    const r = rows[0] || {};
    cogsRows = r.cnt || 0;
    document.getElementById("kpiNetCogs").textContent = fmtIDR(r.net_cogs);
    document.getElementById("kpiGrossOut").textContent = fmtIDR(r.gross_out);
    document.getElementById("kpiStockIn").textContent = fmtIDR(r.stock_in);
  }

  let invRows = 0;
  if (state.hasInv) {
    const { rows } = await queryRows(`
      SELECT
        COUNT(*) AS cnt,
        CAST(COALESCE(SUM(quantity), 0) AS DOUBLE) AS qty,
        CAST(COALESCE(SUM(inventory_value), 0) AS DOUBLE) AS val
      FROM fact_inventory_onhand
      WHERE ${invWhere}
    `);
    const r = rows[0] || {};
    invRows = r.cnt || 0;
    document.getElementById("kpiOnHandVal").textContent = fmtIDR(r.val);
    document.getElementById("kpiOnHandQty").textContent = fmtNum(r.qty);
  }

  document.getElementById("kpiRowCount").textContent = fmtNum(cogsRows + invRows);

  if (tbl) {
    const groupCol =
      f.periodMode === "quarter" ? "quarter" : f.periodMode === "year" ? "year" : "year_month";
    const titleLabel =
      f.periodMode === "quarter" ? "Per Kuartal" : f.periodMode === "year" ? "Per Tahun" : "Bulanan";
    document.getElementById("chartTrendTitle").textContent = `Tren COGS Cabang (${titleLabel})`;

    const { rows } = await queryRows(`
      SELECT
        ${groupCol} AS period_key,
        CAST(SUM(CASE WHEN direction = 'COGS_OUT' THEN cogs_value ELSE 0 END) AS DOUBLE) AS gross_out,
        CAST(SUM(CASE WHEN direction = 'STOCK_IN' THEN -cogs_value ELSE 0 END) AS DOUBLE) AS stock_in,
        CAST(SUM(cogs_value) AS DOUBLE) AS net_cogs
      FROM ${tbl}
      WHERE ${cogsWhere}
      GROUP BY 1
      ORDER BY 1
    `);
    getChart("chartMonthly").setOption({
      tooltip: { trigger: "axis" },
      legend: { textStyle: { color: palette.text } },
      grid: { left: 80, right: 24, top: 38, bottom: 35 },
      xAxis: { type: "category", data: rows.map((r) => r.period_key), axisLabel: { color: palette.text } },
      yAxis: {
        type: "value",
        axisLabel: { color: palette.text, formatter: (v) => (v / 1e6).toFixed(0) + " jt" },
        splitLine: { lineStyle: { color: palette.grid } },
      },
      series: [
        { name: "Gross COGS Out", type: "bar", data: rows.map((r) => Number(r.gross_out.toFixed(2))), itemStyle: { color: "#f43f5e" } },
        { name: "Stock In / Revert", type: "bar", data: rows.map((r) => Number(r.stock_in.toFixed(2))), itemStyle: { color: "#10b981" } },
        { name: "Net COGS", type: "line", smooth: true, data: rows.map((r) => Number(r.net_cogs.toFixed(2))), itemStyle: { color: "#14b8a6" }, lineStyle: { width: 3 } },
      ],
    });

    // Branch COGS Ranking (top 30 branches so 70+ branches stay readable)
    const br = await queryRows(`
      SELECT branch_short, CAST(SUM(cogs_value) AS DOUBLE) AS net_cogs
      FROM ${tbl}
      WHERE ${cogsWhere}
      GROUP BY branch_short
      ORDER BY net_cogs DESC
      LIMIT 30
    `);
    const brRev = [...br.rows].reverse();
    getChart("chartBranchCogs").setOption({
      tooltip: { trigger: "axis" },
      grid: { left: 175, right: 32, top: 14, bottom: 28 },
      xAxis: {
        type: "value",
        axisLabel: { color: palette.text, formatter: (v) => (v / 1e6).toFixed(0) + " jt" },
        splitLine: { lineStyle: { color: palette.grid } },
      },
      yAxis: { type: "category", data: brRev.map((r) => r.branch_short), axisLabel: { color: palette.text, fontSize: 11 } },
      series: [{ type: "bar", data: brRev.map((r) => Number(r.net_cogs.toFixed(2))), itemStyle: { color: "#14b8a6", borderRadius: [0, 4, 4, 0] } }],
    });

    const cats = await queryRows(`
      SELECT categ_group, CAST(SUM(cogs_value) AS DOUBLE) AS net_cogs
      FROM ${tbl}
      WHERE ${cogsWhere}
      GROUP BY categ_group
      HAVING SUM(cogs_value) > 0
      ORDER BY net_cogs DESC
      LIMIT 12
    `);
    getChart("chartCategory").setOption({
      tooltip: { trigger: "item" },
      series: [
        {
          type: "pie",
          radius: ["45%", "74%"],
          label: { color: palette.text, formatter: "{b}: {d}%" },
          data: cats.rows.map((r) => ({ name: r.categ_group, value: Number(r.net_cogs.toFixed(2)) })),
        },
      ],
    });

    const topP = await queryRows(`
      SELECT COALESCE(NULLIF(sku,''), 'NO-SKU') || ' — ' || LEFT(COALESCE(product_name,''), 38) AS label, CAST(SUM(cogs_value) AS DOUBLE) AS net_cogs
      FROM ${tbl}
      WHERE ${cogsWhere}
      GROUP BY 1
      ORDER BY net_cogs DESC
      LIMIT 20
    `);
    const revP = [...topP.rows].reverse();
    getChart("chartTopProducts").setOption({
      tooltip: { trigger: "axis" },
      grid: { left: 260, right: 30, top: 12, bottom: 28 },
      xAxis: {
        type: "value",
        axisLabel: { color: palette.text, formatter: (v) => (v / 1e6).toFixed(1) + " jt" },
        splitLine: { lineStyle: { color: palette.grid } },
      },
      yAxis: { type: "category", data: revP.map((r) => r.label), axisLabel: { color: palette.text, fontSize: 11 } },
      series: [{ type: "bar", data: revP.map((r) => Number(r.net_cogs.toFixed(2))), itemStyle: { color: "#38bdf8", borderRadius: [0, 4, 4, 0] } }],
    });
  }

  if (state.hasInv) {
    const invBr = await queryRows(`
      SELECT branch_short, CAST(SUM(inventory_value) AS DOUBLE) AS val
      FROM fact_inventory_onhand
      WHERE ${invWhere}
      GROUP BY branch_short
      ORDER BY val DESC
      LIMIT 30
    `);
    const invRev = [...invBr.rows].reverse();
    getChart("chartBranchInv").setOption({
      tooltip: { trigger: "axis" },
      grid: { left: 175, right: 32, top: 14, bottom: 28 },
      xAxis: {
        type: "value",
        axisLabel: { color: palette.text, formatter: (v) => (v / 1e6).toFixed(0) + " jt" },
        splitLine: { lineStyle: { color: palette.grid } },
      },
      yAxis: { type: "category", data: invRev.map((r) => r.branch_short), axisLabel: { color: palette.text, fontSize: 11 } },
      series: [{ type: "bar", data: invRev.map((r) => Number(r.val.toFixed(2))), itemStyle: { color: "#f59e0b", borderRadius: [0, 4, 4, 0] } }],
    });
  }

  await refreshCogsTable();
  await refreshInventoryTables();
}

async function refreshCogsTable() {
  const tbl = activeCogsTable();
  if (!tbl) return;
  const where = buildCogsWhere(getFilters());
  const offset = state.cogsPage * state.pageSize;
  const { rows } = await queryRows(`
    SELECT
      STRFTIME(tx_at_wib, '%Y-%m-%d') AS dt,
      branch_short,
      pt_short,
      branch_location,
      direction,
      sku,
      product_name,
      categ_group,
      cogs_qty,
      uom_name,
      unit_cost,
      cogs_value,
      reference
    FROM ${tbl}
    WHERE ${where}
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
        <td>${escHtml(r.branch_location)}</td>
        <td><span class="badge ${r.direction === "COGS_OUT" ? "out" : "in"}">${escHtml(r.direction)}</span></td>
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

async function refreshInventoryTables() {
  if (!state.hasInv) return;
  const tbl = activeCogsTable();
  const f = getFilters();
  const invWhere = buildInvWhere(f);
  const cogsWhere = buildCogsWhere(f);

  const cogsJoin = tbl
    ? `LEFT JOIN (SELECT branch_short, CAST(SUM(cogs_value) AS DOUBLE) AS net_cogs FROM ${tbl} WHERE ${cogsWhere} GROUP BY 1) c ON i.branch_short = c.branch_short`
    : "";

  const summary = await queryRows(`
    SELECT
      i.branch_short,
      i.pt_short,
      i.skus,
      i.qty,
      i.avail_qty,
      i.inv_val,
      CAST(COALESCE(${tbl ? "c.net_cogs" : "0"}, 0) AS DOUBLE) AS net_cogs
    FROM (
      SELECT
        branch_short,
        ANY_VALUE(pt_short) AS pt_short,
        COUNT(DISTINCT product_id) AS skus,
        CAST(SUM(quantity) AS DOUBLE) AS qty,
        CAST(SUM(available_quantity) AS DOUBLE) AS avail_qty,
        CAST(SUM(inventory_value) AS DOUBLE) AS inv_val
      FROM fact_inventory_onhand
      WHERE ${invWhere}
      GROUP BY branch_short
    ) i
    ${cogsJoin}
    ORDER BY i.inv_val DESC
  `);

  document.getElementById("invSummaryBody").innerHTML = summary.rows
    .map((r) => {
      const ratio = r.inv_val > 0 ? ((r.net_cogs / r.inv_val) * 100).toFixed(1) + "%" : "-";
      return `
        <tr>
          <td><strong>${escHtml(r.branch_short)}</strong></td>
          <td>${escHtml(r.pt_short)}</td>
          <td class="num">${fmtNum(r.skus)}</td>
          <td class="num">${fmtNum(r.qty)}</td>
          <td class="num">${fmtNum(r.avail_qty)}</td>
          <td class="num">${fmtIDR(r.inv_val)}</td>
          <td class="num">${fmtIDR(r.net_cogs)}</td>
          <td class="num">${ratio}</td>
        </tr>`;
    })
    .join("");

  const offset = state.invPage * state.pageSize;
  const detail = await queryRows(`
    SELECT branch_short, pt_short, location_name, sku, product_name, categ_group, COALESCE(lot_name, '-') AS lot_name,
           quantity, available_quantity, unit_value, inventory_value
    FROM fact_inventory_onhand
    WHERE ${invWhere}
    ORDER BY inventory_value DESC
    LIMIT ${state.pageSize} OFFSET ${offset}
  `);

  document.getElementById("invDetailBody").innerHTML = detail.rows
    .map(
      (r) => `
      <tr>
        <td><strong>${escHtml(r.branch_short)}</strong></td>
        <td>${escHtml(r.pt_short)}</td>
        <td>${escHtml(r.location_name)}</td>
        <td>${escHtml(r.sku)}</td>
        <td>${escHtml(r.product_name)}</td>
        <td>${escHtml(r.categ_group)}</td>
        <td>${escHtml(r.lot_name)}</td>
        <td class="num">${fmtNum(r.quantity)}</td>
        <td class="num">${fmtNum(r.available_quantity)}</td>
        <td class="num">${fmtIDR(r.unit_value)}</td>
        <td class="num"><strong>${fmtIDR(r.inventory_value)}</strong></td>
      </tr>`
    )
    .join("");
  document.getElementById("invPageInfo").textContent = `Halaman ${state.invPage + 1} (${detail.rows.length} baris)`;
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
  // Ensure backward compatibility if loading older Parquet files missing year/quarter/pt_short
  const info = await queryRows(`DESCRIBE ${viewName}`);
  const colSet = new Set(info.rows.map((r) => r.column_name));
  const extras = [];
  if (!colSet.has("year")) extras.push("STRFTIME(tx_date, '%Y') AS year");
  if (!colSet.has("quarter")) extras.push("STRFTIME(tx_date, '%Y') || '-Q' || QUARTER(tx_date)::VARCHAR AS quarter");
  if (!colSet.has("pt_short") && colSet.has("company_name")) extras.push("company_name AS pt_short");
  if (extras.length > 0) {
    await state.conn.query(
      `CREATE OR REPLACE VIEW ${viewName} AS SELECT *, ${extras.join(", ")} FROM ${viewName}_raw;`
    );
  }
}

async function registerParquetEntries(entries) {
  await initDuckDB();
  const invAdjFiles = [];
  const accFiles = [];
  const invFiles = [];

  for (const { name, buffer } of entries) {
    const base = name.split("/").pop();
    if (!base.endsWith(".parquet")) continue;
    await state.db.registerFileBuffer(base, new Uint8Array(buffer));
    if (base === "fact_cogs_inv_adj_all.parquet" || /^\d{4}-\d{2}\.parquet$/.test(base)) {
      invAdjFiles.push(base);
    } else if (base === "fact_cogs_accounting.parquet") {
      accFiles.push(base);
    } else if (base === "fact_inventory_onhand.parquet") {
      invFiles.push(base);
    }
  }

  state.hasAccounting = false;
  state.hasInvAdj = false;
  state.hasInv = false;

  if (accFiles.length > 0) {
    await state.conn.query(
      `CREATE OR REPLACE VIEW fact_cogs_accounting_raw AS SELECT * FROM read_parquet(${sqlQuote(accFiles[0])});`
    );
    await state.conn.query(`CREATE OR REPLACE VIEW fact_cogs_accounting AS SELECT * FROM fact_cogs_accounting_raw;`);
    await normalizeView("fact_cogs_accounting");
    state.hasAccounting = true;
  }

  const hasAll = invAdjFiles.includes("fact_cogs_inv_adj_all.parquet");
  const selectedInvAdj = hasAll ? ["fact_cogs_inv_adj_all.parquet"] : invAdjFiles;
  if (selectedInvAdj.length > 0) {
    const listSql = selectedInvAdj.map(sqlQuote).join(", ");
    await state.conn.query(
      `CREATE OR REPLACE VIEW fact_cogs_inv_adj_raw AS SELECT * FROM read_parquet([${listSql}]);`
    );
    await state.conn.query(`CREATE OR REPLACE VIEW fact_cogs_inv_adj AS SELECT * FROM fact_cogs_inv_adj_raw;`);
    await normalizeView("fact_cogs_inv_adj");
    state.hasInvAdj = true;
  }

  if (invFiles.length > 0) {
    await state.conn.query(
      `CREATE OR REPLACE VIEW fact_inventory_onhand_raw AS SELECT * FROM read_parquet(${sqlQuote(invFiles[0])});`
    );
    await state.conn.query(`CREATE OR REPLACE VIEW fact_inventory_onhand AS SELECT * FROM fact_inventory_onhand_raw;`);
    state.hasInv = true;
  }

  if (!state.hasAccounting && !state.hasInvAdj && !state.hasInv) {
    throw new Error(
      "Tidak ditemukan file fact_cogs_accounting.parquet / fact_cogs_inv_adj_all.parquet / fact_inventory_onhand.parquet."
    );
  }

  state.isDemo = false;
  const loadedCount = accFiles.length + selectedInvAdj.length + invFiles.length;
  setStatus(`Parquet Aktif (${loadedCount} file)`);
  await populateFilterOptions();
  await refreshAllViews();
}

async function handleFiles(fileList) {
  try {
    setStatus("Membaca file Parquet/ZIP...");
    const entries = [];
    for (const file of fileList) {
      if (file.name.toLowerCase().endsWith(".zip")) {
        const zip = await JSZip.loadAsync(await file.arrayBuffer());
        for (const [path, entry] of Object.entries(zip.files)) {
          if (!entry.dir && path.endsWith(".parquet")) {
            entries.push({ name: path, buffer: await entry.async("arraybuffer") });
          }
        }
      } else if (file.name.toLowerCase().endsWith(".parquet")) {
        entries.push({ name: file.name, buffer: await file.arrayBuffer() });
      }
    }
    await registerParquetEntries(entries);
  } catch (err) {
    console.error(err);
    setStatus("Gagal memuat file");
    alert(err.message || String(err));
  }
}

async function tryAutoLoadSameOrigin() {
  try {
    const probe = await fetch("./data/fact_cogs_accounting.parquet", { method: "HEAD" });
    if (!probe.ok) return;
    const entries = [];
    for (const fname of [
      "fact_cogs_accounting.parquet",
      "fact_cogs_inv_adj_all.parquet",
      "fact_inventory_onhand.parquet",
    ]) {
      const r = await fetch(`./data/${fname}`);
      if (r.ok) entries.push({ name: fname, buffer: await r.arrayBuffer() });
    }
    if (entries.length > 0) {
      await registerParquetEntries(entries);
    }
  } catch {
    // Expected when data/ is intentionally kept out of public GitHub Pages
  }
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
        ('BDS0089', 'Saliva Ejector AMI Transparan', 'BAHAN HABIS PAKAI', 'Piece', 550.0, 240.0),
        ('APD0048', 'Alkohol Antiseptik 70% - 1 Liter', 'ALAT PELINDUNG DIRI', 'Botol', 24500.0, 12.0),
        ('PDE0293', 'Composite Refill Instrument Ivoclar', 'PERLENGKAPAN DENTAL', 'Piece', 185000.0, 3.0),
        ('ABU0002', 'Syok Anafilaktik Abocath No. 24', 'ALAT BAHAN UMUM', 'Piece', 14200.0, 8.0)
      ) AS i(sku, product_name, categ_group, uom_name, unit_cost, base_qty)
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
      'AUDY/DEMO/' || m.year_month AS branch_location,
      i.sku,
      i.product_name,
      i.categ_group,
      i.uom_name,
      'COGS_OUT' AS direction,
      CAST(i.base_qty AS DOUBLE) AS cogs_qty,
      CAST(i.unit_cost AS DOUBLE) AS unit_cost,
      CAST(i.base_qty * i.unit_cost * 35 AS DOUBLE) AS cogs_value,
      FALSE AS is_opening_or_revert,
      'DEMO 5102.02 ' || m.year_month AS reference
    FROM branches b
    CROSS JOIN months m
    CROSS JOIN items i;
  `);

  await state.conn.query(`
    CREATE OR REPLACE TABLE fact_cogs_inv_adj AS
    SELECT * FROM fact_cogs_accounting;
  `);

  await state.conn.query(`
    CREATE OR REPLACE TABLE fact_inventory_onhand AS
    SELECT
      ROW_NUMBER() OVER () AS quant_id,
      branch_short,
      pt_short,
      branch_short || '/Stock' AS location_name,
      ROW_NUMBER() OVER () AS product_id,
      'DEMO-' || ROW_NUMBER() OVER () AS sku,
      'Stok Simulasi ' || branch_short AS product_name,
      'BAHAN HABIS PAKAI' AS categ_group,
      'N/A' AS lot_name,
      CAST(1250.0 AS DOUBLE) AS quantity,
      CAST(1200.0 AS DOUBLE) AS available_quantity,
      CAST(45000.0 AS DOUBLE) AS unit_value,
      CAST(val AS DOUBLE) AS inventory_value
    FROM (VALUES
      ('PONDOK BAMBU', 'PONDOK BAMBU', 540000000.0),
      ('TEBET', 'PONDOK BAMBU', 320000000.0),
      ('MUARA KARANG', 'PONDOK BAMBU', 295000000.0),
      ('BSD', 'BSD', 480000000.0),
      ('KEMANG', 'KEMANG', 410000000.0),
      ('CINERE', 'CINERE', 350000000.0),
      ('KELAPA GADING', 'KELAPA GADING', 390000000.0),
      ('BEKASI', 'BEKASI', 310000000.0)
    ) AS t(branch_short, pt_short, val);
  `);

  state.hasAccounting = true;
  state.hasInvAdj = true;
  state.hasInv = true;
  state.isDemo = true;
  setStatus("DEMO MODE (Data Simulasi)", true);
  await populateFilterOptions();
  await refreshAllViews();
}

function wireEvents() {
  const fileInput = document.getElementById("fileInput");
  const dropzone = document.getElementById("dropzone");

  document.getElementById("btnPickFiles").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", (e) => handleFiles(e.target.files));

  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    handleFiles(e.dataTransfer.files);
  });

  document.getElementById("btnLoadDemo").addEventListener("click", loadDemoData);
  document.getElementById("filterPeriodMode").addEventListener("change", () => {
    updatePeriodValueOptions();
    state.cogsPage = 0;
    refreshAllViews();
  });
  document.getElementById("filterSource").addEventListener("change", async () => {
    state.cogsPage = 0;
    await populateFilterOptions();
    await refreshAllViews();
  });
  document.getElementById("filterPeriodValue").addEventListener("change", () => {
    state.cogsPage = 0;
    refreshAllViews();
  });

  document.getElementById("btnApplyFilters").addEventListener("click", () => {
    state.cogsPage = 0;
    state.invPage = 0;
    refreshAllViews();
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
      Object.values(state.charts).forEach((c) => c.resize());
    });
  });

  document.getElementById("themeToggle").addEventListener("click", (e) => {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    document.documentElement.setAttribute("data-theme", isLight ? "dark" : "light");
    e.target.textContent = isLight ? "Mode Terang" : "Mode Gelap";
    refreshAllViews();
  });

  document.getElementById("cogsPrevPage").addEventListener("click", () => {
    if (state.cogsPage > 0) {
      state.cogsPage--;
      refreshCogsTable();
    }
  });
  document.getElementById("cogsNextPage").addEventListener("click", () => {
    state.cogsPage++;
    refreshCogsTable();
  });

  document.getElementById("invPrevPage").addEventListener("click", () => {
    if (state.invPage > 0) {
      state.invPage--;
      refreshInventoryTables();
    }
  });
  document.getElementById("invNextPage").addEventListener("click", () => {
    state.invPage++;
    refreshInventoryTables();
  });

  document.getElementById("btnExportCogsCsv").addEventListener("click", async () => {
    const tbl = activeCogsTable();
    if (!tbl) return;
    const where = buildCogsWhere(getFilters());
    const { cols, rows } = await queryRows(`
      SELECT STRFTIME(tx_at_wib, '%Y-%m-%d') AS tx_date, year, quarter, year_month, branch_short, pt_short, branch_location,
             direction, sku, product_name, categ_group, cogs_qty, uom_name, unit_cost, cogs_value, reference
      FROM ${tbl} WHERE ${where} ORDER BY tx_at_wib DESC LIMIT 100000
    `);
    downloadCsv("audy_cogs_filtered.csv", cols, rows);
  });

  document.getElementById("btnExportInvCsv").addEventListener("click", async () => {
    if (!state.hasInv) return;
    const where = buildInvWhere(getFilters());
    const { cols, rows } = await queryRows(`
      SELECT branch_short, pt_short, location_name, sku, product_name, categ_group, lot_name,
             quantity, available_quantity, unit_value, inventory_value
      FROM fact_inventory_onhand WHERE ${where} ORDER BY inventory_value DESC
    `);
    downloadCsv("audy_inventory_onhand_filtered.csv", cols, rows);
  });

  document.querySelectorAll(".sql-preset").forEach((b) => {
    b.addEventListener("click", () => {
      document.getElementById("sqlInput").value = b.dataset.sql;
    });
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
      document.getElementById("sqlResultHead").innerHTML =
        `<tr>${cols.map((c) => `<th>${escHtml(c)}</th>`).join("")}</tr>`;
      document.getElementById("sqlResultBody").innerHTML = rows
        .slice(0, 500)
        .map((r) => `<tr>${cols.map((c) => `<td>${escHtml(r[c])}</td>`).join("")}</tr>`)
        .join("");
    } catch (err) {
      document.getElementById("sqlStatus").textContent = `Error: ${err.message}`;
    }
  });

  document.getElementById("btnExportSqlCsv").addEventListener("click", () => {
    if (!state.lastSqlRows.length) return;
    downloadCsv("audy_sql_result.csv", state.lastSqlCols, state.lastSqlRows);
  });

  window.addEventListener("resize", () => {
    Object.values(state.charts).forEach((c) => c.resize());
  });
}

wireEvents();
tryAutoLoadSameOrigin();
