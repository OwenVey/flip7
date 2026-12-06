import { hydrate } from "@solidjs/web";

import App from "./app";
import Document from "./document";

hydrate(
  () => (
    <Document>
      <App />
    </Document>
  ),
  document
);
