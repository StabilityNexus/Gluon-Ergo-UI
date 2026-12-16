/**
 * @file NodeRetryButton.test.tsx
 * @description Tests of the messages and the retry button shown when no Ergo node is reachable.
 * @module test
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { GluonError, type ChainState, type GluonClient } from "@stability-nexus/gluon-ergo-sdk";
import { GluonProvider } from "@/lib/providers/GluonProvider";
import { GluonStats } from "@/lib/components/blocks/dashboard/GluonStats";
import { createFakeChainState, FakeGluonClient } from "./fakeClient";

describe("NodeRetryButton", () => {
  // framer-motion's gesture listeners need jsdom's own AbortSignal.
  const { AbortController: originalAbortController, AbortSignal: originalAbortSignal } = globalThis;
  beforeAll(() => {
    globalThis.AbortController = window.AbortController as unknown as typeof AbortController;
    globalThis.AbortSignal = window.AbortSignal as unknown as typeof AbortSignal;
  });
  afterAll(() => {
    cleanup();
    globalThis.AbortController = originalAbortController;
    globalThis.AbortSignal = originalAbortSignal;
  });
  afterEach(cleanup);

  const renderFailing = async (error: Error) => {
    const client = new FakeGluonClient("healthy");
    client.fetchChainState = async () => {
      throw error;
    };
    render(
      <GluonProvider client={client as unknown as GluonClient} pollIntervalMs={0}>
        <GluonStats />
      </GluonProvider>
    );
    await act(async () => {});
    return client;
  };

  it("retries, shows the reconnecting message meanwhile, and disappears on success", async () => {
    const client = await renderFailing(new GluonError("NODE_ERROR", "down"));
    expect(screen.getAllByText("No Ergo node is reachable.").length).toBeGreaterThan(0);

    let resolve!: (chain: ChainState) => void;
    client.fetchChainState = () => new Promise((r) => (resolve = r));
    const button = screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    await act(async () => void fireEvent.click(button));
    expect(screen.getAllByText("Reconnecting to the Ergo nodes…").length).toBeGreaterThan(0);
    expect(button.disabled).toBe(true);

    await act(async () => resolve(createFakeChainState()));
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByText("No Ergo node is reachable.")).toBeNull();
  });

  it("is not shown for protocol errors", async () => {
    await renderFailing(new GluonError("BOX_AMBIGUOUS", "updating"));
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});
