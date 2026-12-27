"use client";

// Live updates: the server streams the names of the data that changed ("attendance", "videos", ...)
// and every open page refetches what it shows. See backend/src/services/liveService.js.
//
//   useLiveRefresh(["attendance"], reload)   in a page: reload when attendance changes
//   useLiveConnection("/student/live")       once, in the layout

import { useEffect, useRef, useSyncExternalStore } from "react";
import { clearApiCache, fetchApi } from "@/lib/api";

const ALL_TOPICS = "*";
const DEBOUNCE_MS = 400; // several changes in a row cause one refetch
const SPREAD_MS = 400; // all students don't hit the server in the same instant
const SILENCE_MS = 60000; // the server pings every 25s; longer silence means a dead connection
const HIDDEN_CLOSE_MS = 30000; // background tabs release their connection
const MAX_RETRY_MS = 30000;

const subscribers = new Set(); // { topics, run, timer }
const statusListeners = new Set();
let connected = false;

const setConnected = (value) => {
  if (connected === value) return;
  connected = value;
  statusListeners.forEach((fn) => fn());
};

const publish = (topic) => {
  clearApiCache();
  subscribers.forEach((sub) => {
    if (topic !== ALL_TOPICS && !sub.topics.includes(topic)) return;
    if (sub.timer) return;
    sub.timer = setTimeout(() => {
      sub.timer = null;
      clearApiCache(); // a request that was already running may have stored old data
      sub.run();
    }, DEBOUNCE_MS + Math.random() * SPREAD_MS);
  });
};

/** Run `callback` whenever one of `topics` changes. Always calls the latest callback. */
export function useLiveRefresh(topics, callback) {
  const latest = useRef(callback);
  useEffect(() => {
    latest.current = callback;
  });

  const key = topics.join(",");
  useEffect(() => {
    const sub = { topics: key.split(","), run: () => latest.current(), timer: null };
    subscribers.add(sub);
    return () => {
      subscribers.delete(sub);
      clearTimeout(sub.timer);
    };
  }, [key]);
}

const subscribeStatus = (fn) => {
  statusListeners.add(fn);
  return () => statusListeners.delete(fn);
};

/** True while the live connection is open. */
export const useLiveStatus = () => useSyncExternalStore(subscribeStatus, () => connected, () => false);

/** Keeps the stream open while `enabled`, reconnecting by itself. */
export function useLiveConnection(path, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let running = false;
    let refused = false; // logged out: fetchApi already sends the user to the login page
    let missed = false; // changes may have happened while disconnected
    let retry = 0;
    let reader = null;
    let retryTimer, silenceTimer, hiddenTimer;

    const watchSilence = () => {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => reader?.cancel().catch(() => {}), SILENCE_MS);
    };

    const connect = async () => {
      if (stopped || running || document.hidden) return;
      running = true;
      clearTimeout(retryTimer);
      try {
        // fetch instead of EventSource: it can send the login headers, and fetchApi handles expired logins
        const res = await fetchApi(path, { skipCache: true });
        refused = res.status === 401 || res.status === 403;
        if (!res.ok || !res.body) throw new Error(`Live connection refused (${res.status})`);
        reader = res.body.getReader();
        if (stopped) return;
        setConnected(true);
        retry = 0;
        if (missed) publish(ALL_TOPICS);

        const decoder = new TextDecoder();
        let buffer = "";
        watchSilence();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          watchSilence();
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop();
          lines.forEach((line) => {
            if (line.startsWith("data: ")) publish(line.slice(6));
          });
        }
      } catch (e) {
        // offline or server restarting: retried below
      } finally {
        clearTimeout(silenceTimer);
        reader?.cancel().catch(() => {});
        reader = null;
        running = false;
        missed = true;
        setConnected(false);
        if (!stopped && !refused && !document.hidden) {
          retryTimer = setTimeout(connect, Math.min(MAX_RETRY_MS, 1000 * 2 ** retry++));
        }
      }
    };

    const onVisibility = () => {
      clearTimeout(hiddenTimer);
      if (document.hidden) {
        hiddenTimer = setTimeout(() => reader?.cancel().catch(() => {}), HIDDEN_CLOSE_MS);
      } else {
        retry = 0;
        connect();
      }
    };
    const onOnline = () => {
      retry = 0;
      connect();
    };

    connect();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      clearTimeout(silenceTimer);
      clearTimeout(hiddenTimer);
      reader?.cancel().catch(() => {});
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
    };
  }, [path, enabled]);
}
