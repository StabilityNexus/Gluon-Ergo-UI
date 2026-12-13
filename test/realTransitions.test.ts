/**
 * @file realTransitions.test.ts
 * @description Replay, classification, oracle-matching, and fee-output assertions against
 * real mainnet Explorer v1 transitions for gluon-gold-v3 and gluon-dollar-v3.
 * Skipped automatically when the installed SDK lacks the corresponding deployment record.
 * @module test
 */

import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import {
  DEPLOYMENTS,
  getDeployment,
  math,
  oraclePrice,
  type GluonDeployment,
  type ReactorState,
} from "@stability-nexus/gluon-ergo-sdk";
import { parseExplorerJson } from "@/lib/functions/reactor/explorerHistory";
import {
  adaptExplorerBox,
  buildHistoricalSnapshots,
  classifyTransition,
  decodeExplorerOraclePoint,
  decodeExplorerReactorBoxResult,
  findNearestOraclePrice,
  getExplorerBoxHeight,
  orderAndCheckContinuity,
  reconstructHistoryAndFees,
  reconstructTransitionFee,
  selectReactorBoxes,
  sortExplorerBoxes,
  type DecodedReactorBox,
  type ExplorerBox,
  type FeeCategory,
  type OraclePoint,
} from "@/lib/functions/reactor/historyReconstruction";

interface ExplorerTx {
  id: string;
  inclusionHeight?: number;
  inputs?: ExplorerBox[];
  dataInputs?: ExplorerBox[];
  outputs?: ExplorerBox[];
}

interface DeploymentFixtureSpec {
  name: "gluon-gold-v3" | "gluon-dollar-v3";
  expectedCategories: readonly FeeCategory[];
}

const FIXTURE_SPECS: readonly DeploymentFixtureSpec[] = [
  {
    name: "gluon-gold-v3",
    expectedCategories: [
      "fission",
      "transmuteNeutronToProton",
      "transmuteProtonToNeutron",
      "fusion",
      "fission",
      "fusion",
      "transmuteNeutronToProton",
      "transmuteProtonToNeutron",
      "fission",
    ],
  },
  {
    name: "gluon-dollar-v3",
    expectedCategories: [
      "fission",
      "transmuteNeutronToProton",
      "transmuteProtonToNeutron",
      "fusion",
      "fission",
      "fusion",
      "transmuteNeutronToProton",
      "transmuteProtonToNeutron",
      "fission",
    ],
  },
];

function hasBundledDeployment(name: string): boolean {
  return DEPLOYMENTS.some((d) => d.name === name);
}

function readGzipJson<T>(filePath: string): T {
  const compressed = fs.readFileSync(filePath);
  const rawText = gunzipSync(compressed).toString("utf8");
  return parseExplorerJson<T>(rawText);
}

function loadTransitionFixtures(deploymentName: string): {
  reactorBoxes: ExplorerBox[];
  oracleBoxesById: Map<string, ExplorerBox>;
  oraclePoints: OraclePoint[];
  txDir: string;
} {
  const baseDir = path.join(
    process.cwd(),
    "test",
    "fixtures",
    "explorer",
    deploymentName,
    "transitions"
  );
  const boxesRes = readGzipJson<{ items: ExplorerBox[] }>(
    path.join(baseDir, "reactor-boxes.json.gz")
  );
  const oracleDir = path.join(baseDir, "oracle");
  const oracleBoxesById = new Map<string, ExplorerBox>();
  const oraclePoints: OraclePoint[] = [];

  for (const fileName of fs.readdirSync(oracleDir).sort()) {
    if (!fileName.endsWith(".json.gz")) continue;
    const box = readGzipJson<ExplorerBox>(path.join(oracleDir, fileName));
    oracleBoxesById.set(box.boxId, box);
    const point = decodeExplorerOraclePoint(box);
    if (point) oraclePoints.push(point);
  }
  oraclePoints.sort((a, b) => a.height - b.height);

  return {
    reactorBoxes: boxesRes.items,
    oracleBoxesById,
    oraclePoints,
    txDir: path.join(baseDir, "tx"),
  };
}

function extractActualFeeOutputs(
  tx: ExplorerTx,
  prevTreasury: string,
  deployment: GluonDeployment
): { actualDevNano: bigint; actualOracleNano: bigint } {
  const inputs = tx.inputs ?? [];
  const outputs = tx.outputs ?? [];
  const treasuryTree = `0008cd${prevTreasury}`.toLowerCase();

  const devCandidates = outputs
    .slice(1)
    .filter((o) => (o.ergoTree ?? "").toLowerCase() === treasuryTree);
  const devOutput = devCandidates.find((o) => (o.assets ?? []).length === 0) ?? devCandidates[0];
  const actualDevNano = devOutput
    ? BigInt(devOutput.value) > deployment.minFee
      ? BigInt(devOutput.value) - deployment.minFee
      : 0n
    : 0n;

  const feeTree = deployment.oracleFeeTree.toLowerCase();
  const buybackIn = inputs.find(
    (i) =>
      (i.ergoTree ?? "").toLowerCase() === feeTree ||
      (i.assets ?? []).some((a) => a.tokenId === deployment.oracleBuybackNft)
  );
  const buybackOut = outputs.find(
    (o) =>
      (o.ergoTree ?? "").toLowerCase() === feeTree ||
      (o.assets ?? []).some((a) => a.tokenId === deployment.oracleBuybackNft)
  );

  let actualOracleNano = 0n;
  if (buybackIn && buybackOut) {
    actualOracleNano = BigInt(buybackOut.value) - BigInt(buybackIn.value) - deployment.minFee;
  } else if (buybackOut) {
    actualOracleNano = BigInt(buybackOut.value) - deployment.minFee;
  }

  return { actualDevNano, actualOracleNano };
}

function replaySdkTransition(
  prev: DecodedReactorBox,
  curr: DecodedReactorBox,
  txOracleNano: bigint,
  deployment: GluonDeployment
): { next: ReactorState; fees: { oracle: bigint; dev: bigint; ui: bigint } } {
  const category = classifyTransition(prev.state, curr.state);
  if (category === "fission") {
    return math.fission(prev.state, deployment.minFee, curr.state.value - prev.state.value, false);
  }
  if (category === "fusion") {
    return math.fusion(prev.state, deployment.minFee, prev.state.value - curr.state.value, false);
  }
  if (category === "transmuteProtonToNeutron") {
    return math.betaDecayPlus(
      prev.state,
      deployment.minFee,
      txOracleNano,
      curr.state.protons - prev.state.protons,
      curr.height,
      false
    );
  }
  if (category === "transmuteNeutronToProton") {
    return math.betaDecayMinus(
      prev.state,
      deployment.minFee,
      txOracleNano,
      curr.state.neutrons - prev.state.neutrons,
      curr.height,
      false
    );
  }
  if (category === "adjustPeg") {
    const next = math.adjustPeg(prev.state, deployment.minFee, txOracleNano);
    if (!next) throw new Error("SDK adjustPeg returned undefined on adjustPeg transition");
    return { next, fees: { oracle: 0n, dev: 0n, ui: 0n } };
  }
  if (category === "updateTreasury") {
    return {
      next: { ...prev.state, treasury: curr.state.treasury },
      fees: { oracle: 0n, dev: 0n, ui: 0n },
    };
  }
  throw new Error(`Unsupported transition category: ${category}`);
}

for (const spec of FIXTURE_SPECS) {
  const hasRecord = hasBundledDeployment(spec.name);
  if (!hasRecord) {
    console.info(
      `[realTransitions] Skipping ${spec.name} transition fixture tests: deployment record is not bundled in the installed SDK.`
    );
  }

  describe.skipIf(!hasRecord)(`real Explorer transitions: ${spec.name}`, () => {
    it("reconstructs 9 continuous transitions with incomplete=false", () => {
      const deployment = getDeployment(spec.name);
      const { reactorBoxes, oraclePoints } = loadTransitionFixtures(spec.name);
      const latestHeight = Math.max(...reactorBoxes.map(getExplorerBoxHeight)) + 10;
      const latestTs = 1_797_180_000_000;

      const snapshots = buildHistoricalSnapshots(
        reactorBoxes,
        oraclePoints,
        deployment,
        latestHeight,
        latestTs
      );
      expect(snapshots.incomplete).toBe(false);
      expect(snapshots.incompleteReason).toBeUndefined();
      expect(snapshots.snapshots).toHaveLength(10);

      const history = reconstructHistoryAndFees(
        reactorBoxes,
        oraclePoints,
        deployment,
        latestHeight,
        latestTs
      );
      expect(history.incomplete).toBe(false);
      expect(history.incompleteReason).toBeUndefined();
      expect(history.transitions).toHaveLength(9);
      expect(history.points).toHaveLength(9);
      expect(history.transitions.map((t) => t.category)).toEqual([...spec.expectedCategories]);
    });

    it("matches tx classification, data-input oracle price, dev/oracle fees, and SDK replay per transition", () => {
      const deployment = getDeployment(spec.name);
      const { reactorBoxes, oracleBoxesById, oraclePoints, txDir } = loadTransitionFixtures(
        spec.name
      );
      const kept = selectReactorBoxes(sortExplorerBoxes(reactorBoxes), deployment);
      const continuity = orderAndCheckContinuity(kept);
      expect(continuity.incomplete).toBe(false);

      const decodedBoxes = continuity.continuous.map((box) => {
        const res = decodeExplorerReactorBoxResult(box, deployment);
        expect(res.ok).toBe(true);
        if (!res.ok) throw new Error(res.error);
        return res.decoded;
      });
      expect(decodedBoxes).toHaveLength(10);

      for (let i = 1; i < decodedBoxes.length; i++) {
        const prev = decodedBoxes[i - 1];
        const curr = decodedBoxes[i];
        const tx = readGzipJson<ExplorerTx>(path.join(txDir, `${curr.txId}.json.gz`));

        const dataInputs = tx.dataInputs ?? [];
        expect(dataInputs.length).toBeGreaterThanOrEqual(1);
        const oracleDi =
          dataInputs.find((di) => oracleBoxesById.has(di.boxId)) ?? dataInputs[0];
        expect(oracleBoxesById.has(oracleDi.boxId)).toBe(true);
        const rawOracleDi = oracleBoxesById.get(oracleDi.boxId)!;
        const txOracleNano = oraclePrice(adaptExplorerBox(rawOracleDi));

        const nearestOracleNano = findNearestOraclePrice(oraclePoints, curr.height);
        expect(nearestOracleNano).toBe(txOracleNano);

        const rec = reconstructTransitionFee(prev, curr, nearestOracleNano, deployment, 0);
        expect(rec.category).toBe(spec.expectedCategories[i - 1]);

        const { actualDevNano, actualOracleNano } = extractActualFeeOutputs(
          tx,
          prev.state.treasury,
          deployment
        );
        expect(BigInt(Math.round(rec.devFeeErg * 1e9))).toBe(actualDevNano);
        expect(BigInt(Math.round(rec.oracleFeeErg * 1e9))).toBe(actualOracleNano);

        const replay = replaySdkTransition(prev, curr, txOracleNano, deployment);
        expect(replay.fees.dev).toBe(actualDevNano);
        expect(replay.fees.oracle).toBe(actualOracleNano);
        expect(replay.next.value).toBe(curr.state.value);
        expect(replay.next.neutrons).toBe(curr.state.neutrons);
        expect(replay.next.protons).toBe(curr.state.protons);
        expect(replay.next.totalNeutrons).toBe(curr.state.totalNeutrons);
        expect(replay.next.totalProtons).toBe(curr.state.totalProtons);
        expect(replay.next.volumePlus).toEqual(curr.state.volumePlus);
        expect(replay.next.volumeMinus).toEqual(curr.state.volumeMinus);
        expect(replay.next.lastBucketBlock).toBe(curr.state.lastBucketBlock);
        expect(replay.next.devFeeRepaid).toBe(curr.state.devFeeRepaid);
        expect(replay.next.pegFactor).toBe(curr.state.pegFactor);
      }
    });
  });
}
