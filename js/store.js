/* DE Forge: accounts (Supabase Auth) + progress that syncs across devices.
   Every task has one row: (user_id, task_id, data jsonb, updated_at). The browser keeps a local copy,
   so work is never lost while offline; the newest version of each row wins when devices meet. */
(function () {
  "use strict";
  const DF = window.DF;
  const TABLE = "forge_progress";
  const SETTINGS_ID = "__settings";

  const store = (DF.store = {
    sb: null,
    mode: "local",            // "cloud" when Supabase is configured, otherwise this browser only
    user: null,
    rows: {},                 // task_id -> { d: data, u: ISO time, x: dirty }
    ready: false,
    recovery: false,          // true right after the user opened a password-reset link
    sync: { state: "idle", last: null, error: null },
    _subs: new Set(),
  });

  store.on = function (fn) { store._subs.add(fn); return () => store._subs.delete(fn); };
  function emit(type, detail) { store._subs.forEach((fn) => { try { fn(type, detail); } catch (e) { console.error(e); } }); }

  store.configured = function () { return !!(DF.cfg.supabaseUrl && DF.cfg.supabaseKey); };
  DF.siteUrl = function () { return location.origin + location.pathname.replace(/index\.html$/, ""); };

  /* ---------- local cache ---------- */
  function cacheKey() { return "deforge:p:" + (store.user ? store.user.id : "none"); }
  function loadLocal() { store.rows = DF.ls.get(cacheKey(), {}) || {}; }
  const saveLocal = DF.debounce(function () {
    if (store.user && !DF.ls.set(cacheKey(), store.rows)) console.warn("Local storage is full; progress is kept in memory and in the cloud.");
  }, 250);

  /* ---------- reading and writing progress ---------- */
  store.get = function (id) { const r = store.rows[id]; return (r && r.d) || {}; };
  store.set = function (id, patch) {
    const cur = Object.assign({}, store.get(id));
    for (const k in patch) { if (patch[k] === null || patch[k] === undefined) delete cur[k]; else cur[k] = patch[k]; }
    store.rows[id] = { d: cur, u: new Date().toISOString(), x: true };
    saveLocal();
    schedulePush();
    emit("progress", id);
    return cur;
  };
  store.clear = function (ids) {               // reset = an empty, newer row (so other devices reset too)
    const now = new Date().toISOString();
    ids.forEach((id) => { if (store.rows[id] && Object.keys(store.rows[id].d || {}).length) store.rows[id] = { d: {}, u: now, x: true }; });
    saveLocal();
    schedulePush();
    emit("progress", null);
  };
  store.settings = function () { return store.get(SETTINGS_ID); };
  store.setSettings = function (patch) { return store.set(SETTINGS_ID, patch); };
  store.taskIds = function () { return Object.keys(store.rows).filter((id) => id.slice(0, 2) !== "__"); };

  /* ---------- sync ---------- */
  let pushTimer = null, pushing = false, retryTimer = null;
  function schedulePush(ms) { clearTimeout(pushTimer); pushTimer = setTimeout(() => store.push(), ms == null ? 1500 : ms); }
  function setSync(state, error) { store.sync.state = state; store.sync.error = error || null; if (state === "ok") store.sync.last = Date.now(); emit("sync"); }

  store.push = async function () {
    clearTimeout(pushTimer);
    if (store.mode !== "cloud" || !store.user || pushing) return;
    const dirty = Object.keys(store.rows).filter((id) => store.rows[id].x);
    if (!dirty.length) return;
    pushing = true;
    setSync("syncing");
    try {
      for (let i = 0; i < dirty.length; i += 100) {
        const ids = dirty.slice(i, i + 100);
        const sent = {};
        const payload = ids.map((id) => { sent[id] = store.rows[id].u; return { user_id: store.user.id, task_id: id, data: store.rows[id].d, updated_at: store.rows[id].u }; });
        const { error } = await store.sb.from(TABLE).upsert(payload, { onConflict: "user_id,task_id" });
        if (error) throw error;
        ids.forEach((id) => { if (store.rows[id] && store.rows[id].u === sent[id]) store.rows[id].x = false; });
      }
      saveLocal();
      setSync("ok");
    } catch (e) {
      setSync("error", describe(e));
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => store.push(), 20000);
    } finally {
      pushing = false;
      if (Object.keys(store.rows).some((id) => store.rows[id].x) && store.sync.state === "ok") schedulePush(500);
    }
  };

  store.pull = async function () {
    if (store.mode !== "cloud" || !store.user) return;
    const uid = store.user.id;
    const { data, error } = await store.sb.from(TABLE).select("task_id,data,updated_at").eq("user_id", uid).range(0, 4999);
    if (error) throw error;
    if (!store.user || store.user.id !== uid) return;
    let changed = false;
    (data || []).forEach((r) => {
      const local = store.rows[r.task_id];
      const rt = Date.parse(r.updated_at);
      if (!local || rt > Date.parse(local.u)) { store.rows[r.task_id] = { d: r.data || {}, u: r.updated_at, x: false }; changed = true; }
      else if (rt < Date.parse(local.u)) local.x = true;
    });
    const remoteIds = new Set((data || []).map((r) => r.task_id));
    Object.keys(store.rows).forEach((id) => { if (!remoteIds.has(id)) store.rows[id].x = true; });
    saveLocal();
    if (changed) emit("progress", null);
  };

  let syncing = null;
  store.syncNow = function () {
    if (store.mode !== "cloud" || !store.user) return Promise.resolve();
    if (syncing) return syncing;
    setSync("syncing");
    syncing = (async () => {
      try { await store.pull(); setSync("ok"); await store.push(); }
      catch (e) {
        setSync("error", describe(e));
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => store.syncNow(), 20000);
      } finally { syncing = null; }
    })();
    return syncing;
  };

  /* ---------- accounts ---------- */
  function describe(e) {
    const m = (e && (e.message || e.msg || e.error_description)) || String(e);
    if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "No connection to the server. Your work is saved in this browser and will sync when you are back online.";
    if (/Invalid login credentials/i.test(m)) return "Wrong e-mail or password.";
    if (/already registered|already been registered/i.test(m)) return "This e-mail already has an account. Sign in instead.";
    if (/Email not confirmed/i.test(m)) return "This e-mail is not confirmed yet. Open the confirmation link we sent you, then sign in.";
    if (/rate limit/i.test(m)) return "Too many e-mails were sent in the last hour. Wait a little and try again.";
    if (/relation .*forge_progress.* does not exist|Could not find the table|schema cache/i.test(m)) return "The progress table is missing in Supabase. Run setup/supabase_setup.sql in the Supabase SQL editor (SETUP.md, step 2).";
    if (/row-level security|permission denied/i.test(m)) return "Supabase refused the write. Re-run setup/supabase_setup.sql (SETUP.md, step 2).";
    return m;
  }
  store.describe = describe;

  function setUser(user) {
    const before = store.user && store.user.id, after = user && user.id;
    if (before === after) { store.user = user || null; return; }
    store.user = user || null;
    store.rows = {};
    if (user) loadLocal();
    emit("auth");
    if (user) store.syncNow();
  }

  store.init = async function () {
    if (!store.configured() || !window.supabase) {
      store.mode = "local";
      store.user = { id: "local", email: "" };
      loadLocal();
      store.ready = true;
      emit("auth");
      return;
    }
    store.mode = "cloud";
    store.sb = window.supabase.createClient(DF.cfg.supabaseUrl, DF.cfg.supabaseKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
    store.sb.auth.onAuthStateChange((event, session) => {
      // never call Supabase from inside this callback; defer instead
      setTimeout(() => {
        if (event === "PASSWORD_RECOVERY") store.recovery = true;
        if (session && session.provider_token && DF.github) DF.github.captureToken(session.provider_token, session.user);
        if (event === "SIGNED_OUT") setUser(null); else if (session) setUser(session.user);
        if (event === "PASSWORD_RECOVERY") emit("auth");
      }, 0);
    });
    try {
      const { data } = await store.sb.auth.getSession();
      if (data && data.session) {
        if (data.session.provider_token && DF.github) DF.github.captureToken(data.session.provider_token, data.session.user);
        setUser(data.session.user);
      }
    } catch (e) { console.warn("Session check failed", e); }
    store.ready = true;
    emit("auth");
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") { saveLocal.flush(); store.push(); }
      else if (!store.sync.last || Date.now() - store.sync.last > 30000) store.syncNow();
    });
    window.addEventListener("online", async () => {
      if (syncing) await syncing;                       // an attempt that started offline may still be failing
      if (store.sync.state !== "ok" || Object.keys(store.rows).some((id) => store.rows[id].x)) store.syncNow();
    });
    window.addEventListener("pagehide", () => saveLocal.flush());
    setInterval(() => { if (document.visibilityState === "visible" && store.user) store.syncNow(); }, 90000);
  };

  store.signUp = async function (email, password) {
    try {
      const { data, error } = await store.sb.auth.signUp({ email, password, options: { emailRedirectTo: DF.siteUrl() } });
      if (error) return { error: describe(error) };
      if (!data.session) return { info: "Almost there: open the confirmation link we e-mailed to " + email + ", then sign in." };
      return {};
    } catch (e) { return { error: describe(e) }; }
  };
  store.signIn = async function (email, password) {
    try { const { error } = await store.sb.auth.signInWithPassword({ email, password }); return error ? { error: describe(error) } : {}; }
    catch (e) { return { error: describe(e) }; }
  };
  store.signOut = async function () {
    saveLocal.flush();
    try { await store.push(); } catch (e) { /* keep going */ }
    try { await store.sb.auth.signOut(); } catch (e) { /* ignore */ }
    setUser(null);
  };
  store.sendReset = async function (email) {
    try { const { error } = await store.sb.auth.resetPasswordForEmail(email, { redirectTo: DF.siteUrl() }); return error ? { error: describe(error) } : {}; }
    catch (e) { return { error: describe(e) }; }
  };
  store.setPassword = async function (password) {
    try {
      const { error } = await store.sb.auth.updateUser({ password });
      if (error) return { error: describe(error) };
      store.recovery = false;
      return {};
    } catch (e) { return { error: describe(e) }; }
  };
})();
