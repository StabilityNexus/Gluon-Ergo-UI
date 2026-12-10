/**
 * @file walletDisconnect.test.tsx
 * @description Disconnecting must revoke the dApp's authorization in the wallet, so the next
 * connect() lets the user pick a different wallet/address instead of silently reusing the old one.
 * @module test
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { renderHook, act, cleanup, waitFor } from "@testing-library/react";
import React from "react";
import { ErgoProvider, useErgo } from "@/lib/providers/ErgoProvider";
import { setupFakeWallet, teardownFakeWallet } from "./helpers/fakeWallet";

if (typeof globalThis.localStorage === "undefined" && typeof window !== "undefined") {
  (globalThis as { localStorage?: Storage }).localStorage = window.localStorage;
}

describe("ErgoProvider disconnect", () => {
  const origConnector = window.ergoConnector;
  const wrapper = ({ children }: { children: React.ReactNode }) => <ErgoProvider>{children}</ErgoProvider>;

  beforeEach(() => {
    window.localStorage?.clear?.();
  });

  afterEach(() => {
    cleanup();
    teardownFakeWallet(origConnector);
  });

  it("revokes the wallet's authorization and the next connect() waits for the revoke", async () => {
    const calls: string[] = [];
    let authorized = false;
    setupFakeWallet({
      connect: async () => {
        calls.push(authorized ? "connect:reused" : "connect:prompted");
        authorized = true;
        return true;
      },
      isConnected: async () => authorized,
    });
    window.ergoConnector!.nautilus.disconnect = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      calls.push("disconnect");
      authorized = false;
      return true;
    };

    const { result } = renderHook(() => useErgo(), { wrapper });
    await waitFor(() => expect(result.current.isInitialized).toBe(true));

    await act(async () => {
      expect(await result.current.connect("nautilus")).toBe(true);
    });
    expect(result.current.isConnected).toBe(true);
    expect(window.localStorage.getItem("connectedWallet")).toBe("nautilus");

    await act(async () => {
      result.current.disconnect();
    });
    expect(result.current.isConnected).toBe(false);
    expect(window.localStorage.getItem("connectedWallet")).toBeNull();

    await act(async () => {
      expect(await result.current.connect("nautilus")).toBe(true);
    });

    expect(calls).toEqual(["connect:prompted", "disconnect", "connect:prompted"]);
  });

  it("still clears local state when the wallet exposes no disconnect()", async () => {
    setupFakeWallet();
    const { result } = renderHook(() => useErgo(), { wrapper });
    await waitFor(() => expect(result.current.isInitialized).toBe(true));
    await act(async () => {
      await result.current.connect("nautilus");
    });
    expect(result.current.isConnected).toBe(true);

    await act(async () => {
      result.current.disconnect();
    });
    expect(result.current.isConnected).toBe(false);
  });
});
