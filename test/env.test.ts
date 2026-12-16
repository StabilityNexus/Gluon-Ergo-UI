/**
 * @file env.test.ts
 * @description Unit tests for env.ts configuration validation.
 * @module test
 */
import { describe, expect, it, beforeEach, afterEach } from "bun:test";
import { DEFAULT_FALLBACK_NODE_URLS, validateEnv, registerTestDeployment, resolveDeployment } from "@/config/env";
import { getPresentation } from "@/config/presentation";
import { syntheticGoldDeployment } from "./setup";

describe("env.ts validation", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    registerTestDeployment(syntheticGoldDeployment);
    process.env.NEXT_PUBLIC_GLUON_DEPLOYMENT = "gluon-gold-v3";
    process.env.NEXT_PUBLIC_NODE_URL = "https://node.sigmaspace.io";
    process.env.NEXT_PUBLIC_SITE_URL = "https://example.org/";
    delete process.env.NEXT_PUBLIC_BASE_PATH;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("passes validation with valid environment variables", () => {
    const config = validateEnv();
    expect(config.deploymentName).toBe("gluon-gold-v3");
    expect(config.nodeUrl).toBe("https://node.sigmaspace.io");
    expect(config.siteUrl).toBe("https://example.org/");
  });

  it("throws when NEXT_PUBLIC_GLUON_DEPLOYMENT is missing", () => {
    delete process.env.NEXT_PUBLIC_GLUON_DEPLOYMENT;
    expect(() => validateEnv()).toThrow("NEXT_PUBLIC_GLUON_DEPLOYMENT is required");
  });

  it("throws when NEXT_PUBLIC_GLUON_DEPLOYMENT is unknown in DEPLOYMENTS", () => {
    process.env.NEXT_PUBLIC_GLUON_DEPLOYMENT = "non-existent-deployment";
    expect(() => validateEnv()).toThrow("was not found in DEPLOYMENTS");
  });

  it("throws when NEXT_PUBLIC_NODE_URL is missing", () => {
    delete process.env.NEXT_PUBLIC_NODE_URL;
    expect(() => validateEnv()).toThrow("NEXT_PUBLIC_NODE_URL is required");
  });

  it("throws when NEXT_PUBLIC_NODE_URL is not HTTPS or localhost", () => {
    process.env.NEXT_PUBLIC_NODE_URL = "http://remote-insecure-node.io";
    expect(() => validateEnv()).toThrow("must be an HTTPS URL (or http://localhost for dev)");
  });

  it("accepts http://localhost for local development", () => {
    process.env.NEXT_PUBLIC_NODE_URL = "http://localhost:9053";
    const config = validateEnv();
    expect(config.nodeUrl).toBe("http://localhost:9053");
  });

  describe("fallback nodes", () => {
    it("uses the default public nodes after the primary, without duplicates, when unset", () => {
      delete process.env.NEXT_PUBLIC_FALLBACK_NODE_URLS;
      const { nodeUrls } = validateEnv();
      expect(nodeUrls[0]).toBe("https://node.sigmaspace.io");
      expect([...nodeUrls].sort()).toEqual([...DEFAULT_FALLBACK_NODE_URLS].sort());
    });

    it("does not fall back from a local node to public nodes unless configured", () => {
      delete process.env.NEXT_PUBLIC_FALLBACK_NODE_URLS;
      process.env.NEXT_PUBLIC_NODE_URL = "http://localhost:9053";
      expect(validateEnv().nodeUrls).toEqual(["http://localhost:9053"]);
    });

    it("parses a comma-separated list and normalizes trailing slashes", () => {
      process.env.NEXT_PUBLIC_FALLBACK_NODE_URLS = " https://a.example/, https://b.example,, https://node.sigmaspace.io/ ";
      expect(validateEnv().nodeUrls).toEqual(["https://node.sigmaspace.io", "https://a.example", "https://b.example"]);
    });

    it("disables fallbacks when empty", () => {
      process.env.NEXT_PUBLIC_FALLBACK_NODE_URLS = "";
      expect(validateEnv().nodeUrls).toEqual(["https://node.sigmaspace.io"]);
    });

    it("rejects an insecure or malformed fallback", () => {
      for (const url of ["http://remote.example", "https://"]) {
        process.env.NEXT_PUBLIC_FALLBACK_NODE_URLS = url;
        expect(() => validateEnv()).toThrow("NEXT_PUBLIC_FALLBACK_NODE_URLS");
      }
    });
  });

  it("throws when NEXT_PUBLIC_BASE_PATH does not start with /", () => {
    process.env.NEXT_PUBLIC_BASE_PATH = "Gluon-Ergo-UI-Gold";
    expect(() => validateEnv()).toThrow('must start with "/"');
  });

  it("throws when NEXT_PUBLIC_BASE_PATH ends with /", () => {
    process.env.NEXT_PUBLIC_BASE_PATH = "/Gluon-Ergo-UI-Gold/";
    expect(() => validateEnv()).toThrow('must not end with "/"');
  });

  it("accepts valid NEXT_PUBLIC_BASE_PATH", () => {
    process.env.NEXT_PUBLIC_BASE_PATH = "/Gluon-Ergo-UI-Gold";
    const config = validateEnv();
    expect(config.basePath).toBe("/Gluon-Ergo-UI-Gold");
  });

  it("throws when NEXT_PUBLIC_SITE_URL is not a valid URL", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "gold.example";
    expect(() => validateEnv()).toThrow("NEXT_PUBLIC_SITE_URL");
    expect(() => validateEnv()).toThrow('must be a valid absolute URL');
  });

  it("throws when NEXT_PUBLIC_SITE_URL protocol is not http or https", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "ftp://x/";
    expect(() => validateEnv()).toThrow("NEXT_PUBLIC_SITE_URL");
    expect(() => validateEnv()).toThrow('must use http: or https:');
  });

  it("throws when NEXT_PUBLIC_SITE_URL has query parameters", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://example.org/?a=1";
    expect(() => validateEnv()).toThrow("NEXT_PUBLIC_SITE_URL");
    expect(() => validateEnv()).toThrow('must not contain query parameters or hash fragments');
  });

  it("throws when NEXT_PUBLIC_SITE_URL has a hash fragment", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://example.org/#x";
    expect(() => validateEnv()).toThrow("NEXT_PUBLIC_SITE_URL");
    expect(() => validateEnv()).toThrow('must not contain query parameters or hash fragments');
  });

  it("throws when NEXT_PUBLIC_SITE_URL does not end with /", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://example.org/preview";
    expect(() => validateEnv()).toThrow('must end with a trailing slash "/"');
  });

  it("accepts valid NEXT_PUBLIC_SITE_URL with subpath and trailing slash", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://example.org/preview/";
    const config = validateEnv();
    expect(config.siteUrl).toBe("https://example.org/preview/");
  });

  it("accepts empty string NEXT_PUBLIC_SITE_URL", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "";
    const config = validateEnv();
    expect(config.siteUrl).toBe("");
  });

  it("accepts unset NEXT_PUBLIC_SITE_URL", () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    const config = validateEnv();
    expect(config.siteUrl).toBe("");
  });

  describe("resolveDeployment precedence", () => {
    it("prefers testRegistry over bundled when both contain the same deployment name", () => {
      const bundledGold = { ...syntheticGoldDeployment, oraclePoolNft: "bundled-oracle-nft" };
      const testGold = { ...syntheticGoldDeployment, oraclePoolNft: "test-oracle-nft" };
      const testRegistry = new Map([[testGold.name, testGold]]);

      const resolved = resolveDeployment(syntheticGoldDeployment.name, [bundledGold], testRegistry);
      expect(resolved).toBe(testGold);
      expect(resolved.oraclePoolNft).toBe("test-oracle-nft");
    });

    it("falls back to bundled when testRegistry does not contain the deployment name", () => {
      const bundledGold = { ...syntheticGoldDeployment, oraclePoolNft: "bundled-oracle-nft" };
      const resolved = resolveDeployment(syntheticGoldDeployment.name, [bundledGold], new Map());
      expect(resolved).toBe(bundledGold);
    });

    it("throws a Gluon UI configuration error for an unknown deployment name", () => {
      expect(() => resolveDeployment("unknown-v3", [syntheticGoldDeployment], new Map())).toThrow(
        'Gluon UI configuration error: NEXT_PUBLIC_GLUON_DEPLOYMENT "unknown-v3" was not found in DEPLOYMENTS.'
      );
    });

    it("validateEnv() prefers registered testDeployments over bundledDeployments of the same name", () => {
      const bundledGold = { ...syntheticGoldDeployment, oraclePoolNft: "bundled-oracle-nft" };
      const registeredGold = { ...syntheticGoldDeployment, oraclePoolNft: "registered-oracle-nft" };
      registerTestDeployment(registeredGold);

      const config = validateEnv([bundledGold]);
      expect(config.deployment).toBe(registeredGold);
    });
  });

  describe("presentation fail-closed validation", () => {
    it("throws a Gluon UI configuration error when deployment has no PRESENTATION entry", () => {
      registerTestDeployment({ ...syntheticGoldDeployment, name: "custom-unpresented-v3" });
      process.env.NEXT_PUBLIC_GLUON_DEPLOYMENT = "custom-unpresented-v3";
      expect(() => validateEnv()).toThrow("Gluon UI configuration error:");
      expect(() => validateEnv()).toThrow("has no PRESENTATION entry");
      expect(() => getPresentation("custom-unpresented-v3")).toThrow("has no PRESENTATION entry");
    });

    it("accepts both gluon-gold-v3 and gluon-dollar-v3 presentations", () => {
      expect(getPresentation("gluon-gold-v3").protocolName).toBe("GLUON GOLD");
      expect(getPresentation("gluon-dollar-v3").protocolName).toBe("GLUON DOLLAR");

      registerTestDeployment({ ...syntheticGoldDeployment, name: "gluon-dollar-v3" });
      process.env.NEXT_PUBLIC_GLUON_DEPLOYMENT = "gluon-dollar-v3";
      const dollarEnv = validateEnv();
      expect(dollarEnv.deploymentName).toBe("gluon-dollar-v3");
    });

    it("rejects inherited Object.prototype keys like constructor, toString, and __proto__", () => {
      for (const inheritedName of ["constructor", "toString", "__proto__"]) {
        expect(() => getPresentation(inheritedName)).toThrow("Gluon UI configuration error:");
        expect(() => getPresentation(inheritedName)).toThrow("has no PRESENTATION entry");
      }
    });
  });
});
