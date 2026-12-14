/**
 * @file diagnose-history.ts
 * @description Standalone diagnostic script to trace the Explorer history pipeline against live API data.
 * Not imported by the Next.js build. Run with:
 *   bun run scripts/diagnose-history.ts <deployment-name> [--record <path>] [--explorer <url>]
 * @module scripts
 */
import {
  DEPLOYMENTS,
  deploymentFromRecord,
  math,
  oraclePrice,
  type GluonDeployment,
  type ReactorState,
} from "@stability-nexus/gluon-ergo-sdk";
import {
  fetchDeploymentHistoryInputs,
  fetchWithRetry,
  parseExplorerJson,
} from "@/lib/functions/reactor/explorerHistory";
import {
  adaptExplorerBox,
  buildHistoricalSnapshots,
  classifyTransition,
  combineIncompleteReasons,
  decodeExplorerReactorBoxResult,
  findNearestOraclePrice,
  getExplorerBoxHeight,
  orderAndCheckContinuity,
  reconstructHistoryAndFees,
  reconstructTransitionFee,
  selectReactorBoxes,
  sortExplorerBoxes,
  type ExplorerBox,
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

interface ExplorerTx {
  id: string;
  inclusionHeight?: number;
  timestamp?: number;
  inputs?: ExplorerBox[];
  dataInputs?: ExplorerBox[];
  outputs?: ExplorerBox[];
}

function nanoStr(nano: bigint): string {
  const whole = nano / 1_000_000_000n;
  const frac = (nano < 0n ? -nano : nano) % 1_000_000_000n;
  const sign = nano < 0n && whole === 0n ? "-" : "";
  return `${sign}${whole}.${frac.toString().padStart(9, "0")}`;
}

function arrEq(a: readonly bigint[], b: readonly bigint[]): boolean {
  return a.length === b.length && a.every((v, idx) => v === b[idx]);
}

async function fetchExplorerTx(explorerApiUrl: string, txId: string): Promise<ExplorerTx> {
  const base = explorerApiUrl.replace(/\/+$/, "");
  const res = await fetchWithRetry(`${base}/transactions/${encodeURIComponent(txId)}`, fetch);
  const raw = await res.text();
  return parseExplorerJson<ExplorerTx>(raw);
}

async function fetchExplorerBox(explorerApiUrl: string, boxId: string): Promise<ExplorerBox | null> {
  const base = explorerApiUrl.replace(/\/+$/, "");
  try {
    const res = await fetchWithRetry(`${base}/boxes/${encodeURIComponent(boxId)}`, fetch);
    const raw = await res.text();
    return parseExplorerJson<ExplorerBox>(raw);
  } catch {
    return null;
  }
}

async function resolveTxOracleDataInput(
  explorerApiUrl: string,
  tx: ExplorerTx,
  deployment: GluonDeployment
): Promise<{ boxId: string | null; height: number | null; price: bigint }> {
  const dataInputs = tx.dataInputs ?? [];
  for (const di of dataInputs) {
    const fullBox = await fetchExplorerBox(explorerApiUrl, di.boxId);
    const candidate = fullBox ?? di;
    const hasOracleNft = (candidate.assets ?? []).some(
      (a) => a.tokenId === deployment.oraclePoolNft
    );
    if (hasOracleNft || dataInputs.length === 1) {
      try {
        const price = oraclePrice(adaptExplorerBox(candidate));
        return {
          boxId: candidate.boxId,
          height: candidate.settlementHeight ?? candidate.creationHeight ?? null,
          price,
        };
      } catch {
        // continue checking other data inputs
      }
    }
  }
  return { boxId: null, height: null, price: 0n };
}

function replayTransition(
  prevState: ReactorState,
  currState: ReactorState,
  currHeight: number,
  txOraclePrice: bigint,
  deployment: GluonDeployment
): {
  next: ReactorState;
  fees: { oracle: bigint; dev: bigint; ui: bigint };
} | null {
  const cat = classifyTransition(prevState, currState);
  if (cat === "fission") {
    const erg = currState.value - prevState.value;
    return math.fission(prevState, deployment.minFee, erg, false);
  }
  if (cat === "fusion") {
    const erg = prevState.value - currState.value;
    return math.fusion(prevState, deployment.minFee, erg, false);
  }
  if (cat === "transmuteProtonToNeutron") {
    if (txOraclePrice <= 0n) return null;
    const protons = currState.protons - prevState.protons;
    return math.betaDecayPlus(prevState, deployment.minFee, txOraclePrice, protons, currHeight, false);
  }
  if (cat === "transmuteNeutronToProton") {
    if (txOraclePrice <= 0n) return null;
    const neutrons = currState.neutrons - prevState.neutrons;
    return math.betaDecayMinus(prevState, deployment.minFee, txOraclePrice, neutrons, currHeight, false);
  }
  if (cat === "adjustPeg") {
    if (txOraclePrice <= 0n) return null;
    const next = math.adjustPeg(prevState, deployment.minFee, txOraclePrice);
    return next ? { next, fees: { oracle: 0n, dev: 0n, ui: 0n } } : null;
  }
  if (cat === "updateTreasury") {
    return {
      next: { ...prevState, treasury: currState.treasury },
      fees: { oracle: 0n, dev: 0n, ui: 0n },
    };
  }
  return null;
}

function extractActualOutputs(
  tx: ExplorerTx,
  prevTreasury: string,
  deployment: GluonDeployment
): {
  actualDevNano: bigint;
  actualOracleNano: bigint;
  devMatches: string[];
  oracleDetail: string;
} {
  const inputs = tx.inputs ?? [];
  const outputs = tx.outputs ?? [];
  const treasuryTree = `0008cd${prevTreasury}`.toLowerCase();

  // Dev output: contract pays (fees.dev + minFee) to p2pkTree(s.treasury) after OUTPUTS(0..1)
  const devCandidates = outputs
    .slice(1)
    .filter((o) => (o.ergoTree ?? "").toLowerCase() === treasuryTree);
  const feeOnlyDev = devCandidates.filter((o) => (o.assets ?? []).length === 0);
  // Note: if user wallet === treasury, change output may also have no assets and go to treasuryTree;
  // check fee position (outputs[2] or outputs[3]) and also list all matches.
  const pickedDev =
    feeOnlyDev.find((_, idx) => idx === 0) ?? devCandidates[0];
  const actualDevNano = pickedDev
    ? BigInt(pickedDev.value) > deployment.minFee
      ? BigInt(pickedDev.value) - deployment.minFee
      : 0n
    : 0n;
  const devMatches = devCandidates.map(
    (o) => `idx=${outputs.indexOf(o)}:val=${o.value}:assets=${(o.assets ?? []).length}`
  );

  // Oracle fee output: recreated buyback box (oracleFeeTree / oracleBuybackNft)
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
  let oracleDetail = "none";
  if (buybackIn && buybackOut) {
    actualOracleNano = BigInt(buybackOut.value) - BigInt(buybackIn.value) - deployment.minFee;
    oracleDetail = `buybackTopUp(in=${buybackIn.value}, out=${buybackOut.value}, minFee=${deployment.minFee})`;
  } else if (buybackOut) {
    actualOracleNano = BigInt(buybackOut.value) - deployment.minFee;
    oracleDetail = `directOut(out=${buybackOut.value}, minFee=${deployment.minFee})`;
  }

  return { actualDevNano, actualOracleNano, devMatches, oracleDetail };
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

  // Validate every continuous transition against the actual Explorer transaction
  const decodedBoxes = continuity.continuous
    .map((b) => decodeExplorerReactorBoxResult(b, deployment))
    .filter((r): r is Extract<typeof r, { ok: true }> => r.ok)
    .map((r) => r.decoded);

  console.log("\n=== Transition Validation Table ===");
  console.log(
    [
      "#",
      "Height",
      "TxId",
      "Class",
      "TxOraclePrice",
      "NearestOraclePrice",
      "OracleMatch",
      "RecDev/ActualDev",
      "RecOracle/ActualOracle",
      "RecDilution",
      "ReplayStateDiffs",
    ].join(" | ")
  );

  for (let i = 1; i < decodedBoxes.length; i++) {
    const prev = decodedBoxes[i - 1];
    const curr = decodedBoxes[i];
    const nearestOracle = findNearestOraclePrice(sortedOracle, curr.height);
    const tx = await fetchExplorerTx(opts.explorerApiUrl, curr.txId);
    const txOracle = await resolveTxOracleDataInput(opts.explorerApiUrl, tx, deployment);
    const oracleDiff = txOracle.price !== nearestOracle;

    const rec = reconstructTransitionFee(prev, curr, nearestOracle, deployment, 0);
    const actual = extractActualOutputs(tx, prev.state.treasury, deployment);
    const replay = replayTransition(prev.state, curr.state, curr.height, txOracle.price, deployment);

    const diffs: string[] = [];
    if (!replay) {
      diffs.push("NO_REPLAY");
    } else {
      if (replay.next.neutrons !== curr.state.neutrons) {
        diffs.push(`neutrons(${replay.next.neutrons} vs ${curr.state.neutrons})`);
      }
      if (replay.next.protons !== curr.state.protons) {
        diffs.push(`protons(${replay.next.protons} vs ${curr.state.protons})`);
      }
      if (replay.next.totalNeutrons !== curr.state.totalNeutrons) {
        diffs.push(`totalNeutrons(${replay.next.totalNeutrons} vs ${curr.state.totalNeutrons})`);
      }
      if (replay.next.totalProtons !== curr.state.totalProtons) {
        diffs.push(`totalProtons(${replay.next.totalProtons} vs ${curr.state.totalProtons})`);
      }
      if (!arrEq(replay.next.volumePlus, curr.state.volumePlus)) {
        diffs.push(`vol+([${replay.next.volumePlus.slice(0, 3)}] vs [${curr.state.volumePlus.slice(0, 3)}])`);
      }
      if (!arrEq(replay.next.volumeMinus, curr.state.volumeMinus)) {
        diffs.push(`vol-([${replay.next.volumeMinus.slice(0, 3)}] vs [${curr.state.volumeMinus.slice(0, 3)}])`);
      }
      if (replay.next.lastBucketBlock !== curr.state.lastBucketBlock) {
        diffs.push(`lastBucket(${replay.next.lastBucketBlock} vs ${curr.state.lastBucketBlock})`);
      }
      if (replay.next.devFeeRepaid !== curr.state.devFeeRepaid) {
        diffs.push(`devFeeRepaid(${replay.next.devFeeRepaid} vs ${curr.state.devFeeRepaid})`);
      }
      if (replay.next.pegFactor !== curr.state.pegFactor) {
        diffs.push(`pegFactor(${replay.next.pegFactor} vs ${curr.state.pegFactor})`);
      }
    }

    const recDevNano = BigInt(Math.round(rec.devFeeErg * 1e9));
    const recOracleNano = BigInt(Math.round(rec.oracleFeeErg * 1e9));
    const devMatchFlag = recDevNano === actual.actualDevNano ? "==" : "!=";
    const oracleFeeFlag = recOracleNano === actual.actualOracleNano ? "==" : "!=";

    console.log(
      [
        `${i}`,
        `${curr.height}`,
        `${curr.txId.slice(0, 10)}…`,
        `${rec.category}`,
        `${txOracle.price}(h=${txOracle.height ?? "?"})`,
        `${nearestOracle}`,
        oracleDiff ? "DIFF!" : "OK",
        `${nanoStr(recDevNano)} ${devMatchFlag} ${nanoStr(actual.actualDevNano)}`,
        `${nanoStr(recOracleNano)} ${oracleFeeFlag} ${nanoStr(actual.actualOracleNano)}`,
        `${rec.dilutionValueErg.toFixed(9)}${rec.isEstimate ? "(est)" : ""}`,
        diffs.length === 0 ? "EXACT" : diffs.join("; "),
      ].join(" | ")
    );
    if (oracleDiff || devMatchFlag === "!=" || oracleFeeFlag === "!=" || diffs.length > 0) {
      console.log(
        `    DETAIL #${i}: tx=${curr.txId} oracleBox=${txOracle.boxId ?? "?"} devOutputs=[${actual.devMatches.join(", ")}] oracleOut=${actual.oracleDetail} recDil=${rec.dilutionValueErg} recDev=${rec.devFeeErg} recOracle=${rec.oracleFeeErg}`
      );
    }
  }
}

await main();
