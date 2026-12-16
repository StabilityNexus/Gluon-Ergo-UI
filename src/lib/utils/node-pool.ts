/**
 * @file node-pool.ts
 * @description Ordered list of Ergo nodes that remembers which ones failed recently.
 * @module lib/utils
 */
import { env } from "@/config/env";

/** How long a failed node is tried last before it regains its place in the configured order. */
export const NODE_COOLDOWN_MS = 5 * 60 * 1000;

/** Timeout for a single node request. */
export const NODE_REQUEST_TIMEOUT_MS = 8_000;

export interface NodePoolOptions {
  cooldownMs?: number;
  now?: () => number;
}

export class NodePool {
  readonly urls: readonly string[];
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly failedAt = new Map<string, number>();

  constructor(urls: readonly string[], options: NodePoolOptions = {}) {
    if (urls.length === 0) throw new Error("NodePool needs at least one node URL.");
    this.urls = [...urls];
    this.cooldownMs = options.cooldownMs ?? NODE_COOLDOWN_MS;
    this.now = options.now ?? Date.now;
  }

  /** Every node in the order to try them: configured order, with recently failed nodes last. */
  candidates(): string[] {
    return [...this.urls.filter((u) => !this.isCoolingDown(u)), ...this.urls.filter((u) => this.isCoolingDown(u))];
  }

  /** Starts the node's cooldown. Failing again during the cooldown does not extend it. */
  reportFailure(url: string): void {
    if (!this.isCoolingDown(url)) this.failedAt.set(url, this.now());
  }

  reportSuccess(url: string): void {
    this.failedAt.delete(url);
  }

  private isCoolingDown(url: string): boolean {
    const failedAt = this.failedAt.get(url);
    return failedAt !== undefined && this.now() - failedAt < this.cooldownMs;
  }
}

let sharedPool: NodePool | undefined;

/** The pool of configured nodes, shared so that all callers learn from each other's failures. */
export function getNodePool(): NodePool {
  sharedPool ??= new NodePool(env.nodeUrls);
  return sharedPool;
}
