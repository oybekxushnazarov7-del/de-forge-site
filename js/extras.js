/* DE Forge: quizzes (predict the output, SSMS labs), interview cards and bank, projects, exams */
(function () {
  "use strict";
  const DF = window.DF, h = DF.h, S = DF.store, C = DF.course, P = DF.prog, V = DF.views, ui = DF.ui;

  /* ---------- labels ---------- */
  DF.typeLabel = function (t) {
    if (t.type === "sql") return "SQL";
    if (t.type === "python") return "Python";
    if (t.type === "cards") return "Questions";
    if (t.type === "project") return "Project";
    if (t.type === "quiz") return t.kind === "lab" ? "SSMS lab" : t.kind === "predict" ? "Predict" : "Quiz";
    return "Setup";
  };
  DF.chips = function (t) {
    const cls = t.type === "quiz" || t.type === "cards" || t.type === "project" ? (t.lang === "python" ? "python" : t.lang === "sql" ? "sql" : "") : t.type;
    return [
      t.kind === "fix" ? h("span", { class: "chip fix" }, "Fix the bug") : null,
      t.drill ? h("span", { class: "chip" }, "Drill") : null,
      h("span", { class: "chip " + cls }, DF.typeLabel(t)),
    ];
  };

  /* ---------- time at the keyboard (for views without an editor) ---------- */
  DF.track = function (id) {
    let last = Date.now(), acc = 0;
    const bump = () => { last = Date.now(); };
    const flush = () => { if (acc > 0) { S.set(id, { sec: (S.get(id).sec || 0) + acc }); acc = 0; } };
    const timer = setInterval(() => { if (document.visibilityState === "visible" && Date.now() - last < 120000) acc++; if (acc >= 20) flush(); }, 1000);
    ["keydown", "mousemove", "click", "scroll"].forEach((ev) => document.addEventListener(ev, bump, { passive: true }));
    DF.onLeave(() => { clearInterval(timer); ["keydown", "mousemove", "click", "scroll"].forEach((ev) => document.removeEventListener(ev, bump)); flush(); });
  };

  /* =====================================================================  EXAMS  */
  const X = (DF.exam = {});
  X.rowId = (day) => "__exam_" + day.id;
  X.section = (t) => { const sec = C.secOf[t.id]; return sec && sec.exam ? sec : null; };
  X.state = function (day, sec) {
    const d = S.get(X.rowId(day)), mins = sec.exam.minutes, tasks = sec.tasks;
    if (!d.start) return { status: "idle", minutes: mins, total: tasks.length, pass: sec.exam.pass || 70 };
    const startMs = Date.parse(d.start), limit = startMs + mins * 60000;
    let endMs = d.end ? Date.parse(d.end) : null;
    if (!endMs && Date.now() >= limit) { endMs = limit; S.set(X.rowId(day), { end: new Date(limit).toISOString() }); }
    const until = endMs || Date.now();
    let solved = 0;
    tasks.forEach((t) => { const td = S.get(t.id); if (td.st === "solved" && td.at && Date.parse(td.at) >= startMs - 1000 && Date.parse(td.at) <= until + 1000) solved++; });
    return {
      status: endMs ? "done" : "running", minutes: mins, total: tasks.length, solved, pass: sec.exam.pass || 70,
      left: endMs ? 0 : Math.max(0, Math.round((limit - Date.now()) / 1000)), pct: tasks.length ? Math.round((100 * solved) / tasks.length) : 0,
    };
  };
  X.forTask = function (t) { const sec = X.section(t); return sec ? X.state(C.dayOf[t.id], sec) : null; };
  X.start = function (day) { S.set(X.rowId(day), { start: new Date().toISOString(), end: null }); };
  X.finish = function (day) { S.set(X.rowId(day), { end: new Date().toISOString() }); };
  X.clock = function (st) {
    const el = h("span", { class: "exam-clock" }, DF.fmtClock(st.left));
    const end = Date.now() + st.left * 1000;
    const timer = setInterval(() => {
      const left = Math.max(0, Math.round((end - Date.now()) / 1000));
      el.textContent = left >= 3600 ? Math.floor(left / 3600) + ":" + DF.fmtClock(left % 3600) : DF.fmtClock(left);
      if (left <= 300) el.classList.add("low");
      if (left <= 0) { clearInterval(timer); DF.toast("Time is up. The exam is closed.", "bad"); DF.render(); }
    }, 1000);
    DF.onLeave(() => clearInterval(timer));
    return el;
  };
  X.locked = function (t) {
    const day = C.dayOf[t.id];
    return h("div", { class: "page" }, h("section", { class: "panel" },
      h("h1", null, "This task is part of an exam"),
      h("p", { class: "muted" }, "Exam tasks open when you start the timer on the day page."),
      h("a", { class: "btn primary", href: "#/day/" + day.id }, "Go to day " + day.n)));
  };
  X.panel = function (day, sec) {
    const st = X.state(day, sec);
    if (st.status === "idle") {
      return h("div", { class: "exam-box" },
        h("p", null, h("b", null, st.minutes + " minutes, " + st.total + " tasks."), " No hints and no solutions while the clock runs. You can run and check your code as often as you like. Only tasks solved before the time is up count."),
        h("button", { class: "btn primary", id: "exam-start", onclick: () => { if (confirm("Start the exam now? The " + st.minutes + "-minute clock cannot be paused.")) { X.start(day); DF.render(); } } }, "Start the exam"));
    }
    if (st.status === "running") {
      return h("div", { class: "exam-box running" },
        h("p", null, "Time left ", X.clock(st), h("span", { class: "muted" }, "  " + st.solved + " of " + st.total + " solved")),
        h("button", { class: "btn", id: "exam-finish", onclick: () => { if (confirm("Finish the exam now? You cannot reopen it.")) { X.finish(day); DF.render(); } } }, "Finish the exam"));
    }
    const ok = st.pct >= st.pass;
    return h("div", { class: "exam-box done " + (ok ? "good" : "bad") },
      h("p", null, h("b", { class: "score" }, st.pct + "%"), " ", st.solved + " of " + st.total + " solved in time. " + (ok ? "Passed (the bar is " + st.pass + "%)." : "Below the " + st.pass + "% bar.")),
      h("p", { class: "muted" }, "Hints and solutions are open now. Solve what you missed, or take the whole exam again."),
      h("button", { class: "btn small", id: "exam-retake", onclick: () => {
        if (!confirm("Take the exam again? Your answers to the " + sec.tasks.length + " exam tasks and this score will be removed. The other tasks of the day stay.")) return;
        S.clear(sec.tasks.map((t) => t.id).concat([X.rowId(day)]));
        DF.render();
      } }, "Retake the exam"));
  };

  /* ---------- shared left pane ---------- */
  function ticketPane(t, sealed, extra) {
    const day = C.dayOf[t.id], d = S.get(t.id);
    return h("div", { class: "pane ticket" },
      h("p", { class: "crumbs" }, h("a", { href: "#/" }, "Today"), " / ", h("a", { href: "#/day/" + day.id }, day.n === 0 ? "Setup" : "Day " + day.n)),
      h("div", { class: "task-head" }, DF.glyph(P.status(t)), h("h1", null, t.title)),
      h("p", { class: "task-meta" }, DF.chips(t), h("span", null, "about " + (t.minutes || 5) + " min"), d.st === "solved" && d.at ? h("span", null, "solved " + DF.niceDate(DF.ymd(new Date(d.at)))) : null),
      sealed ? ui.callout("info", "Exam in progress", h("p", null, "Explanations open when the exam ends.")) : null,
      t.ticket ? h("div", { class: "md ticket-body", html: DF.md(t.ticket) }) : null, extra);
  }
  function navRow(t) {
    const nb = P.neighbours(t), day = C.dayOf[t.id];
    return h("div", { class: "task-nav" },
      nb.prev ? h("a", { class: "btn ghost", href: "#/task/" + nb.prev.id }, "Previous") : h("span"),
      h("a", { class: "btn ghost", href: "#/day/" + day.id }, "All tasks of " + (day.n === 0 ? "setup" : "day " + day.n)),
      nb.next ? h("a", { class: "btn ghost", href: "#/task/" + nb.next.id }, "Skip to next") : h("span"));
  }
  function nextButton(t) {
    const nb = P.neighbours(t), day = C.dayOf[t.id];
    return nb.next ? h("a", { class: "btn primary", href: "#/task/" + nb.next.id }, "Next task") : h("a", { class: "btn primary", href: "#/day/" + day.id }, "Back to the day");
  }
  function heat() { const g = document.querySelector(".task-head .ingot"); if (g) g.className = "ingot tempered"; }

  /* =====================================================================  QUIZ  */
  const normAns = (s) => String(s == null ? "" : s).trim().toLowerCase().replace(/\s+/g, " ").replace(/[.;]+$/, "").replace(/^['"`]|['"`]$/g, "");
  function valueMatches(input, accept) {
    const a = normAns(input);
    if (!a) return false;
    return accept.some((x) => { const b = normAns(x); return a === b || (/^-?\d+(\.\d+)?$/.test(a) && /^-?\d+(\.\d+)?$/.test(b) && DF.sql._norm(a) === DF.sql._norm(b)); });
  }
  DF.valueMatches = valueMatches;

  V.quiz = function (t) {
    const ex = X.forTask(t);
    if (ex && ex.status === "idle") return X.locked(t);
    const sealed = !!(ex && ex.status === "running");
    const state = JSON.parse(JSON.stringify(S.get(t.id).q || {}));
    const done = h("div", { class: "quiz-done" });
    DF.track(t.id);
    function finishIfDone() {
      if (!t.questions.every((_, i) => state[i] && (state[i].ok || state[i].peek))) return;
      const already = S.get(t.id).st === "solved";
      if (!already && t.questions.every((_, i) => state[i].ok)) { P.markSolved(t, null, {}); heat(); }
      else if (!already && !sealed) { S.set(t.id, { peek: true }); P.markSolved(t, null, {}); heat(); }
      done.innerHTML = "";
      done.appendChild(h("div", { class: "callout good pass" }, h("b", null, t.questions.every((_, i) => state[i].ok) ? "All correct." : "Done. Re-read the explanations for the ones you missed."), h("div", { class: "row" }, nextButton(t))));
    }
    const blocks = t.questions.map((q, i) => {
      const st = state[i] || (state[i] = { tries: 0 });
      const fb = h("div", { class: "q-feedback" });
      const box = h("div", { class: "question" }, h("div", { class: "md", html: DF.md(q.prompt) }));
      let chosen = null, input = null;
      const btn = h("button", { class: "btn primary small" }, "Check answer");
      const lock = () => { box.classList.add("locked"); btn.disabled = true; box.querySelectorAll("button.opt, input").forEach((el) => { el.disabled = true; }); };
      function explain(ok) {
        fb.innerHTML = "";
        const right = q.type === "choice" ? q.options[q.answer] : q.accept[0];
        fb.appendChild(h("div", { class: "callout " + (ok ? "good" : "info") },
          h("b", null, ok ? "Correct" : "Answer: " + right),
          !sealed && q.explain ? h("div", { class: "md", html: DF.md(q.explain) }) : null));
      }
      function check() {
        const ok = q.type === "choice" ? chosen === q.answer : valueMatches(input.value, q.accept);
        if (q.type === "choice" && chosen === null) return;
        st.tries = (st.tries || 0) + 1;
        if (ok) { st.ok = true; lock(); explain(true); }
        else if (sealed) { st.peek = true; lock(); fb.innerHTML = ""; fb.appendChild(ui.callout("bad", "Not correct", h("p", null, "In an exam each question takes one answer."))); }
        else {
          fb.innerHTML = "";
          fb.appendChild(ui.callout("bad", "Not correct", h("p", null, st.tries >= 2 ? "Think it through once more, or reveal the answer." : "Trace the code line by line and try again."),
            st.tries >= 2 ? h("button", { class: "btn small", onclick: () => { st.peek = true; lock(); explain(false); S.set(t.id, { q: state }); finishIfDone(); } }, "Reveal the answer") : null));
        }
        S.set(t.id, { q: state, tries: (S.get(t.id).tries || 0) + 1 });
        finishIfDone();
      }
      if (q.type === "choice") {
        /* a fixed but mixed order, so that the right answer is not always the first one */
        const order = q.options.map((o, k) => k).sort((a, b) => (DF.hash(t.id + i + q.options[a]) < DF.hash(t.id + i + q.options[b]) ? -1 : 1));
        const opts = h("div", { class: "options" }, order.map((k) => ({ o: q.options[k], k })).map(({ o, k }) => h("button", {
          class: "opt", type: "button", "data-k": String(k),
          onclick: (e) => { chosen = k; opts.querySelectorAll(".opt").forEach((el) => el.classList.remove("on")); e.currentTarget.classList.add("on"); },
        }, h("span", { class: "md", html: DF.md(o) }))));
        box.append(opts);
      } else {
        input = h("input", { type: "text", placeholder: q.placeholder || "Your answer", autocomplete: "off", spellcheck: "false", onkeydown: (e) => { if (e.key === "Enter") check(); } });
        box.append(h("div", { class: "row" }, input));
      }
      btn.onclick = check;
      box.append(h("div", { class: "row" }, btn), fb);
      if (st.ok || st.peek) { lock(); if (!sealed || st.ok) explain(!!st.ok); if (q.type === "choice") { const el = box.querySelector('.opt[data-k="' + q.answer + '"]'); if (el && (st.ok || !sealed)) el.classList.add("on"); } }
      return box;
    });
    const right = h("div", { class: "pane work quiz" }, sealed ? h("div", { class: "toolbar" }, h("span", null, "Exam"), h("span", { class: "spacer" }), X.clock(ex)) : null, blocks, done);
    setTimeout(finishIfDone, 0);
    return h("div", { class: "task" }, ticketPane(t, sealed), right, navRow(t));
  };

  /* =====================================================================  INTERVIEW CARDS  */
  function cardState(t) { return Object.assign({}, S.get(t.id).cards || {}); }
  function rate(t, i, value) {
    const cs = cardState(t);
    cs[i] = value;
    S.set(t.id, { cards: cs });
    if (S.get(t.id).st !== "solved" && t.cards.every((_, k) => cs[k])) P.markSolved(t, null, {});
  }
  function cardView(t, i, onRated) {
    const c = t.cards[i];
    const answer = h("div", { class: "card-answer", hidden: true }, h("div", { class: "md", html: DF.md(c.a) }),
      h("div", { class: "row" },
        h("button", { class: "btn primary", onclick: () => { rate(t, i, "ok"); onRated("ok"); } }, "I knew it"),
        h("button", { class: "btn", onclick: () => { rate(t, i, "no"); onRated("no"); } }, "Not yet")));
    const show = h("button", { class: "btn primary", onclick: () => { answer.hidden = false; show.hidden = true; } }, "Show the answer");
    return h("div", { class: "qcard" },
      c.topic ? h("p", { class: "kicker" }, c.topic) : null,
      h("h2", null, c.q),
      h("p", { class: "muted" }, "Answer out loud first, as you would in an interview. Then compare."),
      show, answer);
  }
  V.cards = function (t) {
    DF.track(t.id);
    const host = h("div", { class: "card-host" });
    let i = 0;
    const cs0 = cardState(t);
    while (i < t.cards.length && cs0[i]) i++;
    function draw() {
      host.innerHTML = "";
      const cs = cardState(t);
      host.appendChild(h("p", { class: "dots" }, t.cards.map((_, k) => h("span", { class: "dot " + (cs[k] || "") + (k === i ? " cur" : "") }))));
      if (i >= t.cards.length) {
        const no = t.cards.filter((_, k) => cs[k] === "no").length;
        host.appendChild(h("div", { class: "callout good pass" }, h("b", null, no ? no + " to revisit. They are waiting in the interview bank." : "All " + t.cards.length + " known."),
          h("div", { class: "row" }, nextButton(t), h("a", { class: "btn", href: "#/bank" }, "Open the interview bank"), h("button", { class: "btn ghost", onclick: () => { i = 0; draw(); } }, "Go through them again"))));
        heat();
        return;
      }
      host.appendChild(cardView(t, i, () => { i++; draw(); }));
    }
    draw();
    return h("div", { class: "task" }, ticketPane(t, false, h("p", { class: "muted" }, "Interviewers ask these to hear how you think. Short, structured answers win: the definition, one example, one pitfall.")),
      h("div", { class: "pane work quiz" }, host), navRow(t));
  };

  V.bank = function () {
    const all = [];
    C.allTasks.forEach((t) => { if (t.type === "cards") t.cards.forEach((c, i) => all.push({ t, i, c, day: C.dayOf[t.id] })); });
    const statusOf = (x) => cardState(x.t)[x.i] || "new";
    let filter = "no";
    const count = (f) => all.filter((x) => f === "all" || statusOf(x) === f).length;
    if (!count("no")) filter = count("new") ? "new" : "all";
    const body = h("div");
    function draw() {
      body.innerHTML = "";
      const list = all.filter((x) => filter === "all" || statusOf(x) === filter);
      const tab = (f, label) => h("button", { class: "btn small" + (filter === f ? " primary" : ""), onclick: () => { filter = f; draw(); } }, label + " " + count(f));
      body.appendChild(h("div", { class: "row bank-tabs" }, tab("no", "Not yet"), tab("new", "Unseen"), tab("ok", "Known"), tab("all", "All")));
      if (!all.length) { body.appendChild(h("p", { class: "muted" }, "Interview questions appear here as you reach each day's Questions of the day.")); return; }
      if (!list.length) { body.appendChild(h("section", { class: "panel" }, h("p", { class: "muted" }, "Nothing in this pile."))); return; }
      let k = 0;
      const stage = h("section", { class: "panel" });
      const show = () => {
        stage.innerHTML = "";
        if (k >= list.length) { stage.appendChild(h("p", null, "End of this pile. ", h("button", { class: "linkish", onclick: draw }, "Refresh the piles"))); return; }
        const x = list[k];
        stage.appendChild(h("p", { class: "muted" }, "Question " + (k + 1) + " of " + list.length + ", from day " + x.day.n));
        stage.appendChild(cardView(x.t, x.i, () => { k++; show(); }));
      };
      show();
      body.appendChild(stage);
      body.appendChild(h("details", { class: "panel bank-list" }, h("summary", null, "All questions in this pile"),
        list.map((x) => h("details", { class: "bank-item" }, h("summary", null, h("span", { class: "dot " + (statusOf(x) === "new" ? "" : statusOf(x)) }), x.c.q), h("div", { class: "md", html: DF.md(x.c.a) })))));
    }
    draw();
    return h("div", { class: "page" }, h("h1", null, "Interview bank"),
      h("p", { class: "muted lede" }, "Every spoken interview question from the course. Say the answer out loud, then check yourself. Questions you mark Not yet stay in the first pile until you know them."), body);
  };

  /* =====================================================================  PROJECTS (done in VS Code, checked here)  */
  function download(name, content) {
    const a = h("a", { href: URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" })), download: name });
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  let projectSolved = null;
  V.project = function (t) {
    DF.track(t.id);
    const out = h("div", { class: "output" });
    const notes = h("div", { class: "notes" });
    const showNotes = () => {
      notes.innerHTML = "";
      notes.appendChild(h("section", { class: "solution" }, h("h3", null, "Reference solution"), h("pre", { class: "code" }, h("code", null, t.solution || "")), t.explain ? h("div", { class: "md", html: DF.md(t.explain) }) : null));
    };
    let shown = Math.min((t.hints || []).length, S.get(t.id).hints || 0);
    const hintsBox = h("div", { class: "hints" });
    const drawHints = () => {
      hintsBox.innerHTML = "";
      (t.hints || []).slice(0, shown).forEach((x, i) => hintsBox.appendChild(h("div", { class: "hint" }, h("b", null, "Hint " + (i + 1)), h("div", { class: "md", html: DF.md(x) }))));
      if (shown < (t.hints || []).length) hintsBox.appendChild(h("button", { class: "btn small", onclick: () => { shown++; S.set(t.id, { hints: shown }); drawHints(); } }, shown ? "Another hint" : "Show a hint"));
    };
    drawHints();
    const files = Object.keys(t.files || {});
    let busy = false;
    const check = async () => {
      if (busy) return;
      busy = true;
      out.innerHTML = "";
      out.appendChild(h("p", { class: "running" }, "Checking what your script loaded into SQL Server..."));
      try {
        const r = await DF.sql.check(t, "");
        out.innerHTML = "";
        if (r.stage === "run") out.appendChild(ui.sqlError(r.error));
        else if (r.passed) {
          const first = S.get(t.id).st !== "solved";
          if (first) P.markSolved(t, null, {});
          out.appendChild(h("div", { class: "callout good pass" }, h("b", null, "The data in SQL Server matches. Project done."), h("div", { class: "row" }, nextButton(t))));
          heat();
          showNotes();
          if (projectSolved) projectSolved();
        } else {
          S.set(t.id, { tries: (S.get(t.id).tries || 0) + 1 });
          out.appendChild(ui.callout("bad", "Not matching yet", h("ul", null, r.cmp.problems.map((p) => h("li", null, p)))));
          const mine = DF.sql.lastSet(r.mine);
          if (mine) out.appendChild(h("details", { class: "result-block", open: true }, h("summary", null, "What the check found in your database"), ui.grid(mine, 100)));
          out.appendChild(h("details", { class: "result-block" }, h("summary", null, "What it should find"), ui.grid(r.refSet, 100)));
        }
      } catch (e) { out.innerHTML = ""; out.appendChild(ui.sqlProblem(e)); }
      busy = false;
    };
    const right = h("div", { class: "pane work action" },
      files.length ? h("div", null, h("h3", null, "Input files"), h("p", { class: "muted" }, "Download them into your project folder."),
        h("div", { class: "row" }, files.map((name) => h("button", { class: "btn small", onclick: () => download(name, t.files[name]) }, name)))) : null,
      h("h3", null, "Check"),
      h("p", { class: "muted" }, "Write and run the code in VS Code. When your script has finished, press the button: DE Forge looks at the result in your SQL Server."),
      h("div", { class: "row" }, h("button", { class: "btn primary", id: "btn-action", onclick: check }, "Check my result")), out);
    const left = ticketPane(t, false, [hintsBox,
      h("button", { class: "btn small ghost", onclick: () => { if (S.get(t.id).st !== "solved" && !confirm("Show the reference solution?")) return; if (S.get(t.id).st !== "solved") S.set(t.id, { peek: true }); showNotes(); } }, "Show the solution"), notes]);
    /* after the check: put the script into the learner's GitHub repository */
    const share = h("div", { class: "share-script" });
    const drawShare = () => {
      share.innerHTML = "";
      if (S.get(t.id).st !== "solved") return;
      const area = h("textarea", { class: "script-area", rows: "10", spellcheck: "false", placeholder: "Paste your finished script here" });
      area.value = S.get(t.id).code || "";
      const note = h("p", { class: "muted" }, S.get(t.id).code ? "Saved. Paste a newer version any time." : "");
      share.append(h("h3", null, "Add it to your GitHub log"),
        h("p", { class: "muted" }, "Paste your main script. It is saved with your progress and committed to your practice repository."), area,
        h("div", { class: "row" }, h("button", { class: "btn", onclick: () => {
          if (!area.value.trim()) return;
          S.set(t.id, { code: area.value });
          DF.github.kick();
          note.textContent = DF.github.connected() ? "Saved. The commit is on its way." : "Saved. Connect GitHub in Settings to publish it.";
        } }, "Save and publish")), note);
    };
    drawShare();
    right.appendChild(share);
    projectSolved = drawShare;
    if (S.get(t.id).st === "solved") showNotes();
    return h("div", { class: "task" }, left, right, navRow(t));
  };
})();
