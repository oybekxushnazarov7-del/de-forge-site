/* DE Forge: code runners. Python runs in the browser; SQL runs on the learner's own SQL Server through the bridge. */
(function () {
  "use strict";
  const DF = window.DF;

  /* =====================================================================  PYTHON  */
  const py = (DF.py = { worker: null, seq: 0, pending: {}, state: "idle", version: null });

  function ensureWorker() {
    if (py.worker) return py.worker;
    const w = new Worker("js/py-worker.js", { type: "module" });
    w.onmessage = (ev) => {
      const m = ev.data, p = py.pending[m.id];
      if (!p) return;
      if (m.progress) { if (p.onProgress) p.onProgress(m.progress); return; }
      delete py.pending[m.id];
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m); else p.reject(new Error(m.error));
    };
    w.onerror = (ev) => {
      const msg = "Python could not start: " + (ev.message || "the worker failed to load. Check your internet connection (Python is downloaded once from a CDN).");
      Object.values(py.pending).forEach((p) => { clearTimeout(p.timer); p.reject(new Error(msg)); });
      py.pending = {};
      killWorker();
    };
    py.worker = w;
    return w;
  }
  function killWorker() { if (py.worker) { try { py.worker.terminate(); } catch (e) { /* ignore */ } } py.worker = null; py.state = "idle"; }

  function post(msg, timeoutMs, onProgress) {
    return new Promise((resolve, reject) => {
      const id = ++py.seq;
      const w = ensureWorker();
      const p = { resolve, reject, onProgress };
      if (timeoutMs) {
        p.timer = setTimeout(() => {
          delete py.pending[id];
          killWorker();
          const err = new Error("TIMEOUT");
          err.timeout = true;
          reject(err);
        }, timeoutMs);
      }
      py.pending[id] = p;
      w.postMessage(Object.assign({ id, indexUrl: DF.cfg.pyodideUrl }, msg));
    });
  }

  py.warm = async function () {
    if (py.state === "ready") return py.version;
    py.state = "loading";
    try { const m = await post({ type: "init" }, 120000); py.state = "ready"; py.version = m.version; return m.version; }
    catch (e) { py.state = "idle"; throw e; }
  };

  /* Run learner code and (optionally) the task tests.
     Returns { error, tests:[{name,ok,message}], stdout, timedOut, passed } */
  py.run = async function (code, opts) {
    opts = opts || {};
    const loaded = py.state === "ready";
    if (!loaded) { if (opts.onStatus) opts.onStatus("Starting Python (first run takes a few seconds)..."); await py.warm(); }
    if (opts.onStatus) opts.onStatus("Running...");
    const limit = (opts.timeoutSec || 10) * 1000 + (opts.packages && opts.packages.length ? 60000 : 0);
    try {
      const m = await post({ type: "run", code, tests: opts.tests || [], files: opts.files || {}, packages: opts.packages || [] }, limit);
      const r = m.result;
      r.passed = !r.error && (opts.tests || []).length > 0 && r.tests.length === opts.tests.length && r.tests.every((t) => t.ok);
      return r;
    } catch (e) {
      if (e.timeout) return { error: "Your code ran for more than " + (opts.timeoutSec || 10) + " seconds and was stopped. Look for an endless loop.", tests: [], stdout: "", timedOut: true, passed: false };
      throw e;
    }
  };

  /* =====================================================================  BRIDGE  */
  const bridge = (DF.bridge = { variant: 0, info: null });
  const VARIANTS = [{ targetAddressSpace: "loopback" }, { targetAddressSpace: "local" }, {}];

  bridge.url = function () { return (DF.ls.get("deforge:bridgeUrl", "") || DF.cfg.bridgeUrl || "http://127.0.0.1:8765").replace(/\/+$/, ""); };
  bridge.setUrl = function (u) { if (u) DF.ls.set("deforge:bridgeUrl", u); else DF.ls.del("deforge:bridgeUrl"); };

  async function rawFetch(path, init, timeoutMs) {
    let lastErr = null;
    for (let i = 0; i < VARIANTS.length; i++) {
      const idx = (bridge.variant + i) % VARIANTS.length;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs || 15000);
      try {
        const res = await fetch(bridge.url() + path, Object.assign({ mode: "cors", cache: "no-store", signal: ctl.signal }, VARIANTS[idx], init || {}));
        clearTimeout(timer);
        bridge.variant = idx;
        return res;
      } catch (e) {
        clearTimeout(timer);
        lastErr = e;
        if (e && e.name === "AbortError") break;
      }
    }
    const err = new Error(lastErr && lastErr.name === "AbortError" ? "The bridge did not answer in time." : "BRIDGE_DOWN");
    err.bridgeDown = !(lastErr && lastErr.name === "AbortError");
    throw err;
  }

  bridge.health = async function () {
    const res = await rawFetch("/health", { method: "GET" }, 30000);
    return res.json();
  };
  bridge.getInfo = async function () {
    const res = await rawFetch("/info", { method: "GET" }, 25000);
    const info = await res.json();
    bridge.info = info;
    return info;
  };
  /* req: { database, sql | batches, tx: "rollback" | "commit" | "auto", max_rows, timeout } */
  bridge.exec = async function (req) {
    const body = JSON.stringify(Object.assign({ database: "DEForge", tx: "rollback" }, req));
    const res = await rawFetch("/exec", { method: "POST", headers: { "Content-Type": "application/json" }, body }, ((req.timeout || 60) + 15) * 1000);
    const out = await res.json();
    if (out && out.error && /timeout expired/i.test(out.error.message || "")) {
      out.error.timeout = true;
      out.error.message = "The script ran longer than " + (req.timeout || 60) + " seconds and was stopped. Either it does far too much work (a join without the right ON condition, a CTE that is calculated again and again, an endless WHILE), or it waits for a lock: an open transaction in SSMS blocks other sessions until you run COMMIT or ROLLBACK there.";
    }
    return out;
  };
  bridge.permissionState = async function () {
    try { const p = await navigator.permissions.query({ name: "loopback-network" }); return p.state; } catch (e) { return "unknown"; }
  };
  bridge.explain = function (e) {
    if (e && e.bridgeDown) return "The bridge is not answering. Start it on this computer (double-click start_bridge.bat) and keep its window open. If Chrome asked for permission to reach apps on this device, choose Allow.";
    return (e && e.message) || String(e);
  };

  /* =====================================================================  SQL  */
  const sql = (DF.sql = {});

  sql.run = async function (text, setup, tx) {
    const full = setup ? setup + "\nGO\n" + text : text;
    return bridge.exec({ sql: full, tx: tx || "rollback" });
  };

  /* ---- comparing result sets ---- */
  /* Values are compared in a canonical text form, so 12.50 (decimal), 12.5 (float) and "12.500000" are equal.
     Decimals are rounded to 6 places (4 for values of a million or more, 2 for a billion or more). */
  const NUM_RE = /^-?\d+(?:\.\d+)?$/;
  function canonDec(s) {
    const neg = s[0] === "-";
    if (neg) s = s.slice(1);
    const parts = s.split(".");
    let i = parts[0].replace(/^0+(?=\d)/, ""), f = parts[1] || "";
    const p = i.length <= 6 ? 6 : i.length <= 9 ? 4 : 2;
    if (f.length > p) {
      const t = (BigInt(i + f.slice(0, p)) + (f.charCodeAt(p) >= 53 ? 1n : 0n)).toString().padStart(p + 1, "0");
      i = t.slice(0, t.length - p);
      f = t.slice(t.length - p);
    }
    f = f.replace(/0+$/, "");
    const out = f ? i + "." + f : i;
    return (neg && /[1-9]/.test(out) ? "-" : "") + out;
  }
  function norm(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === "boolean") return v ? "1" : "0";
    if (typeof v === "number") {
      if (!isFinite(v) || Math.abs(v) >= 1e20) return String(v);
      return canonDec(Number.isInteger(v) ? String(v) : (v < 0 ? "-" : "") + Math.abs(v).toFixed(8));
    }
    let s = String(v);
    if (NUM_RE.test(s)) return canonDec(s);
    s = s.replace(/\s+$/, "");
    if (/^\d{4}-\d\d-\d\d 00:00:00$/.test(s)) s = s.slice(0, 10);
    return s;
  }
  sql._norm = norm;
  function rowKey(row) { return JSON.stringify(row.map(norm)); }

  /* returns { ok, problems: [string], detail } */
  sql.compare = function (mine, ref, opts) {
    opts = opts || {};
    const problems = [];
    if (!mine) return { ok: false, problems: ["Your script did not return a result set. End it with the SELECT the ticket asks for."] };
    if (mine.truncated || ref.truncated) return { ok: false, problems: ["The result is too large to check (more than 20,000 rows). Re-read the ticket: the expected result is much smaller."] };
    const mc = mine.columns.map((c) => c.name), rc = ref.columns.map((c) => c.name);
    if (mc.length !== rc.length) {
      problems.push("Expected " + rc.length + " column" + (rc.length === 1 ? "" : "s") + " (" + rc.join(", ") + "), your result has " + mc.length + " (" + mc.join(", ") + ").");
      return { ok: false, problems };
    }
    if (opts.columns !== "any") {
      const bad = [];
      rc.forEach((name, i) => { if (name.toLowerCase() !== (mc[i] || "").toLowerCase()) bad.push("column " + (i + 1) + " should be named " + name + (mc[i] ? ", not " + mc[i] : " (yours has no name; add AS " + name + ")")); });
      if (bad.length) problems.push("Column names or their order differ: " + bad.join("; ") + ".");
    }
    if (mine.rows.length !== ref.rows.length) problems.push("Expected " + ref.rows.length + " row" + (ref.rows.length === 1 ? "" : "s") + ", your result has " + mine.rows.length + ".");
    const mk = mine.rows.map(rowKey), rk = ref.rows.map(rowKey);
    let detail = null;
    if (opts.ordered) {
      const n = Math.min(mk.length, rk.length);
      let firstDiff = -1;
      for (let i = 0; i < n; i++) if (mk[i] !== rk[i]) { firstDiff = i; break; }
      if (firstDiff >= 0) {
        const sameSet = mk.length === rk.length && mk.slice().sort().join("\n") === rk.slice().sort().join("\n");
        problems.push(sameSet ? "The rows are right but in the wrong order (first difference at row " + (firstDiff + 1) + "). Check your ORDER BY."
          : "Row " + (firstDiff + 1) + " is different from the expected result.");
        detail = { row: firstDiff, mine: mine.rows[firstDiff], ref: ref.rows[firstDiff] };
      }
    } else {
      const count = {};
      rk.forEach((k) => { count[k] = (count[k] || 0) + 1; });
      let extra = -1;
      mk.forEach((k, i) => { if (count[k]) count[k]--; else if (extra < 0) extra = i; });
      const missingKey = Object.keys(count).find((k) => count[k] > 0);
      if (extra >= 0 || missingKey) {
        if (mine.rows.length === ref.rows.length) problems.push("The row count matches, but some values are different.");
        detail = { row: extra, mine: extra >= 0 ? mine.rows[extra] : null, ref: missingKey ? ref.rows[rk.indexOf(missingKey)] : null, unordered: true };
        if (problems.length === 0) problems.push("Some rows differ from the expected result.");
      }
    }
    return { ok: problems.length === 0, problems, detail };
  };

  function lastSet(res) { return res.resultsets && res.resultsets.length ? res.resultsets[res.resultsets.length - 1] : null; }
  sql.lastSet = lastSet;

  /* Check a learner script against the task's reference solution, both executed on the learner's server. */
  /* kinds: "result" (compare the script's last result set), "state" (run check.verify after the script and compare that),
     "expect" (compare check.verify with fixed expected rows; used by projects). check.tx can be "auto" for transaction tasks. */
  /* style rules of a task (for example "no OFFSET"), tested on the text without comments and string contents */
  sql.brokenRules = function (task, text) {
    const plain = String(text || "").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
    return ((task.check && task.check.rules) || []).filter((r) => new RegExp(r.re, "i").test(plain) !== r.need).map((r) => r.msg);
  };

  sql.check = async function (task, text) {
    const c = task.check || {};
    const tail = c.verify ? "\nGO\n" + c.verify : "";
    const mine = await sql.run((text || "") + tail, c.setup, c.tx);
    if (!mine.ok && mine.error) return { passed: false, stage: "run", mine, error: mine.error };
    let ref = null, refSet;
    if (c.kind === "expect") refSet = { columns: c.expected.columns.map((n) => ({ name: n })), rows: c.expected.rows };
    else {
      ref = await sql.run(task.solution + tail, c.setup, c.tx);
      if (!ref.ok) return { passed: false, stage: "reference", mine, ref, error: ref.error };
      refSet = lastSet(ref);
    }
    const cmp = sql.compare(lastSet(mine), refSet, { ordered: !!c.ordered, columns: c.kind === "state" ? "any" : c.columns });
    if (cmp.ok) {
      const broken = sql.brokenRules(task, text);
      if (broken.length) { cmp.ok = false; cmp.problems = broken; cmp.rule = true; }
    }
    return { passed: cmp.ok, stage: "compare", mine, ref, refSet, cmp };
  };

  sql.expected = async function (task) {
    const c = task.check || {};
    return sql.run(task.solution + (c.verify ? "\nGO\n" + c.verify : ""), c.setup, c.tx);
  };

  /* ---- practice database ---- */
  sql.seedVersion = async function () {
    const r = await bridge.exec({ sql: "SELECT v FROM dbo.forge_meta WHERE k = 'seed_version';" });
    if (!r.ok) return { version: 0, error: r.error };
    const rs = lastSet(r);
    return { version: rs && rs.rows.length ? parseInt(rs.rows[0][0], 10) : 0 };
  };

  sql.seed = async function (onProgress) {
    const say = (pct, msg) => { if (onProgress) onProgress(pct, msg); };
    say(1, "Downloading the practice data...");
    const res = await fetch("content/seed.json", { cache: "no-cache" });
    if (!res.ok) throw new Error("Could not download content/seed.json (" + res.status + ").");
    const seed = await res.json();
    say(4, "Creating the DEForge database...");
    let r = await bridge.exec({
      database: "master", tx: "auto", timeout: 120,
      batches: [
        "IF DB_ID('DEForge') IS NOT NULL BEGIN ALTER DATABASE DEForge SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE DEForge; END",
        "CREATE DATABASE DEForge;",
        "ALTER DATABASE DEForge SET AUTO_CLOSE OFF;",      // SQL Server Express would otherwise close and reopen it between tasks
      ],
    });
    if (!r.ok) throw new Error("Could not create the database: " + r.error.message);
    const total = seed.steps.reduce((n, s) => n + s.batches.length, 0);
    let done = 0;
    for (const step of seed.steps) {
      for (let i = 0; i < step.batches.length; i += 8) {
        const part = step.batches.slice(i, i + 8);
        say(5 + Math.round((done / total) * 94), "Loading " + step.title + "...");
        r = await bridge.exec({ database: "DEForge", tx: "commit", batches: part, timeout: 300 });
        if (!r.ok) throw new Error("Loading " + step.title + " failed: " + r.error.message);
        done += part.length;
      }
    }
    say(100, "Done: " + seed.total_rows.toLocaleString("en-US") + " rows loaded.");
    return seed;
  };
})();
