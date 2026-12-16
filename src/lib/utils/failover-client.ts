/**
 * @file failover-client.ts
 * @description GluonClient that reads the chain state from the first healthy node of a pool.
 * @module lib/utils
 */
import { GluonClient, GluonError, type ChainState, type GluonDeployment } from "@stability-nexus/gluon-ergo-sdk";
import { NODE_REQUEST_TIMEOUT_MS, type NodePool } from "./node-pool";

/** Time allowed for reading the whole state (several sequential requests) from one node. */
const ATTEMPT_TIMEOUT_MS = 15_000;
/** Ergo blocks take 2 minutes on average, so an older tip means that the node is probably stuck. */
const MAX_TIP_AGE_MS = 60 * 60 * 1000;
/** Nodes learn about (and index) new blocks at slightly different times. */
const HEIGHT_TOLERANCE = 2;

export interface FailoverGluonClientOptions {
  deployment: GluonDeployment;
  pool: NodePool;
  requestTimeoutMs?: number;
  attemptTimeoutMs?: number;
  now?: () => number;
}

interface NodeReading {
  url: string;
  chain: ChainState;
  tipTimestamp: number;
}

/**
 * The state is always read entirely from one node, because nodes have different mempools and mixing
 * their answers could combine boxes that never coexisted. Quotes and transaction building are
 * inherited unchanged: they are computed locally from the chain state.
 *
 * The inherited `node` property is the primary node, without failover.
 */
export class FailoverGluonClient extends GluonClient {
  private readonly pool: NodePool;
  private readonly clients: Map<string, GluonClient>;
  private readonly fetchWithTimeout: typeof fetch;
  private readonly attemptTimeoutMs: number;
  private readonly now: () => number;
  private lastHeight = 0;

  constructor({ deployment, pool, requestTimeoutMs = NODE_REQUEST_TIMEOUT_MS, attemptTimeoutMs = ATTEMPT_TIMEOUT_MS, now = Date.now }: FailoverGluonClientOptions) {
    // Replaces the SDK's own 25 s timeout signal, the only signal that it passes.
    const fetchWithTimeout = ((input: RequestInfo | URL, init?: RequestInit) =>
      globalThis.fetch(input, { ...init, signal: AbortSignal.timeout(requestTimeoutMs) })) as typeof fetch;

    super({ deployment, nodeUrl: pool.urls[0], fetch: fetchWithTimeout });
    this.pool = pool;
    this.fetchWithTimeout = fetchWithTimeout;
    this.attemptTimeoutMs = attemptTimeoutMs;
    this.now = now;
    this.clients = new Map(pool.urls.map((url) => [url, new GluonClient({ deployment, nodeUrl: url, fetch: fetchWithTimeout })]));
  }

  override async fetchChainState(): Promise<ChainState> {
    const errors: GluonError[] = [];
    const outdated: NodeReading[] = [];

    for (const url of this.pool.candidates()) {
      let reading: NodeReading;
      try {
        reading = await this.readNode(url);
      } catch (e) {
        // Other errors (BOX_AMBIGUOUS, ORACLE_STALE...) describe the protocol, not the node.
        if (!(e instanceof GluonError) || (e.code !== "NODE_ERROR" && e.code !== "BOX_NOT_FOUND")) throw e;
        this.pool.reportFailure(url);
        errors.push(e);
        continue;
      }

      if (!this.isOutdated(reading)) return this.accept(reading);

      // If another node is at the same height, the chain itself is slow (or the user's clock is
      // wrong) and the state is current. With a single node there is nothing to compare with.
      const peer = outdated.find((o) => Math.abs(o.chain.height - reading.chain.height) <= HEIGHT_TOLERANCE);
      if (peer || this.pool.urls.length === 1) {
        return this.accept(peer && peer.chain.height > reading.chain.height ? peer : reading);
      }

      outdated.push(reading);
      this.pool.reportFailure(url);
      errors.push(new GluonError("NODE_ERROR", `${url} is out of date (height ${reading.chain.height})`));
    }

    // A single node's error, or a box that no node can find, is reported as it is.
    if (errors.length === 1 || errors.every((e) => e.code === "BOX_NOT_FOUND")) throw errors[0];
    throw new GluonError("NODE_ERROR", `all ${errors.length} Ergo nodes failed: ${errors.map((e) => e.message.slice(0, 200)).join("; ")}`);
  }

  private accept({ url, chain }: NodeReading): ChainState {
    this.pool.reportSuccess(url);
    this.lastHeight = chain.height;
    return chain;
  }

  private isOutdated({ chain, tipTimestamp }: NodeReading): boolean {
    return this.now() - tipTimestamp > MAX_TIP_AGE_MS || chain.height < this.lastHeight - HEIGHT_TOLERANCE;
  }

  private async readNode(url: string): Promise<NodeReading> {
    const client = this.clients.get(url)!;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new GluonError("NODE_ERROR", `${url} took too long to answer`)), this.attemptTimeoutMs);
    });

    try {
      const [chain, headers] = await Promise.race([
        Promise.all([client.fetchChainState(), client.node.lastHeaders(1), this.assertIndexed(url)]),
        deadline,
      ]);
      const tipTimestamp = headers[0]?.timestamp;
      if (typeof tipTimestamp !== "number") throw new GluonError("NODE_ERROR", `${url} returned no block headers`);
      return { url, chain, tipTimestamp };
    } finally {
      clearTimeout(timer);
    }
  }

  /** A node can be synced while its blockchain index, which serves the boxes, lags behind. */
  private async assertIndexed(url: string): Promise<void> {
    let indexedHeight: unknown;
    let fullHeight: unknown;
    try {
      const response = await this.fetchWithTimeout(new URL("/blockchain/indexedHeight", url));
      if (!response.ok) throw new Error(`status ${response.status}`);
      ({ indexedHeight, fullHeight } = (await response.json()) as { indexedHeight: unknown; fullHeight: unknown });
    } catch (e) {
      throw new GluonError("NODE_ERROR", `GET ${url}/blockchain/indexedHeight failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (typeof indexedHeight !== "number" || typeof fullHeight !== "number" || fullHeight - indexedHeight > HEIGHT_TOLERANCE) {
      throw new GluonError("NODE_ERROR", `${url} has an incomplete blockchain index (${indexedHeight} of ${fullHeight})`);
    }
  }
}
