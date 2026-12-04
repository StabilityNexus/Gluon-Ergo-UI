/**
 * @file ReserveRatioChart.tsx
 * @description Historical reserve ratio chart using v3 SDK snapshots and Explorer box history.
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
  ReferenceLine,
} from "recharts";
import { format as dateFnsFormat } from "date-fns";
import { Loader2 } from "lucide-react";
import { useTheme } from "next-themes";
import { useGluon } from "@/lib/hooks/useGluon";
import { useGluonTransactionHistory } from "@/lib/hooks/useGluonTransactionHistory";
import { useGluonFeeBreakdown } from "@/lib/hooks/useGluonFeeBreakdown";
import { heightToTimestamp, type HeaderAnchor } from "@/lib/functions/reactor/explorerHistory";
import type { GluonBoxSnapshot } from "@/lib/functions/reactor/historyReconstruction";

type TimeRange = "30D" | "90D" | "ALL";

interface ChartPoint {
  ts: number;
  reserveRatio: number;
  ergValue: number;
  height: number;
  isLive?: boolean;
}

const RANGE_MS: Record<TimeRange, number> = {
  "30D": 30 * 86_400_000,
  "90D": 90 * 86_400_000,
  ALL: Infinity,
};

export function buildReserveRatioChartData(
  snapshots: readonly GluonBoxSnapshot[],
  snapshot: { height: number; reserveRatio: number; reserve: bigint } | null | undefined,
  anchor: HeaderAnchor | null,
  range: TimeRange
): ChartPoint[] {
  const valid = snapshots.filter((s) => s.reserveRatioPct !== null && Number.isFinite(s.reserveRatioPct));
  const points: ChartPoint[] = valid.map((s) => ({
    ts: s.timestamp,
    reserveRatio: Number((s.reserveRatioPct ?? 0).toFixed(2)),
    ergValue: s.ergValue,
    height: s.height,
  }));

  const effectiveAnchor =
    anchor ??
    (snapshots.length > 0
      ? { height: snapshots[snapshots.length - 1].height, timestamp: snapshots[snapshots.length - 1].timestamp }
      : null);

  if (snapshot && Number.isFinite(snapshot.reserveRatio) && snapshot.reserveRatio > 0) {
    const liveRatio = Number(snapshot.reserveRatio.toFixed(2));
    const liveErg = Number(snapshot.reserve) / 1e9;
    const liveTs = effectiveAnchor ? heightToTimestamp(effectiveAnchor, snapshot.height) : null;
    const existingIdx = points.findIndex((p) => p.height === snapshot.height);

    if (existingIdx >= 0) {
      points[existingIdx] = {
        ts: liveTs ?? points[existingIdx].ts,
        reserveRatio: liveRatio,
        ergValue: liveErg,
        height: snapshot.height,
        isLive: true,
      };
    } else if (liveTs !== null) {
      points.push({
        ts: liveTs,
        reserveRatio: liveRatio,
        ergValue: liveErg,
        height: snapshot.height,
        isLive: true,
      });
    }
  }

  if (range === "ALL" || points.length === 0) return points;
  const latestTs = points[points.length - 1].ts;
  const cutoff = latestTs - RANGE_MS[range];
  const inRange = points.filter((p) => p.ts >= cutoff);
  return inRange.length > 0 ? inRange : points;
}

export function resolveMarkerX(
  markerHeight: number,
  markerTimestamp: number,
  anchor: HeaderAnchor | null,
  snapshots: readonly GluonBoxSnapshot[]
): number {
  const effectiveAnchor =
    anchor ??
    (snapshots.length > 0
      ? { height: snapshots[snapshots.length - 1].height, timestamp: snapshots[snapshots.length - 1].timestamp }
      : null);
  return effectiveAnchor ? heightToTimestamp(effectiveAnchor, markerHeight) : markerTimestamp;
}

export function ReserveRatioChart() {
  const [range, setRange] = useState<TimeRange>("ALL");
  const { snapshot, deployment } = useGluon();
  const { snapshots, anchor, loading, error, incomplete, incompleteReason, stale } = useGluonTransactionHistory();
  const { markers } = useGluonFeeBreakdown();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";

  const chartData = useMemo<ChartPoint[]>(
    () => buildReserveRatioChartData(snapshots, snapshot, anchor, range),
    [snapshots, snapshot, anchor, range]
  );

  const currentRatio =
    snapshot && Number.isFinite(snapshot.reserveRatio) && snapshot.reserveRatio > 0
      ? snapshot.reserveRatio
      : null;
  const lastRecordedPoint =
    currentRatio === null && chartData.length > 0 ? chartData[chartData.length - 1] : null;

  return (
    <div className="mt-8 rounded-xl border border-border bg-card p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-lg font-semibold text-foreground">
            Reserve Ratio History ({deployment.tokens.neutron.name})
          </h3>
          {currentRatio !== null ? (
            <p className="text-xs text-muted-foreground">
              Current: {currentRatio.toFixed(1)}% (Healthy band: ~102%–200%)
            </p>
          ) : lastRecordedPoint ? (
            <p className="text-xs text-muted-foreground">
              Last recorded: {lastRecordedPoint.reserveRatio.toFixed(1)}% (
              {dateFnsFormat(new Date(lastRecordedPoint.ts), "MMM d, yyyy")})
            </p>
          ) : null}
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
        <div className="flex rounded-lg bg-muted p-0.5" role="group" aria-label="Reserve ratio range">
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
          <span className="text-sm">Loading reserve ratio history…</span>
        </div>
      ) : error && chartData.length === 0 ? (
        <div className="flex h-[280px] items-center justify-center text-sm text-destructive">{error}</div>
      ) : chartData.length === 0 ? (
        <div className="flex h-[280px] items-center justify-center text-sm text-muted-foreground">
          No historical reserve ratio data available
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
                tickFormatter={(v: number) => `${v}%`}
                tick={{ fontSize: 11, fill: isDark ? "rgba(255,255,255,0.45)" : "#6b7280" }}
                axisLine={false}
                tickLine={false}
                width={52}
              />
              <Tooltip
                labelFormatter={(v) => dateFnsFormat(new Date(Number(v)), "MMM d, yyyy HH:mm")}
                formatter={(v) => [`${Number(v).toFixed(2)}%`, "Reserve Ratio"]}
                contentStyle={{
                  borderRadius: "8px",
                  border: "1px solid rgba(255,255,255,0.1)",
                  background: isDark ? "#1e1e1e" : "#ffffff",
                }}
              />
              <ReferenceLine y={102.04} stroke="#f59e0b" strokeDasharray="4 4" />
              {markers.map((m) => (
                <ReferenceLine
                  key={`${m.category}-${m.height}`}
                  x={resolveMarkerX(m.height, m.timestamp, anchor, snapshots)}
                  stroke={m.category === "adjustPeg" ? "#a855f7" : "#38bdf8"}
                  strokeDasharray="3 3"
                  label={{
                    value: m.category === "adjustPeg" ? "Adjust Peg" : "Treasury",
                    position: "top",
                    fontSize: 10,
                    fill: m.category === "adjustPeg" ? "#a855f7" : "#38bdf8",
                  }}
                />
              ))}
              <Area
                type="monotone"
                dataKey="reserveRatio"
                stroke="#10b981"
                fill="#10b981"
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
