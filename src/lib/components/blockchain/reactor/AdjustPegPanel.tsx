/**
 * @file AdjustPegPanel.tsx
 * @description Reactor peg adjustment card providing multi-step guidance, cost calculations, and network interaction.
 * @module lib/components/blockchain/reactor
 */

import React from "react";
import { useGluon } from "@/lib/hooks/useGluon";
import { useAdjustPeg } from "@/lib/hooks/useAdjustPeg";
import { useAdjustPegUrlFlags } from "@/lib/hooks/useForceAdjustPeg";
import { Q_BAND_MIDPOINT } from "@/lib/functions/reactor/forceAdjustPeg";
import { openWalletConnector } from "@/lib/components/blockchain/connector/WalletConnector";
import { useErgo } from "@/lib/providers/ErgoProvider";
import { formatUnits } from "@/lib/utils/amounts";
import { Card } from "@/lib/components/ui/card";
import { Button } from "@/lib/components/ui/button";
import { cn } from "@/lib/utils/utils";

const MULTI_STEP_NOTE =
  "Each Adjust Peg transaction changes the fusion ratio by 1%. Multiple transactions may be necessary to restore the reactor to a healthy state.";

export interface AdjustPegPanelProps {
  networkBlocked?: boolean;
  /** Show the panel and allow the transaction even while the reactor is healthy. Defaults to the URL flag `forceAdjustPeg=true`. */
  force?: boolean;
  /** Show the unhealthy-state text while the reactor is healthy (implies `force`). Defaults to the URL flag `pretendUnhealthy=true`. */
  pretendUnhealthy?: boolean;
  minerFee?: bigint;
  className?: string;
  pollMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * AdjustPegPanel displays peg adjustment guidance when the reactor is unhealthy.
 *
 * Shows the required direction (lowered/raised), needed step count, miner fee cost,
 * and button to submit or recheck steps sequentially.
 *
 * When not visible and no message exists, renders null.
 * When not visible but an info/error message exists (e.g. "The reactor is healthy again..."),
 * renders only the message within a Card container.
 *
 * With `force` (or the URL flag `forceAdjustPeg=true`) the panel also shows while the reactor is healthy,
 * and the button builds and submits the transaction anyway. With `pretendUnhealthy` (or `pretendUnhealthy=true`)
 * it does the same, and its text reads as if the reactor were outside its healthy range.
 *
 * @param props - Presentation and polling configuration.
 * @returns Card component or null.
 */
export function AdjustPegPanel({
  networkBlocked,
  force: forceProp,
  pretendUnhealthy: pretendUnhealthyProp,
  minerFee: minerFeeProp,
  className,
  pollMs,
  timeoutMs,
  sleep,
  now,
}: AdjustPegPanelProps) {
  const { client, snapshot } = useGluon();
  const { isInitialized } = useErgo();
  const urlFlags = useAdjustPegUrlFlags();
  const pretendUnhealthy = pretendUnhealthyProp ?? urlFlags.pretendUnhealthy;
  const force = pretendUnhealthy || (forceProp ?? urlFlags.force);
  const { state, directionText, remainingSteps, message, run } = useAdjustPeg({
    networkBlocked,
    force,
    pollMs,
    timeoutMs,
    sleep,
    now,
  });
  const healthy = snapshot?.healthy === true;
  const pretending = pretendUnhealthy && healthy;
  const forcedWhileHealthy = force && healthy && !pretendUnhealthy;
  // While pretending, show the direction the forced step takes and at least one step.
  const shownDirection: "lowered" | "raised" = pretending
    ? snapshot !== undefined && snapshot.q > Q_BAND_MIDPOINT
      ? "lowered"
      : "raised"
    : directionText;
  const shownSteps = pretending ? Math.max(1, remainingSteps) : remainingSteps;

  const effectiveMinerFee = minerFeeProp ?? client?.minerFee;

  // Render nothing if not visible and no message to display
  if (!state.visible && !message) {
    return null;
  }

  // When panel form is not visible but a message exists, render only the message region
  if (!state.visible && message) {
    return (
      <Card className={cn("p-6", className)}>
        <div
          role={message.kind === "error" ? "alert" : "status"}
          aria-live={message.kind === "error" ? "assertive" : "polite"}
          className={cn(
            "text-sm font-medium",
            message.kind === "error" ? "text-destructive" : "text-green-600 dark:text-green-400"
          )}
        >
          {message.text}
        </div>
      </Card>
    );
  }

  const stepsWord = shownSteps === 1 ? "step" : "steps";
  const stepsLabel = `${shownSteps} ${stepsWord} needed at the current price.`;
  const costAbout =
    effectiveMinerFee !== undefined
      ? ` About ${formatUnits(effectiveMinerFee * BigInt(shownSteps), 9)} ERG for ${shownSteps} ${stepsWord}.`
      : "";

  return (
    <Card className={cn("p-6 space-y-4", className)}>
      <h3 className="text-lg font-semibold text-foreground">Adjust Peg</h3>
      {forcedWhileHealthy ? (
        <p className="text-sm text-muted-foreground" data-testid="adjust-peg-forced-note">
          The reactor is healthy, so no peg adjustment is needed. The <code>forceAdjustPeg</code> URL flag is set:
          the button builds and submits an Adjust Peg transaction anyway, which the contract is expected to reject.
          {" "}{MULTI_STEP_NOTE}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            The reactor is outside its healthy range. Anyone can bring it back by moving the peg factor 1 % per step.
          </p>
          <p className="text-sm text-muted-foreground">{MULTI_STEP_NOTE}</p>
          <p className="text-sm text-foreground">
            The peg factor will be {shownDirection}.
          </p>
          <p className="text-sm text-foreground">
            {stepsLabel}
          </p>
          <p className="text-xs text-muted-foreground">
            Cost: one miner fee per step, paid by you; no protocol fee.{costAbout}
          </p>
        </>
      )}

      {message && (
        <div
          role={message.kind === "error" ? "alert" : "status"}
          aria-live={message.kind === "error" ? "assertive" : "polite"}
          className={cn(
            "text-sm font-medium",
            message.kind === "error" ? "text-destructive" : "text-green-600 dark:text-green-400"
          )}
        >
          {message.text}
        </div>
      )}

      <Button
        type="button"
        disabled={state.disabled || (state.action === "connect" && !isInitialized)}
        onClick={() => {
          if (state.action === "connect") {
            openWalletConnector();
            return;
          }
          void run();
        }}
        className="w-full"
      >
        {state.label}
      </Button>
    </Card>
  );
}
