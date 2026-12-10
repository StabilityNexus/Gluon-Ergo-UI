/**
 * @file forceAdjustPeg.test.ts
 * @description Tests for the forced Adjust Peg builder used by the forceAdjustPeg=true URL flag.
 * @module test
 */

import { describe, it, expect } from "bun:test";
import type { Amount, Box } from "@fleet-sdk/common";
import { ErgoBox } from "@fleet-sdk/core";
import {
  GluonClient,
  math,
  oraclePrice as readOraclePrice,
  reactorRegisters,
  readReactor,
  type ChainState,
  type ReactorState,
} from "@stability-nexus/gluon-ergo-sdk";
import { buildForcedAdjustPeg, forcedNextState } from "@/lib/functions/reactor/forceAdjustPeg";
import { syntheticGoldDeployment } from "./setup";

const CHANGE_ADDRESS = "9f4QF8AD1nQ3nJahQVkMj8hFSVVzVom77b52JU7EW71Zexg6N8v";

/** Gives a box the id its contents hash to, which Fleet checks for every input. */
function withRealId<T extends Box<Amount>>(box: T): T {
  const { boxId: _placeholder, transactionId, index, ...candidate } = box;
  void _placeholder;
  return { ...box, boxId: new ErgoBox(candidate, transactionId, index).boxId };
}

const oracleBox: Box<bigint> = {
  boxId: "3".repeat(64),
  transactionId: "4".repeat(64),
  index: 0,
  creationHeight: 1_249_995,
  value: 1_000_000n,
  ergoTree: "0008cd",
  assets: [{ tokenId: syntheticGoldDeployment.oraclePoolNft, amount: 1n }],
  additionalRegisters: { R4: "0580c8e8a6da57" },
};

const userBoxes: Box<Amount>[] = [
  withRealId({
    boxId: "7".repeat(64),
    transactionId: "8".repeat(64),
    index: 0,
    creationHeight: 1_240_000,
    value: 10_000_000_000n,
    ergoTree: syntheticGoldDeployment.ergoTree,
    assets: [],
    additionalRegisters: {},
  }),
];

/** A chain state whose reactor starts at fusion ratio q0 (scaled by 1e9). */
function chainAtQ(q0: bigint): ChainState {
  const minFee = syntheticGoldDeployment.minFee;
  const reserve = 1_000_000_000_000n;
  const price = readOraclePrice(oracleBox);
  const pegFactor = syntheticGoldDeployment.initialPegFactor;
  const targetPrice = math.adjustedPrice(price, pegFactor);
  const { neutrons, protons } = math.genesisSupplies(reserve, targetPrice, q0);
  const state: ReactorState = {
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
  return {
    height: 1_250_000,
    state,
    reactor: withRealId({
      boxId: "1".repeat(64),
      transactionId: "2".repeat(64),
      index: 0,
      creationHeight: 1_200_000,
      value: state.value,
      ergoTree: syntheticGoldDeployment.ergoTree,
      assets: [
        { tokenId: syntheticGoldDeployment.tokens.nft.id, amount: 1n },
        { tokenId: syntheticGoldDeployment.tokens.neutron.id, amount: state.neutrons },
        { tokenId: syntheticGoldDeployment.tokens.proton.id, amount: state.protons },
      ],
      additionalRegisters: reactorRegisters(state),
    }),
    oracle: oracleBox,
  };
}

const client = new GluonClient({ deployment: syntheticGoldDeployment, nodeUrl: "https://node.sigmaspace.io" });

describe("forcedNextState", () => {
  const minFee = syntheticGoldDeployment.minFee;

  it("uses the SDK's step while the reactor is unhealthy", () => {
    const above = chainAtQ(990_000_000n);
    const sdkNext = math.adjustPeg(above.state, minFee, readOraclePrice(above.oracle));
    expect(sdkNext).toBeDefined();
    expect(forcedNextState(above, minFee)).toEqual(sdkNext!);
    expect(forcedNextState(above, minFee).pegFactor).toBe((above.state.pegFactor * 99n) / 100n);
  });

  it("lowers the peg factor by 1 % for a healthy reactor in the upper half of the band", () => {
    const chain = chainAtQ(900_000_000n);
    expect(client.quoteAdjustPeg(chain).allowed).toBe(false);
    const next = forcedNextState(chain, minFee);
    expect(next.pegFactor).toBe((chain.state.pegFactor * 99n) / 100n);
    expect({ ...next, pegFactor: chain.state.pegFactor }).toEqual(chain.state);
  });

  it("raises the peg factor by 1 % for a healthy reactor in the lower half of the band", () => {
    const chain = chainAtQ(600_000_000n);
    expect(client.quoteAdjustPeg(chain).allowed).toBe(false);
    expect(forcedNextState(chain, minFee).pegFactor).toBe((chain.state.pegFactor * 101n) / 100n);
  });
});

describe("buildForcedAdjustPeg", () => {
  it("builds a reactor transaction for a healthy reactor, which the SDK refuses", () => {
    const chain = chainAtQ(700_000_000n);
    const funding = { userBoxes, changeAddress: CHANGE_ADDRESS };

    expect(() => client.buildAdjustPeg(chain, funding)).toThrow(/healthy range/);

    const tx = buildForcedAdjustPeg(client, chain, funding);

    // Shape: reactor as INPUTS(0), oracle as the data input, the recreated reactor as OUTPUTS(0).
    expect(tx.inputs[0].boxId).toBe(chain.reactor.boxId);
    expect(tx.inputs.map((i) => i.boxId)).toContain(userBoxes[0].boxId);
    expect(tx.dataInputs.map((d) => d.boxId)).toEqual([oracleBox.boxId]);

    const reactorOut = tx.outputs[0];
    expect(reactorOut.ergoTree).toBe(chain.reactor.ergoTree);
    expect(BigInt(reactorOut.value)).toBe(chain.state.value);
    expect(reactorOut.assets.map((a) => [a.tokenId, BigInt(a.amount)])).toEqual([
      [syntheticGoldDeployment.tokens.nft.id, 1n],
      [syntheticGoldDeployment.tokens.neutron.id, chain.state.neutrons],
      [syntheticGoldDeployment.tokens.proton.id, chain.state.protons],
    ]);

    // Only the peg factor changes, by 1 % (raised: q = 0.70 lies in the lower half of the band).
    const { state: nextState } = readReactor(
      { ...chain.reactor, additionalRegisters: reactorOut.additionalRegisters },
      syntheticGoldDeployment
    );
    expect(nextState.pegFactor).toBe((chain.state.pegFactor * 101n) / 100n);
    expect({ ...nextState, pegFactor: chain.state.pegFactor }).toEqual(chain.state);

    // No context extension without a UI-fee address.
    expect(tx.inputs[0].extension).toEqual({});
  });

  it("matches the SDK's own transaction for an unhealthy reactor", () => {
    const chain = chainAtQ(990_000_000n);
    const funding = { userBoxes, changeAddress: CHANGE_ADDRESS };

    const sdkTx = client.buildAdjustPeg(chain, funding);
    const forcedTx = buildForcedAdjustPeg(client, chain, funding);

    expect(forcedTx.outputs[0]).toEqual(sdkTx.outputs[0]);
    expect(forcedTx.dataInputs).toEqual(sdkTx.dataInputs);
    expect(forcedTx.inputs.map((i) => i.boxId)).toEqual(sdkTx.inputs.map((i) => i.boxId));
  });

  it("passes the UI-fee key as context extension 0 when the client has a UI-fee address", () => {
    const feeClient = new GluonClient({
      deployment: syntheticGoldDeployment,
      nodeUrl: "https://node.sigmaspace.io",
      uiFeeAddress: CHANGE_ADDRESS,
    });
    const chain = chainAtQ(990_000_000n);
    const funding = { userBoxes, changeAddress: CHANGE_ADDRESS };

    const sdkTx = feeClient.buildAdjustPeg(chain, funding);
    const forcedTx = buildForcedAdjustPeg(feeClient, chain, funding);
    expect(forcedTx.inputs[0].extension).toEqual(sdkTx.inputs[0].extension);
    expect(Object.keys(forcedTx.inputs[0].extension)).toEqual(["0"]);
  });
});
