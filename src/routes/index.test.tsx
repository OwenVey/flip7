import { createRouter, memoryHistory } from "@solidjs/router";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { configureServerFunctionsClient } from "@solidjs/web/server-functions/client";
import { createAgent } from "@ui-sdk/solid/agent";
import { flush } from "solid-js";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import Home from ".";
import { rememberRoom, tokenKey } from "../lib/recent-rooms";
import {
  ROOM_CREATE_FAILED_MESSAGE,
  ROOM_CREATE_RATE_LIMITED_MESSAGE,
} from "../lib/room-creation-contract";

const rpcResponse = (value: boolean | string) =>
  Response.json(value, { headers: { "X-Server-Function-Format": "8" } });

const renderHome = (path = "/") => {
  const history = memoryHistory(path);

  const Router = createRouter({
    history,
    routes: [{ component: Home, path: "/" }],
  });

  render(() => <Router>{(props) => props.children}</Router>);

  return history;
};

describe(Home, () => {
  beforeEach(() => {
    // oxlint-disable-next-line landmines-testing/no-test-doubles -- jsdom lacks matchMedia, which the footer's rules dialog reads.
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    configureServerFunctionsClient({ fetch: null });
  });

  it("blocks submission when the room code is empty or incomplete", async () => {
    renderHome();
    const code = screen.getByRole("textbox", { name: "Room code" });
    const join = screen.getByRole("button", { name: "Join room" });

    join.click();
    flush();
    expect(code).toHaveAccessibleDescription("Enter the 5-letter room code.");

    const result = await createAgent().act({
      steps: [{ action: "setValue", args: ["ab"], ref: "Room code" }],
    });

    expect(result.error).toBeUndefined();
    join.click();
    await waitFor(() => {
      expect(code).toHaveAccessibleDescription("Enter the 5-letter room code.");
    });
  });

  it("fills the five slots and joins with the normalized code", async () => {
    configureServerFunctionsClient({
      fetch: (_, request) => rpcResponse(request.body === "ABCDE"),
    });
    const history = renderHome();
    const code = screen.getByRole("textbox", { name: "Room code" });

    code.focus();
    flush();

    fireEvent.input(code, { target: { value: "abcde" } });
    flush();

    expect(code).toHaveAttribute("autocomplete", "off");
    expect(code).toHaveValue("abcde");
    expect(code).toBeValid();
    expect(
      document.querySelectorAll('[data-slot="otp-input-slot"][data-filled]')
    ).toHaveLength(5);
    screen.getByRole("button", { name: "Join room" }).click();
    await waitFor(() => {
      expect(history.get()).toBe("/room/ABCDE");
    });
  });

  it("fills the slots from a pasted room link", async () => {
    configureServerFunctionsClient({
      fetch: (_, request) => rpcResponse(request.body === "FGHJK"),
    });
    const history = renderHome();
    const code = screen.getByRole("textbox", { name: "Room code" });

    code.focus();
    flush();

    const pasted = fireEvent.paste(code, {
      clipboardData: {
        getData: () => "https://flip7.example/room/fghjk",
      },
    });

    flush();

    expect(pasted).toBeFalsy();
    expect(code).toHaveValue("FGHJK");
    expect(code).toBeValid();
    screen.getByRole("button", { name: "Join room" }).click();
    await waitFor(() => {
      expect(history.get()).toBe("/room/FGHJK");
    });
  });

  it("shows an inline error for a missing room and allows correction", async () => {
    const history = renderHome();
    const reply = Promise.withResolvers<Response>();
    configureServerFunctionsClient({ fetch: async () => await reply.promise });
    const code = screen.getByRole("textbox", { name: "Room code" });

    fireEvent.input(code, { target: { value: "abcde" } });
    flush();
    screen.getByRole("button", { name: "Join room" }).click();
    flush();
    expect(
      screen.getByRole("button", { name: "Checking room…" })
    ).toBeDisabled();

    reply.resolve(rpcResponse(false));
    await waitFor(() => {
      expect(code).toHaveAccessibleDescription(
        "Room not found. Check the code and try again."
      );
    });
    expect(history.get()).toBe("/");
    fireEvent.input(code, { target: { value: "abcdf" } });
    flush();
    expect(code).toBeValid();
  });

  it("opens the room page when the room check fails", async () => {
    configureServerFunctionsClient({
      fetch: () => new Response(null, { status: 503 }),
    });
    const history = renderHome();
    const code = screen.getByRole("textbox", { name: "Room code" });

    fireEvent.input(code, { target: { value: "abcde" } });
    flush();
    screen.getByRole("button", { name: "Join room" }).click();
    await waitFor(() => {
      expect(code).not.toHaveAccessibleDescription(
        "Couldn't check that room. Try again."
      );
      expect(history.get()).toBe("/room/ABCDE");
    });
  });

  it("prevents another room creation while the first is pending", async () => {
    const history = renderHome();
    const reply = Promise.withResolvers<Response>();
    let requests = 0;
    configureServerFunctionsClient({
      fetch: async () => {
        requests += 1;

        return await reply.promise;
      },
    });
    const create = screen.getByRole("button", { name: "Create room" });

    create.click();
    flush();
    expect(create).toHaveAccessibleName("Creating room…");
    expect(create).toBeDisabled();
    create.click();
    expect(requests).toBe(1);

    reply.resolve(rpcResponse("ABCDE"));
    await waitFor(() => {
      expect(history.get()).toBe("/room/ABCDE");
    });
  });

  it("shows a retryable error when room creation is rate limited", async () => {
    let attempt = 0;
    configureServerFunctionsClient({
      fetch: () => {
        attempt += 1;

        return attempt === 1
          ? new Response(null, {
              headers: { "Retry-After": "60" },
              status: 429,
            })
          : rpcResponse("ABCDE");
      },
    });
    const history = renderHome();
    const create = screen.getByRole("button", { name: "Create room" });

    create.click();

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        ROOM_CREATE_RATE_LIMITED_MESSAGE
      );
    });
    expect(history.get()).toBe("/");
    expect(create).toBeEnabled();
    expect(create).toHaveAccessibleName("Create room");

    create.click();
    await waitFor(() => {
      expect(history.get()).toBe("/room/ABCDE");
    });
  });

  it("shows a fallback error when room creation fails for another reason", async () => {
    configureServerFunctionsClient({
      fetch: () => new Response(null, { status: 500 }),
    });
    const history = renderHome();
    const create = screen.getByRole("button", { name: "Create room" });

    create.click();

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        ROOM_CREATE_FAILED_MESSAGE
      );
    });
    expect(history.get()).toBe("/");
    expect(create).toBeEnabled();
  });

  it("offers to rejoin saved rooms that still exist", async () => {
    for (const code of ["ABCDE", "FGHJK"]) {
      localStorage.setItem(tokenKey(code), `token-${code}`);
    }

    rememberRoom(localStorage, "ABCDE", Date.now() - 2 * 3_600_000);
    rememberRoom(localStorage, "FGHJK", Date.now() - 60_000);
    configureServerFunctionsClient({
      fetch: (_, request) => rpcResponse(request.body === "ABCDE"),
    });
    const history = renderHome();

    const rejoin = await screen.findByRole("button", {
      name: "Rejoin room ABCDE",
    });

    expect(screen.getByText("2 hours ago")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Rejoin room FGHJK" })
    ).not.toBeInTheDocument();
    expect(localStorage.getItem(tokenKey("FGHJK"))).toBeNull();

    rejoin.click();
    await waitFor(() => {
      expect(history.get()).toBe("/room/ABCDE");
    });
  });

  it("fills five rejoin slots when a recent room is gone", async () => {
    const codes = ["ABCDE", "FGHJK", "KLMNP", "PQRST", "UVWXY", "XYZAB"];

    for (const [index, code] of codes.entries()) {
      localStorage.setItem(tokenKey(code), `token-${code}`);
      rememberRoom(localStorage, code, Date.now() - (codes.length - index));
    }

    configureServerFunctionsClient({
      fetch: (_, request) => rpcResponse(request.body !== "XYZAB"),
    });
    renderHome();

    await expect(
      screen.findByRole("button", { name: "Rejoin room ABCDE" })
    ).resolves.toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /^Rejoin room/u })
    ).toHaveLength(5);
    expect(localStorage.getItem(tokenKey("XYZAB"))).toBeNull();
  });
});
