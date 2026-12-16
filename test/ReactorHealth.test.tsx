/**
 * @file ReactorHealth.test.tsx
 * @description Component and hydration tests for props-only ReactorHealth display.
 * @module test
 */

import { describe, it, expect, afterEach } from "bun:test";
import React from "react";
import { render, screen, cleanup, act } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { GluonError } from "@stability-nexus/gluon-ergo-sdk";
import { ReactorHealth } from "@/lib/components/blockchain/reactor/ReactorHealth";
import { createFakeSnapshot } from "./fakeClient";
import { syntheticGoldDeployment } from "./setup";

describe("ReactorHealth Component Tests", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders a neutral placeholder with the same wrapper when snapshot is undefined", () => {
    const { container: placeholderContainer } = render(
      <ReactorHealth deployment={syntheticGoldDeployment} />
    );
    expect(screen.getByText("Loading reactor data…")).toBeDefined();
    expect(screen.queryByText("Ratios")).toBeNull();

    const { container: loadedContainer } = render(
      <ReactorHealth
        snapshot={createFakeSnapshot("healthy")}
        deployment={syntheticGoldDeployment}
      />
    );

    const placeholderRoot = placeholderContainer.firstElementChild;
    const loadedRoot = loadedContainer.firstElementChild;
    expect(placeholderRoot?.tagName).toBe(loadedRoot?.tagName);
    expect(placeholderRoot?.className).toBe(loadedRoot?.className);
  });

  it("renders Ratios panel with exactly Reserve ratio and Fusion ratio q gauges and no duplicate price list", () => {
    const snapshot = {
      ...createFakeSnapshot("healthy"),
      reserveRatio: 155,
    };
    const { container } = render(
      <ReactorHealth snapshot={snapshot} deployment={syntheticGoldDeployment} />
    );

    expect(screen.getByText("Ratios")).toBeDefined();
    expect(screen.getByText("Healthy")).toBeDefined();
    expect(screen.getByText("Reserve ratio")).toBeDefined();
    expect(screen.getByText("155%")).toBeDefined();
    expect(screen.getByText("Fusion ratio q")).toBeDefined();
    expect(screen.getByText("70.0 %")).toBeDefined();

    // Removed sections must not appear
    expect(screen.queryByText("Reactor health")).toBeNull();
    expect(screen.queryByText("Prices and the peg")).toBeNull();
    expect(screen.queryByText(/peg factor/i)).toBeNull();
    expect(screen.queryByText(/oracle price age/i)).toBeNull();

    const meters = screen.getAllByRole("meter");
    expect(meters).toHaveLength(2);

    // Gauge 1: Reserve ratio (0% - max(ratio, 200%))
    expect(meters[0].getAttribute("aria-valuemin")).toBe("0");
    expect(meters[0].getAttribute("aria-valuemax")).toBe("200");
    expect(screen.getByText("0%")).toBeDefined();
    expect(screen.getByText("200%")).toBeDefined();
    expect(meters[0].getAttribute("aria-valuenow")).toBe("155");
    expect(meters[0].getAttribute("aria-valuetext")).toBe("155%");

    // Gauge 2: Fusion ratio q (0% - 100%)
    expect(meters[1].getAttribute("aria-valuemin")).toBe("0");
    expect(meters[1].getAttribute("aria-valuemax")).toBe("100");
    expect(meters[1].getAttribute("aria-valuenow")).toBe("70");
    expect(meters[1].getAttribute("aria-valuetext")).toBe("70.0% (Healthy)");

    const text = container.textContent ?? "";
    expect(text).not.toContain("USD");

    const liveRegions = container.querySelectorAll('[aria-live="polite"]');
    expect(liveRegions).toHaveLength(2);
    expect(liveRegions[0]?.textContent).toBe("Reserve ratio: 155%");
    expect(liveRegions[1]?.textContent).toBe("Fusion ratio q: 70.0% (Healthy)");
  });

  it("politely announces updated readings without including scale legends", () => {
    const initialSnapshot = {
      ...createFakeSnapshot("healthy"),
      reserveRatio: 155,
    };
    const updatedSnapshot = {
      ...createFakeSnapshot("healthy"),
      reserveRatio: 201,
    };

    const { container, rerender } = render(
      <ReactorHealth snapshot={initialSnapshot} deployment={syntheticGoldDeployment} />
    );

    const liveRegionsBefore = container.querySelectorAll('[aria-live="polite"]');
    expect(liveRegionsBefore[0]?.textContent).toBe("Reserve ratio: 155%");
    expect(liveRegionsBefore[0]?.textContent).not.toContain("200%");

    rerender(
      <ReactorHealth snapshot={updatedSnapshot} deployment={syntheticGoldDeployment} />
    );

    const liveRegionsAfter = container.querySelectorAll('[aria-live="polite"]');
    expect(liveRegionsAfter[0]?.textContent).toBe("Reserve ratio: 201%");
    expect(liveRegionsAfter[0]?.textContent).not.toContain("200%");
  });

  it("renders directional below/above healthy range wording and extends the reserve scale above 200% or handles missing reserveRatio", () => {
    const below = {
      ...createFakeSnapshot("below-range"),
      reserveRatio: 350,
    };
    render(<ReactorHealth snapshot={below} deployment={syntheticGoldDeployment} />);

    expect(screen.getByText("Outside the healthy range (below 50%)")).toBeDefined();
    expect(screen.getByText("45.0 %")).toBeDefined();
    // The value and the scale's max label both read 350%
    expect(screen.getAllByText("350%")).toHaveLength(2);

    const metersBelow = screen.getAllByRole("meter");
    expect(metersBelow[0].getAttribute("aria-valuemax")).toBe("350");
    expect(metersBelow[0].getAttribute("aria-valuenow")).toBe("350");
    expect(metersBelow[0].getAttribute("aria-valuetext")).toBe("350%");

    cleanup();

    const above = {
      ...createFakeSnapshot("above-range"),
      reserveRatio: Number.NaN,
    };
    render(<ReactorHealth snapshot={above} deployment={syntheticGoldDeployment} />);
    expect(screen.getByText("Outside the healthy range (above 98%)")).toBeDefined();
    expect(screen.getByText("99.0 %")).toBeDefined();
    expect(screen.getByText("—")).toBeDefined();

    const metersAbove = screen.getAllByRole("meter");
    expect(metersAbove[0].getAttribute("aria-valuetext")).toBe("—");
  });

  it("renders error message instead of loading text when status is error without snapshot", () => {
    // 1. Generic error without explicit error object
    const { rerender } = render(
      <ReactorHealth deployment={syntheticGoldDeployment} status="error" />
    );
    expect(screen.getByText("Could not load the reactor state. Retrying.")).toBeDefined();
    expect(screen.queryByText("Loading reactor data…")).toBeNull();

    // 2. NODE_ERROR
    rerender(
      <ReactorHealth
        deployment={syntheticGoldDeployment}
        status="error"
        error={new GluonError("NODE_ERROR", "network down")}
      />
    );
    expect(screen.getByText("No Ergo node is reachable.")).toBeDefined();
    expect(screen.queryByText("Loading reactor data…")).toBeNull();

    // 3. BOX_AMBIGUOUS
    rerender(
      <ReactorHealth
        deployment={syntheticGoldDeployment}
        status="error"
        error={new GluonError("BOX_AMBIGUOUS", "mempool race")}
      />
    );
    expect(screen.getByText("The reactor or the oracle is being updated; retrying.")).toBeDefined();

    // 4. ORACLE_STALE
    rerender(
      <ReactorHealth
        deployment={syntheticGoldDeployment}
        status="error"
        error={new GluonError("ORACLE_STALE", "stale price")}
      />
    );
    expect(screen.getByText("Waiting for the next oracle update.")).toBeDefined();
  });

  it("renders metrics with stale indicator and muted badge when snapshot is present and status is error", () => {
    const snapshot = createFakeSnapshot("healthy");
    render(
      <ReactorHealth
        snapshot={snapshot}
        deployment={syntheticGoldDeployment}
        status="error"
        error={new GluonError("NODE_ERROR", "connection refused")}
      />
    );

    // Metrics are retained
    expect(screen.getByText("Ratios")).toBeDefined();
    expect(screen.getByText("Healthy")).toBeDefined();
    expect(screen.getByText("70.0 %")).toBeDefined();
    expect(screen.getAllByRole("meter")).toHaveLength(2);

    // Stale status line is visible with role="status"
    const statusLine = screen.getByRole("status");
    expect(statusLine.textContent).toContain(
      "Last update failed; showing the last known data. Retrying."
    );

    // Status badge has muted treatment and data-stale attribute
    const badge = screen.getByText("Healthy");
    expect(badge.className).toContain("bg-muted");
    expect(badge.className).toContain("text-muted-foreground");
    expect(badge.className).not.toContain("bg-emerald-500");
    expect(badge.getAttribute("data-stale")).toBe("true");
  });

  it("renders normal metrics with no stale warning and styled badge when status is ready or loading", () => {
    const snapshot = createFakeSnapshot("healthy");
    const { rerender } = render(
      <ReactorHealth
        snapshot={snapshot}
        deployment={syntheticGoldDeployment}
        status="ready"
      />
    );

    // No stale line
    expect(screen.queryByRole("status")).toBeNull();
    expect(
      screen.queryByText("Last update failed; showing the last known data. Retrying.")
    ).toBeNull();

    // Badge has normal emerald style
    const readyBadge = screen.getByText("Healthy");
    expect(readyBadge.className).toContain("bg-emerald-500/15");
    expect(readyBadge.getAttribute("data-stale")).toBeNull();

    // Same for status="loading" with existing snapshot
    rerender(
      <ReactorHealth
        snapshot={snapshot}
        deployment={syntheticGoldDeployment}
        status="loading"
      />
    );
    expect(screen.queryByRole("status")).toBeNull();
    const loadingBadge = screen.getByText("Healthy");
    expect(loadingBadge.className).toContain("bg-emerald-500/15");
    expect(loadingBadge.getAttribute("data-stale")).toBeNull();
  });

  it("hydrates both placeholder and snapshot views cleanly with zero recoverable or console errors", async () => {
    const cases = [
      { label: "placeholder", element: <ReactorHealth deployment={syntheticGoldDeployment} /> },
      {
        label: "error-placeholder",
        element: (
          <ReactorHealth
            deployment={syntheticGoldDeployment}
            status="error"
            error={new GluonError("NODE_ERROR", "network down")}
          />
        ),
      },
      {
        label: "snapshot",
        element: (
          <ReactorHealth
            snapshot={createFakeSnapshot("healthy")}
            deployment={syntheticGoldDeployment}
          />
        ),
      },
      {
        label: "stale-snapshot",
        element: (
          <ReactorHealth
            snapshot={createFakeSnapshot("healthy")}
            deployment={syntheticGoldDeployment}
            status="error"
          />
        ),
      },
    ];

    for (const testCase of cases) {
      const html = renderToString(testCase.element);
      const container = document.createElement("div");
      container.innerHTML = html;
      document.body.appendChild(container);

      const recoverableErrors: Error[] = [];
      const consoleErrors: string[] = [];
      const originalConsoleError = console.error;
      console.error = (...args: unknown[]) => {
        consoleErrors.push(args.map(String).join(" "));
        originalConsoleError(...args);
      };

      let root: ReturnType<typeof hydrateRoot> | undefined;
      try {
        await act(async () => {
          root = hydrateRoot(container, testCase.element, {
            onRecoverableError(error) {
              recoverableErrors.push(error as Error);
            },
          });
        });

        expect(recoverableErrors.length).toBe(0);
        expect(consoleErrors.length).toBe(0);
      } finally {
        console.error = originalConsoleError;
        if (root) {
          await act(async () => {
            root?.unmount();
          });
        }
        container.remove();
      }
    }
  });
});

