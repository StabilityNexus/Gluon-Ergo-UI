/**
 * @file historyCharts.test.tsx
 * @description Tests for B5 dashboard history charts (GaucYieldChart, GaucLeverageChart,
 * ReserveRatioChart, CumulativeFeesChart) without global mock.module() side effects.
 * @module test
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import React from "react";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import type { GluonClient } from "@stability-nexus/gluon-ergo-sdk";
import { env } from "@/config/env";
import { GluonProvider } from "@/lib/providers/GluonProvider";
import { heightToTimestamp } from "@/lib/functions/reactor/explorerHistory";
import { GaucYieldChart } from "@/lib/components/blocks/dashboard/GaucYieldChart";
import { GaucLeverageChart, buildLeverageChartData } from "@/lib/components/blocks/dashboard/GaucLeverageChart";
import {
  ReserveRatioChart,
  buildReserveRatioChartData,
  resolveMarkerX,
} from "@/lib/components/blocks/dashboard/ReserveRatioChart";
import { CumulativeFeesChart } from "@/lib/components/blocks/dashboard/CumulativeFeesChart";
import { FakeGluonClient } from "./fakeClient";
import { syntheticGoldDeployment } from "./setup";

if (typeof globalThis.localStorage === "undefined" && typeof window !== "undefined") {
  (globalThis as { localStorage?: Storage }).localStorage = window.localStorage;
}

const TX_CACHE_KEY = `gluon_box_history_v10:${syntheticGoldDeployment.name}`;
const FEE_CACHE_KEY = `gluon_fee_breakdown_v10:${syntheticGoldDeployment.name}`;

const SAMPLE_SNAPSHOT = {
  height: 1_200_010,
  timestamp: 1_700_000_000_000,
  ergValue: 1000,
  neutronAmount: 100,
  protonAmount: 100,
  pegFactor: 1_000_000,
  oraclePriceNanoErg: 1_500_000_000_000,
  reserveRatioPct: 165.4,
  protonLeverage: 2.5,
  spentTxId: null,
};

const SAMPLE_FEE_POINT = {
  height: 1_200_010,
  timestamp: 1_700_000_000_000,
  total: 2,
  fission: 2,
  fusion: 0,
  oracle: 0,
  transmuteNeutronToProton: 0,
  transmuteProtonToNeutron: 0,
  estTransmuteNeutronToProton: 0,
  estTransmuteProtonToNeutron: 0,
};

function seedFeeCache(fetchedAt: number = Date.now()) {
  window.localStorage.setItem(
    FEE_CACHE_KEY,
    JSON.stringify({
      fetchedAt,
      incomplete: false,
      transitions: [],
      markers: [],
      points: [SAMPLE_FEE_POINT],
    })
  );
}

function seedHistoryCache(fetchedAt: number = Date.now()) {
  window.localStorage.setItem(
    TX_CACHE_KEY,
    JSON.stringify({
      fetchedAt,
      totalCount: 1,
      incomplete: false,
      anchor: { height: 1_200_010, timestamp: 1_700_000_000_000 },
      snapshots: [SAMPLE_SNAPSHOT],
    })
  );
}

function makeTestClient(mode: "healthy" | "error" = "healthy"): GluonClient {
  const client = new FakeGluonClient("healthy");
  (client as unknown as { deployment: typeof syntheticGoldDeployment }).deployment = syntheticGoldDeployment;
  if (mode === "error") {
    client.fetchChainState = async () => {
      throw new Error("node unreachable");
    };
  }
  return client as unknown as GluonClient;
}

describe("B5 dashboard charts", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = origFetch;
    window.localStorage.clear();
  });

  describe("GaucYieldChart", () => {
    it("shows loading when fees load first and history is still loading", async () => {
      seedFeeCache();
      globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;

      render(
        <GluonProvider client={makeTestClient()}>
          <GaucYieldChart />
        </GluonProvider>
      );

      await waitFor(() => {
        expect(screen.getByText("Calculating fee yield…")).toBeTruthy();
      });
    });

    it("shows failure state when reserve history hook fails with no data (never substitutes 1 ERG)", async () => {
      seedFeeCache();
      globalThis.fetch = (async () => new Response("not found", { status: 404 })) as unknown as typeof fetch;

      render(
        <GluonProvider client={makeTestClient()}>
          <GaucYieldChart />
        </GluonProvider>
      );

      await waitFor(() => {
        expect(screen.getByText("Explorer HTTP 404")).toBeTruthy();
      });
      expect(screen.queryByText("No historical fee yield data available")).toBeNull();
    });

    it("renders yield chart for 2 ERG fees with 1,000 ERG average reserve (0.2%)", async () => {
      seedFeeCache();
      seedHistoryCache();

      const { container } = render(
        <GluonProvider client={makeTestClient()}>
          <GaucYieldChart />
        </GluonProvider>
      );

      await waitFor(() => {
        expect(container.querySelector(".recharts-responsive-container")).toBeTruthy();
      });
      expect(screen.queryByText("Calculating fee yield…")).toBeNull();
      expect(screen.queryByText("No historical fee yield data available")).toBeNull();
    });

    it("hides only when a valid measured yield is below env.yieldChartMinApy, keeping loading/error/empty visible", async () => {
      const mutableEnv = env as { yieldChartMinApy?: number };
      const origMinApy = mutableEnv.yieldChartMinApy;
      mutableEnv.yieldChartMinApy = 5;

      try {
        // Loading with no measurement -> stays visible
        seedFeeCache();
        globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
        const loadingRender = render(
          <GluonProvider client={makeTestClient()}>
            <GaucYieldChart />
          </GluonProvider>
        );
        await waitFor(() => {
          expect(screen.getByText("Calculating fee yield…")).toBeTruthy();
        });
        loadingRender.unmount();

        // Error with no measurement -> stays visible
        globalThis.fetch = (async () => new Response("not found", { status: 404 })) as unknown as typeof fetch;
        const errorRender = render(
          <GluonProvider client={makeTestClient()}>
            <GaucYieldChart />
          </GluonProvider>
        );
        await waitFor(() => {
          expect(screen.getByText("Explorer HTTP 404")).toBeTruthy();
        });
        errorRender.unmount();

        // Measured yield 0.2% < 5% -> hidden
        seedHistoryCache();
        const { container } = render(
          <GluonProvider client={makeTestClient()}>
            <GaucYieldChart />
          </GluonProvider>
        );
        await waitFor(() => {
          expect(container.firstChild).toBeNull();
        });
      } finally {
        mutableEnv.yieldChartMinApy = origMinApy;
      }
    });
  });

  describe("live point positioning (GaucLeverageChart & ReserveRatioChart)", () => {
    it("positions live point with heightToTimestamp(anchor, liveHeight) and never duplicates an already-plotted height", () => {
      const anchor = { height: 1_200_030, timestamp: 1_700_000_240_000 };
      const snaps = [
        {
          ...SAMPLE_SNAPSHOT,
          height: 1_200_000,
          timestamp: heightToTimestamp(anchor, 1_200_000),
          reserveRatioPct: 166.6,
          protonLeverage: 2.4,
          spentTxId: "tx-1",
        },
        {
          ...SAMPLE_SNAPSHOT,
          height: 1_200_010,
          timestamp: heightToTimestamp(anchor, 1_200_010),
          reserveRatioPct: 170.0,
          protonLeverage: 2.5,
        },
      ];

      // 1. New live height (1_200_025) uses heightToTimestamp(anchor, 1_200_025)
      const levNew = buildLeverageChartData(snaps, { height: 1_200_025, protonLeverage: 2.75 }, anchor, "ALL");
      expect(levNew).toHaveLength(3);
      expect(levNew[2].ts).toBe(heightToTimestamp(anchor, 1_200_025));
      expect(levNew[2].leverage).toBe(2.75);

      const rrNew = buildReserveRatioChartData(
        snaps,
        { height: 1_200_025, reserveRatio: 175.5, reserve: 1_100_000_000_000n },
        anchor,
        "ALL"
      );
      expect(rrNew).toHaveLength(3);
      expect(rrNew[2].ts).toBe(heightToTimestamp(anchor, 1_200_025));
      expect(rrNew[2].reserveRatio).toBe(175.5);

      // 2. Duplicate height (1_200_010) replaces existing point instead of plotting twice
      const levDup = buildLeverageChartData(snaps, { height: 1_200_010, protonLeverage: 2.9 }, anchor, "ALL");
      expect(levDup).toHaveLength(2);
      expect(levDup.filter((p) => p.height === 1_200_010)).toHaveLength(1);
      expect(levDup[1].leverage).toBe(2.9);

      const rrDup = buildReserveRatioChartData(
        snaps,
        { height: 1_200_010, reserveRatio: 172.34, reserve: 1_060_000_000_000n },
        anchor,
        "ALL"
      );
      expect(rrDup).toHaveLength(2);
      expect(rrDup.filter((p) => p.height === 1_200_010)).toHaveLength(1);
      expect(rrDup[1].reserveRatio).toBe(172.34);
    });
  });

  describe("ReserveRatioChart", () => {
    it("shows Current from valid live snapshot and Last recorded when live snapshot is invalid/missing", async () => {
      seedHistoryCache();
      seedFeeCache();

      // Valid live snapshot -> Current: ...
      const validRender = render(
        <GluonProvider client={makeTestClient("healthy")}>
          <ReserveRatioChart />
        </GluonProvider>
      );
      await waitFor(() => {
        expect(screen.getByText(/Current: \d+\.\d+%/)).toBeTruthy();
      });
      expect(screen.queryByText(/Last recorded:/)).toBeNull();
      validRender.unmount();

      // Missing live snapshot (provider error) -> Last recorded: 165.4% (...)
      render(
        <GluonProvider client={makeTestClient("error")}>
          <ReserveRatioChart />
        </GluonProvider>
      );
      await waitFor(() => {
        expect(screen.getByText(/Last recorded: 165\.4%/)).toBeTruthy();
      });
      expect(screen.queryByText(/Current:/)).toBeNull();
    });

    it("gives a chart point and a protocol marker for the same block height identical X via heightToTimestamp", () => {
      const anchor = { height: 1_200_050, timestamp: 1_700_000_600_000 };
      const blockHeight = 1_200_020;
      const pointTs = heightToTimestamp(anchor, blockHeight);
      const snaps = [{ ...SAMPLE_SNAPSHOT, height: blockHeight, timestamp: pointTs }];

      const data = buildReserveRatioChartData(snaps, null, anchor, "ALL");
      const markerX = resolveMarkerX(blockHeight, 1_699_000_000_000, anchor, snaps);

      expect(data).toHaveLength(1);
      expect(markerX).toBe(data[0].ts);
      expect(markerX).toBe(pointTs);
    });
  });

  describe("stale / error refresh warning", () => {
    it("renders nonblocking warning while keeping cached chart visible across all four charts", async () => {
      const expiredAt = Date.now() - 60 * 60 * 1000;
      seedFeeCache(expiredAt);
      seedHistoryCache(expiredAt);
      globalThis.fetch = (async () => new Response("not found", { status: 404 })) as unknown as typeof fetch;

      for (const ChartComponent of [
        GaucYieldChart,
        GaucLeverageChart,
        ReserveRatioChart,
        CumulativeFeesChart,
      ]) {
        const rendered = render(
          <GluonProvider client={makeTestClient()}>
            <ChartComponent />
          </GluonProvider>
        );
        await waitFor(() => {
          expect(screen.getByText(/Showing cached data — refresh failed: Explorer HTTP 404/)).toBeTruthy();
        });
        expect(rendered.container.querySelector(".recharts-responsive-container")).toBeTruthy();
        rendered.unmount();
      }
    });

    it("shows Partial history shown with incompleteReason on decode failure with cached data, and NOT refresh-failed warning", async () => {
      const decodeMsg = "Failed to decode box box-corrupt: invalid R4";
      window.localStorage.setItem(
        FEE_CACHE_KEY,
        JSON.stringify({
          fetchedAt: Date.now(),
          incomplete: true,
          incompleteReason: decodeMsg,
          transitions: [],
          markers: [],
          points: [SAMPLE_FEE_POINT],
        })
      );
      window.localStorage.setItem(
        TX_CACHE_KEY,
        JSON.stringify({
          fetchedAt: Date.now(),
          totalCount: 1,
          incomplete: true,
          incompleteReason: decodeMsg,
          anchor: { height: 1_200_010, timestamp: 1_700_000_000_000 },
          snapshots: [SAMPLE_SNAPSHOT],
        })
      );

      for (const ChartComponent of [
        GaucYieldChart,
        GaucLeverageChart,
        ReserveRatioChart,
        CumulativeFeesChart,
      ]) {
        const rendered = render(
          <GluonProvider client={makeTestClient()}>
            <ChartComponent />
          </GluonProvider>
        );
        await waitFor(() => {
          expect(screen.getByText(`Partial history shown (${decodeMsg})`)).toBeTruthy();
        });
        expect(screen.queryByText(/Showing cached data — refresh failed/)).toBeNull();
        expect(rendered.container.querySelector(".recharts-responsive-container")).toBeTruthy();
        rendered.unmount();
      }
    });

    it("never renders 'Partial history shown' with an empty reason when incomplete is true", async () => {
      window.localStorage.setItem(
        FEE_CACHE_KEY,
        JSON.stringify({
          fetchedAt: Date.now(),
          incomplete: true,
          incompleteReason: "",
          transitions: [],
          markers: [],
          points: [SAMPLE_FEE_POINT],
        })
      );
      window.localStorage.setItem(
        TX_CACHE_KEY,
        JSON.stringify({
          fetchedAt: Date.now(),
          totalCount: 1,
          incomplete: true,
          anchor: { height: 1_200_010, timestamp: 1_700_000_000_000 },
          snapshots: [SAMPLE_SNAPSHOT],
        })
      );

      for (const ChartComponent of [
        GaucYieldChart,
        GaucLeverageChart,
        ReserveRatioChart,
        CumulativeFeesChart,
      ]) {
        const rendered = render(
          <GluonProvider client={makeTestClient()}>
            <ChartComponent />
          </GluonProvider>
        );
        await waitFor(() => {
          expect(screen.getByText(/Partial history shown \(.+\)/)).toBeTruthy();
        });
        rendered.unmount();
      }
    });
  });
});
