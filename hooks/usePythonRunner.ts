import { useCallback, useEffect, useRef, useState } from 'react';
import { disposePyodide, initPyodide, startPythonRun, type PythonRun } from '../services/pyodideService';

interface RunnerState {
  status: 'loading' | 'ready' | 'failed';
  runningKey: string | null;
  waitingForInput: boolean;
  outputs: Record<string, string>;
}

export function usePythonRunner() {
  const [state, setState] = useState<RunnerState>({
    status: 'loading',
    runningKey: null,
    waitingForInput: false,
    outputs: {}
  });
  const pending = useRef(state);
  const frame = useRef<number | null>(null);
  const active = useRef<PythonRun | null>(null);
  const owners = useRef(new Map<string, PythonRun>());
  const loadId = useRef(0);

  const update = useCallback((changes: Partial<RunnerState>) => {
    pending.current = { ...pending.current, ...changes };
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      setState(pending.current);
    });
  }, []);

  const retry = useCallback(() => {
    const id = ++loadId.current;
    update({ status: 'loading' });
    initPyodide().then(
      () => { if (id === loadId.current) update({ status: 'ready' }); },
      () => { if (id === loadId.current) update({ status: 'failed' }); }
    );
  }, [update]);

  useEffect(() => {
    retry();
    return () => {
      loadId.current++;
      owners.current.clear();
      active.current = null;
      disposePyodide();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [retry]);

  const stop = useCallback(() => {
    active.current?.stop();
    update({ waitingForInput: false });
  }, [update]);

  const run = useCallback((key: string, code: string) => {
    if (pending.current.status !== 'ready') return;
    active.current?.stop();
    update({
      runningKey: key,
      waitingForInput: false,
      outputs: { ...pending.current.outputs, [key]: '' }
    });
    const handle = startPythonRun(code, {
      output(text) {
        // A previous question may still be receiving its stop line.
        if (owners.current.get(key) !== handle) return;
        const { outputs } = pending.current;
        update({ outputs: { ...outputs, [key]: outputs[key] + text } });
      },
      inputRequest() {
        if (active.current === handle) update({ waitingForInput: true });
      }
    });
    active.current = handle;
    owners.current.set(key, handle);
    void handle.done.then(reason => {
      if (owners.current.get(key) === handle) owners.current.delete(key);
      if (active.current !== handle) return;
      active.current = null;
      update({ runningKey: null, waitingForInput: false });
      if (reason !== 'finished') retry();
    });
  }, [update, retry]);

  const sendInput = useCallback((text: string) => {
    if (!pending.current.waitingForInput) return;
    active.current?.sendInput(text);
    update({ waitingForInput: false });
  }, [update]);

  return { ...state, retry, run, stop, sendInput };
}
