import { createRouter, memoryHistory } from "@solidjs/router";
import { fileRoutes } from "@solidjs/router/fs";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vite-plus/test";

import RouteContent from "./route-content";

const examplePath = "/example";
const failures = ["render", "load"] as const;

const Home = () => (
  <>
    <h1>Home</h1>
    <a href={examplePath}>Open example</a>
  </>
);

const Example = () => <h1>Example route</h1>;

const failingRoute = (failure: (typeof failures)[number]) => {
  let failed = true;

  const Page = () => {
    if (failed && failure === "render") {
      throw new Error("Route render failed");
    }

    return <Example />;
  };

  return {
    load: async () => {
      await Promise.resolve();

      if (failed && failure === "load") {
        throw new Error("Route module unavailable");
      }

      return { default: Page };
    },
    recover: () => {
      failed = false;
    },
  };
};

const renderRoute = (
  load: () => Promise<{ default: typeof Example }>,
  initialPath: string
) => {
  const history = memoryHistory(initialPath);

  const Router = createRouter({
    history,
    routes: fileRoutes([
      { $component: { require: () => ({ default: Home }) }, path: "/" },
      { $component: { import: load, src: examplePath }, path: examplePath },
    ]),
  });

  render(() => (
    <Router>
      {(props) => <RouteContent home="/">{props.children}</RouteContent>}
    </Router>
  ));

  return history;
};

describe(RouteContent, () => {
  afterEach(cleanup);

  it.each(failures)("retries a failed route %s", async (failure) => {
    const { load, recover } = failingRoute(failure);
    const history = renderRoute(load, examplePath);
    await screen.findByRole("heading", { name: "Something went wrong" });

    recover();
    screen.getByRole("button", { name: "Try again" }).click();

    await expect(
      screen.findByRole("heading", { name: "Example route" })
    ).resolves.toBeVisible();
    expect(history.get()).toBe(examplePath);
  });

  it.each(failures)(
    "returns home after navigation encounters a failed route %s",
    async (failure) => {
      const { load } = failingRoute(failure);
      const history = renderRoute(load, "/");
      screen.getByRole("link", { name: "Open example" }).click();

      const home = await screen.findByRole("link", { name: "Back to home" });
      home.click();

      await expect(
        screen.findByRole("heading", { name: "Home" })
      ).resolves.toBeVisible();
      expect(history.get()).toBe("/");
    }
  );

  it("offers no way home when the home route itself fails", async () => {
    const { load } = failingRoute("render");
    const history = memoryHistory("/");

    const Router = createRouter({
      history,
      routes: fileRoutes([
        { $component: { import: load, src: "/" }, path: "/" },
      ]),
    });

    render(() => (
      <Router>
        {(props) => <RouteContent home="/">{props.children}</RouteContent>}
      </Router>
    ));

    await screen.findByRole("heading", { name: "Something went wrong" });
    expect(
      screen.queryByRole("link", { name: "Back to home" })
    ).not.toBeInTheDocument();
  });
});
