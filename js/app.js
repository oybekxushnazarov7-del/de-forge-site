/* DE Forge: course model, progress logic, router, shell and the main pages */
(function () {
  "use strict";
  const DF = window.DF, h = DF.h, S = DF.store;
  const REVIEW_GAPS = [1, 3, 7];          // days until the 1st, 2nd and 3rd review of a drill task
  const DEFAULT_DAY_MIN = 240;

  /* =====================================================================  COURSE  */
  const C = (DF.course = { index: null, days: [], tasksOfDay: {}, allTasks: [], byId: {}, dayOf: {}, dayById: {}, secOf: {} });

  async function fetchJson(url) {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error("Could not load " + url + " (" + res.status + ")");
    return res.json();
  }
  DF.fetchJson = fetchJson;

  async function loadCourse() {
    const idx = await fetchJson("content/index.json");
    C.index = idx;
    C.days = idx.days;
    await Promise.all(C.days.filter((d) => d.ready).map(async (d) => {
      try { d.data = await fetchJson("content/" + d.file); }
      catch (e) { console.warn(e.message); d.ready = false; }      // a day whose file is missing simply shows as "later update"
    }));
    C.days.forEach((day) => {
      C.dayById[day.id] = day;
      const list = [];
      const count = { sql: 0, python: 0, action: 0 };
      (day.data ? day.data.sections : []).forEach((sec) => {
        sec.tasks.forEach((t) => {
          t.section = sec.id;
          count[t.type] = (count[t.type] || 0) + 1;
          t.ordinal = count[t.type];
          list.push(t);
          C.byId[t.id] = t;
          C.dayOf[t.id] = day;
          C.secOf[t.id] = sec;
        });
      });
      C.tasksOfDay[day.id] = list;
      C.allTasks.push(...list);
      day.minutes = list.length ? list.reduce((n, t) => n + (t.optional ? 0 : t.minutes || 0), 0) : (day.n === 0 ? 30 : DEFAULT_DAY_MIN);
    });
    DF.github.course = C;
  }

  /* =====================================================================  PROGRESS  */
  const P = (DF.prog = {});
  P.status = function (t) {
    const d = S.get(t.id);
    if (d.st === "solved") return t.drill && !(d.rev && d.rev.done) ? "forged" : "tempered";
    return d.code || d.tries || d.q || d.cards ? "started" : "new";
  };
  P.isSolved = (t) => S.get(t.id).st === "solved";
  P.dayStats = function (day) {
    const tasks = (C.tasksOfDay[day.id] || []).filter((t) => !t.optional);
    let solved = 0, doneMin = 0;
    tasks.forEach((t) => { if (P.isSolved(t)) { solved++; doneMin += t.minutes || 0; } });
    return { total: tasks.length, solved, minutes: day.minutes, doneMin, pct: day.minutes ? Math.min(1, doneMin / day.minutes) : 0, complete: tasks.length > 0 && solved === tasks.length };
  };
  P.totals = function () {
    let total = 0, done = 0, spent = 0, solved = 0;
    C.days.forEach((day) => { const st = P.dayStats(day); total += day.minutes; done += st.doneMin; solved += st.solved; });
    S.taskIds().forEach((id) => { spent += S.get(id).sec || 0; });
    return { totalMin: total, doneMin: done, spentSec: spent, solved };
  };
  P.due = function () {
    const today = DF.ymd();
    return C.allTasks.filter((t) => { const d = S.get(t.id); return t.drill && d.st === "solved" && d.rev && !d.rev.done && d.rev.due <= today; })
      .sort((a, b) => S.get(a.id).rev.due.localeCompare(S.get(b.id).rev.due));
  };
  P.upcoming = function () {
    const today = DF.ymd();
    return C.allTasks.filter((t) => { const d = S.get(t.id); return t.drill && d.st === "solved" && d.rev && !d.rev.done && d.rev.due > today; })
      .sort((a, b) => S.get(a.id).rev.due.localeCompare(S.get(b.id).rev.due));
  };
  P.nextTask = function () {
    for (const day of C.days) { if (!day.ready) continue; for (const t of C.tasksOfDay[day.id]) if (!t.optional && !P.isSolved(t)) return t; }
    return null;
  };
  P.neighbours = function (t) {
    const list = C.tasksOfDay[C.dayOf[t.id].id], i = list.indexOf(t);
    let next = list[i + 1] || null;
    if (!next) { const di = C.days.indexOf(C.dayOf[t.id]); const nd = C.days[di + 1]; if (nd && nd.ready) next = C.tasksOfDay[nd.id][0] || null; }
    return { prev: list[i - 1] || null, next };
  };
  P.streak = function () {
    const days = new Set();
    S.taskIds().forEach((id) => { const d = S.get(id); if (d.at) days.add(DF.ymd(new Date(d.at))); if (d.rev && d.rev.last) days.add(DF.ymd(new Date(d.rev.last))); });
    let n = 0, cur = DF.ymd();
    if (!days.has(cur)) cur = DF.addDays(cur, -1);
    while (days.has(cur)) { n++; cur = DF.addDays(cur, -1); }
    return n;
  };
  P.pace = function () {
    const st = S.settings(), tot = P.totals();
    const daily = st.daily || 4;
    if (!st.start) return { started: false, daily, doneH: tot.doneMin / 60, totalH: tot.totalMin / 60 };
    const dayNo = Math.max(1, DF.daysBetween(st.start, DF.ymd()) + 1);
    /* four hours a day are one plan day: its new tasks plus the reviews that are due. Other daily hours stretch or shorten the plan. */
    let left = (dayNo * daily) / 4, min = 0;
    C.days.forEach((day) => { if (day.n === 0) { min += day.minutes; return; } const part = Math.max(0, Math.min(1, left)); min += day.minutes * part; left -= part; });
    const target = Math.min(tot.totalMin, min) / 60;                       // where the plan wants you by tonight
    return { started: true, daily, dayNo, start: st.start, doneH: tot.doneMin / 60, totalH: tot.totalMin / 60, target, delta: tot.doneMin / 60 - target };
  };
  /* called when a check passes */
  P.markSolved = function (t, code, info) {
    const d = S.get(t.id), now = new Date().toISOString(), patch = { tries: (d.tries || 0) + 1 };
    if (t.type !== "action") patch.code = code;
    patch.draft = null;
    if (info && info.elapsed) patch.best = d.best ? Math.min(d.best, info.elapsed) : info.elapsed, patch.lastTime = info.elapsed;
    if (d.st !== "solved") {
      patch.st = "solved";
      patch.at = now;
      if (t.drill) patch.rev = { stage: 0, due: DF.addDays(DF.ymd(), d.peek ? 1 : REVIEW_GAPS[0]) };
      if (!S.settings().start) S.setSettings({ start: DF.ymd(), daily: S.settings().daily || 4 });
    } else if (info && info.review && t.drill) {
      const rev = Object.assign({}, d.rev || { stage: 0 });
      const today = DF.ymd();
      if (!rev.done && (!rev.due || rev.due <= today)) {
        rev.stage = (rev.stage || 0) + 1;
        rev.n = (rev.n || 0) + 1;
        if (rev.stage >= REVIEW_GAPS.length) { rev.done = true; rev.due = null; } else rev.due = DF.addDays(today, REVIEW_GAPS[rev.stage]);
      }
      rev.last = now;
      patch.rev = rev;
    }
    S.set(t.id, patch);
    DF.github.kick();
  };
  P.reviewFailed = function (t) {
    const d = S.get(t.id);
    if (!t.drill || d.st !== "solved") return;
    S.set(t.id, { rev: { stage: 0, due: DF.addDays(DF.ymd(), 1), n: (d.rev && d.rev.n) || 0, last: new Date().toISOString() }, draft: null });
  };
  P.resetTasks = function (tasks) { S.clear(tasks.map((t) => t.id)); };

  /* =====================================================================  ROUTER + SHELL  */
  let leaveFns = [];
  DF.onLeave = (fn) => leaveFns.push(fn);
  DF.go = function (hash) { if (location.hash === hash) render(); else location.hash = hash; };
  function parseHash() {
    const raw = location.hash.replace(/^#\/?/, "");
    const [path, query] = raw.split("?");
    const parts = path.split("/").filter(Boolean);
    const q = {};
    (query || "").split("&").forEach((kv) => { if (kv) { const [k, v] = kv.split("="); q[k] = decodeURIComponent(v || ""); } });
    return { parts, q };
  }
  const isAuthFragment = () => /(^#|&)(access_token|error|error_description|provider_token)=/.test(location.hash);

  function glyph(status) { return h("span", { class: "ingot " + status, title: { new: "Not started", started: "In progress", forged: "Solved, reviews pending", tempered: "Solved" }[status] }); }
  DF.glyph = glyph;

  function shell(active, content) {
    const u = S.user;
    const due = C.index ? P.due().length : 0;
    const link = (hash, label, key, badge) => h("a", { href: hash, class: active === key ? "on" : "" }, label, badge ? h("span", { class: "badge" }, String(badge)) : null);
    const syncLabel = S.mode === "local" ? "This browser only" : { idle: "", syncing: "Syncing", ok: "Synced", error: "Offline" }[S.sync.state];
    const root = h("div", { class: "shell" },
      h("header", { class: "top" },
        h("a", { href: "#/", class: "brand" }, h("span", { class: "brand-mark", "aria-hidden": "true" }), "DE Forge"),
        h("nav", { "aria-label": "Main" },
          link("#/", "Today", "home"), link("#/review", "Review", "review", due || null), link("#/bank", "Interview bank", "bank"), link("#/tables", "Tables", "tables"),
          link("#/check", "System check", "check"), link("#/settings", "Settings", "settings")),
        h("div", { class: "top-right" },
          h("span", { class: "sync " + S.sync.state + (S.mode === "local" ? " local" : ""), id: "syncdot", title: S.sync.error || "" }, syncLabel),
          u && S.mode === "cloud" ? h("span", { class: "who", title: u.email }, u.email) : null)),
      S.mode === "local" ? h("div", { class: "banner warn" }, "Accounts are not set up yet, so progress stays in this browser. ",
        h("a", { href: "#/check" }, "Open System check"), " to finish the setup.") : null,
      h("main", { id: "main" }, content));
    return root;
  }
  DF.shell = shell;

  function mount(node) {
    const app = document.getElementById("app");
    app.innerHTML = "";
    app.appendChild(node);
    window.scrollTo(0, 0);
  }

  function render() {
    leaveFns.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
    leaveFns = [];
    if (!S.ready || !C.index) return;
    if (isAuthFragment()) {                      // returning from an e-mail link or from GitHub
      const m = location.hash.match(/error_description=([^&]+)/);
      if (m) {
        const msg = decodeURIComponent(m[1].replace(/\+/g, " "));
        setTimeout(() => DF.toast(DF.github.describeAuth({ message: msg }), "bad"), 300);
        sessionStorage.removeItem("deforge:ghflow");
        history.replaceState(null, "", location.pathname + (sessionStorage.getItem("deforge:after") || "#/"));
      } else if (!S.user) return;                // Supabase is still reading the link
      else history.replaceState(null, "", location.pathname + "#/");
    }
    if (S.mode === "cloud" && S.recovery) return mount(DF.views.auth("newpass"));
    if (S.mode === "cloud" && !S.user) return mount(DF.views.auth("signin"));
    const after = sessionStorage.getItem("deforge:after");
    if (after) { sessionStorage.removeItem("deforge:after"); if (location.hash !== after) { location.hash = after; return; } }
    const { parts, q } = parseHash();
    const V = DF.views;
    try {
      if (!parts.length) return mount(shell("home", V.home()));
      if (parts[0] === "day" && C.dayById[parts[1]]) return mount(shell("home", V.day(C.dayById[parts[1]])));
      if (parts[0] === "task" && C.byId[parts[1]]) return mount(shell(q.review ? "review" : "home", V.task(C.byId[parts[1]], q)));
      if (parts[0] === "review") return mount(shell("review", V.review()));
      if (parts[0] === "bank") return mount(shell("bank", V.bank()));
      if (parts[0] === "tables") return mount(shell("tables", V.tables()));
      if (parts[0] === "check") return mount(shell("check", V.check()));
      if (parts[0] === "settings") return mount(shell("settings", V.settings()));
      return mount(shell("home", V.home()));
    } catch (e) {
      console.error(e);
      mount(shell("", h("div", { class: "panel" }, h("h2", null, "This page hit an error"), h("pre", { class: "err" }, String(e && e.stack || e)))));
    }
  }
  DF.render = render;

  /* =====================================================================  VIEWS  */
  const V = (DF.views = {});

  /* ---------- sign in / create account / reset password ---------- */
  V.auth = function (mode) {
    const msg = h("p", { class: "form-msg", role: "status" });
    const email = h("input", { type: "email", id: "email", autocomplete: "email", required: true, placeholder: "you@example.com" });
    const pass = h("input", { type: "password", id: "password", autocomplete: mode === "signin" ? "current-password" : "new-password", required: true, minlength: "6", placeholder: mode === "signin" ? "Your password" : "At least 6 characters" });
    const titles = { signin: "Sign in", signup: "Create your account", forgot: "Reset your password", newpass: "Choose a new password" };
    const actions = { signin: "Sign in", signup: "Create account", forgot: "Send reset link", newpass: "Save new password" };
    const btn = h("button", { type: "submit", class: "btn primary wide" }, actions[mode]);
    const say = (text, kind) => { msg.textContent = text || ""; msg.className = "form-msg " + (kind || ""); };
    const form = h("form", {
      class: "auth-form", novalidate: true,
      onsubmit: async (ev) => {
        ev.preventDefault();
        const em = email.value.trim(), pw = pass.value;
        if (mode !== "newpass" && !/^\S+@\S+\.\S+$/.test(em)) return say("Enter a valid e-mail address.", "bad");
        if (mode !== "forgot" && pw.length < 6) return say("The password needs at least 6 characters.", "bad");
        btn.disabled = true;
        say("Working...");
        let r;
        if (mode === "signin") r = await S.signIn(em, pw);
        else if (mode === "signup") r = await S.signUp(em, pw);
        else if (mode === "forgot") r = await S.sendReset(em);
        else r = await S.setPassword(pw);
        btn.disabled = false;
        if (r.error) return say(r.error, "bad");
        if (r.info) return say(r.info, "ok");
        if (mode === "forgot") return say("If " + em + " has an account, a reset link is on its way. Open it on this device.", "ok");
        if (mode === "newpass") { DF.toast("Password saved", "ok"); return DF.go("#/"); }
        say("");
      },
    },
      mode !== "newpass" ? h("label", { for: "email" }, "E-mail", email) : null,
      mode !== "forgot" ? h("label", { for: "password" }, mode === "newpass" ? "New password" : "Password", pass) : null,
      btn, msg);
    const swap = (to, label) => h("button", { type: "button", class: "linkish", onclick: () => mount(V.auth(to)) }, label);
    return h("div", { class: "auth" },
      h("div", { class: "auth-side" },
        h("div", { class: "brand big" }, h("span", { class: "brand-mark", "aria-hidden": "true" }), "DE Forge"),
        h("p", { class: "auth-lede" }, "Twenty-one days of T-SQL and Python, forged by doing. Write real queries against a real SQL Server, pass the checks, and watch your repository fill up."),
        h("div", { class: "heatbar demo", "aria-hidden": "true" }, Array.from({ length: 21 }, (_, i) => h("span", { style: { "--heat": String(Math.max(0, 1 - i / 13)) } })))),
      h("div", { class: "auth-card" },
        h("h1", null, titles[mode]), form,
        h("div", { class: "auth-links" },
          mode === "signin" ? [swap("signup", "Create an account"), swap("forgot", "Forgot password?")] : null,
          mode === "signup" || mode === "forgot" ? swap("signin", "I already have an account") : null)));
  };

  /* ---------- today ---------- */
  function heatbar() {
    return h("div", { class: "heatbar", role: "img", "aria-label": "Progress through the 21 days" },
      C.days.filter((d) => d.n > 0).map((day) => {
        const st = P.dayStats(day);
        return h("a", { href: day.ready ? "#/day/" + day.id : null, class: (day.ready ? "" : "locked ") + (st.complete ? "done" : ""), style: { "--heat": String(st.pct) }, title: "Day " + day.n + ": " + day.title + (day.ready ? " (" + Math.round(st.pct * 100) + "%)" : " (coming in a later update)") }, h("i", null, String(day.n)));
      }));
  }

  V.home = function () {
    const pace = P.pace(), tot = P.totals(), next = P.nextTask(), due = P.due(), streak = P.streak();
    const cards = [];
    if (next) {
      const day = C.dayOf[next.id];
      cards.push(h("section", { class: "panel lead" },
        h("p", { class: "kicker" }, pace.started ? "Pick up where you stopped" : "Start here"),
        h("h2", null, next.title),
        h("p", { class: "muted" }, "Day " + day.n + ", " + day.title + ". About " + (next.minutes || 5) + " minutes."),
        h("a", { class: "btn primary", href: "#/task/" + next.id }, pace.started ? "Continue" : "Open the first task")));
    } else {
      cards.push(h("section", { class: "panel lead" }, h("h2", null, "Everything available is solved"), h("p", { class: "muted" }, "New days arrive with the next content update. Keep your reviews warm in the meantime.")));
    }
    cards.push(h("section", { class: "panel" },
      h("p", { class: "kicker" }, "Reviews"),
      h("h2", null, due.length ? due.length + " drill" + (due.length === 1 ? "" : "s") + " due" : "Nothing due"),
      h("p", { class: "muted" }, due.length ? "Rewrite each one from memory. This is what makes the syntax stick." : "Solved drills come back after 1, 3 and 7 days."),
      due.length ? h("a", { class: "btn", href: "#/task/" + due[0].id + "?review=1" }, "Start reviewing") : null));
    let paceText;
    if (!pace.started) paceText = "The clock starts when you solve your first task.";
    else if (pace.doneH >= pace.totalH - 0.01) paceText = "The whole plan is done.";
    else if (pace.delta >= 0) paceText = "Today's target is met" + (pace.delta >= 0.3 ? ", and you are " + pace.delta.toFixed(1) + " h ahead." : ".");
    else paceText = (-pace.delta).toFixed(1) + " h of tasks to go to reach today's target.";
    cards.push(h("section", { class: "panel" },
      h("p", { class: "kicker" }, "Pace"),
      h("h2", null, pace.doneH.toFixed(1) + " of " + Math.round(pace.totalH) + " hours"),
      h("p", { class: "muted" }, paceText + (pace.started ? " Day " + pace.dayNo + " of your plan, " + pace.daily + " h a day." : "")),
      h("p", { class: "stats" }, h("span", null, h("b", null, String(tot.solved)), " solved"), h("span", null, h("b", null, String(streak)), " day streak"), h("span", null, h("b", null, DF.fmtHours(tot.spentSec)), " h at the keyboard"))));

    const dayRow = (day) => {
      const st = P.dayStats(day);
      const inner = [
        h("span", { class: "day-no" }, day.n === 0 ? "Setup" : "Day " + day.n),
        h("span", { class: "day-main" }, h("b", null, day.title), h("small", null, day.n === 0 ? day.summary || "" : (day.sql || "") + (day.py ? "  /  " + day.py : ""))),
        day.ready ? h("span", { class: "day-prog" }, h("span", { class: "meter" }, h("i", { style: { width: Math.round(st.pct * 100) + "%" } })), st.solved + " / " + st.total) : h("span", { class: "day-prog soon" }, "Later update"),
      ];
      return day.ready ? h("a", { class: "day-row" + (st.complete ? " done" : ""), href: "#/day/" + day.id }, inner) : h("div", { class: "day-row locked" }, inner);
    };
    const phase = (title, note, days) => h("section", { class: "phase" }, h("h3", null, title, h("small", null, note)), days.map(dayRow));
    return h("div", { class: "home" },
      h("section", { class: "hero" },
        h("h1", null, pace.started ? "Keep the steel hot." : "Twenty-one days. One forge."),
        heatbar(),
        h("p", { class: "muted" }, "Each bar is a day. It heats up as you solve its tasks.")),
      h("div", { class: "cards" }, cards),
      phase("Setup", "30 minutes", C.days.filter((d) => d.n === 0)),
      phase("Strong junior", "Days 1 to 14", C.days.filter((d) => d.n >= 1 && d.n <= 14)),
      phase("Middle", "Days 15 to 21", C.days.filter((d) => d.n >= 15)));
  };

  /* ---------- one day ---------- */
  V.day = function (day) {
    const st = P.dayStats(day);
    const sections = (day.data ? day.data.sections : []).map((sec) => {
      const cheat = sec.cheat ? h("details", { class: "cheat" }, h("summary", null, "Cheat card: the syntax you will need"), h("div", { class: "md", html: DF.md(sec.cheat) })) : null;
      const exam = !!sec.exam, locked = exam && DF.exam.state(day, sec).status === "idle";
      return h("section", { class: "panel" + (exam ? " exam" : "") },
        h("h2", null, sec.title), sec.intro ? h("p", { class: "muted" }, sec.intro) : null, cheat,
        exam ? DF.exam.panel(day, sec) : null,
        h("div", { class: "task-list" }, sec.tasks.map((t) => {
          const d = S.get(t.id), status = P.status(t);
          const dueNow = t.drill && d.rev && !d.rev.done && d.rev.due <= DF.ymd();
          const inner = [
            glyph(status),
            h("span", { class: "task-title" }, t.title, t.optional ? h("em", null, " optional") : null),
            dueNow ? h("span", { class: "chip hot" }, "Review due") : null,
            DF.chips(t),
            h("span", { class: "mins" }, (t.minutes || 5) + " min")];
          return locked ? h("div", { class: "task-row locked" }, inner) : h("a", { class: "task-row", href: "#/task/" + t.id + (dueNow ? "?review=1" : "") }, inner);
        })));
    });
    return h("div", { class: "day" },
      h("p", { class: "crumbs" }, h("a", { href: "#/" }, "Today"), " / ", day.n === 0 ? "Setup" : "Day " + day.n),
      h("div", { class: "day-head" },
        h("div", null, h("h1", null, day.title), h("p", { class: "muted" }, day.data && day.data.intro ? day.data.intro : "")),
        h("div", { class: "day-meta" }, h("b", null, st.solved + " / " + st.total), h("small", null, "tasks, about " + (Math.round(day.minutes / 6) / 10) + " h"))),
      sections,
      h("div", { class: "day-foot" },
        h("button", {
          class: "btn danger ghost",
          onclick: () => { if (confirm("Reset " + (day.n === 0 ? "the setup tasks" : "day " + day.n) + "? Your code and progress for these " + st.total + " tasks will be cleared on every device.")) { P.resetTasks(C.tasksOfDay[day.id]); S.clear(["__exam_" + day.id]); DF.toast("Day reset", "ok"); render(); } },
        }, "Reset this day")));
  };

  /* ---------- review queue ---------- */
  V.review = function () {
    const due = P.due(), later = P.upcoming();
    const row = (t, extra) => { const d = S.get(t.id); return h("a", { class: "task-row", href: "#/task/" + t.id + "?review=1" }, glyph(P.status(t)), h("span", { class: "task-title" }, t.title), h("span", { class: "chip " + t.type }, t.type === "sql" ? "SQL" : "Python"), d.best ? h("span", { class: "mins" }, "best " + DF.fmtClock(d.best)) : null, h("span", { class: "mins" }, extra)); };
    return h("div", { class: "review" },
      h("h1", null, "Review"),
      h("p", { class: "muted lede" }, "Drill tasks return 1, 3 and 7 days after you solve them. Each time you rewrite the solution from a blank editor. Three clean passes and the task is tempered."),
      h("section", { class: "panel" }, h("h2", null, due.length ? "Due now" : "Nothing is due"),
        due.length ? [h("div", { class: "task-list" }, due.map((t) => row(t, "review " + ((S.get(t.id).rev.stage || 0) + 1) + " of 3"))), h("a", { class: "btn primary", href: "#/task/" + due[0].id + "?review=1" }, "Start with the first one")]
          : h("p", { class: "muted" }, later.length ? "Next review: " + DF.niceDate(S.get(later[0].id).rev.due) + "." : "Solve drill tasks and they will show up here tomorrow.")),
      later.length ? h("section", { class: "panel" }, h("h2", null, "Coming up"), h("div", { class: "task-list" }, later.slice(0, 40).map((t) => row(t, DF.niceDate(S.get(t.id).rev.due))))) : null);
  };

  /* =====================================================================  START  */
  async function start() {
    const app = document.getElementById("app");
    try {
      await Promise.all([loadCourse(), S.init()]);
    } catch (e) {
      app.innerHTML = "";
      app.appendChild(h("div", { class: "fatal" }, h("h1", null, "DE Forge could not start"), h("p", null, String(e.message || e)), h("p", null, "Reload the page. If this keeps happening, check that the content folder was uploaded.")));
      return;
    }
    S.on((type, id) => {
      if (type === "auth") return render();
      if (type === "sync") {
        const dot = document.getElementById("syncdot");
        if (dot && S.mode === "cloud") { dot.className = "sync " + S.sync.state; dot.textContent = { idle: "", syncing: "Syncing", ok: "Synced", error: "Offline" }[S.sync.state]; dot.title = S.sync.error || ""; }
        return;
      }
      if (type === "progress" && id === null) { const p = parseHash().parts[0]; if (!p || p === "day" || p === "review") render(); }
    });
    window.addEventListener("hashchange", render);
    render();
    if (sessionStorage.getItem("deforge:ghflow") && S.user) {     // linked, but Supabase returned no GitHub token: ask once more
      setTimeout(() => {
        if (!sessionStorage.getItem("deforge:ghflow") || DF.github.connected()) return;
        sessionStorage.removeItem("deforge:ghflow");
        if (!DF.ls.get("deforge:ghretry", 0)) { DF.ls.set("deforge:ghretry", 1); DF.github.connectOAuth().catch(() => {}); }
        else { DF.github.lastError = "GitHub was linked, but no access key came back. Use a personal access token instead (below)."; DF.go("#/settings"); }
      }, 2500);
    }
    setTimeout(() => DF.github.kick(), 4000);
  }
  DF.start = start;
})();
