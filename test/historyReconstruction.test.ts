/**
 * @file historyReconstruction.test.ts
 * @description Tests for v3 Explorer box decoding, nearest-oracle matching, transition
 * classification (Fission, Fusion, Beta Decay +/-, Adjust Peg, Update Treasury), and fee reconstruction.
 * @module test
 */

import { describe, it, expect } from "bun:test";
import {
  math,
  reactorRegisters,
  type ReactorState,
} from "@stability-nexus/gluon-ergo-sdk";
import {
  adaptExplorerBox,
  buildHistoricalSnapshots,
  classifyTransition,
  decodeExplorerOraclePoint,
  decodeExplorerReactorBox,
  findNearestOraclePrice,
  reconstructHistoryAndFees,
  type ExplorerBox,
} from "@/lib/functions/reactor/historyReconstruction";
import { syntheticGoldDeployment } from "./setup";

function makeExplorerReactorBox(
  state: ReactorState,
  height: number,
  txId: string,
  boxId: string
): ExplorerBox {
  const regs = reactorRegisters(state);
  return {
    boxId,
    transactionId: txId,
    creationHeight: height,
    value: state.value.toString(),
    ergoTree: syntheticGoldDeployment.ergoTree,
    assets: [
      { tokenId: syntheticGoldDeployment.tokens.nft.id, amount: "1" },
      { tokenId: syntheticGoldDeployment.tokens.neutron.id, amount: state.neutrons.toString() },
      { tokenId: syntheticGoldDeployment.tokens.proton.id, amount: state.protons.toString() },
    ],
    additionalRegisters: {
      R4: { serializedValue: regs.R4, sigmaType: "(Long, Long)" },
      R5: { serializedValue: regs.R5, sigmaType: "Coll[Byte]" },
      R6: { serializedValue: regs.R6, sigmaType: "(Long, Long)" },
      R7: { serializedValue: regs.R7, sigmaType: "Coll[Long]" },
      R8: { serializedValue: regs.R8, sigmaType: "Coll[Long]" },
      R9: { serializedValue: regs.R9, sigmaType: "(Long, Long)" },
    },
  };
}

function makeInitialState(): ReactorState {
  const minFee = syntheticGoldDeployment.minFee;
  const reserve = 1_000_000_000_000n; // 1000 ERG
  const oracleNano = 1_500_000_000_000n;
  const pegFactor = 1_000_000n;
  const targetPrice = math.adjustedPrice(oracleNano, pegFactor);
  const { neutrons, protons } = math.genesisSupplies(reserve, targetPrice);

  return {
    value: reserve + minFee,
    neutrons: syntheticGoldDeployment.tokens.neutron.emission - neutrons,
    protons: syntheticGoldDeployment.tokens.proton.emission - protons,
    totalNeutrons: syntheticGoldDeployment.tokens.neutron.emission,
    totalProtons: syntheticGoldDeployment.tokens.proton.emission,
    treasury: "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
    devFeeRepaid: 0n,
    maxDevFee: 100_000_000_000n,
    volumePlus: Array(14).fill(0n),
    volumeMinus: Array(14).fill(0n),
    lastBucketBlock: 1_200_000n,
    pegFactor,
  };
}

describe("B5 historyReconstruction", () => {
  const oraclePoints = [
    { height: 1_200_000, price: 1_500_000_000_000n },
    { height: 1_200_050, price: 1_520_000_000_000n },
  ];

  it("adapts Explorer registers and decodes v3 reactor box via SDK readReactor", () => {
    const s0 = makeInitialState();
    const explorerBox = makeExplorerReactorBox(s0, 1_200_005, "tx-0", "box-0");
    const adapted = adaptExplorerBox(explorerBox);
    expect(typeof adapted.additionalRegisters.R4).toBe("string");

    const decoded = decodeExplorerReactorBox(explorerBox, syntheticGoldDeployment);
    expect(decoded).not.toBeNull();
    expect(decoded?.state.pegFactor).toBe(1_000_000n);
    expect(decoded?.state.value).toBe(s0.value);
  });

  it("decodes oracle box and matches nearest oracle price by height", () => {
    const oracleBox: ExplorerBox = {
      boxId: "oracle-1",
      transactionId: "otx-1",
      creationHeight: 1_200_010,
      value: "1000000",
      assets: [{ tokenId: syntheticGoldDeployment.oraclePoolNft, amount: "1" }],
      additionalRegisters: {
        R4: { serializedValue: "058084af5f", sigmaType: "Long" }, // 100_000_000 in ZigZag/VLQ
      },
    };
    const decoded = decodeExplorerOraclePoint(oracleBox);
    expect(decoded).not.toBeNull();
    expect(decoded?.price).toBeGreaterThan(0n);

    expect(findNearestOraclePrice(oraclePoints, 1_199_999)).toBe(0n);
    expect(findNearestOraclePrice(oraclePoints, 1_200_010)).toBe(1_500_000_000_000n);
    expect(findNearestOraclePrice(oraclePoints, 1_200_045)).toBe(1_500_000_000_000n);
    expect(findNearestOraclePrice(oraclePoints, 1_200_050)).toBe(1_520_000_000_000n);
    expect(findNearestOraclePrice([], 1_200_010)).toBe(0n);
  });

  it("classifies and reconstructs fees for Fission, Fusion, Beta Decay +/-, Adjust Peg, and Update Treasury", () => {
    const minFee = syntheticGoldDeployment.minFee;
    const oracleNano = 1_500_000_000_000n;

    const s0 = makeInitialState();
    const s1 = math.fission(s0, minFee, 100_000_000_000n, false).next;
    const s2 = math.fusion(s1, minFee, 50_000_000_000n, false).next;
    const s3 = math.betaDecayPlus(s2, minFee, oracleNano, 10_000_000n, 1_200_030, false).next;
    const s4 = math.betaDecayMinus(s3, minFee, oracleNano, 10_000_000n, 1_200_040, false).next;

    // Hand-built Adjust Peg box (only pegFactor changes)
    const s5: ReactorState = {
      ...s4,
      pegFactor: (s4.pegFactor * 99n) / 100n,
    };

    // Hand-built Update Treasury box (only treasury changes)
    const s6: ReactorState = {
      ...s5,
      treasury: "03c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
    };

    expect(classifyTransition(s0, s1)).toBe("fission");
    expect(classifyTransition(s1, s2)).toBe("fusion");
    expect(classifyTransition(s2, s3)).toBe("transmuteProtonToNeutron");
    expect(classifyTransition(s3, s4)).toBe("transmuteNeutronToProton");
    expect(classifyTransition(s4, s5)).toBe("adjustPeg");
    expect(classifyTransition(s5, s6)).toBe("updateTreasury");

    const boxes: ExplorerBox[] = [
      makeExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0"),
      makeExplorerReactorBox(s1, 1_200_010, "tx-1", "box-1"),
      makeExplorerReactorBox(s2, 1_200_020, "tx-2", "box-2"),
      makeExplorerReactorBox(s3, 1_200_030, "tx-3", "box-3"),
      makeExplorerReactorBox(s4, 1_200_040, "tx-4", "box-4"),
      makeExplorerReactorBox(s5, 1_200_050, "tx-5", "box-5"),
      makeExplorerReactorBox(s6, 1_200_060, "tx-6", "box-6"),
    ];

    const { transitions, points, markers } = reconstructHistoryAndFees(
      boxes,
      oraclePoints,
      syntheticGoldDeployment,
      1_200_060,
      1_700_000_000_000
    );

    expect(transitions.map((t) => t.category)).toEqual([
      "fission",
      "fusion",
      "transmuteProtonToNeutron",
      "transmuteNeutronToProton",
      "adjustPeg",
      "updateTreasury",
    ]);

    // Fission & Fusion have positive dev/dilution fees, zero oracle fee
    expect(transitions[0].devFeeErg).toBeGreaterThan(0);
    expect(transitions[0].dilutionValueErg).toBeGreaterThan(0);
    expect(transitions[0].oracleFeeErg).toBe(0);

    expect(transitions[1].devFeeErg).toBeGreaterThan(0);
    expect(transitions[1].dilutionValueErg).toBeGreaterThan(0);
    expect(transitions[1].oracleFeeErg).toBe(0);

    // Transmutations have oracle fee and isEstimate = true
    expect(transitions[2].oracleFeeErg).toBeGreaterThan(0);
    expect(transitions[2].isEstimate).toBe(true);
    expect(transitions[3].oracleFeeErg).toBeGreaterThan(0);
    expect(transitions[3].isEstimate).toBe(true);

    // Adjust Peg & Update Treasury carry zero fees and emit markers
    expect(transitions[4].totalFeeErg).toBe(0);
    expect(transitions[5].totalFeeErg).toBe(0);
    expect(markers).toHaveLength(2);
    expect(markers[0].category).toBe("adjustPeg");
    expect(markers[1].category).toBe("updateTreasury");

    // Cumulative points monotonically increase
    expect(points).toHaveLength(6);
    expect(points[5].total).toBeGreaterThan(points[0].total);
    expect(points[5].oracle).toBeGreaterThan(0);

    // Snapshots price each box with its own pegFactor & nearest oracle
    const built = buildHistoricalSnapshots(
      boxes,
      oraclePoints,
      syntheticGoldDeployment,
      1_200_060,
      1_700_000_000_000
    );
    expect(built.incomplete).toBe(false);
    expect(built.snapshots).toHaveLength(7);
    expect(built.snapshots[0].reserveRatioPct).not.toBeNull();
    expect(built.snapshots[4].pegFactor).toBe(Number(s4.pegFactor));
    expect(built.snapshots[5].pegFactor).toBe(Number(s5.pegFactor));
  });

  it("sorts by globalIndex and flags incomplete=true on spentTransactionId gap", () => {
    const minFee = syntheticGoldDeployment.minFee;
    const s0 = makeInitialState();
    const s1 = math.fission(s0, minFee, 100_000_000_000n, false).next;
    const s2 = math.fission(s1, minFee, 50_000_000_000n, false).next;

    const b0: ExplorerBox = {
      ...makeExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0"),
      globalIndex: 100,
      spentTransactionId: "tx-1",
    };
    const b1: ExplorerBox = {
      ...makeExplorerReactorBox(s1, 1_200_010, "tx-1", "box-1"),
      globalIndex: 200,
      spentTransactionId: "tx-missing",
    };
    const b2: ExplorerBox = {
      ...makeExplorerReactorBox(s2, 1_200_020, "tx-2", "box-2"),
      globalIndex: 300,
      spentTransactionId: null,
    };

    // Pass out-of-order to verify globalIndex sorting
    const res = reconstructHistoryAndFees(
      [b2, b0, b1],
      oraclePoints,
      syntheticGoldDeployment,
      1_200_020,
      1_700_000_000_000
    );
    expect(res.incomplete).toBe(true);
    expect(res.transitions).toHaveLength(1);
    expect(res.transitions[0].txId).toBe("tx-1");

    const snapRes = buildHistoricalSnapshots(
      [b2, b0, b1],
      oraclePoints,
      syntheticGoldDeployment,
      1_200_020,
      1_700_000_000_000
    );
    expect(snapRes.incomplete).toBe(true);
    expect(snapRes.snapshots).toHaveLength(2);
  });
});
