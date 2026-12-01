/**
 * @file historyHooks.test.tsx
 * @description Tests for useGluonTransactionHistory and useGluonFeeBreakdown hooks:
 * shared in-flight deduplication, cache-write race guards, and stale refresh status.
 * @module test
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import React from "react";
import { render, waitFor, cleanup } from "@testing-library/react";
import { math, reactorRegisters, type GluonClient, type ReactorState } from "@stability-nexus/gluon-ergo-sdk";
import { GluonProvider } from "@/lib/providers/GluonProvider";
import { useGluonTransactionHistory } from "@/lib/hooks/useGluonTransactionHistory";
import { useGluonFeeBreakdown } from "@/lib/hooks/useGluonFeeBreakdown";
import {
  heightToTimestamp,
} from "@/lib/functions/reactor/explorerHistory";
import type { ExplorerBox } from "@/lib/functions/reactor/historyReconstruction";
import { FakeGluonClient } from "./fakeClient";
import { syntheticGoldDeployment } from "./setup";

if (typeof globalThis.localStorage === "undefined" && typeof window !== "undefined") {
  (globalThis as { localStorage?: Storage }).localStorage = window.localStorage;
}

function makeSyntheticBox(
  state: ReactorState,
  height: number,
  txId: string,
  boxId: string,
  globalIndex: number,
  spentTransactionId: string | null
): ExplorerBox {
  const registers = reactorRegisters(state);
  const assets = [
    { tokenId: syntheticGoldDeployment.tokens.nft.id, amount: "1" },
    { tokenId: syntheticGoldDeployment.tokens.neutron.id, amount: state.neutrons.toString() },
    { tokenId: syntheticGoldDeployment.tokens.proton.id, amount: state.protons.toString() },
  ];
  return {
    boxId,
    transactionId: txId,
    creationHeight: height,
    settlementHeight: height,
    globalIndex,
    spentTransactionId,
    value: state.value.toString(),
    ergoTree: syntheticGoldDeployment.ergoTree,
    assets,
    additionalRegisters: {
      R4: { serializedValue: registers.R4, sigmaType: "(Long, Long)" },
      R5: { serializedValue: registers.R5, sigmaType: "(Long, Long)" },
      R6: { serializedValue: registers.R6, sigmaType: "Coll[Byte]" },
      R7: { serializedValue: registers.R7, sigmaType: "(Long, Long)" },
      R8: { serializedValue: registers.R8, sigmaType: "(Coll[Long], (Coll[Long], Long))" },
      R9: { serializedValue: registers.R9, sigmaType: "Long" },
    },
  };
}

function makeInitialState(): ReactorState {
  const minFee = syntheticGoldDeployment.minFee;
  const reserve = 1_000_000_000_000n;
  const oracleNano = 1_500_000_000_000n;
  const targetPrice = math.adjustedPrice(oracleNano, 1_000_000n);
  const { neutrons, protons } = math.genesisSupplies(reserve, targetPrice);

  return {
    value: reserve + minFee,
    neutrons: syntheticGoldDeployment.tokens.neutron.emission - neutrons,
    protons: syntheticGoldDeployment.tokens.proton.emission - protons,
    totalNeutrons: syntheticGoldDeployment.tokens.neutron.emission,
    totalProtons: syntheticGoldDeployment.tokens.proton.emission,
    treasury: "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
    devFeeRepaid: 0n,
    maxDevFee: 100_000_000_000n,
    volumePlus: Array(14).fill(0n),
    volumeMinus: Array(14).fill(0n),
    lastBucketBlock: 1_200_000n,
    pegFactor: 1_000_000n,
  };
}

describe("B5 history hooks", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = origFetch;
    window.localStorage.clear();
  });

  it("shares a single in-flight Explorer fetch across concurrent hook instances on cold cache", async () => {
    const s0 = makeInitialState();
    const s1 = math.fission(s0, syntheticGoldDeployment.minFee, 100_000_000_000n, false).next;
    const b0 = makeSyntheticBox(s0, 1_200_000, "tx-0", "box-0", 100, "tx-1");
    const b1 = makeSyntheticBox(s1, 1_200_010, "tx-1", "box-1", 200, null);
    const oracleBox: ExplorerBox = {
      boxId: "oracle-1",
      transactionId: "otx-1",
      creationHeight: 1_200_000,
      settlementHeight: 1_200_000,
      value: "1000000",
      assets: [{ tokenId: syntheticGoldDeployment.oraclePoolNft, amount: "1" }],
      additionalRegisters: {
        R4: { serializedValue: "058084af5f", sigmaType: "Long" },
      },
    };

    let reactorCalls = 0;
    let oracleCalls = 0;
    let headerCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      // Slight delay so both hooks overlap in flight
      await new Promise((r) => setTimeout(r, 10));
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.tokens.nft.id}`)) {
        reactorCalls++;
        return new Response(JSON.stringify({ items: [b0, b1] }), { status: 200 });
      }
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.oraclePoolNft}`)) {
        oracleCalls++;
        return new Response(JSON.stringify({ items: [oracleBox] }), { status: 200 });
      }
      if (url.includes("/blocks/headers")) {
        headerCalls++;
        return new Response(
          JSON.stringify({ items: [{ height: 1_200_010, timestamp: 1_700_000_000_000 }] }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = new FakeGluonClient("healthy");
    (client as unknown as { deployment: typeof syntheticGoldDeployment }).deployment = syntheticGoldDeployment;

    let txHistoryResult: ReturnType<typeof useGluonTransactionHistory> | null = null;
    let feeBreakdownResult: ReturnType<typeof useGluonFeeBreakdown> | null = null;

    function DualHookConsumer() {
      txHistoryResult = useGluonTransactionHistory();
      feeBreakdownResult = useGluonFeeBreakdown();
      return (
        <div>
          <span data-testid="tx-loading">{String(txHistoryResult.loading)}</span>
          <span data-testid="fee-loading">{String(feeBreakdownResult.loading)}</span>
        </div>
      );
    }

    render(
      <GluonProvider client={client as unknown as GluonClient}>
        <DualHookConsumer />
      </GluonProvider>
    );

    await waitFor(() => {
      expect(txHistoryResult?.loading).toBe(false);
      expect(feeBreakdownResult?.loading).toBe(false);
    });

    expect(reactorCalls).toBe(1);
    expect(oracleCalls).toBe(1);
    expect(headerCalls).toBe(1);
    expect(txHistoryResult!.snapshots).toHaveLength(2);
    expect(feeBreakdownResult!.points).toHaveLength(1);

    // Both hooks derive identical timestamps from the single header anchor via heightToTimestamp
    const expectedAnchor = { height: 1_200_010, timestamp: 1_700_000_000_000 };
    expect(txHistoryResult!.snapshots[1].timestamp).toBe(
      heightToTimestamp(expectedAnchor, 1_200_010)
    );
    expect(feeBreakdownResult!.points[0].timestamp).toBe(
      txHistoryResult!.snapshots[1].timestamp
    );
  });

  it("prevents an older overlapping load that resolves last from overwriting a newer cache entry", async () => {
    const s0 = makeInitialState();
    const s1 = math.fission(s0, syntheticGoldDeployment.minFee, 100_000_000_000n, false).next;
    const b0 = makeSyntheticBox(s0, 1_200_000, "tx-0", "box-0", 100, "tx-1");
    const b1 = makeSyntheticBox(s1, 1_200_010, "tx-1", "box-1", 200, null);
    const b0Only = makeSyntheticBox(s0, 1_200_000, "tx-0", "box-0", 100, null);
    const oracleBox: ExplorerBox = {
      boxId: "oracle-1",
      transactionId: "otx-1",
      creationHeight: 1_200_000,
      settlementHeight: 1_200_000,
      value: "1000000",
      assets: [{ tokenId: syntheticGoldDeployment.oraclePoolNft, amount: "1" }],
      additionalRegisters: {
        R4: { serializedValue: "058084af5f", sigmaType: "Long" },
      },
    };

    let resolveOlderBoxes!: (res: Response) => void;
    const olderBoxesPromise = new Promise<Response>((resolve) => {
      resolveOlderBoxes = resolve;
    });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.tokens.nft.id}`)) {
        return olderBoxesPromise;
      }
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.oraclePoolNft}`)) {
        return new Response(JSON.stringify({ items: [oracleBox] }), { status: 200 });
      }
      if (url.includes("/blocks/headers")) {
        return new Response(
          JSON.stringify({ items: [{ height: 1_200_010, timestamp: 1_700_000_000_000 }] }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = new FakeGluonClient("healthy");
    (client as unknown as { deployment: typeof syntheticGoldDeployment }).deployment = syntheticGoldDeployment;

    function TxOnlyConsumer() {
      const res = useGluonTransactionHistory();
      return <span data-testid="count">{res.snapshots.length}</span>;
    }

    const first = render(
      <GluonProvider client={client as unknown as GluonClient}>
        <TxOnlyConsumer />
      </GluonProvider>
    );
    first.unmount();

    // Start newer request and let it resolve first with 2 boxes
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.tokens.nft.id}`)) {
        return new Response(JSON.stringify({ items: [b0, b1] }), { status: 200 });
      }
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.oraclePoolNft}`)) {
        return new Response(JSON.stringify({ items: [oracleBox] }), { status: 200 });
      }
      if (url.includes("/blocks/headers")) {
        return new Response(
          JSON.stringify({ items: [{ height: 1_200_010, timestamp: 1_700_000_000_000 }] }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const cacheKey = `gluon_box_history_v10:${syntheticGoldDeployment.name}`;
    render(
      <GluonProvider client={client as unknown as GluonClient}>
        <TxOnlyConsumer />
      </GluonProvider>
    );

    await waitFor(() => {
      const raw = window.localStorage.getItem(cacheKey);
      expect(raw).not.toBeNull();
      const parsed = JSON.parse(raw!) as { snapshots: unknown[] };
      expect(parsed.snapshots).toHaveLength(2);
    });

    const newerRaw = window.localStorage.getItem(cacheKey);

    // Now resolve the older request with stale 1-box data
    resolveOlderBoxes(new Response(JSON.stringify({ items: [b0Only] }), { status: 200 }));
    await new Promise((r) => setTimeout(r, 20));

    expect(window.localStorage.getItem(cacheKey)).toBe(newerRaw);
  });

  it("exposes stale=true with error set and incomplete=false when refresh fails over an expired complete cache", async () => {
    const expiredAt = Date.now() - 60 * 60 * 1000;
    const txCacheKey = `gluon_box_history_v10:${syntheticGoldDeployment.name}`;
    const feeCacheKey = `gluon_fee_breakdown_v10:${syntheticGoldDeployment.name}`;

    window.localStorage.setItem(
      txCacheKey,
      JSON.stringify({
        fetchedAt: expiredAt,
        totalCount: 1,
        incomplete: false,
        snapshots: [
          {
            height: 1_200_000,
            timestamp: 1_700_000_000_000,
            ergValue: 1000,
            neutronAmount: 100,
            protonAmount: 100,
            pegFactor: 1_000_000,
            oraclePriceNanoErg: 1_500_000_000_000,
            reserveRatioPct: 166.6,
            protonLeverage: 2.5,
            spentTxId: null,
          },
        ],
      })
    );
    window.localStorage.setItem(
      feeCacheKey,
      JSON.stringify({
        fetchedAt: expiredAt,
        incomplete: false,
        transitions: [],
        markers: [],
        points: [
          {
            height: 1_200_000,
            timestamp: 1_700_000_000_000,
            fissionErg: 0.5,
            fusionErg: 0,
            neutronToProtonErg: 0,
            protonToNeutronErg: 0,
            oracleErg: 0,
            totalErg: 0.5,
            estNeutronToProtonErg: 0,
            estProtonToNeutronErg: 0,
          },
        ],
      })
    );

    globalThis.fetch = (async () => new Response("not found", { status: 404 })) as unknown as typeof fetch;

    const client = new FakeGluonClient("healthy");
    (client as unknown as { deployment: typeof syntheticGoldDeployment }).deployment = syntheticGoldDeployment;

    let txHistoryResult: ReturnType<typeof useGluonTransactionHistory> | null = null;
    let feeBreakdownResult: ReturnType<typeof useGluonFeeBreakdown> | null = null;

    function DualHookConsumer() {
      txHistoryResult = useGluonTransactionHistory();
      feeBreakdownResult = useGluonFeeBreakdown();
      return null;
    }

    render(
      <GluonProvider client={client as unknown as GluonClient}>
        <DualHookConsumer />
      </GluonProvider>
    );

    await waitFor(() => {
      expect(txHistoryResult?.loading).toBe(false);
      expect(feeBreakdownResult?.loading).toBe(false);
    });

    expect(txHistoryResult!.stale).toBe(true);
    expect(txHistoryResult!.incomplete).toBe(false);
    expect(txHistoryResult!.error).toContain("404");
    expect(txHistoryResult!.snapshots).toHaveLength(1);

    expect(feeBreakdownResult!.stale).toBe(true);
    expect(feeBreakdownResult!.incomplete).toBe(false);
    expect(feeBreakdownResult!.error).toContain("404");
    expect(feeBreakdownResult!.points).toHaveLength(1);
  });
});
