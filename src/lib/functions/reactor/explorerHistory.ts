/**
 * @file explorerHistory.ts
 * @description Shared Ergo Explorer v1 box and oracle history fetcher parameterized by deployment.
 * @module lib/functions/reactor
 */

import { math, type GluonDeployment } from "@stability-nexus/gluon-ergo-sdk";
import {
  decodeExplorerOraclePoint,
  getExplorerBoxHeight,
  heightToTimestamp,
  orderAndCheckContinuity,
  selectReactorBoxes,
  sortExplorerBoxes,
  type ExplorerBox,
  type HeaderAnchor,
  type OraclePoint,
} from "./historyReconstruction";

export { heightToTimestamp, type HeaderAnchor };

const PAGE_SIZE = 100;
/** SDK's oracle-staleness window (MAX_ORACLE_AGE = 35 blocks) plus one block buffer. */
const ORACLE_LOOKBACK_BLOCKS = math.MAX_ORACLE_AGE + 1;
const REORG_SAFETY_OVERLAP = 3;
const DEFAULT_MAX_TRIES = 4;
const DEFAULT_BASE_DELAY_MS = 200;

export interface RetryOptions {
  maxTries?: number;
  baseDelayMs?: number;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fetches a URL with exponential backoff on HTTP 429, 5xx, or network errors.
 */
export async function fetchWithRetry(
  url: string,
  fetchFn: typeof fetch = fetch,
  { maxTries = DEFAULT_MAX_TRIES, baseDelayMs = DEFAULT_BASE_DELAY_MS }: RetryOptions = {}
): Promise<Response> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < maxTries; attempt++) {
    let res: Response;
    try {
      res = await fetchFn(url);
    } catch (err: unknown) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt === maxTries - 1) {
        throw lastError;
      }
      await sleep(baseDelayMs * Math.pow(2, attempt));
      continue;
    }

    if (res.ok) return res;

    const retryable = res.status === 429 || res.status >= 500;
    lastError = new Error(`Explorer HTTP ${res.status}`);
    if (!retryable || attempt === maxTries - 1) {
      throw lastError;
    }

    await sleep(baseDelayMs * Math.pow(2, attempt));
  }

  throw lastError ?? new Error("Explorer fetch failed");
}

interface ExplorerBoxesResponse {
  items?: ExplorerBox[];
  total?: number;
}

interface ExplorerHeadersResponse {
  items?: Array<{ height?: number; timestamp?: number }>;
}

const BIGINT_JSON_KEYS = new Set(["value", "amount"]);

/**
 * Parses Ergo Explorer JSON losslessly by quoting integer `value` and `amount` fields
 * (which can exceed 2^53 in nanoERG / token base units) before JSON.parse.
 * Uses a string-aware scanner so `"amount": 123` inside string values and decimal/exponent
 * numbers are never modified.
 */
export function parseExplorerJson<T>(rawText: string): T {
  let out = "";
  let i = 0;
  const n = rawText.length;

  while (i < n) {
    const ch = rawText[i];
    if (ch !== '"') {
      out += ch;
      i++;
      continue;
    }

    // Read complete JSON string literal (handling escapes)
    const strStart = i;
    i++;
    let escaped = false;
    while (i < n) {
      const c = rawText[i];
      if (escaped) {
        escaped = false;
      } else if (c === "\\") {
        escaped = true;
      } else if (c === '"') {
        i++;
        break;
      }
      i++;
    }
    const strToken = rawText.slice(strStart, i);
    out += strToken;

    let keyName: string;
    try {
      keyName = JSON.parse(strToken) as string;
    } catch {
      continue;
    }
    if (!BIGINT_JSON_KEYS.has(keyName)) continue;

    // Look ahead for ':' after optional whitespace
    let j = i;
    while (j < n && /\s/.test(rawText[j])) j++;
    if (rawText[j] !== ":") continue;
    j++;
    while (j < n && /\s/.test(rawText[j])) j++;

    // Match integer literal only (not followed by '.', 'e', or 'E')
    const numMatch = rawText.slice(j).match(/^-?\d+(?![.eE\d])/);
    if (!numMatch) continue;

    out += rawText.slice(i, j) + `"${numMatch[0]}"`;
    i = j + numMatch[0].length;
  }

  return JSON.parse(out) as T;
}

/**
 * Fetches all boxes holding `tokenId` from Ergo Explorer v1 in ascending order.
 * If pagination fails after at least one page was fetched, returns the partial boxes
 * with `incomplete: true` and `error` rather than discarding already-fetched pages.
 */
export async function fetchAllBoxesByTokenPaginated(
  explorerApiUrl: string,
  tokenId: string,
  fetchFn: typeof fetch = fetch,
  startOffset: number = 0,
  retryOpts?: RetryOptions
): Promise<{ boxes: ExplorerBox[]; incomplete: boolean; error?: string }> {
  const base = explorerApiUrl.replace(/\/+$/, "");
  const all: ExplorerBox[] = [];
  let offset = startOffset;

  while (true) {
    const url = `${base}/boxes/byTokenId/${tokenId}?limit=${PAGE_SIZE}&offset=${offset}&sortDirection=asc`;
    try {
      const res = await fetchWithRetry(url, fetchFn, retryOpts);
      const data = parseExplorerJson<ExplorerBoxesResponse>(await res.text());
      const items = data.items ?? [];
      all.push(...items);
      if (items.length < PAGE_SIZE) {
        return { boxes: all, incomplete: false };
      }
      offset += PAGE_SIZE;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : `Explorer boxes fetch failed at offset ${offset}`;
      if (all.length > 0) {
        return { boxes: all, incomplete: true, error: message };
      }
      throw new Error(message);
    }
  }
}

/**
 * Fetches all boxes holding `tokenId` from Ergo Explorer v1 in ascending order.
 */
export async function fetchAllBoxesByToken(
  explorerApiUrl: string,
  tokenId: string,
  fetchFn: typeof fetch = fetch,
  startOffset: number = 0,
  retryOpts?: RetryOptions
): Promise<ExplorerBox[]> {
  const result = await fetchAllBoxesByTokenPaginated(
    explorerApiUrl,
    tokenId,
    fetchFn,
    startOffset,
    retryOpts
  );
  return result.boxes;
}

const ORACLE_FETCH_CONCURRENCY = 4;

interface DecodedOraclePage {
  items: ExplorerBox[];
  total?: number;
  oldestHeight: number;
  newestHeight: number;
}

function collectOraclePagePoints(
  items: readonly ExplorerBox[],
  minHeight: number,
  byHeight: Map<number, OraclePoint>
): { passedMinHeight: boolean; oldestHeight: number; newestHeight: number } {
  let passedMinHeight = false;
  let oldestHeight = Infinity;
  let newestHeight = -Infinity;

  for (const box of items) {
    const h = getExplorerBoxHeight(box);
    if (h < oldestHeight) oldestHeight = h;
    if (h > newestHeight) newestHeight = h;
    if (h < minHeight) {
      passedMinHeight = true;
      continue;
    }
    const pt = decodeExplorerOraclePoint(box);
    if (pt && !byHeight.has(pt.height)) {
      byHeight.set(pt.height, pt);
    }
  }

  return { passedMinHeight, oldestHeight, newestHeight };
}

/**
 * Fetches all oracle-pool boxes with settlementHeight >= minHeight,
 * paging from newest to oldest until minHeight is passed.
 *
 * Ergo Explorer's `/boxes/byTokenId/{id}` endpoint ignores `sortDirection=desc`
 * and always returns boxes in ascending order (oldest first). When `total > PAGE_SIZE`
 * and items arrive ascending, this jumps to the tail (`total - PAGE_SIZE`) and pages
 * backwards so recent oracle prices are retrieved without scanning historical genesis pages.
 */
export async function fetchOraclePointsSince(
  explorerApiUrl: string,
  oraclePoolNft: string,
  minHeight: number,
  fetchFn: typeof fetch = fetch,
  retryOpts?: RetryOptions
): Promise<{ points: OraclePoint[]; complete: boolean; error?: string }> {
  const base = explorerApiUrl.replace(/\/+$/, "");
  const byHeight = new Map<number, OraclePoint>();

  async function fetchOraclePage(offset: number, limit: number = PAGE_SIZE): Promise<DecodedOraclePage> {
    const url = `${base}/boxes/byTokenId/${oraclePoolNft}?limit=${limit}&offset=${offset}&sortDirection=desc`;
    const res = await fetchWithRetry(url, fetchFn, retryOpts);
    const data = parseExplorerJson<ExplorerBoxesResponse>(await res.text());
    const items = data.items ?? [];
    let oldestHeight = Infinity;
    let newestHeight = -Infinity;
    for (const box of items) {
      const h = getExplorerBoxHeight(box);
      if (h < oldestHeight) oldestHeight = h;
      if (h > newestHeight) newestHeight = h;
    }
    return { items, total: data.total, oldestHeight, newestHeight };
  }

  try {
    const first = await fetchOraclePage(0, PAGE_SIZE);
    if (first.items.length === 0) {
      return { points: [], complete: true };
    }

    const firstScan = collectOraclePagePoints(first.items, minHeight, byHeight);
    const isDescending =
      first.items.length >= 2 &&
      getExplorerBoxHeight(first.items[0]) > getExplorerBoxHeight(first.items[first.items.length - 1]);

    if (typeof first.total === "number" && first.total > PAGE_SIZE && !isDescending) {
      // Ascending Explorer response with known total: walk backwards from the tail down to offset PAGE_SIZE
      // (since offsets 0..PAGE_SIZE-1 were already scanned in `first`).
      let cursorEnd = first.total;
      let done = false;

      while (!done && cursorEnd > PAGE_SIZE) {
        const batchRanges: Array<{ offset: number; limit: number }> = [];
        for (let b = 0; b < ORACLE_FETCH_CONCURRENCY && cursorEnd > PAGE_SIZE; b++) {
          const nextOffset = Math.max(PAGE_SIZE, cursorEnd - PAGE_SIZE);
          const limit = cursorEnd - nextOffset;
          batchRanges.push({ offset: nextOffset, limit });
          cursorEnd = nextOffset;
        }

        const pages = await Promise.all(batchRanges.map((r) => fetchOraclePage(r.offset, r.limit)));
        for (const page of pages) {
          if (page.items.length === 0) {
            done = true;
            continue;
          }
          collectOraclePagePoints(page.items, minHeight, byHeight);
          if (page.oldestHeight < minHeight) {
            done = true;
          }
        }
      }
    } else if (isDescending || typeof first.total !== "number") {
      // Descending API or mock without `total`: page forward from offset 0 as before.
      let passedMinHeight = firstScan.passedMinHeight;
      let offset = PAGE_SIZE;

      while (!passedMinHeight && first.items.length === PAGE_SIZE) {
        const page = await fetchOraclePage(offset, PAGE_SIZE);
        if (page.items.length === 0) break;
        const scan = collectOraclePagePoints(page.items, minHeight, byHeight);
        passedMinHeight = scan.passedMinHeight;
        if (passedMinHeight || page.items.length < PAGE_SIZE) break;
        offset += PAGE_SIZE;
      }
    }

    return {
      points: Array.from(byHeight.values()).sort((a, b) => a.height - b.height),
      complete: true,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Explorer oracle fetch failed";
    return {
      points: Array.from(byHeight.values()).sort((a, b) => a.height - b.height),
      complete: false,
      error: message,
    };
  }
}

/**
 * Fetches latest chain tip height and timestamp from Explorer headers.
 */
export async function fetchLatestBlockHeader(
  explorerApiUrl: string,
  fetchFn: typeof fetch = fetch,
  retryOpts?: RetryOptions
): Promise<{ height: number; timestamp: number }> {
  const base = explorerApiUrl.replace(/\/+$/, "");
  const res = await fetchWithRetry(`${base}/blocks/headers?limit=1`, fetchFn, retryOpts);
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
  incoming: readonly OraclePoint[],
  coveredMinHeight: number
): OraclePoint[] {
  const preserved = existing.filter((pt) => pt.height < coveredMinHeight);
  const byHeight = new Map<number, OraclePoint>();
  for (const pt of preserved) byHeight.set(pt.height, pt);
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

export interface DeploymentHistoryInputs {
  reactorBoxes: ExplorerBox[];
  oraclePoints: OraclePoint[];
  anchor: HeaderAnchor;
  latestHeight: number;
  latestTimestamp: number;
  boxCount: number;
  lastGlobalIndex: number;
  incomplete: boolean;
  incompleteReason?: string;
  partialError?: string;
}

const inFlightByFetch = new WeakMap<typeof fetch, Map<string, Promise<DeploymentHistoryInputs>>>();

/**
 * Fetches reactor boxes, oracle points, and latest header in parallel for a v3 deployment.
 * Deduplicates concurrent in-flight fetches per `${explorerApiUrl}|${deployment.name}` so
 * multiple mounted dashboard hooks share one Explorer backfill.
 */
export async function fetchDeploymentHistoryInputs(
  explorerApiUrl: string,
  deployment: GluonDeployment,
  fetchFn: typeof fetch = fetch,
  cached?: CachedExplorerHistory,
  retryOpts?: RetryOptions
): Promise<DeploymentHistoryInputs> {
  let byKey = inFlightByFetch.get(fetchFn);
  if (!byKey) {
    byKey = new Map();
    inFlightByFetch.set(fetchFn, byKey);
  }

  const key = `${explorerApiUrl}|${deployment.name}`;
  const existing = byKey.get(key);
  if (existing) {
    return existing;
  }

  const promise = runFetchDeploymentHistoryInputs(
    explorerApiUrl,
    deployment,
    fetchFn,
    cached,
    retryOpts
  ).finally(() => {
    byKey.delete(key);
  });
  byKey.set(key, promise);
  return promise;
}

async function runFetchDeploymentHistoryInputs(
  explorerApiUrl: string,
  deployment: GluonDeployment,
  fetchFn: typeof fetch = fetch,
  cached?: CachedExplorerHistory,
  retryOpts?: RetryOptions
): Promise<DeploymentHistoryInputs> {
  const hasCache = Boolean(cached && cached.boxCount > 0);
  const overlapStart = hasCache && cached ? Math.max(0, cached.boxCount - REORG_SAFETY_OVERLAP) : 0;
  const overlapPrefix = hasCache && cached ? cached.reactorBoxes.slice(0, overlapStart) : [];
  const prefixLastGlobalIndex = computeLastGlobalIndex(overlapPrefix);

  const [boxFetch, header] = await Promise.all([
    fetchAllBoxesByTokenPaginated(
      explorerApiUrl,
      deployment.tokens.nft.id,
      fetchFn,
      overlapStart,
      retryOpts
    ),
    fetchLatestBlockHeader(explorerApiUrl, fetchFn, retryOpts),
  ]);

  let activeBoxFetch = boxFetch;
  let reactorBoxes = hasCache
    ? mergeReactorBoxes(overlapPrefix, activeBoxFetch.boxes, prefixLastGlobalIndex)
    : activeBoxFetch.boxes;

  if (
    hasCache &&
    overlapStart > 0 &&
    orderAndCheckContinuity(selectReactorBoxes(sortExplorerBoxes(reactorBoxes), deployment)).incomplete
  ) {
    activeBoxFetch = await fetchAllBoxesByTokenPaginated(
      explorerApiUrl,
      deployment.tokens.nft.id,
      fetchFn,
      0,
      retryOpts
    );
    reactorBoxes = activeBoxFetch.boxes;
  }

  const keptReactorBoxes = selectReactorBoxes(sortExplorerBoxes(reactorBoxes), deployment);
  const minOracleHeight =
    cached && cached.oraclePoints.length > 0
      ? Math.max(0, cached.oraclePoints[cached.oraclePoints.length - 1].height - ORACLE_LOOKBACK_BLOCKS)
      : Math.max(
          0,
          (keptReactorBoxes.length > 0
            ? Math.min(...keptReactorBoxes.map((b) => getExplorerBoxHeight(b)))
            : header.height) - ORACLE_LOOKBACK_BLOCKS
        );

  const oracleFetch = await fetchOraclePointsSince(
    explorerApiUrl,
    deployment.oraclePoolNft,
    minOracleHeight,
    fetchFn,
    retryOpts
  );

  const oraclePoints =
    cached && cached.oraclePoints.length > 0
      ? oracleFetch.complete
        ? mergeOraclePoints(cached.oraclePoints, oracleFetch.points, minOracleHeight)
        : [...cached.oraclePoints]
      : oracleFetch.points;

  const anchor: HeaderAnchor = {
    height: header.height,
    timestamp: header.timestamp,
  };

  const fetchIncomplete = activeBoxFetch.incomplete || !oracleFetch.complete;
  const incompleteReasons: string[] = [];
  if (activeBoxFetch.incomplete) {
    incompleteReasons.push(
      activeBoxFetch.error ? `Explorer pages failed (${activeBoxFetch.error})` : "Explorer pages failed"
    );
  }
  if (!oracleFetch.complete) {
    incompleteReasons.push(
      oracleFetch.error ? `oracle prices incomplete (${oracleFetch.error})` : "oracle prices incomplete"
    );
  }

  return {
    reactorBoxes,
    oraclePoints,
    anchor,
    latestHeight: anchor.height,
    latestTimestamp: anchor.timestamp,
    boxCount: reactorBoxes.length,
    lastGlobalIndex: computeLastGlobalIndex(reactorBoxes),
    incomplete: fetchIncomplete,
    incompleteReason: fetchIncomplete ? incompleteReasons.join("; ") : undefined,
    partialError: activeBoxFetch.error ?? oracleFetch.error,
  };
}
