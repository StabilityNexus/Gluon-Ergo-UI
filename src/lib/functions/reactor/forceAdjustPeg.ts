/**
 * @file forceAdjustPeg.ts
 * @description Builds an Adjust Peg transaction without the SDK's healthy-range check, for the
 * `forceAdjustPeg=true` URL flag. Outside the healthy range it is the SDK's own transaction; inside it,
 * the peg factor is moved by 1 % anyway, and the contract is expected to reject the transaction.
 * @module lib/functions/reactor
 */

import type { EIP12UnsignedTransaction } from "@fleet-sdk/common";
import {
  ErgoAddress,
  ErgoUnsignedInput,
  OutputBuilder,
  RECOMMENDED_MIN_FEE_VALUE,
  TransactionBuilder,
} from "@fleet-sdk/core";
import { SGroupElement, SSigmaProp } from "@fleet-sdk/serializer";
import {
  math,
  oraclePrice,
  reactorRegisters,
  readReactor,
  type ChainState,
  type Funding,
  type GluonClient,
  type ReactorState,
} from "@stability-nexus/gluon-ergo-sdk";

export type ForceAdjustPegClient = Pick<GluonClient, "deployment" | "uiFeeAddress">;

/** Midpoint of the healthy fusion-ratio band [0.50, 0.98], scaled by 1e9. */
export const Q_BAND_MIDPOINT = 740_000_000n;

/**
 * Returns the reactor state after one Adjust Peg step. When the reactor is unhealthy this is the
 * SDK's own next state; when it is healthy the peg factor is lowered if q lies in the upper half of
 * the healthy band and raised otherwise, which is the step the reactor would need first if it left
 * the band on that side.
 */
export function forcedNextState(chain: ChainState, minFee: bigint): ReactorState {
  const price = oraclePrice(chain.oracle);
  const state = chain.state;
  const next = math.adjustPeg(state, minFee, price);
  if (next) return next;

  const { q } = math.snapshot(state, minFee, price);
  const pegFactor = q > Q_BAND_MIDPOINT ? (state.pegFactor * 99n) / 100n : (state.pegFactor * 101n) / 100n;
  return { ...state, pegFactor };
}

/**
 * Builds an unsigned Adjust Peg transaction with the same shape as the SDK's (reactor as INPUTS(0),
 * oracle as data input 0, the recreated reactor as OUTPUTS(0), change to the caller), but without
 * refusing a healthy reactor.
 */
export function buildForcedAdjustPeg(
  client: ForceAdjustPegClient,
  chain: ChainState,
  funding: Funding
): EIP12UnsignedTransaction {
  const { tokens } = readReactor(chain.reactor, client.deployment);
  const next = forcedNextState(chain, client.deployment.minFee);

  const reactor = new ErgoUnsignedInput(chain.reactor);
  if (client.uiFeeAddress) {
    const uiFeeKey = ErgoAddress.fromBase58(client.uiFeeAddress).ergoTree.slice(6);
    reactor.setContextExtension({ 0: SSigmaProp(SGroupElement(uiFeeKey)).toHex() });
  }

  const reactorOutput = new OutputBuilder(next.value, chain.reactor.ergoTree)
    .addTokens([
      { tokenId: tokens.nft, amount: 1n },
      { tokenId: tokens.neutron, amount: next.neutrons },
      { tokenId: tokens.proton, amount: next.protons },
    ])
    .setAdditionalRegisters(reactorRegisters(next));

  const tx = new TransactionBuilder(chain.height)
    .from(reactor, { ensureInclusion: true })
    .and.from(funding.userBoxes)
    .withDataFrom([chain.oracle])
    .to([reactorOutput])
    .sendChangeTo(funding.changeAddress)
    .payFee(RECOMMENDED_MIN_FEE_VALUE)
    .build()
    .toEIP12Object();

  if (tx.inputs[0]?.boxId !== chain.reactor.boxId) {
    throw new Error("the reactor must be the first input");
  }
  return tx;
}
