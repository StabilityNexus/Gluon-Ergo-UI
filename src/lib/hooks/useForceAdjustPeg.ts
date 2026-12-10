/**
 * @file useForceAdjustPeg.ts
 * @description Reads the Adjust Peg testing URL flags:
 * - `forceAdjustPeg=true` shows the Adjust Peg card and lets the transaction be built and submitted even
 *   while the reactor is healthy;
 * - `pretendUnhealthy=true` does the same, and also shows the card's text as if the reactor were outside
 *   its healthy range (to preview that text while the reactor is healthy).
 * @module lib/hooks
 */

import { useEffect, useState } from "react";

export const FORCE_ADJUST_PEG_PARAM = "forceAdjustPeg";
export const PRETEND_UNHEALTHY_PARAM = "pretendUnhealthy";

export interface AdjustPegUrlFlags {
  /** Show the card and allow the transaction while healthy. Implied by `pretendUnhealthy`. */
  force: boolean;
  /** Show the card's unhealthy-state text while healthy. */
  pretendUnhealthy: boolean;
}

const NO_FLAGS: AdjustPegUrlFlags = { force: false, pretendUnhealthy: false };

function isFlagSet(params: URLSearchParams, name: string): boolean {
  return params.get(name) === "true";
}

/** Parses the Adjust Peg flags from `search` (a query string such as `window.location.search`). */
export function readAdjustPegUrlFlags(search: string | undefined | null): AdjustPegUrlFlags {
  if (!search) return NO_FLAGS;
  const params = new URLSearchParams(search);
  const pretendUnhealthy = isFlagSet(params, PRETEND_UNHEALTHY_PARAM);
  return {
    force: pretendUnhealthy || isFlagSet(params, FORCE_ADJUST_PEG_PARAM),
    pretendUnhealthy,
  };
}

/** Whether `search` sets `forceAdjustPeg=true` (or `pretendUnhealthy=true`, which implies it). */
export function isForceAdjustPeg(search: string | undefined | null): boolean {
  return readAdjustPegUrlFlags(search).force;
}

/**
 * Returns the Adjust Peg URL flags after mount.
 * Always unset on the server and during hydration, so server and client markup agree.
 */
export function useAdjustPegUrlFlags(): AdjustPegUrlFlags {
  const [flags, setFlags] = useState<AdjustPegUrlFlags>(NO_FLAGS);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the URL is only readable after mount
    setFlags(readAdjustPegUrlFlags(window.location.search));
  }, []);

  return flags;
}
