/**
 * @file CumulativeFeesChart.tsx
 * @description Cumulative protocol fee breakdown chart (Fission, Fusion, Transmutation N->P / P->N,
 * Oracle) with Adjust Peg and Update Treasury event markers.
 * @module lib/components/blocks/dashboard
 */
"use client";

import { useState, useMemo } from "react";
import {
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
  ReferenceLine,
} from "recharts";
import { format as dateFnsFormat } from "date-fns";
import { Loader2 } from "lucide-react";
import { useTheme } from "next-themes";
import { useGluon } from "@/lib/hooks/useGluon";
import { useGluonFeeBreakdown } from "@/lib/hooks/useGluonFeeBreakdown";
import { formatPartialHistoryNotice } from "@/lib/functions/reactor/historyReconstruction";
import { formatVolumeTick } from "@/lib/functions/reactor/dashboard";

type TimeRange = "30D" | "90D" | "ALL";

const RANGE_MS: Record<TimeRange, number> = {
  "30D": 30 * 86_400_000,
  "90D": 90 * 86_400_000,
  ALL: Infinity,
};

export function CumulativeFeesChart() {
  const [range, setRange] = useState<TimeRange>("ALL");
  const { deployment } = useGluon();
  const { points, markers, loading, error, incomplete, incompleteReason, stale } = useGluonFeeBreakdown();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";

  const neutronName = deployment.tokens.neutron.name;
  const protonName = deployment.tokens.proton.name;

  const chartData = useMemo(() => {
    if (range === "ALL" || points.length === 0) return points;
    const latestTs = points[points.length - 1].timestamp;
    const cutoff = latestTs - RANGE_MS[range];
    const inRange = points.filter((p) => p.timestamp >= cutoff);
    return inRange.length > 0 ? inRange : points;
  }, [points, range]);

  const latest = points.length > 0 ? points[points.length - 1] : null;

  return (
    <div className="mt-8 rounded-xl border border-border bg-card p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-lg font-semibold text-foreground">Cumulative Protocol Fees (ERG)</h3>
          {latest && (
            <p className="text-xs text-muted-foreground">
              Total: {latest.total.toFixed(4)} ERG
            </p>
          )}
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
        <div className="flex rounded-lg bg-muted p-0.5" role="group" aria-label="Fee breakdown range">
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
        <div className="flex h-[300px] items-center justify-center gap-2 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" />
          <span className="text-sm">Reconstructing protocol fees…</span>
        </div>
      ) : error && chartData.length === 0 ? (
        <div className="flex h-[300px] items-center justify-center text-sm text-destructive">{error}</div>
      ) : chartData.length === 0 ? (
        <div className="flex h-[300px] items-center justify-center text-sm text-muted-foreground">
          No historical fee data available
        </div>
      ) : (
        <div className="h-[340px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={chartData} margin={{ top: 14, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" opacity={isDark ? 0.15 : 0.08} vertical={false} />
              <XAxis
                dataKey="timestamp"
                type="number"
                domain={["dataMin", "dataMax"]}
                tickFormatter={(v: number) => dateFnsFormat(new Date(v), "MMM d")}
                tick={{ fontSize: 11, fill: isDark ? "rgba(255,255,255,0.45)" : "#6b7280" }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tickFormatter={formatVolumeTick}
                tick={{ fontSize: 11, fill: isDark ? "rgba(255,255,255,0.45)" : "#6b7280" }}
                axisLine={false}
                tickLine={false}
                width={56}
              />
              <Tooltip
                labelFormatter={(v) => dateFnsFormat(new Date(Number(v)), "MMM d, yyyy HH:mm")}
                formatter={(v, name) => [`${Number(v).toFixed(4)} ERG`, String(name)]}
                contentStyle={{
                  borderRadius: "8px",
                  border: "1px solid rgba(255,255,255,0.1)",
                  background: isDark ? "#1e1e1e" : "#ffffff",
                }}
              />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              {markers.map((m) => (
                <ReferenceLine
                  key={`${m.category}-${m.height}`}
                  x={m.timestamp}
                  stroke={m.category === "adjustPeg" ? "#a855f7" : "#38bdf8"}
                  strokeDasharray="3 3"
                  label={{
                    value: m.category === "adjustPeg" ? "Adjust Peg" : "Update Treasury",
                    position: "top",
                    fontSize: 10,
                    fill: m.category === "adjustPeg" ? "#a855f7" : "#38bdf8",
                  }}
                />
              ))}
              <Area type="monotone" dataKey="fission" stackId="exact" name="Fission" stroke="#10b981" fill="#10b981" fillOpacity={0.25} />
              <Area type="monotone" dataKey="fusion" stackId="exact" name="Fusion" stroke="#3b82f6" fill="#3b82f6" fillOpacity={0.25} />
              <Area type="monotone" dataKey="oracle" stackId="exact" name="Oracle" stroke="#f59e0b" fill="#f59e0b" fillOpacity={0.25} />
              <Line
                type="monotone"
                dataKey="transmuteNeutronToProton"
                name={`Transmutation (${neutronName} → ${protonName})`}
                stroke="#a78bfa"
                strokeDasharray="4 4"
                dot={false}
              />
              <Line
                type="monotone"
                dataKey="transmuteProtonToNeutron"
                name={`Transmutation (${protonName} → ${neutronName})`}
                stroke="#f472b6"
                strokeDasharray="4 4"
                dot={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
