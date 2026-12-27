/* DE Forge: small shared helpers */
(function () {
  "use strict";
  const DF = (window.DF = window.DF || {});

  DF.cfg = Object.assign(
    {
      supabaseUrl: "", supabaseKey: "", githubOAuth: false, repoName: "de-forge",
      bridgeUrl: "http://127.0.0.1:8765",
      pyodideUrl: "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/",
    },
    window.DEFORGE_CONFIG || {}
  );
  DF.VERSION = "1.2.2";

  /* ---------- DOM ---------- */
  DF.h = function (tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === "class") el.className = v;
        else if (k === "html") el.innerHTML = v;
        else if (k === "style" && typeof v === "object") Object.keys(v).forEach((p) => { if (p.slice(0, 2) === "--") el.style.setProperty(p, v[p]); else el.style[p] = v[p]; });
        else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
        else if (k === "dataset") Object.assign(el.dataset, v);
        else if (v === true) el.setAttribute(k, "");
        else el.setAttribute(k, v);
      }
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.appendChild(typeof kid === "string" || typeof kid === "number" ? document.createTextNode(String(kid)) : kid);
    }
    return el;
  };

  DF.esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  };

  /* ---------- tiny markdown (content is written by the course author, still escaped) ---------- */
  function inline(s) {
    s = DF.esc(s);
    const codes = [];
    s = s.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return "\u0000" + (codes.length - 1) + "\u0000"; });
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
    s = s.replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => "<code>" + codes[+i] + "</code>");
  }
  DF.md = function (text) {
    if (!text) return "";
    const lines = String(text).replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (/^```/.test(line)) {
        const buf = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
        i++;
        out.push("<pre><code>" + DF.esc(buf.join("\n")) + "</code></pre>");
      } else if (/^\s*\|/.test(line)) {
        const rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
        const cells = (r) => r.trim().replace(/^\||\|$/g, "").replace(/\\\|/g, "\u0001").split("|").map((c) => c.replace(/\u0001/g, "|").trim());
        let html = '<div class="md-table"><table>';
        rows.forEach((r, n) => {
          if (/^\s*\|[\s:|-]+\|\s*$/.test(r)) return;
          const tag = n === 0 ? "th" : "td";
          html += "<tr>" + cells(r).map((c) => "<" + tag + ">" + inline(c) + "</" + tag + ">").join("") + "</tr>";
        });
        out.push(html + "</table></div>");
      } else if (/^\s*[-*] /.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*] /.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*] /, ""));
        out.push("<ul>" + items.map((x) => "<li>" + inline(x) + "</li>").join("") + "</ul>");
      } else if (/^\s*\d+\. /.test(line)) {
        const items = [], start = parseInt(line, 10) || 1;
        while (i < lines.length && /^\s*\d+\. /.test(lines[i])) {
          let item = inline(lines[i++].replace(/^\s*\d+\. /, ""));
          const sub = [];
          while (i < lines.length && /^\s{2,}[-*] /.test(lines[i])) sub.push(lines[i++].replace(/^\s*[-*] /, ""));
          if (sub.length) item += "<ul>" + sub.map((x) => "<li>" + inline(x) + "</li>").join("") + "</ul>";
          items.push(item);
        }
        out.push("<ol" + (start > 1 ? ' start="' + start + '"' : "") + ">" + items.map((x) => "<li>" + x + "</li>").join("") + "</ol>");
      } else if (/^#{2,4} /.test(line)) {
        const lvl = line.match(/^#+/)[0].length;
        out.push("<h" + (lvl + 1) + ">" + inline(line.replace(/^#+ /, "")) + "</h" + (lvl + 1) + ">");
        i++;
      } else if (!line.trim()) {
        i++;
      } else {
        const buf = [];
        while (i < lines.length && lines[i].trim() && !/^(```|\s*\||\s*[-*] |\s*\d+\. |#{2,4} )/.test(lines[i])) buf.push(lines[i++]);
        out.push("<p>" + inline(buf.join(" ")) + "</p>");
      }
    }
    return out.join("\n");
  };

  /* ---------- time ---------- */
  const pad = (n) => String(n).padStart(2, "0");
  DF.ymd = function (d) { d = d || new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  DF.addDays = function (ymd, n) { const [y, m, d] = ymd.split("-").map(Number); return DF.ymd(new Date(y, m - 1, d + n)); };
  DF.daysBetween = function (a, b) {
    const p = (s) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
    return Math.round((p(b) - p(a)) / 86400000);
  };
  DF.fmtDur = function (sec) {
    sec = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? h + "h " + pad(m) + "m" : m ? m + "m " + pad(s) + "s" : s + "s";
  };
  DF.fmtClock = function (sec) { sec = Math.max(0, Math.round(sec || 0)); return pad(Math.floor(sec / 60)) + ":" + pad(sec % 60); };
  DF.fmtHours = function (sec) { return (Math.round((sec || 0) / 360) / 10).toFixed(1); };
  DF.niceDate = function (ymd) {
    if (!ymd) return "";
    const [y, m, d] = ymd.slice(0, 10).split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  };

  /* ---------- misc ---------- */
  DF.hash = function (str) { // small stable content hash (FNV-1a, hex)
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16).padStart(8, "0");
  };
  DF.debounce = function (fn, ms) {
    let t = null;
    const f = function (...a) { clearTimeout(t); t = setTimeout(() => { t = null; fn.apply(this, a); }, ms); };
    f.flush = function () { if (t) { clearTimeout(t); t = null; fn(); } };
    return f;
  };
  DF.ls = {
    get(k, dflt) { try { const v = localStorage.getItem(k); return v == null ? dflt : JSON.parse(v); } catch (e) { return dflt; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };
  DF.slug = function (s) {
    return String(s).toLowerCase().replace(/['’`]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  };
  DF.toast = function (msg, kind) {
    let box = document.getElementById("toasts");
    if (!box) { box = DF.h("div", { id: "toasts", "aria-live": "polite" }); document.body.appendChild(box); }
    const el = DF.h("div", { class: "toast " + (kind || "") }, msg);
    box.appendChild(el);
    setTimeout(() => el.classList.add("out"), 3600);
    setTimeout(() => el.remove(), 4200);
  };
  DF.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  DF.copy = async function (text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      const ta = DF.h("textarea", { style: { position: "fixed", opacity: "0" } }); ta.value = text; document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand("copy"); } catch (e2) { /* ignore */ } ta.remove(); return ok;
    }
  };
})();
