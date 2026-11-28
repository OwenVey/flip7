import { Title } from "@solidjs/meta";
import { Loading, onSettled } from "solid-js";

import { listenForInstallPrompt } from "./lib/install-prompt";
import { PwaUpdates } from "./lib/pwa-updates";
import { Router } from "./router";

import "@ui-sdk/core/web.css";
import "./app.css";
import "./styles/index.css";

export default function App() {
  onSettled(() => {
    const stopListening = listenForInstallPrompt();

    return stopListening;
  });

  return (
    <Router>
      {(props) => (
        <>
          <Title>Flip 7</Title>
          <PwaUpdates>
            <Loading fallback={<main>Loading…</main>}>{props.children}</Loading>
          </PwaUpdates>
        </>
      )}
    </Router>
  );
}
