/**
 * @file GaucLeverageChart.tsx
 * @description Historical proton leverage chart using v3 SDK snapshots and Explorer box history.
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
import { Loader2 } from "lucide-react";
import { useTheme } from "next-themes";
import { useGluon } from "@/lib/hooks/useGluon";
import { useGluonTransactionHistory } from "@/lib/hooks/useGluonTransactionHistory";
import { heightToTimestamp, type HeaderAnchor } from "@/lib/functions/reactor/explorerHistory";
import type { GluonBoxSnapshot } from "@/lib/functions/reactor/historyReconstruction";

type TimeRange = "30D" | "90D" | "ALL";

interface LeveragePoint {
  ts: number;
  leverage: number;
  height: number;
}

const RANGE_MS: Record<TimeRange, number> = {
  "30D": 30 * 86_400_000,
  "90D": 90 * 86_400_000,
  ALL: Infinity,
};

export function buildLeverageChartData(
  snapshots: readonly GluonBoxSnapshot[],
  snapshot: { height: number; protonLeverage?: number } | null | undefined,
  anchor: HeaderAnchor | null,
  range: TimeRange
): LeveragePoint[] {
  const points: LeveragePoint[] = snapshots
    .filter((s) => s.protonLeverage !== null && Number.isFinite(s.protonLeverage))
    .map((s) => ({
      ts: s.timestamp,
      leverage: Number((s.protonLeverage ?? 0).toFixed(2)),
      height: s.height,
    }));

  const effectiveAnchor =
    anchor ??
    (snapshots.length > 0
      ? { height: snapshots[snapshots.length - 1].height, timestamp: snapshots[snapshots.length - 1].timestamp }
      : null);

  if (snapshot && snapshot.protonLeverage !== undefined && Number.isFinite(snapshot.protonLeverage)) {
    const liveLeverage = Number(snapshot.protonLeverage.toFixed(2));
    const liveTs = effectiveAnchor ? heightToTimestamp(effectiveAnchor, snapshot.height) : null;
    const existingIdx = points.findIndex((p) => p.height === snapshot.height);

    if (existingIdx >= 0) {
      points[existingIdx] = {
        ts: liveTs ?? points[existingIdx].ts,
        leverage: liveLeverage,
        height: snapshot.height,
      };
    } else if (liveTs !== null) {
      points.push({
        ts: liveTs,
        leverage: liveLeverage,
        height: snapshot.height,
      });
    }
  }

  if (range === "ALL" || points.length === 0) return points;
  const latestTs = points[points.length - 1].ts;
  const cutoff = latestTs - RANGE_MS[range];
  const inRange = points.filter((p) => p.ts >= cutoff);
  return inRange.length > 0 ? inRange : points;
}

export function GaucLeverageChart() {
  const [range, setRange] = useState<TimeRange>("ALL");
  const { snapshot, deployment } = useGluon();
  const { snapshots, anchor, loading, error, incomplete, incompleteReason, stale } = useGluonTransactionHistory();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";

  const protonName = deployment.tokens.proton.name;

  const chartData = useMemo<LeveragePoint[]>(
    () => buildLeverageChartData(snapshots, snapshot, anchor, range),
    [snapshots, snapshot, anchor, range]
  );

  return (
    <div className="mt-8 rounded-xl border border-border bg-card p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-lg font-semibold text-foreground">{protonName} Leverage History</h3>
          {snapshot && (
            <p className="text-xs text-muted-foreground">
              Current: {snapshot.protonLeverage !== undefined ? `${snapshot.protonLeverage.toFixed(2)}x` : "—"}
            </p>
          )}
          {incomplete && (
            <p className="mt-1 break-words text-xs text-amber-600 dark:text-amber-400">
              Partial history shown{incompleteReason ?? error ? ` (${incompleteReason ?? error})` : ""}
            </p>
          )}
          {!incomplete && chartData.length > 0 && (stale || error) && (
            <p className="mt-1 break-words text-xs text-amber-600 dark:text-amber-400">
              Showing cached data — refresh failed{error ? `: ${error}` : ""}
            </p>
          )}
        </div>
        <div className="flex rounded-lg bg-muted p-0.5" role="group" aria-label="Leverage range">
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
          <span className="text-sm">Loading leverage history…</span>
        </div>
      ) : error && chartData.length === 0 ? (
        <div className="flex h-[280px] items-center justify-center text-sm text-destructive">{error}</div>
      ) : chartData.length === 0 ? (
        <div className="flex h-[280px] items-center justify-center text-sm text-muted-foreground">
          No historical leverage data available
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
                tickFormatter={(v: number) => `${v}x`}
                tick={{ fontSize: 11, fill: isDark ? "rgba(255,255,255,0.45)" : "#6b7280" }}
                axisLine={false}
                tickLine={false}
                width={48}
              />
              <Tooltip
                labelFormatter={(v) => dateFnsFormat(new Date(Number(v)), "MMM d, yyyy HH:mm")}
                formatter={(v) => [`${Number(v).toFixed(2)}x`, `${protonName} Leverage`]}
                contentStyle={{
                  borderRadius: "8px",
                  border: "1px solid rgba(255,255,255,0.1)",
                  background: isDark ? "#1e1e1e" : "#ffffff",
                }}
              />
              <Area
                type="monotone"
                dataKey="leverage"
                stroke="#f59e0b"
                fill="#f59e0b"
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
