import { Title } from "@solidjs/meta";
import { onSettled } from "solid-js";

import RouteContent from "./components/route-content";
import { listenForInstallPrompt } from "./lib/install-prompt";
import { paths, Router } from "./router";

import "@ui-sdk/core/web.css";
import "./app.css";
import "./styles/index.css";

export default function App() {
  onSettled(() => {
    const stopListening = listenForInstallPrompt();

    if (import.meta.env.PROD) {
      void import("virtual:pwa-register").then(({ registerSW }) =>
        registerSW({ immediate: true })
      );
    }

    return stopListening;
  });

  return (
    <Router>
      {(props) => (
        <>
          <Title>Flip 7</Title>
          <RouteContent home={paths()}>{props.children}</RouteContent>
        </>
      )}
    </Router>
  );
}
