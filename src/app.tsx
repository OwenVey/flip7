import { Title } from "@solidjs/meta";
import { onSettled } from "solid-js";

import RouteContent from "./components/route-content";
import { listenForInstallPrompt } from "./lib/install-prompt";
import { PwaUpdates } from "./lib/pwa-updates";
import { paths, Router } from "./router";

import "@ui-sdk/core/layer.css";
import "./app.css";
import "@ui-sdk/core/web.css";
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
            <RouteContent home={paths()}>{props.children}</RouteContent>
          </PwaUpdates>
        </>
      )}
    </Router>
  );
}
