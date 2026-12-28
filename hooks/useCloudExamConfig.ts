import { useCallback, useState } from 'react';
import { cloudService } from '../services/cloudService';
import { ExamConfig } from '../types';

export type ConfigStatus = 'loading' | 'ready' | 'empty' | 'failed';

/** The exam as it is in the cloud. There is no local copy: an outdated or built-in paper must never be used. */
export function useCloudExamConfig() {
  const [state, setState] = useState<{ config: ExamConfig | null; status: ConfigStatus }>({ config: null, status: 'loading' });

  const setConfig = useCallback((config: ExamConfig | null) => setState({ config, status: config ? 'ready' : 'empty' }), []);

  /** Returns null when no exam has been saved yet. Throws when the cloud cannot be read. */
  const reload = useCallback(async (): Promise<ExamConfig | null> => {
    try {
      const config = await cloudService.fetchExamConfig();
      setConfig(config);
      return config;
    } catch (error) {
      console.warn('The exam could not be read from the cloud:', error);
      setState((previous) => ({ ...previous, status: 'failed' }));
      throw error;
    }
  }, [setConfig]);

  return { ...state, setConfig, reload };
}
