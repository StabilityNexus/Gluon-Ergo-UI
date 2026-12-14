/**
 * @file GaucYieldChart.tsx
 * @description Historical fee-yield chart for the Proton token from reconstructed protocol fees.
 * @module lib/components/blocks/dashboard
 */
"use client";

import { useState, useMemo } from "react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { format as dateFnsFormat } from "date-fns";
import { Loader2, TrendingUp } from "lucide-react";
import { useTheme } from "next-themes";
import { env } from "@/config/env";
import { useGluon } from "@/lib/hooks/useGluon";
import { useGluonFeeBreakdown } from "@/lib/hooks/useGluonFeeBreakdown";
import { useGluonTransactionHistory } from "@/lib/hooks/useGluonTransactionHistory";
import { formatVolumeTick } from "@/lib/functions/reactor/dashboard";
import { combineIncompleteReasons, formatPartialHistoryNotice } from "@/lib/functions/reactor/historyReconstruction";

type TimeRange = "30D" | "90D" | "ALL";

interface YieldPoint {
  ts: number;
  cumulativeYieldPct: number;
  cumulativeFeesErg: number;
}

const RANGE_MS: Record<TimeRange, number> = {
  "30D": 30 * 86_400_000,
  "90D": 90 * 86_400_000,
  ALL: Infinity,
};

export function GaucYieldChart() {
  const [range, setRange] = useState<TimeRange>("ALL");
  const { deployment } = useGluon();
  const {
    points,
    loading: feesLoading,
    error: feesError,
    incomplete: feesIncomplete,
    incompleteReason: feesIncompleteReason,
    stale: feesStale,
  } = useGluonFeeBreakdown();
  const {
    snapshots,
    loading: historyLoading,
    error: historyError,
    incomplete: historyIncomplete,
    incompleteReason: historyIncompleteReason,
    stale: historyStale,
  } = useGluonTransactionHistory();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";

  const loading = feesLoading || historyLoading;
  const error = feesError ?? historyError;
  const incomplete = feesIncomplete || historyIncomplete;
  const incompleteReason = combineIncompleteReasons(feesIncompleteReason, historyIncompleteReason) ?? null;
  const stale = feesStale || historyStale;

  const protonName = deployment.tokens.proton.name;

  const chartData = useMemo<YieldPoint[]>(() => {
    if (points.length === 0 || snapshots.length === 0) return [];
    const avgErg = snapshots.reduce((sum, s) => sum + s.ergValue, 0) / snapshots.length;
    if (!Number.isFinite(avgErg) || avgErg <= 0) return [];

    const series: YieldPoint[] = points.map((p) => ({
      ts: p.timestamp,
      cumulativeFeesErg: Number(p.total.toFixed(4)),
      cumulativeYieldPct: Number(((p.total / avgErg) * 100).toFixed(3)),
    }));

    if (range === "ALL") return series;
    const latestTs = series[series.length - 1].ts;
    const cutoff = latestTs - RANGE_MS[range];
    const inRange = series.filter((p) => p.ts >= cutoff);
    return inRange.length > 0 ? inRange : series;
  }, [points, snapshots, range]);

  const hasMeasuredYield = !loading && chartData.length > 0;
  const latestYield = hasMeasuredYield ? chartData[chartData.length - 1].cumulativeYieldPct : null;
  const hiddenByThreshold =
    env.yieldChartMinApy !== undefined &&
    latestYield !== null &&
    Number.isFinite(latestYield) &&
    latestYield < env.yieldChartMinApy;

  if (hiddenByThreshold) {
    return null;
  }

  return (
    <div className="mt-8 rounded-xl border border-border bg-card p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-5 w-5 text-emerald-500" />
          <div>
            <h3 className="text-lg font-semibold text-foreground">{protonName} Fee Yield</h3>
            <p className="text-xs text-muted-foreground">
              Cumulative reconstructed fee yield relative to average reserve
            </p>
            {incomplete && (
              <p className="mt-1 break-words text-xs text-amber-600 dark:text-amber-400">
                {formatPartialHistoryNotice(incompleteReason, error)}
              </p>
            )}
            {!incomplete && chartData.length > 0 && (stale || error) && (
              <p className="mt-1 break-words text-xs text-amber-600 dark:text-amber-400">
                Showing cached data — refresh failed{error ? `: ${error}` : ""}
              </p>
            )}
          </div>
        </div>
        <div className="flex rounded-lg bg-muted p-0.5" role="group" aria-label="Yield range">
          {(["30D", "90D", "ALL"] as TimeRange[]).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              aria-pressed={range === r}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                range === r ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      {loading && chartData.length === 0 ? (
        <div className="flex h-[280px] items-center justify-center gap-2 text-muted-foreground">
          <Loader2 className="h-5 w-5 motion-safe:animate-spin" />
          <span className="text-sm">Calculating fee yield…</span>
        </div>
      ) : error && chartData.length === 0 ? (
        <div className="flex h-[280px] items-center justify-center text-sm text-destructive">{error}</div>
      ) : chartData.length === 0 ? (
        <div className="flex h-[280px] items-center justify-center text-sm text-muted-foreground">
          No historical fee yield data available
        </div>
      ) : (
        <div className="h-[300px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" opacity={isDark ? 0.15 : 0.08} vertical={false} />
              <XAxis
                dataKey="ts"
                type="number"
                domain={["dataMin", "dataMax"]}
                tickFormatter={(v: number) => dateFnsFormat(new Date(v), "MMM d")}
                tick={{ fontSize: 11, fill: isDark ? "rgba(255,255,255,0.45)" : "#6b7280" }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tickFormatter={(v: number) => `${formatVolumeTick(v)}%`}
                tick={{ fontSize: 11, fill: isDark ? "rgba(255,255,255,0.45)" : "#6b7280" }}
                axisLine={false}
                tickLine={false}
                width={56}
              />
              <Tooltip
                labelFormatter={(v) => dateFnsFormat(new Date(Number(v)), "MMM d, yyyy HH:mm")}
                formatter={(v) => [`${Number(v).toFixed(3)}%`, "Cumulative Yield"]}
                contentStyle={{
                  borderRadius: "8px",
                  border: "1px solid rgba(255,255,255,0.1)",
                  background: isDark ? "#1e1e1e" : "#ffffff",
                }}
              />
              <Area
                type="monotone"
                dataKey="cumulativeYieldPct"
                stroke="#3b82f6"
                fill="#3b82f6"
                fillOpacity={0.18}
                strokeWidth={2}
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
