import { useCallback, useEffect, useState } from 'react';
import { resolveImageUrl } from '../services/imageCacheService';

/** Pictures from a server are only shown on this page if they are requested with CORS (see the COEP header in main.js). */
export const crossOriginFor = (src: string) => (src.startsWith('http') ? ('anonymous' as const) : undefined);

/**
 * Where to load a question's picture from: first the copy on this PC, then the server.
 * `src` is null while a new `url` is being looked up, it is never the picture of an earlier question.
 */
export const useQuestionImage = (url?: string | null) => {
  const [state, setState] = useState<{ url: string; src: string; failed: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!url) return;
    let active = true;
    resolveImageUrl(url).then((src) => {
      if (active) setState({ url, src, failed: false });
    });
    return () => {
      active = false;
    };
  }, [url, attempt]);

  const onError = useCallback(
    () => setState((current) => current && (current.src === current.url
      ? { ...current, failed: true }
      : { ...current, src: current.url })),
    []
  );
  const retry = useCallback(() => {
    setState(null);
    setAttempt((count) => count + 1);
  }, []);

  const current = state && state.url === url ? state : null;
  return { src: current && !current.failed ? current.src : null, failed: current?.failed ?? false, onError, retry };
};
