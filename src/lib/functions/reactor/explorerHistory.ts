/**
 * @file explorerHistory.ts
 * @description Shared Ergo Explorer v1 box and oracle history fetcher parameterized by deployment.
 * @module lib/functions/reactor
 */

import type { GluonDeployment } from "@stability-nexus/gluon-ergo-sdk";
import {
  decodeExplorerOraclePoint,
  getExplorerBoxHeight,
  type ExplorerBox,
  type OraclePoint,
} from "./historyReconstruction";

const PAGE_SIZE = 100;
const ORACLE_EPOCH_BLOCKS = 36;
const REORG_SAFETY_OVERLAP = 3;

interface ExplorerBoxesResponse {
  items?: ExplorerBox[];
  total?: number;
}

interface ExplorerHeadersResponse {
  items?: Array<{ height?: number; timestamp?: number }>;
}

/**
 * Parses Ergo Explorer JSON losslessly by quoting integer `value` and `amount` fields
 * before JSON.parse so amounts > 2^53 (Number.MAX_SAFE_INTEGER) do not lose precision.
 */
export function parseExplorerJson<T>(rawText: string): T {
  const quoted = rawText.replace(
    /"(value|amount)"\s*:\s*(-?\d+)(?=[,\s}\]])/g,
    '"$1":"$2"'
  );
  return JSON.parse(quoted) as T;
}

/**
 * Fetches all boxes holding `tokenId` from Ergo Explorer v1 in ascending order.
 */
export async function fetchAllBoxesByToken(
  explorerApiUrl: string,
  tokenId: string,
  fetchFn: typeof fetch = fetch,
  startOffset: number = 0
): Promise<ExplorerBox[]> {
  const base = explorerApiUrl.replace(/\/+$/, "");
  const all: ExplorerBox[] = [];
  let offset = startOffset;

  while (true) {
    const url = `${base}/boxes/byTokenId/${tokenId}?limit=${PAGE_SIZE}&offset=${offset}&sortDirection=asc`;
    const res = await fetchFn(url);
    if (!res.ok) {
      throw new Error(`Explorer boxes fetch failed: ${res.status} at offset ${offset}`);
    }
    const data = parseExplorerJson<ExplorerBoxesResponse>(await res.text());
    const items = data.items ?? [];
    all.push(...items);
    if (items.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return all;
}

/**
 * Fetches all oracle-pool boxes with settlementHeight >= minHeight,
 * paging from newest to oldest until minHeight is passed.
 */
export async function fetchOraclePointsSince(
  explorerApiUrl: string,
  oraclePoolNft: string,
  minHeight: number,
  fetchFn: typeof fetch = fetch
): Promise<OraclePoint[]> {
  const base = explorerApiUrl.replace(/\/+$/, "");
  const byHeight = new Map<number, OraclePoint>();
  let offset = 0;

  try {
    while (true) {
      const url = `${base}/boxes/byTokenId/${oraclePoolNft}?limit=${PAGE_SIZE}&offset=${offset}&sortDirection=desc`;
      const res = await fetchFn(url);
      if (!res.ok) break;

      const data = parseExplorerJson<ExplorerBoxesResponse>(await res.text());
      const items = data.items ?? [];
      if (items.length === 0) break;

      let passedMinHeight = false;
      for (const box of items) {
        const h = getExplorerBoxHeight(box);
        if (h < minHeight) {
          passedMinHeight = true;
          continue;
        }
        const pt = decodeExplorerOraclePoint(box);
        if (pt && !byHeight.has(pt.height)) {
          byHeight.set(pt.height, pt);
        }
      }

      if (passedMinHeight || items.length < PAGE_SIZE) break;
      offset += PAGE_SIZE;
    }

    return Array.from(byHeight.values()).sort((a, b) => a.height - b.height);
  } catch {
    return Array.from(byHeight.values()).sort((a, b) => a.height - b.height);
  }
}

/**
 * Fetches latest chain tip height and timestamp from Explorer headers.
 */
export async function fetchLatestBlockHeader(
  explorerApiUrl: string,
  fetchFn: typeof fetch = fetch
): Promise<{ height: number; timestamp: number }> {
  const base = explorerApiUrl.replace(/\/+$/, "");
  const res = await fetchFn(`${base}/blocks/headers?limit=1`);
  if (!res.ok) {
    throw new Error(`Explorer headers fetch failed: ${res.status}`);
  }
  const data = (await res.json()) as ExplorerHeadersResponse;
  const tip = data.items?.[0];
  return {
    height: tip?.height ?? 0,
    timestamp: tip?.timestamp ?? Date.now(),
  };
}

export interface CachedExplorerHistory {
  reactorBoxes: ExplorerBox[];
  oraclePoints: OraclePoint[];
  boxCount: number;
  lastGlobalIndex: number;
}

function mergeReactorBoxes(
  existing: readonly ExplorerBox[],
  incoming: readonly ExplorerBox[],
  lastGlobalIndex: number
): ExplorerBox[] {
  if (incoming.length === 0) return [...existing];
  const seen = new Set(existing.map((b) => b.boxId));
  const merged = [...existing];
  for (const box of incoming) {
    if (seen.has(box.boxId)) continue;
    if (box.globalIndex !== undefined && box.globalIndex <= lastGlobalIndex) continue;
    seen.add(box.boxId);
    merged.push(box);
  }
  return merged;
}

function mergeOraclePoints(
  existing: readonly OraclePoint[],
  incoming: readonly OraclePoint[]
): OraclePoint[] {
  const byHeight = new Map<number, OraclePoint>();
  for (const pt of existing) byHeight.set(pt.height, pt);
  for (const pt of incoming) byHeight.set(pt.height, pt);
  return Array.from(byHeight.values()).sort((a, b) => a.height - b.height);
}

export function computeLastGlobalIndex(boxes: readonly ExplorerBox[]): number {
  let maxIdx = -1;
  for (const b of boxes) {
    if (b.globalIndex !== undefined && b.globalIndex > maxIdx) {
      maxIdx = b.globalIndex;
    }
  }
  return maxIdx;
}

/**
 * Fetches reactor boxes, oracle points, and latest header in parallel for a v3 deployment.
 * When `cached` is provided, fetches only new reactor boxes after `cached.boxCount` / `lastGlobalIndex`
 * and new oracle points since the last cached oracle height.
 */
export async function fetchDeploymentHistoryInputs(
  explorerApiUrl: string,
  deployment: GluonDeployment,
  fetchFn: typeof fetch = fetch,
  cached?: CachedExplorerHistory
): Promise<{
  reactorBoxes: ExplorerBox[];
  oraclePoints: OraclePoint[];
  latestHeight: number;
  latestTimestamp: number;
  boxCount: number;
  lastGlobalIndex: number;
}> {
  const hasCache = Boolean(cached && cached.boxCount > 0);
  const overlapStart = hasCache && cached ? Math.max(0, cached.boxCount - REORG_SAFETY_OVERLAP) : 0;
  const overlapPrefix = hasCache && cached ? cached.reactorBoxes.slice(0, overlapStart) : [];
  const prefixLastGlobalIndex = computeLastGlobalIndex(overlapPrefix);

  const [newReactorBoxes, header] = await Promise.all([
    fetchAllBoxesByToken(explorerApiUrl, deployment.tokens.nft.id, fetchFn, overlapStart),
    fetchLatestBlockHeader(explorerApiUrl, fetchFn),
  ]);

  const reactorBoxes = hasCache
    ? mergeReactorBoxes(overlapPrefix, newReactorBoxes, prefixLastGlobalIndex)
    : newReactorBoxes;

  const minOracleHeight =
    cached && cached.oraclePoints.length > 0
      ? Math.max(0, cached.oraclePoints[cached.oraclePoints.length - 1].height - ORACLE_EPOCH_BLOCKS)
      : Math.max(
          0,
          (reactorBoxes.length > 0
            ? Math.min(...reactorBoxes.map((b) => getExplorerBoxHeight(b)))
            : header.height) - ORACLE_EPOCH_BLOCKS
        );

  const newOraclePoints = await fetchOraclePointsSince(
    explorerApiUrl,
    deployment.oraclePoolNft,
    minOracleHeight,
    fetchFn
  );

  const oraclePoints =
    cached && cached.oraclePoints.length > 0
      ? mergeOraclePoints(cached.oraclePoints, newOraclePoints)
      : newOraclePoints;

  return {
    reactorBoxes,
    oraclePoints,
    latestHeight: header.height,
    latestTimestamp: header.timestamp,
    boxCount: reactorBoxes.length,
    lastGlobalIndex: computeLastGlobalIndex(reactorBoxes),
  };
}
