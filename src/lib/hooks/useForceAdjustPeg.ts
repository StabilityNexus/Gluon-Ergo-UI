/**
 * @file useForceAdjustPeg.ts
 * @description Reads the `forceAdjustPeg=true` URL flag, which shows the Adjust Peg button and lets the
 * transaction be built and submitted even while the reactor is healthy.
 * @module lib/hooks
 */

import { useEffect, useState } from "react";

export const FORCE_ADJUST_PEG_PARAM = "forceAdjustPeg";

/** Whether `search` (a query string such as `window.location.search`) sets `forceAdjustPeg=true`. */
export function isForceAdjustPeg(search: string | undefined | null): boolean {
  if (!search) return false;
  return new URLSearchParams(search).get(FORCE_ADJUST_PEG_PARAM) === "true";
}

/**
 * Returns true after mount when the page URL carries `forceAdjustPeg=true`.
 * Always false on the server and during hydration, so server and client markup agree.
 */
export function useForceAdjustPeg(): boolean {
  const [force, setForce] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the URL is only readable after mount
    setForce(isForceAdjustPeg(window.location.search));
  }, []);

  return force;
}
