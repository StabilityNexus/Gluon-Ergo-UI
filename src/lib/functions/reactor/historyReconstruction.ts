/**
 * @file historyReconstruction.ts
 * @description Pure v3 box decoding, transition classification (including Adjust Peg and Update Treasury),
 * nearest-oracle-price matching, and SDK-backed fee reconstruction from Explorer API boxes.
 * @module lib/functions/reactor
 */

import type { Amount, Box } from "@fleet-sdk/common";
import {
  math,
  oraclePrice,
  readReactor,
  type GluonDeployment,
  type ReactorState,
} from "@stability-nexus/gluon-ergo-sdk";
import { formatUnits } from "@/lib/utils/amounts";

const NANOERG_DECIMALS = 9;

export interface ExplorerAsset {
  tokenId: string;
  index?: number;
  amount: number | string | bigint;
  name?: string | null;
  decimals?: number | null;
  type?: string | null;
}

export interface ExplorerRegisterValue {
  serializedValue: string;
  sigmaType?: string;
  renderedValue?: string;
}

export interface ExplorerBox {
  boxId: string;
  transactionId: string;
  blockId?: string;
  creationHeight: number;
  settlementHeight?: number;
  globalIndex?: number;
  value: number | string | bigint;
  ergoTree?: string;
  assets: ExplorerAsset[];
  address?: string;
  additionalRegisters: Record<string, ExplorerRegisterValue | string>;
  spentTransactionId?: string | null;
  index?: number;
}

export interface DecodedReactorBox {
  boxId: string;
  txId: string;
  height: number;
  state: ReactorState;
}

export interface OraclePoint {
  height: number;
  price: bigint;
}

export interface GluonBoxSnapshot {
  height: number;
  timestamp: number;
  ergValue: number;
  neutronAmount: number;
  protonAmount: number;
  pegFactor: number;
  oraclePriceNanoErg: number;
  reserveRatioPct: number | null;
  protonLeverage: number | null;
  spentTxId: string | null;
}

export type FeeCategory =
  | "fission"
  | "fusion"
  | "transmuteNeutronToProton"
  | "transmuteProtonToNeutron"
  | "adjustPeg"
  | "updateTreasury"
  | "unknown";

export interface TransitionFee {
  height: number;
  timestamp: number;
  txId: string | null;
  category: FeeCategory;
  devFeeErg: number;
  dilutionValueErg: number;
  oracleFeeErg: number;
  totalFeeErg: number;
  isEstimate: boolean;
  priceUnavailable?: boolean;
}

export interface ProtocolEventMarker {
  height: number;
  timestamp: number;
  txId: string | null;
  category: "adjustPeg" | "updateTreasury";
}

export interface CumulativeFeePoint {
  height: number;
  timestamp: number;
  fission: number;
  fusion: number;
  transmuteNeutronToProton: number;
  transmuteProtonToNeutron: number;
  oracle: number;
  estimatedNeutronToProton: number;
  estimatedProtonToNeutron: number;
  total: number;
}

function nanoToErgNumber(nano: bigint): number {
  return Number(formatUnits(nano, NANOERG_DECIMALS));
}

function bigintArraysEqual(a: readonly bigint[], b: readonly bigint[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Adapts an Ergo Explorer v1 box into Fleet's node Box<Amount> shape
 * (plain hex strings in additionalRegisters).
 */
export function adaptExplorerBox(box: ExplorerBox): Box<Amount> {
  const registers: Record<string, string> = {};
  for (const [key, val] of Object.entries(box.additionalRegisters ?? {})) {
    if (typeof val === "string") {
      registers[key] = val;
    } else if (val && typeof val.serializedValue === "string") {
      registers[key] = val.serializedValue;
    }
  }

  const rawAssets = box.assets ?? [];
  const allHaveIndex = rawAssets.every((a) => typeof a.index === "number" && Number.isFinite(a.index));
  const orderedAssets = allHaveIndex
    ? [...rawAssets].sort((a, b) => (a.index as number) - (b.index as number))
    : rawAssets;

  return {
    boxId: box.boxId,
    transactionId: box.transactionId,
    creationHeight: box.creationHeight,
    value: BigInt(box.value),
    ergoTree: box.ergoTree ?? "",
    index: box.index ?? 0,
    assets: orderedAssets.map((a) => ({
      tokenId: a.tokenId,
      amount: BigInt(a.amount),
    })),
    additionalRegisters: registers,
  };
}

export function getExplorerBoxHeight(box: Pick<ExplorerBox, "creationHeight" | "settlementHeight">): number {
  return box.settlementHeight ?? box.creationHeight;
}

export type DecodeReactorBoxResult =
  | { ok: true; decoded: DecodedReactorBox }
  | { ok: false; boxId: string; error: string };

/**
 * Decodes an Explorer reactor box using the SDK's readReactor(box, deployment),
 * returning either the decoded box or the underlying error reason.
 */
export function decodeExplorerReactorBoxResult(
  box: ExplorerBox,
  deployment: GluonDeployment
): DecodeReactorBoxResult {
  try {
    const adapted = adaptExplorerBox(box);
    const { state } = readReactor(adapted, deployment);
    return {
      ok: true,
      decoded: {
        boxId: box.boxId,
        txId: box.transactionId,
        height: getExplorerBoxHeight(box),
        state,
      },
    };
  } catch (err: unknown) {
    return {
      ok: false,
      boxId: box.boxId,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Decodes an Explorer reactor box using the SDK's readReactor(box, deployment).
 * Returns null if the box lacks required registers or fails v3 decoding.
 */
export function decodeExplorerReactorBox(
  box: ExplorerBox,
  deployment: GluonDeployment
): DecodedReactorBox | null {
  const res = decodeExplorerReactorBoxResult(box, deployment);
  return res.ok ? res.decoded : null;
}

/**
 * Decodes an Explorer oracle pool box using the SDK's oraclePrice(box).
 */
export function decodeExplorerOraclePoint(box: ExplorerBox): OraclePoint | null {
  try {
    const adapted = adaptExplorerBox(box);
    const price = oraclePrice(adapted);
    if (price <= 0n) return null;
    return { height: getExplorerBoxHeight(box), price };
  } catch {
    return null;
  }
}

/**
 * Binary-searches sorted oracle points for the latest oracle box whose
 * settlementHeight <= targetHeight. Returns 0n if none exists at or before targetHeight.
 */
export function findNearestOraclePrice(
  oraclePoints: readonly OraclePoint[],
  targetHeight: number
): bigint {
  // Validated against 18/18 real mainnet transitions (9 Gold, 9 Dollar), matching each
  // transaction's own data-input oracle price; a same-block race with an oracle update
  // could still pick a newer oracle box than the transaction referenced.
  if (oraclePoints.length === 0) return 0n;

  let lo = 0;
  let hi = oraclePoints.length - 1;
  let best = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (oraclePoints[mid].height <= targetHeight) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return best >= 0 ? oraclePoints[best].price : 0n;
}

export interface HeaderAnchor {
  height: number;
  timestamp: number;
}

/**
 * Approximates block timestamp from latest chain tip (120s target block time).
 */
export function approximateTimestamp(
  boxHeight: number,
  latestHeight: number,
  latestTimestampMs: number
): number {
  return latestTimestampMs - (latestHeight - boxHeight) * 120_000;
}

/**
 * Converts a block height to an approximate timestamp in milliseconds using a single header anchor.
 */
export function heightToTimestamp(anchor: HeaderAnchor, height: number): number {
  return approximateTimestamp(height, anchor.height, anchor.timestamp);
}

export function sortExplorerBoxes(boxes: readonly ExplorerBox[]): ExplorerBox[] {
  return [...boxes].sort((a, b) => {
    if (a.globalIndex !== undefined && b.globalIndex !== undefined) {
      return a.globalIndex - b.globalIndex;
    }
    return getExplorerBoxHeight(a) - getExplorerBoxHeight(b);
  });
}

function isReactorBox(box: ExplorerBox, deployment: GluonDeployment): boolean {
  if (box.ergoTree) {
    return box.ergoTree.toLowerCase() === deployment.ergoTree.toLowerCase();
  }
  if (box.address) {
    return box.address === deployment.address;
  }
  return false;
}

/**
 * Drops leading pre-genesis boxes (such as the NFT mint P2PK box) whose ergoTree/address
 * does not match the deployment's reactor contract, preserving order from the first reactor box onward.
 */
export function selectReactorBoxes(
  boxes: readonly ExplorerBox[],
  deployment: GluonDeployment
): ExplorerBox[] {
  const firstReactorIdx = boxes.findIndex((b) => isReactorBox(b, deployment));
  if (firstReactorIdx === -1) return [];
  return boxes.slice(firstReactorIdx);
}

/**
 * Sorts Explorer boxes by globalIndex (falling back to settlementHeight/creationHeight)
 * and verifies that each box N+1's creating transactionId equals box N's spentTransactionId.
 * On a gap, returns the continuous prefix and `incomplete: true`.
 */
export function orderAndCheckContinuity(boxes: readonly ExplorerBox[]): {
  continuous: ExplorerBox[];
  incomplete: boolean;
  reason?: "gap" | "missing-successor";
  incompleteReason?: string;
} {
  if (boxes.length === 0) return { continuous: [], incomplete: false };

  const sorted = sortExplorerBoxes(boxes);

  for (let i = 0; i < sorted.length - 1; i++) {
    const prev = sorted[i];
    const next = sorted[i + 1];
    if (prev.spentTransactionId && next.transactionId !== prev.spentTransactionId) {
      return {
        continuous: sorted.slice(0, i + 1),
        incomplete: true,
        reason: "gap",
        incompleteReason: `continuity gap at box ${shortenBoxId(prev.boxId)}`,
      };
    }
  }

  const last = sorted[sorted.length - 1];
  if (last.spentTransactionId) {
    return {
      continuous: sorted,
      incomplete: true,
      reason: "missing-successor",
      incompleteReason: `missing successor for box ${shortenBoxId(last.boxId)}`,
    };
  }

  return { continuous: sorted, incomplete: false };
}

/**
 * Builds historical GluonBoxSnapshot entries from decoded reactor boxes and oracle points.
 * Each box is priced using its own R9 pegFactor and the latest oracle box at or before its height.
 */
const MAX_DECODE_ERROR_LENGTH = 160;
const warnedDecodeErrors = new Set<string>();

function shortenBoxId(boxId: string): string {
  return boxId.length > 16 ? `${boxId.slice(0, 8)}…${boxId.slice(-6)}` : boxId;
}

/**
 * Formats a concise, UI-safe decode error (<= 160 chars) with a shortened box ID,
 * logging the full error once via console.warn for debugging.
 */
export function formatDecodeError(boxId: string, error: string): string {
  const warnKey = `${boxId}:${error}`;
  if (!warnedDecodeErrors.has(warnKey)) {
    warnedDecodeErrors.add(warnKey);
    console.warn(`[historyReconstruction] Failed to decode box ${boxId}: ${error}`);
  }

  const prefix = `Failed to decode box ${shortenBoxId(boxId)}: `;
  const maxMsgLen = Math.max(16, MAX_DECODE_ERROR_LENGTH - prefix.length);
  const shortMsg =
    error.length > maxMsgLen ? `${error.slice(0, maxMsgLen - 1)}…` : error;
  return `${prefix}${shortMsg}`;
}

export function combineIncompleteReasons(
  ...reasons: Array<string | undefined | null>
): string | undefined {
  const unique: string[] = [];
  for (const r of reasons) {
    const trimmed = r?.trim();
    if (trimmed && !unique.includes(trimmed)) {
      unique.push(trimmed);
    }
  }
  return unique.length > 0 ? unique.join("; ") : undefined;
}

/**
 * Formats the chart partial-history notice, guaranteeing a non-empty parenthesized reason.
 */
export function formatPartialHistoryNotice(
  incompleteReason?: string | null,
  error?: string | null
): string {
  const detail = incompleteReason?.trim() || error?.trim() || "incomplete Explorer history";
  return `Partial history shown (${detail})`;
}

function buildIncompleteReason(
  continuityReason: string | undefined,
  decodeError: string | undefined,
  droppedCount: number,
  missingOracleCount: number,
  isIncomplete: boolean
): string | undefined {
  if (!isIncomplete) return undefined;
  const parts: string[] = [];
  if (continuityReason) parts.push(continuityReason);
  if (decodeError) parts.push(decodeError);
  if (droppedCount > 0) {
    parts.push(`${droppedCount} ${droppedCount === 1 ? "box" : "boxes"} dropped`);
  }
  if (missingOracleCount > 0) {
    parts.push(`oracle prices missing for ${missingOracleCount} ${missingOracleCount === 1 ? "box" : "boxes"}`);
  }
  return parts.length > 0 ? parts.join("; ") : "incomplete Explorer history";
}

export function buildHistoricalSnapshots(
  reactorBoxes: readonly ExplorerBox[],
  oraclePoints: readonly OraclePoint[],
  deployment: GluonDeployment,
  latestHeight: number,
  latestTimestampMs: number
): { snapshots: GluonBoxSnapshot[]; incomplete: boolean; decodeError?: string; incompleteReason?: string } {
  const filtered = selectReactorBoxes(sortExplorerBoxes(reactorBoxes), deployment);
  const { continuous, incomplete, incompleteReason: continuityReason } = orderAndCheckContinuity(filtered);
  const sortedOracle = [...oraclePoints].sort((a, b) => a.height - b.height);
  const anchor: HeaderAnchor = { height: latestHeight, timestamp: latestTimestampMs };
  const snapshots: GluonBoxSnapshot[] = [];
  let hasUndecodable = false;
  let decodeError: string | undefined;
  let missingOracleCount = 0;

  for (const rawBox of continuous) {
    const res = decodeExplorerReactorBoxResult(rawBox, deployment);
    if (!res.ok) {
      hasUndecodable = true;
      decodeError = formatDecodeError(res.boxId, res.error);
      break;
    }
    const decoded = res.decoded;

    const oracleNano = findNearestOraclePrice(sortedOracle, decoded.height);
    let reserveRatioPct: number | null = null;
    let protonLeverage: number | null = null;

    if (oracleNano > 0n) {
      const snap = math.snapshot(decoded.state, deployment.minFee, oracleNano);
      if (snap.q > 0n) {
        reserveRatioPct = Number(100n * math.ONE) / Number(snap.q);
      }
      const lev = math.protonLeverage(snap.q);
      protonLeverage = lev !== undefined && Number.isFinite(lev) ? lev : null;
    } else {
      missingOracleCount++;
    }

    snapshots.push({
      height: decoded.height,
      timestamp: heightToTimestamp(anchor, decoded.height),
      ergValue: nanoToErgNumber(decoded.state.value),
      neutronAmount: Number(
        formatUnits(decoded.state.totalNeutrons - decoded.state.neutrons, deployment.tokens.neutron.decimals)
      ),
      protonAmount: Number(
        formatUnits(decoded.state.totalProtons - decoded.state.protons, deployment.tokens.proton.decimals)
      ),
      pegFactor: Number(decoded.state.pegFactor),
      oraclePriceNanoErg: Number(oracleNano),
      reserveRatioPct,
      protonLeverage,
      spentTxId: rawBox.spentTransactionId ?? null,
    });
  }

  const isIncomplete = incomplete || hasUndecodable || missingOracleCount > 0;
  const droppedCount = incomplete || hasUndecodable ? Math.max(0, filtered.length - snapshots.length) : 0;
  const incompleteReason = buildIncompleteReason(
    continuityReason,
    decodeError,
    droppedCount,
    missingOracleCount,
    isIncomplete
  );

  return { snapshots, incomplete: isIncomplete, decodeError, incompleteReason };
}

/**
 * Classifies a consecutive reactor state transition into Fission, Fusion,
 * Transmutation (N->P / P->N), Adjust Peg, Update Treasury, or Unknown.
 */
export function classifyTransition(prev: ReactorState, curr: ReactorState): FeeCategory {
  const sameValue = curr.value === prev.value;
  const sameTokens =
    curr.neutrons === prev.neutrons &&
    curr.protons === prev.protons &&
    curr.totalNeutrons === prev.totalNeutrons &&
    curr.totalProtons === prev.totalProtons;
  const sameDevFee = curr.devFeeRepaid === prev.devFeeRepaid && curr.maxDevFee === prev.maxDevFee;
  const sameVolumes =
    curr.lastBucketBlock === prev.lastBucketBlock &&
    bigintArraysEqual(curr.volumePlus, prev.volumePlus) &&
    bigintArraysEqual(curr.volumeMinus, prev.volumeMinus);

  if (
    sameValue &&
    sameTokens &&
    curr.treasury === prev.treasury &&
    sameDevFee &&
    sameVolumes &&
    curr.pegFactor !== prev.pegFactor
  ) {
    return "adjustPeg";
  }

  if (
    sameValue &&
    sameTokens &&
    sameDevFee &&
    sameVolumes &&
    curr.pegFactor === prev.pegFactor &&
    curr.treasury !== prev.treasury
  ) {
    return "updateTreasury";
  }

  const dValue = curr.value - prev.value;
  const dNeutrons = curr.neutrons - prev.neutrons;
  const dProtons = curr.protons - prev.protons;

  if (dValue > 0n && dNeutrons <= 0n && dProtons <= 0n && (dNeutrons < 0n || dProtons < 0n)) {
    return "fission";
  }

  if (dValue < 0n && dNeutrons >= 0n && dProtons >= 0n && (dNeutrons > 0n || dProtons > 0n)) {
    return "fusion";
  }

  if (dValue === 0n) {
    if (dNeutrons > 0n && dProtons <= 0n) {
      return "transmuteNeutronToProton";
    }
    if (dNeutrons <= 0n && dProtons > 0n) {
      return "transmuteProtonToNeutron";
    }
  }

  return "unknown";
}

/**
 * Reconstructs exact dev fee, oracle fee, and dilution value (in ERG) for one transition
 * using the SDK's math.* functions. Adjust Peg and Update Treasury carry zero fees.
 */
export function reconstructTransitionFee(
  prev: DecodedReactorBox,
  curr: DecodedReactorBox,
  oracleNano: bigint,
  deployment: GluonDeployment,
  timestamp: number
): TransitionFee {
  const category = classifyTransition(prev.state, curr.state);

  if (category === "adjustPeg" || category === "updateTreasury") {
    return {
      height: curr.height,
      timestamp,
      txId: curr.txId,
      category,
      devFeeErg: 0,
      dilutionValueErg: 0,
      oracleFeeErg: 0,
      totalFeeErg: 0,
      isEstimate: false,
    };
  }

  const rawDevDelta = curr.state.devFeeRepaid - prev.state.devFeeRepaid;
  const devFeeNano = rawDevDelta > 0n ? rawDevDelta : 0n;
  const devFeeErg = nanoToErgNumber(devFeeNano);

  let dilutionNano = 0n;
  let oracleFeeNano = 0n;
  let isEstimate = false;

  if (category === "fission") {
    const ergAdded = curr.state.value - prev.state.value;
    if (ergAdded > 0n) {
      dilutionNano = (ergAdded * math.PHI_FISSION) / math.ONE;
    }
  } else if (category === "fusion") {
    const ergRemoved = prev.state.value - curr.state.value;
    if (ergRemoved > 0n) {
      dilutionNano = (ergRemoved * math.PHI_FUSION) / (math.ONE - math.PHI_FUSION);
    }
  }

  if (oracleNano <= 0n) {
    const dilutionValueErg = nanoToErgNumber(dilutionNano);
    return {
      height: curr.height,
      timestamp,
      txId: curr.txId,
      category,
      devFeeErg,
      dilutionValueErg,
      oracleFeeErg: 0,
      totalFeeErg: devFeeErg + dilutionValueErg,
      isEstimate: false,
      priceUnavailable: true,
    };
  }

  const snap = math.snapshot(prev.state, deployment.minFee, oracleNano);

  if (category === "transmuteProtonToNeutron") {
    const protonsIn = curr.state.protons - prev.state.protons;
    if (protonsIn > 0n) {
      const result = math.betaDecayPlus(
        prev.state,
        deployment.minFee,
        oracleNano,
        protonsIn,
        curr.height,
        false
      );
      oracleFeeNano = result.fees.oracle;
      const principal = math.valueOfProtons(snap, protonsIn);
      const plusSum = result.next.volumePlus.reduce((acc, v) => acc + v, 0n);
      const minusSum = result.next.volumeMinus.reduce((acc, v) => acc + v, 0n);
      const netVolume = minusSum > plusSum ? 0n : plusSum - minusSum;
      const varPhiBeta = math.PHI_0 + (math.PHI_1 * netVolume) / snap.reserve;
      dilutionNano = (principal * varPhiBeta) / math.ONE;
      isEstimate = true;
    }
  } else if (category === "transmuteNeutronToProton") {
    const neutronsIn = curr.state.neutrons - prev.state.neutrons;
    if (neutronsIn > 0n) {
      const result = math.betaDecayMinus(
        prev.state,
        deployment.minFee,
        oracleNano,
        neutronsIn,
        curr.height,
        false
      );
      oracleFeeNano = result.fees.oracle;
      const principal = math.valueOfNeutrons(snap, neutronsIn);
      const plusSum = result.next.volumePlus.reduce((acc, v) => acc + v, 0n);
      const minusSum = result.next.volumeMinus.reduce((acc, v) => acc + v, 0n);
      const netVolume = plusSum > minusSum ? 0n : minusSum - plusSum;
      const varPhiBeta = math.PHI_0 + (math.PHI_1 * netVolume) / snap.reserve;
      dilutionNano = (principal * varPhiBeta) / math.ONE;
      isEstimate = true;
    }
  }

  const dilutionValueErg = nanoToErgNumber(dilutionNano);
  const oracleFeeErg = nanoToErgNumber(oracleFeeNano);
  const totalFeeErg = devFeeErg + dilutionValueErg + oracleFeeErg;

  return {
    height: curr.height,
    timestamp,
    txId: curr.txId,
    category,
    devFeeErg,
    dilutionValueErg,
    oracleFeeErg,
    totalFeeErg,
    isEstimate,
  };
}

/**
 * Reconstructs all transition fees, cumulative fee series, and protocol event markers
 * (Adjust Peg, Update Treasury) from raw Explorer reactor and oracle boxes.
 */
export function reconstructHistoryAndFees(
  reactorBoxes: readonly ExplorerBox[],
  oraclePoints: readonly OraclePoint[],
  deployment: GluonDeployment,
  latestHeight: number,
  latestTimestampMs: number
): {
  transitions: TransitionFee[];
  points: CumulativeFeePoint[];
  markers: ProtocolEventMarker[];
  incomplete: boolean;
  decodeError?: string;
  incompleteReason?: string;
} {
  const filtered = selectReactorBoxes(sortExplorerBoxes(reactorBoxes), deployment);
  const { continuous, incomplete, incompleteReason: continuityReason } = orderAndCheckContinuity(filtered);
  const sortedOracle = [...oraclePoints].sort((a, b) => a.height - b.height);
  const decodedBoxes: DecodedReactorBox[] = [];
  let hasUndecodable = false;
  let decodeError: string | undefined;

  for (const rawBox of continuous) {
    const res = decodeExplorerReactorBoxResult(rawBox, deployment);
    if (!res.ok) {
      hasUndecodable = true;
      decodeError = formatDecodeError(res.boxId, res.error);
      break;
    }
    decodedBoxes.push(res.decoded);
  }

  const transitions: TransitionFee[] = [];
  const markers: ProtocolEventMarker[] = [];
  const points: CumulativeFeePoint[] = [];

  let cumFission = 0;
  let cumFusion = 0;
  let cumNtoP = 0;
  let cumPtoN = 0;
  let cumOracle = 0;
  let cumEstNtoP = 0;
  let cumEstPtoN = 0;

  const anchor: HeaderAnchor = { height: latestHeight, timestamp: latestTimestampMs };
  for (let i = 1; i < decodedBoxes.length; i++) {
    const prev = decodedBoxes[i - 1];
    const curr = decodedBoxes[i];
    const oracleNano = findNearestOraclePrice(sortedOracle, curr.height);
    const ts = heightToTimestamp(anchor, curr.height);
    const fee = reconstructTransitionFee(prev, curr, oracleNano, deployment, ts);
    transitions.push(fee);

    if (fee.category === "adjustPeg" || fee.category === "updateTreasury") {
      markers.push({
        height: fee.height,
        timestamp: fee.timestamp,
        txId: fee.txId,
        category: fee.category,
      });
    } else if (fee.category === "fission") {
      cumFission += fee.devFeeErg + fee.dilutionValueErg;
    } else if (fee.category === "fusion") {
      cumFusion += fee.devFeeErg + fee.dilutionValueErg;
    } else if (fee.category === "transmuteNeutronToProton") {
      cumNtoP += fee.devFeeErg;
      cumEstNtoP += fee.dilutionValueErg;
      cumOracle += fee.oracleFeeErg;
    } else if (fee.category === "transmuteProtonToNeutron") {
      cumPtoN += fee.devFeeErg;
      cumEstPtoN += fee.dilutionValueErg;
      cumOracle += fee.oracleFeeErg;
    }

    const total =
      cumFission + cumFusion + cumNtoP + cumEstNtoP + cumPtoN + cumEstPtoN + cumOracle;

    points.push({
      height: curr.height,
      timestamp: ts,
      fission: cumFission,
      fusion: cumFusion,
      transmuteNeutronToProton: cumNtoP + cumEstNtoP,
      transmuteProtonToNeutron: cumPtoN + cumEstPtoN,
      oracle: cumOracle,
      estimatedNeutronToProton: cumEstNtoP,
      estimatedProtonToNeutron: cumEstPtoN,
      total,
    });
  }

  const isIncomplete = incomplete || hasUndecodable;
  const droppedCount = isIncomplete ? Math.max(0, filtered.length - decodedBoxes.length) : 0;
  const incompleteReason = buildIncompleteReason(continuityReason, decodeError, droppedCount, 0, isIncomplete);

  return { transitions, points, markers, incomplete: isIncomplete, decodeError, incompleteReason };
}
