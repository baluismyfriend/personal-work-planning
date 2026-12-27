"use strict";

/* ============================================================
   Participant - Spaces & Time - Final Secure Portal
   Local-first, dependency-free vanilla JS application.
   ============================================================ */

(function () {
  // Clickjacking defense. A <meta> CSP cannot carry frame-ancestors (browsers
  // ignore it there) and GitHub Pages cannot send X-Frame-Options, so refuse
  // to run at all if this page has been embedded inside another page.
  var isFramed = true;
  try { isFramed = window.top !== window.self; } catch (e) { isFramed = true; }
  if (isFramed) {
    document.documentElement.replaceChildren();
    return;
  }

  var STORAGE_DATA_KEY = "workPlanningFinal.v2.data";
  var STORAGE_SHEET_KEY = "workPlanningFinal.v2.selectedSheet";
  var STORAGE_SHEET_NAME_KEY = "workPlanningFinal.v2.selectedSheetName";
  var STORAGE_FILTERS_KEY = "workPlanningFinal.v2.filters";
  var STORAGE_WIDTHS_KEY = "workPlanningFinal.v2.safeManualColumnWidths";
  var STORAGE_WEEK_AUTOADD_KEY = "workPlanningFinal.v2.weekAutoAdded";
  var STORAGE_SPACES_ORDER_KEY = "workPlanningFinal.v2.spacesOrderMigrated";
  var STORAGE_LAST_EXPORT_DATE_KEY = "workPlanningFinal.v2.lastExportDate";
  var STORAGE_LAST_PROMPT_DISMISS_KEY = "workPlanningFinal.v2.lastBackupPromptDismiss";

  var IDB_NAME = "workPlanningFinal.v2.autoBackup";
  var IDB_VERSION = 1;
  var IDB_STORE = "handles";
  var IDB_KEY = "workbookJson";

  var TASK_COLUMNS = ["Date", "Space", "Demand", "Timeframe/Meeting", "Next Timeframes", "Time Zero on", "Timing"];
  var TASK_SHEET_NAMES = ["Daily planning - All tasks", "Completed tasks"];
  var STATUS_OPTIONS = ["", "Complete", "In-Progress", "Not started", "Hold"];
  var MAX_ROWS = 5000;
  var MAX_CELL_LEN = 5000;
  var MAX_IMPORT_BYTES = 2 * 1024 * 1024;
  var MAX_EXTRA_SHEETS = 8;   // pages beyond the built-in ones, per workbook
  var MAX_COLUMNS = 30;       // columns per page
  var MIN_COL_WIDTH = 60;     // px, manual column width bounds
  var MAX_COL_WIDTH = 2000;
  var RESERVED_KEYS = ["__proto__", "constructor", "prototype"];
  var KNOWN_SHEET_NAMES = ["Daily planning - All tasks", "Completed tasks",
    "Week planning", "Road Map - Pending", "Quick list", "Summary"];

  // Own-property helpers. Page names and column names can come from an
  // imported file, so they must never be used as keys on a plain object
  // (a page called "__proto__" or "constructor" would otherwise reach
  // Object.prototype). Maps keyed by user-controlled text use newMap().
  function hasOwn(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
  function newMap() { return Object.create(null); }
  function isReservedKey(k) { return RESERVED_KEYS.indexOf(k) !== -1; }

  // Maps each current column name to the older name(s) it replaced, so a
  // workbook saved before a column rename still carries its data forward
  // instead of showing blank cells after the rename ships.
  var LEGACY_MAP = {
    "Demand": ["Priority", "Catogery"],
    "Space": ["Project"],
    "Timeframe/Meeting": ["Task/Meeting"],
    "Next Timeframes": ["Next steps", "Notes", "Deliver-TO"],
    "Time Zero on": ["Due date"],
    "Timing": ["Status"]
  };

  var ROAD_MAP_COLUMNS = ["Space", "Key milestones", "Life began", "Life Ends", "Life span"];
  var WEEK_PLANNING_COLUMNS = ["Date/Day", "Timeframes"];
  var DAY_ABBREV = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var SUMMARY_COLUMNS = ["Date", "Time"]; // shown as "Defined time on" and "Times"; Space is the group heading

  /* ---------------------------------------------------------
     Default workbook
     --------------------------------------------------------- */
  function blankTaskRow(overrides) {
    var row = {};
    for (var i = 0; i < TASK_COLUMNS.length; i++) row[TASK_COLUMNS[i]] = "";
    if (overrides) {
      for (var k in overrides) if (Object.prototype.hasOwnProperty.call(overrides, k)) row[k] = overrides[k];
    }
    return row;
  }

  function buildDefaultWorkbook() {
    var sheets = [];

    // 1. Daily planning - All tasks
    var dailyRows = [
      blankTaskRow({ Space: "AA", Demand: "1", "Timeframe/Meeting": "Analyze the responses from esd - 123 etc" })
    ];
    sheets.push({ name: "Daily planning - All tasks", columns: TASK_COLUMNS.slice(), rows: dailyRows });

    // 2. Week planning
    sheets.push(buildWeekPlanningSheet());


    // 4. Road Map - Pending
    var roadCols = ["Space", "Key milestones", "Life began", "Life Ends", "Life span"];
    var roadRows = [
      { Space: "RR 2.0", "Key milestones": "", "Life began": "", "Life Ends": "", "Life span": "" },
      { Space: "", "Key milestones": "", "Life began": "", "Life Ends": "", "Life span": "" }
    ];
    sheets.push({ name: "Road Map - Pending", columns: roadCols, rows: roadRows });

    // 5. Quick list
    sheets.push(buildQuickListSheet());

    // 6. Completed tasks (kept last so completed/archived items sit at the
    // end of the page list rather than in the middle of the active pages)
    sheets.push({ name: "Completed tasks", columns: TASK_COLUMNS.slice(), rows: [] });

    // 0. Summary - built last here since it's derived from the Daily
    // planning sheet already assembled above.
    sheets.unshift(buildSummarySheet(sheets));

    // Projects (Road Map) leads the nav row, with Summary right after it.
    putProjectsAndSummaryFirst(sheets);

    return sheets;
  }

  var DEFAULT_WORKBOOK = buildDefaultWorkbook();

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  /* ---------------------------------------------------------
     Sanitization
     --------------------------------------------------------- */
  function sanitizeCell(value, max) {
    if (max === undefined) max = MAX_CELL_LEN;
    if (value === null || value === undefined) return "";
    var str = String(value);
    str = str.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
    // Bidi override/embedding/isolate controls can visually reorder text
    // (spoofing); nothing in this app needs them.
    str = str.replace(/[\u202A-\u202E\u2066-\u2069]/g, "");
    str = str.replace(/\r\n|\r/g, "\n");
    if (str.length > max) str = str.slice(0, max);
    return str;
  }

  function sanitizeName(value, max) {
    return sanitizeCell(value, max === undefined ? 120 : max);
  }

  /* ---------------------------------------------------------
     Normalization
     --------------------------------------------------------- */
  function normalizeTaskSheet(sheetName, rawSheet) {
    var rows = Array.isArray(rawSheet.rows) ? rawSheet.rows : [];
    if (rows.length > MAX_ROWS) rows = rows.slice(0, MAX_ROWS);
    var outRows = rows.map(function (r) {
      if (!r || typeof r !== "object") r = {};
      var out = {};
      for (var i = 0; i < TASK_COLUMNS.length; i++) {
        var col = TASK_COLUMNS[i];
        var val = r[col];
        if ((val === undefined || val === "") && LEGACY_MAP[col]) {
          for (var j = 0; j < LEGACY_MAP[col].length; j++) {
            var legacyKey = LEGACY_MAP[col][j];
            if (r[legacyKey] !== undefined && r[legacyKey] !== "") { val = r[legacyKey]; break; }
          }
        }
        out[col] = sanitizeCell(val, MAX_CELL_LEN);
      }
      return out;
    });
    return { name: sheetName, columns: TASK_COLUMNS.slice(), rows: outRows };
  }

  function normalizeGenericSheet(rawSheet) {
    var name = sanitizeName(rawSheet.name, 120);
    var columns = [];
    var seenCols = newMap();
    if (Array.isArray(rawSheet.columns)) {
      rawSheet.columns.forEach(function (c) {
        var n = sanitizeName(c, 120);
        if (!n || isReservedKey(n) || seenCols[n] || columns.length >= MAX_COLUMNS) return;
        seenCols[n] = true;
        columns.push(n);
      });
    }
    if (columns.length === 0) columns = ["Notes"];
    var rows = Array.isArray(rawSheet.rows) ? rawSheet.rows : [];
    if (rows.length > MAX_ROWS) rows = rows.slice(0, MAX_ROWS);
    var outRows = rows.map(function (r) {
      if (!r || typeof r !== "object") r = {};
      var out = {};
      for (var i = 0; i < columns.length; i++) {
        // Own properties only, so a column called "toString" can't pick up
        // an inherited function and print its source into the cell.
        out[columns[i]] = hasOwn(r, columns[i]) ? sanitizeCell(r[columns[i]], MAX_CELL_LEN) : "";
      }
      return out;
    });
    return { name: name, columns: columns, rows: outRows };
  }

  // Parses a strict MM/DD/YYYY string into a UTC millisecond timestamp,
  // returning null for anything malformed or not a real calendar date.
  function dateToUtcMs(value) {
    var match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value || "");
    if (!match) return null;
    var month = Number(match[1]), day = Number(match[2]), year = Number(match[3]);
    var time = Date.UTC(year, month - 1, day);
    var check = new Date(time);
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
    return time;
  }

  // Whole days between Start date and End date, inclusive of neither
  // endpoint's time-of-day (both are date-only). Blank whenever either
  // date is missing/invalid or End date is before Start date.
  function roadMapDuration(startDate, endDate) {
    var start = dateToUtcMs(startDate), end = dateToUtcMs(endDate);
    if (start === null || end === null || end < start) return "";
    return String(Math.round((end - start) / 86400000));
  }

  /* ---------------------------------------------------------
     Space colours
     ---------------------------------------------------------
     Every Space on the Spaces page owns one colour (stored on its row as
     "Color" = a palette number, not shown as a column). A new Space gets
     the least-used palette colour automatically; the same colour is used
     wherever that Space's name is shown (matched by exact trimmed name). */
  var SPACE_COLOR_COUNT = 12;
  var spaceColorMap = newMap();

  function validSpaceColor(v) {
    var t = String(v === undefined || v === null ? "" : v).trim();
    if (!/^\d{1,2}$/.test(t)) return "";
    var n = Number(t);
    return n < SPACE_COLOR_COUNT ? String(n) : "";
  }

  function ensureSpaceColors(wb) {
    spaceColorMap = newMap();
    var road = Array.isArray(wb) ? wb.find(function (sh) { return sh && sh.name === "Road Map - Pending"; }) : null;
    if (!road || !Array.isArray(road.rows)) return;
    var uses = [];
    var i;
    for (i = 0; i < SPACE_COLOR_COUNT; i++) uses.push(0);
    // Pass 1: names that already have a colour (first row with a name wins).
    road.rows.forEach(function (r) {
      if (!r) return;
      var name = String(r.Space || "").trim();
      var c = validSpaceColor(r.Color);
      if (name && c !== "" && !hasOwn(spaceColorMap, name)) { spaceColorMap[name] = c; uses[Number(c)]++; }
    });
    // Pass 2: names without one take the least-used colour.
    road.rows.forEach(function (r) {
      if (!r) return;
      var name = String(r.Space || "").trim();
      if (!name) return;
      if (!hasOwn(spaceColorMap, name)) {
        var best = 0;
        for (var k = 1; k < SPACE_COLOR_COUNT; k++) if (uses[k] < uses[best]) best = k;
        spaceColorMap[name] = String(best);
        uses[best]++;
      }
      r.Color = spaceColorMap[name]; // duplicate names share the colour
    });
  }

  // CSS class (space-color-N) for a Space name, or "" when it has none.
  function spaceColorClass(name) {
    var n = String(name === undefined || name === null ? "" : name).trim();
    return (n && hasOwn(spaceColorMap, n)) ? "space-color-" + spaceColorMap[n] : "";
  }

  // Older saved workbooks may still have the previous Road Map schema
  // (Project, Task/Meeting, Notes), the pre-rename "Project" column, or
  // the pre-rename "Start date"/"End date"/"Duration" columns. Carry
  // forward whatever free-text content they had rather than losing the
  // page's content on upgrade.
  function migrateRoadMapSheet(sheet) {
    var rows = Array.isArray(sheet.rows) ? sheet.rows : [];
    if (rows.length > MAX_ROWS) rows = rows.slice(0, MAX_ROWS);
    var newRows = rows.map(function (r) {
      if (!r || typeof r !== "object") r = {};
      var startRaw = r["Life began"] !== undefined ? r["Life began"] : r["Start date"];
      var endRaw = r["Life Ends"] !== undefined ? r["Life Ends"] : r["End date"];
      var start = sanitizeCell(startRaw, MAX_CELL_LEN);
      var end = sanitizeCell(endRaw, MAX_CELL_LEN);
      var milestone = r["Key milestones"];
      if (milestone === undefined) milestone = r["Task/Meeting"] || r["Notes"];
      var space = r.Space !== undefined ? r.Space : r.Project;
      return {
        Space: sanitizeCell(space, MAX_CELL_LEN),
        "Key milestones": sanitizeCell(milestone, MAX_CELL_LEN),
        "Life began": start,
        "Life Ends": end,
        "Life span": roadMapDuration(start, end)
      };
    });
    return { name: "Road Map - Pending", columns: ROAD_MAP_COLUMNS.slice(), rows: newRows };
  }

  // Pages that used to exist in earlier versions of this app and have
  // since been removed. Any older saved workbook that still has them is
  // silently dropped down to the current page set on the next load,
  // rather than showing stale pages that no longer have UI support.
  var REMOVED_PAGE_NAMES = ["Important TimeLines", "Rough Notes", "All future Tasks", "Timex0", "TimeX0"];

  // True when a saved sheet's columns already match the current Week
  // planning schema, so its rows (the user's actual typed task text)
  // should be kept as-is rather than replaced by a fresh default row.
  function isCurrentWeekPlanningSchema(rawSheet) {
    var cols = Array.isArray(rawSheet.columns) ? rawSheet.columns : [];
    return cols.length === WEEK_PLANNING_COLUMNS.length &&
      WEEK_PLANNING_COLUMNS.every(function (c, i) { return cols[i] === c; });
  }

  // The Week planning schema before "Tasks" was renamed to "Timeframes".
  // Detected separately so that renamed data is carried forward into the
  // new column instead of being replaced by a blank default sheet.
  var LEGACY_WEEK_PLANNING_COLUMNS = ["Date/Day", "Tasks"];
  function isLegacyWeekPlanningSchema(rawSheet) {
    var cols = Array.isArray(rawSheet.columns) ? rawSheet.columns : [];
    return cols.length === LEGACY_WEEK_PLANNING_COLUMNS.length &&
      LEGACY_WEEK_PLANNING_COLUMNS.every(function (c, i) { return cols[i] === c; });
  }
  function migrateLegacyWeekPlanningSheet(rawSheet) {
    var rows = Array.isArray(rawSheet.rows) ? rawSheet.rows : [];
    if (rows.length > MAX_ROWS) rows = rows.slice(0, MAX_ROWS);
    var newRows = rows.map(function (r) {
      if (!r || typeof r !== "object") r = {};
      return {
        "Date/Day": sanitizeCell(r["Date/Day"], MAX_CELL_LEN),
        "Timeframes": sanitizeCell(r["Tasks"], MAX_CELL_LEN)
      };
    });
    return { name: "Week planning", columns: WEEK_PLANNING_COLUMNS.slice(), rows: newRows };
  }

  // TimesX7 rows may carry an optional "Time at" (e.g. "6 PM") next to the
  // date. It is not a column; it is kept here, own-property reads only.
  var WEEK_DONE_MAX = 500;

  function normalizeWeekSheet(rawSheet) {
    var out = normalizeGenericSheet(rawSheet);
    var raw = Array.isArray(rawSheet.rows) ? rawSheet.rows : [];
    out.rows.forEach(function (r, i) {
      var rr = raw[i];
      if (rr && typeof rr === "object" && hasOwn(rr, "Time at")) {
        var t = normalizeTimeAt(sanitizeCell(rr["Time at"], 40));
        if (t) r["Time at"] = t;
      }
    });
    // Days of a daily (Demand 99) task that were completed here: "T|MM/DD/YYYY|text".
    if (Array.isArray(rawSheet.done)) {
      var done = [], seen = newMap();
      for (var i = 0; i < rawSheet.done.length && done.length < WEEK_DONE_MAX; i++) {
        var k = rawSheet.done[i];
        if (typeof k !== "string" || !/^T\|\d{2}\/\d{2}\/\d{4}\|/.test(k)) continue;
        k = k.slice(0, MAX_CELL_LEN + 20);
        if (hasOwn(seen, k)) continue;
        seen[k] = true;
        done.push(k);
      }
      if (done.length) out.done = done;
    }
    return out;
  }

  // The Quick list schema before "Item" was renamed to "Small Times".
  // Detected separately so existing checklist text is carried forward
  // into the new column instead of being dropped.
  var MAX_STAR_NAME_LEN = 120;
  // Keeps every group's stars next to each other (groups in order of first appearance), so a
  // group never jumps below another when its first star is removed.
  function regroupStarRows(rows) {
    var order = [], map = Object.create(null);
    rows.forEach(function (r) {
      var k = String(r["Star"] || "");
      if (!(k in map)) { map[k] = []; order.push(k); }
      map[k].push(r);
    });
    var out = [];
    order.forEach(function (k) { map[k].forEach(function (r) { out.push(r); }); });
    return out;
  }
  function migrateLegacyQuickListSheet(rawSheet) {
    var rows = Array.isArray(rawSheet.rows) ? rawSheet.rows : [];
    if (rows.length > MAX_ROWS) rows = rows.slice(0, MAX_ROWS);
    var newRows = rows.map(function (r) {
      if (!r || typeof r !== "object") r = {};
      var v = hasOwn(r, "Small Times") ? r["Small Times"] : (hasOwn(r, "Item") ? r["Item"] : "");
      // "Star" is the group the task sits under. Lists saved before groups existed
      // keep all their tasks together under "Small Stars" (the old page heading).
      var g = hasOwn(r, "Star") ? sanitizeCell(r["Star"], MAX_STAR_NAME_LEN) : "Small Stars";
      return { "Star": g, "Small Times": sanitizeCell(v, MAX_CELL_LEN) };
    });
    return { name: "Quick list", columns: ["Star", "Small Times"], rows: regroupStarRows(newRows) };
  }

  // "10/5/2026", "Thu, 10/05/2026" -> "10/05/2026" (a real date) or "".
  function dayKeyOf(v) {
    var m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(v === undefined || v === null ? "" : v));
    if (!m) return "";
    var key = m[1].padStart(2, "0") + "/" + m[2].padStart(2, "0") + "/" + m[3];
    return dateToUtcMs(key) === null ? "" : key;
  }

  function normalizeWorkbook(raw) {
    if (!Array.isArray(raw)) throw new Error("workbook root must be an array of sheets");
    var sheets = [];
    var seenNames = newMap();
    var extraSheets = 0;
    for (var i = 0; i < raw.length; i++) {
      var s = raw[i];
      if (!s || typeof s !== "object") throw new Error("each sheet must be an object");
      var name = sanitizeName(s.name, 120);
      if (!name) throw new Error("each sheet must have a name");
      if (REMOVED_PAGE_NAMES.indexOf(name) !== -1) continue;
      if (name === "Summary") continue; // always recomputed fresh below
      if (seenNames[name]) continue;    // duplicate page name: first copy wins
      if (KNOWN_SHEET_NAMES.indexOf(name) === -1) {
        // Unknown pages are tolerated for old backups but capped, so a
        // crafted file can't flood the page bar.
        if (extraSheets >= MAX_EXTRA_SHEETS) continue;
        extraSheets++;
      }
      seenNames[name] = true;
      if (name === "Week planning") {
        if (isCurrentWeekPlanningSchema(s)) sheets.push(normalizeWeekSheet(s));
        else if (isLegacyWeekPlanningSchema(s)) sheets.push(migrateLegacyWeekPlanningSheet(s));
        else sheets.push(buildWeekPlanningSheet());
        continue;
      }
      if (TASK_SHEET_NAMES.indexOf(name) !== -1) {
        sheets.push(normalizeTaskSheet(name, s));
      } else if (name === "Quick list") {
        sheets.push(migrateLegacyQuickListSheet(s));
      } else {
        if (!Array.isArray(s.columns) || s.columns.length === 0) throw new Error("sheet '" + name + "' must have a nonempty columns array");
        var generic = normalizeGenericSheet(s);
        if (generic.name === "Road Map - Pending") {
          generic = migrateRoadMapSheet(generic);
          // keep each Space's saved colour (validated; not a column)
          var rawRoadRows = Array.isArray(s.rows) ? s.rows.slice(0, MAX_ROWS) : [];
          generic.rows.forEach(function (gr, gi) {
            var rr = rawRoadRows[gi];
            gr.Color = (rr && typeof rr === "object" && hasOwn(rr, "Color")) ? validSpaceColor(rr.Color) : "";
          });
        }
        sheets.push(generic);
      }
    }
    // Ensure Week planning always present
    var hasWeekPlanning = sheets.some(function (s) { return s.name === "Week planning"; });
    if (!hasWeekPlanning) sheets.splice(1, 0, buildWeekPlanningSheet());
    // Ensure Road Map - Pending always present
    var hasRoadMap = sheets.some(function (s) { return s.name === "Road Map - Pending"; });
    if (!hasRoadMap) sheets.push(migrateRoadMapSheet({ rows: [] }));
    // Ensure Quick list always present
    var hasQuickList = sheets.some(function (s) { return s.name === "Quick list"; });
    if (!hasQuickList) sheets.push(buildQuickListSheet());
    // Ensure Completed tasks always present
    var hasCompleted = sheets.some(function (s) { return s.name === "Completed tasks"; });
    if (!hasCompleted) {
      sheets.push({ name: "Completed tasks", columns: TASK_COLUMNS.slice(), rows: [] });
    }
    // Completed tasks always sits last in the page list, even for older
    // saved workbooks where it used to be positioned earlier.
    var completedIdx = sheets.findIndex(function (s) { return s.name === "Completed tasks"; });
    if (completedIdx !== -1 && completedIdx !== sheets.length - 1) {
      var completedSheet = sheets.splice(completedIdx, 1)[0];
      sheets.push(completedSheet);
    }
    // Summary is derived from Daily planning; Projects (Road Map) and
    // Summary lead the nav row (see putProjectsAndSummaryFirst).
    ensureSpaceColors(sheets);
    sheets.unshift(buildSummarySheet(sheets));
    putProjectsAndSummaryFirst(sheets);
    return sheets;
  }

  /* ---------------------------------------------------------
     App State
     --------------------------------------------------------- */
  var workbook = [];
  var selectedSheetIndex = 0;
  // All four are keyed by page/column names that may come from an imported
  // file, so they are prototype-less maps (see newMap).
  var filters = newMap(); // { sheetName: { colName: { text, select } } }
  var manualWidths = newMap(); // { "sheet|col": px }
  var sortState = newMap(); // { sheetName: { col, dir } }

  function todayLocalMMDDYYYY() {
    return formatLocalMMDDYYYY(new Date());
  }

  function formatLocalMMDDYYYY(d) {
    var mm = String(d.getMonth() + 1).padStart(2, "0");
    var dd = String(d.getDate()).padStart(2, "0");
    var yyyy = d.getFullYear();
    return mm + "/" + dd + "/" + yyyy;
  }

  // "Thu, 09/24/2026" - the auto-populated value for Week planning's
  // Date/Day column and for the Date/Day of freshly added rows.
  function formatDateDay(d) {
    return DAY_ABBREV[d.getDay()] + ", " + formatLocalMMDDYYYY(d);
  }

  function buildQuickListSheet() {
    return { name: "Quick list", columns: ["Star", "Small Times"], rows: [{ "Star": "", "Small Times": "" }] };
  }

  function buildWeekPlanningSheet() {
    return {
      name: "Week planning",
      columns: WEEK_PLANNING_COLUMNS.slice(),
      rows: [{ "Date/Day": formatDateDay(new Date()), "Timeframes": "" }]
    };
  }

  // Builds the Summary page fresh from Daily planning - All tasks: one
  // header row per project (Task left blank) followed by one row per
  // task under that project (Task/Meeting text), in the order projects
  // and tasks first appear on the Daily planning page. Rows with no
  // Project or no Task/Meeting text are skipped, since they have
  // nothing to summarize.
  var SUMMARY_STATUS_ORDER = ["In-Progress", "Not started", "Hold", "Complete", ""];
  function summaryStatusRank(v) {
    var i = SUMMARY_STATUS_ORDER.indexOf(v);
    return i === -1 ? SUMMARY_STATUS_ORDER.length : i;
  }

  function computeSummaryRows(wb) {
    var daily = (wb || []).find ? (wb || []).find(function (s) { return s.name === "Daily planning - All tasks"; }) : null;
    if (!daily || !Array.isArray(daily.rows)) return [];
    var order = [];
    var byProject = Object.create(null);
    daily.rows.forEach(function (r, dailyIdx) {
      var project = ((r && r.Space) || "").toString().trim();
      var task = ((r && r["Timeframe/Meeting"]) || "").toString().trim();
      // A task with no Space set still gets summarized - it's grouped
      // under a catch-all label rather than dropped, since leaving
      // Space blank is a normal, common case on Daily planning.
      if (!task) return;
      if (!project) project = "(No space)";
      if (!byProject[project]) { byProject[project] = []; order.push(project); }
      // Keep the row's original index on Daily planning alongside its
      // text, so a Summary row can later be tapped to jump straight to
      // that same row on Daily planning (see goToDailyTaskFromSummary).
      byProject[project].push({
        task: task,
        dailyIdx: dailyIdx,
        timing: ((r && r.Timing) || "").toString().trim(),
        demand: (function () {
          var dv = Number(((r && r.Demand) || "").toString().trim());
          return (isFinite(dv) && ((r && r.Demand) || "").toString().trim() !== "") ? dv : Infinity;
        })(),
        date: ((r && r["Time Zero on"]) || "").toString().trim()
      });
    });
    // Spaces are listed in the order they have on the Spaces page (drag
    // there, or with Order on this page); Spaces not on that page follow.
    var roadSheet = (wb || []).find ? (wb || []).find(function (s) { return s.name === "Road Map - Pending"; }) : null;
    if (roadSheet && Array.isArray(roadSheet.rows)) {
      var pos = newMap();
      roadSheet.rows.forEach(function (r, i) {
        var n = String((r && r.Space) || "").trim();
        if (n && !hasOwn(pos, n)) pos[n] = i;
      });
      order = order.map(function (n, i) { return { n: n, i: i }; }).sort(function (a, b) {
        var pa = hasOwn(pos, a.n) ? pos[a.n] : 1e9, pb = hasOwn(pos, b.n) ? pos[b.n] : 1e9;
        return (pa - pb) || (a.i - b.i);
      }).map(function (x) { return x.n; });
    }
    // One row per task - the project name is shown on every one of its
    // task rows (not a separate header row), so a project with a single
    // task is a single row, not two. The first task row for each project
    // is flagged so it can be visually highlighted as the start of a new
    // group, without needing an extra blank row to do it.
    var rows = [];
    order.forEach(function (project) {
      // Within a Space, tasks are grouped by their status/timing value
      // (In-Progress, Not started, Hold, Complete, then no status); the
      // original order is kept inside each group.
      var entries = byProject[project].map(function (e, n) { e.n = n; return e; });
      entries.sort(function (a, b) {
        var d = summaryStatusRank(a.timing) - summaryStatusRank(b.timing);
        if (d !== 0) return d;
        if (a.timing !== b.timing) return a.timing < b.timing ? -1 : 1;
        return a.n - b.n;
      });
      entries.forEach(function (entry, i) {
        rows.push({
          Space: project, Time: entry.task,
          Date: entry.date, Timing: entry.timing, _date: entry.date,
          _isGroupStart: i === 0, _dailyIdx: entry.dailyIdx
        });
      });
    });
    return rows;
  }

  function buildSummarySheet(wb) {
    return { name: "Summary", columns: SUMMARY_COLUMNS.slice(), rows: computeSummaryRows(wb) };
  }

  // Projects (internal name "Road Map - Pending") leads the nav row,
  // with Summary right after it; every other sheet keeps whatever
  // relative order it already had. Used for both a fresh workbook and
  // one loaded/migrated from storage, so the ordering is consistent
  // either way.
  function putProjectsAndSummaryFirst(sheets) {
    var summaryIdx = sheets.findIndex(function (s) { return s.name === "Summary"; });
    if (summaryIdx !== -1) sheets.unshift(sheets.splice(summaryIdx, 1)[0]);
    var roadIdx = sheets.findIndex(function (s) { return s.name === "Road Map - Pending"; });
    if (roadIdx !== -1) sheets.unshift(sheets.splice(roadIdx, 1)[0]);
    return sheets;
  }

  // Recomputes the Summary sheet in place within an already-loaded
  // workbook array, so it picks up any Daily planning edits made earlier
  // in the current session (not just what was true at page load/import).
  function refreshSummarySheet(wb) {
    var idx = wb.findIndex(function (s) { return s.name === "Summary"; });
    var fresh = buildSummarySheet(wb);
    if (idx === -1) wb.unshift(fresh); else wb[idx] = fresh;
  }

  function currentSheet() {
    return workbook[selectedSheetIndex];
  }

  function isTaskSheet(sheet) {
    return TASK_SHEET_NAMES.indexOf(sheet.name) !== -1;
  }

  function hasDateColumn(sheet) {
    return sheet.columns.indexOf("Date") !== -1;
  }

  // Columns that use the special calendar-picker date control (blank when
  // empty, switches to a native date input on focus/click, saves as
  // MM/DD/YYYY). Keyed by sheet name -> column name, or an array of
  // column names when a sheet has more than one date column.
  var CALENDAR_DATE_COLUMNS = {
    "Daily planning - All tasks": ["Date", "Time Zero on"],
    "Road Map - Pending": ["Life began", "Life Ends"],
    "Week planning": "Date/Day"
  };

  function isCalendarDateColumn(sheet, col) {
    var cols = hasOwn(CALENDAR_DATE_COLUMNS, sheet.name) ? CALENDAR_DATE_COLUMNS[sheet.name] : undefined;
    return Array.isArray(cols) ? cols.indexOf(col) !== -1 : cols === col;
  }

  // Week planning's Date/Day still gets auto-filled with today's date
  // when a row is added (see handleAddRow), but is a normal editable
  // text field after that - not computed/read-only - so it can be
  // corrected to a different date.
  function isComputedColumn(sheet, col) {
    if (sheet.name === "Road Map - Pending" && col === "Life span") return true;
    if (sheet.name === "Summary") return true;
    return false;
  }

  // Summary is entirely derived from Daily planning - nothing on it is
  // user-entered - so it gets no row actions (nothing to copy/move/
  // delete) and no manual add-row control.
  function isComputedSheet(sheet) {
    return sheet.name === "Summary";
  }

  function hasActionsColumn(sheet) {
    // Quick list deletes a row via tapping its radio button instead of a
    // Copy/Move/Delete actions column (see buildQuickListRow).
    return !isComputedSheet(sheet) && sheet.name !== "Quick list" && sheet.name !== "Week planning";
  }

  // Pages that have a "Move" row action, and where that action sends the
  // row (always appended to the bottom of the destination page).
  var MOVE_TARGETS = {};

  // Short labels shown on the nav pills (and the page title) to keep every
  // page name fitting on one row, especially on a phone screen. The full
  // name is still used for every internal check (isTaskSheet, MOVE_TARGETS,
  // CALENDAR_DATE_COLUMNS, storage, etc.) and is shown as a tooltip.
  var NAV_SHORT_NAMES = {
    "Summary": "Times",
    "Daily planning - All tasks": "Time",
    "Week planning": "Spacetime",
    "Road Map - Pending": "Spaces",
    "Quick list": "Stars",
    "Completed tasks": "NoSpace"
  };

  function shortSheetName(sheet) {
    return hasOwn(NAV_SHORT_NAMES, sheet.name) ? NAV_SHORT_NAMES[sheet.name] : sheet.name;
  }

  /* ---------------------------------------------------------
     Persistence
     --------------------------------------------------------- */
  var loadedRaw = null; // the parsed saved workbook, kept only during start-up (parsed once)
  function loadWorkbook() {
    var raw = null;
    try {
      var stored = localStorage.getItem(STORAGE_DATA_KEY);
      if (stored) raw = JSON.parse(stored);
    } catch (e) {
      raw = null;
    }
    loadedRaw = raw;
    if (raw) {
      try {
        return normalizeWorkbook(raw);
      } catch (e) {
        return deepClone(DEFAULT_WORKBOOK);
      }
    }
    return deepClone(DEFAULT_WORKBOOK);
  }

  function loadSelectedSheetIndex(max) {
    var idx = 0;
    try {
      var stored = localStorage.getItem(STORAGE_SHEET_KEY);
      if (stored !== null) {
        var n = parseInt(stored, 10);
        if (!isNaN(n)) idx = n;
      }
    } catch (e) { idx = 0; }
    if (idx < 0 || idx >= max) idx = 0;
    return idx;
  }

  // Reads the raw (pre-normalization) saved workbook/index independently,
  // to recover which sheet NAME was previously selected. This is used so
  // that a page reorder (e.g. Completed tasks moving to the end of the
  // list) doesn't leave a returning user looking at the wrong tab just
  // because the numeric index it used to sit at now points elsewhere.
  function loadPreviouslySelectedSheetName() {
    try {
      // Newer saves remember the page by NAME (the saved workbook no longer
      // contains the derived Times sheet, so an index into it would be off).
      var storedName = localStorage.getItem(STORAGE_SHEET_NAME_KEY);
      if (typeof storedName === "string" && storedName) return sanitizeName(storedName, 120);
      // Older saves: the page index into the saved workbook (already parsed once above).
      var storedIdxRaw = localStorage.getItem(STORAGE_SHEET_KEY);
      if (!loadedRaw || storedIdxRaw === null) return null;
      var idx = parseInt(storedIdxRaw, 10);
      if (isNaN(idx)) return null;
      if (!Array.isArray(loadedRaw) || !loadedRaw[idx] || typeof loadedRaw[idx] !== "object") return null;
      return typeof loadedRaw[idx].name === "string" ? loadedRaw[idx].name : null;
    } catch (e) {
      return null;
    }
  }

  // Everything read back from localStorage is treated as untrusted: it can
  // be corrupted, or written by another page on the same origin (all
  // *.github.io project pages of one account share an origin). Only values
  // of the expected type survive; anything else is dropped.
  function loadFilters() {
    var out = newMap();
    try {
      var stored = localStorage.getItem(STORAGE_FILTERS_KEY);
      if (!stored) return out;
      var parsed = JSON.parse(stored);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
      Object.keys(parsed).slice(0, 100).forEach(function (sheetName) {
        var perSheet = parsed[sheetName];
        if (!perSheet || typeof perSheet !== "object" || Array.isArray(perSheet)) return;
        var clean = newMap();
        Object.keys(perSheet).slice(0, MAX_COLUMNS).forEach(function (col) {
          var cf = perSheet[col];
          if (!cf || typeof cf !== "object") return;
          clean[col] = {
            text: typeof cf.text === "string" ? sanitizeCell(cf.text, 200) : "",
            select: typeof cf.select === "string"
              ? (cf.select === "\u0000__BLANK__" ? cf.select : sanitizeCell(cf.select, MAX_CELL_LEN))
              : ""
          };
        });
        out[sheetName] = clean;
      });
    } catch (e) { /* ignore */ }
    return out;
  }

  function loadWidths() {
    var out = newMap();
    try {
      var stored = localStorage.getItem(STORAGE_WIDTHS_KEY);
      if (!stored) return out;
      var parsed = JSON.parse(stored);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
      Object.keys(parsed).slice(0, 500).forEach(function (k) {
        var n = parsed[k];
        if (typeof n === "number" && isFinite(n)) {
          out[k] = Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(n)));
        }
      });
    } catch (e) { /* ignore */ }
    return out;
  }

  function persistSelectedSheet() {
    try {
      localStorage.setItem(STORAGE_SHEET_KEY, String(selectedSheetIndex));
      var cs = workbook[selectedSheetIndex];
      if (cs && typeof cs.name === "string") localStorage.setItem(STORAGE_SHEET_NAME_KEY, cs.name);
    } catch (e) { /* ignore */ }
  }

  function persistFilters() {
    try { localStorage.setItem(STORAGE_FILTERS_KEY, JSON.stringify(filters)); } catch (e) { /* ignore */ }
  }

  function persistWidths() {
    try { localStorage.setItem(STORAGE_WIDTHS_KEY, JSON.stringify(manualWidths)); } catch (e) { /* ignore */ }
  }

  // Daily backup reminder bookkeeping. Both dates are stored as plain
  // MM/DD/YYYY local-date strings (see todayLocalMMDDYYYY), so a simple
  // string comparison against "today" is enough to know whether the
  // reminder has already been handled today - no time-of-day/timezone
  // math needed.
  function loadLastExportDate() {
    try { return localStorage.getItem(STORAGE_LAST_EXPORT_DATE_KEY) || ""; } catch (e) { return ""; }
  }
  function saveLastExportDate(dateStr) {
    try { localStorage.setItem(STORAGE_LAST_EXPORT_DATE_KEY, dateStr); } catch (e) { /* ignore */ }
  }
  function loadLastPromptDismissDate() {
    try { return localStorage.getItem(STORAGE_LAST_PROMPT_DISMISS_KEY) || ""; } catch (e) { return ""; }
  }
  function saveLastPromptDismissDate(dateStr) {
    try { localStorage.setItem(STORAGE_LAST_PROMPT_DISMISS_KEY, dateStr); } catch (e) { /* ignore */ }
  }

  // If the browser refuses the write (storage full, private mode, storage
  // cleared by the OS) the user must know: otherwise they keep typing,
  // believing their data is saved, and lose it on the next launch.
  var storageWarned = false;
  function warnStorageFailure() {
    if (storageWarned) return;
    storageWarned = true;
    try {
      window.alert("Warning: your device storage is full or unavailable, so your latest changes could NOT be saved. Tap Export now to keep a backup copy, then free up space.");
    } catch (e) { /* ignore */ }
  }
  // The "Times" (Summary) sheet is always rebuilt from the Time page on load, so it is not
  // stored or exported: that roughly halves what every save has to write.
  function serializeWorkbook(pretty) {
    var out = [];
    for (var i = 0; i < workbook.length; i++) if (workbook[i].name !== "Summary") out.push(workbook[i]);
    return pretty ? JSON.stringify(out, null, 2) : JSON.stringify(out);
  }

  // Bumped on every save; lets the Spacetime sync know cheaply that nothing changed.
  var workbookVersion = 0;

  function writeWorkbookToStorage() {
    ensureSpaceColors(workbook);
    workbookVersion++;
    try {
      localStorage.setItem(STORAGE_DATA_KEY, serializeWorkbook(false));
      storageWarned = false;
      return true;
    } catch (e) {
      warnStorageFailure();
      return false;
    }
  }

  function saveWorkbook() {
    writeWorkbookToStorage();
    queueAutoBackupWrite();
  }

  /* ---------------------------------------------------------
     Filters helpers
     --------------------------------------------------------- */
  function getSheetFilters(sheetName) {
    if (!filters[sheetName]) filters[sheetName] = newMap();
    return filters[sheetName];
  }

  function getColFilter(sheetName, col) {
    var sf = getSheetFilters(sheetName);
    var cf = sf[col];
    if (!cf || typeof cf.text !== "string" || typeof cf.select !== "string") {
      cf = sf[col] = { text: "", select: "" };
    }
    return cf;
  }

  function clearSheetFilters(sheetName) {
    filters[sheetName] = newMap();
    persistFilters();
  }

  /* ---------------------------------------------------------
     Sanitization for editable input (typing / paste)
     --------------------------------------------------------- */
  function sanitizeTyped(value) {
    return sanitizeCell(value, MAX_CELL_LEN);
  }

  /* ---------------------------------------------------------
     Pill color helpers
     --------------------------------------------------------- */
  function priorityPillClass(raw) {
    var v = (raw || "").trim().toLowerCase();
    if (["1", "p1", "high", "urgent", "critical"].indexOf(v) !== -1) return "pill-red";
    if (["2", "p2", "medium", "med"].indexOf(v) !== -1) return "pill-amber";
    if (["3", "p3", "low"].indexOf(v) !== -1) return "pill-green";
    if (["4", "p4", "backlog", "optional"].indexOf(v) !== -1) return "pill-blue";
    if (v.length > 0) return "pill-purple";
    return null;
  }

  function statusClass(v) {
    if (v === "Complete") return "status-complete";
    if (v === "In-Progress") return "status-inprogress";
    if (v === "Not started") return "status-notstarted";
    if (v === "Hold") return "status-hold";
    return "status-empty";
  }

  /* ---------------------------------------------------------
     Column widths / min widths
     --------------------------------------------------------- */
  function minWidthForColumn(sheet, col) {
    if (col === "Timeframe/Meeting" || col === "Key milestones" || col === "Timeframes" || col === "Time" || col === "Happened") return 230;
    if (col === "Next Timeframes") return 190;
    if (sheet.name === "Summary" && col === "Date") return 100;
    if (col === "Date" || col === "Space" || col === "Demand") return 64;
    if (col === "Date/Day") return 110;
    if (col === "Timing") return 126;
    if (col === "Time Zero on" || col === "Life began" || col === "Life Ends") return 110;
    if (col === "Life span") return 80;
    return 70;
  }

  function pctWidthForColumn(sheet, col) {
    if (isTaskSheet(sheet)) {
      if (col === "Timeframe/Meeting") return 39;
      if (col === "Next Timeframes") return 26;
      if (col === "Date" || col === "Space" || col === "Demand") return 5;
      if (col === "Timing") return 10;
      if (col === "Time Zero on") return 7;
      return 9;
    }
    if (sheet.name === "Road Map - Pending") {
      if (col === "Key milestones") return 39;
      if (col === "Space") return 13;
      if (col === "Life began" || col === "Life Ends") return 12;
      if (col === "Life span") return 9;
      return 12;
    }
    if (sheet.name === "Week planning") {
      if (col === "Timeframes") return 55;
      return 22; // Date/Day
    }
    if (sheet.name === "Summary") {
      if (col === "Time") return 86;
      return 14; // Date
    }
    if (col === "Timeframe/Meeting" || col === "Notes" || col === "Next Timeframes") return 27;
    if (col === "Space") return 13;
    return 12;
  }

  function actionsPct(sheet) {
    return isTaskSheet(sheet) ? 14 : 10;
  }

  function widthKey(sheetName, col) {
    return sanitizeName(sheetName, 120) + "|" + sanitizeName(col, 120);
  }

  var ACTIONS_KEY_TOKEN = "__Actions__";

  /* ============================================================
     RENDERING
     ============================================================ */
  var navEl, pageTitleEl, colgroupEl, tableHeadEl, tableBodyEl, tableScrollerEl;
  var backupPromptEl, backupPromptExportBtn, backupPromptDismissBtn;

  function init() {
    navEl = document.getElementById("nav");
    pageTitleEl = document.getElementById("pageTitle");
    colgroupEl = document.getElementById("colgroup");
    tableHeadEl = document.getElementById("tableHead");
    tableBodyEl = document.getElementById("tableBody");
    tableScrollerEl = document.getElementById("tableScroller");
    backupPromptEl = document.getElementById("backupPrompt");
    backupPromptExportBtn = document.getElementById("backupPromptExportBtn");
    backupPromptDismissBtn = document.getElementById("backupPromptDismissBtn");

    // Ask the browser not to evict our data under storage pressure
    // (best effort; harmless if unsupported or declined).
    try {
      if (navigator.storage && typeof navigator.storage.persist === "function") {
        var persisted = navigator.storage.persist();
        if (persisted && typeof persisted.catch === "function") persisted.catch(function () { /* ignore */ });
      }
    } catch (e) { /* ignore */ }

    workbook = loadWorkbook();
    migrateSpacesOrderOnce();
    selectedSheetIndex = loadSelectedSheetIndex(workbook.length);
    var rememberedName = loadPreviouslySelectedSheetName();
    if (rememberedName) {
      var byName = workbook.findIndex(function (s) { return s.name === rememberedName; });
      if (byName !== -1) selectedSheetIndex = byName;
    }
    filters = loadFilters();
    manualWidths = loadWidths();
    loadedRaw = null; // free the parsed copy; the workbook was built from it

    // (The Times sheet was just built from the loaded Time rows by normalizeWorkbook.)
    autoAddToWeekPlanning();
    saveWorkbookSilently();
    persistSelectedSheet(); // also records the page by name (see loadPreviouslySelectedSheetName)

    // Re-check every time an edit is committed (a cell loses focus), so
    // a date entered before its Space/Time text - or the other way
    // round - still creates the TimesX7 row as soon as both exist.
    // (Several quick events share one timer, so the check runs once.)
    var weekSyncTimer = null;
    function scheduleWeekSync() {
      if (weekSyncTimer) return;
      weekSyncTimer = setTimeout(function () { weekSyncTimer = null; autoAddToWeekPlanning(); }, 150);
    }
    tableBodyEl.addEventListener("focusout", scheduleWeekSync);
    // A date picked in a calendar box fires "change" (iOS may never blur it).
    tableBodyEl.addEventListener("change", scheduleWeekSync);
    window.addEventListener("pageshow", function () { autoAddToWeekPlanning(); });
    // Safety net: iOS keeps a date box focused after "Done", so no blur
    // may ever fire. Check every few seconds, but never while the user
    // is mid-edit in a date box or text cell (avoids adding half-typed
    // text or the calendar's pre-selected "today").
    setInterval(function () {
      if (document.hidden) return;
      var a = document.activeElement;
      if (a && a.closest && a.closest("#tableBody") && (a.type === "date" || a.isContentEditable)) return;
      autoAddToWeekPlanning();
    }, 10000);

    // Re-check whenever the app comes back to the foreground, so a new
    // day (or a date entered earlier) is picked up without a reload.
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") autoAddToWeekPlanning();
    });

    document.getElementById("btnNoSpace").addEventListener("click", openNoSpacePage);
    document.getElementById("btnRefreshWeek").addEventListener("click", handleRefreshWeek);
    document.getElementById("btnAddRowFloating").addEventListener("click", handleAddRow);
    document.getElementById("btnExportJson").addEventListener("click", handleExportJson);
    document.getElementById("btnImportJson").addEventListener("click", function () {
      document.getElementById("fileImport").click();
    });
    document.getElementById("fileImport").addEventListener("change", handleImportFileChosen);
    document.getElementById("btnOrder").addEventListener("click", toggleOrderMode);
    document.getElementById("btnResetSheet").addEventListener("click", handleResetSheet);
    document.getElementById("btnAutoBackup").addEventListener("click", handleAutoBackupButton);
    document.getElementById("taskPrevBtn").addEventListener("click", function () { stepTask(-1, true); });
    document.getElementById("taskNextBtn").addEventListener("click", function () { stepTask(1, true); });
    if (backupPromptExportBtn) backupPromptExportBtn.addEventListener("click", handleBackupPromptExport);
    if (backupPromptDismissBtn) backupPromptDismissBtn.addEventListener("click", handleBackupPromptDismiss);

    // The keyboard or the address bar also fire "resize" on phones; rebuilding
    // the table then is slow and drops what is being typed, so only rebuild
    // when the layout really switches between phone and wide.
    var resizeDebounceTimer = null;
    var lastPhoneLayout = isMobileWidth();
    window.addEventListener("resize", function () {
      if (resizeDebounceTimer) clearTimeout(resizeDebounceTimer);
      resizeDebounceTimer = setTimeout(function () {
        var nowPhone = isMobileWidth();
        if (nowPhone === lastPhoneLayout) {
          // Same layout (e.g. the date picker or keyboard closed): only re-measure the day pages.
          if (isDaySheet(currentSheet())) finishDayView();
          return;
        }
        lastPhoneLayout = nowPhone;
        renderTable();
      }, 150);
    });

    resetDayView();
    // The header is fixed, so the content below it starts at the header's real height. It is
    // measured now and again after the page bar is drawn, after the first paint and after the
    // fonts/logo have loaded (the page bar was still empty at the very first measurement).
    syncHeaderHeight();
    window.addEventListener("resize", syncHeaderHeight);
    window.addEventListener("orientationchange", syncHeaderHeight);
    window.addEventListener("load", syncHeaderHeight);
    window.addEventListener("pageshow", syncHeaderHeight);
    if (typeof ResizeObserver === "function") {
      var headerWatcher = new ResizeObserver(syncHeaderHeight);
      headerWatcher.observe(document.querySelector(".site-header"));
    }
    if (window.requestAnimationFrame) window.requestAnimationFrame(syncHeaderHeight);
    setTimeout(syncHeaderHeight, 200);
    setTimeout(syncHeaderHeight, 800);
    // iPhone: after the keyboard closes the page can stay shifted or stretched. Put it back.
    function resetPagePosition() {
      var ae = document.activeElement;
      if (ae && (ae.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName))) return; // still typing
      scrollPageToTop();
    }
    document.addEventListener("focusout", function () { setTimeout(resetPagePosition, 120); });
    if (window.visualViewport) window.visualViewport.addEventListener("resize", function () { setTimeout(resetPagePosition, 60); });
    if (currentSheet() && currentSheet().name === "Road Map - Pending") sortRoadMapByLifeEnds();
    renderAll();
    initAutoBackupOnStartup();
    initSwipeNavigation();
    maybeShowBackupPrompt();
  }

  function saveWorkbookSilently() {
    writeWorkbookToStorage();
  }

  /* ---------------------------------------------------------
     Auto-add upcoming dates to TimesX7 (Week planning)
     ---------------------------------------------------------
     - Spaces page rows are NOT shown on TimesX7 (only Times rows are).
     - Times page: a row whose "Time Zero on" date falls today..+7
       days gets a TimesX7 row: Defined time on = that date, Times =
       the row's Time text (falls back to the Space if Time is blank).
     - Times page, Demand = 99: the row repeats on every day (from "time on"
       if that is a future date, else from today) with no end date - "Time Zero
       on" is ignored - until the task is completed.
     Each (source, date, text) is added only once - remembered in
     localStorage - so a row you delete from TimesX7 stays deleted. */
  function loadWeekAutoAdded() {
    var out = Object.create(null);
    try {
      var arr = JSON.parse(localStorage.getItem(STORAGE_WEEK_AUTOADD_KEY) || "[]");
      // Untrusted: only well-formed keys, at most the newest 3000, each of bounded length.
      if (Array.isArray(arr)) arr.slice(-3000).forEach(function (k) {
        if (typeof k === "string" && k.length <= MAX_CELL_LEN + 40 && /^T\|\d{2}\/\d{2}\/\d{4}\|/.test(k)) out[k] = true;
      });
    } catch (e) { /* ignore */ }
    return out;
  }
  function saveWeekAutoAdded(map) {
    var keys = Object.keys(map);
    if (keys.length > 3000) keys = keys.slice(keys.length - 3000);
    try { localStorage.setItem(STORAGE_WEEK_AUTOADD_KEY, JSON.stringify(keys)); } catch (e) { /* ignore */ }
  }
  function clearWeekAutoAdded() {
    try { localStorage.removeItem(STORAGE_WEEK_AUTOADD_KEY); } catch (e) { /* ignore */ }
  }


  /* ---------------------------------------------------------
     Times <-> TimesX7 link and Life Ends limit
     --------------------------------------------------------- */
  function dailySheet() { return workbook.find(function (s) { return s.name === "Daily planning - All tasks"; }); }

  // The text TimesX7 shows for a Times row: "Space || Time".
  function timesRowWeekText(r) {
    var timeText = String(r["Timeframe/Meeting"] || "").trim();
    var spaceText = String(r.Space || "").trim();
    return (spaceText && timeText) ? (spaceText + " || " + timeText) : (timeText || spaceText);
  }

  function dateOnlyOf(v) {
    var m = /\d{2}\/\d{2}\/\d{4}/.exec(String(v || ""));
    return m ? m[0] : "";
  }

  // Finds the Times row a TimesX7 row came from (matched by its text and
  // date, since rows carry no id). Returns { row, recurring } or null.
  // recurring = Demand 99 (repeats daily; one Times row, many TimesX7 rows).
  function findWeekSource(weekRow) {
    var daily = dailySheet();
    if (!daily || !Array.isArray(daily.rows) || !weekRow) return null;
    var text = String(weekRow["Timeframes"] || "").trim();
    var date = dateOnlyOf(weekRow["Date/Day"]);
    if (!text || !date) return null;
    var ms = dateToUtcMs(date);
    var recurringHit = null;
    for (var i = 0; i < daily.rows.length; i++) {
      var r = daily.rows[i];
      if (!r) continue;
      var matches = timesRowWeekText(r) === text || String(r["Timeframe/Meeting"] || "").trim() === text;
      if (!matches) continue;
      if (String(r.Demand || "").trim() === "99") {
        // A repeating task has no end date ("Time Zero on" is not looked at); it covers
        // every day from its "time on" date (or from today when that is blank).
        var start = dateToUtcMs(r["Date"]);
        if (ms !== null && (start === null || ms >= start) && !recurringHit) recurringHit = { row: r, recurring: true };
      } else if (r["Time Zero on"] === date) {
        return { row: r, recurring: false };
      }
    }
    return recurringHit;
  }

  // Best-effort lookup used only for opening a task: the first Time row whose Space + text
  // equal the Spacetime row's text. (Never used for deleting or changing anything.)
  function findDailyIndexByText(weekRow, daily) {
    var text = String((weekRow && weekRow["Timeframes"]) || "").trim();
    if (!text || !daily || !Array.isArray(daily.rows)) return -1;
    for (var i = 0; i < daily.rows.length; i++) {
      var r = daily.rows[i];
      if (r && (timesRowWeekText(r) === text || String(r["Timeframe/Meeting"] || "").trim() === text)) return i;
    }
    return -1;
  }

  // The "Life Ends" of a Space on the Spaces page, or null (no Space,
  // no matching Spaces row, or no valid date = no limit).
  function lifeEndFor(spaceName) {
    var name = String(spaceName || "").trim();
    if (!name) return null;
    var road = workbook.find(function (s) { return s.name === "Road Map - Pending"; });
    if (!road || !Array.isArray(road.rows)) return null;
    for (var i = 0; i < road.rows.length; i++) {
      var r = road.rows[i];
      if (r && String(r.Space || "").trim() === name) {
        var ms = dateToUtcMs(r["Life Ends"]);
        if (ms !== null) return { ms: ms, str: r["Life Ends"] };
      }
    }
    return null;
  }

  function mmddyyyyToIsoStr(v) {
    var m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(v || "");
    return m ? (m[3] + "-" + m[1] + "-" + m[2]) : "";
  }

  // The Space a TimesX7 row belongs to: from its Times source row, else
  // the text before " || ".
  function weekRowSpace(weekRow) {
    var src = findWeekSource(weekRow);
    if (src) return String(src.row.Space || "").trim();
    var t = String(weekRow["Timeframes"] || "");
    var i = t.indexOf(" || ");
    return i === -1 ? "" : t.slice(0, i).trim();
  }

  function warnPastLifeEnd(spaceName, lim) {
    window.alert("The date can't be later than the Life Ends date of \"" + String(spaceName).trim() + "\" on Spaces (" + lim.str + ").");
  }

  var lastWeekSyncSig = "";

  function autoAddToWeekPlanning(includeOverdue) {
    includeOverdue = includeOverdue === true; // only the Refresh button passes true
    if (!Array.isArray(workbook)) return 0;
    var week = workbook.find(function (s) { return s.name === "Week planning"; });
    var road = workbook.find(function (s) { return s.name === "Road Map - Pending"; });
    var daily = workbook.find(function (s) { return s.name === "Daily planning - All tasks"; });
    if (!week || !Array.isArray(week.rows)) return 0;

    var now = new Date();
    var todayMs = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    // Cheap change check: the sync only depends on the saved data and on today's date.
    // Same data version and same day as last time -> nothing to do (Refresh always runs it in full).
    if (!includeOverdue) {
      var sig = todayMs + "#" + workbookVersion;
      if (sig === lastWeekSyncSig) return 0;
      lastWeekSyncSig = sig;
    } else {
      lastWeekSyncSig = "";
    }
    // Completed days of daily tasks: skip them; forget the ones already in the past.
    var doneSet = newMap();
    if (Array.isArray(week.done)) {
      var keepDone = week.done.filter(function (k) {
        var dm = /^T\|(\d{2}\/\d{2}\/\d{4})\|/.exec(k);
        var dms = dm ? dateToUtcMs(dm[1]) : null;
        return dms !== null && dms >= todayMs;
      });
      if (keepDone.length !== week.done.length) {
        if (keepDone.length) week.done = keepDone; else delete week.done;
        saveWorkbook();
      }
      keepDone.forEach(function (k) { doneSet[k] = true; });
    }
    var synced = loadWeekAutoAdded();
    var added = 0, changedKeys = false, moved = 0, staleRemoved = 0;

    // Roll-over: a task that is not Demand 99 and is still on Times with a
    // date before today was not completed, so it moves to today - its
    // "Time Zero on" becomes today's date and its TimesX7 row (with its
    // time) moves to today's tile, every day, until it is completed. Demand 99
    // tasks (they repeat on their own) and Complete tasks are left alone.
    if (daily && Array.isArray(daily.rows)) {
      var todayStrNow = formatLocalMMDDYYYY(now);
      var todayDateDay = formatDateDay(new Date(now.getFullYear(), now.getMonth(), now.getDate()));
      daily.rows.forEach(function (r) {
        if (!r || String(r.Demand || "").trim() === "99" || String(r.Timing || "").trim() === "Complete") return;
        var oldKey = dayKeyOf(r["Time Zero on"]);
        var oldMs = oldKey ? dateToUtcMs(oldKey) : null;
        if (oldMs === null || oldMs >= todayMs) return;
        var tText = String(r["Timeframe/Meeting"] || "").trim();
        var sText = String(r.Space || "").trim();
        var mText = sanitizeCell((sText && tText) ? (sText + " || " + tText) : (tText || sText), MAX_CELL_LEN).trim();
        if (!mText) return;
        // (A task is carried to today even when its Space's Life Ends has passed: a past-due
        // task must keep showing until it is completed.)
        var op = oldKey.split("/");
        var oldDateDay = formatDateDay(new Date(Number(op[2]), Number(op[0]) - 1, Number(op[1])));
        function weekRowFor(dd) {
          return week.rows.find(function (w) { return w && w["Date/Day"] === dd && String(w["Timeframes"] || "").trim() === mText; });
        }
        var oldWeekRow = weekRowFor(oldDateDay);
        var todayWeekRow = weekRowFor(todayDateDay);
        r["Time Zero on"] = todayStrNow;
        if (oldWeekRow) {
          if (todayWeekRow) week.rows.splice(week.rows.indexOf(oldWeekRow), 1);
          else oldWeekRow["Date/Day"] = todayDateDay;
        }
        moved++;
      });
    }
    var liveKeys = Object.create(null); // keys the source rows currently produce
    var newRows = [];                   // rows this run adds (they may inherit a time, see below)

    function consider(tag, dateStr, text, legacyText, recurring) {
      var ms = dateToUtcMs(dateStr);
      if (ms === null) return;
      var diff = Math.round((ms - todayMs) / 86400000);
      if (diff > 7 || (diff < 0 && !includeOverdue)) return;
      text = sanitizeCell(text, MAX_CELL_LEN).trim();
      legacyText = legacyText ? sanitizeCell(legacyText, MAX_CELL_LEN).trim() : "";
      if (!text) return;
      var key = tag + "|" + dateStr + "|" + text;
      liveKeys[key] = true;
      if (hasOwn(doneSet, key)) return;
      if (synced[key]) return;
      var parts = dateStr.split("/");
      var dateDay = formatDateDay(new Date(Number(parts[2]), Number(parts[0]) - 1, Number(parts[1])));
      var exists = wIndex.has(wKey(dateDay, text));
      if (!exists && legacyText && legacyText !== text) {
        // A row added earlier by this same sync, before it started
        // showing "Space || Time": upgrade it in place instead of adding
        // a duplicate beside it.
        var legacyRow = wIndex.get(wKey(dateDay, legacyText));
        if (legacyRow) {
          legacyRow["Timeframes"] = text; added++; exists = true;
          if (!wIndex.has(wKey(dateDay, text))) wIndex.set(wKey(dateDay, text), legacyRow);
        }
      }
      if (!exists) {
        if (week.rows.length >= MAX_ROWS) return;
        var newWeekRow = { "Date/Day": dateDay, "Timeframes": text };
        if (recurring) {
          var sibling = timeByText.get(text);
          if (sibling) newWeekRow["Time at"] = sibling["Time at"];
        }
        week.rows.push(newWeekRow);
        wIndex.set(wKey(dateDay, text), newWeekRow);
        newRows.push(newWeekRow);
        added++;
      }
      synced[key] = true;
      changedKeys = true;
    }

    // Tasks with no "Time Zero on" date are not part of TimesX7 at all: they
    // are never added or moved, and a TimesX7 row left behind from when the
    // task still had a date is removed (unless another Times task with the
    // same text does have a date).
    if (daily && Array.isArray(daily.rows)) {
      var datedTexts = newMap(), undatedTexts = newMap();
      daily.rows.forEach(function (r) {
        if (!r) return;
        var tt = String(r["Timeframe/Meeting"] || "").trim();
        var st = String(r.Space || "").trim();
        var full = sanitizeCell((st && tt) ? (st + " || " + tt) : (tt || st), MAX_CELL_LEN).trim();
        if (!full) return;
        // A repeating (Demand 99) task never needs a date; every other task does.
        var isRepeating = String(r.Demand || "").trim() === "99";
        var target = (isRepeating || dayKeyOf(r["Time Zero on"]) !== "") ? datedTexts : undatedTexts;
        target[full] = true;
        if (tt) target[tt] = true;
      });
      var beforeCount = week.rows.length;
      week.rows = week.rows.filter(function (w) {
        var t = String((w && w["Timeframes"]) || "").trim();
        return !(hasOwn(undatedTexts, t) && !hasOwn(datedTexts, t));
      });
      staleRemoved = beforeCount - week.rows.length;
    }

    // Lookup tables for the Spacetime rows (day + text -> first row; text -> first row that
    // has a time), so each task is checked in O(1) instead of by scanning every row.
    var wKey = function (dd, tx) { return dd + "\u0001" + tx; };
    var wIndex = new Map(), timeByText = new Map();
    week.rows.forEach(function (r) {
      if (!r) return;
      var rt = String(r["Timeframes"] || "").trim();
      var k = wKey(r["Date/Day"], rt);
      if (!wIndex.has(k)) wIndex.set(k, r);
      if (r["Time at"] && !timeByText.has(rt)) timeByText.set(rt, r);
    });

    // TimesX7 is built from the Times page only (Spaces rows are no
    // longer copied here).
    if (daily && Array.isArray(daily.rows)) {
      daily.rows.forEach(function (r) {
        if (!r) return;
        // TimesX7 shows where each time came from: "Space || Time".
        // With only one of the two filled in, that one is used alone.
        var timeText = String(r["Timeframe/Meeting"] || "").trim();
        var spaceText = String(r.Space || "").trim();
        var text = (spaceText && timeText) ? (spaceText + " || " + timeText) : (timeText || spaceText);
        if (String(r.Demand || "").trim() === "99") {
          // Demand 99 = a repeating task: it is added for every day, again and
          // again, until you complete it. "Time Zero on" is NOT looked at (no end
          // date). If "time on" (Date) is a future date it starts then, otherwise
          // today. Only today and the coming days inside the sync window are
          // added - past days of a daily task are not "overdue" items.
          var startMs = dateToUtcMs(r["Date"]);
          var from = (startMs === null) ? todayMs : Math.max(startMs, todayMs);
          var to = todayMs + 7 * 86400000;
          for (var ms = from; ms <= to; ms += 86400000) {
            var d = new Date(ms);                      // UTC midnight; read back in UTC
            var dayStr = String(d.getUTCMonth() + 1).padStart(2, "0") + "/" +
              String(d.getUTCDate()).padStart(2, "0") + "/" + d.getUTCFullYear();
            consider("T", dayStr, text, timeText, true);
          }
          return;
        }
        consider("T", r["Time Zero on"], text, timeText);
      });
    }
    // Forget keys whose source row no longer has that date/text (date
    // changed, cleared, or row removed). Otherwise a date you tried once
    // - e.g. picked, then changed, then picked again - would never be
    // added again. A key for a row that still exists stays remembered, so
    // a TimesX7 row you delete does not come back.
    // The TimesX7 row this sync added for such a key goes too (otherwise an edited
    // task would show twice - old and new - until Refresh); its typed time moves to
    // the task's new row.
    var dropped = []; // { text, time } of removed rows that had a typed time
    var dropIndex = null; // built only when a remembered key really has to be dropped
    Object.keys(synced).forEach(function (k) {
      if (!liveKeys[k]) {
        var km = /^T\|(\d{2}\/\d{2}\/\d{4})\|([\s\S]*)$/.exec(k);
        if (km) {
          var kp = km[1].split("/");
          var kDateDay = formatDateDay(new Date(Number(kp[2]), Number(kp[0]) - 1, Number(kp[1])));
          if (!dropIndex) {
            dropIndex = new Map();
            week.rows.forEach(function (r) {
              if (!r) return;
              var dk = wKey(r["Date/Day"], String(r["Timeframes"] || "").trim());
              if (!dropIndex.has(dk)) dropIndex.set(dk, r);
            });
          }
          var hitRow = dropIndex.get(wKey(kDateDay, km[2]));
          var at = hitRow ? week.rows.indexOf(hitRow) : -1;
          if (at !== -1) {
            dropIndex.delete(wKey(kDateDay, km[2]));
            if (week.rows[at]["Time at"]) dropped.push({ text: km[2], time: week.rows[at]["Time at"] });
            week.rows.splice(at, 1);
            staleRemoved++;
          }
        }
        delete synced[k];
        changedKeys = true;
      }
    });
    // Give the time to the task's new row: same text (its date changed), else the same
    // task name under another Space, else - one removed, one added - the edited task.
    function taskPart(t) { var i = t.indexOf(" || "); return i === -1 ? t : t.slice(i + 4); }
    function giveTime(match) {
      dropped = dropped.filter(function (d) {
        var target = newRows.find(function (r) { return !r["Time at"] && match(d, String(r["Timeframes"] || "").trim()); });
        if (!target) return true;
        target["Time at"] = d.time;
        return false;
      });
    }
    if (dropped.length) {
      giveTime(function (d, t) { return d.text === t; });
      giveTime(function (d, t) { return taskPart(d.text) === taskPart(t); });
      var free = newRows.filter(function (r) { return !r["Time at"]; });
      if (dropped.length === 1 && free.length === 1) free[0]["Time at"] = dropped[0].time;
    }
    if (changedKeys) saveWeekAutoAdded(synced);
    if (added > 0 || moved > 0 || staleRemoved > 0) {
      if (moved > 0) refreshSummarySheet(workbook);
      saveWorkbook();
      var cur = currentSheet();
      var ae = document.activeElement;
      var typing = ae && tableBodyEl.contains(ae) && (ae.isContentEditable || ae.tagName === "INPUT");
      if (cur && !typing && (cur.name === "Week planning" || (moved > 0 && (cur.name === "Daily planning - All tasks" || cur.name === "Summary")))) renderAll();
    }
    return added;
  }

  // Spaces page: every visit lists the Spaces by "Life Ends", earliest first
  // (then "Life began"; Spaces without dates last). Rows that tie keep their order.
  function sortRoadMapByLifeEnds() {
    var road = workbook.find(function (sh) { return sh.name === "Road Map - Pending"; });
    if (!road || !Array.isArray(road.rows) || road.rows.length < 2) return;
    var keyed = road.rows.map(function (r, i) {
      return { r: r, i: i, e: dateToUtcMs(r && r["Life Ends"]), b: dateToUtcMs(r && r["Life began"]) };
    });
    function cmp(x, y) { // nulls last
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return x - y;
    }
    keyed.sort(function (a, b) { return cmp(a.e, b.e) || cmp(a.b, b.b) || (a.i - b.i); });
    var changed = keyed.some(function (k, pos) { return k.i !== pos; });
    if (!changed) return;
    road.rows = keyed.map(function (k) { return k.r; });
    saveWorkbookSilently();
  }

  // Only touches the page when it really is shifted (the page itself is not meant to scroll).
  function scrollPageToTop() {
    if ((window.pageYOffset || 0) !== 0 || (window.pageXOffset || 0) !== 0) window.scrollTo(0, 0);
    var se = document.scrollingElement;
    if (se && (se.scrollTop !== 0 || se.scrollLeft !== 0)) { se.scrollTop = 0; se.scrollLeft = 0; }
  }

  // Scroll ONLY the table card (and the page bar sideways). Element.scrollIntoView also scrolls
  // the page itself, which pushed the NoSpace/Export/Import row up under the fixed header.
  function centerInTableScroller(el) {
    if (!el || !tableScrollerEl) return;
    var sc = tableScrollerEl;
    var delta = (el.getBoundingClientRect().top + el.offsetHeight / 2) - (sc.getBoundingClientRect().top + sc.clientHeight / 2);
    sc.scrollTop = Math.max(0, sc.scrollTop + delta);
    scrollPageToTop();
  }
  function centerActiveNavButton() {
    var b = document.querySelector(".nav-btn.active");
    if (b && navEl && navEl.scrollWidth > navEl.clientWidth) {
      navEl.scrollLeft = Math.max(0, b.offsetLeft - (navEl.clientWidth - b.offsetWidth) / 2);
    }
    scrollPageToTop();
  }

  function goToSheetIndex(idx) {
    if (idx < 0 || idx >= workbook.length || idx === selectedSheetIndex) return;
    autoAddToWeekPlanning();
    selectedSheetIndex = idx;
    persistSelectedSheet();
    if (isDaySheet(workbook[idx])) resetDayView();
    scrollPageToTop(); // a new page always starts at its normal size and position
    if (workbook[idx].name === "Road Map - Pending") sortRoadMapByLifeEnds();
    if (workbook[idx].name === "Summary") {
      refreshSummarySheet(workbook);
      saveWorkbookSilently();
    }
    renderAll();
    centerActiveNavButton();
  }

  // Swipe left/right anywhere in the main content area steps to the
  // next/previous row, but only while the current page is in single-task
  // swipe mode (see isSingleTaskSwipeMode) - i.e. only at phone width,
  // on every page. Switching PAGES is still done by tapping a nav pill.
  // A swipe that starts on an editable cell, an input/select, a button,
  // or a column-resize handle is ignored, so it never fights with text
  // selection, typing, or dragging a control.
  function isInteractiveSwipeTarget(el) {
    if (!el || !el.closest) return false;
    return !!el.closest('.cell-editable, input, select, button, .resize-handle, a');
  }

  function initSwipeNavigation() {
    var contentEl = document.querySelector(".content");
    if (!contentEl) return;
    var startX = 0, startY = 0, tracking = false;

    contentEl.addEventListener("touchstart", function (e) {
      if (e.touches.length !== 1) { tracking = false; return; }
      if (!isSingleTaskSwipeMode(currentSheet())) { tracking = false; return; }
      if (isInteractiveSwipeTarget(e.target)) { tracking = false; return; }
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      tracking = true;
    }, { passive: true });

    contentEl.addEventListener("touchend", function (e) {
      if (!tracking) return;
      tracking = false;
      var touch = e.changedTouches[0];
      if (!touch) return;
      var dx = touch.clientX - startX;
      var dy = touch.clientY - startY;
      var SWIPE_MIN_DISTANCE = 60;
      if (Math.abs(dx) < SWIPE_MIN_DISTANCE) return;
      if (Math.abs(dx) < Math.abs(dy) * 1.5) return; // mostly a vertical scroll gesture
      if (dx < 0) {
        stepTask(1);
      } else {
        stepTask(-1);
      }
    }, { passive: true });

    contentEl.addEventListener("touchcancel", function () {
      tracking = false;
    }, { passive: true });
  }

  function renderAll() {
    renderNav();
    renderTable();
  }

  // The page bar: Spaces, Times (Summary), Time (Daily), Spacetime (Week), +Stars - in that
  // order. (The NoSpace page is opened from the "NoSpace" button in the buttons row instead.)
  var NAV_ORDER = ["Road Map - Pending", "Summary", "Daily planning - All tasks", "Week planning", "Quick list"];

  function renderNav() {
    // Any extra page from an old backup goes after NoSpace so it stays reachable.
    var names = NAV_ORDER.concat(workbook.map(function (sh) { return sh.name; }).filter(function (n) {
      return NAV_ORDER.indexOf(n) === -1 && n !== "Completed tasks";
    })).filter(function (name) {
      return workbook.some(function (sh) { return sh.name === name; });
    });
    var signature = names.join("\u0001");
    if (navEl._sig !== signature) {
      // The set of pages changed (first draw, import): build the buttons.
      var frag = document.createDocumentFragment();
      names.forEach(function (name) {
        var idx = workbook.findIndex(function (sh) { return sh.name === name; });
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "nav-btn";
        btn._sheetName = name;
        var navLabel = workbook[idx].name === "Quick list" ? "+Stars" : shortSheetName(workbook[idx]);
        btn.textContent = navLabel;
        btn.title = navLabel;
        btn.addEventListener("click", function () {
          goToSheetIndex(workbook.findIndex(function (sh) { return sh.name === btn._sheetName; }));
        });
        frag.appendChild(btn);
      });
      navEl.replaceChildren(frag);
      navEl._sig = signature;
    }
    // Every other draw only moves the highlight.
    var current = workbook[selectedSheetIndex];
    var btns = navEl.children;
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle("active", !!current && btns[i]._sheetName === current.name);
    }
    syncHeaderHeight(); // the page bar can change the header's height (a guarded, single measurement)
  }

  // Measures the fixed header and tells the CSS (--header-h) where the content starts.
  function syncHeaderHeight() {
    var hd = document.querySelector(".site-header");
    if (!hd) return;
    var px = Math.max(hd.offsetHeight || 0, Math.ceil(hd.getBoundingClientRect().height || 0));
    if (px > 0 && document.documentElement.style.getPropertyValue("--header-h") !== px + "px") {
      document.documentElement.style.setProperty("--header-h", px + "px");
    }
  }

  // "NoSpace": opens the NoSpace (completed tasks) page; the button sits first in the buttons row.
  function openNoSpacePage() {
    var idx = workbook.findIndex(function (sh) { return sh.name === "Completed tasks"; });
    if (idx !== -1) goToSheetIndex(idx);
  }

  function renderTable() {
    ensureSpaceColors(workbook);
    var sheet = currentSheet();
    pageTitleEl.textContent = shortSheetName(sheet);

    // Spacetime only: show the Refresh button. "NoSpace" is highlighted on the NoSpace page.
    var isWeek = sheet.name === "Week planning";
    // TimesX7 is a fixed-width page: no sideways scrolling or dragging.
    if (tableScrollerEl) tableScrollerEl.classList.toggle("no-hscroll", isWeek);
    // +Stars shows its own group lines instead of column headings.
    var isStars = sheet.name === "Quick list";
    if (tableScrollerEl) tableScrollerEl.classList.toggle("stars-page", isStars);
    var addBtnEl = document.getElementById("btnAddRowFloating");
    if (addBtnEl) {
      // Times (Summary) and Spacetime (Week planning) are built automatically: no add button there.
      addBtnEl.hidden = (sheet.name === "Summary" || sheet.name === "Week planning");
      var isTime = sheet.name === "Daily planning - All tasks";
      var addLabel = isStars ? "+ Add Star" : (isTime ? "+ Add Time" : "+ Add Space");
      if (addBtnEl.textContent !== addLabel) addBtnEl.textContent = addLabel;
      addBtnEl.title = isStars ? "Add a new Star group (add its planets with the + Add planet line inside the group)" : (isTime ? "Add Time" : "Add Space");
    }
    var refreshBtnEl = document.getElementById("btnRefreshWeek");
    if (refreshBtnEl) refreshBtnEl.hidden = !isWeek;
    var noSpaceBtnEl = document.getElementById("btnNoSpace");
    if (noSpaceBtnEl) noSpaceBtnEl.classList.toggle("btn-primary", sheet.name === "Completed tasks");

    // colgroup
    colgroupEl.replaceChildren();
    sheet.columns.forEach(function (col) {
      var c = document.createElement("col");
      var pct = pctWidthForColumn(sheet, col);
      var savedW = manualWidths[widthKey(sheet.name, col)];
      if (savedW) {
        c.style.width = savedW + "px";
      } else if (sheet.name === "Week planning") {
        // Date / time column is only as wide as it needs; the Times column
        // gets no width so the fixed-layout table gives it all the rest.
        if (col === "Date/Day") c.style.width = "112px"; // only a time + the radio
      } else {
        c.style.width = pct + "%";
      }
      colgroupEl.appendChild(c);
    });
    var actionsCol = document.createElement("col");
    if (hasActionsColumn(sheet)) {
      var savedActionsW = manualWidths[widthKey(sheet.name, ACTIONS_KEY_TOKEN)];
      if (savedActionsW) {
        actionsCol.style.width = savedActionsW + "px";
      } else {
        actionsCol.style.width = actionsPct(sheet) + "%";
      }
      colgroupEl.appendChild(actionsCol);
    }

    renderTableHead(sheet);
    renderTableBody(sheet);
    applyManualWidths(sheet);
    attachResizeHandles(sheet);
  }

  // Some columns keep their underlying key the same across sheets (so
  // moving/copying rows between them, e.g. Daily planning -> Completed,
  // still lines fields up correctly) but should read differently to the
  // user depending on which page they're on. Right now this is just
  // "Date" on the 24hr (Daily planning) page reading as "time on".
  function displayColumnLabel(sheet, col) {
    if ((sheet.name === "Daily planning - All tasks" || sheet.name === "Completed tasks") && col === "Date") return "time on";
    if ((sheet.name === "Daily planning - All tasks" || sheet.name === "Completed tasks") && col === "Timeframe/Meeting") return "Time";
    if ((sheet.name === "Daily planning - All tasks" || sheet.name === "Completed tasks") && col === "Next Timeframes") return "Next in Time";
    if (sheet.name === "Road Map - Pending" && col === "Key milestones") return "Time";
    if (sheet.name === "Week planning" && col === "Timeframes") return "Time";
    if (sheet.name === "Week planning" && col === "Date/Day") return "Time at";
    if (sheet.name === "Summary" && col === "Date") return "Defined time on";
    if (sheet.name === "Summary" && col === "Time") return "Times";
    if (sheet.name === "Quick list" && col === "Small Times") return "Small Stars";
    if (sheet.name === "Quick list" && col === "Star") return "Star";
    return col;
  }

  function renderTableHead(sheet) {
    tableHeadEl.replaceChildren();

    // header row
    var headRow = document.createElement("tr");
    sheet.columns.forEach(function (col) {
      var th = document.createElement("th");
      th.dataset.col = col;
      th.style.minWidth = minWidthForColumn(sheet, col) + "px";
      var label = document.createElement("span");
      var sort = sortState[sheet.name];
      var arrow = "";
      if (sort && sort.col === col) arrow = sort.dir === "asc" ? " \u25B2" : " \u25BC";
      label.textContent = displayColumnLabel(sheet, col) + arrow;
      th.appendChild(label);
      th.addEventListener("click", function (e) {
        handleSortClick(sheet, col);
      });
      var handle = document.createElement("span");
      handle.className = "resize-handle";
      handle.title = "Drag to resize column";
      handle.dataset.col = col;
      th.appendChild(handle);
      headRow.appendChild(th);
    });
    var thActions = document.createElement("th");
    if (hasActionsColumn(sheet)) {
      thActions.className = "col-actions";
      thActions.textContent = "Transforms";
      thActions.style.minWidth = "190px";
      var handleActions = document.createElement("span");
      handleActions.className = "resize-handle";
      handleActions.title = "Drag to resize column";
      handleActions.dataset.col = ACTIONS_KEY_TOKEN;
      thActions.appendChild(handleActions);
      headRow.appendChild(thActions);
    }
    tableHeadEl.appendChild(headRow);

    // filter row
    var filterRow = document.createElement("tr");
    filterRow.className = "filter-row";
    sheet.columns.forEach(function (col) {
      var th = document.createElement("th");
      var cf = getColFilter(sheet.name, col);

      var search = document.createElement("input");
      search.type = "text";
      search.className = "filter-search";
      search.placeholder = "Search " + displayColumnLabel(sheet, col);
      search.maxLength = 200;
      search.value = cf.text;
      search.addEventListener("click", function (e) { e.stopPropagation(); });
      var searchTimer = null;
      search.addEventListener("input", function () {
        cf.text = search.value;
        var run = function () { searchTimer = null; persistFilters(); renderTableBody(sheet); };
        if (searchTimer) clearTimeout(searchTimer);
        // Long pages: wait for a short pause in typing instead of redrawing on every key.
        if (sheet.rows.length > 200) searchTimer = setTimeout(run, 140); else run();
      });
      th.appendChild(search);

      var select = document.createElement("select");
      select.className = "filter-select";
      var optionsFilled = false;
      // The list of distinct values is built when the dropdown is first used (or at once
      // on short pages); building thousands of <option>s for every column on every
      // redraw was slow.
      function fillOptions() {
        optionsFilled = true;
        var keep = cf.select || "";
        var frag = document.createDocumentFragment();
        var optAll = document.createElement("option");
        optAll.value = "";
        optAll.textContent = "All values";
        frag.appendChild(optAll);
        var optBlank = document.createElement("option");
        optBlank.value = "\u0000__BLANK__";
        optBlank.textContent = "(Blank)";
        frag.appendChild(optBlank);
        var isWeekDate = (sheet.name === "Week planning" && col === "Date/Day");
        getUniqueValues(sheet, col).forEach(function (v) {
          var opt = document.createElement("option");
          opt.value = v;
          opt.textContent = isWeekDate ? weekDateOnly(v) : v;
          frag.appendChild(opt);
        });
        select.replaceChildren(frag);
        select.value = keep;
      }
      var lazyOptions = sheet.rows.length > 150;
      if (lazyOptions) {
        // Only the entries needed to show the current choice; the rest on first use.
        var o1 = document.createElement("option"); o1.value = ""; o1.textContent = "All values"; select.appendChild(o1);
        var o2 = document.createElement("option"); o2.value = "\u0000__BLANK__"; o2.textContent = "(Blank)"; select.appendChild(o2);
        if (cf.select && cf.select !== "\u0000__BLANK__") {
          var o3 = document.createElement("option"); o3.value = cf.select; o3.textContent = cf.select; select.appendChild(o3);
        }
        ["pointerdown", "focus", "keydown", "touchstart"].forEach(function (evt) {
          select.addEventListener(evt, function () { if (!optionsFilled) fillOptions(); }, { passive: true });
        });
      } else {
        fillOptions();
      }
      select._refreshOptions = function () { if (lazyOptions) optionsFilled = false; else fillOptions(); };
      select.value = cf.select || "";
      select.addEventListener("click", function (e) { e.stopPropagation(); });
      select.addEventListener("change", function () {
        cf.select = select.value;
        persistFilters();
        renderTableBody(sheet);
      });
      th.appendChild(select);

      filterRow.appendChild(th);
    });

    var thActionsFilter = document.createElement("th");
    if (hasActionsColumn(sheet)) {
      var clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "clear-filters-btn";
      clearBtn.textContent = "Clear";
      clearBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        clearSheetFilters(sheet.name);
        renderTableHead(sheet);
        renderTableBody(sheet);
        applyManualWidths(sheet);
        attachResizeHandles(sheet);
      });
      thActionsFilter.appendChild(clearBtn);
      filterRow.appendChild(thActionsFilter);
    }

    tableHeadEl.appendChild(filterRow);
  }

  var valueCollator = (typeof Intl !== "undefined" && Intl.Collator) ? new Intl.Collator() : null;
  function getUniqueValues(sheet, col) {
    var set = newMap();
    sheet.rows.forEach(function (row) {
      var v = (row[col] || "").toString().trim();
      if (v.length > 0) set[v] = true;
    });
    var keyed = Object.keys(set).map(function (v) { return { v: v, l: v.toLowerCase() }; });
    keyed.sort(function (a, b) { return valueCollator ? valueCollator.compare(a.l, b.l) : a.l.localeCompare(b.l); });
    return keyed.map(function (k) { return k.v; });
  }

  function getFilteredSortedRows(sheet) {
    var sf = getSheetFilters(sheet.name);
    var indexed = sheet.rows.map(function (row, idx) { return { row: row, idx: idx }; });

    var filtered = indexed.filter(function (item) {
      for (var i = 0; i < sheet.columns.length; i++) {
        var col = sheet.columns[i];
        var cf = sf[col];
        if (!cf) continue;
        var val = (item.row[col] || "").toString();
        if (cf.text && cf.text.trim().length > 0) {
          if (val.toLowerCase().indexOf(cf.text.trim().toLowerCase()) === -1) return false;
        }
        if (cf.select) {
          if (cf.select === "\u0000__BLANK__") {
            if (val.trim().length !== 0) return false;
          } else {
            if (val.trim() !== cf.select) return false;
          }
        }
      }
      return true;
    });

    var sort = sortState[sheet.name];
    if (sort && sort.col) {
      filtered.sort(function (a, b) {
        var av = (a.row[sort.col] || "").toString().toLowerCase();
        var bv = (b.row[sort.col] || "").toString().toLowerCase();
        if (av < bv) return sort.dir === "asc" ? -1 : 1;
        if (av > bv) return sort.dir === "asc" ? 1 : -1;
        return 0;
      });
    }

    return filtered;
  }

  function handleSortClick(sheet, col) {
    var current = sortState[sheet.name];
    if (current && current.col === col) {
      if (current.dir === "asc") {
        sortState[sheet.name] = { col: col, dir: "desc" };
      } else {
        delete sortState[sheet.name];
      }
    } else {
      sortState[sheet.name] = { col: col, dir: "asc" };
    }
    renderTableHead(sheet);
    renderTableBody(sheet);
    applyManualWidths(sheet);
    attachResizeHandles(sheet);
  }

  // At phone width, EVERY page shows one row at a time with swipe/Prev/
  // Next navigation instead of a long scrolling list - meant for
  // flipping through individual rows one by one without needing to
  // scroll past a dozen stacked cards. Desktop/tablet widths always
  // show the full list/table regardless of page.
  var currentTaskIndexBySheet = newMap();

  function isMobileWidth() {
    return window.matchMedia && window.matchMedia("(max-width:680px), (hover:hover) and (pointer:fine)").matches;
  }

  function isSingleTaskSwipeMode(sheet) {
    // Week planning and Quick list are both running lists, not a set of
    // separate single-item pages - every row should stay stacked on the
    // one page (like the desktop view) instead of being paged through
    // one at a time with a "1 of N" counter. Road Map - Pending is a
    // short list of projects the user wants to scroll through all at
    // once too, rather than flipping through one project per screen.
    if (sheet.name === "Week planning" || sheet.name === "Quick list" || sheet.name === "Road Map - Pending" || sheet.name === "Summary") return false;
    return isMobileWidth();
  }

  // On every page except Summary, one swipe "page" is a single row. On
  // Summary, one page is instead an entire project's worth of task rows,
  // grouped together in the order they first appear among the (filtered/
  // sorted) items - so Prev/Next flips between projects, and all of a
  // project's tasks show stacked one after another on the same page.
  function getSwipePages(sheet, items) {
    if (sheet.name === "Summary") {
      var order = [];
      var byProject = Object.create(null);
      items.forEach(function (item) {
        var project = ((item.row && item.row.Space) || "").toString();
        if (!Object.prototype.hasOwnProperty.call(byProject, project)) { byProject[project] = []; order.push(project); }
        byProject[project].push(item);
      });
      return order.map(function (project) { return byProject[project]; });
    }
    return items.map(function (item) { return [item]; });
  }

  function clampTaskIndex(sheet, itemsLength) {
    var idx = currentTaskIndexBySheet[sheet.name];
    if (typeof idx !== "number" || isNaN(idx)) idx = 0;
    if (idx < 0) idx = 0;
    if (idx > itemsLength - 1) idx = Math.max(0, itemsLength - 1);
    currentTaskIndexBySheet[sheet.name] = idx;
    return idx;
  }

  // wrap = true for the BackIn / NextIn buttons: BackIn on the first item
  // goes to the last ("10 of 10"), NextIn on the last goes to the first.
  // Finger swipes call this without wrap, so they still stop at the ends.
  function stepTask(delta, wrap) {
    var sheet = currentSheet();
    if (!isSingleTaskSwipeMode(sheet)) return;
    var items = getFilteredSortedRows(sheet);
    var pages = getSwipePages(sheet, items);
    var idx = clampTaskIndex(sheet, pages.length);
    if (pages.length === 0) return;
    var newIdx = idx + delta;
    if (wrap) {
      newIdx = (newIdx + pages.length) % pages.length;
    } else if (newIdx < 0 || newIdx > pages.length - 1) {
      return; // swipes stop at the ends
    }
    currentTaskIndexBySheet[sheet.name] = newIdx;
    renderTableBody(sheet);
  }

  // The numbered circles at the bottom of the Time page: 1, 2, 3 ... for every task of
  // the Space whose task is on screen (in the page's order). Tapping a number shows that
  // task; the number on screen is highlighted. The row scrolls sideways when it is long.
  function renderTaskNumberNav(sheet, items, navEl, knownPages) {
    if (!navEl) return;
    navEl.replaceChildren();
    var pages = knownPages || getSwipePages(sheet, items);
    if (pages.length === 0) { navEl.hidden = true; return; }
    var cur = clampTaskIndex(sheet, pages.length);
    var spaceOf = function (page) { return String((page[0].row && page[0].row.Space) || "").trim(); };
    var space = spaceOf(pages[cur]);
    var frag = document.createDocumentFragment();
    var n = 0;
    pages.forEach(function (page, pageIdx) {
      if (spaceOf(page) !== space) return;
      n++;
      var b = document.createElement("button");
      b.type = "button";
      b.className = "task-number" + (pageIdx === cur ? " active" : "");
      b.textContent = String(n);
      b.setAttribute("aria-label", "Task " + n + (space ? " of " + space : ""));
      if (pageIdx === cur) b.setAttribute("aria-current", "true");
      b.addEventListener("click", function () {
        currentTaskIndexBySheet[sheet.name] = pageIdx;
        renderTableBody(sheet);
      });
      frag.appendChild(b);
    });
    navEl.appendChild(frag);
    navEl.hidden = false;
    var sel = navEl.querySelector(".task-number.active");
    if (sel) navEl.scrollLeft = Math.max(0, sel.offsetLeft - (navEl.clientWidth - sel.offsetWidth) / 2);
  }

  function updateRowCountAndTaskNav(sheet, items, knownPages) {
    var countEl = document.getElementById("rowCountIndicator");
    var swipeNavEl = document.getElementById("taskSwipeNav");
    var posEl = document.getElementById("taskPositionLabel");
    if (!countEl || !swipeNavEl || !posEl) return;
    var numberNavEl = document.getElementById("taskNumberNav");
    if (numberNavEl) numberNavEl.hidden = true;
    // Time page (phone): no Back / Next buttons and no count - a row of numbered
    // circles, one per task of the Space being shown, takes their place.
    if (sheet.name === "Daily planning - All tasks" && isSingleTaskSwipeMode(sheet)) {
      countEl.hidden = true;
      swipeNavEl.hidden = true;
      renderTaskNumberNav(sheet, items, numberNavEl, knownPages);
      return;
    }
    if (isSingleTaskSwipeMode(sheet)) {
      var pages = knownPages || getSwipePages(sheet, items);
      countEl.hidden = true;
      swipeNavEl.hidden = false;
      if (pages.length === 0) {
        posEl.textContent = "0 of 0";
      } else {
        var idx = clampTaskIndex(sheet, pages.length);
        if (sheet.name === "Summary") {
          posEl.textContent = "Space " + (idx + 1) + " of " + pages.length;
        } else if (sheet.name === "Daily planning - All tasks") {
          posEl.textContent = "Time " + (idx + 1) + " of " + pages.length;
        } else {
          posEl.textContent = (idx + 1) + " of " + pages.length;
        }
      }
      var prevBtn = document.getElementById("taskPrevBtn");
      var nextBtn = document.getElementById("taskNextBtn");
      // The buttons wrap around, so they only need disabling when there is
      // nothing to move to (0 or 1 items).
      if (prevBtn) prevBtn.disabled = (pages.length <= 1);
      if (nextBtn) nextBtn.disabled = (pages.length <= 1);
    } else {
      swipeNavEl.hidden = true;
      countEl.hidden = false;
      countEl.textContent = items.length + (items.length === 1 ? " row" : " rows");
    }
  }

  // Columns that hold free-form, potentially multi-line text and so need
  // the full row width; everything else is short enough to pair two per
  // row in the single-task view (see below) without cramming.
  var LONG_TEXT_COLUMNS = ["Timeframe/Meeting", "Next Timeframes", "Notes", "Key milestones", "Timeframes", "Time"];

  function isLongTextColumn(col) {
    return LONG_TEXT_COLUMNS.indexOf(col) !== -1;
  }

  // In the single-task view, fields are visually reordered (CSS `order`,
  // via inline style) so related fields land in the requested row
  // groups - independent of the underlying column order used everywhere
  // else (the desktop table, CSV export, etc., which are unaffected).
  // Only the 7-column task schema gets a custom order; every other
  // page's fields already pair up sensibly in their natural left-to-
  // right order. Row layout: Space (own row) -> Date + Priority ->
  // Timeframe/Meeting (own row) -> Next Timeframes (own row) -> Time
  // Zero on + Timing -> Actions (own row, always last).
  var TASK_SCHEMA_FIELD_ORDER = {
    "Space": 1,
    "Date": 2,
    "Demand": 3,
    "Timeframe/Meeting": 4,
    "Next Timeframes": 5,
    "Time Zero on": 6,
    "Timing": 7
  };

  // Columns that get the full row to themselves in the single-task view.
  // Space is included here (even though its value is short) because it
  // was specifically requested to sit alone on its own row rather than
  // paired with another field.
  var SOLO_ROW_TASK_SCHEMA_COLUMNS = ["Space", "Timeframe/Meeting", "Next Timeframes"];

  function singleTaskFieldOrder(sheet, col) {
    if (isTaskSheet(sheet)) {
      if (col === "Transforms") return 10;
      if (Object.prototype.hasOwnProperty.call(TASK_SCHEMA_FIELD_ORDER, col)) return TASK_SCHEMA_FIELD_ORDER[col];
    }
    return null;
  }

  function isCompactLongField(sheet, col) {
    return (col === "Transforms") || isLongTextColumn(col) ||
      (isTaskSheet(sheet) && SOLO_ROW_TASK_SCHEMA_COLUMNS.indexOf(col) !== -1);
  }

  // Determines which short fields end up genuinely unpaired once laid out
  // in VISUAL order (i.e. after the `order` overrides above are applied),
  // by simulating the same "long fields force a new row, short fields
  // pair two-at-a-time" packing that the CSS flex-wrap layout performs.
  // This has to be computed here (not with a CSS :nth-child selector)
  // because visual order and DOM/source order are different once a
  // column's `order` has been overridden - a selector that only looks at
  // DOM order picks the wrong field on the task-schema pages (this is
  // what broke the Due date/Status pairing before this fix).
  function computeSoloShortFieldCols(sheet, columnsInDomOrder) {
    var descriptors = columnsInDomOrder.map(function (col, i) {
      var order = singleTaskFieldOrder(sheet, col);
      return { col: col, isLong: isCompactLongField(sheet, col), order: (order === null ? 0 : order), domIndex: i };
    });
    descriptors.sort(function (a, b) {
      if (a.order !== b.order) return a.order - b.order;
      return a.domIndex - b.domIndex; // stable tie-break, matches CSS order:0 behavior
    });
    var solo = [];
    var pending = null;
    descriptors.forEach(function (item) {
      if (item.isLong) {
        if (pending) { solo.push(pending.col); pending = null; }
      } else if (pending) {
        pending = null; // paired with the previous pending short field
      } else {
        pending = item;
      }
    });
    if (pending) solo.push(pending.col);
    return solo;
  }

  // Long lists are drawn in slices: the first rows appear at once, the rest follow in the
  // next frames, so a page with thousands of rows never freezes the screen. Anything that
  // needs a row to exist (scroll to a new row, jump to a task) calls flushPendingRows().
  var CHUNK_FIRST = 120, CHUNK_NEXT = 250;
  var pendingRows = null; // { items, build, i }
  function pumpRows(limit) {
    var p = pendingRows;
    if (!p) return;
    var frag = document.createDocumentFragment();
    var end = Math.min(p.items.length, p.i + limit);
    for (; p.i < end; p.i++) frag.appendChild(p.build(p.items[p.i]));
    tableBodyEl.appendChild(frag);
    if (p.i >= p.items.length) pendingRows = null;
  }
  function flushPendingRows() {
    while (pendingRows) pumpRows(CHUNK_NEXT);
  }
  function appendRowsChunked(items, build) {
    pendingRows = { items: items, build: build, i: 0 };
    pumpRows(CHUNK_FIRST);
    if (!pendingRows) return;
    var mine = pendingRows;
    var later = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : function (f) { return setTimeout(f, 16); };
    (function step() {
      later(function () {
        if (pendingRows !== mine) return; // a newer draw replaced this one
        pumpRows(CHUNK_NEXT);
        if (pendingRows === mine) step();
      });
    })();
  }

  function renderTableBody(sheet) {
    pendingRows = null; // stop drawing slices of the previous draw
    var items = getFilteredSortedRows(sheet);
    // +Stars has no filter/sort controls any more, so an old saved filter must not hide stars.
    if (sheet.name === "Quick list") items = sheet.rows.map(function (row, idx) { return { row: row, idx: idx }; });
    var singleMode = isSingleTaskSwipeMode(sheet);
    var knownPages = singleMode ? getSwipePages(sheet, items) : null;
    updateRowCountAndTaskNav(sheet, items, knownPages);
    tableBodyEl.replaceChildren();

    if (singleMode) {
      var pages = knownPages;
      if (pages.length === 0) {
        var emptyTr = document.createElement("tr");
        var emptyTd = document.createElement("td");
        emptyTd.colSpan = sheet.columns.length + 1;
        emptyTd.className = "empty-state-cell";
        emptyTd.textContent = "No rows on this page.";
        emptyTr.appendChild(emptyTd);
        tableBodyEl.appendChild(emptyTr);
        return;
      }
      var idx = clampTaskIndex(sheet, pages.length);
      var page = pages[idx];
      if (sheet.name === "Summary" && page.length) {
        var projectName = ((page[0].row && page[0].row.Space) || "").toString().trim() || "(No space)";
        tableBodyEl.appendChild(buildSummarySpaceHeaderRow(sheet, projectName));
        var prevTiming = null;
        page.forEach(function (only, taskPos) {
          var t = (only.row && only.row.Timing) || "";
          if (t !== prevTiming) { tableBodyEl.appendChild(buildSummaryStatusRow(sheet, t)); prevTiming = t; }
          tableBodyEl.appendChild(buildSummaryTaskRow(only.row, only.idx, taskPos + 1));
        });
        return;
      }
      page.forEach(function (only) {
        tableBodyEl.appendChild(buildRowElement(sheet, only.row, only.idx, true));
      });
      return;
    }

    if (sheet.name === "Quick list") {
      renderStarGroups(sheet);
      return;
    }

    if (isDaySheet(sheet)) {
      buildDayBody(sheet, items);
      finishDayView();
      return;
    }

    if (sheet.name === "Summary") {
      renderSummaryList(sheet, items);
      return;
    }

    appendRowsChunked(items, function (item) { return buildRowElement(sheet, item.row, item.idx, false); });
  }

  // Spacetime: one collapsed line per Space ("+  Times  [Space name]");
  // + opens that Space's tasks, grouped by status.
  var expandedSummarySpaces = new Set();

  function renderSummaryList(sheet, items) {
    var phone = isMobileWidth();
    var prevSpace = null, prevTiming = null, open = false;
    items.forEach(function (item) {
      var raw = String((item.row && item.row.Space) || "").trim();
      var tm = (item.row && item.row.Timing) || "";
      if (raw !== prevSpace) {
        tableBodyEl.appendChild(buildSummarySpaceHeaderRow(sheet, raw));
        prevSpace = raw;
        prevTiming = null;
        open = expandedSummarySpaces.has(raw);
      }
      if (!open) return;
      if (tm !== prevTiming) { tableBodyEl.appendChild(buildSummaryStatusRow(sheet, tm)); prevTiming = tm; }
      tableBodyEl.appendChild(phone ? buildSummaryTaskRow(item.row, item.idx, 0) : buildRowElement(sheet, item.row, item.idx, false));
    });
  }

  /* ---------------------------------------------------------
     Day tiles (TimesX7)
     ---------------------------------------------------------
     One tile per real DATE (so next Sunday is its own tile, not mixed
     into today's). The list is endless in both directions: today is put
     at the top when you open the page or tap Refresh, scrolling down
     shows the following days and scrolling up shows the days before. */
  var DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  var DAY_FROM = 0, DAY_TO = 6; // the page shows 7 days: today and the next 6
  var dayScrollPending = true;   // put today's tile at the top after the next render

  function isDaySheet(sheet) {
    return !!sheet && sheet.name === "Week planning";
  }

  function resetDayView() {
    dayScrollPending = true;
  }

  function dayDateForOffset(off) {
    var n = new Date();
    return formatLocalMMDDYYYY(new Date(n.getFullYear(), n.getMonth(), n.getDate() + off));
  }

  function dayNameOf(dateStr) {
    var m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(dateStr);
    return m ? DAY_NAMES[new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2])).getDay()] : "";
  }

  // The 7 tiles: today, tomorrow ... today + 6, each with its rows.
  function buildDayGroups(items, dateOf) {
    var byDate = newMap();
    items.forEach(function (it) {
      var d = dateOf(it.row);
      if (!d) return;
      if (!hasOwn(byDate, d)) byDate[d] = [];
      byDate[d].push(it);
    });
    var groups = [];
    for (var off = DAY_FROM; off <= DAY_TO; off++) {
      var ds = dayDateForOffset(off);
      groups.push({ date: ds, label: dayNameOf(ds), isToday: off === 0, items: hasOwn(byDate, ds) ? byDate[ds] : [] });
    }
    return groups;
  }

  // "09:30 AM", "6 pm", "18:30" -> minutes after midnight, or null
  function timeAtMinutes(v) {
    var t = String(v || "").trim().slice(0, 40); // bounded input for the pattern below
    var m = /^(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?\s*m?\.?$/i.exec(t);
    if (m) {
      var h = Number(m[1]), mi = m[2] ? Number(m[2]) : 0;
      if (h < 1 || h > 12 || mi > 59) return null;
      return (h % 12) * 60 + mi + (m[3].toLowerCase() === "p" ? 720 : 0);
    }
    m = /^(\d{1,2}):(\d{2})$/.exec(t);
    if (m && Number(m[1]) < 24 && Number(m[2]) < 60) return Number(m[1]) * 60 + Number(m[2]);
    return null;
  }

  // Tidies a typed time: "10am" / "10 am" -> "10 AM", "6:30pm" -> "6:30 PM",
  // "18:30" -> "6:30 PM". Anything that is not a clear time is kept as typed.
  function normalizeTimeAt(v) {
    var t = String(v || "").trim().slice(0, 40);
    var mins = timeAtMinutes(t);
    if (mins === null) return t;
    var h24 = Math.floor(mins / 60), mi = mins % 60;
    var h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return h12 + (mi ? ":" + String(mi).padStart(2, "0") : "") + " " + (h24 >= 12 ? "PM" : "AM");
  }

  // The Space name of a TimesX7 row ("Space || Time"), lower-cased for sorting.
  function weekSpaceKey(row) {
    var t = String((row && row["Timeframes"]) || "");
    var i = t.indexOf(" || ");
    return i === -1 ? "" : t.slice(0, i).trim().toLowerCase();
  }

  // The Space name of a Spacetime (7-day page) row as typed, or "".
  function weekSpaceName(row) {
    var t = String((row && row["Timeframes"]) || "");
    var i = t.indexOf(" || ");
    return i === -1 ? "" : t.slice(0, i).trim();
  }

  // Which Space groups you collapsed on the 7-day page ("MM/DD/YYYY|space"). Every
  // group starts open; the collapsed ones are remembered while the app is open.
  var collapsedWeekSpaces = new Set();

  // A Space's line inside a day, laid out like the Spaces page: "+" (first column),
  // "Spacetime" (second), the gray box with the Space name in its colour (third), and the
  // Space's "Began - Ends" dates underneath. "+" / the box hides or shows the day's tasks of that Space.
  function buildWeekSpaceLine(sheet, row, stateKey, open) {
    var name = weekSpaceName(row);
    var tr = document.createElement("tr");
    tr.className = "week-space-line summary-space-head-row";
    var td = document.createElement("td");
    td.colSpan = sheet.columns.length;
    td.className = "summary-space-head";
    var line = document.createElement("div");
    line.className = "space-line";

    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "space-toggle";
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.setAttribute("aria-label", open ? "Hide the tasks of this Space" : "Show the tasks of this Space");
    btn.title = open ? "Tap to hide the tasks" : "Tap to show the tasks";
    var label = document.createElement("span");
    label.className = "space-line-label";
    label.textContent = "Spacetime";
    var box = document.createElement("div");
    box.className = "cell-editable space-box";
    var colorClass = spaceColorClass(name);
    if (colorClass) box.classList.add(colorClass);
    box.textContent = name || "(No space)";
    function toggle() {
      if (collapsedWeekSpaces.has(stateKey)) collapsedWeekSpaces.delete(stateKey);
      else collapsedWeekSpaces.add(stateKey);
      renderTableBody(sheet);
    }
    btn.addEventListener("click", toggle);
    box.addEventListener("click", toggle);
    line.appendChild(btn);
    line.appendChild(label);
    line.appendChild(box);

    var block = document.createElement("div");
    block.className = "space-block";
    block.appendChild(line);
    var road = workbook.find(function (sh) { return sh.name === "Road Map - Pending"; });
    var roadRow = (road && Array.isArray(road.rows) && name)
      ? (road.rows.find(function (r) { return r && String(r.Space || "").trim() === name; }) || null) : null;
    var b = roadRow ? String(roadRow["Life began"] || "").trim() : "";
    var e = roadRow ? String(roadRow["Life Ends"] || "").trim() : "";
    if (b || e) {
      var dates = document.createElement("div");
      dates.className = "space-dates summary-space-dates";
      var sp = document.createElement("span");
      sp.className = "space-date-item";
      sp.textContent = (b + " \u2014 " + e).trim();
      dates.appendChild(sp);
      block.appendChild(dates);
    }
    td.appendChild(block);
    tr.appendChild(td);
    return tr;
  }

  function weekTimeRank(row) {
    var t = String((row && row["Time at"]) || "").trim();
    if (!t) return 2e6;
    var m = timeAtMinutes(t);
    return m === null ? 1e6 : m;
  }

  function buildDayBody(sheet, items) {
    var userSorted = !!sortState[sheet.name];
    var groups = buildDayGroups(items, function (row) { return dayKeyOf(row["Date/Day"]); });
    var frag = document.createDocumentFragment();
    groups.forEach(function (g) {
      frag.appendChild(buildDayHeaderRow(sheet, g));
      var list = g.items.slice();
      // Within a day: Space by Space (A-Z, rows with no Space last), and inside
      // each Space by time (7 AM, 7 PM, 11 PM ...; a time that is not a clear
      // clock time next, no time last); ties keep the order set with Order / drag.
      if (!userSorted) {
        list.forEach(function (it) { it.spaceKey = weekSpaceKey(it.row); it.timeRank = weekTimeRank(it.row); });
        list.sort(function (a, b) {
          if (a.spaceKey !== b.spaceKey) {
            if (a.spaceKey === "") return 1;
            if (b.spaceKey === "") return -1;
            return a.spaceKey < b.spaceKey ? -1 : 1;
          }
          return (a.timeRank - b.timeRank) || (a.idx - b.idx);
        });
      }
      // A collapsible line for each Space's group of tasks in the day.
      var lastSpaceKey = null, groupOpen = false;
      list.forEach(function (item) {
        var spaceKey = weekSpaceKey(item.row);
        if (spaceKey !== lastSpaceKey) {
          lastSpaceKey = spaceKey;
          var stateKey = g.date + "|" + spaceKey;
          groupOpen = !collapsedWeekSpaces.has(stateKey);
          frag.appendChild(buildWeekSpaceLine(sheet, item.row, stateKey, groupOpen));
        }
        if (groupOpen) frag.appendChild(buildRowElement(sheet, item.row, item.idx, false));
      });
    });
    // Empty space after the last tile so today's tile can always be scrolled to the top.
    var spacer = document.createElement("tr");
    spacer.className = "day-spacer";
    var spTd = document.createElement("td");
    spTd.colSpan = sheet.columns.length;
    spacer.appendChild(spTd);
    frag.appendChild(spacer);
    tableBodyEl.replaceChildren(frag);
  }

  function buildDayHeaderRow(sheet, g) {
    var tr = document.createElement("tr");
    tr.className = "week-day-header-row" + (g.isToday ? " week-day-today" : "");
    tr.dataset.date = g.date;
    var td = document.createElement("td");
    td.colSpan = sheet.columns.length + (hasActionsColumn(sheet) ? 1 : 0);
    td.className = "week-day-header";
    var line = document.createElement("div");
    line.className = "day-header-line";
    var text = document.createElement("span");
    text.className = "day-header-text";
    text.textContent = (g.date ? (g.isToday ? (g.label + " - Today") : (g.label + ", " + g.date)) : g.label) + " (" + g.items.length + ")";
    line.appendChild(text);
    td.appendChild(line);
    tr.appendChild(td);
    return tr;
  }

  // After the tiles are drawn: size the empty space under the last tile
  // and, when the page was just opened or refreshed, scroll so that
  // today's tile is at the top (yesterday is just above, the rest below).
  function finishDayView() {
    var sc = tableScrollerEl;
    if (!sc || !sc.clientHeight) return;
    var hdr = tableBodyEl.querySelector("tr.week-day-today");
    var sp = tableBodyEl.querySelector("tr.day-spacer td");
    if (!hdr || !sp) return;
    var headH = tableHeadEl.offsetHeight || 0;
    var scTop = sc.getBoundingClientRect().top;
    // The area's full height comes from its CSS max-height - NOT from its
    // current clientHeight, which shrinks to fit short content and would
    // make the page end part-way down the screen.
    // (The page frame now gives the area a fixed height, so its clientHeight is reliable;
    // an older CSS max-height, when there is one, still wins.)
    var avail = parseFloat(window.getComputedStyle(sc).maxHeight);
    if (!(avail > 0)) avail = sc.clientHeight;
    sp.style.height = "0px";
    var below = sp.getBoundingClientRect().top - hdr.getBoundingClientRect().top; // today's tile down to the end
    var room = avail - headH - below;
    sp.style.height = Math.max(0, Math.ceil(room)) + "px";
    if (dayScrollPending) {
      dayScrollPending = false;
      sc.scrollTop = Math.max(0, hdr.getBoundingClientRect().top - scTop + sc.scrollTop - headH - 4);
    }
  }

  // TimesX7 Refresh: discard the rows on this page and rebuild them from
  // the Spaces (Life Ends) and Times (Time Zero on) pages, exactly the
  // way the automatic sync builds them.
  function handleRefreshWeek() {
    var week = workbook.find(function (s) { return s.name === "Week planning"; });
    if (!week) return;
    if (!window.confirm("Rebuild Spacetime from the Spaces and Time pages?\n\nRows currently on this page (including any added or edited by hand) will be replaced.")) return;
    // Remember the times typed on this page: by date + text, and (when a
    // task's date was changed on Times) by text alone if it is unambiguous.
    var keepByKey = newMap(), keepByText = newMap();
    week.rows.forEach(function (r) {
      var t = r && r["Time at"];
      if (!t) return;
      var text = String(r["Timeframes"] || "").trim();
      keepByKey[dateOnlyOf(r["Date/Day"]) + "|" + text] = t;
      keepByText[text] = (hasOwn(keepByText, text) && keepByText[text] !== t) ? "" : t;
    });
    week.rows = [];
    collapsedWeekSpaces.clear(); // Refresh shows every Space open again
    resetDayView();
    clearWeekAutoAdded();
    autoAddToWeekPlanning(true); // Refresh also pulls in overdue items
    week.rows.forEach(function (r) {
      if (r["Time at"]) return;
      var text = String(r["Timeframes"] || "").trim();
      var k = dateOnlyOf(r["Date/Day"]) + "|" + text;
      var t = hasOwn(keepByKey, k) ? keepByKey[k] : (hasOwn(keepByText, text) ? keepByText[text] : "");
      if (t) r["Time at"] = t;
    });
    saveWorkbook();
    renderAll();
  }

  /* ---------------------------------------------------------
     +Stars: tasks grouped under a Star (group) line
     ---------------------------------------------------------
     "+/-  Star  [name]" lines like the Times page. A group is every row with the
     same "Star" name; groups appear in the order they were first created. The
     + / - opens or closes a group (all open at first). Inside an open group the
     stars are the normal rows (radio = delete, as before) and a "+ Add star"
     line adds one more to that same group. */
  var collapsedStarGroups = new Set();

  function starGroups(sheet) {
    var order = [], map = newMap();
    sheet.rows.forEach(function (row, idx) {
      var k = String((row && row["Star"]) || "");
      if (!(k in map)) { map[k] = []; order.push(k); }
      map[k].push({ row: row, idx: idx });
    });
    return order.map(function (k) { return { name: k, items: map[k] }; });
  }

  function renderStarGroups(sheet) {
    var groups = starGroups(sheet);
    var frag = document.createDocumentFragment();
    groups.forEach(function (g) {
      frag.appendChild(buildStarGroupHeaderRow(sheet, g));
      if (collapsedStarGroups.has(g.name)) return;
      g.items.forEach(function (item) { frag.appendChild(buildQuickListRow(sheet, item.row, item.idx)); });
      frag.appendChild(buildStarAddRow(sheet, g));
    });
    tableBodyEl.appendChild(frag);
  }

  function buildStarGroupHeaderRow(sheet, group) {
    var tr = document.createElement("tr");
    tr.className = "summary-space-head-row star-group-head-row";
    tr.dataset.star = group.name;
    var td = document.createElement("td");
    td.colSpan = 2;
    td.className = "summary-space-head";
    var line = document.createElement("div");
    line.className = "space-line";

    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "space-toggle";
    var open = !collapsedStarGroups.has(group.name);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.setAttribute("aria-label", open ? "Hide the stars of this group" : "Show the stars of this group");
    btn.title = open ? "Tap to hide the stars" : "Tap to show the stars";
    btn.addEventListener("click", function () {
      if (collapsedStarGroups.has(group.name)) collapsedStarGroups.delete(group.name);
      else collapsedStarGroups.add(group.name);
      renderTableBody(sheet);
    });
    var label = document.createElement("span");
    label.className = "space-line-label";
    label.textContent = "Star";

    // The group's name: it is the "Star" value of its first row; renaming it renames the whole group.
    var first = group.items[0];
    var box = buildEditableCell(sheet, first.row, first.idx, "Star");
    box.classList.add("space-box", "star-box");
    box.setAttribute("aria-label", "Star group name");
    box.addEventListener("blur", function () {
      var newName = sanitizeCell(String(first.row["Star"] || ""), MAX_STAR_NAME_LEN).trim();
      if (newName === group.name) return;
      group.items.forEach(function (it) { it.row["Star"] = newName; });
      sheet.rows = regroupStarRows(sheet.rows); // a name that already exists merges the two groups
      if (collapsedStarGroups.has(group.name)) { collapsedStarGroups.delete(group.name); collapsedStarGroups.add(newName); }
      saveWorkbook();
      renderTableBody(sheet);
    });

    var del = document.createElement("button");
    del.type = "button";
    del.className = "quick-list-radio star-group-delete";
    del.setAttribute("aria-label", "Delete this star group and all its stars");
    del.title = "Tap to delete this group and all its stars";
    del.addEventListener("click", function () {
      var n = group.items.filter(function (it) { return String(it.row["Small Times"] || "").trim() !== ""; }).length;
      var msg = 'Delete the group "' + (group.name || "(no name)") + '"' + (n ? " and its " + n + " star" + (n === 1 ? "" : "s") : "") + "?";
      if (!window.confirm(msg)) return;
      sheet.rows = sheet.rows.filter(function (r) { return String((r && r["Star"]) || "") !== group.name; });
      collapsedStarGroups.delete(group.name);
      saveWorkbook();
      renderTable();
    });

    line.appendChild(btn);
    line.appendChild(label);
    line.appendChild(box);
    line.appendChild(del);
    td.appendChild(line);
    tr.appendChild(td);
    return tr;
  }

  function buildStarAddRow(sheet, group) {
    var tr = document.createElement("tr");
    tr.className = "star-add-row";
    var td = document.createElement("td");
    td.colSpan = 2;
    td.className = "star-add-cell";
    var b = document.createElement("button");
    b.type = "button";
    b.className = "btn star-add-btn";
    b.textContent = "+ Add planet";
    b.title = "Add a planet to this group";
    b.addEventListener("click", function () { addStarToGroup(sheet, group.name); });
    td.appendChild(b);
    tr.appendChild(td);
    return tr;
  }

  // Same hand-off the page's other "add" flow uses. iOS only raises the keyboard for focus()
  // made synchronously inside the tap, so: (1) focus a throwaway field right now, (2) draw the
  // new content, (3) once drawn, move focus to the real text box - the keyboard stays up.
  function addAndFocus(draw, findTarget) {
    var h = document.createElement("input");
    h.type = "text";
    h.setAttribute("aria-hidden", "true");
    h.tabIndex = -1;
    h.className = "kb-helper";
    document.body.appendChild(h);
    h.focus({ preventScroll: true });
    draw();
    setTimeout(function () {
      flushPendingRows();
      var t = findTarget();
      if (t) {
        var tr = t.closest("tr");
        if (tr) {
          centerInTableScroller(tr);
          tr.classList.add("row-highlight");
          setTimeout(function () { tr.classList.remove("row-highlight"); }, 1800);
        }
        t.focus({ preventScroll: true });
      }
      if (h.parentNode) h.parentNode.removeChild(h);
    }, 80);
  }

  function addStarToGroup(sheet, name) {
    if (sheet.rows.length >= MAX_ROWS) { window.alert("Row limit reached for this sheet."); return; }
    var last = -1;
    sheet.rows.forEach(function (r, i) { if (String((r && r["Star"]) || "") === name) last = i; });
    var row = { "Star": name, "Small Times": "" };
    sheet.rows.splice(last + 1, 0, row); // right under the group's last star
    saveWorkbook();
    addAndFocus(renderTable, function () {
      var idx = sheet.rows.indexOf(row);
      var tr = tableBodyEl.querySelector('tr[data-source-idx="' + idx + '"]');
      return tr ? tr.querySelector('.cell-editable[data-col="Small Times"]') : null;
    });
  }

  // The page's "+ Add Star" button: a new group whose name is typed first; stars follow with "+ Add star".
  function addStarGroup(sheet) {
    var blank = sheet.rows.find(function (r) { return String((r && r["Star"]) || "") === ""; });
    if (!blank) {
      if (sheet.rows.length >= MAX_ROWS) { window.alert("Row limit reached for this sheet."); return; }
      blank = { "Star": "", "Small Times": "" };
      sheet.rows.push(blank);
      saveWorkbook();
    }
    collapsedStarGroups.delete(""); // an unnamed group is shown open
    addAndFocus(renderTable, function () {
      var head = tableBodyEl.querySelector('tr.star-group-head-row[data-star=""]');
      return head ? head.querySelector(".star-box") : null;
    });
  }

  // Quick list: a bare checklist of one-line items. Column headings are
  // shown once via the normal <thead> (desktop) or this standalone
  // header row (phone width, where <thead> is hidden - see
  // buildQuickListHeaderRow), never repeated per row like the rest of
  // the app's mobile card layout. Tapping the radio button removes that
  // item immediately rather than marking it done - it's a fast add/
  // remove scratch list, not a tracked task list.
  function buildQuickListHeaderRow(sheet) {
    var tr = document.createElement("tr");
    tr.className = "quick-list-header-row";
    var tdItem = document.createElement("td");
    tdItem.className = "quick-list-header-item";
    tdItem.textContent = displayColumnLabel(sheet, "Small Times");
    tr.appendChild(tdItem);
    var tdRadio = document.createElement("td");
    tdRadio.className = "quick-list-header-radio";
    tr.appendChild(tdRadio);
    return tr;
  }

  function buildQuickListRow(sheet, row, sourceIdx) {
    var tr = document.createElement("tr");
    tr.className = "quick-list-row";
    tr.dataset.sourceIdx = String(sourceIdx);

    // The editable item field comes first in the DOM (so Add Row's
    // auto-focus lands here, not on the radio button) and is only
    // moved visually ahead of the radio button via CSS `order`.
    var tdItem = document.createElement("td");
    tdItem.className = "quick-list-item-cell";
    var itemCell = buildEditableCell(sheet, row, sourceIdx, "Small Times");
    if (!sortState[sheet.name]) {
      var itemWrap = document.createElement("div");
      itemWrap.className = "drag-cell-wrap";
      itemWrap.appendChild(itemCell);
      itemWrap.appendChild(buildDragHandle());
      tdItem.appendChild(itemWrap);
      registerDragRow(tr, "stars|" + String(row["Star"] || ""), row, function () { return sheet.rows; }, afterMoveSave);
    } else {
      tdItem.appendChild(itemCell);
    }
    tr.appendChild(tdItem);

    var tdRadio = document.createElement("td");
    tdRadio.className = "quick-list-radio-cell";
    var radioBtn = document.createElement("button");
    radioBtn.type = "button";
    radioBtn.className = "quick-list-radio";
    radioBtn.setAttribute("aria-label", "Delete this entry");
    radioBtn.title = "Tap to delete this entry";
    radioBtn.addEventListener("click", function () {
      var gname = String(row["Star"] || "");
      var inGroup = sheet.rows.filter(function (r) { return String(r["Star"] || "") === gname; }).length;
      // The last star of a group is cleared instead of removed, so the group itself stays.
      if (inGroup <= 1) row["Small Times"] = "";
      else sheet.rows.splice(sourceIdx, 1);
      saveWorkbook();
      renderTable();
    });
    tdRadio.appendChild(radioBtn);
    tr.appendChild(tdRadio);

    return tr;
  }

  // On the Summary page's mobile swipe view, one page is a whole
  // project's worth of task rows (see getSwipePages). The project name
  // is shown once, inline as "Project: Name" (see buildSummaryProjectHeaderRow)
  // rather than repeated above every task, and each task below is a
  // single compact "Task N: ..." line (see buildSummaryTaskRow) rather
  // than a full field-labeled card, so more tasks fit on screen at once.
  function buildSummaryProjectHeaderRow(sheet, projectName) {
    var tr = document.createElement("tr");
    tr.className = "summary-project-header-row";
    var td = document.createElement("td");
    td.colSpan = sheet.columns.length;
    td.className = "summary-project-header";
    var label = document.createElement("span");
    label.className = "summary-project-header-label";
    label.textContent = "Space:";
    var name = document.createElement("span");
    name.className = "summary-project-header-name";
    name.textContent = projectName;
    td.appendChild(label);
    td.appendChild(name);
    tr.appendChild(td);
    return tr;
  }

  // Space group title: same look as TimesX7's weekday titles, but shown
  // exactly as typed (not forced to capitals).
  function buildSummarySpaceHeaderRow(sheet, key) {
    var name = key || "(No space)";
    var tr = document.createElement("tr");
    tr.className = "summary-space-title summary-space-head-row";
    tr.dataset.space = key;
    var td = document.createElement("td");
    td.colSpan = sheet.columns.length;
    td.className = "summary-space-head";
    var line = document.createElement("div");
    line.className = "space-line";

    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "space-toggle";
    var label = document.createElement("span");
    label.className = "space-line-label";
    label.textContent = "Times";
    var box = document.createElement("div");
    box.className = "cell-editable space-box";
    var scc = spaceColorClass(key);
    if (scc) box.classList.add(scc);
    box.textContent = name;

    var open = expandedSummarySpaces.has(key);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.setAttribute("aria-label", open ? "Hide the tasks of this Space" : "Show the tasks of this Space");
    btn.title = open ? "Tap to hide the tasks" : "Tap to show the tasks";
    function toggle() {
      if (expandedSummarySpaces.has(key)) expandedSummarySpaces.delete(key);
      else expandedSummarySpaces.add(key);
      renderTableBody(sheet);
    }
    btn.addEventListener("click", toggle);
    box.addEventListener("click", toggle);

    line.appendChild(btn);
    line.appendChild(label);

    // The Space's row on the Spaces page: its life dates are shown under
    // the name, and it is what the Order handle moves.
    var road = workbook.find(function (sh) { return sh.name === "Road Map - Pending"; });
    var roadRow = null;
    if (road && Array.isArray(road.rows) && key) {
      roadRow = road.rows.find(function (r) { return r && String(r.Space || "").trim() === key; }) || null;
    }
    if (roadRow && !sortState[sheet.name]) {
      registerDragRow(tr, "SP", roadRow, function () { return road.rows; }, afterMoveSummary);
      var boxWrap = document.createElement("div");
      boxWrap.className = "drag-cell-wrap";
      boxWrap.appendChild(box);
      boxWrap.appendChild(buildDragHandle());
      line.appendChild(boxWrap);
    } else {
      line.appendChild(box);
    }
    var block = document.createElement("div");
    block.className = "space-block";
    block.appendChild(line);
    var b = roadRow ? String(roadRow["Life began"] || "").trim() : "";
    var e = roadRow ? String(roadRow["Life Ends"] || "").trim() : "";
    if (b || e) {
      var dates = document.createElement("div");
      dates.className = "space-dates summary-space-dates";
      var sp = document.createElement("span");
      sp.className = "space-date-item";
      sp.textContent = (b + " \u2014 " + e).trim();
      dates.appendChild(sp);
      block.appendChild(dates);
    }
    td.appendChild(block);
    tr.appendChild(td);
    return tr;
  }

  // Sub-heading above each status/timing group of a Space's tasks.
  function buildSummaryStatusRow(sheet, timing) {
    var tr = document.createElement("tr");
    tr.className = "summary-status-row";
    var td = document.createElement("td");
    td.colSpan = sheet.columns.length;
    td.className = "summary-status-cell";
    td.textContent = timing ? timing : "No status";
    tr.appendChild(td);
    return tr;
  }

  // Date shown in place of "Time 1:", "Time 2:" ... : the task's
  // "Time Zero on" (blank when empty). Opens the calendar on tap, cannot
  // go past the Space's Life Ends, and writes the date back to the same
  // row on the Times page so the dates stay in sync.
  // Mac date pickers have no Reset button (the iPhone's does), so mouse
  // devices get one under each filled date (CSS hides it on touch screens).
  function withDateReset(input, clear) {
    var wrap = document.createElement("div");
    wrap.className = "date-wrap";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "date-reset";
    btn.textContent = "Reset";
    btn.hidden = !input.value;
    btn.addEventListener("mousedown", function (e) { e.preventDefault(); });
    btn.addEventListener("keydown", function (e) { e.stopPropagation(); });
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      clear();
      saveWorkbook();
      renderTable();
    });
    input.addEventListener("change", function () { btn.hidden = !input.value; });
    wrap.appendChild(input);
    wrap.appendChild(btn);
    return wrap;
  }

  function buildSummaryDateInput(row) {
    var input = document.createElement("input");
    input.type = "text";
    input.className = "due-date-input summary-date-input";
    input.readOnly = true;
    input.value = dateOnlyOf(row._date);
    input.placeholder = "";
    input.title = "Time Zero on (tap to pick a date)";
    input.setAttribute("aria-label", "Time Zero on date");

    function dailyRow() {
      var d = dailySheet();
      return (d && typeof row._dailyIdx === "number") ? d.rows[row._dailyIdx] : null;
    }
    // Picking a date must not also open the task on Times.
    input.addEventListener("click", function (e) { e.stopPropagation(); });
    input.addEventListener("keydown", function (e) { e.stopPropagation(); });

    var pickerOpenedAt = 0;
    function openPicker() {
      pickerOpenedAt = Date.now();
      if (typeof input.showPicker === "function") {
        try { input.showPicker(); } catch (e) { /* ignore */ }
      }
    }

    function activate() {
      // Once a date was picked the box stays focused as a date input, so a
      // LATER tap must open the calendar again (a double call within one
      // tap, focus + click, must not).
      if (input.type === "date") { if (Date.now() - pickerOpenedAt > 400) openPicker(); return; }
      var dr = dailyRow();
      if (!dr) { input.blur(); return; }
      input.readOnly = false;
      input.type = "date";
      input.value = mmddyyyyToIsoStr(dr["Time Zero on"] || "");
      var limit = lifeEndFor(dr.Space);
      if (limit) input.max = mmddyyyyToIsoStr(limit.str);
      openPicker();
    }
    input.addEventListener("focus", activate);
    input.addEventListener("click", activate);

    input.addEventListener("change", function () {
      var dr = dailyRow();
      if (!dr) return;
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.value);
      var mmddyyyy = m ? (m[2] + "/" + m[3] + "/" + m[1]) : "";
      if (input.value && !m) return;
      var limit = lifeEndFor(dr.Space);
      if (mmddyyyy && limit) {
        var ms = dateToUtcMs(mmddyyyy);
        if (ms !== null && ms > limit.ms) {
          input.value = mmddyyyyToIsoStr(dr["Time Zero on"] || "");
          warnPastLifeEnd(dr.Space, limit);
          return;
        }
      }
      dr["Time Zero on"] = mmddyyyy;
      row._date = mmddyyyy;
      saveWorkbook();
    });

    input.addEventListener("blur", function () {
      input.type = "text";
      input.readOnly = true;
      input.value = dateOnlyOf(row._date);
    });
    return withDateReset(input, function () {
      var dr = dailyRow();
      if (!dr) return;
      dr["Time Zero on"] = "";
      row._date = "";
    });
  }

  function buildSummaryTaskRow(row, sourceIdx, taskNumber) {
    var tr = document.createElement("tr");
    tr.className = "summary-task-row summary-task-link";
    tr.dataset.sourceIdx = String(sourceIdx);
    tr.tabIndex = 0;
    tr.setAttribute("role", "button");
    tr.title = "Tap to open this time on Daily planning";
    // Same two labelled fields as TimesX7: "Defined time on" and "Times".
    var tdDate = document.createElement("td");
    tdDate.className = "summary-date-td";
    tdDate.dataset.label = "Defined time on";
    tdDate.appendChild(buildSummaryDateInput(row));
    var tdText = document.createElement("td");
    tdText.className = "summary-times-td";
    tdText.dataset.label = "Times";
    var text = document.createElement("div");
    text.className = "cell-readonly summary-task-text week-times-link";
    text.textContent = (row["Time"] || "").toString();
    var sc2 = spaceColorClass(row.Space);
    if (sc2) text.classList.add(sc2);
    if (registerSummaryDrag(tr, row)) {
      var textWrap = document.createElement("div");
      textWrap.className = "drag-cell-wrap";
      textWrap.appendChild(text);
      textWrap.appendChild(buildDragHandle());
      tdText.appendChild(textWrap);
    } else {
      tdText.appendChild(text);
    }
    tr.appendChild(tdDate);
    tr.appendChild(tdText);
    tr.addEventListener("click", function () {
      if (typeof row._dailyIdx === "number") goToDailyTaskFromSummary(row._dailyIdx);
    });
    tr.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (typeof row._dailyIdx === "number") goToDailyTaskFromSummary(row._dailyIdx);
      }
    });
    return tr;
  }

  function buildRowElement(sheet, row, sourceIdx, compact, omitCols) {
    var tr = document.createElement("tr");
    tr.dataset.sourceIdx = String(sourceIdx);
    if (compact) tr.classList.add("single-task-row");
    if (sheet.name === "Week planning") tr.classList.add("week-row");
    if (sheet.name === "Road Map - Pending") tr.classList.add("roadmap-row");

    var soloCols = newMap();
    if (compact) {
      computeSoloShortFieldCols(sheet, sheet.columns.concat(["Transforms"])).forEach(function (c) {
        soloCols[c] = true;
      });
    }

    function styleCompactCell(td, col) {
      if (!compact) return;
      var isLong = isCompactLongField(sheet, col);
      td.classList.add(isLong ? "long-field" : "short-field");
      if (!isLong && soloCols[col]) td.classList.add("short-field-solo");
      var order = singleTaskFieldOrder(sheet, col);
      if (order !== null) td.style.order = String(order);
    }

    sheet.columns.forEach(function (col) {
      if (omitCols && omitCols.indexOf(col) !== -1) return;
      var td = document.createElement("td");
      td.dataset.col = col;
      td.dataset.label = displayColumnLabel(sheet, col);
      styleCompactCell(td, col);
      if (col === "Timing" && isTaskSheet(sheet)) {
        td.appendChild(buildStatusCell(sheet, row, sourceIdx));
      } else if (isCalendarDateColumn(sheet, col)) {
        td.appendChild(sheet.name === "Week planning" ? buildWeekDateDayCell(sheet, row, sourceIdx, col) : buildDueDateCell(sheet, row, sourceIdx, col));
      } else if (sheet.name === "Week planning" && col === "Timeframes") {
        td.appendChild(buildWeekTimesLinkCell(row));
      } else if (sheet.name === "Road Map - Pending" && col === "Space") {
        td.appendChild(buildSpaceLine(sheet, row, sourceIdx, col, tr));
      } else if (sheet.name === "Road Map - Pending" && col === "Key milestones") {
        td.appendChild(buildCollapsibleMilestonesCell(sheet, row, sourceIdx, col));
      } else if (isComputedColumn(sheet, col)) {
        td.appendChild(buildComputedCell(sheet, row, col));
      } else {
        td.appendChild(buildEditableCell(sheet, row, sourceIdx, col));
      }
      tr.appendChild(td);
    });

    var tdActions = document.createElement("td");
    if (hasActionsColumn(sheet)) {
      tdActions.dataset.col = "Transforms";
      tdActions.dataset.label = "Transforms";
      styleCompactCell(tdActions, "Transforms");
      tdActions.appendChild(buildActionsCell(sheet, row, sourceIdx));
      tr.appendChild(tdActions);
    }

    if (sheet.name === "Summary") registerSummaryDrag(tr, row);
    if (sheet.name === "Week planning" && !sortState[sheet.name]) {
      var wdate = dateOnlyOf(row["Date/Day"]);
      registerDragRow(tr, "W|" + (wdate || "none"), row, function () { return sheet.rows; }, afterMoveSave);
    }

    return tr;
  }

  // execCommand("insertText", false, "\n") can normalize an inserted
  // newline into a <br> element in some browsers' contenteditable
  // implementation. That's fine while the cursor is still inside the
  // cell (a <br> still displays as a line break), but <br> elements
  // contribute nothing to .textContent - so on blur the line break
  // silently disappeared. insertTextAtCursor manually inserts a real
  // text node instead, so the newline is guaranteed to be literal text
  // (CSS white-space:pre-wrap on .cell-editable renders it as a line
  // break either way) and survives being read back out.
  function insertTextAtCursor(text) {
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    var range = sel.getRangeAt(0);
    range.deleteContents();
    var node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.setEndAfter(node);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  // Defense in depth: even with insertTextAtCursor above, walk the
  // actual DOM (rather than trusting .textContent) so that any stray
  // <br> or block element - from autocorrect, drag-and-drop, or any
  // other browser-specific contenteditable quirk - is still correctly
  // converted to a literal "\n" instead of silently vanishing.
  function extractPlainText(el) {
    var parts = [];
    function walk(node) {
      if (node.nodeType === 3) {
        parts.push(node.nodeValue);
      } else if (node.nodeType === 1) {
        var tag = node.tagName;
        if (tag === "BR") {
          parts.push("\n");
          return;
        }
        var isBlock = (tag === "DIV" || tag === "P");
        if (isBlock && parts.length > 0) parts.push("\n");
        var children = node.childNodes;
        for (var i = 0; i < children.length; i++) walk(children[i]);
      }
    }
    var topChildren = el.childNodes;
    for (var j = 0; j < topChildren.length; j++) walk(topChildren[j]);
    return parts.join("");
  }

  // Opens the Spacetime page at one Space's group (phone: that Space's
  // page; desktop: scrolls to its title and highlights it).
  function goToSpacetimeForSpace(spaceName) {
    var idx = workbook.findIndex(function (sh) { return sh.name === "Summary"; });
    if (idx === -1) return;
    var sheet = workbook[idx];
    var target = String(spaceName || "").trim();
    clearSheetFilters(sheet.name);
    delete sortState[sheet.name];
    selectedSheetIndex = idx;
    persistSelectedSheet();
    expandedSummarySpaces.add(target);
    if (isSingleTaskSwipeMode(sheet)) {
      var pages = getSwipePages(sheet, getFilteredSortedRows(sheet));
      for (var p = 0; p < pages.length; p++) {
        if (pages[p].some(function (item) { return String((item.row && item.row.Space) || "").trim() === target; })) {
          currentTaskIndexBySheet[sheet.name] = p;
          break;
        }
      }
    }
    renderAll();
    centerActiveNavButton();
    setTimeout(function () {
      var titles = tableBodyEl.querySelectorAll("tr.summary-space-title");
      for (var i = 0; i < titles.length; i++) {
        if (titles[i].dataset.space === target) {
          centerInTableScroller(titles[i]);
          titles[i].classList.add("row-highlight");
          (function (el) { setTimeout(function () { el.classList.remove("row-highlight"); }, 2200); })(titles[i]);
          break;
        }
      }
    }, 60);
  }

  // Spaces used to be shown by date. Now the order is yours (drag to
  // move), so the first time this version runs the current date order
  // (Life Ends, then Life began; undated last) becomes the stored order.
  function migrateSpacesOrderOnce() {
    try {
      if (localStorage.getItem(STORAGE_SPACES_ORDER_KEY)) return;
      var road = workbook.find(function (sh) { return sh.name === "Road Map - Pending"; });
      if (road && Array.isArray(road.rows) && road.rows.length > 1) {
        var key = function (r, c) { var ms = dateToUtcMs(r && r[c]); return ms === null ? Infinity : ms; };
        var tagged = road.rows.map(function (r, i) { return { r: r, i: i }; });
        tagged.sort(function (a, b) {
          var d = key(a.r, "Life Ends") - key(b.r, "Life Ends");
          if (d !== 0 && !isNaN(d)) return d;
          d = key(a.r, "Life began") - key(b.r, "Life began");
          if (d !== 0 && !isNaN(d)) return d;
          return a.i - b.i;
        });
        road.rows = tagged.map(function (t) { return t.r; });
        saveWorkbook();
      }
      localStorage.setItem(STORAGE_SPACES_ORDER_KEY, "1");
    } catch (e) { /* ignore */ }
  }

  /* ---------------------------------------------------------
     Drag to reorder
     ---------------------------------------------------------
     A small handle (three bars) on a row: press it and drag up/down,
     release to drop. Rows can only be dropped among rows of the same
     "group" (e.g. the same day on TimesX7), so a drag can never move a
     task to another day / status / Space. The order is saved by moving
     the real row inside the stored list. */
  var dragRegistry = new WeakMap();
  var dragState = null;

  function registerDragRow(tr, group, row, getArr, afterMove) {
    dragRegistry.set(tr, { group: group, row: row, getArr: getArr, afterMove: afterMove });
    tr.classList.add("drag-row");
  }

  function moveRowInArray(arr, src, target, after) {
    if (!Array.isArray(arr) || src === target) return false;
    var si = arr.indexOf(src);
    if (si === -1 || arr.indexOf(target) === -1) return false;
    arr.splice(si, 1);
    var ti = arr.indexOf(target);
    arr.splice(after ? ti + 1 : ti, 0, src);
    return true;
  }

  function afterMoveSave() { saveWorkbook(); renderAll(); }
  function afterMoveSummary() { refreshSummarySheet(workbook); saveWorkbook(); renderAll(); }

  // "Order" button: shows / hides the drag handles on every page at once.
  function toggleOrderMode() {
    var on = !document.body.classList.contains("order-mode");
    document.body.classList.toggle("order-mode", on);
    var btn = document.getElementById("btnOrder");
    btn.classList.toggle("btn-primary", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.title = on ? "Order mode is ON - tap to hide the drag handles" : "Show the drag handles to reorder rows";
  }

  function buildDragHandle() {
    var h = document.createElement("button");
    h.type = "button";
    h.className = "drag-handle";
    h.textContent = "\u2261";
    h.setAttribute("aria-label", "Drag to move");
    h.title = "Press and drag to move";
    h.addEventListener("pointerdown", onDragHandleDown);
    // a drag must never also count as a tap on the row
    h.addEventListener("click", function (e) { e.stopPropagation(); });
    return h;
  }

  function onDragHandleDown(e) {
    if (dragState) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    var handle = e.currentTarget;
    var tr = handle.closest ? handle.closest("tr") : null;
    var info = tr ? dragRegistry.get(tr) : null;
    if (!info) return;
    e.preventDefault();
    dragState = { tr: tr, info: info, handle: handle, pointerId: e.pointerId, y: e.clientY, target: null, after: false, raf: 0 };
    try { handle.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    tr.classList.add("drag-source");
    handle.addEventListener("pointermove", onDragMove);
    handle.addEventListener("pointerup", onDragEnd);
    handle.addEventListener("pointercancel", onDragCancel);
    if (window.requestAnimationFrame) dragState.raf = window.requestAnimationFrame(dragScrollLoop);
  }

  function dragCandidates() {
    var all = tableBodyEl.querySelectorAll("tr.drag-row");
    var out = [];
    for (var i = 0; i < all.length; i++) {
      var inf = dragRegistry.get(all[i]);
      if (inf && inf.group === dragState.info.group) out.push(all[i]);
    }
    return out;
  }

  function updateDropTarget() {
    if (!dragState) return;
    var cands = dragCandidates();
    cands.forEach(function (c) { c.classList.remove("drop-before", "drop-after"); });
    var target = null, after = false, last = null;
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (c === dragState.tr) continue;
      last = c;
      var r = c.getBoundingClientRect();
      if (r.top + r.height / 2 > dragState.y) { target = c; break; }
    }
    if (!target && last) { target = last; after = true; }
    dragState.target = target;
    dragState.after = after;
    if (target) target.classList.add(after ? "drop-after" : "drop-before");
  }

  function dragScrollLoop() {
    if (!dragState) return;
    var y = dragState.y;
    // The content area (not the page) scrolls; scroll it when the finger is near its top / bottom edge.
    var scroller = tableScrollerEl;
    var top = 0, bottom = window.innerHeight || 0;
    if (scroller && scroller.getBoundingClientRect) {
      var r = scroller.getBoundingClientRect();
      if (r.height > 0) { top = r.top; bottom = r.bottom; }
    }
    var target = scroller || window;
    if (y < top + 70) target.scrollBy(0, -14);
    else if (bottom && y > bottom - 70) target.scrollBy(0, 14);
    updateDropTarget();
    dragState.raf = window.requestAnimationFrame(dragScrollLoop);
  }

  function onDragMove(e) {
    if (!dragState) return;
    dragState.y = e.clientY;
    updateDropTarget();
  }

  function endDragCleanup() {
    if (!dragState) return;
    var st = dragState;
    dragState = null;
    if (st.raf && window.cancelAnimationFrame) window.cancelAnimationFrame(st.raf);
    st.handle.removeEventListener("pointermove", onDragMove);
    st.handle.removeEventListener("pointerup", onDragEnd);
    st.handle.removeEventListener("pointercancel", onDragCancel);
    try { st.handle.releasePointerCapture(st.pointerId); } catch (err) { /* ignore */ }
    st.tr.classList.remove("drag-source");
    var all = tableBodyEl.querySelectorAll("tr.drop-before, tr.drop-after");
    for (var i = 0; i < all.length; i++) all[i].classList.remove("drop-before", "drop-after");
    return st;
  }

  function onDragEnd(e) {
    if (dragState) { dragState.y = e.clientY; updateDropTarget(); }
    var st = endDragCleanup();
    if (!st || !st.target) return;
    var tInfo = dragRegistry.get(st.target);
    if (!tInfo) return;
    if (moveRowInArray(st.info.getArr(), st.info.row, tInfo.row, st.after)) {
      (st.info.afterMove || afterMoveSave)();
    }
  }

  function onDragCancel() { endDragCleanup(); }

  // Spacetime: tasks move among the tasks of the same Space and status.
  function registerSummaryDrag(tr, row) {
    if (sortState["Summary"]) return false;
    var d = dailySheet();
    var dr = (d && typeof row._dailyIdx === "number") ? d.rows[row._dailyIdx] : null;
    if (!dr) return false;
    registerDragRow(tr, "S|" + String(row.Space || "") + "|" + String(row.Timing || ""), dr, function () { var dd = dailySheet(); return dd ? dd.rows : []; }, afterMoveSummary);
    return true;
  }

  // Spaces page: every Space is one collapsed line - "+  Space  [name]" -
  // and the + opens that Space's other rows (Time, life dates, Transforms).
  // Collapsed by default; a Space with no name yet starts open so a new
  // row can be filled in. Open/closed is remembered while the app is open.
  var expandedSpaceRows = new WeakSet();

  function buildSpaceLine(sheet, row, sourceIdx, col, tr) {
    var line = document.createElement("div");
    line.className = "space-line";

    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "space-toggle";
    var label = document.createElement("span");
    label.className = "space-line-label";
    label.textContent = displayColumnLabel(sheet, col);

    if (!String(row[col] || "").trim()) expandedSpaceRows.add(row);

    // Small "Began ... Ends ..." line under the name box, shown while the
    // Space is collapsed so the life dates are visible without opening it.
    var dates = document.createElement("div");
    dates.className = "space-dates";
    function paintDates() {
      var b = String(row["Life began"] || "").trim();
      var e = String(row["Life Ends"] || "").trim();
      dates.replaceChildren();
      dates.hidden = !(b || e);
      var sp = document.createElement("span");
      sp.className = "space-date-item";
      sp.textContent = (b + " \u2014 " + e).trim();
      dates.appendChild(sp);
    }

    function paint() {
      paintDates();
      var open = expandedSpaceRows.has(row);
      tr.classList.toggle("roadmap-collapsed", !open);
      btn.textContent = open ? "\u2212" : "+";
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      btn.setAttribute("aria-label", open ? "Hide the details of this Space" : "Show the details of this Space");
      btn.title = open ? "Tap to hide the details" : "Tap to show the details";
    }
    btn.addEventListener("click", function () {
      if (expandedSpaceRows.has(row)) expandedSpaceRows.delete(row);
      else expandedSpaceRows.add(row);
      paint();
    });
    paint();

    line.appendChild(btn);
    line.appendChild(label);
    var navCell = buildSpaceNavCell(sheet, row, sourceIdx, col);
    if (!sortState[sheet.name]) {
      registerDragRow(tr, "spaces", row, function () { return sheet.rows; }, afterMoveSave);
      var navWrap = document.createElement("div");
      navWrap.className = "drag-cell-wrap";
      navWrap.appendChild(navCell);
      navWrap.appendChild(buildDragHandle());
      line.appendChild(navWrap);
    } else {
      line.appendChild(navCell);
    }
    var block = document.createElement("div");
    block.className = "space-block";
    block.appendChild(line);
    block.appendChild(dates);
    return block;
  }

  // Spaces page "Space" cell: a single tap opens that Space on Spacetime;
  // a quick double-tap edits the name. An empty Space name is edited
  // straight away (new rows).
  function buildSpaceNavCell(sheet, row, sourceIdx, col) {
    var div = buildEditableCell(sheet, row, sourceIdx, col);
    var tapTimer = null;
    function lockIfNamed() {
      var named = String(row[col] || "").trim() !== "";
      div.contentEditable = named ? "false" : "true";
      div.classList.toggle("space-nav", named);
      div.title = named ? "Tap: open on Times. Double-tap: rename" : "";
    }
    lockIfNamed();
    div.addEventListener("click", function () {
      if (div.contentEditable === "true") return;
      if (tapTimer) {
        clearTimeout(tapTimer);
        tapTimer = null;
        div.contentEditable = "true";
        div.classList.remove("space-nav");
        div.focus();
        return;
      }
      var name = row[col];
      tapTimer = setTimeout(function () { tapTimer = null; goToSpacetimeForSpace(name); }, 260);
    });
    div.addEventListener("blur", lockIfNamed);
    return div;
  }

  // Spaces page: the big Key milestones ("Time") text box is hidden behind
  // a down arrow so more Spaces fit on screen; tap the arrow to expand it
  // (up arrow collapses it again). Expanded state is remembered while the
  // app is open, per row.
  var expandedMilestoneRows = new WeakSet();

  function buildCollapsibleMilestonesCell(sheet, row, sourceIdx, col) {
    var wrap = document.createElement("div");
    wrap.className = "milestones-wrap";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "milestones-toggle";
    var box = buildEditableCell(sheet, row, sourceIdx, col);

    function paint() {
      var open = expandedMilestoneRows.has(row);
      wrap.classList.toggle("collapsed", !open);
      btn.textContent = open ? "\u25B2" : "\u25BC";
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      btn.setAttribute("aria-label", open ? "Hide the text box" : "Show the text box");
      btn.title = open ? "Tap to hide" : "Tap to show";
      btn.classList.toggle("has-content", !!String(row[col] || "").trim());
    }
    btn.addEventListener("click", function () {
      if (expandedMilestoneRows.has(row)) expandedMilestoneRows.delete(row);
      else expandedMilestoneRows.add(row);
      paint();
    });
    box.addEventListener("input", function () { btn.classList.toggle("has-content", !!box.textContent.trim()); });
    box.addEventListener("blur", function () { btn.classList.toggle("has-content", !!String(row[col] || "").trim()); });

    wrap.appendChild(btn);
    wrap.appendChild(box);
    paint();
    return wrap;
  }

  function buildEditableCell(sheet, row, sourceIdx, col) {
    var div = document.createElement("div");
    var large = (col === "Timeframe/Meeting" || col === "Next Timeframes");
    div.className = "cell-editable" + (large ? " cell-large" : "");
    div.contentEditable = "true";
    div.dataset.col = col;

    var rawVal = row[col] || "";
    setCellDisplay(div, col, rawVal, false);

    div.addEventListener("focus", function () {
      setCellDisplay(div, col, rawVal, true);
    });

    div.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        insertTextAtCursor("\n");
      }
    });

    // Only plain typed/pasted text is ever accepted. Dropped content
    // (which can carry rich HTML) and rich-text formatting commands are
    // blocked, so nothing but text can enter a cell.
    div.addEventListener("drop", function (e) { e.preventDefault(); });
    div.addEventListener("beforeinput", function (e) {
      var t = e.inputType || "";
      if (t === "insertFromDrop" || t === "insertFromPasteAsQuotation" || t.indexOf("format") === 0) {
        e.preventDefault();
      }
    });

    div.addEventListener("paste", function (e) {
      e.preventDefault();
      var text = (e.clipboardData || window.clipboardData).getData("text/plain");
      text = sanitizeTyped(text);
      insertTextAtCursor(text);
    });

    div.addEventListener("blur", function () {
      var text = sanitizeTyped(extractPlainText(div)).trim();
      var changed = text !== String(row[col] || "");
      row[col] = text;
      rawVal = text;
      setCellDisplay(div, col, text, false);
      // Tapping in and out of a cell without changing it must cost nothing:
      // no save, no redraw.
      if (!changed) return;
      saveWorkbook();
      refreshPillDependentUI(sheet, col);
    });

    return div;
  }

  function setCellDisplay(div, col, value, editing) {
    if (col === "Space") {
      // Space cells: gray box with the Space's colour strip on the left.
      Array.prototype.slice.call(div.classList).forEach(function (c) {
        if (c === "space-box" || /^space-color-\d+$/.test(c)) div.classList.remove(c);
      });
      var scc = spaceColorClass(value);
      if (scc) { div.classList.add("space-box"); div.classList.add(scc); }
      div.textContent = value;
      return;
    }
    if (editing) {
      div.textContent = value;
      return;
    }
    if (col === "Demand") {
      var pc = priorityPillClass(value);
      if (pc && value.trim().length > 0) {
        div.replaceChildren();
        var span = document.createElement("span");
        span.className = "pill " + pc;
        span.textContent = value;
        div.appendChild(span);
        return;
      }
    }
    div.textContent = value;
  }

  // After one cell was edited: refresh only what depends on it. The whole table is NOT
  // rebuilt (that was the main cause of lag when moving between cells on a long page).
  function refreshPillDependentUI(sheet, col) {
    // 1. The edited column's filter list (it may have a new distinct value).
    var heads = tableHeadEl.querySelectorAll(".filter-row th");
    var ci = sheet.columns.indexOf(col);
    var sel = (ci !== -1 && heads[ci]) ? heads[ci].querySelector(".filter-select") : null;
    if (sel && typeof sel._refreshOptions === "function") sel._refreshOptions();
    // 2. The rows only need redrawing when this page is filtered/sorted (the edit may
    //    move the row), or when the phone view groups its task numbers by Space.
    var sf = getSheetFilters(sheet.name);
    var filtered = sheet.columns.some(function (c) { var f = sf[c]; return f && (f.text || f.select); });
    var needsBody = filtered || !!sortState[sheet.name] || isSingleTaskSwipeMode(sheet);
    if (needsBody) renderTableBody(sheet);
  }

  function buildStatusCell(sheet, row, sourceIdx) {
    var select = document.createElement("select");
    select.className = "status-select " + statusClass(row["Timing"] || "");
    STATUS_OPTIONS.forEach(function (opt) {
      var o = document.createElement("option");
      o.value = opt;
      o.textContent = opt === "" ? "Select timing" : opt;
      select.appendChild(o);
    });
    select.value = row["Timing"] || "";
    select.addEventListener("change", function () {
      var newVal = select.value;
      if (sheet.name === "Daily planning - All tasks" && newVal === "Complete") {
        row["Timing"] = "Complete";
        moveRowToSheet(sheet, sourceIdx, "Completed tasks", true);
        return;
      }
      row["Timing"] = newVal;
      select.className = "status-select " + statusClass(newVal);
      saveWorkbook();
    });
    return select;
  }

  function buildDueDateCell(sheet, row, sourceIdx, col) {
    var input = document.createElement("input");
    input.type = "text";
    input.className = "due-date-input";
    input.readOnly = true;
    input.value = row[col] || "";
    input.placeholder = "";

    function mmddyyyyToIso(v) {
      var m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v);
      if (!m) return "";
      return m[3] + "-" + m[1] + "-" + m[2];
    }
    function isoToMmddyyyy(v) {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
      if (!m) return "";
      return m[2] + "/" + m[3] + "/" + m[1];
    }

    var pickerOpenedAt = 0;
    function openPicker() {
      pickerOpenedAt = Date.now();
      if (typeof input.showPicker === "function") {
        try { input.showPicker(); } catch (e) { /* ignore */ }
      }
    }

    function activate() {
      // focus and click both call this; re-running it while the picker
      // is already open resets the control and closes the calendar.
      // Once a date was picked the box stays focused as a date input, so a
      // LATER tap must open the calendar again (a double call within one
      // tap, focus + click, must not).
      if (input.type === "date") { if (Date.now() - pickerOpenedAt > 400) openPicker(); return; }
      input.readOnly = false;
      input.type = "date";
      var iso = mmddyyyyToIso(row[col] || "");
      input.value = iso;
      // Time Zero on cannot be later than the project's Life Ends.
      var limit = (sheet.name === "Daily planning - All tasks" && col === "Time Zero on") ? lifeEndFor(row.Space) : null;
      if (limit) input.max = mmddyyyyToIsoStr(limit.str);
      openPicker();
    }

    input.addEventListener("focus", activate);
    input.addEventListener("click", activate);

    input.addEventListener("change", function () {
      var mmddyyyy = isoToMmddyyyy(input.value);
      if (mmddyyyy && sheet.name === "Daily planning - All tasks" && col === "Time Zero on") {
        var lim = lifeEndFor(row.Space);
        var pickedMs = dateToUtcMs(mmddyyyy);
        if (lim && pickedMs !== null && pickedMs > lim.ms) {
          input.value = mmddyyyyToIso(row[col] || "");
          warnPastLifeEnd(row.Space, lim);
          return;
        }
      }
      row[col] = mmddyyyy;
      if (sheet.name === "Road Map - Pending") row["Life span"] = roadMapDuration(row["Life began"], row["Life Ends"]);
      saveWorkbook();
      // Do NOT re-render the table here: iOS fires "change" as soon as the
      // calendar opens (pre-selecting today) and again as the wheel moves,
      // and rebuilding the table would destroy this input and close the
      // picker. Update the calculated Life span cell in place instead;
      // the TimesX7 sync runs when the cell loses focus (see focusout).
      if (sheet.name === "Road Map - Pending") {
        var tr = input.closest("tr");
        var spanCell = tr && tr.querySelector('td[data-col="Life span"] .cell-readonly');
        if (spanCell) spanCell.textContent = row["Life span"] || "";
      }
    });

    input.addEventListener("blur", function () {
      input.type = "text";
      input.readOnly = true;
      input.value = row[col] || "";
    });

    return withDateReset(input, function () {
      row[col] = "";
      if (sheet.name === "Road Map - Pending") row["Life span"] = roadMapDuration(row["Life began"], row["Life Ends"]);
    });
  }

  // The stored value keeps the weekday ("Thu, 09/24/2026") so existing
  // backups and grouping keep working, but only the date is displayed.
  function weekDateOnly(v) {
    var m = /\d{1,2}\/\d{1,2}\/\d{4}/.exec(String(v || ""));
    return m ? m[0] : String(v || "");
  }

  // Sets (or clears) a TimesX7 row's time. For a recurring (Demand 99)
  // task, giving a time to a day that had none gives it to all of the
  // task's days that have none; after that each day is edited on its own.
  function setWeekRowTime(sheet, row, val) {
    function put(r, v) { if (v) r["Time at"] = v; else delete r["Time at"]; }
    var old = String(row["Time at"] || "");
    if (old === val) return false;
    var changedOthers = false;
    var src = findWeekSource(row);
    if (src && src.recurring && !old && val) {
      var text = String(row["Timeframes"] || "").trim();
      sheet.rows.forEach(function (r) {
        if (!r || r === row || String(r["Timeframes"] || "").trim() !== text) return;
        if (r["Time at"]) return;
        var s2 = findWeekSource(r);
        if (s2 && s2.recurring && s2.row === src.row) { put(r, val); changedOthers = true; }
      });
    }
    put(row, val);
    saveWorkbook();
    return true; // the order within the day may change, so the page is redrawn
  }

  // TimesX7's first column shows only the task's TIME (e.g. "6 PM"); the
  // date is the day tile the task sits under. The row's Date/Day is still
  // stored (weekday + date) and a task's date is changed on the Times page
  // ("Time Zero on"). Type a time such as 6 am, 11pm or 18:30; empty it to
  // remove the time. The small round button before it deletes the task.
  function buildWeekDateDayCell(sheet, row, sourceIdx, col) {
    var wrap = document.createElement("div");
    wrap.className = "week-date-wrap";

    // Small radio button: deletes this TimesX7 row and, unless it is a
    // recurring (Demand 99) task, its source row on Times.
    var radio = document.createElement("button");
    radio.type = "button";
    radio.className = "week-radio";
    radio.setAttribute("aria-label", "Delete this task");
    radio.title = "Tap to delete this task";
    var radioColor = spaceColorClass(weekSpaceName(row)); // the task's Space colour
    if (radioColor) radio.classList.add(radioColor);
    radio.addEventListener("click", function () { deleteWeekRowAndSource(sheet, row); });
    wrap.appendChild(radio);

    var box = document.createElement("div");
    box.className = "week-dt";
    wrap.appendChild(box);

    var timeInput = document.createElement("input");
    timeInput.type = "text";
    timeInput.className = "week-dt-time";
    timeInput.placeholder = "time";
    timeInput.maxLength = 40;
    timeInput.value = String(row["Time at"] || "");
    timeInput.setAttribute("aria-label", "Time at (for example 6 pm)");
    box.appendChild(timeInput);

    timeInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); timeInput.blur(); }
    });
    timeInput.addEventListener("blur", function () {
      var val = normalizeTimeAt(sanitizeTyped(timeInput.value));
      timeInput.value = val;
      if (setWeekRowTime(sheet, row, val)) renderTable(); // re-sort the day (and show days that followed)
    });

    return wrap;
  }

  // TimesX7's Times column is display-only ("Space || Time"). Tapping it
  // opens the Times page at that task (found by its Space || Time text and
  // date; if there is no matching task it just opens the Times page).
  function buildWeekTimesLinkCell(row) {
    var div = document.createElement("div");
    div.className = "cell-readonly summary-task-link week-times-link";
    var wtext = String(row["Timeframes"] || "");
    var sepAt = wtext.indexOf(" || ");
    // The Space's colour is the background of the whole "Space || Time" box.
    var wcls = spaceColorClass(sepAt === -1 ? wtext : wtext.slice(0, sepAt));
    if (wcls) div.classList.add(wcls);
    // Only the task text: its Space is the small group title above it.
    div.textContent = sepAt === -1 ? wtext : wtext.slice(sepAt + 4);
    div.title = "Tap to open this task on the Time page";
    var weekWrap = null;
    if (!sortState["Week planning"]) {
      weekWrap = document.createElement("div");
      weekWrap.className = "drag-cell-wrap";
      weekWrap.appendChild(div);
      weekWrap.appendChild(buildDragHandle());
    }
    div.tabIndex = 0;
    div.setAttribute("role", "button");
    function open() {
      var src = findWeekSource(row);
      var daily = dailySheet();
      var idx = (src && daily) ? daily.rows.indexOf(src.row) : -1;
      // No exact match (e.g. its date changed on Time): still open the Time row with the same
      // text, never "whatever task the Time page showed last".
      if (idx === -1 && daily) idx = findDailyIndexByText(row, daily);
      if (idx !== -1) {
        goToDailyTaskFromSummary(idx);
      } else {
        var di = workbook.findIndex(function (s) { return s.name === "Daily planning - All tasks"; });
        if (di !== -1) goToSheetIndex(di);
      }
    }
    div.addEventListener("click", open);
    div.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
    });
    return weekWrap || div;
  }

  // TimesX7 radio: removes the TimesX7 row; for a normal task also removes
  // its source row on Times (and so on NextIn-style copies are untouched).
  // A recurring Demand 99 task stays on Times - only this day is removed.
  function deleteWeekRowAndSource(sheet, row) {
    var idx = sheet.rows.indexOf(row);
    if (idx === -1) return;
    var src = findWeekSource(row);
    if (src && !src.recurring) {
      if (!window.confirm("Delete this task from Spacetime and from the Time page?")) return;
      var daily = dailySheet();
      var di = daily.rows.indexOf(src.row);
      if (di !== -1) daily.rows.splice(di, 1);
      currentTaskIndexBySheet = newMap();
      refreshSummarySheet(workbook);
    }
    if (src && src.recurring) {
      // Completed for this day: remember it so neither Refresh nor the daily
      // sync brings the day back (the task itself stays on Times).
      var doneKey = "T|" + dateOnlyOf(row["Date/Day"]) + "|" + String(row["Timeframes"] || "").trim();
      if (!Array.isArray(sheet.done)) sheet.done = [];
      if (sheet.done.indexOf(doneKey) === -1 && sheet.done.length < WEEK_DONE_MAX) sheet.done.push(doneKey);
    }
    sheet.rows.splice(idx, 1);
    saveWorkbook();
    renderAll();
  }

  // Read-only cell for the Road Map's Life span column: always
  // recomputed from the row's current Life began/Life Ends rather than
  // trusted as stored data, so it can never drift out of sync with
  // those two fields.
  function buildDurationCell(row) {
    var div = document.createElement("div");
    div.className = "cell-readonly";
    row["Life span"] = roadMapDuration(row["Life began"], row["Life Ends"]);
    div.textContent = row["Life span"];
    div.title = "Calculated from Life began and Life Ends";
    return div;
  }

  // Dispatches a computed (read-only) column to the right builder.
  function buildComputedCell(sheet, row, col) {
    if (sheet.name === "Road Map - Pending" && col === "Life span") return buildDurationCell(row);
    if (sheet.name === "Summary" && col === "Time") return buildSummaryTaskLinkCell(row);
    if (sheet.name === "Summary" && col === "Date") return buildSummaryDateInput(row);
    var div = document.createElement("div");
    div.className = "cell-readonly";
    div.textContent = row[col] || "";
    div.title = "Generated automatically from Daily planning";
    return div;
  }

  // Summary's Time cell (desktop/tablet table view): tapping/clicking
  // it jumps straight to that same time's row on Daily planning - All
  // tasks, since Summary itself has no editable fields of its own.
  function buildSummaryTaskLinkCell(row) {
    var div = document.createElement("div");
    div.className = "cell-readonly summary-task-link week-times-link";
    var sc1 = spaceColorClass(row.Space);
    if (sc1) div.classList.add(sc1);
    div.textContent = row["Time"] || "";
    div.title = "Tap to open this time on Daily planning";
    div.tabIndex = 0;
    var summaryWrap = null;
    if (!sortState["Summary"]) {
      summaryWrap = document.createElement("div");
      summaryWrap.className = "drag-cell-wrap";
      summaryWrap.appendChild(div);
      summaryWrap.appendChild(buildDragHandle());
    }
    div.setAttribute("role", "button");
    div.addEventListener("click", function () {
      if (typeof row._dailyIdx === "number") goToDailyTaskFromSummary(row._dailyIdx);
    });
    div.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (typeof row._dailyIdx === "number") goToDailyTaskFromSummary(row._dailyIdx);
      }
    });
    return summaryWrap || div;
  }

  // Jumps from a Summary row to the matching row on Daily planning - All
  // tasks: switches to that page, clears any filter/sort there that could
  // otherwise hide the target row, and scrolls to/highlights it (desktop)
  // or lands on its single-task swipe page (phone width).
  function goToDailyTaskFromSummary(dailyRowIdx) {
    var dailySheetIdx = workbook.findIndex(function (s) { return s.name === "Daily planning - All tasks"; });
    if (dailySheetIdx === -1) return;
    var dailySheet = workbook[dailySheetIdx];
    if (dailyRowIdx < 0 || dailyRowIdx >= dailySheet.rows.length) return;

    clearSheetFilters(dailySheet.name);
    delete sortState[dailySheet.name];

    selectedSheetIndex = dailySheetIdx;
    persistSelectedSheet();

    if (isSingleTaskSwipeMode(dailySheet)) {
      var pages = getSwipePages(dailySheet, getFilteredSortedRows(dailySheet));
      for (var p = 0; p < pages.length; p++) {
        if (pages[p].some(function (item) { return item.idx === dailyRowIdx; })) {
          currentTaskIndexBySheet[dailySheet.name] = p;
          break;
        }
      }
    }

    renderAll();
    centerActiveNavButton();

    setTimeout(function () {
      flushPendingRows();
      var tr = tableBodyEl.querySelector('tr[data-source-idx="' + dailyRowIdx + '"]');
      if (tr) {
        centerInTableScroller(tr);
        tr.classList.add("row-highlight");
        setTimeout(function () { tr.classList.remove("row-highlight"); }, 1800);
      }
    }, 80);
  }

  function buildActionsCell(sheet, row, sourceIdx) {
    var wrap = document.createElement("div");
    wrap.className = "actions-cell";

    var copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "row-btn copy";
    copyBtn.textContent = "Copy";
    copyBtn.addEventListener("click", function () {
      copyRow(sheet, sourceIdx);
    });
    wrap.appendChild(copyBtn);

    var moveTarget = hasOwn(MOVE_TARGETS, sheet.name) ? MOVE_TARGETS[sheet.name] : null;
    if (moveTarget) {
      var moveBtn = document.createElement("button");
      moveBtn.type = "button";
      moveBtn.className = "row-btn move";
      moveBtn.textContent = "Move";
      moveBtn.addEventListener("click", function () {
        moveRowToSheet(sheet, sourceIdx, moveTarget, false, true);
      });
      wrap.appendChild(moveBtn);
    }

    if (sheet.name === "Road Map - Pending") {
      var createTasksBtn = document.createElement("button");
      createTasksBtn.type = "button";
      createTasksBtn.className = "row-btn create-tasks";
      createTasksBtn.textContent = "Create Times";
      createTasksBtn.addEventListener("click", function () {
        createDailyTaskFromRoadMap(row);
      });
      wrap.appendChild(createTasksBtn);
    }

    var delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "row-btn delete";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", function () {
      if (sheet.name === "Road Map - Pending") {
        deleteSpaceWithTasks(sheet, sourceIdx);
        return;
      }
      if (window.confirm("Delete this row from the local portal?")) {
        sheet.rows.splice(sourceIdx, 1);
        saveWorkbook();
        renderTable();
      }
    });
    wrap.appendChild(delBtn);

    return wrap;
  }

  /* ---------------------------------------------------------
     Deleting a Space also deletes its tasks
     --------------------------------------------------------- */
  // Deleting a row on the Spaces page removes the Space and every task
  // that belongs to it: rows on Times, NextIn and NoSpace whose Space
  // matches (same trimmed, exact-case match that Spacetime groups by).
  // Spacetime is rebuilt from Times, so it follows automatically.
  // Safeguards: a Space with no name deletes only its own row (otherwise
  // every task without a Space would be wiped), and if another Spaces row
  // has the same name the Space still exists, so its tasks are kept.
  function deleteSpaceWithTasks(sheet, sourceIdx) {
    var name = String((sheet.rows[sourceIdx] && sheet.rows[sourceIdx].Space) || "").trim();
    var duplicate = name !== "" && sheet.rows.some(function (r, i) {
      return i !== sourceIdx && String((r && r.Space) || "").trim() === name;
    });
    var cascade = name !== "" && !duplicate;
    var targets = [];
    if (cascade) {
      TASK_SHEET_NAMES.forEach(function (n) {
        var t = workbook.find(function (x) { return x.name === n; });
        if (!t) return;
        var count = t.rows.filter(function (r) { return String((r && r.Space) || "").trim() === name; }).length;
        targets.push({ sheet: t, count: count });
      });
    }
    var msg;
    if (cascade) {
      var label = { "Daily planning - All tasks": "Time", "Completed tasks": "NoSpace" };
      msg = 'Delete space "' + name + '"?\n\nThis permanently deletes:\n- this row on Spaces';
      targets.forEach(function (t) { msg += "\n- " + t.count + " row(s) on " + label[t.sheet.name]; });
      msg += "\n\nTimes updates automatically. This cannot be undone - Export a backup first if unsure.";
    } else if (duplicate) {
      msg = 'Delete this row from Spaces?\n\nAnother Spaces row is also named "' + name + '", so its tasks are kept.';
    } else {
      msg = "Delete this row from the local portal?";
    }
    if (!window.confirm(msg)) return;
    sheet.rows.splice(sourceIdx, 1);
    targets.forEach(function (t) {
      t.sheet.rows = t.sheet.rows.filter(function (r) { return String((r && r.Space) || "").trim() !== name; });
    });
    currentTaskIndexBySheet = newMap();
    refreshSummarySheet(workbook);
    saveWorkbook();
    renderAll();
  }

  /* ---------------------------------------------------------
     Row operations
     --------------------------------------------------------- */
  function copyRow(sheet, sourceIdx) {
    if (sheet.rows.length >= MAX_ROWS) {
      window.alert("Row limit reached for this sheet.");
      return;
    }
    var copy = deepClone(sheet.rows[sourceIdx]);
    sheet.rows.splice(sourceIdx + 1, 0, copy);
    saveWorkbook();
    renderTable();
  }

  // Splits a Key milestones cell into individual milestone items, so each
  // one becomes its own task. Handles milestones typed on separate lines
  // (each optionally prefixed with "1.", "1)", "-", "*", etc.) as well as
  // a single line containing several inline numbered items like
  // "1. Abc 2. Jjjd 3. Kkr". A milestone with no numbering/bullets at all
  // is treated as one single item, same as before this feature existed.
  function splitMilestoneItems(text) {
    var raw = (text || "").toString();
    if (!raw.trim()) return [];
    var normalized = raw.replace(/\r\n|\r/g, "\n");
    // Break inline numbered items apart onto their own line by inserting
    // a line break before any numbered marker that isn't already at the
    // very start of the text.
    normalized = normalized.replace(/(?!^)(\s+)(\d{1,3}\s*[.)])/g, "\n$2");
    var items = [];
    normalized.split("\n").forEach(function (line) {
      var cleaned = line
        .replace(/^\s*[-*\u2022]\s*/, "")
        .replace(/^\s*\d{1,3}\s*[.)]\s*/, "")
        .trim();
      if (cleaned) items.push(cleaned);
    });
    return items;
  }

  // Spins a Road Map row's Space + Key milestones off into new rows on
  // Daily planning, dated today - one timeframe per milestone item, so a
  // list of milestones can be turned into individually trackable
  // timeframes without retyping them.
  function createDailyTaskFromRoadMap(roadRow) {
    var project = sanitizeCell(roadRow.Space, MAX_CELL_LEN).trim();
    var items = splitMilestoneItems(roadRow["Key milestones"]);
    if (!project || items.length === 0) {
      window.alert("Add both a Space and Key milestones value before creating times.");
      return;
    }
    var dailySheet = workbook.find(function (s) { return s.name === "Daily planning - All tasks"; });
    if (!dailySheet) return;
    var dailyLabel = shortSheetName(dailySheet);
    var room = MAX_ROWS - dailySheet.rows.length;
    if (room <= 0) {
      window.alert("Row limit reached for " + dailyLabel + ".");
      return;
    }
    var toCreate = items.slice(0, room);
    toCreate.forEach(function (milestone) {
      dailySheet.rows.push(blankTaskRow({ Date: todayLocalMMDDYYYY(), Space: project, "Timeframe/Meeting": milestone }));
    });
    saveWorkbook();
    var msg = toCreate.length === 1 ? ("1 time created in " + dailyLabel + ".") : (toCreate.length + " times created in " + dailyLabel + ".");
    if (toCreate.length < items.length) msg += " (" + (items.length - toCreate.length) + " skipped - row limit reached.)";
    window.alert(msg);
  }

  function moveRowToSheet(sourceSheet, sourceIdx, targetSheetName, forceComplete, insertAtBottom) {
    var row = sourceSheet.rows[sourceIdx];
    var targetSheet = workbook.find(function (s) { return s.name === targetSheetName; });
    if (!targetSheet) return;
    sourceSheet.rows.splice(sourceIdx, 1);
    var newRow = {};
    targetSheet.columns.forEach(function (col) {
      newRow[col] = row[col] !== undefined ? row[col] : "";
    });
    if (forceComplete) newRow["Timing"] = "Complete";
    if (insertAtBottom) {
      targetSheet.rows.push(newRow);
    } else {
      targetSheet.rows.unshift(newRow);
    }
    saveWorkbook();
    renderTable();
  }

  function handleAddRow() {
    var sheet = currentSheet();
    if (isComputedSheet(sheet)) {
      window.alert(shortSheetName(sheet) + " is generated automatically from Daily planning and can't be added to directly.");
      return;
    }
    if (sheet.name === "Week planning") return; // no add button on Spacetime
    if (sheet.name === "Quick list") { addStarGroup(sheet); return; }
    if (sheet.rows.length >= MAX_ROWS) {
      window.alert("Row limit reached for this sheet.");
      return;
    }
    var newRow = {};
    sheet.columns.forEach(function (col) { newRow[col] = ""; });
    if (hasDateColumn(sheet)) newRow["Date"] = todayLocalMMDDYYYY();
    if (sheet.name === "Week planning") newRow["Date/Day"] = formatDateDay(new Date());
    sheet.rows.push(newRow);
    saveWorkbook();

    var newIdx = sheet.rows.length - 1;

    // iOS only raises the keyboard for focus() calls made synchronously
    // inside the tap. The new row doesn't exist until after the render
    // below, so focus a throwaway input right now (opening the keyboard),
    // then hand focus to the new row's text box once it's rendered - the
    // keyboard stays up during that hand-off.
    var kbHelper = document.createElement("input");
    kbHelper.type = "text";
    kbHelper.setAttribute("aria-hidden", "true");
    kbHelper.tabIndex = -1;
    kbHelper.className = "kb-helper";
    document.body.appendChild(kbHelper);
    kbHelper.focus({ preventScroll: true });

    // The mobile single-task swipe view only renders whichever one
    // page currentTaskIndexBySheet points at (see renderTableBody) -
    // so without this, the new row lands at the end of the sheet but
    // the view stays parked on the page it was already showing. Jump
    // the swipe position to the new row's page before rendering, so
    // Add Row actually navigates there (mirrors the desktop
    // scroll-to-new-row behavior below).
    if (isSingleTaskSwipeMode(sheet)) {
      var pages = getSwipePages(sheet, getFilteredSortedRows(sheet));
      for (var p = 0; p < pages.length; p++) {
        if (pages[p].some(function (item) { return item.idx === newIdx; })) {
          currentTaskIndexBySheet[sheet.name] = p;
          break;
        }
      }
    }

    renderTable();
    setTimeout(function () {
      flushPendingRows();
      var tr = tableBodyEl.querySelector('tr[data-source-idx="' + newIdx + '"]') ||
        Array.prototype.find.call(tableBodyEl.querySelectorAll("tr"), function (r) {
          return r.dataset.sourceIdx === String(newIdx);
        });
      if (!tr) {
        var rows = tableBodyEl.querySelectorAll("tr");
        for (var i = 0; i < rows.length; i++) {
          if (rows[i].dataset.sourceIdx === String(newIdx)) { tr = rows[i]; break; }
        }
      }
      if (tr) {
        centerInTableScroller(tr);
        tr.classList.add("row-highlight");
        setTimeout(function () { tr.classList.remove("row-highlight"); }, 1800);
        // Prefer a text cell: focusing a calendar input would pop its picker open.
        var focusable = tr.querySelector(".cell-editable") || tr.querySelector("input, select, button");
        if (focusable) focusable.focus({ preventScroll: true });
      }
      if (kbHelper.parentNode) kbHelper.parentNode.removeChild(kbHelper);
    }, 80);
  }

  function handleResetSheet() {
    var sheet = currentSheet();
    if (isComputedSheet(sheet)) {
      // Nothing user-entered here - repurpose Reset as a manual refresh
      // from Daily planning, in case Daily planning changed since Summary
      // was last viewed/recomputed.
      refreshSummarySheet(workbook);
      saveWorkbook();
      renderTable();
      return;
    }
    if (!window.confirm("Clear all rows from this sheet?")) return;
    sheet.rows = [];
    if (sheet.name === "Week planning") delete sheet.done; // forget completed days too
    saveWorkbook();
    clearSheetFilters(sheet.name);
    delete sortState[sheet.name];
    renderTable();
  }

  /* ---------------------------------------------------------
     Daily backup reminder
     --------------------------------------------------------- */
  // Shows/hides the reminder banner. Sets an explicit inline display
  // style in addition to the hidden attribute/property, so visibility
  // never depends on how backup-prompt's own CSS display rule happens
  // to interact with the browser's [hidden] rule.
  function setBackupPromptVisible(visible) {
    if (!backupPromptEl) return;
    backupPromptEl.hidden = !visible;
    backupPromptEl.style.display = visible ? "" : "none";
  }

  // Shows the reminder banner once per calendar day: skipped if a JSON
  // backup has already been exported today, or if the user already
  // tapped "Not today" today. A home-screen web app on iOS has no
  // background execution, so this can't run silently in the background -
  // it can only check and prompt whenever the app is actually opened.
  function maybeShowBackupPrompt() {
    if (!backupPromptEl) return;
    var today = todayLocalMMDDYYYY();
    if (loadLastExportDate() === today) { setBackupPromptVisible(false); return; }
    if (loadLastPromptDismissDate() === today) { setBackupPromptVisible(false); return; }
    setBackupPromptVisible(true);
  }

  function markExportedToday() {
    saveLastExportDate(todayLocalMMDDYYYY());
    setBackupPromptVisible(false);
  }

  function handleBackupPromptExport() {
    handleExportJson();
  }

  function handleBackupPromptDismiss() {
    saveLastPromptDismissDate(todayLocalMMDDYYYY());
    setBackupPromptVisible(false);
  }

  /* ---------------------------------------------------------
     JSON export / import
     --------------------------------------------------------- */
  function downloadJson(json, fileName) {
    var blob = new Blob([json], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Safari can cancel the download if the URL is released at once.
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  function handleExportJson() {
    downloadJson(serializeWorkbook(true), "participant-spaces-and-time-local-backup.json");
    markExportedToday();
  }

  function handleImportFileChosen(e) {
    var input = e.target;
    var file = input.files && input.files[0];
    input.value = "";
    if (!file) return;

    if (file.size > MAX_IMPORT_BYTES) {
      window.alert("Backup file is too large.");
      return;
    }

    var reader = new FileReader();
    reader.onerror = function () {
      window.alert("Could not read selected file.");
    };
    reader.onload = function () {
      var text = reader.result;
      var normalized;
      try {
        var parsed = JSON.parse(text);
        normalized = normalizeWorkbook(parsed);
      } catch (err) {
        window.alert("Import blocked: " + err.message);
        return;
      }
      if (!window.confirm("Import this JSON backup and replace all current local data?")) return;
      workbook = normalized;
      clearWeekAutoAdded();
      selectedSheetIndex = 0;
      filters = newMap();
      sortState = newMap();
      currentTaskIndexBySheet = newMap();
      persistSelectedSheet();
      persistFilters();
      saveWorkbook();
      renderAll();
    };
    reader.readAsText(file);
  }

  /* ============================================================
     MANUAL COLUMN RESIZING
     ============================================================ */
  function applyManualWidths(sheet) {
    var cols = colgroupEl.querySelectorAll("col");
    var headCells = tableHeadEl.querySelectorAll("tr:first-child th");
    sheet.columns.forEach(function (col, i) {
      var saved = manualWidths[widthKey(sheet.name, col)];
      if (saved) {
        if (cols[i]) cols[i].style.width = saved + "px";
        if (headCells[i]) headCells[i].style.width = saved + "px";
      }
    });
    var savedActions = hasActionsColumn(sheet) ? manualWidths[widthKey(sheet.name, ACTIONS_KEY_TOKEN)] : 0;
    if (savedActions) {
      var lastCol = cols[cols.length - 1];
      var lastHead = headCells[headCells.length - 1];
      if (lastCol) lastCol.style.width = savedActions + "px";
      if (lastHead) lastHead.style.width = savedActions + "px";
    }
  }

  function attachResizeHandles(sheet) {
    var handles = tableHeadEl.querySelectorAll(".resize-handle");
    handles.forEach(function (handle) {
      handle.addEventListener("mousedown", function (e) {
        e.preventDefault();
        e.stopPropagation();
        var col = handle.dataset.col;
        var th = handle.parentElement;
        var startX = e.pageX;
        var startWidth = th.getBoundingClientRect().width;
        var colIndex = Array.prototype.indexOf.call(th.parentElement.children, th);
        var colEl = colgroupEl.querySelectorAll("col")[colIndex];

        handle.classList.add("resizing");

        function onMove(ev) {
          var delta = ev.pageX - startX;
          var newWidth = Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(startWidth + delta)));
          th.style.width = newWidth + "px";
          if (colEl) colEl.style.width = newWidth + "px";
        }
        function onUp(ev) {
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          handle.classList.remove("resizing");
          var delta = ev.pageX - startX;
          var finalWidth = Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(startWidth + delta)));
          manualWidths[widthKey(sheet.name, col)] = finalWidth;
          persistWidths();
        }
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      });
    });
  }

  /* ============================================================
     AUTO BACKUP (File System Access API + IndexedDB)
     ============================================================ */
  var autoBackupHandle = null;
  var autoBackupEnabled = false;
  var snapshotBackupEnabled = false;
  var writeInProgress = false;
  var writePending = false;
  var backupDebounceTimer = null;

  var IDB_SNAPSHOT_KEY = "workbookSnapshotJson";

  // Tier 1: the File System Access picker (showSaveFilePicker) that lets the
  // user pick a real, visible file on disk. Chromium browsers only (Chrome,
  // Edge, Opera) - Safari and Firefox do not implement this picker API.
  function supportsFsaAutoBackup() {
    return typeof window.showSaveFilePicker === "function" && "indexedDB" in window;
  }

  // Tier 2: IndexedDB is available in every modern browser, including
  // Safari and Firefox, even when opening this page directly from disk
  // (file://) with no server. We use it to keep a genuine, silent,
  // automatically-updated backup snapshot that does not require any
  // picker dialog or repeated re-authorization after a restart.
  function supportsIdb() {
    return "indexedDB" in window;
  }

  function idbOpen() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function idbSaveHandle(handle) {
    return idbOpen().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(handle, IDB_KEY);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  function idbLoadHandle() {
    return idbOpen().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, "readonly");
        var req = tx.objectStore(IDB_STORE).get(IDB_KEY);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  function idbSaveSnapshot(jsonText) {
    return idbOpen().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(jsonText, IDB_SNAPSHOT_KEY);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  function idbLoadSnapshot() {
    return idbOpen().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, "readonly");
        var req = tx.objectStore(IDB_STORE).get(IDB_SNAPSHOT_KEY);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }

  function triggerManualBackupDownload() {
    downloadJson(serializeWorkbook(true), "participant-spaces-and-time-autobackup.json");
    markExportedToday();
  }

  function flashAutoBackupFeedback(text) {
    var btn = document.getElementById("btnAutoBackup");
    var prevText = btn.textContent;
    var prevBg = btn.style.background, prevColor = btn.style.color, prevBorder = btn.style.borderColor;
    btn.textContent = text;
    btn.style.background = "#d1fae5";
    btn.style.color = "#065f46";
    btn.style.borderColor = "#6ee7b7";
    setTimeout(function () {
      btn.textContent = prevText;
      btn.style.background = prevBg;
      btn.style.color = prevColor;
      btn.style.borderColor = prevBorder;
    }, 1600);
  }

  function setAutoBackupButtonState(state) {
    var btn = document.getElementById("btnAutoBackup");
    btn.classList.remove("btn-primary", "btn-danger");
    switch (state) {
      case "enabled":
        btn.textContent = "Backup On";
        btn.title = "Auto Backup Enabled - writing to your chosen file";
        btn.style.background = "#d1fae5";
        btn.style.color = "#065f46";
        btn.style.borderColor = "#6ee7b7";
        break;
      case "snapshot-enabled":
        btn.textContent = "Backup On";
        btn.title = "Auto Backup Enabled (Safari/Firefox browser-storage mode) - tap to download a copy now";
        btn.style.background = "#d1fae5";
        btn.style.color = "#065f46";
        btn.style.borderColor = "#6ee7b7";
        break;
      case "resume":
        btn.textContent = "Resume";
        btn.title = "Resume Auto Backup - tap to reauthorize";
        btn.style.background = "";
        btn.style.color = "";
        btn.style.borderColor = "";
        break;
      case "error":
        btn.textContent = "Error";
        btn.title = "Auto Backup Error - tap to retry";
        btn.style.background = "#fee2e2";
        btn.style.color = "#b91c1c";
        btn.style.borderColor = "#fca5a5";
        break;
      default:
        btn.textContent = "Backup";
        btn.title = "Enable Auto Backup";
        btn.style.background = "";
        btn.style.color = "";
        btn.style.borderColor = "";
    }
  }

  function initAutoBackupOnStartup() {
    if (supportsFsaAutoBackup()) {
      idbLoadHandle().then(function (handle) {
        if (!handle) return;
        autoBackupHandle = handle;
        return handle.queryPermission({ mode: "readwrite" }).then(function (perm) {
          if (perm === "granted") {
            autoBackupEnabled = true;
            setAutoBackupButtonState("enabled");
          } else {
            setAutoBackupButtonState("resume");
          }
        });
      }).catch(function () {
        setAutoBackupButtonState("error");
      });
      return;
    }
    if (supportsIdb()) {
      idbLoadSnapshot().then(function (snapshot) {
        if (snapshot) {
          snapshotBackupEnabled = true;
          setAutoBackupButtonState("snapshot-enabled");
        }
      }).catch(function () { /* leave default label */ });
    }
  }

  function handleAutoBackupButton() {
    if (supportsFsaAutoBackup()) {
      if (autoBackupHandle) {
        // Resume path: re-request permission
        autoBackupHandle.requestPermission({ mode: "readwrite" }).then(function (perm) {
          if (perm === "granted") {
            autoBackupEnabled = true;
            setAutoBackupButtonState("enabled");
            queueAutoBackupWrite();
          } else {
            setAutoBackupButtonState("resume");
          }
        }).catch(function () {
          setAutoBackupButtonState("error");
        });
        return;
      }
      window.showSaveFilePicker({
        suggestedName: "participant-spaces-and-time-autobackup.json",
        types: [{ description: "JSON file", accept: { "application/json": [".json"] } }]
      }).then(function (handle) {
        autoBackupHandle = handle;
        return idbSaveHandle(handle).then(function () {
          autoBackupEnabled = true;
          setAutoBackupButtonState("enabled");
          return writeAutoBackupNow();
        });
      }).catch(function (err) {
        if (err && err.name === "AbortError") return; // canceled picker - do nothing
        setAutoBackupButtonState("error");
        window.alert("Auto backup could not be enabled.");
      });
      return;
    }

    // Safari / Firefox / any browser without the File System Access picker:
    // use an automatically-maintained IndexedDB snapshot instead. This
    // works from a plain double-clicked index.html with no server, and
    // unlike the picker-based flow it never needs to be re-authorized
    // after a browser restart.
    if (!supportsIdb()) {
      window.alert("Automatic backup requires a browser with local storage (IndexedDB) support, which is not available here.");
      return;
    }
    if (!snapshotBackupEnabled) {
      var json = serializeWorkbook(false);
      idbSaveSnapshot(json).then(function () {
        snapshotBackupEnabled = true;
        setAutoBackupButtonState("snapshot-enabled");
      }).catch(function () {
        setAutoBackupButtonState("error");
        window.alert("Auto backup could not be enabled.");
      });
    } else {
      // Already enabled: this click downloads a fresh, portable copy of
      // the automatically-maintained backup right now.
      triggerManualBackupDownload();
      flashAutoBackupFeedback("Saved!");
    }
  }

  function queueAutoBackupWrite() {
    if (autoBackupEnabled && autoBackupHandle) {
      if (backupDebounceTimer) clearTimeout(backupDebounceTimer);
      backupDebounceTimer = setTimeout(function () {
        writeAutoBackupNow();
      }, 250);
      return;
    }
    if (snapshotBackupEnabled) {
      if (backupDebounceTimer) clearTimeout(backupDebounceTimer);
      backupDebounceTimer = setTimeout(function () {
        writeSnapshotBackupNow();
      }, 250);
    }
  }

  function writeSnapshotBackupNow() {
    if (!snapshotBackupEnabled) return Promise.resolve();
    if (writeInProgress) {
      writePending = true;
      return Promise.resolve();
    }
    writeInProgress = true;
    var json = serializeWorkbook(false);
    return idbSaveSnapshot(json).then(function () {
      writeInProgress = false;
      if (writePending) {
        writePending = false;
        queueAutoBackupWrite();
      }
    }).catch(function () {
      writeInProgress = false;
      // Silent - localStorage remains the primary, always-successful save.
    });
  }

  function writeAutoBackupNow() {
    if (!autoBackupHandle) return Promise.resolve();
    if (writeInProgress) {
      writePending = true;
      return Promise.resolve();
    }
    writeInProgress = true;
    return autoBackupHandle.queryPermission({ mode: "readwrite" }).then(function (perm) {
      if (perm !== "granted") {
        return autoBackupHandle.requestPermission({ mode: "readwrite" });
      }
      return perm;
    }).then(function (perm) {
      if (perm !== "granted") {
        setAutoBackupButtonState("resume");
        writeInProgress = false;
        return;
      }
      return autoBackupHandle.createWritable().then(function (writable) {
        return writable.write(serializeWorkbook(false)).then(function () {
          return writable.close();
        });
      }).then(function () {
        writeInProgress = false;
        if (writePending) {
          writePending = false;
          queueAutoBackupWrite();
        }
      });
    }).catch(function () {
      writeInProgress = false;
      setAutoBackupButtonState("error");
    });
  }

  /* ---------------------------------------------------------
     Boot
     --------------------------------------------------------- */
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
