import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { createAgent } from "@ui-sdk/solid/agent";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import RulesDialog from "./rules-dialog";

const agent = createAgent();

const stubMobileBrowser = () => {
  // oxlint-disable-next-line landmines-testing/no-test-doubles -- jsdom lacks matchMedia.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("pointer: coarse"),
  }));
  // oxlint-disable-next-line landmines-testing/no-test-doubles -- jsdom lacks IntersectionObserver.
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn<IntersectionObserver["observe"]>();
      unobserve = vi.fn<IntersectionObserver["unobserve"]>();
      disconnect = vi.fn<IntersectionObserver["disconnect"]>();
    }
  );
};

describe(RulesDialog, () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("lets an agent open the rules sheet on a phone and restores focus on close", async () => {
    stubMobileBrowser();
    render(() => <RulesDialog targetScore={200} />);

    const trigger = screen.getByRole("button", { name: "Rules" });
    expect(agent.snapshot().map((entry) => entry.label)).toContain("Rules");
    trigger.focus();

    const result = await agent.act({
      steps: [{ action: "press", ref: "Rules" }],
    });

    expect(result.error).toBeUndefined();
    const dialog = await screen.findByRole("dialog", { name: "How to play" });
    expect(dialog).toHaveAttribute("data-presentation", "sheet");

    fireEvent.click(screen.getByRole("button", { name: "Close rules" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(trigger).toHaveFocus();
    });
  });
});
