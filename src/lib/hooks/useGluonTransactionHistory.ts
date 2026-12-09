/**
 * @file useGluonTransactionHistory.ts
 * @description Fetches and caches v3 Gluon reactor box history from Ergo Explorer API,
 * parameterized by the active deployment and env.explorerApiUrl.
 * @module lib/hooks
 */

import { useEffect, useState } from "react";
import { env } from "@/config/env";
import { useGluon } from "@/lib/hooks/useGluon";
import {
  fetchDeploymentHistoryInputs,
  type HeaderAnchor,
} from "@/lib/functions/reactor/explorerHistory";
import {
  buildHistoricalSnapshots,
  combineIncompleteReasons,
  type ExplorerBox,
  type GluonBoxSnapshot,
  type OraclePoint,
} from "@/lib/functions/reactor/historyReconstruction";

export type { GluonBoxSnapshot };

export interface UseGluonTransactionHistoryResult {
  snapshots: GluonBoxSnapshot[];
  anchor: HeaderAnchor | null;
  loading: boolean;
  error: string | null;
  totalCount: number;
  incomplete: boolean;
  incompleteReason: string | null;
  stale: boolean;
}

const CACHE_TTL_MS = 30 * 60 * 1000;
const latestRequestIdByKey = new Map<string, number>();
let nextRequestId = 1;

interface CacheEntry {
  fetchedAt: number;
  snapshots: GluonBoxSnapshot[];
  anchor?: HeaderAnchor;
  totalCount: number;
  incomplete?: boolean;
  incompleteReason?: string | null;
  boxCount?: number;
  lastGlobalIndex?: number;
  reactorBoxes?: ExplorerBox[];
  oraclePoints?: Array<{ height: number; price: string }>;
}

function deriveFallbackAnchor(snapshots: readonly GluonBoxSnapshot[]): HeaderAnchor | null {
  if (snapshots.length === 0) return null;
  const last = snapshots[snapshots.length - 1];
  return { height: last.height, timestamp: last.timestamp };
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
  const [anchor, setAnchor] = useState<HeaderAnchor | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState(0);
  const [incomplete, setIncomplete] = useState(false);
  const [incompleteReason, setIncompleteReason] = useState<string | null>(null);
  const [stale, setStale] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const cacheKey = `gluon_box_history_v10:${deployment.name}`;
    const requestId = nextRequestId++;
    latestRequestIdByKey.set(cacheKey, requestId);

    async function load() {
      const cached = typeof window !== "undefined" ? readCache(cacheKey) : null;
      if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
        if (!cancelled) {
          const cachedIncomplete = Boolean(cached.incomplete);
          setSnapshots(cached.snapshots);
          setAnchor(cached.anchor ?? deriveFallbackAnchor(cached.snapshots));
          setTotalCount(cached.totalCount);
          setIncomplete(cachedIncomplete);
          setIncompleteReason(
            cachedIncomplete ? (cached.incompleteReason?.trim() || "incomplete Explorer history") : null
          );
          setStale(false);
          setLoading(false);
        }
        return;
      }

      if (cached && !cancelled) {
        const cachedIncomplete = Boolean(cached.incomplete);
        setSnapshots(cached.snapshots);
        setAnchor(cached.anchor ?? deriveFallbackAnchor(cached.snapshots));
        setTotalCount(cached.totalCount);
        setIncomplete(cachedIncomplete);
        setIncompleteReason(
          cachedIncomplete ? (cached.incompleteReason?.trim() || "incomplete Explorer history") : null
        );
      }

      try {
        const incrementalSeed =
          cached?.reactorBoxes && cached?.oraclePoints && cached.boxCount !== undefined
            ? {
                reactorBoxes: cached.reactorBoxes,
                oraclePoints: cached.oraclePoints.map(
                  (p): OraclePoint => ({ height: p.height, price: BigInt(p.price) })
                ),
                boxCount: cached.boxCount,
                lastGlobalIndex: cached.lastGlobalIndex ?? -1,
              }
            : undefined;

        const {
          reactorBoxes,
          oraclePoints,
          anchor,
          boxCount,
          lastGlobalIndex,
          incomplete: fetchIncomplete,
          incompleteReason: fetchIncompleteReason,
          partialError,
        } = await fetchDeploymentHistoryInputs(env.explorerApiUrl, deployment, fetch, incrementalSeed);

        const built = buildHistoricalSnapshots(
          reactorBoxes,
          oraclePoints,
          deployment,
          anchor.height,
          anchor.timestamp
        );
        const isIncomplete = built.incomplete || fetchIncomplete;
        const nextIncompleteReason = isIncomplete
          ? (combineIncompleteReasons(built.incompleteReason ?? built.decodeError, fetchIncompleteReason) ??
            "incomplete Explorer history")
          : null;

        if (!cancelled) {
          setSnapshots(built.snapshots);
          setAnchor(anchor);
          setTotalCount(built.snapshots.length);
          setIncomplete(isIncomplete);
          setIncompleteReason(nextIncompleteReason);
          setError(partialError ?? null);
          setStale(Boolean(partialError && (built.snapshots.length > 0 || (cached?.snapshots.length ?? 0) > 0)));
          setLoading(false);
        }

        if (
          typeof window !== "undefined" &&
          !cancelled &&
          !fetchIncomplete &&
          latestRequestIdByKey.get(cacheKey) === requestId
        ) {
          writeCache(cacheKey, {
            fetchedAt: Date.now(),
            snapshots: built.snapshots,
            anchor,
            totalCount: built.snapshots.length,
            incomplete: isIncomplete,
            incompleteReason: nextIncompleteReason,
            boxCount,
            lastGlobalIndex,
            reactorBoxes,
            oraclePoints: oraclePoints.map((p) => ({ height: p.height, price: p.price.toString() })),
          });
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to fetch reactor history");
          setStale(Boolean(cached && cached.snapshots.length > 0));
          setLoading(false);
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [deployment]);

  return { snapshots, anchor, loading, error, totalCount, incomplete, incompleteReason, stale };
}
