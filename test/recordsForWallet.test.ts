/**
 * @file recordsForWallet.test.ts
 * @description Unit tests for filtering the history by wallet address.
 * @module test
 */
import { describe, expect, it } from "bun:test";
import { recordsForWallet, type TransactionRecord } from "@/lib/utils/indexed-db";

const record = (id: string, walletAddress?: string) => ({ id, walletAddress }) as TransactionRecord;

describe("recordsForWallet", () => {
  const records = [record("a", "walletA"), record("b", "walletB"), record("old")];

  it("hides the records of other wallets", () => {
    expect(recordsForWallet(records, "walletB").map((tx) => tx.id)).toEqual(["b", "old"]);
  });

  it("shows only unattributed records while the address is unknown", () => {
    expect(recordsForWallet(records, "").map((tx) => tx.id)).toEqual(["old"]);
  });
});
