import { useEffect, useState } from 'react';
import type { LiveState } from '../shared/types.ts';

/** Keeps the picture of every TV up to date, and says when the connection is lost. */
export function useLive(onSignedOut: () => void) {
  const [snapshot, setSnapshot] = useState<LiveState | null>(null);
  const [connected, setConnected] = useState(true);

  useEffect(() => {
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const open = () => {
      source = new EventSource('/api/stream');
      source.onmessage = (e) => {
        setSnapshot(JSON.parse(e.data as string) as LiveState);
        setConnected(true);
      };
      source.addEventListener('signedout', () => {
        source.close();
        onSignedOut();
      });
      source.onerror = () => {
        if (stopped) return;
        setConnected(false);
        // A refused stream closes for good, so check whether the session ended and reopen.
        if (source.readyState === EventSource.CLOSED) {
          onSignedOut();
          retry = setTimeout(open, 3000);
        }
      };
    };
    open();
    return () => {
      stopped = true;
      clearTimeout(retry);
      source.close();
    };
  }, [onSignedOut]);

  return { snapshot, connected };
}
