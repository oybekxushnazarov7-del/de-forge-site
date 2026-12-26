#!/usr/bin/env python3
"""
DE Forge Bridge
===============
Connects the DE Forge practice site (running in your browser) to the SQL Server
on THIS computer, so the SQL you type on the site runs on a real server.

Run it:        python de_forge_bridge.py          (or double-click start_bridge.bat)
Self-test:     python de_forge_bridge.py --check
Other server:  python de_forge_bridge.py --server "MYPC\\SQLEXPRESS"
Other site:    python de_forge_bridge.py --origin https://someone.github.io

Keep the window open while you practise SQL. Close it (or Ctrl+C) to stop.

Safety: the bridge listens on 127.0.0.1 only, accepts requests only from the
site origins in its allow-list, and only touches databases named DEForge*.
"""
import argparse
import datetime
import decimal
import importlib
import json
import mimetypes
import os
import re
import struct
import subprocess
import sys
import time
import traceback
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, unquote

VERSION = "1.0.0"
API_LEVEL = 1
DEFAULT_PORT = 8765
# The site(s) this copy of the bridge trusts. Requests from any other website are refused.
DEFAULT_ORIGINS = ["https://oybekxushnazarov7-del.github.io"]
DB_NAME_RE = re.compile(r"^(master|tempdb|DEForge[A-Za-z0-9_]{0,40})$")
MAX_ROWS_HARD = 50000

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(HERE, "bridge_config.json")

DRIVER_PREFERENCE = [
    "ODBC Driver 18 for SQL Server",
    "ODBC Driver 17 for SQL Server",
    "ODBC Driver 13.1 for SQL Server",
    "ODBC Driver 13 for SQL Server",
    "ODBC Driver 11 for SQL Server",
    "SQL Server Native Client 11.0",
    "SQL Server",
]

BLOCKED = [
    (re.compile(r"\bxp_cmdshell\b", re.I), "xp_cmdshell is not allowed through the bridge."),
    (re.compile(r"\bsp_configure\b", re.I), "sp_configure is not allowed through the bridge."),
    (re.compile(r"^\s*SHUTDOWN\b", re.I | re.M), "SHUTDOWN is not allowed through the bridge."),
    (re.compile(r"\bDROP\s+DATABASE\s+(?!(?:IF\s+EXISTS\s+)?\[?DEForge)", re.I),
     "Only DEForge* databases can be dropped through the bridge."),
    (re.compile(r"\b(?:DROP|ALTER)\s+LOGIN\b", re.I), "Changing logins is not allowed through the bridge."),
    (re.compile(r"\bALTER\s+SERVER\b", re.I), "ALTER SERVER is not allowed through the bridge."),
    (re.compile(r"^\s*USE\s+(?!\[?(?:DEForge|master\b|tempdb\b))", re.I | re.M),
     "USE is limited to DEForge* databases through the bridge."),
]

DRIVER_PREFIX = re.compile(r"^\[Microsoft\](?:\[ODBC[^\]]*\]|\[SQL Server Native Client[^\]]*\])?(?:\[SQL Server\])?")

state = {"server": None, "driver": None, "user": None, "password": None,
         "origins": [], "port": DEFAULT_PORT, "site_root": None, "db": None}


# --------------------------------------------------------------------------- driver
def load_driver():
    """Import pyodbc (installing it on first run if needed)."""
    alt = os.environ.get("DEFORGE_DRIVER_MODULE")  # used only by automated tests
    if alt:
        return importlib.import_module(alt)
    try:
        return importlib.import_module("pyodbc")
    except ImportError:
        print("The 'pyodbc' package is missing. Installing it now (one time)...")
        try:
            subprocess.check_call([sys.executable, "-m", "pip", "install", "pyodbc"])
            return importlib.import_module("pyodbc")
        except Exception as exc:  # noqa: BLE001
            print("\nCould not install pyodbc automatically:", exc)
            print("Run this yourself, then start the bridge again:\n    python -m pip install pyodbc")
            sys.exit(1)


def pick_driver(db):
    installed = list(db.drivers())
    for name in DRIVER_PREFERENCE:
        if name in installed:
            return name
    for name in installed:
        if "SQL Server" in name:
            return name
    return None


def conn_string(database="master"):
    drv = state["driver"]
    parts = ["DRIVER={%s}" % drv, "SERVER=%s" % state["server"], "DATABASE=%s" % database]
    if state["user"]:
        parts += ["UID=%s" % state["user"], "PWD=%s" % (state["password"] or "")]
    else:
        parts.append("Trusted_Connection=yes")
    if "ODBC Driver 1" in drv or "Native Client" in drv:
        parts.append("TrustServerCertificate=yes")
    if "ODBC Driver" in drv:
        parts.append("APP=DE Forge Bridge")
    return ";".join(parts) + ";"


def _dto_converter(raw):
    """datetimeoffset (ODBC type -155) -> text."""
    y, mo, d, h, mi, s, frac, tzh, tzm = struct.unpack("<6hI2h", raw)
    sign = "-" if (tzh < 0 or tzm < 0) else "+"
    base = "%04d-%02d-%02d %02d:%02d:%02d" % (y, mo, d, h, mi, s)
    micro = frac // 1000
    if micro:
        base += (".%06d" % micro).rstrip("0")
    return "%s %s%02d:%02d" % (base, sign, abs(tzh), abs(tzm))


def connect(database="master", timeout=60, login_timeout=8):
    db = state["db"]
    cn = db.connect(conn_string(database), autocommit=True, timeout=login_timeout)
    try:
        cn.timeout = int(timeout)
    except Exception:  # noqa: BLE001
        pass
    try:
        cn.add_output_converter(-155, _dto_converter)
        cn.add_output_converter(-151, lambda raw: None if raw is None else "0x" + bytes(raw).hex().upper())
    except Exception:  # noqa: BLE001
        pass
    return cn


# --------------------------------------------------------------------------- values
def jval(v):
    if v is None or isinstance(v, bool):
        return v
    if isinstance(v, int):
        return v if -(2 ** 53) < v < 2 ** 53 else str(v)
    if isinstance(v, float):
        if v != v or v in (float("inf"), float("-inf")):
            return str(v)
        return v
    if isinstance(v, decimal.Decimal):
        return format(v, "f")
    if isinstance(v, datetime.datetime):
        s = v.strftime("%Y-%m-%d %H:%M:%S")
        if v.microsecond:
            s += (".%06d" % v.microsecond).rstrip("0")
        return s
    if isinstance(v, datetime.date):
        return v.isoformat()
    if isinstance(v, datetime.time):
        s = v.strftime("%H:%M:%S")
        if v.microsecond:
            s += (".%06d" % v.microsecond).rstrip("0")
        return s
    if isinstance(v, (bytes, bytearray, memoryview)):
        return "0x" + bytes(v).hex().upper()
    if isinstance(v, uuid.UUID):
        return str(v).upper()
    return str(v)


def type_name(py_type):
    table = [(bool, "bit"), (int, "int"), (float, "float"), (decimal.Decimal, "decimal"),
             (datetime.datetime, "datetime"), (datetime.date, "date"), (datetime.time, "time"),
             (str, "text"), (bytes, "binary"), (bytearray, "binary")]
    for t, name in table:
        if py_type is t:
            return name
    return "other"


def clean_error(exc):
    """Turn a pyodbc error into {message, number, sqlstate}."""
    args = getattr(exc, "args", ()) or ()
    sqlstate = args[0] if args and isinstance(args[0], str) and len(args[0]) == 5 else None
    raw = str(args[1]) if len(args) > 1 else str(exc)
    msgs, numbers = [], []
    # several errors can be chained with "; [SQLSTATE] ..."
    for part in re.split(r";\s*(?=\[[0-9A-Z]{5}\]\s*\[)", raw):
        m = re.search(r"\((\d+)\)\s*(?:\(SQL\w+\))?\s*$", part.strip())
        if m:
            numbers.append(int(m.group(1)))
        part = re.sub(r"^\s*\[[0-9A-Z]{5}\]\s*", "", part)
        part = DRIVER_PREFIX.sub("", part)                     # [Microsoft][ODBC Driver ..][SQL Server]
        part = re.sub(r"\s*\(\d+\)\s*(?:\(SQL\w+\))?\s*$", "", part)
        part = re.sub(r"\s*\(SQL\w+\)\s*$", "", part).strip()
        if part and part not in msgs:
            msgs.append(part)
    return {"message": "\n".join(msgs) or raw, "number": numbers[0] if numbers else None,
            "sqlstate": sqlstate, "raw": raw}


def split_batches(sql):
    """Split a script on GO separator lines, like SSMS does."""
    batches, cur = [], []
    for line in sql.replace("\r\n", "\n").split("\n"):
        if re.match(r"^\s*GO\s*(?:--.*)?;?\s*$", line, re.I):
            batches.append("\n".join(cur))
            cur = []
        else:
            cur.append(line)
    batches.append("\n".join(cur))
    return [b for b in batches if b.strip()]


# --------------------------------------------------------------------------- execution
def run_exec(req):
    database = req.get("database") or "DEForge"
    if not DB_NAME_RE.match(database):
        return {"ok": False, "error": {"code": "BAD_DATABASE",
                                       "message": "Database must be master, tempdb or DEForge*."}}
    tx = req.get("tx") or "rollback"
    if tx not in ("rollback", "commit", "auto"):
        return {"ok": False, "error": {"code": "BAD_REQUEST", "message": "tx must be rollback, commit or auto."}}
    batches = req.get("batches")
    if batches is None:
        batches = split_batches(req.get("sql") or "")
    batches = [b for b in batches if isinstance(b, str) and b.strip()]
    if not batches:
        return {"ok": False, "error": {"code": "EMPTY", "message": "There is no SQL to run."}}
    for b in batches:
        for rx, why in BLOCKED:
            if rx.search(b):
                return {"ok": False, "error": {"code": "BLOCKED", "message": why}}
    max_rows = max(1, min(int(req.get("max_rows") or 20000), MAX_ROWS_HARD))
    timeout = max(1, min(int(req.get("timeout") or 60), 600))

    db = state["db"]
    t0 = time.time()
    out = {"ok": True, "resultsets": [], "rowcounts": [], "messages": [], "error": None, "batches": len(batches)}
    try:
        cn = connect(database, timeout=timeout)
    except db.Error as exc:
        err = clean_error(exc)
        code = "NO_DATABASE" if err.get("number") in (4060, 911) or "Cannot open database" in err["raw"] else "CONNECT"
        err["code"] = code
        return {"ok": False, "error": err}
    try:
        cur = cn.cursor()
        if tx != "auto":
            cur.execute("BEGIN TRANSACTION;")
        failed = False
        for idx, batch in enumerate(batches):
            try:
                cur.execute(batch)
                while True:
                    collect_messages(cur, out)
                    if cur.description:
                        cols = [{"name": d[0] if d[0] is not None else "", "type": type_name(d[1])}
                                for d in cur.description]
                        rows, truncated = [], False
                        while True:
                            chunk = cur.fetchmany(2000)
                            if not chunk:
                                break
                            for r in chunk:
                                if len(rows) >= max_rows:
                                    truncated = True
                                    break
                                rows.append([jval(v) for v in r])
                            if truncated:
                                break
                        out["resultsets"].append({"batch": idx, "columns": cols, "rows": rows,
                                                  "rowcount": len(rows), "truncated": truncated})
                    elif cur.rowcount is not None and cur.rowcount >= 0:
                        out["rowcounts"].append({"batch": idx, "rows": cur.rowcount})
                    if not cur.nextset():
                        break
                collect_messages(cur, out)
            except db.Error as exc:
                collect_messages(cur, out)
                err = clean_error(exc)
                err["code"] = "SQL"
                err["batch"] = idx
                out["error"] = err
                out["ok"] = False
                failed = True
                break
        try:
            if tx == "rollback" or (tx == "commit" and failed):
                cur.execute("IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;")
            elif tx == "commit":
                cur.execute("IF @@TRANCOUNT > 0 COMMIT TRANSACTION;")
        except db.Error:
            pass
    finally:
        try:
            cn.close()
        except Exception:  # noqa: BLE001
            pass
    out["ms"] = int((time.time() - t0) * 1000)
    return out


def collect_messages(cur, out):
    try:
        msgs = getattr(cur, "messages", None)
        if msgs:
            for m in msgs:
                text = m[1] if isinstance(m, (tuple, list)) and len(m) > 1 else str(m)
                text = DRIVER_PREFIX.sub("", str(text)).strip()
                if text:
                    out["messages"].append(text)
            try:
                del cur.messages[:]
            except Exception:  # noqa: BLE001
                pass
    except Exception:  # noqa: BLE001
        pass


def server_info():
    db = state["db"]
    info = {"ok": True, "bridge": VERSION, "api": API_LEVEL, "server": state["server"],
            "driver": state["driver"], "auth": "sql" if state["user"] else "windows"}
    try:
        cn = connect("master", timeout=15)
        try:
            cur = cn.cursor()
            cur.execute("SELECT @@VERSION, CAST(SERVERPROPERTY('ProductVersion') AS NVARCHAR(40)), "
                        "CAST(SERVERPROPERTY('Edition') AS NVARCHAR(80)), SUSER_SNAME(), "
                        "CASE WHEN DB_ID('DEForge') IS NULL THEN 0 ELSE 1 END")
            row = cur.fetchone()
            info.update({"version_text": str(row[0]).split("\n")[0].strip(), "product_version": row[1],
                         "edition": row[2], "login": row[3], "has_database": bool(row[4])})
        finally:
            cn.close()
    except db.Error as exc:
        err = clean_error(exc)
        err["code"] = "CONNECT"
        info["ok"] = False
        info["error"] = err
    return info


# --------------------------------------------------------------------------- http
class Handler(BaseHTTPRequestHandler):
    server_version = "DEForgeBridge/" + VERSION
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # quiet default logging
        pass

    # -- helpers
    def origin_ok(self, origin):
        if not origin:
            return True  # not a cross-site browser request (local tool); Host is checked separately
        if origin in state["origins"]:
            return True
        return origin in ("http://127.0.0.1:%d" % state["port"], "http://localhost:%d" % state["port"])

    def host_ok(self):
        host = (self.headers.get("Host") or "").split(":")[0].lower()
        return host in ("127.0.0.1", "localhost")

    def send_json(self, code, obj, origin=None, expose=False):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if origin and (expose or self.origin_ok(origin)):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        origin = self.headers.get("Origin")
        self.send_response(204)
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def refuse_origin(self, origin):
        log("REFUSED request from %s (not in the allow-list)" % origin)
        log("  To allow it, restart with:  python de_forge_bridge.py --origin %s" % origin)
        self.send_json(200, {"ok": False, "error": {
            "code": "ORIGIN_NOT_ALLOWED",
            "message": "This bridge does not trust %s. Restart it with: python de_forge_bridge.py --origin %s"
                       % (origin, origin)}}, origin, expose=True)

    def do_GET(self):
        if not self.host_ok():
            return self.send_json(403, {"ok": False, "error": {"code": "BAD_HOST", "message": "Bad Host header."}})
        origin = self.headers.get("Origin")
        path = urlparse(self.path).path
        if path == "/health":
            if not self.origin_ok(origin):
                return self.refuse_origin(origin)
            return self.send_json(200, {"ok": True, "bridge": VERSION, "api": API_LEVEL,
                                        "server": state["server"], "driver": state["driver"]}, origin)
        if path == "/info":
            if not self.origin_ok(origin):
                return self.refuse_origin(origin)
            info = server_info()
            log("info  %s" % ("ok" if info.get("ok") else "FAILED: " + info["error"]["message"]))
            return self.send_json(200, info, origin)
        return self.serve_static(path)

    def do_POST(self):
        if not self.host_ok():
            return self.send_json(403, {"ok": False, "error": {"code": "BAD_HOST", "message": "Bad Host header."}})
        origin = self.headers.get("Origin")
        if not self.origin_ok(origin):
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            return self.refuse_origin(origin)
        ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        if ctype != "application/json":
            return self.send_json(415, {"ok": False, "error": {"code": "BAD_REQUEST",
                                                               "message": "Content-Type must be application/json."}}, origin)
        path = urlparse(self.path).path
        if path != "/exec":
            return self.send_json(404, {"ok": False, "error": {"code": "NOT_FOUND", "message": "Unknown path."}}, origin)
        try:
            req = json.loads(raw.decode("utf-8"))
            res = run_exec(req)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            res = {"ok": False, "error": {"code": "BRIDGE", "message": "Bridge error: %s" % exc}}
        if res.get("ok"):
            n = sum(r["rowcount"] for r in res.get("resultsets", []))
            log("exec  %-8s ok    %5d ms  %d row(s)" % (req.get("tx") or "rollback", res.get("ms", 0), n))
        else:
            msg = (res.get("error") or {}).get("message", "")
            log("exec  %-8s ERROR %s" % (req.get("tx") or "rollback", msg.split("\n")[0][:110]))
        return self.send_json(200, res, origin)

    def serve_static(self, path):
        root = state["site_root"]
        if not root:
            return self.send_json(404, {"ok": False, "error": {"code": "NOT_FOUND", "message": "Unknown path."}})
        rel = unquote(path).lstrip("/") or "index.html"
        full = os.path.normpath(os.path.join(root, rel))
        if not (full == root or full.startswith(root + os.sep)) or not os.path.isfile(full):
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if full.endswith(".js") or full.endswith(".mjs"):
            ctype = "text/javascript"
        with open(full, "rb") as fh:
            body = fh.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if ctype.startswith("text/") or "json" in ctype else ""))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)


def log(msg):
    line = "[%s] %s" % (datetime.datetime.now().strftime("%H:%M:%S"), msg)
    try:
        print(line, flush=True)
    except UnicodeEncodeError:
        print(line.encode("ascii", "replace").decode("ascii"), flush=True)


# --------------------------------------------------------------------------- startup
def load_config():
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:  # noqa: BLE001
        return {}


def save_config(cfg):
    try:
        with open(CONFIG_PATH, "w", encoding="utf-8") as fh:
            json.dump(cfg, fh, indent=2)
    except Exception as exc:  # noqa: BLE001
        print("(could not save bridge_config.json: %s)" % exc)


def candidate_servers():
    names = []
    try:
        import winreg  # type: ignore
        for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
            try:
                key = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,
                                     r"SOFTWARE\Microsoft\Microsoft SQL Server\Instance Names\SQL",
                                     0, winreg.KEY_READ | view)
            except OSError:
                continue
            i = 0
            while True:
                try:
                    name = winreg.EnumValue(key, i)[0]
                except OSError:
                    break
                i += 1
                host = os.environ.get("COMPUTERNAME") or "localhost"
                for base in (host, "localhost", "."):
                    srv = base if name.upper() == "MSSQLSERVER" else base + "\\" + name
                    if srv not in names:
                        names.append(srv)
    except ImportError:
        pass
    for extra in ("localhost\\SQLEXPRESS", "localhost", "(localdb)\\MSSQLLocalDB"):
        if extra not in names:
            names.append(extra)
    return names


def try_server(server):
    old = state["server"]
    state["server"] = server
    try:
        cn = connect("master", login_timeout=5)
        cur = cn.cursor()
        cur.execute("SELECT @@VERSION")
        ver = str(cur.fetchone()[0]).split("\n")[0].strip()
        cn.close()
        return True, ver
    except Exception as exc:  # noqa: BLE001
        state["server"] = old
        if isinstance(exc, state["db"].Error):
            return False, clean_error(exc)["message"].split("\n")[0]
        return False, str(exc)


def resolve_server(preferred, interactive=True):
    tried = []
    order = ([preferred] if preferred else []) + [c for c in candidate_servers() if c != preferred]
    for srv in order:
        print("  trying %-32s " % srv, end="", flush=True)
        ok, detail = try_server(srv)
        print("connected" if ok else "no")
        if ok:
            return srv, detail
        tried.append((srv, detail))
    if tried:
        print("\nLast error: %s" % tried[0][1])
    while interactive:
        print("\nCould not find your SQL Server automatically.")
        print("Open SSMS, look at the 'Server name' box in the Connect window, and type it here.")
        try:
            srv = input("Server name (empty to quit): ").strip()
        except EOFError:
            srv = ""
        if not srv:
            return None, None
        ok, detail = try_server(srv)
        if ok:
            return srv, detail
        print("  could not connect: %s" % detail)
    return None, None


def find_site_root():
    for cand in (os.path.dirname(HERE), HERE):
        if os.path.isfile(os.path.join(cand, "index.html")) and os.path.isdir(os.path.join(cand, "content")):
            return cand
    return None


def main():
    ap = argparse.ArgumentParser(description="DE Forge Bridge: lets the DE Forge site run SQL on your local SQL Server.")
    ap.add_argument("--server", help=r'SQL Server name, e.g. "MYPC\SQLEXPRESS"')
    ap.add_argument("--origin", action="append", default=[], help="extra site address allowed to use the bridge")
    ap.add_argument("--port", type=int, help="port to listen on (default %d)" % DEFAULT_PORT)
    ap.add_argument("--user", help="SQL login name (only if you do not use Windows Authentication)")
    ap.add_argument("--password", help="SQL login password")
    ap.add_argument("--check", action="store_true", help="test the connection and exit")
    args = ap.parse_args()

    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except Exception:  # noqa: BLE001
            pass
    print("=" * 62)
    print("  DE Forge Bridge %s" % VERSION)
    print("=" * 62)
    cfg = load_config()
    state["db"] = load_driver()
    state["port"] = args.port or cfg.get("port") or DEFAULT_PORT
    state["user"] = args.user or cfg.get("user")
    state["password"] = args.password or cfg.get("password")

    origins = list(DEFAULT_ORIGINS)
    for o in list(cfg.get("origins") or []) + list(args.origin or []):
        p = urlparse(o if "//" in o else "https://" + o)
        if p.scheme and p.netloc:
            o2 = "%s://%s" % (p.scheme, p.netloc)
            if o2 not in origins:
                origins.append(o2)
    state["origins"] = origins

    state["driver"] = cfg.get("driver") if cfg.get("driver") in list(state["db"].drivers()) else pick_driver(state["db"])
    if not state["driver"]:
        print("\nNo SQL Server ODBC driver was found on this computer.")
        print("Install 'ODBC Driver 18 for SQL Server' from Microsoft, then start the bridge again:")
        print("  https://learn.microsoft.com/sql/connect/odbc/download-odbc-driver-for-sql-server")
        return 1
    print("ODBC driver : %s" % state["driver"])
    print("Finding SQL Server...")
    server, version = resolve_server(args.server or cfg.get("server"), interactive=not args.check)
    if not server:
        print("\nNo SQL Server connection. Make sure the SQL Server service is running "
              "(Services -> SQL Server (SQLEXPRESS)), then try again.")
        return 1
    state["server"] = server
    print("\nSQL Server  : %s" % server)
    print("Version     : %s" % version)
    print("Login       : %s" % ("SQL login " + state["user"] if state["user"] else "Windows Authentication"))
    if state["driver"] == "SQL Server":
        print("\nNote: you are on the old built-in ODBC driver. It works, but installing")
        print("'ODBC Driver 18 for SQL Server' gives proper date/time types.")
    new_cfg = {"server": server, "driver": state["driver"], "port": state["port"],
               "origins": [o for o in origins if o not in DEFAULT_ORIGINS]}
    if state["user"]:
        new_cfg["user"] = state["user"]
        new_cfg["password"] = state["password"]
    save_config(new_cfg)
    if args.check:
        print("\nCheck passed. Start the bridge without --check to use it.")
        return 0

    state["site_root"] = find_site_root()
    try:
        httpd = ThreadingHTTPServer(("127.0.0.1", state["port"]), Handler)
    except OSError as exc:
        print("\nCould not open port %d (%s)." % (state["port"], exc))
        print("Is another bridge window already running? Close it, or use --port 8766 "
              "(and set the same port in the site's Settings).")
        return 1
    httpd.daemon_threads = True
    print("\nBridge is running at http://127.0.0.1:%d" % state["port"])
    print("Trusted site(s): %s" % ", ".join(origins))
    if state["site_root"]:
        print("Local copy of the site: http://127.0.0.1:%d/" % state["port"])
    print("\nLeave this window open while you practise. Press Ctrl+C to stop.\n")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nBridge stopped.")
    return 0


if __name__ == "__main__":
    sys.exit(main() or 0)
