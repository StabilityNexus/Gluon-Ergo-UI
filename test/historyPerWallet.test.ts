/**
 * @file historyPerWallet.test.ts
 * @description Transaction history records keep the wallet address and the History page list is filtered by it (#157).
 * @module test
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { filterTransactionsByAddress, getDBInstance, IndexedDBService, type TransactionRecord } from "@/lib/utils/indexed-db";
import { syncTransactionsToIndexedDB } from "@/lib/utils/transaction-sync";
import { TransactionListener } from "@/lib/utils/transaction-listener";
import type { NodeService } from "@/lib/utils/node-service";
import { ACTION_TYPES } from "@/lib/constants/token";

if (typeof globalThis.localStorage === "undefined" && typeof window !== "undefined") {
  (globalThis as { localStorage?: Storage }).localStorage = window.localStorage;
}

const KEY = "gluon_pending_transactions";
const WALLET_A = "9walletAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const WALLET_B = "9walletBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

const preState = { erg: "10", gau: "0", gauc: "0", timestamp: 1 };
const expectedChanges = { erg: "-1", gau: "1", gauc: "1", fees: "-1" };

function record(id: string, address?: string): TransactionRecord {
  return {
    id,
    timestamp: 1,
    actionType: ACTION_TYPES.FISSION,
    status: "pending",
    address,
    preState: { erg: "10", gau: "0", gauc: "0" },
    expectedChanges,
    retryCount: 0,
  };
}

function capturingDB(db: IndexedDBService): TransactionRecord[] {
  const saved: TransactionRecord[] = [];
  db.init = async () => {};
  db.getTransaction = async () => null;
  db.saveTransaction = async (tx) => {
    saved.push(tx);
  };
  return saved;
}

beforeEach(() => localStorage.removeItem(KEY));
afterEach(() => localStorage.removeItem(KEY));

describe("transaction history per wallet (#157)", () => {
  it("shows a wallet only its own records, plus old records saved without an address", () => {
    const records = [record("tx-a", WALLET_A), record("tx-b", WALLET_B), record("tx-old")];
    expect(filterTransactionsByAddress(records, WALLET_B).map((r) => r.id)).toEqual(["tx-b", "tx-old"]);
    expect(filterTransactionsByAddress(records, WALLET_A).map((r) => r.id)).toEqual(["tx-a", "tx-old"]);
  });

  it("saveUpTransaction stores the wallet address with the pending transaction", () => {
    const listener = new TransactionListener({} as NodeService);
    (listener as unknown as { startListening: () => void }).startListening = () => {};
    listener.saveUpTransaction("tx-a", ACTION_TYPES.FISSION, preState, expectedChanges, WALLET_A);
    expect(JSON.parse(localStorage.getItem(KEY)!)["tx-a"].address).toBe(WALLET_A);
  });

  it("migrateFromLocalStorage and syncTransactionsToIndexedDB copy the address into the record", async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        "tx-a": {
          txHash: "tx-a",
          timestamp: 1,
          actionType: ACTION_TYPES.FISSION,
          address: WALLET_A,
          preTransactionState: preState,
          expectedChanges,
          isConfirmed: false,
          isWalletUpdated: false,
          retryCount: 0,
        },
      })
    );

    const migrator = new IndexedDBService();
    const migrated = capturingDB(migrator);
    await migrator.migrateFromLocalStorage(KEY);
    expect(migrated.map((r) => r.address)).toEqual([WALLET_A]);

    // syncTransactionsToIndexedDB uses the shared instance; stub it on the instance and remove the stubs afterwards
    const singleton = getDBInstance() as unknown as Record<string, unknown>;
    try {
      const synced = capturingDB(getDBInstance());
      await syncTransactionsToIndexedDB();
      expect(synced.map((r) => r.address)).toEqual([WALLET_A]);
    } finally {
      delete singleton.init;
      delete singleton.getTransaction;
      delete singleton.saveTransaction;
    }
  });
});
