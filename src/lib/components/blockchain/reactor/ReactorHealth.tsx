/**
 * @file ReactorHealth.tsx
 * @description Ratios and reactor health panel displaying accessible Reserve Ratio and Fusion Ratio q gauges,
 * healthy range status text, and loading/error/stale indicators.
 * @module lib/components/blockchain/reactor
 */

import React from "react";
import type { GluonDeployment, ProtocolSnapshot } from "@stability-nexus/gluon-ergo-sdk";
import { Percent } from "lucide-react";
import {
  bandPosition,
  formatHealthStatusLabel,
  formatQPercent,
  RESERVE_RATIO_MIN,
  reserveRatioGaugeState,
} from "@/lib/functions/reactor/health";
import { deriveReactorErrorMessage } from "@/lib/functions/reactor/availability";
import { Card } from "@/lib/components/ui/card";
import { RatioGauge } from "@/lib/components/blockchain/reactor/RatioGauge";
import { cn } from "@/lib/utils/utils";

export interface ReactorHealthProps {
  snapshot?: ProtocolSnapshot;
  deployment?: GluonDeployment;
  className?: string;
  status?: "loading" | "ready" | "error";
  error?: unknown;
  isRefreshing?: boolean;
}

/**
 * Presentational Ratios & reactor health panel displaying two accessible gauges:
 * 1. Reserve ratio (0% to max(ratio, 200%) scale, ~102%–200% healthy band)
 * 2. Fusion ratio q (0%–100% scale, 50%–98% healthy band) with Healthy / below / above text status
 *
 * Handles loading, initial error (`role="alert"`), and stale retained-snapshot (`role="status"`) states cleanly.
 */
export function ReactorHealth({
  snapshot,
  className,
  status,
  error,
  isRefreshing,
}: ReactorHealthProps) {
  const isStale = Boolean(snapshot && status === "error");

  return (
    <div className={cn("w-full", className)}>
      <Card className="border-border bg-card p-6">
        {!snapshot ? (
          <div className="flex flex-col items-center justify-center py-6 text-center text-muted-foreground">
            {status === "error" ? (
              <p role="alert" className="text-sm text-destructive">
                {deriveReactorErrorMessage(error, isRefreshing)}
              </p>
            ) : (
              <p className="text-sm">Loading reactor data…</p>
            )}
          </div>
        ) : (
          (() => {
            const band = bandPosition(snapshot.q);
            const qPercentText = formatQPercent(snapshot.q);
            const qValueNow = Math.min(100, Math.max(0, Number(qPercentText)));
            const statusLabel = formatHealthStatusLabel(snapshot.q, snapshot.healthy);

            // Clamp and marker positions are computed in bigint math by bandPosition;
            // convert to JS numbers ONLY at the final style values.
            const qFillPercent = Number(band.percent);
            const qMinMarker = Number(band.minPercent);
            const qMaxMarker = Number(band.maxPercent);

            const reserveGauge = reserveRatioGaugeState(snapshot.reserveRatio);

            return (
              <div className="space-y-5" data-testid="ratios-panel">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-2">
                    <Percent className="h-5 w-5 text-primary" />
                    <span className="text-lg font-semibold text-foreground">Ratios</span>
                  </div>
                  <span
                    data-stale={isStale ? "true" : undefined}
                    data-testid="reactor-health-status"
                    className={cn(
                      "inline-flex w-fit items-center rounded-full px-2.5 py-0.5 text-xs font-semibold",
                      isStale
                        ? "bg-muted text-muted-foreground"
                        : snapshot.healthy
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                    )}
                  >
                    {statusLabel}
                  </span>
                </div>

                {isStale && (
                  <p role="status" className="text-xs text-muted-foreground">
                    Last update failed; showing the last known data. Retrying.
                  </p>
                )}

                <div className="space-y-5">
                  <RatioGauge
                    testId="gauge-reserve-ratio"
                    label="Reserve ratio"
                    valueText={reserveGauge.valueText}
                    min={RESERVE_RATIO_MIN}
                    max={reserveGauge.scaleMax}
                    valueNow={reserveGauge.ariaValueNow}
                    ariaLabel={`Reserve ratio is ${reserveGauge.valueText}, healthy band approximately 102% to 200%`}
                    ariaValueText={reserveGauge.valueText}
                    fillPercent={reserveGauge.fillPercent}
                    bandStartPercent={reserveGauge.bandStartPercent}
                    bandEndPercent={reserveGauge.bandEndPercent}
                    minLabel={`${RESERVE_RATIO_MIN}%`}
                    bandLabel="Healthy band: ~102% – 200%"
                    maxLabel={`${reserveGauge.scaleMax}%`}
                    healthy={reserveGauge.healthy}
                    valid={reserveGauge.valid}
                  />

                  <RatioGauge
                    testId="gauge-fusion-ratio"
                    label="Fusion ratio q"
                    valueText={`${qPercentText} %`}
                    min={0}
                    max={100}
                    valueNow={qValueNow}
                    ariaLabel={`Fusion ratio q is ${qPercentText}%, healthy band ${qMinMarker}% to ${qMaxMarker}%, status ${statusLabel}`}
                    ariaValueText={`${qPercentText}% (${statusLabel})`}
                    fillPercent={qFillPercent}
                    bandStartPercent={qMinMarker}
                    bandEndPercent={qMaxMarker}
                    minLabel="0 %"
                    bandLabel={`Healthy band: ${qMinMarker} % – ${qMaxMarker} %`}
                    maxLabel="100 %"
                    healthy={snapshot.healthy}
                  />
                </div>
              </div>
            );
          })()
        )}
      </Card>
    </div>
  );
}
