/**
 * @file explorerHistory.ts
 * @description Shared Ergo Explorer v1 box and oracle history fetcher parameterized by deployment.
 * @module lib/functions/reactor
 */

import type { GluonDeployment } from "@stability-nexus/gluon-ergo-sdk";
import {
  decodeExplorerOraclePoint,
  type ExplorerBox,
  type OraclePoint,
} from "./historyReconstruction";

const PAGE_SIZE = 100;
const MAX_BOXES = 10_000;

interface ExplorerBoxesResponse {
  items?: ExplorerBox[];
  total?: number;
}

interface ExplorerHeadersResponse {
  items?: Array<{ height?: number; timestamp?: number }>;
}

/**
 * Fetches all boxes holding `tokenId` from Ergo Explorer v1 in ascending order.
 */
export async function fetchAllBoxesByToken(
  explorerApiUrl: string,
  tokenId: string,
  fetchFn: typeof fetch = fetch
): Promise<ExplorerBox[]> {
  const base = explorerApiUrl.replace(/\/+$/, "");
  const all: ExplorerBox[] = [];
  let offset = 0;

  while (offset < MAX_BOXES) {
    const url = `${base}/boxes/byTokenId/${tokenId}?limit=${PAGE_SIZE}&offset=${offset}&sortDirection=asc`;
    const res = await fetchFn(url);
    if (!res.ok) {
      throw new Error(`Explorer boxes fetch failed: ${res.status} at offset ${offset}`);
    }
    const data = (await res.json()) as ExplorerBoxesResponse;
    const items = data.items ?? [];
    all.push(...items);
    if (items.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return all;
}

/**
 * Fetches spanning oracle price points across the oracle pool NFT's history.
 */
export async function fetchSpanningOraclePoints(
  explorerApiUrl: string,
  oraclePoolNft: string,
  fetchFn: typeof fetch = fetch
): Promise<OraclePoint[]> {
  const base = explorerApiUrl.replace(/\/+$/, "");
  try {
    const initRes = await fetchFn(`${base}/boxes/byTokenId/${oraclePoolNft}?limit=1`);
    if (!initRes.ok) return [];
    const initData = (await initRes.json()) as ExplorerBoxesResponse;
    const total = initData.total ?? 0;
    if (total === 0) return [];

    const sampleCount = Math.min(35, Math.ceil(total / PAGE_SIZE));
    const step = total <= PAGE_SIZE ? 0 : Math.floor((total - PAGE_SIZE) / Math.max(1, sampleCount - 1));
    const offsets: number[] = [];
    for (let i = 0; i < sampleCount; i++) {
      offsets.push(i * step);
    }

    const pages = await Promise.all(
      offsets.map(async (offset) => {
        try {
          const res = await fetchFn(
            `${base}/boxes/byTokenId/${oraclePoolNft}?limit=${PAGE_SIZE}&offset=${offset}`
          );
          if (!res.ok) return [] as ExplorerBox[];
          const data = (await res.json()) as ExplorerBoxesResponse;
          return data.items ?? [];
        } catch {
          return [] as ExplorerBox[];
        }
      })
    );

    const byHeight = new Map<number, OraclePoint>();
    for (const page of pages) {
      for (const box of page) {
        const pt = decodeExplorerOraclePoint(box);
        if (pt && !byHeight.has(pt.height)) {
          byHeight.set(pt.height, pt);
        }
      }
    }

    return Array.from(byHeight.values()).sort((a, b) => a.height - b.height);
  } catch {
    return [];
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

/**
 * Fetches reactor boxes, oracle points, and latest header in parallel for a v3 deployment.
 */
export async function fetchDeploymentHistoryInputs(
  explorerApiUrl: string,
  deployment: GluonDeployment,
  fetchFn: typeof fetch = fetch
): Promise<{
  reactorBoxes: ExplorerBox[];
  oraclePoints: OraclePoint[];
  latestHeight: number;
  latestTimestamp: number;
}> {
  const [reactorBoxes, header, oraclePoints] = await Promise.all([
    fetchAllBoxesByToken(explorerApiUrl, deployment.tokens.nft.id, fetchFn),
    fetchLatestBlockHeader(explorerApiUrl, fetchFn),
    fetchSpanningOraclePoints(explorerApiUrl, deployment.oraclePoolNft, fetchFn),
  ]);

  return {
    reactorBoxes,
    oraclePoints,
    latestHeight: header.height,
    latestTimestamp: header.timestamp,
  };
}
