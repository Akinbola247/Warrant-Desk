import { useSearchParams } from 'react-router-dom';

/** A tab kept in the URL (?tab=), so it survives reloads and can be linked to. */
export function useTab<K extends string>(tabs: readonly K[], fallback: K): [K, (k: K) => void] {
  const [params, setParams] = useSearchParams();
  const v = params.get('tab') as K | null;
  const tab = v && tabs.includes(v) ? v : fallback;
  const set = (k: K) => {
    const next = new URLSearchParams(params);
    if (k === fallback) next.delete('tab');
    else next.set('tab', k);
    setParams(next, { replace: true });
  };
  return [tab, set];
}
