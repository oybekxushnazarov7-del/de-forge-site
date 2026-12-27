/* DE Forge: publishes every solved task to the learner's own GitHub repository.
   One commit per task (solution file + refreshed README), made through the GitHub REST API from the browser.
   The access token stays in this browser only; it is never sent to Supabase or anywhere else. */
(function () {
  "use strict";
  const DF = window.DF;
  const API = "https://api.github.com";
  const gh = (DF.github = { busy: false, queueLeft: 0, lastError: null, lastPush: null, course: null, _subs: new Set() });

  gh.on = function (fn) { gh._subs.add(fn); return () => gh._subs.delete(fn); };
  function emit() { gh._subs.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } }); }

  function key() { const u = DF.store.user; return u ? "deforge:gh:" + u.id : null; }
  gh.conf = function () { const k = key(); return (k && DF.ls.get(k, null)) || null; };
  function saveConf(c) { const k = key(); if (k) { if (c) DF.ls.set(k, c); else DF.ls.del(k); } emit(); }
  gh.connected = function () { const c = gh.conf(); return !!(c && c.token && c.repo && !c.invalid); };
  gh.repoUrl = function () { const c = gh.conf(); return c && c.repo ? "https://github.com/" + c.repo : null; };

  async function api(token, method, path, body) {
    let res;
    try {
      res = await fetch(API + path, {
        method,
        headers: Object.assign({ Authorization: "Bearer " + token, Accept: "application/vnd.github+json" },   // only headers GitHub's CORS policy allows
          body ? { "Content-Type": "application/json" } : {}),
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) { const err = new Error("Could not reach GitHub. Check your internet connection."); err.network = true; throw err; }
    if (res.status === 204) return null;
    let json = null;
    try { json = await res.json(); } catch (e) { /* no body */ }
    if (!res.ok) {
      const err = new Error((json && json.message) || "GitHub answered " + res.status);
      err.status = res.status;
      err.remaining = res.headers.get("x-ratelimit-remaining");
      throw err;
    }
    return json;
  }

  /* ---------- connecting ---------- */
  gh.connectOAuth = async function () {
    const sb = DF.store.sb;
    if (!sb) throw new Error("Sign in first.");
    sessionStorage.setItem("deforge:after", "#/settings");
    sessionStorage.setItem("deforge:ghflow", "1");
    const options = { scopes: "public_repo", redirectTo: DF.siteUrl() };
    let linked = false;
    try { const r = await sb.auth.getUserIdentities(); linked = !!(r.data && (r.data.identities || []).some((i) => i.provider === "github")); } catch (e) { /* assume not linked */ }
    const r = linked ? await sb.auth.signInWithOAuth({ provider: "github", options }) : await sb.auth.linkIdentity({ provider: "github", options });
    if (r.error) { sessionStorage.removeItem("deforge:ghflow"); throw new Error(describeAuth(r.error)); }
  };
  function describeAuth(e) {
    const m = (e && e.message) || String(e);
    if (/manual linking/i.test(m)) return "GitHub linking is switched off in Supabase. The site owner needs to enable 'Allow manual linking' (SETUP.md, step 5). You can use a token instead.";
    if (/provider is not enabled|Unsupported provider/i.test(m)) return "The GitHub provider is not enabled in Supabase yet (SETUP.md, step 5). You can use a token instead.";
    return m;
  }
  gh.describeAuth = describeAuth;

  /* called by the store when Supabase hands us a provider token after the GitHub redirect */
  gh.captureToken = function (token, user) {
    if (!token || !/^gh[a-z]_/.test(token) || !user) return;
    const k = "deforge:gh:" + user.id;
    const cur = DF.ls.get(k, null) || {};
    if (cur.token === token && !cur.invalid) return;
    DF.ls.set(k, Object.assign({ auto: true }, cur, { token, invalid: false, via: "oauth" }));
    sessionStorage.removeItem("deforge:ghflow");
    setTimeout(() => gh.finishConnect().catch((e) => { gh.lastError = e.message; emit(); }), 50);
  };

  gh.connectToken = async function (token) {
    token = (token || "").trim();
    if (!/^(gh[a-z]_|github_pat_)/.test(token)) throw new Error("That does not look like a GitHub token. It should start with github_pat_ or ghp_.");
    const cur = gh.conf() || {};
    saveConf(Object.assign({ auto: true }, cur, { token, invalid: false, via: "token" }));
    try { await gh.finishConnect(); } catch (e) { const c = gh.conf(); if (c) { delete c.token; saveConf(c.repo ? c : null); } throw e; }
  };

  gh.finishConnect = async function () {
    const c = gh.conf();
    if (!c || !c.token) throw new Error("No GitHub token.");
    gh.lastError = null;
    const me = await api(c.token, "GET", "/user");
    const name = DF.cfg.repoName || "de-forge";
    let repo;
    try { repo = await api(c.token, "GET", "/repos/" + me.login + "/" + name); }
    catch (e) {
      if (e.status !== 404) throw e;
      try {
        repo = await api(c.token, "POST", "/user/repos", {
          name, private: false, auto_init: true, has_wiki: false, has_projects: false,
          description: "Daily data engineering practice in T-SQL and Python. Every solution passed automated checks on DE Forge.",
        });
        await DF.sleep(1500);
      } catch (e2) {
        if (e2.status === 403 || e2.status === 404) throw new Error("This token cannot create repositories. Create a public repository named '" + name + "' on GitHub first (tick 'Add a README'), give the token access to it, then connect again.");
        throw e2;
      }
    }
    if (repo.permissions && repo.permissions.push === false) throw new Error("This token cannot write to " + repo.full_name + ". Give it 'Contents: Read and write' permission.");
    saveConf(Object.assign({}, c, { login: me.login, uid: me.id, name: me.name || me.login, repo: repo.full_name, branch: repo.default_branch || "main", invalid: false, connectedAt: c.connectedAt || new Date().toISOString() }));
    DF.toast("GitHub connected: " + repo.full_name, "ok");
    gh.kick();
    return repo.full_name;
  };

  gh.disconnect = function () { saveConf(null); gh.lastError = null; };
  gh.setAuto = function (on) { const c = gh.conf(); if (c) { c.auto = !!on; saveConf(c); if (on) gh.kick(); } };

  /* ---------- what to publish ---------- */
  const folderOf = (t) => (t.type === "sql" ? "sql" : t.type === "project" ? "project" : "python");
  const publishable = (t) => t.type === "sql" || t.type === "python" || t.type === "project";
  function fileFor(t) {
    const day = gh.course.dayOf[t.id];
    const ext = t.type === "sql" ? "sql" : "py";
    const folder = "day-" + String(day.n).padStart(2, "0") + "-" + (day.slug || DF.slug(day.title));
    return folder + "/" + folderOf(t) + "/" + String(t.ordinal).padStart(2, "0") + "-" + DF.slug(t.title) + "." + ext;
  }
  function wrap(text, width, indent) {
    const words = String(text || "").replace(/\s+/g, " ").trim().split(" ");
    const lines = [];
    let cur = "";
    words.forEach((w) => { if ((cur + " " + w).trim().length > width) { lines.push(cur); cur = w; } else cur = (cur + " " + w).trim(); });
    if (cur) lines.push(cur);
    return lines.join("\n" + indent);
  }
  function fileBody(t, d) {
    const day = gh.course.dayOf[t.id];
    const solved = DF.ymd(d.at ? new Date(d.at) : new Date());
    const code = String(d.code || "").replace(/\r\n/g, "\n").replace(/\s+$/, "") + "\n";
    const kind = t.type === "sql" ? "SQL" : t.type === "project" ? "Project" : "Python";
    if (t.type === "project") {
      const note = "Day " + day.n + ", " + t.title + "\nTopic  : " + (t.topic || day.title) + "\nBrief  : " + wrap(t.brief || "", 84, "         ") + "\nSolved : " + solved + " on DE Forge (the loaded data was checked in SQL Server)";
      return note.split("\n").map((l) => "# " + l).join("\n") + "\n\n" + code;
    }
    const head = [
      "Day " + day.n + ", " + kind + " task " + t.ordinal + ": " + t.title,
      "Topic  : " + (t.topic || day.title),
      "Brief  : " + wrap(t.brief || "", 84, "         "),
      "Solved : " + solved + " on DE Forge (" + (t.type === "sql" ? "result checked against the reference on SQL Server" : "passed " + (t.tests || []).length + " automated tests") + ")",
    ];
    if (t.type === "sql") return "/*\n  " + head.join("\n  ").replace(/\*\//g, "* /") + "\n*/\n\n" + code;
    return '"""\n' + head.join("\n").replace(/"""/g, "'''") + '\n"""\n\n' + code;
  }

  function readme() {
    const C = gh.course, S = DF.store;
    const rows = [];
    let total = 0, sec = 0;
    const activeDays = new Set(), skills = [], projects = [];
    C.allTasks.forEach((t) => {
      const d = S.get(t.id);
      if (t.type !== "project" || d.st !== "solved") return;
      if (d.at) activeDays.add(DF.ymd(new Date(d.at)));
      const name = t.title.replace(/^Project: /, "");
      projects.push("- **" + name.charAt(0).toUpperCase() + name.slice(1) + "** (day " + C.dayOf[t.id].n + "): " + (t.brief || "") + (d.code ? " See `" + fileFor(t) + "`." : ""));
    });
    C.days.forEach((day) => {
      const tasks = (C.tasksOfDay[day.id] || []).filter((t) => t.type === "sql" || t.type === "python");
      if (!tasks.length) return;
      let sqlDone = 0, pyDone = 0, last = "";
      tasks.forEach((t) => {
        const d = S.get(t.id);
        if (d.st !== "solved") return;
        total++;
        sec += d.sec || 0;
        if (t.type === "sql") sqlDone++; else pyDone++;
        const when = d.at ? DF.ymd(new Date(d.at)) : "";
        if (when) { activeDays.add(when); if (when > last) last = when; }
      });
      if (!sqlDone && !pyDone) return;
      if (day.sql && day.py && !/^timed|^hard timed/.test(day.sql)) skills.push("| " + String(day.n).padStart(2, "0") + " | " + (sqlDone ? day.sql : "") + " | " + (pyDone ? day.py : "") + " |");
      const nSql = tasks.filter((t) => t.type === "sql").length, nPy = tasks.length - nSql;
      rows.push("| " + String(day.n).padStart(2, "0") + " | " + day.title + " | " + (nSql ? sqlDone + " / " + nSql : "-") + " | " + (nPy ? pyDone + " / " + nPy : "-") + " | " + last + " |");
    });
    const site = DF.siteUrl();
    const out = [
      "# DE Forge: data engineering practice log", "",
      "Hands-on practice in **T-SQL (SQL Server)** and **Python**, built up day by day.", "",
      "Every file in this repository is a solution I wrote on [DE Forge](" + site + "). SQL solutions are checked against a reference result on a real SQL Server database, and Python solutions against automated tests, before they land here.", "",
      "## Progress", "",
      "| Day | Focus | SQL | Python | Last solved |", "|-----|-------|-----|--------|-------------|",
    ].concat(rows.length ? rows : ["| - | Just getting started | - | - | - |"]);
    out.push("", "**Total:** " + total + " task" + (total === 1 ? "" : "s") + " solved, " + DF.fmtHours(sec) + " hours of focused practice, " + activeDays.size + " active day" + (activeDays.size === 1 ? "" : "s") + ".", "");
    if (projects.length) out.push("## Projects", "", ...projects, "");
    if (skills.length) out.push("## Topics covered so far", "", "| Day | SQL | Python |", "|-----|-----|--------|", ...skills, "");
    out.push("## How this repository is organised", "",
      "- `day-NN-topic/sql/` holds the T-SQL solutions, one file per task.",
      "- `day-NN-topic/python/` holds the Python solutions, one file per task.",
      "- `day-NN-topic/project/` holds the larger scripts I wrote in VS Code against the real server.",
      "- Each file starts with the task title, its topic and the date it was solved.", "",
      "The practice database models a fictional Uzbek super-app (marketplace, payments and HR) with about 50,000 rows, and an event log with 200,000 rows for performance work.", "");
    return out.join("\n");
  }

  /* ---------- committing ---------- */
  async function commit(c, files, message, dateIso) {
    const base = "/repos/" + c.repo;
    let ref;
    try { ref = await api(c.token, "GET", base + "/git/ref/heads/" + encodeURIComponent(c.branch)); }
    catch (e) {
      if (e.status !== 409 && e.status !== 404) throw e;
      // empty repository: create the first commit through the contents API
      await api(c.token, "PUT", base + "/contents/README.md", { message: "docs: start the practice log", content: btoa(unescape(encodeURIComponent("# DE Forge: data engineering practice log\n"))) });
      await DF.sleep(1200);
      ref = await api(c.token, "GET", base + "/git/ref/heads/" + encodeURIComponent(c.branch));
    }
    const parent = ref.object.sha;
    const parentCommit = await api(c.token, "GET", base + "/git/commits/" + parent);
    const tree = await api(c.token, "POST", base + "/git/trees", {
      base_tree: parentCommit.tree.sha,
      tree: files.map((f) => ({ path: f.path, mode: "100644", type: "blob", content: f.content })),
    });
    if (tree.sha === parentCommit.tree.sha) return null;
    const body = { message, tree: tree.sha, parents: [parent] };
    if (dateIso) {
      const who = { name: c.name || c.login, email: c.uid + "+" + c.login + "@users.noreply.github.com", date: dateIso };
      body.author = who;
      body.committer = who;
    }
    const made = await api(c.token, "POST", base + "/git/commits", body);
    await api(c.token, "PATCH", base + "/git/refs/heads/" + encodeURIComponent(c.branch), { sha: made.sha });
    return made.sha;
  }

  gh.pending = function () {
    if (!gh.course) return [];
    const out = [];
    gh.course.allTasks.forEach((t) => {
      if (!publishable(t)) return;
      const d = DF.store.get(t.id);
      if (d.st === "solved" && d.code && DF.hash(d.code) !== d.gh) out.push(t);
    });
    out.sort((a, b) => String(DF.store.get(a.id).at || "").localeCompare(String(DF.store.get(b.id).at || "")));
    return out;
  };

  /* push everything that is solved but not yet published (oldest first) */
  gh.kick = async function (force) {
    const c0 = gh.conf();
    if (!gh.course || gh.busy || !gh.connected() || (!c0.auto && !force)) return;
    gh.busy = true;
    gh.lastError = null;
    emit();
    try {
      let list = gh.pending();
      gh.queueLeft = list.length;
      emit();
      while (list.length) {
        const c = gh.conf();
        if (!c || !c.token) break;
        const t = list[0], d = DF.store.get(t.id), day = gh.course.dayOf[t.id];
        const scope = "day-" + String(day.n).padStart(2, "0") + "/" + folderOf(t);
        const title = t.title.replace(/^Project: /, ""), subject = title.charAt(0).toLowerCase() + title.slice(1);
        const first = !d.gh;
        const message = (first ? "feat(" + scope + "): " + subject : "refactor(" + scope + "): rework " + subject)
          + "\n\n" + (t.type === "sql" ? "SQL" : t.type === "project" ? "Project" : "Python") + " task " + t.ordinal + " of day " + day.n + (t.topic ? ". Topic: " + t.topic + "." : ".");
        const solvedAt = d.at ? Date.parse(d.at) : Date.now();
        const backdate = first && Date.now() - solvedAt > 10 * 60 * 1000 ? new Date(solvedAt).toISOString().replace(/\.\d+Z$/, "Z") : null;
        const files = [{ path: fileFor(t), content: fileBody(t, d) }, { path: "README.md", content: readme() }];
        let attempt = 0;
        for (;;) {
          try { await commit(c, files, message, backdate); break; }
          catch (e) { if ((e.status === 422 || e.status === 409) && attempt++ < 2) { await DF.sleep(800); continue; } throw e; }
        }
        DF.store.set(t.id, { gh: DF.hash(d.code) });
        gh.lastPush = Date.now();
        list = gh.pending();
        gh.queueLeft = list.length;
        emit();
      }
    } catch (e) {
      if (e.status === 401) { const c = gh.conf(); if (c) { c.invalid = true; saveConf(c); } gh.lastError = "GitHub no longer accepts the saved access. Connect GitHub again in Settings."; }
      else if (e.status === 403 && e.remaining === "0") gh.lastError = "GitHub's hourly limit was reached. The remaining solutions will be published later.";
      else if (e.status === 404) gh.lastError = "The repository was not found. If you renamed or deleted it, reconnect GitHub in Settings.";
      else gh.lastError = e.message;
    } finally {
      gh.busy = false;
      emit();
    }
  };
})();
