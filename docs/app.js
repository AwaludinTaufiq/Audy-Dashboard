import * as duckdb from "https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/+esm";

const state = {
  db: null,
  conn: null,
  hasCogs: false,
  hasInv: false,
  isDemo: false,
  cogsPage: 0,
  invPage: 0,
  pageSize: 100,
  charts: {},
  lastSqlRows: [],
  lastSqlCols: [],
};

const fmtIDR = (v) =>
  new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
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
    dateFrom: document.getElementById("filterDateFrom").value,
    dateTo: document.getElementById("filterDateTo").value,
    branch: document.getElementById("filterBranch").value,
    category: document.getElementById("filterCategory").value,
    direction: document.getElementById("filterDirection").value,
    search: document.getElementById("filterSearch").value.trim(),
    exclOpening: document.getElementById("filterExclOpening").checked,
  };
}

function buildCogsWhere(f) {
  const parts = ["1=1"];
  if (f.dateFrom) parts.push(`tx_date >= DATE ${sqlQuote(f.dateFrom)}`);
  if (f.dateTo) parts.push(`tx_date <= DATE ${sqlQuote(f.dateTo)}`);
  if (f.branch !== "ALL") parts.push(`branch_short = ${sqlQuote(f.branch)}`);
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

async function populateFilterOptions() {
  const branchSet = new Set();
  const catSet = new Set();

  if (state.hasCogs) {
    const { rows } = await queryRows(
      `SELECT DISTINCT branch_short FROM fact_cogs_inv_adj WHERE branch_short IS NOT NULL ORDER BY 1`
    );
    rows.forEach((r) => branchSet.add(r.branch_short));

    const cats = await queryRows(
      `SELECT DISTINCT categ_group FROM fact_cogs_inv_adj WHERE categ_group IS NOT NULL ORDER BY 1`
    );
    cats.rows.forEach((r) => catSet.add(r.categ_group));

    const dates = await queryRows(
      `SELECT MIN(tx_date)::VARCHAR AS dmin, MAX(tx_date)::VARCHAR AS dmax FROM fact_cogs_inv_adj`
    );
    if (dates.rows[0]?.dmin) {
      document.getElementById("filterDateFrom").value = dates.rows[0].dmin.slice(0, 10);
      document.getElementById("filterDateTo").value = dates.rows[0].dmax.slice(0, 10);
    }
  }

  if (state.hasInv) {
    const { rows } = await queryRows(
      `SELECT DISTINCT branch_short FROM fact_inventory_onhand WHERE branch_short IS NOT NULL ORDER BY 1`
    );
    rows.forEach((r) => branchSet.add(r.branch_short));
    const cats = await queryRows(
      `SELECT DISTINCT categ_group FROM fact_inventory_onhand WHERE categ_group IS NOT NULL ORDER BY 1`
    );
    cats.rows.forEach((r) => catSet.add(r.categ_group));
  }

  const selBranch = document.getElementById("filterBranch");
  selBranch.innerHTML = `<option value="ALL">Semua Cabang (${branchSet.size})</option>`;
  [...branchSet].sort().forEach((b) => {
    selBranch.insertAdjacentHTML("beforeend", `<option value="${escHtml(b)}">${escHtml(b)}</option>`);
  });

  const selCat = document.getElementById("filterCategory");
  selCat.innerHTML = `<option value="ALL">Semua Kategori (${catSet.size})</option>`;
  [...catSet].sort().forEach((c) => {
    selCat.insertAdjacentHTML("beforeend", `<option value="${escHtml(c)}">${escHtml(c)}</option>`);
  });
}

async function refreshAllViews() {
  if (!state.hasCogs && !state.hasInv) return;
  const f = getFilters();
  const cogsWhere = buildCogsWhere(f);
  const invWhere = buildInvWhere(f);
  const palette = chartColors();

  // KPIs
  let cogsRows = 0;
  if (state.hasCogs) {
    const { rows } = await queryRows(`
      SELECT
        COUNT(*) AS cnt,
        COALESCE(SUM(cogs_value), 0) AS net_cogs,
        COALESCE(SUM(CASE WHEN direction = 'COGS_OUT' THEN cogs_value ELSE 0 END), 0) AS gross_out,
        COALESCE(SUM(CASE WHEN direction = 'STOCK_IN' THEN -cogs_value ELSE 0 END), 0) AS stock_in
      FROM fact_cogs_inv_adj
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
        COALESCE(SUM(quantity), 0) AS qty,
        COALESCE(SUM(inventory_value), 0) AS val
      FROM fact_inventory_onhand
      WHERE ${invWhere}
    `);
    const r = rows[0] || {};
    invRows = r.cnt || 0;
    document.getElementById("kpiOnHandVal").textContent = fmtIDR(r.val);
    document.getElementById("kpiOnHandQty").textContent = fmtNum(r.qty);
  }

  document.getElementById("kpiRowCount").textContent = fmtNum(cogsRows + invRows);

  // Chart 1: Monthly COGS Trend
  if (state.hasCogs) {
    const { rows } = await queryRows(`
      SELECT
        year_month,
        SUM(CASE WHEN direction = 'COGS_OUT' THEN cogs_value ELSE 0 END) AS gross_out,
        SUM(CASE WHEN direction = 'STOCK_IN' THEN -cogs_value ELSE 0 END) AS stock_in,
        SUM(cogs_value) AS net_cogs
      FROM fact_cogs_inv_adj
      WHERE ${cogsWhere}
      GROUP BY year_month
      ORDER BY year_month
    `);
    getChart("chartMonthly").setOption({
      tooltip: { trigger: "axis" },
      legend: { textStyle: { color: palette.text } },
      grid: { left: 72, right: 24, top: 38, bottom: 35 },
      xAxis: { type: "category", data: rows.map((r) => r.year_month), axisLabel: { color: palette.text } },
      yAxis: {
        type: "value",
        axisLabel: { color: palette.text, formatter: (v) => (v / 1e6).toFixed(0) + " jt" },
        splitLine: { lineStyle: { color: palette.grid } },
      },
      series: [
        { name: "Gross COGS Out", type: "bar", data: rows.map((r) => Math.round(r.gross_out)), itemStyle: { color: "#f43f5e" } },
        { name: "Stock In / Revert", type: "bar", data: rows.map((r) => Math.round(r.stock_in)), itemStyle: { color: "#10b981" } },
        { name: "Net COGS", type: "line", smooth: true, data: rows.map((r) => Math.round(r.net_cogs)), itemStyle: { color: "#14b8a6" }, lineStyle: { width: 3 } },
      ],
    });

    // Chart 2: Branch COGS Ranking
    const br = await queryRows(`
      SELECT branch_short, SUM(cogs_value) AS net_cogs
      FROM fact_cogs_inv_adj
      WHERE ${cogsWhere}
      GROUP BY branch_short
      ORDER BY net_cogs ASC
    `);
    getChart("chartBranchCogs").setOption({
      tooltip: { trigger: "axis" },
      grid: { left: 175, right: 32, top: 14, bottom: 28 },
      xAxis: {
        type: "value",
        axisLabel: { color: palette.text, formatter: (v) => (v / 1e6).toFixed(0) + " jt" },
        splitLine: { lineStyle: { color: palette.grid } },
      },
      yAxis: { type: "category", data: br.rows.map((r) => r.branch_short), axisLabel: { color: palette.text, fontSize: 11 } },
      series: [{ type: "bar", data: br.rows.map((r) => Math.round(r.net_cogs)), itemStyle: { color: "#14b8a6", borderRadius: [0, 4, 4, 0] } }],
    });

    // Chart 4: Category Composition
    const cats = await queryRows(`
      SELECT categ_group, SUM(cogs_value) AS net_cogs
      FROM fact_cogs_inv_adj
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
          data: cats.rows.map((r) => ({ name: r.categ_group, value: Math.round(r.net_cogs) })),
        },
      ],
    });

    // Top 20 Products
    const topP = await queryRows(`
      SELECT COALESCE(NULLIF(sku,''), 'NO-SKU') || ' — ' || LEFT(product_name, 38) AS label, SUM(cogs_value) AS net_cogs
      FROM fact_cogs_inv_adj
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
      series: [{ type: "bar", data: revP.map((r) => Math.round(r.net_cogs)), itemStyle: { color: "#38bdf8", borderRadius: [0, 4, 4, 0] } }],
    });
  }

  // Chart 3: Branch Inventory On-Hand
  if (state.hasInv) {
    const invBr = await queryRows(`
      SELECT branch_short, SUM(inventory_value) AS val
      FROM fact_inventory_onhand
      WHERE ${invWhere}
      GROUP BY branch_short
      ORDER BY val ASC
    `);
    getChart("chartBranchInv").setOption({
      tooltip: { trigger: "axis" },
      grid: { left: 175, right: 32, top: 14, bottom: 28 },
      xAxis: {
        type: "value",
        axisLabel: { color: palette.text, formatter: (v) => (v / 1e6).toFixed(0) + " jt" },
        splitLine: { lineStyle: { color: palette.grid } },
      },
      yAxis: { type: "category", data: invBr.rows.map((r) => r.branch_short), axisLabel: { color: palette.text, fontSize: 11 } },
      series: [{ type: "bar", data: invBr.rows.map((r) => Math.round(r.val)), itemStyle: { color: "#f59e0b", borderRadius: [0, 4, 4, 0] } }],
    });
  }

  await refreshCogsTable();
  await refreshInventoryTables();
}

async function refreshCogsTable() {
  if (!state.hasCogs) return;
  const where = buildCogsWhere(getFilters());
  const offset = state.cogsPage * state.pageSize;
  const { rows } = await queryRows(`
    SELECT
      STRFTIME(tx_at_wib, '%Y-%m-%d %H:%M') AS dt,
      branch_short,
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
    FROM fact_cogs_inv_adj
    WHERE ${where}
    ORDER BY tx_at_wib DESC, sml_id DESC
    LIMIT ${state.pageSize} OFFSET ${offset}
  `);

  const tbody = document.getElementById("cogsTableBody");
  tbody.innerHTML = rows
    .map(
      (r) => `
      <tr>
        <td>${escHtml(r.dt)}</td>
        <td>${escHtml(r.branch_short)}</td>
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
  const f = getFilters();
  const invWhere = buildInvWhere(f);
  const cogsWhere = buildCogsWhere(f);

  const cogsJoin = state.hasCogs
    ? `LEFT JOIN (SELECT branch_short, SUM(cogs_value) AS net_cogs FROM fact_cogs_inv_adj WHERE ${cogsWhere} GROUP BY 1) c ON i.branch_short = c.branch_short`
    : "";

  const summary = await queryRows(`
    SELECT
      i.branch_short,
      i.skus,
      i.qty,
      i.avail_qty,
      i.inv_val,
      COALESCE(${state.hasCogs ? "c.net_cogs" : "0"}, 0) AS net_cogs
    FROM (
      SELECT
        branch_short,
        COUNT(DISTINCT product_id) AS skus,
        SUM(quantity) AS qty,
        SUM(available_quantity) AS avail_qty,
        SUM(inventory_value) AS inv_val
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
    SELECT branch_short, location_name, sku, product_name, categ_group, COALESCE(lot_name, '-') AS lot_name,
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
        <td>${escHtml(r.branch_short)}</td>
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

async function registerParquetEntries(entries) {
  await initDuckDB();
  const cogsFiles = [];
  const invFiles = [];

  for (const { name, buffer } of entries) {
    const base = name.split("/").pop();
    if (!base.endsWith(".parquet")) continue;
    await state.db.registerFileBuffer(base, new Uint8Array(buffer));
    if (base === "fact_cogs_inv_adj_all.parquet" || /^\d{4}-\d{2}\.parquet$/.test(base)) {
      cogsFiles.push(base);
    } else if (base === "fact_inventory_onhand.parquet") {
      invFiles.push(base);
    }
  }

  // Prefer consolidated file if present, else union monthly partitions
  const hasAll = cogsFiles.includes("fact_cogs_inv_adj_all.parquet");
  const selectedCogs = hasAll ? ["fact_cogs_inv_adj_all.parquet"] : cogsFiles;

  if (selectedCogs.length > 0) {
    const listSql = selectedCogs.map(sqlQuote).join(", ");
    await state.conn.query(
      `CREATE OR REPLACE VIEW fact_cogs_inv_adj AS SELECT * FROM read_parquet([${listSql}]);`
    );
    state.hasCogs = true;
  }

  if (invFiles.length > 0) {
    await state.conn.query(
      `CREATE OR REPLACE VIEW fact_inventory_onhand AS SELECT * FROM read_parquet(${sqlQuote(invFiles[0])});`
    );
    state.hasInv = true;
  }

  if (!state.hasCogs && !state.hasInv) {
    throw new Error(
      "Tidak ditemukan file fact_cogs_inv_adj_all.parquet / YYYY-MM.parquet / fact_inventory_onhand.parquet."
    );
  }

  state.isDemo = false;
  setStatus(`Parquet Aktif (${selectedCogs.length + invFiles.length} file)`);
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
    const probe = await fetch("./data/fact_cogs_inv_adj_all.parquet", { method: "HEAD" });
    if (!probe.ok) return;
    const entries = [];
    for (const fname of ["fact_cogs_inv_adj_all.parquet", "fact_inventory_onhand.parquet"]) {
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
    CREATE OR REPLACE TABLE fact_cogs_inv_adj AS
    WITH branches AS (
      SELECT * FROM (VALUES
        ('PONDOK BAMBU'), ('KEMANG'), ('BSD'), ('CINERE'),
        ('KELAPA GADING'), ('BEKASI'), ('BINTARO'), ('CIPETE')
      ) AS t(branch_short)
    ),
    months AS (
      SELECT * FROM (VALUES
        ('2026-04', DATE '2026-04-15'),
        ('2026-05', DATE '2026-05-15'),
        ('2026-06', DATE '2026-06-15'),
        ('2026-07', DATE '2026-07-15'),
        ('2026-08', DATE '2026-08-15'),
        ('2026-09', DATE '2026-09-15')
      ) AS m(year_month, tx_date)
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
      ROW_NUMBER() OVER () AS sml_id,
      CAST(m.tx_date AS TIMESTAMP) AS tx_at_wib,
      m.tx_date,
      m.year_month,
      b.branch_short,
      b.branch_short || '/DU1' AS branch_location,
      i.sku,
      i.product_name,
      i.categ_group,
      i.uom_name,
      'COGS_OUT' AS direction,
      i.base_qty AS cogs_qty,
      i.unit_cost,
      i.base_qty * i.unit_cost * 35 AS cogs_value,
      FALSE AS is_opening_or_revert,
      'DEMO SO BHP ' || m.year_month AS reference
    FROM branches b
    CROSS JOIN months m
    CROSS JOIN items i;
  `);

  await state.conn.query(`
    CREATE OR REPLACE TABLE fact_inventory_onhand AS
    SELECT
      ROW_NUMBER() OVER () AS quant_id,
      branch_short,
      branch_short || '/Stock' AS location_name,
      ROW_NUMBER() OVER () AS product_id,
      'DEMO-' || ROW_NUMBER() OVER () AS sku,
      'Stok Simulasi ' || branch_short AS product_name,
      'BAHAN HABIS PAKAI' AS categ_group,
      'N/A' AS lot_name,
      1250.0 AS quantity,
      1200.0 AS available_quantity,
      45000.0 AS unit_value,
      val AS inventory_value
    FROM (VALUES
      ('PONDOK BAMBU', 540000000.0),
      ('KEMANG', 410000000.0),
      ('BSD', 480000000.0),
      ('CINERE', 350000000.0),
      ('KELAPA GADING', 390000000.0),
      ('BEKASI', 310000000.0),
      ('BINTARO', 360000000.0),
      ('CIPETE', 290000000.0)
    ) AS t(branch_short, val);
  `);

  state.hasCogs = true;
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
    if (!state.hasCogs) return;
    const where = buildCogsWhere(getFilters());
    const { cols, rows } = await queryRows(`
      SELECT STRFTIME(tx_at_wib, '%Y-%m-%d %H:%M') AS tx_at_wib, branch_short, branch_location,
             direction, sku, product_name, categ_group, cogs_qty, uom_name, unit_cost, cogs_value, reference
      FROM fact_cogs_inv_adj WHERE ${where} ORDER BY tx_at_wib DESC LIMIT 100000
    `);
    downloadCsv("audy_cogs_filtered.csv", cols, rows);
  });

  document.getElementById("btnExportInvCsv").addEventListener("click", async () => {
    if (!state.hasInv) return;
    const where = buildInvWhere(getFilters());
    const { cols, rows } = await queryRows(`
      SELECT branch_short, location_name, sku, product_name, categ_group, lot_name,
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
