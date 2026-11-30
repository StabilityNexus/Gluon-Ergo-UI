/**
 * @file historyCharts.test.tsx
 * @description Tests for B5 dashboard history charts (GaucYieldChart, GaucLeverageChart,
 * ReserveRatioChart, CumulativeFeesChart).
 * @module test
 */

import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import React from "react";
import { render, screen, cleanup } from "@testing-library/react";
import { env } from "@/config/env";
import { heightToTimestamp } from "@/lib/functions/reactor/explorerHistory";
import { syntheticGoldDeployment } from "./setup";

let mockUseGluonState = {
  deployment: syntheticGoldDeployment,
  snapshot: {
    height: 1_200_020,
    reserve: 1_000_000_000_000n,
    reserveRatio: 166.6,
    protonLeverage: 2.5,
  },
};

let mockFeeBreakdown = {
  points: [] as Array<{
    height: number;
    timestamp: number;
    total: number;
    fission: number;
    fusion: number;
    oracle: number;
    transmuteNeutronToProton: number;
    transmuteProtonToNeutron: number;
    estTransmuteNeutronToProton: number;
    estTransmuteProtonToNeutron: number;
  }>,
  transitions: [],
  markers: [] as Array<{
    height: number;
    timestamp: number;
    txId: string;
    category: "adjustPeg" | "updateTreasury";
  }>,
  loading: false,
  error: null as string | null,
  incomplete: false,
  stale: false,
};

let mockTxHistory = {
  snapshots: [] as Array<{
    height: number;
    timestamp: number;
    ergValue: number;
    neutronAmount: number;
    protonAmount: number;
    pegFactor: number;
    oraclePriceNanoErg: number;
    reserveRatioPct: number | null;
    protonLeverage: number | null;
    spentTxId: string | null;
  }>,
  anchor: null as { height: number; timestamp: number } | null,
  loading: false,
  error: null as string | null,
  totalCount: 0,
  incomplete: false,
  stale: false,
};

mock.module("@/lib/hooks/useGluon", () => ({
  useGluon: () => mockUseGluonState,
}));

mock.module("@/lib/hooks/useGluonFeeBreakdown", () => ({
  useGluonFeeBreakdown: () => mockFeeBreakdown,
}));

mock.module("@/lib/hooks/useGluonTransactionHistory", () => ({
  useGluonTransactionHistory: () => mockTxHistory,
}));

mock.module("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "dark" }),
}));

const { GaucYieldChart } = await import("@/lib/components/blocks/dashboard/GaucYieldChart");
const { GaucLeverageChart, buildLeverageChartData } = await import(
  "@/lib/components/blocks/dashboard/GaucLeverageChart"
);
const { ReserveRatioChart, buildReserveRatioChartData, resolveMarkerX } = await import(
  "@/lib/components/blocks/dashboard/ReserveRatioChart"
);
const { CumulativeFeesChart } = await import("@/lib/components/blocks/dashboard/CumulativeFeesChart");

describe("B5 dashboard charts", () => {
  beforeEach(() => {
    mockUseGluonState = {
      deployment: syntheticGoldDeployment,
      snapshot: {
        height: 1_200_020,
        reserve: 1_000_000_000_000n,
        reserveRatio: 166.6,
        protonLeverage: 2.5,
      },
    };
    mockFeeBreakdown = {
      points: [],
      transitions: [],
      markers: [],
      loading: false,
      error: null,
      incomplete: false,
      stale: false,
    };
    mockTxHistory = {
      snapshots: [],
      anchor: null,
      loading: false,
      error: null,
      totalCount: 0,
      incomplete: false,
      stale: false,
    };
  });

  afterEach(() => {
    cleanup();
  });

  describe("GaucYieldChart", () => {
    it("shows loading when fees load first and history is still loading", () => {
      mockFeeBreakdown = {
        ...mockFeeBreakdown,
        loading: false,
        points: [
          {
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
          },
        ],
      };
      mockTxHistory = { ...mockTxHistory, loading: true, snapshots: [] };

      render(<GaucYieldChart />);
      expect(screen.getByText("Calculating fee yield…")).toBeTruthy();
    });

    it("shows failure state when reserve history hook fails with no data (never substitutes 1 ERG)", () => {
      mockFeeBreakdown = {
        ...mockFeeBreakdown,
        loading: false,
        points: [
          {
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
          },
        ],
      };
      mockTxHistory = {
        ...mockTxHistory,
        loading: false,
        error: "Explorer reserve fetch failed",
        snapshots: [],
      };

      render(<GaucYieldChart />);
      expect(screen.getByText("Explorer reserve fetch failed")).toBeTruthy();
      expect(screen.queryByText("No historical fee yield data available")).toBeNull();
    });

    it("renders yield chart for 2 ERG fees with 1,000 ERG average reserve (0.2%)", () => {
      mockFeeBreakdown = {
        ...mockFeeBreakdown,
        points: [
          {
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
          },
        ],
      };
      mockTxHistory = {
        ...mockTxHistory,
        snapshots: [
          {
            height: 1_200_000,
            timestamp: 1_699_999_880_000,
            ergValue: 1000,
            neutronAmount: 100,
            protonAmount: 100,
            pegFactor: 1_000_000,
            oraclePriceNanoErg: 1_500_000_000_000,
            reserveRatioPct: 166.6,
            protonLeverage: 2.5,
            spentTxId: "tx-1",
          },
          {
            height: 1_200_010,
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
      };

      const { container } = render(<GaucYieldChart />);
      expect(screen.queryByText("Calculating fee yield…")).toBeNull();
      expect(screen.queryByText("No historical fee yield data available")).toBeNull();
      expect(container.querySelector(".recharts-responsive-container")).toBeTruthy();
    });

    it("hides only when a valid measured yield is below env.yieldChartMinApy, keeping loading/error/empty visible", () => {
      const mutableEnv = env as { yieldChartMinApy?: number };
      const origMinApy = mutableEnv.yieldChartMinApy;
      mutableEnv.yieldChartMinApy = 5;

      try {
        // Loading with no measurement -> stays visible
        mockTxHistory = { ...mockTxHistory, loading: true, snapshots: [] };
        const loadingRender = render(<GaucYieldChart />);
        expect(screen.getByText("Calculating fee yield…")).toBeTruthy();
        loadingRender.unmount();

        // Error with no measurement -> stays visible
        mockTxHistory = { ...mockTxHistory, loading: false, error: "Network error", snapshots: [] };
        const errorRender = render(<GaucYieldChart />);
        expect(screen.getByText("Network error")).toBeTruthy();
        errorRender.unmount();

        // Measured yield 0.2% < 5% -> hidden
        mockFeeBreakdown = {
          ...mockFeeBreakdown,
          points: [
            {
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
            },
          ],
        };
        mockTxHistory = {
          ...mockTxHistory,
          loading: false,
          error: null,
          snapshots: [
            {
              height: 1_200_010,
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
        };
        const { container } = render(<GaucYieldChart />);
        expect(container.firstChild).toBeNull();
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
          height: 1_200_000,
          timestamp: heightToTimestamp(anchor, 1_200_000),
          ergValue: 1000,
          neutronAmount: 100,
          protonAmount: 100,
          pegFactor: 1_000_000,
          oraclePriceNanoErg: 1_500_000_000_000,
          reserveRatioPct: 166.6,
          protonLeverage: 2.4,
          spentTxId: "tx-1",
        },
        {
          height: 1_200_010,
          timestamp: heightToTimestamp(anchor, 1_200_010),
          ergValue: 1050,
          neutronAmount: 100,
          protonAmount: 100,
          pegFactor: 1_000_000,
          oraclePriceNanoErg: 1_500_000_000_000,
          reserveRatioPct: 170.0,
          protonLeverage: 2.5,
          spentTxId: null,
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
    it("shows Current from valid live snapshot and Last recorded when live snapshot is invalid/missing", () => {
      mockTxHistory = {
        ...mockTxHistory,
        snapshots: [
          {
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
          },
        ],
      };

      // Valid live snapshot -> Current: 166.6%
      const validRender = render(<ReserveRatioChart />);
      expect(screen.getByText(/Current: 166\.6%/)).toBeTruthy();
      expect(screen.queryByText(/Last recorded:/)).toBeNull();
      validRender.unmount();

      // Invalid live snapshot (0) -> Last recorded: 165.4% (...)
      mockUseGluonState = {
        ...mockUseGluonState,
        snapshot: {
          ...mockUseGluonState.snapshot,
          reserveRatio: 0,
        },
      };
      render(<ReserveRatioChart />);
      expect(screen.queryByText(/Current:/)).toBeNull();
      expect(screen.getByText(/Last recorded: 165\.4%/)).toBeTruthy();
    });

    it("gives a chart point and a protocol marker for the same block height identical X via heightToTimestamp", () => {
      const anchor = { height: 1_200_050, timestamp: 1_700_000_600_000 };
      const blockHeight = 1_200_020;
      const pointTs = heightToTimestamp(anchor, blockHeight);
      const snaps = [
        {
          height: blockHeight,
          timestamp: pointTs,
          ergValue: 1000,
          neutronAmount: 100,
          protonAmount: 100,
          pegFactor: 1_000_000,
          oraclePriceNanoErg: 1_500_000_000_000,
          reserveRatioPct: 166.6,
          protonLeverage: 2.5,
          spentTxId: null,
        },
      ];

      const data = buildReserveRatioChartData(snaps, null, anchor, "ALL");
      const markerX = resolveMarkerX(blockHeight, 1_699_000_000_000, anchor, snaps);

      expect(data).toHaveLength(1);
      expect(markerX).toBe(data[0].ts);
      expect(markerX).toBe(pointTs);
    });
  });

  describe("stale / error refresh warning", () => {
    it("renders nonblocking warning while keeping cached chart visible across all four charts", () => {
      mockFeeBreakdown = {
        ...mockFeeBreakdown,
        stale: true,
        error: "Explorer 503",
        incomplete: false,
        points: [
          {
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
          },
        ],
      };
      mockTxHistory = {
        ...mockTxHistory,
        stale: true,
        error: "Explorer 503",
        incomplete: false,
        snapshots: [
          {
            height: 1_200_010,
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
      };

      for (const ChartComponent of [
        GaucYieldChart,
        GaucLeverageChart,
        ReserveRatioChart,
        CumulativeFeesChart,
      ]) {
        const rendered = render(<ChartComponent />);
        expect(screen.getByText(/Showing cached data — refresh failed: Explorer 503/)).toBeTruthy();
        expect(rendered.container.querySelector(".recharts-responsive-container")).toBeTruthy();
        rendered.unmount();
      }
    });
  });
});
