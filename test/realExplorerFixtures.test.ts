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
import { fetchDeploymentHistoryInputs, parseExplorerJson } from "@/lib/functions/reactor/explorerHistory";
import {
  buildHistoricalSnapshots,
  decodeExplorerOraclePoint,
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

    const genesisOraclePage = parseExplorerJson<{ items: ExplorerBox[] }>(
      loadRawFixture("gluon-gold-v3", "oracle-boxes-genesis-page.json")
    );
    const oraclePoints = genesisOraclePage.items
      .map(decodeExplorerOraclePoint)
      .filter((p): p is NonNullable<typeof p> => p !== null);

    const built = buildHistoricalSnapshots(
      [mintBox, genesisBox],
      oraclePoints,
      deployment,
      genesisBox.creationHeight,
      1_700_000_000_000
    );
    expect(built.incomplete).toBe(false);
    expect(built.decodeError).toBeUndefined();
    expect(built.incompleteReason).toBeUndefined();
    expect(built.snapshots).toHaveLength(1);
    expect(built.snapshots[0].reserveRatioPct).not.toBeNull();
  });

  it("runs full Explorer history pipeline from unedited recorded Gold fixtures with genesis point and no incomplete flag", async () => {
    const deployment = getDeployment("gluon-gold-v3");
    const reactorListRaw = loadRawFixture("gluon-gold-v3", "reactor-boxes-by-token-id.json");
    const oraclePage0Raw = loadRawFixture("gluon-gold-v3", "oracle-boxes-page-0.json");
    const oracleTailLatestRaw = loadRawFixture("gluon-gold-v3", "oracle-boxes-tail-latest.json");
    const oracleGenesisPageRaw = loadRawFixture("gluon-gold-v3", "oracle-boxes-genesis-page.json");

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith(`/boxes/byTokenId/${deployment.tokens.nft.id}`)) {
        return new Response(reactorListRaw, { status: 200 });
      }
      if (url.pathname.endsWith(`/boxes/byTokenId/${deployment.oraclePoolNft}`)) {
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (offset === 0) return new Response(oraclePage0Raw, { status: 200 });
        if (offset === 26595) return new Response(oracleTailLatestRaw, { status: 200 });
        return new Response(oracleGenesisPageRaw, { status: 200 });
      }
      if (url.pathname.endsWith("/blocks/headers")) {
        return new Response(JSON.stringify({ items: [{ height: 1_934_407, timestamp: 1_796_809_101_164 }] }), {
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const inputs = await fetchDeploymentHistoryInputs(
      "https://api.ergoplatform.com/api/v1",
      deployment,
      mockFetch
    );
    expect(inputs.incomplete).toBe(false);
    expect(inputs.incompleteReason).toBeUndefined();

    const built = buildHistoricalSnapshots(
      inputs.reactorBoxes,
      inputs.oraclePoints,
      deployment,
      inputs.latestHeight,
      inputs.latestTimestamp
    );
    expect(built.incomplete).toBe(false);
    expect(built.incompleteReason).toBeUndefined();
    expect(built.snapshots.length).toBeGreaterThanOrEqual(1);
    expect(built.snapshots[0].height).toBe(1_928_965);
    expect(built.snapshots[0].reserveRatioPct).toBeCloseTo(166.67, 1);
    expect(built.snapshots[0].protonLeverage).not.toBeNull();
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

    const genesisOraclePage = parseExplorerJson<{ items: ExplorerBox[] }>(
      loadRawFixture("gluon-dollar-v3", "oracle-boxes-genesis-page.json")
    );
    const oraclePoints = genesisOraclePage.items
      .map(decodeExplorerOraclePoint)
      .filter((p): p is NonNullable<typeof p> => p !== null);

    const built = buildHistoricalSnapshots(
      [genesisBox, mintBox],
      oraclePoints,
      deployment,
      genesisBox.creationHeight,
      1_700_000_000_000
    );
    expect(built.incomplete).toBe(false);
    expect(built.decodeError).toBeUndefined();
    expect(built.incompleteReason).toBeUndefined();
    expect(built.snapshots).toHaveLength(1);
    expect(built.snapshots[0].reserveRatioPct).not.toBeNull();
  });

  it("runs full Explorer history pipeline from unedited recorded Dollar fixtures with genesis point and no incomplete flag", async () => {
    const deployment = getDeployment("gluon-dollar-v3");
    const reactorListRaw = loadRawFixture("gluon-dollar-v3", "reactor-boxes-by-token-id.json");
    const oraclePage0Raw = loadRawFixture("gluon-dollar-v3", "oracle-boxes-page-0.json");
    const oracleGenesisPageRaw = loadRawFixture("gluon-dollar-v3", "oracle-boxes-genesis-page.json");

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith(`/boxes/byTokenId/${deployment.tokens.nft.id}`)) {
        return new Response(reactorListRaw, { status: 200 });
      }
      if (url.pathname.endsWith(`/boxes/byTokenId/${deployment.oraclePoolNft}`)) {
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (offset === 0) return new Response(oraclePage0Raw, { status: 200 });
        return new Response(oracleGenesisPageRaw, { status: 200 });
      }
      if (url.pathname.endsWith("/blocks/headers")) {
        return new Response(JSON.stringify({ items: [{ height: 1_934_407, timestamp: 1_796_809_101_164 }] }), {
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const inputs = await fetchDeploymentHistoryInputs(
      "https://api.ergoplatform.com/api/v1",
      deployment,
      mockFetch
    );
    expect(inputs.incomplete).toBe(false);
    expect(inputs.incompleteReason).toBeUndefined();

    const built = buildHistoricalSnapshots(
      inputs.reactorBoxes,
      inputs.oraclePoints,
      deployment,
      inputs.latestHeight,
      inputs.latestTimestamp
    );
    expect(built.incomplete).toBe(false);
    expect(built.incompleteReason).toBeUndefined();
    expect(built.snapshots.length).toBeGreaterThanOrEqual(1);
    expect(built.snapshots[0].height).toBe(1_923_661);
    expect(built.snapshots[0].reserveRatioPct).toBeCloseTo(166.67, 1);
    expect(built.snapshots[0].protonLeverage).not.toBeNull();
  });
});
