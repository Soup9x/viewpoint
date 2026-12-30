import { useEffect, useState } from 'react';
import type { LiveState } from '../shared/types.ts';

/** The server sends a fresh picture at least every 15 seconds. Two missed ones mean the link is dead. */
const SILENT_MS = 35_000;
/** A new connection sends a picture straight away. Longer than this and we say so. */
const FIRST_PICTURE_MS = 3000;

/**
 * Keeps the picture of every TV up to date, and says when the connection is lost.
 * Phones pause a page in a pocket and drop its connection, often without telling it,
 * so this also reconnects when the page comes back or goes quiet.
 */
export function useLive(onSignedOut: () => void) {
  const [snapshot, setSnapshot] = useState<LiveState | null>(null);
  const [connected, setConnected] = useState(true);

  useEffect(() => {
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let late: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let heard = Date.now();
    const open = () => {
      clearTimeout(retry);
      source?.close();
      heard = Date.now();
      clearTimeout(late);
      late = setTimeout(() => setConnected(false), FIRST_PICTURE_MS);
      const mine = new EventSource('/api/stream');
      source = mine;
      mine.onmessage = (e) => {
        heard = Date.now();
        clearTimeout(late);
        setSnapshot(JSON.parse(e.data as string) as LiveState);
        setConnected(true);
      };
      mine.addEventListener('signedout', () => {
        clearTimeout(late);
        mine.close();
        onSignedOut();
      });
      mine.onerror = () => {
        if (stopped || source !== mine) return;
        setConnected(false);
        // A refused stream closes for good, so check whether the session ended and reopen.
        if (mine.readyState === EventSource.CLOSED) {
          onSignedOut();
          clearTimeout(retry);
          retry = setTimeout(open, 3000);
        }
      };
    };
    /** Back from a locked phone or another app: get a new picture, since the old one may be out of date. */
    const wake = () => {
      if (document.visibilityState === 'visible') open();
    };
    const watch = setInterval(() => {
      if (document.visibilityState !== 'visible' || Date.now() - heard <= SILENT_MS) return;
      setConnected(false);
      open();
    }, 5000);
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) wake(); };
    const onOffline = () => setConnected(false);
    open();
    document.addEventListener('visibilitychange', wake);
    addEventListener('pageshow', onShow);
    addEventListener('online', wake);
    addEventListener('offline', onOffline);
    return () => {
      stopped = true;
      clearTimeout(retry);
      clearTimeout(late);
      clearInterval(watch);
      document.removeEventListener('visibilitychange', wake);
      removeEventListener('pageshow', onShow);
      removeEventListener('online', wake);
      removeEventListener('offline', onOffline);
      source.close();
    };
  }, [onSignedOut]);

  return { snapshot, connected };
}
