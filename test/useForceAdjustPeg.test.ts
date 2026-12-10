/**
 * @file useForceAdjustPeg.test.ts
 * @description Tests for the forceAdjustPeg URL flag parser.
 * @module test
 */

import { describe, it, expect } from "bun:test";
import { isForceAdjustPeg, FORCE_ADJUST_PEG_PARAM } from "@/lib/hooks/useForceAdjustPeg";

describe("isForceAdjustPeg", () => {
  it("is true only for forceAdjustPeg=true", () => {
    expect(FORCE_ADJUST_PEG_PARAM).toBe("forceAdjustPeg");
    expect(isForceAdjustPeg("?forceAdjustPeg=true")).toBe(true);
    expect(isForceAdjustPeg("forceAdjustPeg=true")).toBe(true);
    expect(isForceAdjustPeg("?a=1&forceAdjustPeg=true&b=2")).toBe(true);
  });

  it("is false for other values, other parameters, and empty input", () => {
    expect(isForceAdjustPeg("?forceAdjustPeg=1")).toBe(false);
    expect(isForceAdjustPeg("?forceAdjustPeg=TRUE")).toBe(false);
    expect(isForceAdjustPeg("?forceAdjustPeg=false")).toBe(false);
    expect(isForceAdjustPeg("?forceAdjustPeg")).toBe(false);
    expect(isForceAdjustPeg("?other=true")).toBe(false);
    expect(isForceAdjustPeg("")).toBe(false);
    expect(isForceAdjustPeg(undefined)).toBe(false);
    expect(isForceAdjustPeg(null)).toBe(false);
  });
});
