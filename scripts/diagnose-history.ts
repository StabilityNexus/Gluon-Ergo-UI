/**
 * @file diagnose-history.ts
 * @description Standalone diagnostic script to trace the Explorer history pipeline against live API data.
 * Not imported by the Next.js build. Run with:
 *   bun run scripts/diagnose-history.ts <deployment-name> [--record <path>] [--explorer <url>]
 * @module scripts
 */
import { DEPLOYMENTS, deploymentFromRecord, type GluonDeployment } from "@stability-nexus/gluon-ergo-sdk";
import { fetchDeploymentHistoryInputs } from "@/lib/functions/reactor/explorerHistory";
import {
  buildHistoricalSnapshots,
  combineIncompleteReasons,
  decodeExplorerReactorBoxResult,
  findNearestOraclePrice,
  getExplorerBoxHeight,
  orderAndCheckContinuity,
  reconstructHistoryAndFees,
  selectReactorBoxes,
  sortExplorerBoxes,
} from "@/lib/functions/reactor/historyReconstruction";

interface CliOptions {
  deploymentName: string;
  explorerApiUrl: string;
  recordPath?: string;
}

function parseArgs(argv: string[]): CliOptions {
  let deploymentName = "";
  let explorerApiUrl = process.env.NEXT_PUBLIC_EXPLORER_API_URL || "https://api.ergoplatform.com/api/v1";
  let recordPath: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--explorer" && i + 1 < argv.length) {
      explorerApiUrl = argv[++i];
    } else if (arg === "--record" && i + 1 < argv.length) {
      recordPath = argv[++i];
    } else if (!arg.startsWith("-") && !deploymentName) {
      deploymentName = arg;
    }
  }

  if (!deploymentName) {
    throw new Error(
      "Usage: bun run scripts/diagnose-history.ts <deployment-name> [--record <path>] [--explorer <url>]"
    );
  }

  return { deploymentName, explorerApiUrl, recordPath };
}

async function resolveTargetDeployment(name: string, recordPath?: string): Promise<GluonDeployment> {
  const fromSdk = DEPLOYMENTS.find((d) => d.name === name);
  if (fromSdk) return fromSdk;

  if (recordPath) {
    const raw = (await Bun.file(recordPath).json()) as
      | { deployments?: Array<{ name?: string }> }
      | Array<{ name?: string }>
      | { name?: string };
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray((raw as { deployments?: unknown[] }).deployments)
        ? (raw as { deployments: Array<{ name?: string }> }).deployments
        : [raw as { name?: string }];
    const match = list.find((item) => item?.name === name);
    if (match) {
      return deploymentFromRecord(match);
    }
  }

  throw new Error(
    `Deployment "${name}" not found in bundled SDK DEPLOYMENTS (count=${DEPLOYMENTS.length}). Upgrade SDK or pass --record <path>.`
  );
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const deployment = await resolveTargetDeployment(opts.deploymentName, opts.recordPath);

  console.log(`=== Diagnose History: ${deployment.name} ===`);
  console.log(`Explorer API: ${opts.explorerApiUrl}`);
  console.log(`NFT ID:       ${deployment.tokens.nft.id}`);
  console.log(`Oracle NFT:   ${deployment.oraclePoolNft}`);

  const inputs = await fetchDeploymentHistoryInputs(opts.explorerApiUrl, deployment, fetch);
  const sorted = sortExplorerBoxes(inputs.reactorBoxes);
  const kept = selectReactorBoxes(sorted, deployment);
  const continuity = orderAndCheckContinuity(kept);
  const sortedOracle = [...inputs.oraclePoints].sort((a, b) => a.height - b.height);
  const lastKept = kept.length > 0 ? kept[kept.length - 1] : undefined;

  console.log(`Tip header:                      height=${inputs.latestHeight}, ts=${inputs.latestTimestamp}`);
  console.log(`Boxes fetched:                   ${inputs.reactorBoxes.length}`);
  console.log(`Boxes kept (selectReactorBoxes): ${kept.length}`);
  console.log(`Last kept box spentTransactionId: ${lastKept ? String(lastKept.spentTransactionId ?? null) : "(none)"}`);
  console.log(
    `Continuity:                      continuous=${continuity.continuous.length}, incomplete=${continuity.incomplete}, reason=${continuity.incompleteReason ?? "(none)"}`
  );
  if (sortedOracle.length > 0) {
    console.log(
      `Oracle points:                   count=${sortedOracle.length}, heightRange=${sortedOracle[0].height}..${sortedOracle[sortedOracle.length - 1].height}`
    );
  } else {
    console.log(`Oracle points:                   count=0, heightRange=(none)`);
  }

  console.log("Reactor boxes oracle lookup:");
  for (let i = 0; i < kept.length; i++) {
    const box = kept[i];
    const h = getExplorerBoxHeight(box);
    const decoded = decodeExplorerReactorBoxResult(box, deployment);
    const price = findNearestOraclePrice(sortedOracle, h);
    console.log(
      `  [${i}] height=${h} box=${box.boxId.slice(0, 12)}... decode=${decoded.ok ? "ok" : `ERR(${decoded.error.slice(0, 60)})`} oracle=${price > 0n ? `FOUND(${price})` : "MISSING(0n)"}`
    );
  }

  const built = buildHistoricalSnapshots(
    inputs.reactorBoxes,
    inputs.oraclePoints,
    deployment,
    inputs.latestHeight,
    inputs.latestTimestamp
  );
  const fees = reconstructHistoryAndFees(
    inputs.reactorBoxes,
    inputs.oraclePoints,
    deployment,
    inputs.latestHeight,
    inputs.latestTimestamp
  );

  const combinedIncomplete = inputs.incomplete || built.incomplete || fees.incomplete;
  const combinedReason = combineIncompleteReasons(
    inputs.incompleteReason,
    built.incompleteReason,
    fees.incompleteReason
  );

  console.log(
    `Snapshots:                       count=${built.snapshots.length}, reserveRatioValid=${built.snapshots.filter((s) => s.reserveRatioPct !== null).length}`
  );
  console.log(`Transitions / fee points:        ${fees.transitions.length} / ${fees.points.length}`);
  console.log(
    `incomplete flags:                inputs=${inputs.incomplete} (${inputs.incompleteReason ?? "none"}), snapshots=${built.incomplete} (${built.incompleteReason ?? "none"}), fees=${fees.incomplete} (${fees.incompleteReason ?? "none"})`
  );
  console.log(`Final incomplete:                ${combinedIncomplete} | reason=${combinedReason ?? "(none)"}`);
}

await main();
