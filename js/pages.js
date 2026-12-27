/* DE Forge: Tables, System check and Settings pages */
(function () {
  "use strict";
  const DF = window.DF, h = DF.h, S = DF.store, C = DF.course, P = DF.prog, V = DF.views, ui = DF.ui;

  V.tables = function () {
    return h("div", { class: "page" }, h("h1", null, "Tables"), ui.tablesBody());
  };

  /* =====================================================================  SYSTEM CHECK  */
  V.check = function () {
    const rows = {};
    const list = h("div", { class: "checks" });
    const defs = [
      { id: "accounts", label: "Accounts and sync" },
      { id: "python", label: "Python in the browser" },
      { id: "bridge", label: "Bridge on this computer" },
      { id: "server", label: "SQL Server connection" },
      { id: "db", label: "Practice database" },
      { id: "github", label: "GitHub publishing (optional)" },
    ];
    defs.forEach((d) => {
      const state = h("span", { class: "state idle" }, "not checked");
      const detail = h("div", { class: "check-detail" });
      rows[d.id] = { state, detail };
      list.appendChild(h("div", { class: "check-row" }, h("div", { class: "check-main" }, h("b", null, d.label), state), detail));
    });
    const set = (id, kind, text, ...extra) => {
      const r = rows[id];
      r.state.className = "state " + kind;
      r.state.textContent = { ok: "ready", bad: "needs attention", run: "checking", skip: "skipped", warn: "optional" }[kind];
      r.detail.innerHTML = "";
      r.detail.append(h("p", null, text), ...extra.filter(Boolean));
    };

    async function checkAccounts() {
      set("accounts", "run", "Checking...");
      if (S.mode !== "cloud") return set("accounts", "bad", "Supabase is not configured, so progress is saved in this browser only. Fill in supabaseUrl and supabaseKey in js/config.js (SETUP.md, steps 1 to 3).");
      try {
        const stamp = String(Date.now());
        S.set("__check", { t: stamp });
        await S.push();
        if (S.sync.state === "error") throw new Error(S.sync.error);
        const { data, error } = await S.sb.from("forge_progress").select("data").eq("user_id", S.user.id).eq("task_id", "__check");
        if (error) throw error;
        if (!data || !data.length || !data[0].data || data[0].data.t !== stamp) throw new Error("The test row did not come back from Supabase.");
        set("accounts", "ok", "Signed in as " + S.user.email + ". A test row was saved to Supabase and read back.");
      } catch (e) { set("accounts", "bad", S.describe(e)); }
    }
    async function checkPython() {
      set("python", "run", "Starting Python (the first start downloads about 10 MB)...");
      try {
        const r = await DF.py.run("import sys\nprint(21 * 2)", {});
        if (r.error || r.stdout.trim() !== "42") throw new Error(r.error || "Unexpected output: " + r.stdout);
        set("python", "ok", "Python " + (DF.py.version || "") + " runs in this browser.");
      } catch (e) { set("python", "bad", String(e.message || e) + " Python is downloaded from cdn.jsdelivr.net; check that this address is reachable."); }
    }
    async function checkBridge() {
      set("bridge", "run", "Looking for the bridge at " + DF.bridge.url() + "...");
      ["server", "db"].forEach((id) => set(id, "run", "Waiting for the bridge..."));
      try {
        const hlt = await DF.bridge.health();
        if (!hlt.ok) throw new Error(hlt.error ? hlt.error.message : "The bridge refused the request.");
        set("bridge", "ok", "Bridge " + hlt.bridge + " is running (" + hlt.driver + ").");
      } catch (e) {
        const perm = await DF.bridge.permissionState();
        set("bridge", "bad", e.bridgeDown ? "No answer from the bridge." + (perm === "denied" ? " Chrome is blocking this site from reaching apps on your device: click the icon left of the address bar, open Site settings and allow it." : "") : String(e.message || e), e.bridgeDown ? ui.bridgeHelp() : null);
        set("server", "skip", "Needs the bridge.");
        set("db", "skip", "Needs the bridge.");
        return false;
      }
      try {
        const info = await DF.bridge.getInfo();
        if (!info.ok) throw new Error(info.error.message);
        set("server", "ok", info.version_text, h("p", { class: "muted" }, "Server " + info.server + ", signed in as " + info.login + " (" + (info.auth === "windows" ? "Windows Authentication" : "SQL login") + ")."));
      } catch (e) { set("server", "bad", String(e.message || e)); set("db", "skip", "Needs SQL Server."); return false; }
      await checkDb();
      return true;
    }
    async function checkDb() {
      set("db", "run", "Checking...");
      const build = (label) => h("button", { class: "btn primary small", onclick: () => buildDb(false) }, label);
      try {
        const want = (await DF.fetchJson("content/schema.json")).version;
        const cur = await DF.sql.seedVersion();
        if (cur.version === want) {
          try { await DF.bridge.exec({ database: "master", tx: "auto", timeout: 10, sql: "ALTER DATABASE DEForge SET AUTO_CLOSE OFF;" }); } catch (e) { /* only a speed setting */ }
          const r = await DF.bridge.exec({ sql: "SELECT (SELECT COUNT(*) FROM core.customers) AS customers, (SELECT COUNT(*) FROM market.orders) AS orders;" });
          const row = r.ok ? DF.sql.lastSet(r).rows[0] : null;
          set("db", "ok", "DEForge is built (data version " + want + ")" + (row ? ": " + row[0] + " customers, " + row[1] + " orders." : "."), h("button", { class: "btn ghost small", onclick: () => buildDb(true) }, "Rebuild from scratch"));
        } else if (cur.version > 0) set("db", "bad", "DEForge exists but holds an older data version (" + cur.version + ", current is " + want + ").", build("Update practice database"));
        else set("db", "bad", "The practice database is not built yet.", build("Build practice database"));
      } catch (e) { set("db", "bad", DF.bridge.explain(e)); }
    }
    async function buildDb(ask) {
      if (ask && !confirm("Rebuild DEForge? The database is dropped and loaded again. Your solutions on this site are safe. Tables you created yourself in the schema lab are removed; run your project scripts again if you need them.")) return;
      const bar = h("div", { class: "meter wide" }, h("i", { style: { width: "0%" } }));
      const msg = h("p", null, "Starting...");
      rows.db.state.className = "state run";
      rows.db.state.textContent = "building";
      rows.db.detail.innerHTML = "";
      rows.db.detail.append(msg, bar);
      try {
        await DF.sql.seed((pct, text) => { bar.firstChild.style.width = pct + "%"; msg.textContent = text; });
        DF.toast("Practice database built", "ok");
        await checkDb();
      } catch (e) { set("db", "bad", DF.bridge.explain(e), h("button", { class: "btn small", onclick: () => buildDb(false) }, "Try again")); }
    }
    function checkGithub() {
      const g = DF.github;
      if (g.connected()) set("github", "ok", "Connected to " + g.conf().repo + ". " + g.pending().length + " solution(s) waiting to be published.");
      else set("github", "warn", "Not connected. Solutions stay on DE Forge only.", h("a", { class: "btn small", href: "#/settings" }, "Connect in Settings"));
    }
    async function runAll() {
      await Promise.all([checkAccounts(), checkPython(), checkBridge()]);
      checkGithub();
    }

    /* ---- verify every task with its own reference solution ---- */
    const vbox = h("div", { class: "verify" });
    async function verifyAll() {
      vbox.innerHTML = "";
      const head = h("p", { class: "running" }, "Starting...");
      const table = h("div", { class: "verify-list" });
      vbox.append(head, table);
      const tasks = C.allTasks.filter((t) => t.type === "sql" || t.type === "python");
      const lines = [], fails = [];
      let n = 0;
      for (const t of tasks) {
        n++;
        head.textContent = "Verifying " + n + " of " + tasks.length + ": " + t.id;
        let ok = false, note = "", server = "", retried = false;
        const t0 = Date.now();
        try {
          if (t.type === "python") {
            const r = await DF.py.run(t.solution, { tests: t.tests, files: t.files, packages: t.packages, timeoutSec: t.timeout });
            ok = r.passed;
            if (!ok) note = r.error || r.tests.filter((x) => !x.ok).map((x) => x.name + ": " + x.message).join(" | ");
          } else {
            let r = await DF.sql.check(t, t.solution);
            if (!r.passed && r.error && r.error.timeout) { retried = true; r = await DF.sql.check(t, t.solution); }
            ok = r.passed;
            if (r.mine) server = (r.mine.ms || 0) + " + " + ((r.ref && r.ref.ms) || 0);
            if (!ok) note = r.error ? (r.error.number ? "[" + r.error.number + "] " : "") + r.error.message : r.cmp.problems.join(" ");
            else if (!(t.check && t.check.allowEmpty) && r.refSet.rows.length === 0) { ok = false; note = "The reference solution returned no rows."; }
          }
        } catch (e) { note = DF.bridge.explain(e); if (e.bridgeDown) { fails.push(t.id + ": " + note); table.appendChild(h("div", { class: "vrow bad" }, t.id, h("span", null, note))); break; } }
        const ms = Date.now() - t0;
        lines.push((ok ? "PASS " : "FAIL ") + t.id + " (" + ms + " ms" + (server && ms > 3000 ? ", server " + server : "") + (retried ? ", second try" : "") + ")" + (ok ? "" : "  " + note.replace(/\s+/g, " ")));
        if (!ok) { fails.push(t.id); table.appendChild(h("div", { class: "vrow bad" }, h("b", null, t.id + " " + t.title), h("pre", { class: "err" }, note))); }
      }
      const info = DF.bridge.info || {};
      const report = ["DE Forge verify report", "site " + DF.VERSION + ", content " + (C.index.version || "?") + ", " + new Date().toISOString(),
        "server: " + (info.version_text || "unknown"), "driver: " + (info.driver || "unknown"), "python: " + (DF.py.version || "not started"),
        "result: " + (lines.length - fails.length) + " passed, " + fails.length + " failed, " + tasks.length + " total", ""].concat(lines).join("\n");
      head.className = "";
      head.textContent = fails.length ? fails.length + " of " + tasks.length + " tasks failed. Copy the report and send it to the course author." : "All " + tasks.length + " tasks verified on your machine.";
      vbox.insertBefore(h("div", { class: "row" }, h("button", { class: "btn small", onclick: async () => DF.toast((await DF.copy(report)) ? "Report copied" : "Could not copy", "ok") }, "Copy report")), table);
      vbox.dataset.report = report;
      window.__verifyReport = report;
    }

    setTimeout(runAll, 50);
    return h("div", { class: "page" },
      h("h1", null, "System check"),
      h("p", { class: "muted lede" }, "Everything DE Forge needs on this device. Python tasks need only the browser; SQL tasks need the bridge and SQL Server on this computer."),
      h("section", { class: "panel" }, list, h("div", { class: "row" }, h("button", { class: "btn", onclick: runAll }, "Check again"))),
      h("section", { class: "panel" },
        h("h2", null, "Verify all tasks"),
        h("p", { class: "muted" }, "Runs the reference solution of every task through the same checker you use. Do this once after setup, and again after each content update."),
        h("div", { class: "row" }, h("button", { class: "btn", id: "verify-all", onclick: verifyAll }, "Verify all tasks")), vbox));
  };

  /* =====================================================================  SETTINGS  */
  V.settings = function () {
    const st = S.settings();
    const cloud = S.mode === "cloud";

    /* account */
    const pw = h("input", { type: "password", placeholder: "New password", minlength: "6", autocomplete: "new-password" });
    const account = h("section", { class: "panel" }, h("h2", null, "Account"),
      cloud ? [
        h("p", null, "Signed in as ", h("b", null, S.user.email), "."),
        h("div", { class: "row" }, pw, h("button", { class: "btn", onclick: async () => { if (pw.value.length < 6) return DF.toast("Use at least 6 characters", "bad"); const r = await S.setPassword(pw.value); DF.toast(r.error || "Password changed", r.error ? "bad" : "ok"); pw.value = ""; } }, "Change password")),
        h("div", { class: "row" }, h("button", { class: "btn ghost", onclick: () => { history.replaceState(null, "", location.pathname + "#/"); S.signOut(); } }, "Sign out")),
      ] : h("p", { class: "muted" }, "Accounts are not configured on this site yet. Progress is stored in this browser only."));

    /* plan */
    const start = h("input", { type: "date", value: st.start || "" });
    const daily = h("input", { type: "number", min: "1", max: "12", step: "0.5", value: String(st.daily || 4) });
    const plan = h("section", { class: "panel" }, h("h2", null, "Plan"),
      h("p", { class: "muted" }, "The pace on the Today page compares the course hours you have completed with this plan. Missing a day is fine: the plan counts hours, so you can catch up."),
      h("div", { class: "row" }, h("label", null, "Start date", start), h("label", null, "Hours per day", daily),
        h("button", { class: "btn", onclick: () => { S.setSettings({ start: start.value || null, daily: Math.max(1, parseFloat(daily.value) || 4) }); DF.toast("Plan saved", "ok"); } }, "Save plan")));

    /* github */
    const ghBox = h("div");
    function drawGh() {
      const g = DF.github, c = g.conf();
      ghBox.innerHTML = "";
      if (g.connected()) {
        const waiting = g.pending().length;
        ghBox.append(
          h("p", null, "Connected as ", h("b", null, "@" + c.login), ". Solutions are published to ", h("a", { href: g.repoUrl(), target: "_blank", rel: "noopener" }, c.repo), "."),
          h("p", { class: "muted" }, g.busy ? "Publishing, " + g.queueLeft + " to go..." : waiting ? waiting + " solved task(s) waiting to be published." : "Everything you solved is published."),
          g.lastError ? ui.callout("bad", "Last publish failed", h("p", null, g.lastError)) : null,
          h("label", { class: "check" }, h("input", { type: "checkbox", checked: c.auto !== false, onchange: (e) => g.setAuto(e.target.checked) }), " Publish automatically when a task passes"),
          h("div", { class: "row" },
            h("button", { class: "btn", disabled: g.busy || !waiting, onclick: () => g.kick(true) }, "Publish now"),
            h("button", { class: "btn ghost danger", onclick: () => { if (confirm("Disconnect GitHub on this device? Your repository stays as it is.")) g.disconnect(); } }, "Disconnect")));
        return;
      }
      if (c && c.invalid) ghBox.append(ui.callout("bad", "GitHub access expired", h("p", null, "Connect again to keep publishing.")));
      if (g.lastError) ghBox.append(ui.callout("bad", "Could not connect", h("p", null, g.lastError)));
      ghBox.append(h("p", null, "Connect once, and every solution that passes its check is committed to a repository named ", h("code", null, DF.cfg.repoName), " in your GitHub account: one commit per task, tidy folders per day, and a README with your progress table."));
      if (cloud && DF.cfg.githubOAuth) {
        ghBox.append(h("div", { class: "row" }, h("button", {
          class: "btn primary", onclick: async (e) => { e.target.disabled = true; DF.ls.del("deforge:ghretry"); try { await DF.github.connectOAuth(); } catch (err) { DF.github.lastError = err.message; e.target.disabled = false; drawGh(); } },
        }, "Connect GitHub")),
          h("p", { class: "muted" }, "GitHub will ask you to approve access to your public repositories. The access key is kept in this browser only."));
      }
      const tok = h("input", { type: "password", placeholder: "github_pat_...", autocomplete: "off", spellcheck: "false" });
      const repoNew = "https://github.com/new?name=" + encodeURIComponent(DF.cfg.repoName) + "&description=" + encodeURIComponent("Daily data engineering practice in T-SQL and Python") + "&visibility=public";
      ghBox.append(h("details", { class: "token-way", open: !(cloud && DF.cfg.githubOAuth) },
        h("summary", null, cloud && DF.cfg.githubOAuth ? "Use a personal access token instead" : "Connect with a personal access token"),
        h("ol", null,
          h("li", null, h("a", { href: repoNew, target: "_blank", rel: "noopener" }, "Create a public repository named " + DF.cfg.repoName), " and tick Add a README."),
          h("li", null, "Create a ", h("a", { href: "https://github.com/settings/personal-access-tokens/new", target: "_blank", rel: "noopener" }, "fine-grained token"), ": Repository access, Only select repositories, choose " + DF.cfg.repoName + "; Permissions, Repository, Contents: Read and write."),
          h("li", null, "Paste the token here. It is stored in this browser only and can write to that one repository.")),
        h("div", { class: "row" }, tok, h("button", {
          class: "btn", onclick: async (e) => { e.target.disabled = true; try { await DF.github.connectToken(tok.value); } catch (err) { DF.github.lastError = err.message; } e.target.disabled = false; drawGh(); },
        }, "Connect with token"))));
    }
    drawGh();
    DF.onLeave(DF.github.on(drawGh));
    const github = h("section", { class: "panel" }, h("h2", null, "GitHub"), ghBox);

    /* bridge */
    const burl = h("input", { type: "text", value: DF.bridge.url(), spellcheck: "false" });
    const bridge = h("section", { class: "panel" }, h("h2", null, "Bridge"),
      h("p", { class: "muted" }, "Address of the bridge on this computer. Change it only if you started the bridge on another port."),
      h("div", { class: "row" }, burl, h("button", { class: "btn", onclick: () => { DF.bridge.setUrl(burl.value.trim() === DF.cfg.bridgeUrl ? "" : burl.value.trim()); DF.toast("Bridge address saved", "ok"); } }, "Save")),
      ui.bridgeHelp());

    /* reset */
    const danger = h("section", { class: "panel" }, h("h2", null, "Start over"),
      h("p", { class: "muted" }, "Clears your code and progress for every task, on every device. Your GitHub repository is not touched."),
      h("button", {
        class: "btn danger", onclick: () => {
          if (!confirm("Reset ALL progress? This cannot be undone.")) return;
          P.resetTasks(C.allTasks);
          S.clear(C.days.map((d) => "__exam_" + d.id));
          S.setSettings({ start: null });
          DF.toast("All progress reset", "ok");
          DF.go("#/");
        },
      }, "Reset all progress"));

    return h("div", { class: "page" }, h("h1", null, "Settings"), account, plan, github, bridge, danger);
  };
})();
