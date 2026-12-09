/**
 * @file historyReconstruction.test.ts
 * @description Tests for v3 Explorer box decoding, nearest-oracle matching, transition
 * classification (Fission, Fusion, Beta Decay +/-, Adjust Peg, Update Treasury), and fee reconstruction.
 * @module test
 */

import { describe, it, expect } from "bun:test";
import {
  math,
  readReactor,
  reactorRegisters,
  type ReactorState,
} from "@stability-nexus/gluon-ergo-sdk";
import {
  computeLastGlobalIndex,
  fetchAllBoxesByTokenPaginated,
  fetchDeploymentHistoryInputs,
  fetchOraclePointsSince,
  fetchWithRetry,
  parseExplorerJson,
} from "@/lib/functions/reactor/explorerHistory";
import {
  adaptExplorerBox,
  buildHistoricalSnapshots,
  classifyTransition,
  decodeExplorerOraclePoint,
  decodeExplorerReactorBox,
  decodeExplorerReactorBoxResult,
  findNearestOraclePrice,
  formatDecodeError,
  formatPartialHistoryNotice,
  orderAndCheckContinuity,
  reconstructHistoryAndFees,
  reconstructTransitionFee,
  selectReactorBoxes,
  type ExplorerBox,
} from "@/lib/functions/reactor/historyReconstruction";
import { syntheticGoldDeployment } from "./setup";

/**
 * SYNTHETIC FIXTURE HELPER: builds an Ergo Explorer v1-shaped box from SDK state
 * using reactorRegisters() and reactorAssets(). Replace with recorded mainnet JSON
 * fixtures once a v3 reactor is bootstrapped.
 */
function makeSyntheticExplorerReactorBox(
  state: ReactorState,
  height: number,
  txId: string,
  boxId: string,
  globalIndex: number = height * 10,
  spentTransactionId: string | null = null
): ExplorerBox {
  const regs = reactorRegisters(state);
  const assets = [
    { tokenId: syntheticGoldDeployment.tokens.nft.id, amount: 1n },
    { tokenId: syntheticGoldDeployment.tokens.neutron.id, amount: state.neutrons },
    { tokenId: syntheticGoldDeployment.tokens.proton.id, amount: state.protons },
  ];
  const tokenMeta = [
    syntheticGoldDeployment.tokens.nft,
    syntheticGoldDeployment.tokens.neutron,
    syntheticGoldDeployment.tokens.proton,
  ];

  const rawObj = {
    boxId,
    transactionId: txId,
    creationHeight: height,
    settlementHeight: height,
    globalIndex,
    spentTransactionId,
    value: "__VALUE__",
    ergoTree: syntheticGoldDeployment.ergoTree,
    assets: assets.map((a, index) => ({
      tokenId: a.tokenId,
      index,
      amount: `__AMOUNT_${index}__`,
      name: tokenMeta[index]?.name ?? null,
      decimals: tokenMeta[index]?.decimals ?? 0,
      type: "EIP-004",
    })),
    additionalRegisters: {
      R4: { serializedValue: regs.R4, sigmaType: "(Long, Long)", renderedValue: `[${state.totalNeutrons}, ${state.totalProtons}]` },
      R5: { serializedValue: regs.R5, sigmaType: "Coll[Byte]", renderedValue: state.treasury },
      R6: { serializedValue: regs.R6, sigmaType: "(Long, Long)", renderedValue: `[${state.devFeeRepaid}, ${state.maxDevFee}]` },
      R7: { serializedValue: regs.R7, sigmaType: "Coll[Long]", renderedValue: `[${state.volumePlus.join(",")}]` },
      R8: { serializedValue: regs.R8, sigmaType: "Coll[Long]", renderedValue: `[${state.volumeMinus.join(",")}]` },
      R9: { serializedValue: regs.R9, sigmaType: "(Long, Long)", renderedValue: `[${state.lastBucketBlock}, ${state.pegFactor}]` },
    },
  };

  let rawJson = JSON.stringify(rawObj).replace('"__VALUE__"', state.value.toString());
  assets.forEach((a, index) => {
    rawJson = rawJson.replace(`"__AMOUNT_${index}__"`, a.amount.toString());
  });
  return parseExplorerJson<ExplorerBox>(rawJson);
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

  it("adapts Explorer registers and round-trips through SDK readReactor, including > 2^53 amounts", () => {
    const s0 = makeInitialState();
    const explorerBox = makeSyntheticExplorerReactorBox(s0, 1_200_005, "tx-0", "box-0", 10);
    const adapted = adaptExplorerBox(explorerBox);
    expect(typeof adapted.additionalRegisters.R4).toBe("string");

    const decoded = decodeExplorerReactorBox(explorerBox, syntheticGoldDeployment);
    expect(decoded).not.toBeNull();
    expect(decoded?.state.pegFactor).toBe(1_000_000n);
    expect(decoded?.state.value).toBe(s0.value);

    // Lossless JSON parsing for token amounts > 2^53 (Number.MAX_SAFE_INTEGER)
    const hugeAmount = 1_000_000_000_000_000_123n; // loses '123' if parsed as IEEE-754 number
    const highPrecisionState: ReactorState = {
      ...s0,
      neutrons: hugeAmount,
      totalNeutrons: hugeAmount + 1_000_000n,
    };
    const rawBox = makeSyntheticExplorerReactorBox(highPrecisionState, 1_200_006, "tx-big", "box-big", 20);
    const rawJson = JSON.stringify({
      ...rawBox,
      assets: rawBox.assets.map((a, idx) =>
        idx === 1 ? { ...a, amount: "__HUGE__" } : a
      ),
    }).replace('"__HUGE__"', hugeAmount.toString());

    const parsedBox = parseExplorerJson<ExplorerBox>(rawJson);
    const roundTripped = readReactor(adaptExplorerBox(parsedBox), syntheticGoldDeployment);
    expect(roundTripped.state.neutrons).toBe(hugeAmount);
  });

  it("sorts Explorer assets by index ascending so shuffled asset arrays decode to the same state", () => {
    const s0 = makeInitialState();
    const baseBox = makeSyntheticExplorerReactorBox(s0, 1_200_005, "tx-0", "box-0", 10);
    const indexedAssets = baseBox.assets.map((a, idx) => ({ ...a, index: idx }));

    const orders = [
      [0, 1, 2],
      [1, 2, 0], // real Explorer order: neutron (1), proton (2), NFT (0)
      [2, 0, 1],
      [2, 1, 0],
    ];

    for (const order of orders) {
      const shuffled: ExplorerBox = {
        ...baseBox,
        assets: order.map((idx) => indexedAssets[idx]),
      };
      const decoded = decodeExplorerReactorBox(shuffled, syntheticGoldDeployment);
      expect(decoded).not.toBeNull();
      expect(decoded!.state.value).toBe(s0.value);
      expect(decoded!.state.neutrons).toBe(s0.neutrons);
      expect(decoded!.state.protons).toBe(s0.protons);
      expect(decoded!.state.pegFactor).toBe(s0.pegFactor);
    }

    // When an asset lacks `index`, original array order is preserved
    const unindexed = adaptExplorerBox({
      ...baseBox,
      assets: [baseBox.assets[1], baseBox.assets[2], baseBox.assets[0]].map((a) => ({
        tokenId: a.tokenId,
        amount: a.amount,
      })),
    });
    expect(unindexed.assets.map((a) => a.tokenId)).toEqual([
      baseBox.assets[1].tokenId,
      baseBox.assets[2].tokenId,
      baseBox.assets[0].tokenId,
    ]);
  });

  it("parseExplorerJson leaves string contents and decimals untouched while preserving > 2^53 integers", () => {
    const raw = `{
      "name": "Token with \\"amount\\": 123 and \\"value\\": 456",
      "decimalAmount": 12.34,
      "amount": 12.5,
      "sci": 1e5,
      "value": 9007199254740999,
      "assets": [{"tokenId": "abc", "amount": 1000000000000000123}]
    }`;
    const parsed = parseExplorerJson<{
      name: string;
      decimalAmount: number;
      amount: number;
      sci: number;
      value: string;
      assets: Array<{ tokenId: string; amount: string }>;
    }>(raw);

    expect(parsed.name).toBe('Token with "amount": 123 and "value": 456');
    expect(parsed.decimalAmount).toBe(12.34);
    expect(parsed.amount).toBe(12.5);
    expect(parsed.sci).toBe(100000);
    expect(parsed.value).toBe("9007199254740999");
    expect(parsed.assets[0].amount).toBe("1000000000000000123");
  });

  it("parseExplorerJson decodes escaped property names before matching BIGINT_JSON_KEYS", () => {
    const raw = '{"\\u0061mount":9007199254740993,"\\u0076alue":9007199254740995}';
    const parsed = parseExplorerJson<{ amount: string; value: string }>(raw);
    expect(parsed.amount).toBe("9007199254740993");
    expect(parsed.value).toBe("9007199254740995");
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
      makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0", 10, "tx-1"),
      makeSyntheticExplorerReactorBox(s1, 1_200_010, "tx-1", "box-1", 20, "tx-2"),
      makeSyntheticExplorerReactorBox(s2, 1_200_020, "tx-2", "box-2", 30, "tx-3"),
      makeSyntheticExplorerReactorBox(s3, 1_200_030, "tx-3", "box-3", 40, "tx-4"),
      makeSyntheticExplorerReactorBox(s4, 1_200_040, "tx-4", "box-4", 50, "tx-5"),
      makeSyntheticExplorerReactorBox(s5, 1_200_050, "tx-5", "box-5", 60, "tx-6"),
      makeSyntheticExplorerReactorBox(s6, 1_200_060, "tx-6", "box-6", 70, null),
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

    // Independent hand-calculated fees:
    // Fission 100 ERG at devFeeRepaid=0 / maxDevFee=100 ERG:
    //   dev = 100 * 0.005 = 0.5 ERG; dilution = 100 * 0.001 = 0.1 ERG; oracle = 0
    expect(transitions[0].devFeeErg).toBeCloseTo(0.5, 9);
    expect(transitions[0].dilutionValueErg).toBeCloseTo(0.1, 9);
    expect(transitions[0].oracleFeeErg).toBe(0);
    expect(transitions[0].totalFeeErg).toBeCloseTo(0.6, 9);

    // Fusion 50 ERG at devFeeRepaid=0.5 ERG / maxDevFee=100 ERG:
    //   dev = 50 * 0.005 * (99.5 / 100) = 0.24875 ERG
    //   dilution = 50 * (0.005 / 0.995) = 0.251256281 ERG; oracle = 0
    expect(transitions[1].devFeeErg).toBeCloseTo(0.24875, 9);
    expect(transitions[1].dilutionValueErg).toBeCloseTo(0.251256281, 9);
    expect(transitions[1].oracleFeeErg).toBe(0);
    expect(transitions[1].totalFeeErg).toBeCloseTo(0.500006281, 9);

    // Replay check: applying math.fission/fusion/betaDecayPlus/betaDecayMinus to prev state
    // with box delta and chosen oracle price reproduces each decoded box's exact state.
    const decoded = boxes.map((b) => decodeExplorerReactorBox(b, syntheticGoldDeployment)!);
    const replayFission = math.fission(
      decoded[0].state,
      minFee,
      decoded[1].state.value - decoded[0].state.value,
      false
    ).next;
    expect(replayFission).toEqual(decoded[1].state);

    const replayFusion = math.fusion(
      decoded[1].state,
      minFee,
      decoded[1].state.value - decoded[2].state.value,
      false
    ).next;
    expect(replayFusion).toEqual(decoded[2].state);

    const replayBetaPlus = math.betaDecayPlus(
      decoded[2].state,
      minFee,
      findNearestOraclePrice(oraclePoints, decoded[3].height),
      decoded[3].state.protons - decoded[2].state.protons,
      decoded[3].height,
      false
    ).next;
    expect(replayBetaPlus).toEqual(decoded[3].state);

    const replayBetaMinus = math.betaDecayMinus(
      decoded[3].state,
      minFee,
      findNearestOraclePrice(oraclePoints, decoded[4].height),
      decoded[4].state.neutrons - decoded[3].state.neutrons,
      decoded[4].height,
      false
    ).next;
    expect(replayBetaMinus).toEqual(decoded[4].state);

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

    const b0 = makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0", 100, "tx-1");
    const b1 = makeSyntheticExplorerReactorBox(s1, 1_200_000, "tx-1", "box-1", 200, "tx-missing");
    const b2 = makeSyntheticExplorerReactorBox(s2, 1_200_000, "tx-2", "box-2", 300, null);

    // Pass out-of-order to verify globalIndex sorting (same height, distinct globalIndex)
    const res = reconstructHistoryAndFees(
      [b2, b0, b1],
      oraclePoints,
      syntheticGoldDeployment,
      1_200_000,
      1_700_000_000_000
    );
    expect(res.incomplete).toBe(true);
    expect(res.incompleteReason).toContain("continuity gap at box box-1");
    expect(res.incompleteReason).toContain("1 box dropped");
    expect(res.transitions).toHaveLength(1);
    expect(res.transitions[0].txId).toBe("tx-1");

    const snapRes = buildHistoricalSnapshots(
      [b2, b0, b1],
      oraclePoints,
      syntheticGoldDeployment,
      1_200_000,
      1_700_000_000_000
    );
    expect(snapRes.incomplete).toBe(true);
    expect(snapRes.incompleteReason).toContain("continuity gap at box box-1");
    expect(snapRes.incompleteReason).toContain("1 box dropped");
    expect(snapRes.snapshots).toHaveLength(2);
  });

  it("re-fetches last 3 cached boxes on incremental refresh so unspent tip gets spentTransactionId", async () => {
    const minFee = syntheticGoldDeployment.minFee;
    const s0 = makeInitialState();
    const s1 = math.fission(s0, minFee, 100_000_000_000n, false).next;

    // Cached tip had spentTransactionId: null
    const cachedTip = makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0", 100, null);
    const refreshedTip = makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0", 100, "tx-1");
    const newBox = makeSyntheticExplorerReactorBox(s1, 1_200_010, "tx-1", "box-1", 200, null);

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.tokens.nft.id}`)) {
        expect(url).toContain("offset=0");
        return new Response(JSON.stringify({ items: [refreshedTip, newBox] }), { status: 200 });
      }
      if (url.includes("/blocks/headers")) {
        return new Response(JSON.stringify({ items: [{ height: 1_200_010, timestamp: 1_700_000_000_000 }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as typeof fetch;

    const refreshed = await fetchDeploymentHistoryInputs(
      "https://api.ergoplatform.com/api/v1",
      syntheticGoldDeployment,
      mockFetch,
      {
        reactorBoxes: [cachedTip],
        oraclePoints: [{ height: 1_200_000, price: 1_500_000_000_000n }],
        boxCount: 1,
        lastGlobalIndex: computeLastGlobalIndex([cachedTip]),
      }
    );

    const continuity = orderAndCheckContinuity(refreshed.reactorBoxes);
    expect(continuity.incomplete).toBe(false);
    expect(continuity.continuous).toHaveLength(2);
    expect(continuity.continuous[0].spentTransactionId).toBe("tx-1");
  });

  it("uses positive offset (cachedCount - 3) on incremental refresh when 4+ boxes are cached and keeps prefix", async () => {
    const minFee = syntheticGoldDeployment.minFee;
    const s0 = makeInitialState();
    const s1 = math.fission(s0, minFee, 100_000_000_000n, false).next;
    const s2 = math.fission(s1, minFee, 50_000_000_000n, false).next;
    const s3 = math.fission(s2, minFee, 25_000_000_000n, false).next;
    const s4 = math.fission(s3, minFee, 10_000_000_000n, false).next;

    const b0 = makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0", 100, "tx-1");
    const b1 = makeSyntheticExplorerReactorBox(s1, 1_200_010, "tx-1", "box-1", 200, "tx-2");
    const b2 = makeSyntheticExplorerReactorBox(s2, 1_200_020, "tx-2", "box-2", 300, "tx-3");
    const b3Cached = makeSyntheticExplorerReactorBox(s3, 1_200_030, "tx-3", "box-3", 400, null);
    const b3Spent = makeSyntheticExplorerReactorBox(s3, 1_200_030, "tx-3", "box-3", 400, "tx-4");
    const b4 = makeSyntheticExplorerReactorBox(s4, 1_200_040, "tx-4", "box-4", 500, null);

    const requestedOffsets: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.tokens.nft.id}`)) {
        const match = url.match(/offset=(\d+)/);
        if (match) requestedOffsets.push(match[1]);
        expect(url).toContain("offset=1");
        return new Response(JSON.stringify({ items: [b1, b2, b3Spent, b4] }), { status: 200 });
      }
      if (url.includes("/blocks/headers")) {
        return new Response(JSON.stringify({ items: [{ height: 1_200_040, timestamp: 1_700_000_000_000 }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const refreshed = await fetchDeploymentHistoryInputs(
      "https://api.ergoplatform.com/api/v1",
      syntheticGoldDeployment,
      mockFetch,
      {
        reactorBoxes: [b0, b1, b2, b3Cached],
        oraclePoints: [{ height: 1_200_000, price: 1_500_000_000_000n }],
        boxCount: 4,
        lastGlobalIndex: 400,
      }
    );

    expect(requestedOffsets).toEqual(["1"]);
    expect(refreshed.incomplete).toBe(false);
    expect(refreshed.reactorBoxes).toHaveLength(5);
    expect(refreshed.reactorBoxes[0].boxId).toBe("box-0");
    expect(refreshed.reactorBoxes[3].spentTransactionId).toBe("tx-4");
    expect(refreshed.reactorBoxes[4].boxId).toBe("box-4");
  });

  it("refetches from offset 0 when a continuity gap sits before the last 3 cached boxes", async () => {
    const minFee = syntheticGoldDeployment.minFee;
    const s0 = makeInitialState();
    const s1 = math.fission(s0, minFee, 100_000_000_000n, false).next;
    const s2 = math.fission(s1, minFee, 50_000_000_000n, false).next;
    const s3 = math.fission(s2, minFee, 25_000_000_000n, false).next;
    const s4 = math.fission(s3, minFee, 10_000_000_000n, false).next;

    // Cached prefix has a gap between b0 (spent by tx-1) and b1Corrupt (tx-wrong)
    const b0 = makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0", 100, "tx-1");
    const b1Corrupt = makeSyntheticExplorerReactorBox(s1, 1_200_010, "tx-wrong", "box-1-bad", 200, "tx-2");
    const b1Clean = makeSyntheticExplorerReactorBox(s1, 1_200_010, "tx-1", "box-1", 200, "tx-2");
    const b2 = makeSyntheticExplorerReactorBox(s2, 1_200_020, "tx-2", "box-2", 300, "tx-3");
    const b3 = makeSyntheticExplorerReactorBox(s3, 1_200_030, "tx-3", "box-3", 400, "tx-4");
    const b4 = makeSyntheticExplorerReactorBox(s4, 1_200_040, "tx-4", "box-4", 500, null);

    const requestedOffsets: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.tokens.nft.id}`)) {
        const match = url.match(/offset=(\d+)/);
        const offset = match?.[1] ?? "";
        requestedOffsets.push(offset);
        if (offset === "2") {
          return new Response(JSON.stringify({ items: [b2, b3, b4] }), { status: 200 });
        }
        if (offset === "0") {
          return new Response(JSON.stringify({ items: [b0, b1Clean, b2, b3, b4] }), { status: 200 });
        }
      }
      if (url.includes("/blocks/headers")) {
        return new Response(JSON.stringify({ items: [{ height: 1_200_040, timestamp: 1_700_000_000_000 }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const rebuilt = await fetchDeploymentHistoryInputs(
      "https://api.ergoplatform.com/api/v1",
      syntheticGoldDeployment,
      mockFetch,
      {
        reactorBoxes: [b0, b1Corrupt, b2, b3, b4],
        oraclePoints: [{ height: 1_200_000, price: 1_500_000_000_000n }],
        boxCount: 5,
        lastGlobalIndex: 500,
      }
    );

    expect(requestedOffsets).toEqual(["2", "0"]);
    expect(rebuilt.incomplete).toBe(false);
    expect(orderAndCheckContinuity(rebuilt.reactorBoxes).incomplete).toBe(false);
    expect(rebuilt.reactorBoxes.map((b) => b.boxId)).toEqual(["box-0", "box-1", "box-2", "box-3", "box-4"]);
  });

  it("retries HTTP 429/5xx and returns partial pages with incomplete=true on mid-pagination failure", async () => {
    const s0 = makeInitialState();
    const page1Boxes = Array.from({ length: 100 }, (_, i) =>
      makeSyntheticExplorerReactorBox(s0, 1_200_000 + i, `tx-${i}`, `box-${i}`, i + 1)
    );

    // 1. Retries 429 and 503 then succeeds on page 1, then fails 4 times with 502 on page 2
    let page1Attempts = 0;
    let page2Attempts = 0;
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("offset=0")) {
        page1Attempts++;
        if (page1Attempts === 1) return new Response("rate limited", { status: 429 });
        if (page1Attempts === 2) return new Response("unavailable", { status: 503 });
        return new Response(JSON.stringify({ items: page1Boxes }), { status: 200 });
      }
      if (url.includes("offset=100")) {
        page2Attempts++;
        return new Response("bad gateway", { status: 502 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as typeof fetch;

    const result = await fetchAllBoxesByTokenPaginated(
      "https://api.ergoplatform.com/api/v1",
      syntheticGoldDeployment.tokens.nft.id,
      mockFetch,
      0,
      { maxTries: 4, baseDelayMs: 0 }
    );

    expect(page1Attempts).toBe(3);
    expect(page2Attempts).toBe(4);
    expect(result.incomplete).toBe(true);
    expect(result.boxes).toHaveLength(100);
    expect(result.error).toContain("502");
  });

  it("does not retry non-retryable 4xx responses such as 404", async () => {
    let calls = 0;
    const mockFetch = (async () => {
      calls++;
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    await expect(
      fetchWithRetry("https://api.ergoplatform.com/api/v1/boxes/missing", mockFetch, {
        maxTries: 4,
        baseDelayMs: 0,
      })
    ).rejects.toThrow("Explorer HTTP 404");

    expect(calls).toBe(1);
  });

  it("marks oracle pagination incomplete when a subsequent page fails", async () => {
    const s0 = makeInitialState();
    const reactorBox = makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0", 10, null);
    const oraclePage1: ExplorerBox[] = Array.from({ length: 100 }, (_, i) => ({
      boxId: `oracle-${i}`,
      transactionId: `otx-${i}`,
      creationHeight: 1_200_200 - i,
      settlementHeight: 1_200_200 - i,
      value: "1000000",
      assets: [{ tokenId: syntheticGoldDeployment.oraclePoolNft, amount: "1" }],
      additionalRegisters: {
        R4: { serializedValue: "058084af5f", sigmaType: "Long" },
      },
    }));

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.tokens.nft.id}`)) {
        return new Response(JSON.stringify({ items: [reactorBox] }), { status: 200 });
      }
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.oraclePoolNft}`)) {
        if (url.includes("offset=0")) {
          return new Response(JSON.stringify({ items: oraclePage1 }), { status: 200 });
        }
        return new Response("bad gateway", { status: 502 });
      }
      if (url.includes("/blocks/headers")) {
        return new Response(JSON.stringify({ items: [{ height: 1_200_200, timestamp: 1_700_000_000_000 }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const direct = await fetchOraclePointsSince(
      "https://api.ergoplatform.com/api/v1",
      syntheticGoldDeployment.oraclePoolNft,
      1_199_900,
      mockFetch,
      { maxTries: 2, baseDelayMs: 0 }
    );
    expect(direct.complete).toBe(false);
    expect(direct.points).toHaveLength(100);
    expect(direct.error).toContain("502");

    const inputs = await fetchDeploymentHistoryInputs(
      "https://api.ergoplatform.com/api/v1",
      syntheticGoldDeployment,
      mockFetch,
      undefined,
      { maxTries: 2, baseDelayMs: 0 }
    );
    expect(inputs.incomplete).toBe(true);
    expect(inputs.incompleteReason).toContain("oracle prices incomplete");
    expect(inputs.oraclePoints).toHaveLength(100);
    expect(inputs.partialError).toContain("502");
  });

  it("replaces covered oracle interval on incremental refresh (reorg) while keeping older points and preserving cache on failure", async () => {
    const s0 = makeInitialState();
    const reactorBox = makeSyntheticExplorerReactorBox(s0, 1_000, "tx-0", "box-0", 10, null);
    const cachedOracle: Array<{ height: number; price: bigint }> = [
      { height: 950, price: 1_400_000_000_000n },
      { height: 1020, price: 1_500_000_000_000n },
    ];

    const reorgedOracleBox: ExplorerBox = {
      boxId: "oracle-1021",
      transactionId: "otx-1021",
      creationHeight: 1021,
      settlementHeight: 1021,
      value: "1000000",
      assets: [{ tokenId: syntheticGoldDeployment.oraclePoolNft, amount: "1" }],
      additionalRegisters: {
        R4: { serializedValue: "058084af5f", sigmaType: "Long" },
      },
    };

    const successFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.tokens.nft.id}`)) {
        return new Response(JSON.stringify({ items: [reactorBox] }), { status: 200 });
      }
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.oraclePoolNft}`)) {
        return new Response(JSON.stringify({ items: [reorgedOracleBox] }), { status: 200 });
      }
      if (url.includes("/blocks/headers")) {
        return new Response(JSON.stringify({ items: [{ height: 1021, timestamp: 1_700_000_000_000 }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const refreshed = await fetchDeploymentHistoryInputs(
      "https://api.ergoplatform.com/api/v1",
      syntheticGoldDeployment,
      successFetch,
      {
        reactorBoxes: [reactorBox],
        oraclePoints: cachedOracle,
        boxCount: 1,
        lastGlobalIndex: 10,
      }
    );

    expect(refreshed.incomplete).toBe(false);
    // 950 is outside [1020 - 36, ...) so preserved; 1020 is inside the interval so replaced by 1021
    expect(refreshed.oraclePoints.map((p) => p.height)).toEqual([950, 1021]);

    // On oracle fetch failure, cached oracle points remain unchanged
    const failFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.tokens.nft.id}`)) {
        return new Response(JSON.stringify({ items: [reactorBox] }), { status: 200 });
      }
      if (url.includes(`/boxes/byTokenId/${syntheticGoldDeployment.oraclePoolNft}`)) {
        return new Response("server error", { status: 500 });
      }
      if (url.includes("/blocks/headers")) {
        return new Response(JSON.stringify({ items: [{ height: 1021, timestamp: 1_700_000_000_000 }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const failed = await fetchDeploymentHistoryInputs(
      "https://api.ergoplatform.com/api/v1",
      syntheticGoldDeployment,
      failFetch,
      {
        reactorBoxes: [reactorBox],
        oraclePoints: cachedOracle,
        boxCount: 1,
        lastGlobalIndex: 10,
      },
      { maxTries: 1, baseDelayMs: 0 }
    );

    expect(failed.incomplete).toBe(true);
    expect(failed.oraclePoints).toEqual(cachedOracle);
  });

  it("preserves fission/fusion dilution when oracle is missing while zeroing oracle-dependent fees", () => {
    const minFee = syntheticGoldDeployment.minFee;
    const oracleNano = 1_500_000_000_000n;
    const s0 = makeInitialState();
    const s1 = math.fission(s0, minFee, 100_000_000_000n, false).next;
    const s2 = math.fusion(s1, minFee, 50_000_000_000n, false).next;
    const s3 = math.betaDecayPlus(s2, minFee, oracleNano, 10_000_000n, 1_200_030, false).next;

    const d0 = decodeExplorerReactorBox(makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0"), syntheticGoldDeployment)!;
    const d1 = decodeExplorerReactorBox(makeSyntheticExplorerReactorBox(s1, 1_200_010, "tx-1", "box-1"), syntheticGoldDeployment)!;
    const d2 = decodeExplorerReactorBox(makeSyntheticExplorerReactorBox(s2, 1_200_020, "tx-2", "box-2"), syntheticGoldDeployment)!;
    const d3 = decodeExplorerReactorBox(makeSyntheticExplorerReactorBox(s3, 1_200_030, "tx-3", "box-3"), syntheticGoldDeployment)!;

    // 100 ERG fission with no oracle: 0.5 dev + 0.1 dilution = 0.6 ERG total
    const fissionNoOracle = reconstructTransitionFee(d0, d1, 0n, syntheticGoldDeployment, 1_700_000_000_000);
    expect(fissionNoOracle.priceUnavailable).toBe(true);
    expect(fissionNoOracle.isEstimate).toBe(false);
    expect(fissionNoOracle.devFeeErg).toBeCloseTo(0.5, 9);
    expect(fissionNoOracle.dilutionValueErg).toBeCloseTo(0.1, 9);
    expect(fissionNoOracle.oracleFeeErg).toBe(0);
    expect(fissionNoOracle.totalFeeErg).toBeCloseTo(0.6, 9);

    // 50 ERG fusion with no oracle: keeps dev + dilution
    const fusionNoOracle = reconstructTransitionFee(d1, d2, 0n, syntheticGoldDeployment, 1_700_000_000_000);
    expect(fusionNoOracle.priceUnavailable).toBe(true);
    expect(fusionNoOracle.isEstimate).toBe(false);
    expect(fusionNoOracle.devFeeErg).toBeCloseTo(0.24875, 9);
    expect(fusionNoOracle.dilutionValueErg).toBeCloseTo(0.251256281, 9);
    expect(fusionNoOracle.totalFeeErg).toBeCloseTo(0.500006281, 9);

    // Beta decay with no oracle: dev fee only
    const betaNoOracle = reconstructTransitionFee(d2, d3, 0n, syntheticGoldDeployment, 1_700_000_000_000);
    expect(betaNoOracle.priceUnavailable).toBe(true);
    expect(betaNoOracle.dilutionValueErg).toBe(0);
    expect(betaNoOracle.oracleFeeErg).toBe(0);
    expect(betaNoOracle.totalFeeErg).toBe(betaNoOracle.devFeeErg);
  });

  it("stops at the first undecodable box and marks incomplete=true without combining A->C", () => {
    const minFee = syntheticGoldDeployment.minFee;
    const s0 = makeInitialState();
    const s1 = math.fission(s0, minFee, 100_000_000_000n, false).next;
    const s2 = math.fission(s1, minFee, 50_000_000_000n, false).next;

    const boxA = makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0", 10, "tx-1");
    const boxBCorrupt: ExplorerBox = {
      ...makeSyntheticExplorerReactorBox(s1, 1_200_010, "tx-1", "box-1", 20, "tx-2"),
      additionalRegisters: { R4: { serializedValue: "deadbeef", sigmaType: "(Long, Long)" } },
    };
    const boxC = makeSyntheticExplorerReactorBox(s2, 1_200_020, "tx-2", "box-2", 30, null);

    const feeRes = reconstructHistoryAndFees(
      [boxA, boxBCorrupt, boxC],
      oraclePoints,
      syntheticGoldDeployment,
      1_200_020,
      1_700_000_000_000
    );
    expect(feeRes.incomplete).toBe(true);
    expect(feeRes.transitions).toHaveLength(0);
    expect(feeRes.decodeError).toContain("box-1");

    const snapRes = buildHistoricalSnapshots(
      [boxA, boxBCorrupt, boxC],
      oraclePoints,
      syntheticGoldDeployment,
      1_200_020,
      1_700_000_000_000
    );
    expect(snapRes.incomplete).toBe(true);
    expect(snapRes.snapshots).toHaveLength(1);
    expect(snapRes.decodeError).toContain("box-1");

    const directErr = decodeExplorerReactorBoxResult(boxBCorrupt, syntheticGoldDeployment);
    expect(directErr.ok).toBe(false);
    if (!directErr.ok) {
      expect(directErr.boxId).toBe("box-1");
      expect(directErr.error.length).toBeGreaterThan(0);
      expect(feeRes.decodeError).toContain(directErr.error);
    }
  });

  it("marks incomplete with reason missing-successor when the last box has a non-null spentTransactionId", () => {
    const s0 = makeInitialState();
    const s1 = math.fission(s0, syntheticGoldDeployment.minFee, 100_000_000_000n, false).next;

    const b0 = makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0", 100, "tx-1");
    const b1Spent = makeSyntheticExplorerReactorBox(s1, 1_200_010, "tx-1", "box-1", 200, "tx-missing-2");
    const b1Unspent = makeSyntheticExplorerReactorBox(s1, 1_200_010, "tx-1", "box-1", 200, null);

    const missingRes = orderAndCheckContinuity([b0, b1Spent]);
    expect(missingRes.continuous).toHaveLength(2);
    expect(missingRes.incomplete).toBe(true);
    expect(missingRes.reason).toBe("missing-successor");

    const validRes = orderAndCheckContinuity([b0, b1Unspent]);
    expect(validRes.continuous).toHaveLength(2);
    expect(validRes.incomplete).toBe(false);
    expect(validRes.reason).toBeUndefined();
  });

  it("preserves fractional precision in reserveRatioPct instead of truncating to integer", () => {
    const s0 = makeInitialState();
    // At makeInitialState(), neutron liability is 600 ERG (q = 0.6 on 1000 ERG reserve).
    // Setting reserve to 615 ERG yields reserveRatioPct = 615 / 600 * 100 = 102.5%.
    const fractionalState: ReactorState = {
      ...s0,
      value: 615_000_000_000n + syntheticGoldDeployment.minFee,
    };
    const box = makeSyntheticExplorerReactorBox(fractionalState, 1_200_005, "tx-frac", "box-frac", 100, null);
    const built = buildHistoricalSnapshots(
      [box],
      oraclePoints,
      syntheticGoldDeployment,
      1_200_005,
      1_700_000_000_000
    );

    expect(built.snapshots).toHaveLength(1);
    const rr = built.snapshots[0].reserveRatioPct;
    expect(rr).not.toBeNull();
    expect(rr!).toBeGreaterThan(102.4);
    expect(rr!).toBeLessThan(102.6);
    expect(rr!).not.toBe(102);
  });

  it("drops leading pre-genesis NFT mint box in selectReactorBoxes while flagging non-reactor boxes after the first reactor box as incomplete", () => {
    const minFee = syntheticGoldDeployment.minFee;
    const s0 = makeInitialState();
    const s1 = math.fission(s0, minFee, 100_000_000_000n, false).next;

    const mintBox: ExplorerBox = {
      boxId: "mint-box",
      transactionId: "tx-mint",
      creationHeight: 1_199_999,
      globalIndex: 50,
      spentTransactionId: "tx-0",
      value: "1000000",
      ergoTree: "0008cd03aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      assets: [{ tokenId: syntheticGoldDeployment.tokens.nft.id, amount: "1", index: 0 }],
      additionalRegisters: {},
    };
    const r0 = makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0", 100, "tx-1");
    const r1 = makeSyntheticExplorerReactorBox(s1, 1_200_010, "tx-1", "box-1", 200, null);

    expect(selectReactorBoxes([mintBox, r0, r1], syntheticGoldDeployment).map((b) => b.boxId)).toEqual([
      "box-0",
      "box-1",
    ]);

    const feeRes = reconstructHistoryAndFees(
      [mintBox, r0, r1],
      oraclePoints,
      syntheticGoldDeployment,
      1_200_010,
      1_700_000_000_000
    );
    expect(feeRes.incomplete).toBe(false);
    expect(feeRes.decodeError).toBeUndefined();
    expect(feeRes.transitions).toHaveLength(1);

    const snapRes = buildHistoricalSnapshots(
      [mintBox, r0, r1],
      oraclePoints,
      syntheticGoldDeployment,
      1_200_010,
      1_700_000_000_000
    );
    expect(snapRes.incomplete).toBe(false);
    expect(snapRes.decodeError).toBeUndefined();
    expect(snapRes.snapshots).toHaveLength(2);

    // Non-reactor box AFTER the first reactor box is still an anomaly
    const midNonReactor: ExplorerBox = {
      ...mintBox,
      boxId: "mid-non-reactor",
      transactionId: "tx-1",
      globalIndex: 150,
      spentTransactionId: "tx-2",
    };
    const r0ToMid = makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0", 100, "tx-1");
    const r1AfterMid = makeSyntheticExplorerReactorBox(s1, 1_200_010, "tx-2", "box-1", 200, null);
    const badSnapRes = buildHistoricalSnapshots(
      [r0ToMid, midNonReactor, r1AfterMid],
      oraclePoints,
      syntheticGoldDeployment,
      1_200_010,
      1_700_000_000_000
    );
    expect(badSnapRes.incomplete).toBe(true);
    expect(badSnapRes.decodeError).toContain("mid-non-reactor");
  });

  it("truncates long decodeError messages to <= 160 chars with shortened boxId and logs full error once", () => {
    const longBoxId = "d8c34fab6e085121fdf4570dd32f630be82feec75fc4124742303192bf5d5368";
    const longErr = `box has wrong ErgoTree: expected ${"ab".repeat(500)}, got ${"cd".repeat(500)}`;

    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };

    try {
      const formatted1 = formatDecodeError(longBoxId, longErr);
      const formatted2 = formatDecodeError(longBoxId, longErr);

      expect(formatted1).toBe(formatted2);
      expect(formatted1.length).toBeLessThanOrEqual(160);
      expect(formatted1).toContain("d8c34fab…5d5368");
      expect(formatted1.endsWith("…")).toBe(true);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(longBoxId);
      expect(warnings[0]).toContain(longErr);
    } finally {
      console.warn = origWarn;
    }
  });

  it("sets a non-empty incompleteReason on missing-successor and formatPartialHistoryNotice never omits a reason", () => {
    const s0 = makeInitialState();
    const boxId = "aabbccdd11223344556677889900aabbccdd11223344556677889900aabbccdd";
    const lastSpent = makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", boxId, 100, "tx-missing-next");

    const continuity = orderAndCheckContinuity([lastSpent]);
    expect(continuity.incomplete).toBe(true);
    expect(continuity.reason).toBe("missing-successor");
    expect(continuity.incompleteReason).toContain("missing successor");
    expect(continuity.incompleteReason).toContain("aabbccdd…bbccdd");

    const snapRes = buildHistoricalSnapshots([lastSpent], oraclePoints, syntheticGoldDeployment, 1_200_000, 1_700_000_000_000);
    expect(snapRes.incomplete).toBe(true);
    expect(snapRes.incompleteReason).toContain("missing successor");

    const feeRes = reconstructHistoryAndFees([lastSpent], oraclePoints, syntheticGoldDeployment, 1_200_000, 1_700_000_000_000);
    expect(feeRes.incomplete).toBe(true);
    expect(feeRes.incompleteReason).toContain("missing successor");

    expect(formatPartialHistoryNotice(null, null)).toMatch(/^Partial history shown \(.+\)$/);
    expect(formatPartialHistoryNotice("   ", "")).toMatch(/^Partial history shown \(.+\)$/);
  });

  it("jumps to the tail and pages backwards in fetchOraclePointsSince when Explorer ignores sortDirection=desc", async () => {
    const requestedOffsets: Array<{ offset: number; limit: number }> = [];
    const total = 250;
    const makeOracleItem = (idx: number): ExplorerBox => ({
      boxId: `oracle-${idx}`,
      transactionId: `otx-${idx}`,
      creationHeight: 1_000_000 + idx * 10,
      settlementHeight: 1_000_000 + idx * 10,
      value: "1000000",
      assets: [{ tokenId: syntheticGoldDeployment.oraclePoolNft, amount: "1" }],
      additionalRegisters: {
        R4: { serializedValue: "058084af5f", sigmaType: "Long" },
      },
    });

    const mockFetch = (async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      const offset = Number(u.searchParams.get("offset") ?? "0");
      const limit = Number(u.searchParams.get("limit") ?? "100");
      requestedOffsets.push({ offset, limit });
      const items = Array.from({ length: Math.min(limit, Math.max(0, total - offset)) }, (_, i) =>
        makeOracleItem(offset + i)
      );
      return new Response(JSON.stringify({ items, total }), { status: 200 });
    }) as unknown as typeof fetch;

    // Height at idx=140 is 1_001_400 -> minHeight=1_001_350 spans tail pages [150..250) and [100..150)
    const res = await fetchOraclePointsSince(
      "https://api.ergoplatform.com/api/v1",
      syntheticGoldDeployment.oraclePoolNft,
      1_001_350,
      mockFetch
    );

    expect(res.complete).toBe(true);
    expect(res.points.length).toBeGreaterThanOrEqual(115);
    expect(res.points[0].height).toBe(1_001_350);
    expect(res.points[res.points.length - 1].height).toBe(1_002_490);
    expect(requestedOffsets[0]).toEqual({ offset: 0, limit: 100 });
    expect(requestedOffsets.some((r) => r.offset === 150 && r.limit === 100)).toBe(true);
  });

  it("flags incomplete=true with oracle prices missing reason when no oracle point covers a reactor box", () => {
    const s0 = makeInitialState();
    const box = makeSyntheticExplorerReactorBox(s0, 1_200_000, "tx-0", "box-0", 10, null);
    const snapRes = buildHistoricalSnapshots([box], [], syntheticGoldDeployment, 1_200_000, 1_700_000_000_000);

    expect(snapRes.incomplete).toBe(true);
    expect(snapRes.incompleteReason).toContain("oracle prices missing for 1 box");
    expect(snapRes.snapshots[0].reserveRatioPct).toBeNull();
  });
});
