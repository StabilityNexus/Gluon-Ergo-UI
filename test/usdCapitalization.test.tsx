/**
 * @file usdCapitalization.test.tsx
 * @description Tests that peg asset capitalization preserves "USD" and "Gold" verbatim across Hero, SEO metadata, and Features.
 * @module test
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "bun:test";
import React from "react";
import { render, cleanup } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { MotionGlobalConfig } from "framer-motion";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { HeadManagerContext } from "next/dist/shared/lib/head-manager-context.shared-runtime";
import { PRESENTATION } from "@/config/presentation";
import { formatPegAsset, formatPegAssetValue, tokenConfig } from "@/config/tokenConfig";
import Hero from "@/lib/components/blocks/home/Hero";
import { Features } from "@/lib/components/blocks/home/Features";
import { SEO } from "@/lib/components/layout/SEO";

describe("USD & Gold peg asset capitalization", () => {
  const origPeg = { ...tokenConfig.peg };
  const origStable = { ...tokenConfig.stableAsset };
  const origVolatile = { ...tokenConfig.volatileAsset };
  const origProtocolName = tokenConfig.protocolName;
  const origFavicon = tokenConfig.favicon;
  const prevSkipAnimations = MotionGlobalConfig.skipAnimations;
  const originalAbortController = globalThis.AbortController;
  const originalAbortSignal = globalThis.AbortSignal;

  beforeAll(() => {
    MotionGlobalConfig.skipAnimations = true;
    if (window.AbortController) {
      globalThis.AbortController = window.AbortController as unknown as typeof AbortController;
    }
    if (window.AbortSignal) {
      globalThis.AbortSignal = window.AbortSignal as unknown as typeof AbortSignal;
    }
  });

  afterAll(() => {
    MotionGlobalConfig.skipAnimations = prevSkipAnimations;
    globalThis.AbortController = originalAbortController;
    globalThis.AbortSignal = originalAbortSignal;
  });

  beforeEach(() => {
    Object.assign(tokenConfig.peg, origPeg);
    Object.assign(tokenConfig.stableAsset, origStable);
    Object.assign(tokenConfig.volatileAsset, origVolatile);
    tokenConfig.protocolName = origProtocolName;
    tokenConfig.favicon = origFavicon;
  });

  afterEach(() => {
    cleanup();
    Object.assign(tokenConfig.peg, origPeg);
    Object.assign(tokenConfig.stableAsset, origStable);
    Object.assign(tokenConfig.volatileAsset, origVolatile);
    tokenConfig.protocolName = origProtocolName;
    tokenConfig.favicon = origFavicon;
  });

  function applyPresentation(key: "gluon-gold-v3" | "gluon-dollar-v3") {
    const pres = PRESENTATION[key];
    const isDollar = key === "gluon-dollar-v3";
    const neutron = isDollar ? "USDG" : "GOLD3";
    const proton = isDollar ? "USDRS" : "GRS";
    tokenConfig.protocolName = pres.protocolName;
    tokenConfig.favicon = pres.favicon;
    tokenConfig.peg.type = pres.pegAsset;
    tokenConfig.peg.unit = pres.pegUnit;
    tokenConfig.stableAsset.symbol = neutron;
    tokenConfig.stableAsset.name = `${pres.pegAsset} Stable Token`;
    tokenConfig.stableAsset.displayName = `${pres.pegAsset} Stablecoin`;
    tokenConfig.stableAsset.description = `A stable asset backed by ERG reserves and pegged to ${pres.pegUnit}.`;
    tokenConfig.volatileAsset.symbol = proton;
    tokenConfig.volatileAsset.name = `${pres.pegAsset} Volatile Token`;
    tokenConfig.volatileAsset.displayName = `${pres.pegAsset} Yield Token`;
  }

  function renderWithRouter(ui: React.ReactElement) {
    return render(
      <AppRouterContext.Provider
        value={{
          back: () => {},
          forward: () => {},
          refresh: () => {},
          push: () => {},
          replace: () => {},
          prefetch: () => {},
        }}
      >
        {ui}
      </AppRouterContext.Provider>
    );
  }

  function renderSeoHeadHtml(element: React.ReactElement): string {
    let captured: React.ReactElement[] = [];
    render(
      <HeadManagerContext.Provider
        value={{
          mountedInstances: new Set(),
          updateHead: (els: React.ReactElement[]) => {
            captured = els;
          },
        }}
      >
        {element}
      </HeadManagerContext.Provider>
    );
    return captured.map((el) => renderToStaticMarkup(el)).join("\n");
  }

  it("preserves exact presentation pegAsset casing in formatPegAsset and formatPegAssetValue", () => {
    expect(formatPegAssetValue("USD")).toBe("USD");
    expect(formatPegAssetValue("USD", "title")).toBe("USD");
    expect(formatPegAssetValue("USD", "uppercase")).toBe("USD");
    expect(formatPegAssetValue("USD", "lowercase")).toBe("usd");
    expect(formatPegAssetValue("Gold")).toBe("Gold");

    applyPresentation("gluon-dollar-v3");
    expect(formatPegAsset()).toBe("USD");

    applyPresentation("gluon-gold-v3");
    expect(formatPegAsset()).toBe("Gold");
  });

  it("renders Hero, Features, and SEO metadata (title, description, OG, twitter) with 'USD-pegged' and zero /\\bUsd\\b/ for Dollar", () => {
    applyPresentation("gluon-dollar-v3");

    const { container: heroContainer } = renderWithRouter(<Hero />);
    const heroText = heroContainer.textContent ?? "";
    expect(heroText).toContain("USD-pegged tokens");
    expect(heroText).toContain("decentralized USD price oracle");
    expect(heroText).not.toMatch(/\bUsd\b/);

    const { container: featuresContainer } = render(<Features />);
    const featuresText = featuresContainer.textContent ?? "";
    expect(featuresText).toContain("USD Stablecoin");
    expect(featuresText).not.toMatch(/\bUsd\b/);

    // Test both SEO default props and Home's explicit description/keywords pattern
    const defaultHeadHtml = renderSeoHeadHtml(<SEO path="/" />);
    expect(defaultHeadHtml).toContain("Gluon USD | USD-Pegged Stablecoin on the Ergo Blockchain");
    expect(defaultHeadHtml).toContain("USD-pegged stable tokens");
    expect(defaultHeadHtml).toContain('property="og:title"');
    expect(defaultHeadHtml).toContain('property="og:description"');
    expect(defaultHeadHtml).toContain('property="twitter:title"');
    expect(defaultHeadHtml).toContain('property="twitter:description"');
    expect(defaultHeadHtml).not.toMatch(/\bUsd\b/);

    const homeHeadHtml = renderSeoHeadHtml(
      <SEO
        title={`Gluon | ${tokenConfig.peg.type}-Pegged DeFi on Ergo`}
        description={`Experience the future of DeFi with Gluon - a stablecoin protocol offering ${formatPegAsset()}-pegged tokens on the Ergo blockchain.`}
        keywords={`Gluon, Ergo, DeFi, ${tokenConfig.peg.type}, Stablecoin, ${tokenConfig.peg.type}-pegged tokens`}
        path="/"
      />
    );
    expect(homeHeadHtml).toContain("USD-pegged tokens");
    expect(homeHeadHtml).toContain("USD-Pegged DeFi on Ergo");
    expect(homeHeadHtml).not.toMatch(/\bUsd\b/);
  });

  it("still renders Gold Hero and metadata with 'Gold-pegged'", () => {
    applyPresentation("gluon-gold-v3");

    const { container: heroContainer } = renderWithRouter(<Hero />);
    const heroText = heroContainer.textContent ?? "";
    expect(heroText).toContain("Gold-pegged tokens");
    expect(heroText).toContain("decentralized Gold price oracle");

    const defaultHeadHtml = renderSeoHeadHtml(<SEO path="/" />);
    expect(defaultHeadHtml).toContain("Gluon Gold | Gold-Pegged Stablecoin on the Ergo Blockchain");
    expect(defaultHeadHtml).toContain("Gold-pegged stable tokens");

    const homeHeadHtml = renderSeoHeadHtml(
      <SEO
        description={`Experience the future of DeFi with Gluon - a stablecoin protocol offering ${formatPegAsset()}-pegged tokens on the Ergo blockchain.`}
        path="/"
      />
    );
    expect(homeHeadHtml).toContain("Gold-pegged tokens");
  });
});
