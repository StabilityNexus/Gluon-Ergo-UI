/**
 * @file realExplorerFixtures.test.ts
 * @description Regression tests against recorded mainnet Ergo Explorer v1 genesis reactor boxes.
 * Skipped automatically when the installed @stability-nexus/gluon-ergo-sdk does not bundle the deployment record.
 * @module test
 */

import { describe, it, expect } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { DEPLOYMENTS, getDeployment, math } from "@stability-nexus/gluon-ergo-sdk";
import { parseExplorerJson } from "@/lib/functions/reactor/explorerHistory";
import {
  buildHistoricalSnapshots,
  decodeExplorerReactorBoxResult,
  selectReactorBoxes,
  sortExplorerBoxes,
  type ExplorerBox,
} from "@/lib/functions/reactor/historyReconstruction";

function hasBundledDeployment(name: string): boolean {
  return DEPLOYMENTS.some((d) => d.name === name);
}

function loadRawFixture(deploymentName: string, fileName: string = "genesis-reactor-box.json"): string {
  const fixturePath = path.join(
    process.cwd(),
    "test",
    "fixtures",
    "explorer",
    deploymentName,
    fileName
  );
  return fs.readFileSync(fixturePath, "utf8");
}

const hasGold = hasBundledDeployment("gluon-gold-v3");
if (!hasGold) {
  console.info(
    "[realExplorerFixtures] Skipping gluon-gold-v3 fixture tests: deployment record is not bundled in the installed SDK."
  );
}

describe.skipIf(!hasGold)("real Explorer fixture: gluon-gold-v3", () => {
  it("decodes the recorded Gold genesis box and matches expected reserve, supplies, q, pegFactor, and lastBucketBlock", () => {
    const deployment = getDeployment("gluon-gold-v3");
    const rawText = loadRawFixture("gluon-gold-v3");
    const box = parseExplorerJson<ExplorerBox>(rawText);

    const decoded = decodeExplorerReactorBoxResult(box, deployment);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    const { state } = decoded.decoded;
    const oracleNano = 583_309_244_900_102n;
    const snap = math.snapshot(state, deployment.minFee, oracleNano);

    expect(state.value - deployment.minFee).toBe(2_000_000_000n);
    expect(state.totalNeutrons - state.neutrons).toBe(2_057_227n);
    expect(state.totalProtons - state.protons).toBe(800_000_000n);
    expect(Number(snap.q) / Number(math.ONE)).toBeCloseTo(0.599999763, 9);
    expect(state.pegFactor).toBe(1_000_000n);
    expect(state.lastBucketBlock).toBe(1_928_880n);
  });

  it("proves plain JSON.parse loses precision on Gold genesis token amount (> 2^53) compared to parseExplorerJson", () => {
    const rawText = loadRawFixture("gluon-gold-v3");
    const lossless = parseExplorerJson<ExplorerBox>(rawText);
    const lossy = JSON.parse(rawText) as { assets: Array<{ amount: number }> };

    const losslessNeutron = String(lossless.assets.find((a) => a.index === 1)?.amount);
    const lossyNeutron = String(lossy.assets[1]?.amount);
    expect(losslessNeutron).not.toBe(lossyNeutron);
  });

  it("drops the real Gold NFT mint box and keeps the continuous genesis reactor box", () => {
    const deployment = getDeployment("gluon-gold-v3");
    const mintBox = parseExplorerJson<ExplorerBox>(loadRawFixture("gluon-gold-v3", "nft-mint-box.json"));
    const genesisBox = parseExplorerJson<ExplorerBox>(loadRawFixture("gluon-gold-v3", "genesis-reactor-box.json"));

    expect(mintBox.spentTransactionId).toBe(genesisBox.transactionId);

    const selected = selectReactorBoxes(sortExplorerBoxes([mintBox, genesisBox]), deployment);
    expect(selected.map((b) => b.boxId)).toEqual([genesisBox.boxId]);

    const built = buildHistoricalSnapshots(
      [mintBox, genesisBox],
      [],
      deployment,
      genesisBox.creationHeight,
      1_700_000_000_000
    );
    expect(built.incomplete).toBe(false);
    expect(built.decodeError).toBeUndefined();
    expect(built.snapshots).toHaveLength(1);
  });
});

const hasDollar = hasBundledDeployment("gluon-dollar-v3");
if (!hasDollar) {
  console.info(
    "[realExplorerFixtures] Skipping gluon-dollar-v3 fixture tests: deployment record is not bundled in the installed SDK."
  );
}

describe.skipIf(!hasDollar)("real Explorer fixture: gluon-dollar-v3", () => {
  it("decodes the recorded Dollar genesis box via getDeployment and parseExplorerJson", () => {
    const deployment = getDeployment("gluon-dollar-v3");
    const rawText = loadRawFixture("gluon-dollar-v3");
    const box = parseExplorerJson<ExplorerBox>(rawText);

    const decoded = decodeExplorerReactorBoxResult(box, deployment);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    const { state } = decoded.decoded;
    const oracleNano = 5_309_000_673n;
    const snap = math.snapshot(state, deployment.minFee, oracleNano);

    expect(state.value - deployment.minFee).toBe(2_000_000_000n);
    expect(state.totalNeutrons - state.neutrons).toBe(226_031_239n);
    expect(state.totalProtons - state.protons).toBe(800_000_000n);
    expect(Number(snap.q) / Number(math.ONE)).toBeCloseTo(0.6, 5);
    expect(state.pegFactor).toBe(1_000_000_000n);
    expect(state.lastBucketBlock % 720n).toBe(0n);
  });

  it("proves plain JSON.parse loses precision on Dollar genesis token amount (> 2^53) compared to parseExplorerJson", () => {
    const rawText = loadRawFixture("gluon-dollar-v3");
    const lossless = parseExplorerJson<ExplorerBox>(rawText);
    const lossy = JSON.parse(rawText) as { assets: Array<{ amount: number }> };

    const losslessNeutron = String(lossless.assets.find((a) => a.index === 1)?.amount);
    const lossyNeutron = String(lossy.assets[1]?.amount);
    expect(losslessNeutron).not.toBe(lossyNeutron);
  });

  it("drops the real Dollar NFT mint box and keeps the continuous genesis reactor box", () => {
    const deployment = getDeployment("gluon-dollar-v3");
    const mintBox = parseExplorerJson<ExplorerBox>(loadRawFixture("gluon-dollar-v3", "nft-mint-box.json"));
    const genesisBox = parseExplorerJson<ExplorerBox>(loadRawFixture("gluon-dollar-v3", "genesis-reactor-box.json"));

    expect(mintBox.spentTransactionId).toBe(genesisBox.transactionId);

    const selected = selectReactorBoxes(sortExplorerBoxes([genesisBox, mintBox]), deployment);
    expect(selected.map((b) => b.boxId)).toEqual([genesisBox.boxId]);

    const built = buildHistoricalSnapshots(
      [genesisBox, mintBox],
      [],
      deployment,
      genesisBox.creationHeight,
      1_700_000_000_000
    );
    expect(built.incomplete).toBe(false);
    expect(built.decodeError).toBeUndefined();
    expect(built.snapshots).toHaveLength(1);
  });
});
