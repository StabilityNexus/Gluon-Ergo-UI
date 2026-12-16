/**
 * @file nodeFailover.test.ts
 * @description Tests of node failover: NodePool, FailoverGluonClient (with the real SDK over a fake network) and NodeService.
 * @module test
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { GluonClient, GluonError } from "@stability-nexus/gluon-ergo-sdk";
import { FailoverGluonClient } from "@/lib/utils/failover-client";
import { NodePool } from "@/lib/utils/node-pool";
import { NodeService } from "@/lib/utils/node-service";
import { TransactionListener } from "@/lib/utils/transaction-listener";
import { createFakeChainState } from "./fakeClient";
import { syntheticGoldDeployment } from "./setup";

const A = "https://a.example";
const B = "https://b.example";
const C = "https://c.example";
const MINUTE = 60_000;
const COOLDOWN = 5 * MINUTE;

describe("NodePool", () => {
  it("tries failed nodes last until their cooldown ends", () => {
    let now = 0;
    const pool = new NodePool([A, B, C], { cooldownMs: COOLDOWN, now: () => now });
    expect(pool.candidates()).toEqual([A, B, C]);
    pool.reportFailure(A);
    expect(pool.candidates()).toEqual([B, C, A]);
    now = COOLDOWN - 1;
    pool.reportFailure(A); // does not extend the cooldown
    expect(pool.candidates()).toEqual([B, C, A]);
    now = COOLDOWN;
    expect(pool.candidates()).toEqual([A, B, C]);
  });

  it("restores a node at once when it succeeds, and needs at least one node", () => {
    const pool = new NodePool([A, B]);
    pool.reportFailure(A);
    pool.reportSuccess(A);
    expect(pool.candidates()).toEqual([A, B]);
    expect(() => new NodePool([])).toThrow();
  });
});

interface FakeNode {
  mode?: "ok" | "502" | "network" | "hang" | "no-index";
  height?: number;
  indexedHeight?: number;
  tipAgeMs?: number;
  /** Error thrown by the SDK's state fetch from this node. */
  error?: GluonError;
}

describe("FailoverGluonClient", () => {
  const originalFetch = globalThis.fetch;
  let nodes: Record<string, FakeNode>;
  let now: number;
  let attempts: string[];
  let stateSpy: ReturnType<typeof spyOn<GluonClient, "fetchChainState">>;

  beforeEach(() => {
    now = 1_800_000_000_000;
    attempts = [];
    nodes = { [A]: {}, [B]: {}, [C]: {} };

    // The reactor boxes are stubbed, but /info goes through the SDK's real transport and errors.
    stateSpy = spyOn(GluonClient.prototype, "fetchChainState").mockImplementation(async function (this: GluonClient) {
      attempts.push(this.node.url);
      const height = await this.node.height();
      const { error } = nodes[this.node.url];
      if (error) throw error;
      return createFakeChainState({ height });
    });

    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { origin, pathname } = new URL(String(input));
        const node = nodes[origin];
        const height = node.height ?? 1000;
        if (node.mode === "network") throw new TypeError("Failed to fetch");
        if (node.mode === "502") return new Response("<html>bad gateway</html>", { status: 502 });
        if (node.mode === "hang") {
          return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
        }
        if (pathname === "/info") return Response.json({ fullHeight: height });
        if (pathname.startsWith("/blocks/lastHeaders/")) return Response.json([{ height, timestamp: now - (node.tipAgeMs ?? MINUTE) }]);
        if (pathname === "/blockchain/indexedHeight") {
          if (node.mode === "no-index") return Response.json({ error: 500 }, { status: 500 });
          return Response.json({ indexedHeight: node.indexedHeight ?? height, fullHeight: height });
        }
        throw new Error(`unexpected request ${pathname}`);
      },
      { preconnect: originalFetch.preconnect }
    );
  });

  afterEach(() => {
    stateSpy.mockRestore();
    globalThis.fetch = originalFetch;
  });

  const createClient = (urls = [A, B, C], timeouts = {}) =>
    new FailoverGluonClient({ deployment: syntheticGoldDeployment, pool: new NodePool(urls, { cooldownMs: COOLDOWN, now: () => now }), now: () => now, ...timeouts });

  const rejection = async (promise: Promise<unknown>): Promise<GluonError> => {
    try {
      await promise;
    } catch (e) {
      return e as GluonError;
    }
    throw new Error("expected a rejection");
  };

  it("uses only the primary while it is healthy", async () => {
    await createClient().fetchChainState();
    expect(attempts).toEqual([A]);
  });

  for (const mode of ["502", "network", "no-index"] as const) {
    it(`falls back when the primary fails (${mode})`, async () => {
      nodes[A] = { mode };
      nodes[B] = { height: 1001 };
      expect((await createClient().fetchChainState()).height).toBe(1001);
      expect(attempts).toEqual([A, B]);
    });
  }

  it("falls back when the primary hangs, by request timeout or by attempt timeout", async () => {
    nodes[A] = { mode: "hang" };
    await createClient([A, B], { requestTimeoutMs: 20 }).fetchChainState();
    await createClient([A, B], { attemptTimeoutMs: 20 }).fetchChainState();
    expect(attempts).toEqual([A, B, A, B]);
  });

  it("stays on the fallback, then returns to the primary after the cooldown", async () => {
    const client = createClient();
    nodes[A] = { mode: "502" };
    await client.fetchChainState();
    nodes[A] = {};
    await client.fetchChainState();
    expect(attempts).toEqual([A, B, B]);
    now += COOLDOWN;
    await client.fetchChainState();
    expect(attempts).toEqual([A, B, B, A]);
  });

  it("skips nodes with a lagging index, an old tip, or a height below the last one seen", async () => {
    nodes[A] = { indexedHeight: 900 };
    nodes[B] = { height: 900, tipAgeMs: 200 * MINUTE };
    const client = createClient();
    expect((await client.fetchChainState()).height).toBe(1000);
    expect(attempts).toEqual([A, B, C]);

    now += COOLDOWN;
    nodes[A] = { height: 990 }; // recent tip, but behind what C reported
    nodes[B] = { height: 1002 };
    attempts = [];
    expect((await client.fetchChainState()).height).toBe(1002);
    expect(attempts).toEqual([A, B]);
  });

  it("accepts an old tip if two nodes agree on the height, or if there is only one node", async () => {
    nodes[A] = { tipAgeMs: 90 * MINUTE };
    nodes[B] = { tipAgeMs: 90 * MINUTE, height: 999 };
    expect((await createClient().fetchChainState()).height).toBe(1000);
    expect((await createClient([A]).fetchChainState()).height).toBe(1000);
  });

  it("does not present the state of a stuck node when all the others are down", async () => {
    nodes[A] = { mode: "502" };
    nodes[B] = { tipAgeMs: 90 * MINUTE };
    nodes[C] = { mode: "network" };
    const error = await rejection(createClient().fetchChainState());
    expect(error.code).toBe("NODE_ERROR");
    expect(error.message).toContain("out of date");
  });

  it("reports NODE_ERROR when every node is down, and recovers on the next call", async () => {
    for (const url of [A, B, C]) nodes[url] = { mode: "502" };
    const client = createClient();
    const error = await rejection(client.fetchChainState());
    expect(error).toBeInstanceOf(GluonError);
    expect(error.code).toBe("NODE_ERROR");
    expect(error.message).toContain("all 3 Ergo nodes failed");
    nodes[C] = {};
    expect((await client.fetchChainState()).height).toBe(1000);
  });

  it("does not switch nodes for protocol errors", async () => {
    nodes[A] = { error: new GluonError("BOX_AMBIGUOUS", "competing transactions") };
    expect((await rejection(createClient().fetchChainState())).code).toBe("BOX_AMBIGUOUS");
    expect(attempts).toEqual([A]);
  });

  it("tries other nodes when a box is missing, and reports it if no node has it", async () => {
    const error = new GluonError("BOX_NOT_FOUND", "no reactor box");
    nodes[A] = { error };
    expect((await createClient().fetchChainState()).height).toBe(1000);
    nodes[B] = { error };
    nodes[C] = { error };
    expect((await rejection(createClient().fetchChainState())).code).toBe("BOX_NOT_FOUND");
  });
});

describe("NodeService failover", () => {
  type Answer = { status: number; body: string };
  const servers: ReturnType<typeof Bun.serve>[] = [];
  const answers: Answer[] = [];
  const hits = [0, 0, 0];
  const json = (status: number, value: unknown): Answer => ({ status, body: JSON.stringify(value) });
  const found = json(200, { id: "tx", inclusionHeight: 5 });
  const notFound = json(404, { error: 404 });
  const badGateway: Answer = { status: 502, body: "<html>bad gateway</html>" };

  beforeAll(() => {
    for (let i = 0; i < 3; i++) {
      servers.push(
        Bun.serve({
          port: 0,
          fetch: (request) => {
            const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
            if (request.method === "OPTIONS") return new Response(null, { headers });
            hits[i]++;
            return new Response(answers[i].body, { status: answers[i].status, headers: { ...headers, "content-type": "application/json" } });
          },
        })
      );
    }
  });
  afterAll(() => servers.forEach((s) => void s.stop(true)));
  beforeEach(() => hits.fill(0));

  const createService = (...list: Answer[]) => {
    answers.splice(0, answers.length, ...list);
    return new NodeService(new NodePool(servers.slice(0, list.length).map((s) => `http://localhost:${s.port}`)));
  };
  const statusOf = (promise: Promise<unknown>) =>
    promise.then(
      () => "resolved",
      (e) => e.response?.status as number | undefined
    );

  it("fails over on 502 and remembers the failed node", async () => {
    const service = createService(badGateway, json(200, { fullHeight: 7 }));
    expect(await service.getNetworkHeight()).toBe(7);
    expect(await service.getNetworkHeight()).toBe(7);
    expect(hits).toEqual([1, 2, 0]);
  });

  it("treats a 404 to an ordinary request as the answer", async () => {
    expect(await statusOf(createService(notFound, found).getBoxById("box"))).toBe(404);
    expect(hits).toEqual([1, 0, 0]);
  });

  it("finds a transaction that only another node knows", async () => {
    expect((await createService(notFound, badGateway, found).getUnconfirmedTransactionById("tx")).id).toBe("tx");
  });

  it("reports a transaction as missing only when two nodes say so", async () => {
    expect(await statusOf(createService(notFound, badGateway, notFound).getTxsById("tx"))).toBe(404);
    expect(await statusOf(createService(notFound, badGateway, badGateway).getTxsById("tx"))).not.toBe(404);
    expect(await statusOf(createService(notFound).getTxsById("tx"))).toBe(404);
  });
});

describe("TransactionListener during node outages", () => {
  afterEach(() => localStorage.clear());

  const check = (blockchainError: unknown) => {
    localStorage.setItem("gluon_pending_transactions", JSON.stringify({ tx: { txHash: "tx", timestamp: Date.now(), retryCount: 6 } }));
    const service = {
      getUnconfirmedTransactionById: async () => Promise.reject({ response: { status: 404 } }),
      getTxsById: async () => Promise.reject(blockchainError),
    } as unknown as NodeService;
    return (new TransactionListener(service) as unknown as { listenForTransaction(hash: string): Promise<boolean> }).listenForTransaction("tx");
  };

  it("keeps waiting when the blockchain could not be checked", async () => {
    expect(await check(new Error("network"))).toBe(false);
  });

  it("gives up when the transaction is in neither the mempool nor the blockchain", async () => {
    expect(await check({ response: { status: 404 } })).toBe(true);
  });
});
