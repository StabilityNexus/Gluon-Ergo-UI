/**
 * @file tokenRendering.test.tsx
 * @description Verifies TokenIcon and Features render neutron/proton icons and cards dynamically
 * for both Gold (GAU/GAUC) and Dollar (GUSD/GUSDC) deployments with no hardcoded fallback.
 * @module test
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import React from "react";
import { render, cleanup } from "@testing-library/react";
import { tokenConfig } from "@/config/tokenConfig";
import { TokenIcon } from "@/lib/components/blockchain/swap/TokenIcon";
import { getFeatureTokenIcon } from "@/lib/components/blocks/home/Features";
import { ErgIcon, NeutronIcon, ProtonIcon, NeutronProtonIcon } from "@/lib/components/icons";

describe("TokenIcon and Features deployment-parameterized rendering", () => {
  const origStable = { ...tokenConfig.stableAsset };
  const origVolatile = { ...tokenConfig.volatileAsset };
  const origPair = { ...tokenConfig.pairToken };

  beforeEach(() => {
    Object.assign(tokenConfig.stableAsset, origStable);
    Object.assign(tokenConfig.volatileAsset, origVolatile);
    Object.assign(tokenConfig.pairToken, origPair);
  });

  afterEach(() => {
    cleanup();
    Object.assign(tokenConfig.stableAsset, origStable);
    Object.assign(tokenConfig.volatileAsset, origVolatile);
    Object.assign(tokenConfig.pairToken, origPair);
  });

  function setTickers(neutron: string, proton: string) {
    tokenConfig.stableAsset.symbol = neutron;
    tokenConfig.stableAsset.name = neutron;
    tokenConfig.stableAsset.displayName = neutron;
    tokenConfig.volatileAsset.symbol = proton;
    tokenConfig.volatileAsset.name = proton;
    tokenConfig.volatileAsset.displayName = proton;
    tokenConfig.pairToken.symbol = `${neutron}-${proton}`;
    tokenConfig.pairToken.name = `${neutron}-${proton}`;
  }

  it("renders NeutronIcon, ProtonIcon, and NeutronProtonIcon for Gold (GAU/GAUC) with no fallback", () => {
    setTickers("GAU", "GAUC");

    const { container: cNeutron } = render(<TokenIcon symbol="GAU" />);
    const { container: cExpectedNeutron } = render(<NeutronIcon className="flex-shrink-0 h-6 w-6" />);
    expect(cNeutron.innerHTML).toBe(cExpectedNeutron.innerHTML);

    const { container: cProton } = render(<TokenIcon symbol="GAUC" />);
    const { container: cExpectedProton } = render(<ProtonIcon className="flex-shrink-0 h-6 w-6" />);
    expect(cProton.innerHTML).toBe(cExpectedProton.innerHTML);

    const { container: cPair } = render(<TokenIcon symbol="GAU-GAUC" />);
    const { container: cExpectedPair } = render(<NeutronProtonIcon className="flex-shrink-0 h-6 w-6" />);
    expect(cPair.innerHTML).toBe(cExpectedPair.innerHTML);

    const { container: cErg } = render(<TokenIcon symbol="ERG" />);
    const { container: cExpectedErg } = render(<ErgIcon className="text-blue-500 flex-shrink-0 h-6 w-6" />);
    expect(cErg.innerHTML).toBe(cExpectedErg.innerHTML);

    // Dollar tickers do not match when configured for Gold (no fallback)
    const { container: cUnknown } = render(<TokenIcon symbol="GUSD" />);
    expect(cUnknown.innerHTML).toBe("");
  });

  it("renders NeutronIcon, ProtonIcon, and NeutronProtonIcon for Dollar (GUSD/GUSDC) with no Gold fallback", () => {
    setTickers("GUSD", "GUSDC");

    const { container: cNeutron } = render(<TokenIcon symbol="GUSD" />);
    const { container: cExpectedNeutron } = render(<NeutronIcon className="flex-shrink-0 h-6 w-6" />);
    expect(cNeutron.innerHTML).toBe(cExpectedNeutron.innerHTML);

    const { container: cProton } = render(<TokenIcon symbol="GUSDC" />);
    const { container: cExpectedProton } = render(<ProtonIcon className="flex-shrink-0 h-6 w-6" />);
    expect(cProton.innerHTML).toBe(cExpectedProton.innerHTML);

    const { container: cPair } = render(<TokenIcon symbol="GUSD-GUSDC" />);
    const { container: cExpectedPair } = render(<NeutronProtonIcon className="flex-shrink-0 h-6 w-6" />);
    expect(cPair.innerHTML).toBe(cExpectedPair.innerHTML);

    // Legacy Gold tickers return null when configured for Dollar (no fallback)
    const { container: cLegacyGau } = render(<TokenIcon symbol="GAU" />);
    expect(cLegacyGau.innerHTML).toBe("");
    const { container: cLegacyGauc } = render(<TokenIcon symbol="GAUC" />);
    expect(cLegacyGauc.innerHTML).toBe("");
  });

  it("renders Features token card icons for both Gold (GAU/GAUC) and Dollar (GUSD/GUSDC) with no fallback", () => {
    setTickers("GAU", "GAUC");
    const { container: fGoldN } = render(<>{getFeatureTokenIcon("GAU")}</>);
    const { container: expGoldN } = render(<NeutronIcon className="w-8 h-8" />);
    expect(fGoldN.innerHTML).toBe(expGoldN.innerHTML);

    const { container: fGoldP } = render(<>{getFeatureTokenIcon("GAUC")}</>);
    const { container: expGoldP } = render(<ProtonIcon className="w-8 h-8" />);
    expect(fGoldP.innerHTML).toBe(expGoldP.innerHTML);

    const { container: fGoldMiss } = render(<>{getFeatureTokenIcon("GUSD")}</>);
    expect(fGoldMiss.innerHTML).toBe("");

    setTickers("GUSD", "GUSDC");
    const { container: fUsdN } = render(<>{getFeatureTokenIcon("GUSD")}</>);
    expect(fUsdN.innerHTML).toBe(expGoldN.innerHTML);

    const { container: fUsdP } = render(<>{getFeatureTokenIcon("GUSDC")}</>);
    expect(fUsdP.innerHTML).toBe(expGoldP.innerHTML);

    const { container: fUsdMiss } = render(<>{getFeatureTokenIcon("GAU")}</>);
    expect(fUsdMiss.innerHTML).toBe("");
  });
});
