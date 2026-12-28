import source from './pythonWorker.js?raw';

export type RunEnd = 'finished' | 'stopped' | 'timeout' | 'too-much-output' | 'crashed';

export interface PythonRun {
  done: Promise<RunEnd>;
  sendInput(text: string): void;
  stop(): void;
}

const messages = {
  stopped: '程序已停止。',
  timeout: '程序运行超过 60 秒，已停止。请检查循环能不能结束。',
  'too-much-output': '输出太多，已停止。请检查循环能不能结束。',
  crashed: '运行环境出错，已自动重置，请再运行一次。'
};

let worker: Worker | null = null;
let ready: Promise<void> | null = null;
let rejectInit: ((reason: Error) => void) | null = null;
let finishActive: ((reason: RunEnd) => void) | null = null;
let latest: PythonRun | null = null;
let nextId = 0;

function reset(error: Error, restart: boolean) {
  worker?.terminate();
  worker = null;
  ready = null;
  rejectInit?.(error);
  rejectInit = null;
  finishActive?.(restart ? 'crashed' : 'stopped');
  if (restart) void initPyodide().catch(() => {});
}

export function disposePyodide(): void {
  latest?.stop();
  reset(new Error('Python worker disposed'), false);
}

export function initPyodide(): Promise<void> {
  if (ready) return ready;
  if (typeof SharedArrayBuffer === 'undefined') {
    return Promise.reject(new Error('SharedArrayBuffer is unavailable'));
  }

  try {
    const url = URL.createObjectURL(new Blob([source], { type: 'application/javascript' }));
    try {
      worker = new Worker(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    const instance = worker;
    ready = new Promise<void>((resolve, reject) => {
      rejectInit = reject;
      instance.onmessage = ({ data }) => {
        if (worker !== instance) return;
        if (data.type === 'ready') {
          rejectInit = null;
          resolve();
        } else if (data.type === 'crashed') {
          reset(new Error(data.message), false);
        }
      };
      instance.onerror = instance.onmessageerror = () => {
        if (worker === instance) reset(new Error('Python worker failed'), !rejectInit);
      };
    });
    const indexURL = new URL('pyodide/', window.location.href).href;
    instance.postMessage({ type: 'init', indexURL });
    return ready;
  } catch (error) {
    const failed = ready ?? Promise.reject(error);
    reset(error as Error, false);
    return failed;
  }
}

export function startPythonRun(code: string, on: {
  output(text: string): void;
  inputRequest(): void;
}): PythonRun {
  const previous = latest;
  previous?.stop();
  const id = ++nextId;
  const interrupt = new Uint8Array(new SharedArrayBuffer(1));
  // State is zero while waiting, the byte count including LF, or -1 for stop.
  const state = new Int32Array(new SharedArrayBuffer(4));
  const input = new Uint8Array(new SharedArrayBuffer(4 * 32768 + 1));
  let waiting = false;
  let remaining = 60000;
  let started = 0;
  let timer: number;
  let atLineStart = true;
  let initializing = false;
  let ending: RunEnd | undefined;
  let ended = false;
  let resolveDone: (reason: RunEnd) => void;
  const done = new Promise<RunEnd>(resolve => { resolveDone = resolve; });

  function finish(reason: RunEnd) {
    if (ended) return;
    ended = true;
    window.clearTimeout(timer);
    if (latest === handle) latest = null;
    if (finishActive === finish) {
      finishActive = null;
      if (worker) worker.onmessage = null;
    }
    const result = ending ?? reason;
    if (result !== 'finished') on.output((atLineStart ? '' : '\n') + messages[result] + '\n');
    resolveDone(result);
  }

  function stop(reason: RunEnd) {
    if (ending || ended) return;
    ending = reason;
    if (initializing) return finish(reason);
    if (finishActive !== finish) return;
    window.clearTimeout(timer);
    if (reason !== 'too-much-output') Atomics.store(interrupt, 0, 2);
    Atomics.store(state, 0, -1);
    Atomics.notify(state, 0);
    timer = window.setTimeout(() => {
      if (finishActive === finish) reset(new Error('Interrupt timed out'), true);
    }, 1000);
  }

  function resume() {
    waiting = false;
    started = performance.now();
    timer = window.setTimeout(() => stop('timeout'), remaining);
  }

  function sendInput(text: string) {
    if (!waiting || ending || ended) return;
    // Browsers refuse to encode straight into shared memory, so it takes a detour.
    const bytes = new Uint8Array(input.length - 1);
    const { written } = new TextEncoder().encodeInto(text, bytes);
    input.set(bytes.subarray(0, written));
    input[written] = 10;
    resume();
    Atomics.store(state, 0, written + 1);
    Atomics.notify(state, 0);
  }

  async function begin() {
    if (previous) await previous.done;
    if (ending) return finish(ending);
    initializing = true;
    await initPyodide();
    initializing = false;
    if (ended) return;
    const instance = worker;
    if (!instance) return finish('crashed');
    finishActive = finish;
    instance.onmessage = ({ data }) => {
      if (worker !== instance || data.id !== id || ended) return;
      if (data.type === 'done') finish('finished');
      else if (data.type === 'crashed') reset(new Error(data.message), true);
      else if (ending) return;
      else if (data.type === 'limit') stop('too-much-output');
      else if (data.type === 'output') {
        atLineStart = data.text.endsWith('\n');
        on.output(data.text);
      } else if (data.type === 'input') {
        window.clearTimeout(timer);
        remaining -= performance.now() - started;
        if (remaining <= 0) return stop('timeout');
        waiting = true;
        on.inputRequest();
      }
    };
    resume();
    instance.postMessage({ type: 'run', id, code, interrupt, state, input });
  }

  const handle = { done, sendInput, stop: () => stop('stopped') };
  latest = handle;
  void begin().catch(() => finish('crashed'));
  return handle;
}
