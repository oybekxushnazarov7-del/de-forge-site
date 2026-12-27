/* DE Forge: the task workbench (ticket on the left, editor and results on the right) */
(function () {
  "use strict";
  const DF = window.DF, h = DF.h, S = DF.store, C = DF.course, P = DF.prog, V = DF.views;
  const ui = (DF.ui = {});

  /* ---------- shared pieces ---------- */
  ui.grid = function (rs, maxRows) {
    maxRows = maxRows || 200;
    if (!rs) return h("p", { class: "muted" }, "No result set.");
    const numeric = rs.columns.map((c) => c.type === "int" || c.type === "decimal" || c.type === "float");
    const cell = (v, i) => v === null ? h("td", { class: "null" }, "NULL") : h("td", { class: numeric[i] || typeof v === "number" ? "num" : "" }, v === true ? "1" : v === false ? "0" : String(v));
    return h("div", { class: "grid-wrap" },
      h("div", { class: "grid-scroll" }, h("table", { class: "grid" },
        h("thead", null, h("tr", null, h("th", { class: "rn" }, ""), rs.columns.map((c) => h("th", null, c.name || h("em", null, "(no name)"))))),
        h("tbody", null, rs.rows.slice(0, maxRows).map((r, i) => h("tr", null, h("td", { class: "rn" }, String(i + 1)), r.map(cell)))))),
      h("p", { class: "grid-foot" }, rs.rows.length.toLocaleString("en-US") + " row" + (rs.rows.length === 1 ? "" : "s") + (rs.truncated ? " (more on the server)" : "") + (rs.rows.length > maxRows ? ", first " + maxRows + " shown" : "")));
  };
  ui.callout = (kind, title, ...body) => h("div", { class: "callout " + kind }, title ? h("b", null, title) : null, body);
  ui.modal = function (title, body) {
    const close = () => { wrap.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    const wrap = h("div", { class: "modal-back", onclick: (e) => { if (e.target === wrap) close(); } },
      h("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": title },
        h("div", { class: "modal-head" }, h("h2", null, title), h("button", { class: "btn ghost", onclick: close, "aria-label": "Close" }, "Close")),
        h("div", { class: "modal-body" }, body)));
    document.addEventListener("keydown", onKey);
    document.body.appendChild(wrap);
    return close;
  };
  ui.bridgeHelp = function () {
    return h("div", { class: "bridge-help" },
      h("ol", null,
        h("li", null, "Download ", h("a", { href: "bridge/de_forge_bridge.py", download: "de_forge_bridge.py" }, "de_forge_bridge.py"), " and ", h("a", { href: "bridge/start_bridge.bat", download: "start_bridge.bat" }, "start_bridge.bat"), " into the same folder on the computer where SQL Server runs."),
        h("li", null, "Double-click ", h("code", null, "start_bridge.bat"), " (or run ", h("code", null, "python de_forge_bridge.py"), "). It finds your SQL Server by itself."),
        h("li", null, "Leave that window open while you practise. If Chrome asks whether this site may reach apps on your device, choose Allow.")),
      h("p", { class: "muted" }, "The bridge only listens on this computer, only accepts requests from this site, and only touches databases named DEForge."));
  };
  ui.sqlProblem = function (e) {
    if (e && e.bridgeDown) return ui.callout("bad", "The bridge is not running", h("p", null, "SQL tasks run on your own SQL Server through a small helper program."), ui.bridgeHelp());
    return ui.callout("bad", "Could not run", h("p", null, DF.bridge.explain(e)));
  };
  ui.sqlError = function (err) {
    if (err.code === "NO_DATABASE") return ui.callout("bad", "The practice database is not built yet", h("p", null, "Open ", h("a", { href: "#/check" }, "System check"), " and press Build practice database."));
    if (err.code === "ORIGIN_NOT_ALLOWED" || err.code === "BLOCKED" || err.code === "CONNECT") return ui.callout("bad", err.code === "CONNECT" ? "SQL Server did not accept the connection" : "The bridge refused this", h("p", null, err.message));
    return ui.callout("bad", "SQL Server error" + (err.number ? " " + err.number : ""), h("pre", { class: "err" }, err.message));
  };

  ui.tablesBody = function () {
    const box = h("div", { class: "tables" }, h("p", { class: "muted" }, "Loading the data dictionary..."));
    DF.fetchJson("content/schema.json").then((schema) => {
      box.innerHTML = "";
      box.appendChild(h("p", { class: "muted lede" }, "Database DEForge models " + schema.company + ", a fictional Uzbek super-app: a marketplace, a payments wallet and the company's HR data. Money is in UZS."));
      schema.tables.forEach((t) => {
        const preview = h("div", { class: "preview" });
        box.appendChild(h("details", { class: "table-card" },
          h("summary", null, h("code", null, t.name), h("span", { class: "muted" }, t.rows.toLocaleString("en-US") + " rows"), h("span", { class: "table-desc" }, t.description)),
          h("table", { class: "cols" }, h("thead", null, h("tr", null, h("th", null, "Column"), h("th", null, "Type"), h("th", null, "Notes"))),
            h("tbody", null, t.columns.map((c) => h("tr", null, h("td", null, h("code", null, c.name), c.name === t.pk ? h("span", { class: "chip" }, "PK") : null), h("td", { class: "mono" }, c.type), h("td", null, c.note || (t.fks.find((f) => f.column === c.name) || {}).references || ""))))),
          h("button", {
            class: "btn small", onclick: async (ev) => {
              ev.target.disabled = true;
              preview.innerHTML = "";
              try { const r = await DF.bridge.exec({ sql: "SELECT TOP 10 * FROM " + t.name + ";" }); preview.appendChild(r.ok ? ui.grid(DF.sql.lastSet(r)) : ui.sqlError(r.error)); }
              catch (e) { preview.appendChild(ui.sqlProblem(e)); }
              ev.target.disabled = false;
            },
          }, "Show 10 rows"), preview));
      });
    }).catch((e) => { box.innerHTML = ""; box.appendChild(ui.callout("bad", "Could not load the data dictionary", h("p", null, e.message))); });
    return box;
  };

  /* ---------- actions used by the setup day ---------- */
  const ACTIONS = {
    bridge: {
      label: "Check the bridge",
      body: () => ui.bridgeHelp(),
      run: async (say) => {
        say("Looking for the bridge...");
        const info = await DF.bridge.getInfo();
        if (!info.ok) throw new Error(info.error ? info.error.message : "The bridge answered, but SQL Server did not.");
        return "Connected to " + info.server + ". " + info.version_text;
      },
    },
    seed: {
      label: "Build the practice database",
      body: () => h("p", null, "This creates a database named ", h("code", null, "DEForge"), " on your SQL Server and loads 17 tables into it: about 51,000 rows of business data and an event log with 200,000 rows. It takes a minute or two. Running it again rebuilds the database from scratch."),
      run: async (say) => {
        const cur = await DF.sql.seedVersion().catch(() => ({ version: 0 }));
        const seedInfo = await DF.fetchJson("content/schema.json");
        if (cur.version === seedInfo.version) return "The practice database is already built (version " + cur.version + ").";
        await DF.sql.seed((pct, msg) => say(pct + "%  " + msg));
        return "Practice database built.";
      },
    },
    github: {
      label: "Check the GitHub connection",
      body: () => h("div", null,
        h("p", null, "Connect GitHub once and every solution that passes its check is committed to a repository named ", h("code", null, DF.cfg.repoName), " in your account, with a progress table in the README."),
        h("a", { class: "btn", href: "#/settings" }, "Open Settings to connect")),
      run: async () => { if (!DF.github.connected()) throw new Error("GitHub is not connected yet. Open Settings, connect, then come back and press this button again."); return "Connected: " + DF.github.conf().repo; },
    },
  };

  /* ---------- the workbench ---------- */
  /* tables that are created before the learner's script, and the query that inspects the outcome */
  function setupBox(t) {
    const c = t.type === "sql" ? t.check || {} : {};
    if (!c.setup && c.kind !== "state") return null;
    const block = (title, note, code) => h("details", { class: "prepared" }, h("summary", null, title), h("p", { class: "muted" }, note), h("pre", { class: "code" }, h("code", null, code)));
    return h("div", { class: "prepared-box" },
      c.setup ? block("Tables prepared for this task", "This script runs before yours, every time. Copy it into SSMS if you want to experiment there.", c.setup) : null,
      c.kind === "state" && c.verify ? block("How your work is checked", "After your script, DE Forge runs this query and compares the result with the reference. Add your own SELECT at the end of your script to look at the tables while you work.", c.verify) : null);
  }

  V.task = function (t, q) {
    if (t.type === "quiz") return V.quiz(t);
    if (t.type === "cards") return V.cards(t);
    if (t.type === "project") return V.project(t);
    const exam = DF.exam.forTask(t);
    if (exam && exam.status === "idle") return DF.exam.locked(t);
    const sealed = !!(exam && exam.status === "running");      // no hints or solutions while an exam runs
    const day = C.dayOf[t.id];
    const d0 = S.get(t.id);
    const wasSolved = d0.st === "solved";
    const review = !!q.review && wasSolved && t.type !== "action";
    const nb = P.neighbours(t);
    const out = h("div", { class: "output", "aria-live": "polite" });
    const notes = h("div", { class: "notes" });
    let editor = null, busy = false, passedNow = false;
    const openedAt = Date.now();
    let activeAt = Date.now(), acc = 0;

    /* time at the keyboard */
    const bump = () => { activeAt = Date.now(); };
    const tick = setInterval(() => { if (document.visibilityState === "visible" && Date.now() - activeAt < 120000) acc++; if (acc >= 20) flushTime(); }, 1000);
    function flushTime() { if (acc > 0) { const cur = S.get(t.id); S.set(t.id, { sec: (cur.sec || 0) + acc }); acc = 0; } }
    ["keydown", "mousemove", "click", "scroll"].forEach((ev) => document.addEventListener(ev, bump, { passive: true }));
    DF.onLeave(() => { clearInterval(tick); ["keydown", "mousemove", "click", "scroll"].forEach((ev) => document.removeEventListener(ev, bump)); saveCode.flush(); flushTime(); });

    const getCode = () => (editor ? editor.getValue() : "");
    const saveCode = DF.debounce(() => {
      if (!editor || t.type === "action") return;
      const val = getCode(), cur = S.get(t.id);
      if (review) { if (cur.draft !== val) S.set(t.id, { draft: val }); }
      else if (cur.st !== "solved" && cur.code !== val) S.set(t.id, { code: val });
    }, 1200);

    function showNotes() {
      if (sealed) return;
      notes.innerHTML = "";
      notes.appendChild(h("section", { class: "solution" },
        h("h3", null, "Reference solution"),
        h("pre", { class: "code" }, h("code", null, t.solution || "")),
        t.explain ? h("div", { class: "md", html: DF.md(t.explain) }) : null,
        t.pg ? h("div", { class: "pg" }, h("b", null, "In PostgreSQL"), h("div", { class: "md", html: DF.md(t.pg) })) : null));
    }

    function afterPass() {
      passedNow = true;
      const elapsed = Math.round((Date.now() - openedAt) / 1000);
      P.markSolved(t, getCode(), { review, elapsed: review ? elapsed : null });
      const d = S.get(t.id);
      const dueLeft = P.due();
      const nextBtn = review
        ? (dueLeft.length ? h("a", { class: "btn primary", href: "#/task/" + dueLeft[0].id + "?review=1" }, "Next review") : h("a", { class: "btn primary", href: "#/review" }, "Back to reviews"))
        : (nb.next ? h("a", { class: "btn primary", href: "#/task/" + nb.next.id }, "Next task") : h("a", { class: "btn primary", href: "#/day/" + day.id }, "Back to the day"));
      let line = wasSolved ? "Solved again." : "Solved.";
      if (review) line = d.rev && d.rev.done ? "Third clean pass. This one is tempered." : "Clean pass in " + DF.fmtClock(elapsed) + ". It comes back on " + DF.niceDate(d.rev.due) + ".";
      else if (t.drill && !wasSolved) line = "Solved. This is a drill, so it returns tomorrow for a rewrite from memory.";
      out.prepend(h("div", { class: "callout good pass" }, h("b", null, line),
        DF.github.connected() && t.type !== "action" ? h("p", { class: "muted" }, "Publishing to " + DF.github.conf().repo + "...") : null, h("div", { class: "row" }, nextBtn)));
      const g = document.querySelector(".task-head .ingot");
      if (g) g.className = "ingot " + P.status(t);
      if (t.type !== "action") showNotes();
    }

    /* ---- running ---- */
    async function guard(fn) {
      if (busy) return;
      busy = true;
      root.classList.add("busy");
      try { await fn(); } catch (e) { out.innerHTML = ""; out.appendChild(t.type === "sql" ? ui.sqlProblem(e) : ui.callout("bad", "Could not run", h("p", null, String(e.message || e)))); }
      busy = false;
      root.classList.remove("busy");
    }
    const status = (msg) => { out.innerHTML = ""; out.appendChild(h("p", { class: "running" }, msg)); };

    function pyOutput(r, withTests) {
      out.innerHTML = "";
      if (r.error) out.appendChild(ui.callout("bad", r.timedOut ? "Stopped" : "Your code raised an error", h("pre", { class: "err" }, r.error)));
      if (withTests && !r.error) {
        const failed = r.tests.filter((x) => !x.ok).length;
        out.appendChild(h("div", { class: "tests" },
          h("h3", null, failed ? failed + " of " + r.tests.length + " checks failed" : "All " + r.tests.length + " checks passed"),
          h("ul", null, r.tests.map((x) => h("li", { class: x.ok ? "ok" : "bad" }, h("span", { class: "mark" }, x.ok ? "pass" : "fail"), h("span", null, x.name, x.ok ? null : h("pre", { class: "err" }, x.message)))))));
      }
      if (r.stdout) out.appendChild(h("div", { class: "stdout" }, h("h3", null, "Output"), h("pre", null, r.stdout)));
      else if (!withTests && !r.error) out.appendChild(h("p", { class: "muted" }, "Ran without errors and printed nothing. Use print() to look at values, or press Check."));
    }

    const run = () => guard(async () => {
      saveCode.flush();
      if (t.type === "python") {
        const r = await DF.py.run(getCode(), { files: t.files, packages: t.packages, timeoutSec: t.timeout, onStatus: status });
        pyOutput(r, false);
      } else {
        const text = getCode();
        if (!text.replace(/--.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "").trim()) { out.innerHTML = ""; return out.appendChild(ui.callout("bad", "Nothing to run", h("p", null, "Write your query first."))); }
        status("Running on your SQL Server...");
        const r = await DF.sql.run(text, t.check && t.check.setup, t.check && t.check.tx);
        out.innerHTML = "";
        if (r.error) out.appendChild(ui.sqlError(r.error));
        (r.resultsets || []).forEach((rs) => out.appendChild(ui.grid(rs)));
        if (r.messages && r.messages.length) out.appendChild(h("div", { class: "stdout" }, h("h3", null, "Messages"), h("pre", null, r.messages.join("\n"))));
        if (!r.error && !(r.resultsets || []).length) out.appendChild(h("p", { class: "muted" }, "Ran without errors and returned no result set." + ((r.rowcounts || []).length ? " Rows affected: " + r.rowcounts.map((x) => x.rows).join(", ") + ". Changes are rolled back after every run, so the practice data stays intact." : "")));
        if (r.ms != null) out.appendChild(h("p", { class: "grid-foot" }, r.ms + " ms"));
      }
    });

    const check = () => guard(async () => {
      saveCode.flush();
      if (t.type === "python") {
        const r = await DF.py.run(getCode(), { tests: t.tests, files: t.files, packages: t.packages, timeoutSec: t.timeout, onStatus: status });
        pyOutput(r, true);
        if (r.passed) afterPass(); else S.set(t.id, { tries: (S.get(t.id).tries || 0) + 1 });
      } else {
        const text = getCode();
        if (!text.replace(/--.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "").trim()) { out.innerHTML = ""; return out.appendChild(ui.callout("bad", "Nothing to check", h("p", null, "Write your query first."))); }
        status("Checking against the reference result...");
        const r = await DF.sql.check(t, text);
        out.innerHTML = "";
        if (r.stage === "run") { out.appendChild(ui.sqlError(r.error)); S.set(t.id, { tries: (S.get(t.id).tries || 0) + 1 }); return; }
        if (r.stage === "reference") return out.appendChild(ui.callout("bad", "The reference solution failed on your server", h("p", null, "This is a problem in the task, not in your answer. Please report task " + t.id + " with this message:"), h("pre", { class: "err" }, r.error.message)));
        const mine = DF.sql.lastSet(r.mine), ref = r.refSet;
        if (r.passed) { out.appendChild(h("div", { class: "result-block" }, h("h3", null, "Your result"), ui.grid(mine, 50))); return afterPass(); }
        S.set(t.id, { tries: (S.get(t.id).tries || 0) + 1 });
        const det = r.cmp.detail;
        out.appendChild(ui.callout(r.cmp.rule ? "info" : "bad", r.cmp.rule ? "Right numbers, one rule left" : "Not matching yet", h("ul", null, r.cmp.problems.map((p) => h("li", null, p))),
          det && (det.mine || det.ref) ? h("div", { class: "diff" },
            det.mine ? h("p", null, h("span", { class: "tag" }, det.unordered ? "A row you returned that is not expected" : "Your row " + (det.row + 1)), h("code", null, det.mine.map((v) => v === null ? "NULL" : String(v)).join("  |  "))) : null,
            det.ref ? h("p", null, h("span", { class: "tag" }, det.unordered ? "An expected row that is missing" : "Expected"), h("code", null, det.ref.map((v) => v === null ? "NULL" : String(v)).join("  |  "))) : null) : null));
        if (mine) out.appendChild(h("details", { class: "result-block", open: true }, h("summary", null, "Your result"), ui.grid(mine, 100)));
        if (ref) out.appendChild(h("details", { class: "result-block" }, h("summary", null, "Expected result"), ui.grid(ref, 100)));
      }
    });

    const showExpected = () => guard(async () => {
      status("Asking your SQL Server for the expected result...");
      const r = await DF.sql.expected(t);
      out.innerHTML = "";
      if (!r.ok) return out.appendChild(ui.sqlError(r.error));
      out.appendChild(h("div", { class: "result-block" }, h("h3", null, "Expected result"), ui.grid(DF.sql.lastSet(r), 100)));
    });

    /* ---- left: ticket ---- */
    const hintsBox = h("div", { class: "hints" });
    let shown = Math.min((t.hints || []).length, d0.hints || 0);
    function drawHints() {
      hintsBox.innerHTML = "";
      (t.hints || []).slice(0, shown).forEach((x, i) => hintsBox.appendChild(h("div", { class: "hint" }, h("b", null, "Hint " + (i + 1)), h("div", { class: "md", html: DF.md(x) }))));
      if (shown < (t.hints || []).length) hintsBox.appendChild(h("button", { class: "btn small", onclick: () => { shown++; S.set(t.id, { hints: Math.max(shown, S.get(t.id).hints || 0) }); drawHints(); } }, shown ? "Another hint" : "Show a hint"));
    }
    if (!sealed) drawHints();
    const giveUp = t.type === "action" || sealed ? null : h("button", {
      class: "btn small ghost",
      onclick: () => {
        const cur = S.get(t.id);
        if (cur.st !== "solved" && !confirm("Show the reference solution? The task stays open, and if it is a drill it will come back tomorrow.")) return;
        if (review && !passedNow) { if (!confirm("Showing the solution counts this review as missed. It will return tomorrow. Continue?")) return; P.reviewFailed(t); }
        if (cur.st !== "solved") S.set(t.id, { peek: true });
        showNotes();
        notes.scrollIntoView({ behavior: "smooth", block: "nearest" });
      },
    }, "Show the solution");

    const left = h("div", { class: "pane ticket" },
      h("p", { class: "crumbs" }, h("a", { href: "#/" }, "Today"), " / ", h("a", { href: "#/day/" + day.id }, day.n === 0 ? "Setup" : "Day " + day.n), review ? " / Review" : ""),
      h("div", { class: "task-head" }, DF.glyph(P.status(t)), h("h1", null, t.title)),
      h("p", { class: "task-meta" },
        DF.chips(t),
        h("span", null, "about " + (t.minutes || 5) + " min"),
        d0.best ? h("span", null, "best " + DF.fmtClock(d0.best)) : null,
        wasSolved && d0.at ? h("span", null, "solved " + DF.niceDate(d0.at)) : null),
      sealed ? ui.callout("info", "Exam in progress", h("p", null, "Hints and solutions open when the exam ends.")) : null,
      review ? ui.callout("info", "Review " + (((d0.rev && d0.rev.stage) || 0) + 1) + " of 3", h("p", null, "Rewrite the solution from memory. Your earlier code is hidden on purpose.")) : null,
      h("div", { class: "md ticket-body", html: DF.md(t.ticket) }),
      setupBox(t),
      hintsBox, giveUp, notes);
    if (wasSolved && !review && t.type !== "action") showNotes();

    /* ---- right: editor or action ---- */
    let right;
    if (t.type === "action") {
      const act = ACTIONS[t.action];
      const btn = h("button", {
        class: "btn primary", id: "btn-action", onclick: () => guard(async () => {
          status("Working...");
          const msg = await act.run((m) => status(m));
          out.innerHTML = "";
          out.appendChild(ui.callout("good", null, h("p", null, msg)));
          afterPass();
        }),
      }, act.label);
      right = h("div", { class: "pane work action" }, h("div", { class: "action-body" }, act.body()), h("div", { class: "row" }, btn), out);
    } else {
      const host = h("div", { class: "editor" });
      const timer = h("span", { class: "timer", title: "Time on this attempt" }, "00:00");
      const clock = setInterval(() => { timer.textContent = DF.fmtClock((Date.now() - openedAt) / 1000); }, 1000);
      DF.onLeave(() => clearInterval(clock));
      const tools = h("div", { class: "toolbar" },
        h("button", { class: "btn", id: "btn-run", onclick: run, title: "Ctrl+Enter" }, "Run"),
        h("button", { class: "btn primary", id: "btn-check", onclick: check, title: "Ctrl+Shift+Enter" }, "Check"),
        t.type === "sql" ? h("button", { class: "btn ghost", onclick: showExpected }, "Expected result") : null,
        t.type === "sql" ? h("button", { class: "btn ghost", onclick: () => ui.modal("Tables in DEForge", ui.tablesBody()) }, "Tables") : null,
        h("span", { class: "spacer" }), sealed ? DF.exam.clock(exam) : timer,
        h("button", { class: "btn ghost small", onclick: () => { if (confirm("Replace the editor contents with the starting code?")) { editor.setValue(t.starter || ""); editor.focus(); } } }, "Start over"));
      right = h("div", { class: "pane work" }, tools, host, out);
      const initial = review ? (d0.draft != null ? d0.draft : t.starter || "") : (d0.code != null ? d0.code : t.starter || "");
      setTimeout(() => {
        editor = window.CodeMirror(host, {
          value: initial, mode: t.type === "sql" ? "text/x-mssql" : "python", theme: "forge",
          lineNumbers: true, indentUnit: 4, tabSize: 4, indentWithTabs: false, smartIndent: true,
          matchBrackets: true, autoCloseBrackets: true, styleActiveLine: true, lineWrapping: false, autofocus: window.innerWidth > 900,
          extraKeys: {
            "Ctrl-Enter": run, "Cmd-Enter": run, "Shift-Ctrl-Enter": check, "Shift-Cmd-Enter": check,
            "Ctrl-/": "toggleComment", "Cmd-/": "toggleComment",
            Tab: (cm) => { if (cm.somethingSelected()) cm.indentSelection("add"); else cm.replaceSelection(" ".repeat(cm.getOption("indentUnit") - (cm.getCursor().ch % cm.getOption("indentUnit"))), "end"); },
            "Shift-Tab": (cm) => cm.indentSelection("subtract"),
          },
        });
        editor.on("change", () => { bump(); saveCode(); });
        DF.editor = editor;
      }, 0);
      if (t.type === "python" && DF.py.state === "idle") setTimeout(() => DF.py.warm().catch(() => {}), 300);
    }

    const root = h("div", { class: "task" + (review ? " reviewing" : "") }, left, right,
      h("div", { class: "task-nav" },
        nb.prev ? h("a", { class: "btn ghost", href: "#/task/" + nb.prev.id }, "Previous") : h("span"),
        h("a", { class: "btn ghost", href: "#/day/" + day.id }, "All tasks of " + (day.n === 0 ? "setup" : "day " + day.n)),
        nb.next ? h("a", { class: "btn ghost", href: "#/task/" + nb.next.id }, "Skip to next") : h("span")));
    return root;
  };
})();
