/**
 * @file useForceAdjustPeg.test.ts
 * @description Tests for the Adjust Peg URL flag parsers (forceAdjustPeg, pretendUnhealthy).
 * @module test
 */

import { describe, it, expect } from "bun:test";
import {
  isForceAdjustPeg,
  readAdjustPegUrlFlags,
  FORCE_ADJUST_PEG_PARAM,
  PRETEND_UNHEALTHY_PARAM,
} from "@/lib/hooks/useForceAdjustPeg";

describe("isForceAdjustPeg", () => {
  it("is true only for forceAdjustPeg=true (or pretendUnhealthy=true)", () => {
    expect(FORCE_ADJUST_PEG_PARAM).toBe("forceAdjustPeg");
    expect(isForceAdjustPeg("?forceAdjustPeg=true")).toBe(true);
    expect(isForceAdjustPeg("forceAdjustPeg=true")).toBe(true);
    expect(isForceAdjustPeg("?a=1&forceAdjustPeg=true&b=2")).toBe(true);
    expect(isForceAdjustPeg("?pretendUnhealthy=true")).toBe(true);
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

describe("readAdjustPegUrlFlags", () => {
  it("reads pretendUnhealthy, which implies force", () => {
    expect(PRETEND_UNHEALTHY_PARAM).toBe("pretendUnhealthy");
    expect(readAdjustPegUrlFlags("?pretendUnhealthy=true")).toEqual({ force: true, pretendUnhealthy: true });
    expect(readAdjustPegUrlFlags("?forceAdjustPeg=true")).toEqual({ force: true, pretendUnhealthy: false });
    expect(readAdjustPegUrlFlags("?forceAdjustPeg=true&pretendUnhealthy=true")).toEqual({
      force: true,
      pretendUnhealthy: true,
    });
    expect(readAdjustPegUrlFlags("?pretendUnhealthy=1")).toEqual({ force: false, pretendUnhealthy: false });
    expect(readAdjustPegUrlFlags("")).toEqual({ force: false, pretendUnhealthy: false });
  });
});
