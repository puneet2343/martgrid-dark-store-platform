"use client";

import { useCallback, useEffect, useState } from "react";

/** The public demo key. It only unlocks demo write endpoints and is rate limited per IP. */
export const DEMO_KEY = "mg_demo_2026_public";

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; idempotencyKey?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(`/api/v1${path}`, {
    method: init.method ?? "GET",
    headers: {
      "content-type": "application/json",
      "x-api-key": DEMO_KEY,
      ...(init.idempotencyKey ? { "idempotency-key": init.idempotencyKey } : {}),
      ...(init.headers ?? {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { ok: res.ok, status: res.status, data: data as T, headers: res.headers };
}

export const uuid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Poll a GET endpoint while the tab is visible. */
export function usePoll<T>(path: string | null, intervalMs = 5000) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loadedPath: string | null }>({ data: null, error: null, loadedPath: null });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!path) return;
    let alive = true;
    const load = async () => {
      try {
        const r = await api<T>(path);
        if (!alive) return;
        if (r.ok) setState({ data: r.data, error: null, loadedPath: path });
        else setState((s) => ({ ...s, error: (r.data as { title?: string } | null)?.title ?? `HTTP ${r.status}`, loadedPath: path }));
      } catch (e) {
        if (alive) setState((s) => ({ ...s, error: (e as Error).message, loadedPath: path }));
      }
    };
    void load();
    const id = intervalMs > 0 ? setInterval(() => document.visibilityState === "visible" && void load(), intervalMs) : undefined;
    return () => {
      alive = false;
      if (id) clearInterval(id);
    };
  }, [path, intervalMs, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data: path ? state.data : null, error: state.error, loading: state.loadedPath !== path, reload };
}
