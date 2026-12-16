/**
 * @file GluonProvider.tsx
 * @description Gluon protocol React context provider managing client, snapshot, and chain state.
 * @module lib/providers
 */
import React, { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type GluonClient, type GluonDeployment, type ProtocolSnapshot, type ChainState, type GluonError } from "@stability-nexus/gluon-ergo-sdk";
import { env } from "@/config/env";
import { getPresentation, type Presentation } from "@/config/presentation";
import { FailoverGluonClient } from "@/lib/utils/failover-client";
import { getNodePool } from "@/lib/utils/node-pool";

export interface GluonContextValue {
  deployment: GluonDeployment;
  presentation: Presentation;
  client: GluonClient;
  chain?: ChainState;
  snapshot?: ProtocolSnapshot;
  status: "loading" | "ready" | "error";
  error?: GluonError | Error;
  /** Whether a fetch is in progress, including automatic polling. */
  isRefreshing: boolean;
  refresh: () => Promise<ChainState>;
}

export const GluonContext = createContext<GluonContextValue | null>(null);

export interface GluonProviderProps {
  children: React.ReactNode;
  client?: GluonClient;
  pollIntervalMs?: number;
}

export function GluonProvider({ children, client: customClient, pollIntervalMs = 30000 }: GluonProviderProps) {
  const deployment = env.deployment;
  const presentation = useMemo(() => getPresentation(env.deploymentName), []);

  const client = useMemo(() => {
    if (customClient) return customClient;
    return new FailoverGluonClient({
      deployment: env.deployment,
      pool: getNodePool(),
    });
  }, [customClient]);

  const [chain, setChain] = useState<ChainState | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<ProtocolSnapshot | undefined>(undefined);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<GluonError | Error | undefined>(undefined);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const isMountedRef = useRef(true);
  const refreshPromiseRef = useRef<Promise<ChainState> | null>(null);

  const refresh = useCallback((): Promise<ChainState> => {
    if (refreshPromiseRef.current) {
      return refreshPromiseRef.current;
    }

    const promise = (async () => {
      try {
        if (isMountedRef.current) setIsRefreshing(true);
        const newChain = await client.fetchChainState();
        const newSnapshot = client.snapshot(newChain);

        if (isMountedRef.current) {
          setChain(newChain);
          setSnapshot(newSnapshot);
          setStatus("ready");
          setError(undefined);
        }
        return newChain;
      } catch (err: unknown) {
        if (isMountedRef.current) {
          console.error("GluonProvider refresh error:", err);
          // Keep last good state on error, set status to error
          setError(err instanceof Error ? err : new Error(String(err)));
          setStatus("error");
        }
        throw err;
      }
    })();

    refreshPromiseRef.current = promise;
    const clear = () => {
      if (refreshPromiseRef.current === promise) {
        refreshPromiseRef.current = null;
        if (isMountedRef.current) setIsRefreshing(false);
      }
    };
    promise.then(clear, clear);
    return promise;
  }, [client]);

  useEffect(() => {
    isMountedRef.current = true;
    refresh().catch(() => {});

    let timer: ReturnType<typeof setInterval> | null = null;

    const startTimer = () => {
      if (!timer && pollIntervalMs > 0) {
        timer = setInterval(() => {
          if (typeof document !== "undefined" && document.visibilityState === "hidden") {
            return; // Pause polling while tab is hidden
          }
          refresh().catch(() => {});
        }, pollIntervalMs);
      }
    };

    const stopTimer = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        refresh().catch(() => {});
        startTimer();
      } else {
        stopTimer();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    startTimer();

    return () => {
      isMountedRef.current = false;
      stopTimer();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [refresh, pollIntervalMs]);

  const value = useMemo<GluonContextValue>(
    () => ({
      deployment,
      presentation,
      client,
      chain,
      snapshot,
      status,
      error,
      isRefreshing,
      refresh,
    }),
    [deployment, presentation, client, chain, snapshot, status, error, isRefreshing, refresh]
  );

  return <GluonContext.Provider value={value}>{children}</GluonContext.Provider>;
}
