import { Title } from "@solidjs/meta";

import RouteContent from "./components/route-content";
import { paths, Router } from "./router";

import "@ui-sdk/core/layer.css";
import "./app.css";
import "@ui-sdk/core/web.css";
import "./styles/index.css";

export default function App() {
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
