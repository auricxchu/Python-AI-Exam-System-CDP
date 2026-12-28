(() => {
  'use strict';

  const send = self.postMessage.bind(self);
  const timers = new Set();
  let python;
  let execute;
  let currentId;

  function restrictWorker() {
    function denied() {
      throw new Error('考试时不能联网');
    }

    // Shadowing a Web IDL method leaves the original callable on its prototype.
    function replace(target, name, value = denied) {
      if (!target) return;
      for (let obj = target; obj && obj !== Object.prototype; obj = Object.getPrototypeOf(obj)) {
        if (obj === target || Object.hasOwn(obj, name)) {
          Object.defineProperty(obj, name, { value, configurable: false, writable: false });
        }
      }
    }

    // Remote dynamic import() is syntax, so the app blocks it outside this worker.
    for (const name of [
      'fetch', 'fetchLater', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream',
      'WebTransport', 'EventSource', 'Worker', 'SharedWorker', 'importScripts',
      'FontFace', 'Notification', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCIceGatherer',
      'TCPSocket', 'TCPServerSocket', 'UDPSocket', 'BroadcastChannel', 'ShadowRealm',
      'eval', 'postMessage', 'loadPyodide', '_createPyodideModule'
    ]) replace(self, name);

    replace(self.navigator, 'sendBeacon');
    replace(self.ServiceWorkerContainer?.prototype, 'register');
    replace(self.ServiceWorker?.prototype, 'postMessage');
    replace(self.ServiceWorkerRegistration?.prototype, 'update');
    replace(self.ServiceWorkerRegistration?.prototype, 'showNotification');
    replace(self.BackgroundFetchManager?.prototype, 'fetch');
    replace(self.PushManager?.prototype, 'subscribe');
    replace(self.Worklet?.prototype, 'addModule');
    replace(self.Cache?.prototype, 'add');
    replace(self.Cache?.prototype, 'addAll');
    replace(self, 'close', () => send({ type: 'crashed', id: currentId }));

    for (const name of ['setTimeout', 'setInterval']) {
      const schedule = self[name]?.bind(self);
      if (schedule) replace(self, name, (fn, ...args) => {
        if (typeof fn !== 'function') denied();
        const timer = schedule((...params) => {
          if (name === 'setTimeout') timers.delete(timer);
          fn(...params);
        }, ...args);
        timers.add(timer);
        return timer;
      });
    }

    // Pyodide uses instanceof Function and also caches the constructor for its tests.
    function blockedFunction() { denied(); }
    blockedFunction.prototype = Function.prototype;
    for (const fn of [denied, async () => {}, function* () {}, async function* () {}]) {
      replace(Object.getPrototypeOf(fn), 'constructor', blockedFunction);
    }
    replace(self, 'Function', blockedFunction);
    replace(python._api.tests, 'Function', blockedFunction);
    replace(python, 'loadPackage');
  }

  async function init(indexURL) {
    importScripts(new URL('pyodide.js', indexURL).href);
    python = await loadPyodide({ indexURL });
    restrictWorker();
    execute = python.runPython(`
import ast, builtins, io, linecache, sys, traceback, types
import js, pyodide.http, pyodide.webloop

# The event loop imported its timer before the worker was locked down.
pyodide.webloop.setTimeout = js.setTimeout

def offline(*args, **kwargs):
    raise RuntimeError('考试时不能联网')

pyodide.http.open_url = pyodide.http.pyfetch = offline
micropip = sys.modules['micropip'] = types.ModuleType('micropip')
micropip.install = offline

def student_frames(error):
    if error is None:
        return
    error.stack[:] = [frame for frame in error.stack if frame.filename == 'main.py']
    student_frames(error.__cause__)
    student_frames(error.__context__)
    for nested in error.exceptions or ():
        student_frames(nested)

# Programs change these with random.seed() or logging.basicConfig(), so they are loaded again for every run,
# like everything a program imports itself. The rest is in use by Pyodide.
kept_modules = set(sys.modules) - {'logging', 'math', 'random', 'string'}
recursion_limit = sys.getrecursionlimit()

def forget_last_run():
    for name in set(sys.modules) - kept_modules:
        del sys.modules[name]
    sys.setrecursionlimit(recursion_limit)

async def run_student(source, stopped):
    forget_last_run()
    main = types.ModuleType('__main__')
    main.__file__ = 'main.py'
    local_builtins = types.ModuleType('builtins')
    vars(local_builtins).update(vars(builtins), exit=sys.exit, quit=sys.exit)
    sys.modules['builtins'] = local_builtins
    main.__builtins__ = vars(local_builtins)
    previous = sys.modules['__main__']
    sys.modules['__main__'] = main
    # TextIOWrapper can retain unread input even after Pyodide resets the file descriptors.
    sys.stdin = open(0, encoding='utf-8', closefd=False)
    sys.stdout = io.TextIOWrapper(io.FileIO(1, 'w', closefd=False), encoding='utf-8', write_through=True)
    sys.stderr = io.TextIOWrapper(io.FileIO(2, 'w', closefd=False), encoding='utf-8', write_through=True)
    linecache.cache['main.py'] = (len(source), None, source.splitlines(True), 'main.py')
    try:
        code = compile(source, 'main.py', 'exec', flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
        result = eval(code, vars(main))
        if result is not None:
            await result
    except SystemExit as error:
        if error.code is not None and not isinstance(error.code, int):
            print(error.code, file=sys.__stderr__)
    except BaseException as error:
        if stopped():
            return
        report = traceback.TracebackException.from_exception(error)
        student_frames(report)
        for line in report.format():
            sys.__stderr__.write(line)
    finally:
        sys.modules['__main__'] = previous
        sys.modules['builtins'] = builtins
        linecache.cache.pop('main.py', None)
        sys.stdin, sys.stdout, sys.stderr = sys.__stdin__, sys.__stdout__, sys.__stderr__
        sys.stdout.flush()
        sys.stderr.flush()

run_student
`);
  }

  async function run({ id, code, interrupt, state, input }) {
    currentId = id;
    let pending = '';
    let characters = 0;
    let lines = 0;
    let limited = false;
    let lastFlush = -Infinity;
    const stopped = () => currentId !== id || limited || Atomics.load(state, 0) < 0;

    function flush() {
      if (!pending) return;
      send({ type: 'output', id, text: pending });
      pending = '';
      lastFlush = performance.now();
    }

    function append(text) {
      if (stopped()) return;
      let end = 0;
      for (const char of text) {
        end += char.length;
        characters++;
        if (char === '\n') lines++;
        if (characters >= 100000 || lines >= 5000) {
          limited = true;
          break;
        }
      }
      pending += text.slice(0, end);
      if (limited) {
        flush();
        send({ type: 'limit', id });
        Atomics.store(interrupt, 0, 2);
      } else if (performance.now() - lastFlush >= 50) {
        flush();
      }
    }

    function stream() {
      const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
      return {
        write(bytes) {
          for (let i = 0; i < bytes.length && !stopped(); i += 8192) {
            append(decoder.decode(bytes.subarray(i, i + 8192), { stream: true }));
          }
          return bytes.length;
        }
      };
    }

    // Pyodide's default reader can insert EOF in the middle of a long line.
    let remaining = new Uint8Array();
    python.setStdin({
      read(buffer) {
        if (stopped()) return 0;
        if (!remaining.length) {
          flush();
          send({ type: 'input', id });
          Atomics.wait(state, 0, 0);
          const size = Atomics.load(state, 0);
          if (size < 0) {
            // EOF already breaks input(). Don't interrupt the event loop during cleanup.
            Atomics.store(interrupt, 0, 0);
            return 0;
          }
          remaining = input.slice(0, size);
          Atomics.compareExchange(state, 0, size, 0);
          append(new TextDecoder('utf-8', { ignoreBOM: true }).decode(remaining));
          flush();
        }
        const bytes = remaining.subarray(0, buffer.length);
        buffer.set(bytes);
        remaining = remaining.subarray(bytes.length);
        return bytes.length;
      }
    });
    python.setStdout(stream());
    python.setStderr(stream());
    python.setInterruptBuffer(interrupt);
    try {
      if (!stopped()) await execute(code, stopped);
    } catch (error) {
      if (!stopped()) throw error;
    } finally {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      python.setInterruptBuffer(undefined);
      flush();
      currentId = undefined;
    }
    send({ type: 'done', id });
  }

  self.onmessage = async ({ data }) => {
    try {
      if (data.type === 'init') {
        await init(data.indexURL);
        send({ type: 'ready' });
      } else if (data.type === 'run') {
        await run(data);
      }
    } catch (error) {
      send({ type: 'crashed', id: data.id, message: String(error) });
    }
  };
})();
