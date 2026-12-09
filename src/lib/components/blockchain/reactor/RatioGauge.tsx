/**
 * @file RatioGauge.tsx
 * @description Shared accessible gauge bar component for Reserve Ratio and Fusion Ratio q.
 * @module lib/components/blockchain/reactor
 */

import React from "react";
import { cn } from "@/lib/utils/utils";

export interface RatioGaugeProps {
  label: string;
  valueText: string;
  min: number;
  max: number;
  valueNow: number;
  ariaLabel: string;
  ariaValueText: string;
  fillPercent: number;
  bandStartPercent: number;
  bandEndPercent: number;
  minLabel: string;
  bandLabel: string;
  maxLabel: string;
  healthy: boolean;
  valid?: boolean;
  testId?: string;
}

/**
 * Accessible ratio gauge (`role="meter"`) rendering a bounded horizontal scale,
 * shaded healthy range band with boundary ticks, filled indicator, and scale legend.
 */
export function RatioGauge({
  label,
  valueText,
  min,
  max,
  valueNow,
  ariaLabel,
  ariaValueText,
  fillPercent,
  bandStartPercent,
  bandEndPercent,
  minLabel,
  bandLabel,
  maxLabel,
  healthy,
  valid = true,
  testId,
}: RatioGaugeProps) {
  const clampedFill = Math.min(100, Math.max(0, fillPercent));
  const bandWidth = Math.max(0, bandEndPercent - bandStartPercent);

  return (
    <div className="space-y-2" data-testid={testId}>
      <div className="flex items-baseline justify-between text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-semibold text-foreground">{valueText}</span>
      </div>
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {`${label}: ${ariaValueText}`}
      </span>

      <div
        role="meter"
        aria-label={ariaLabel}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={valueNow}
        aria-valuetext={ariaValueText}
        className="relative h-3 w-full overflow-hidden rounded-full bg-muted"
      >
        {/* Healthy band */}
        <div
          className="absolute inset-y-0 bg-emerald-500/20"
          style={{
            left: `${bandStartPercent}%`,
            width: `${bandWidth}%`,
          }}
        />

        {/* Current value fill */}
        {valid && (
          <div
            className={cn(
              "relative h-full rounded-full transition-all",
              healthy ? "bg-emerald-500" : "bg-amber-500"
            )}
            style={{ width: `${clampedFill}%` }}
          />
        )}

        {/* Healthy band boundary ticks */}
        <div
          className="absolute inset-y-0 w-0.5 bg-foreground/60"
          style={{ left: `${bandStartPercent}%` }}
        />
        <div
          className="absolute inset-y-0 w-0.5 bg-foreground/60"
          style={{ left: `${bandEndPercent}%` }}
        />
      </div>

      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{minLabel}</span>
        <span>{bandLabel}</span>
        <span>{maxLabel}</span>
      </div>
    </div>
  );
}
