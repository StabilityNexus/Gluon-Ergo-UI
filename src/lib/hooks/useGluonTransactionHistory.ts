/**
 * @file useGluonTransactionHistory.ts
 * @description Fetches and caches v3 Gluon reactor box history from Ergo Explorer API,
 * parameterized by the active deployment and env.explorerApiUrl.
 * @module lib/hooks
 */

import { useEffect, useState } from "react";
import { env } from "@/config/env";
import { useGluon } from "@/lib/hooks/useGluon";
import { fetchDeploymentHistoryInputs } from "@/lib/functions/reactor/explorerHistory";
import {
  buildHistoricalSnapshots,
  type GluonBoxSnapshot,
} from "@/lib/functions/reactor/historyReconstruction";

export type { GluonBoxSnapshot };

export interface UseGluonTransactionHistoryResult {
  snapshots: GluonBoxSnapshot[];
  loading: boolean;
  error: string | null;
  totalCount: number;
}

const CACHE_TTL_MS = 30 * 60 * 1000;

interface CacheEntry {
  fetchedAt: number;
  snapshots: GluonBoxSnapshot[];
  totalCount: number;
}

function readCache(cacheKey: string): CacheEntry | null {
  try {
    const raw = window.localStorage.getItem(cacheKey);
    if (!raw) return null;
    return JSON.parse(raw) as CacheEntry;
  } catch {
    return null;
  }
}

function writeCache(cacheKey: string, entry: CacheEntry): void {
  try {
    window.localStorage.setItem(cacheKey, JSON.stringify(entry));
  } catch {
    /* storage unavailable or full */
  }
}

export function useGluonTransactionHistory(): UseGluonTransactionHistoryResult {
  const { deployment } = useGluon();
  const [snapshots, setSnapshots] = useState<GluonBoxSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const cacheKey = `gluon_box_history_v10:${deployment.name}`;

    async function load() {
      const cached = typeof window !== "undefined" ? readCache(cacheKey) : null;
      if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
        if (!cancelled) {
          setSnapshots(cached.snapshots);
          setTotalCount(cached.totalCount);
          setLoading(false);
        }
        return;
      }

      if (cached && !cancelled) {
        setSnapshots(cached.snapshots);
        setTotalCount(cached.totalCount);
      }

      try {
        const { reactorBoxes, oraclePoints, latestHeight, latestTimestamp } =
          await fetchDeploymentHistoryInputs(env.explorerApiUrl, deployment);

        const built = buildHistoricalSnapshots(
          reactorBoxes,
          oraclePoints,
          deployment,
          latestHeight,
          latestTimestamp
        );

        if (!cancelled) {
          setSnapshots(built);
          setTotalCount(built.length);
          setError(null);
          setLoading(false);
        }

        if (typeof window !== "undefined") {
          writeCache(cacheKey, {
            fetchedAt: Date.now(),
            snapshots: built,
            totalCount: built.length,
          });
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to fetch reactor history");
          setLoading(false);
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [deployment]);

  return { snapshots, loading, error, totalCount };
}
