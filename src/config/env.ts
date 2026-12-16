/**
 * @file env.ts
 * @description Validates environment variables at import time.
 * @module config
 */
import { DEPLOYMENTS, type GluonDeployment } from "@stability-nexus/gluon-ergo-sdk";
import { getPresentation } from "./presentation";

export interface EnvConfig {
  deploymentName: string;
  deployment: GluonDeployment;
  nodeUrl: string;
  /** The primary node followed by its fallbacks, in the order to try them. */
  nodeUrls: string[];
  siteUrl: string;
  basePath: string;
  explorerUrl: string;
  explorerApiUrl: string;
  yieldChartMinApy?: number;
}

/**
 * Public nodes used when NEXT_PUBLIC_FALLBACK_NODE_URLS is not set. Each needs the blockchain index
 * and CORS (see docs/github-pages.md, "Check the Nodes").
 */
export const DEFAULT_FALLBACK_NODE_URLS: readonly string[] = [
  "https://node-p2p.ergoplatform.com",
  "https://node.ergopool.io",
  "https://ergo1.oette.info",
  "https://node.sigmaspace.io",
];

function isLocalhostUrl(url: string): boolean {
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/i.test(url);
}

function assertNodeUrl(variable: string, url: string): void {
  if (!URL.canParse(url) || (!/^https:\/\//i.test(url) && !isLocalhostUrl(url))) {
    throw new Error(`Gluon UI configuration error: ${variable} "${url}" must be an HTTPS URL (or http://localhost for dev).`);
  }
}

/** Unset: the default public nodes (none if the primary is a local node). Empty: no fallbacks. */
function parseFallbackNodeUrls(value: string | undefined, primaryUrl: string): string[] {
  if (value === undefined) return isLocalhostUrl(primaryUrl) ? [] : [...DEFAULT_FALLBACK_NODE_URLS];
  const urls = value
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
  urls.forEach((u) => assertNodeUrl("NEXT_PUBLIC_FALLBACK_NODE_URLS", u));
  return urls;
}

// Registry for dynamic test deployments when SDK DEPLOYMENTS is empty
const testDeployments = new Map<string, GluonDeployment>();

export function registerTestDeployment(deployment: GluonDeployment): void {
  testDeployments.set(deployment.name, deployment);
}

export function resolveDeployment(
  name: string,
  bundled: readonly GluonDeployment[],
  testRegistry: ReadonlyMap<string, GluonDeployment>
): GluonDeployment {
  const fromTest = testRegistry.get(name);
  if (fromTest) return fromTest;

  const fromBundled = bundled.find((d) => d.name === name);
  if (fromBundled) return fromBundled;

  throw new Error(`Gluon UI configuration error: NEXT_PUBLIC_GLUON_DEPLOYMENT "${name}" was not found in DEPLOYMENTS.`);
}

export function validateEnv(bundledDeployments: readonly GluonDeployment[] = DEPLOYMENTS): EnvConfig {
  const deploymentName = process.env.NEXT_PUBLIC_GLUON_DEPLOYMENT;
  if (!deploymentName) {
    throw new Error("Gluon UI configuration error: NEXT_PUBLIC_GLUON_DEPLOYMENT is required.");
  }

  const foundDeployment = resolveDeployment(deploymentName, bundledDeployments, testDeployments);
  getPresentation(deploymentName);

  const nodeUrl = process.env.NEXT_PUBLIC_NODE_URL;
  if (!nodeUrl) {
    throw new Error("Gluon UI configuration error: NEXT_PUBLIC_NODE_URL is required.");
  }

  assertNodeUrl("NEXT_PUBLIC_NODE_URL", nodeUrl);
  const fallbackNodeUrls = parseFallbackNodeUrls(process.env.NEXT_PUBLIC_FALLBACK_NODE_URLS, nodeUrl);
  const nodeUrls = [...new Set([nodeUrl, ...fallbackNodeUrls].map((u) => u.replace(/\/+$/, "")))];

  const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";
  if (basePath !== "") {
    if (!basePath.startsWith("/")) {
      throw new Error(`Gluon UI configuration error: NEXT_PUBLIC_BASE_PATH "${basePath}" must start with "/".`);
    }
    if (basePath.endsWith("/")) {
      throw new Error(`Gluon UI configuration error: NEXT_PUBLIC_BASE_PATH "${basePath}" must not end with "/".`);
    }
  }

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "";
  if (siteUrl !== "") {
    let parsed: URL;
    try {
      parsed = new URL(siteUrl);
    } catch {
      throw new Error(`Gluon UI configuration error: NEXT_PUBLIC_SITE_URL "${siteUrl}" must be a valid absolute URL.`);
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Gluon UI configuration error: NEXT_PUBLIC_SITE_URL "${siteUrl}" must use http: or https:.`);
    }

    if (parsed.search || parsed.hash) {
      throw new Error(`Gluon UI configuration error: NEXT_PUBLIC_SITE_URL "${siteUrl}" must not contain query parameters or hash fragments.`);
    }

    if (!siteUrl.endsWith("/")) {
      throw new Error(`Gluon UI configuration error: NEXT_PUBLIC_SITE_URL "${siteUrl}" must end with a trailing slash "/".`);
    }
  }

  const explorerUrl = process.env.NEXT_PUBLIC_EXPLORER_URL || "https://explorer.ergoplatform.com";
  const explorerApiUrl = process.env.NEXT_PUBLIC_EXPLORER_API_URL || "https://api.ergoplatform.com/api/v1";

  const minApyStr = process.env.NEXT_PUBLIC_YIELD_CHART_MIN_APY;
  const yieldChartMinApy = minApyStr ? parseFloat(minApyStr) : undefined;

  if (typeof window === "undefined" && process.env.NODE_ENV !== "test") {
    console.log(`Gluon UI: ${deploymentName}, nodes ${nodeUrls.join(", ")}`);
  }

  return {
    deploymentName,
    deployment: foundDeployment,
    nodeUrl,
    nodeUrls,
    siteUrl,
    basePath,
    explorerUrl,
    explorerApiUrl,
    yieldChartMinApy,
  };
}

let cachedEnv: EnvConfig | null = null;

export function getEnv(): EnvConfig {
  if (!cachedEnv || process.env.NODE_ENV === "test") {
    if (process.env.NODE_ENV === "test" && !process.env.NEXT_PUBLIC_GLUON_DEPLOYMENT) {
      return {} as EnvConfig;
    }
    cachedEnv = validateEnv();
  }
  return cachedEnv;
}

// Validate on module import
export const env = getEnv();
