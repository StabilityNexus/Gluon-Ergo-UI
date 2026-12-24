/**
 * @file historyPerWalletPage.test.tsx
 * @description The History page waits for the wallet address and lists only that wallet's records (#157).
 * @module test
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import React from "react";
import { render, screen, fireEvent, waitFor, act, cleanup } from "@testing-library/react";
import { ErgoProvider, useErgo } from "@/lib/providers/ErgoProvider";
import { getDBInstance, type TransactionRecord } from "@/lib/utils/indexed-db";
import { ACTION_TYPES } from "@/lib/constants/token";
import TransactionHistory from "@/pages/history";
import { setupFakeWallet, teardownFakeWallet } from "./helpers/fakeWallet";

if (typeof globalThis.localStorage === "undefined" && typeof window !== "undefined") {
  (globalThis as { localStorage?: Storage }).localStorage = window.localStorage;
}

// The card shows the first and last 8 characters of the id, so the tail names the owner and index
function record(owner: "AAAA" | "BBBB" | "OLDD", index: number, address?: string): TransactionRecord {
  return {
    id: `${owner}${"0".repeat(48)}${owner}-${String(index).padStart(3, "0")}`,
    timestamp: 1_700_000_000_000 + index,
    actionType: ACTION_TYPES.FISSION,
    status: "confirmed",
    address,
    preState: { erg: "10", gau: "0", gauc: "0" },
    expectedChanges: { erg: "-1", gau: "1", gauc: "1", fees: "-1" },
    retryCount: 0,
  };
}

const WALLET_A = "9walletAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const WALLET_B = "9walletBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const RECORDS = [
  ...Array.from({ length: 25 }, (_, i) => record("AAAA", i + 1, WALLET_A)),
  ...Array.from({ length: 3 }, (_, i) => record("BBBB", i + 1, WALLET_B)),
  record("OLDD", 1),
];

const shown = (owner: string) => screen.queryAllByText(new RegExp(`\\.\\.\\.${owner}-\\d{3}$`)).length;

function WalletButtons() {
  const { connect, disconnect } = useErgo();
  return (
    <>
      <button type="button" onClick={() => void connect("nautilus")}>
        test-connect
      </button>
      <button type="button" onClick={disconnect}>
        test-disconnect
      </button>
    </>
  );
}

describe("History page per wallet (#157)", () => {
  const origConnector = window.ergoConnector;
  const origSetInterval = globalThis.setInterval;
  const db = getDBInstance() as unknown as Record<string, unknown>;
  const timers: ReturnType<typeof setInterval>[] = [];
  let loads = 0;

  beforeEach(() => {
    window.localStorage?.clear?.();
    loads = 0;
    db.init = async () => {};
    db.migrateFromLocalStorage = async () => {};
    db.getAllTransactions = async () => {
      loads++;
      return RECORDS.map((r) => ({ ...r }));
    };
    // initializeTransactionSync starts a 30s interval; keep its id so the test can stop it
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
      const id = origSetInterval(...args);
      timers.push(id);
      return id;
    }) as typeof setInterval;
  });

  afterEach(() => {
    cleanup();
    globalThis.setInterval = origSetInterval;
    timers.splice(0).forEach((id) => clearInterval(id));
    delete db.init;
    delete db.migrateFromLocalStorage;
    delete db.getAllTransactions;
    teardownFakeWallet(origConnector);
  });

  it("shows nothing before the address resolves and resets to page 1 with the new wallet's records", async () => {
    let connected = false;
    let resolveA: (address: string) => void = () => {};
    let address: Promise<string> = new Promise((resolve) => (resolveA = resolve));
    setupFakeWallet({
      getChangeAddress: () => address,
      connect: async () => (connected = true),
      isConnected: async () => connected,
    });

    render(
      <ErgoProvider>
        <WalletButtons />
        <TransactionHistory />
      </ErgoProvider>
    );

    // Connect as wallet A, but hold its address lookup
    fireEvent.click(screen.getByText("test-connect"));
    await waitFor(() => expect(screen.getByText("Loading transactions...")).toBeTruthy());
    expect(loads).toBe(0);
    expect(shown("AAAA") + shown("BBBB") + shown("OLDD")).toBe(0);

    await act(async () => resolveA(WALLET_A));
    await waitFor(() => expect(shown("AAAA")).toBe(20));
    expect(shown("BBBB")).toBe(0);

    // Go to page 2 of wallet A's 26 records (25 own + 1 legacy)
    fireEvent.click(screen.getByText("Next"));
    await waitFor(() => expect(screen.getByText(/Showing 21-26 of\s+26 transactions/)).toBeTruthy());
    expect(shown("AAAA")).toBe(5);
    expect(shown("OLDD")).toBe(1);

    // Switch to wallet B
    fireEvent.click(screen.getByText("test-disconnect"));
    await waitFor(() => expect(screen.getByText("Connect your wallet to view transaction history")).toBeTruthy());
    address = Promise.resolve(WALLET_B);
    fireEvent.click(screen.getByText("test-connect"));

    await waitFor(() => expect(shown("BBBB")).toBe(3));
    expect(shown("OLDD")).toBe(1);
    expect(shown("AAAA")).toBe(0);
    expect(screen.queryByText(/Showing \d+-\d+ of/)).toBeNull();
  });
});
