/* DE Forge: runs learner Python in the browser (Pyodide) inside a Web Worker,
   so a runaway loop can be stopped without freezing the page. */
let pyodide = null;
let loading = null;

const HARNESS = `
import sys, io, os, json, traceback, linecache, tempfile, shutil

class __ForgeFail(AssertionError):
    pass

def __short(v, limit=300):
    r = repr(v)
    return r if len(r) <= limit else r[:limit] + ' ...'

def expect(actual, expected, what=None):
    """Test helper: fail with a readable message when actual != expected."""
    ok = False
    try:
        if isinstance(expected, float) and isinstance(actual, (int, float)) and not isinstance(actual, bool):
            ok = abs(actual - expected) <= 1e-9 * max(1.0, abs(expected))
        else:
            ok = (actual == expected) and (type(actual) == type(expected) or not isinstance(expected, (bool, str, list, tuple, dict, set)) or isinstance(actual, type(expected)))
    except Exception:
        ok = False
    if not ok:
        raise __ForgeFail((what + ': ' if what else '') + 'expected ' + __short(expected) + ', got ' + __short(actual))

def expect_true(cond, message):
    if not cond:
        raise __ForgeFail(message)

def expect_raises(exc_type, fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except exc_type:
        return
    except Exception as e:
        raise __ForgeFail('expected ' + exc_type.__name__ + ', but got ' + type(e).__name__ + ': ' + str(e))
    raise __ForgeFail('expected ' + exc_type.__name__ + ' to be raised, but nothing was raised')

def run_async(coro):
    """Test helper: runs a coroutine on an event loop with a simulated clock, so sleeping costs no real time.
    Returns (result, simulated seconds)."""
    import asyncio
    from asyncio import base_events, events

    class _Clock:
        def select(self, timeout):
            if timeout is None:
                expect_true(False, 'the program waits forever: nothing is left to run and no timer is set')
            if timeout > 0:
                loop._now += timeout
            return []

    class _Loop(base_events.BaseEventLoop):
        def __init__(self):
            super().__init__()
            self._now = 0.0
            self._clock_resolution = 1e-9
            self._selector = _Clock()

        def time(self):
            return self._now

        def _process_events(self, event_list):
            pass

        def _write_to_self(self):
            pass

    outer = events._get_running_loop()
    events._set_running_loop(None)
    loop = _Loop()
    loop.set_exception_handler(lambda lp, ctx: None)
    try:
        result = loop.run_until_complete(coro)
        elapsed = round(loop.time(), 6)
        for task in asyncio.all_tasks(loop):
            task.cancel()
        loop.run_until_complete(asyncio.sleep(0))
        return result, elapsed
    finally:
        loop.close()
        events._set_running_loop(outer)

def __forge_tb(exc, fname):
    lines = []
    for fr in traceback.extract_tb(exc.__traceback__):
        if fr.filename == fname:
            lines.append('  line %d: %s' % (fr.lineno, (fr.line or '').strip()))
    head = type(exc).__name__ + ': ' + str(exc)
    if isinstance(exc, SyntaxError):
        head = 'SyntaxError: %s (line %s)' % (exc.msg, exc.lineno)
        if exc.text:
            lines = ['  ' + exc.text.rstrip()]
    return head + ('\\n' + '\\n'.join(lines[-6:]) if lines else '')

def __forge_run(code, tests_json, files_json):
    tests = json.loads(tests_json) if tests_json else []
    files = json.loads(files_json) if files_json else {}
    fname = 'solution.py'
    linecache.cache[fname] = (len(code), None, code.splitlines(True), fname)
    out = io.StringIO()
    res = {'error': None, 'tests': [], 'stdout': ''}
    work = tempfile.mkdtemp(prefix='forge_')
    old_cwd, old_out, old_err = os.getcwd(), sys.stdout, sys.stderr
    ns = {'__name__': '__main__', 'expect': expect, 'expect_true': expect_true, 'expect_raises': expect_raises, 'run_async': run_async}
    try:
        os.chdir(work)
        for name, content in files.items():
            d = os.path.dirname(name)
            if d:
                os.makedirs(d, exist_ok=True)
            with open(name, 'w', encoding='utf-8', newline='') as fh:
                fh.write(content)
        sys.stdout = sys.stderr = out
        try:
            exec(compile(code, fname, 'exec'), ns)
        except SystemExit:
            pass
        except BaseException as e:
            res['error'] = __forge_tb(e, fname)
        if res['error'] is None:
            for t in tests:
                item = {'name': t.get('name', 'test'), 'ok': True, 'message': ''}
                try:
                    exec(compile(t['code'], '<test>', 'exec'), ns)
                except __ForgeFail as e:
                    item['ok'] = False
                    item['message'] = str(e)
                except AssertionError as e:
                    item['ok'] = False
                    item['message'] = str(e) or 'the check did not hold'
                except BaseException as e:
                    item['ok'] = False
                    item['message'] = __forge_tb(e, fname)
                res['tests'].append(item)
    finally:
        sys.stdout, sys.stderr = old_out, old_err
        os.chdir(old_cwd)
        shutil.rmtree(work, ignore_errors=True)
    text = out.getvalue()
    res['stdout'] = text if len(text) <= 20000 else text[:20000] + '\\n... (output cut)'
    return json.dumps(res)
`;

async function init(indexUrl) {
  if (pyodide) return;
  if (!loading) {
    loading = (async () => {
      const mod = await import(indexUrl + "pyodide.mjs");
      const py = await mod.loadPyodide({ indexURL: indexUrl });
      py.runPython(HARNESS);
      pyodide = py;
    })();
  }
  await loading;
}

self.onmessage = async (ev) => {
  const m = ev.data;
  try {
    if (m.type === "init") {
      await init(m.indexUrl);
      self.postMessage({ id: m.id, ok: true, version: pyodide.version });
      return;
    }
    if (m.type === "run") {
      await init(m.indexUrl);
      if (m.packages && m.packages.length) await pyodide.loadPackage(m.packages);
      self.postMessage({ id: m.id, progress: "running" });
      const fn = pyodide.globals.get("__forge_run");
      const json = fn(m.code, JSON.stringify(m.tests || []), JSON.stringify(m.files || {}));
      fn.destroy();
      self.postMessage({ id: m.id, ok: true, result: JSON.parse(json) });
    }
  } catch (e) {
    self.postMessage({ id: m.id, ok: false, error: String((e && e.message) || e) });
  }
};
