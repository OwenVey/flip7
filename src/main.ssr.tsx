import {
  createRequestEvent,
  createSSRResponse,
  renderToStream,
} from "@solidjs/web";
import { provideRequestEvent } from "@solidjs/web/storage";
import { defineRender } from "void";

import App from "./app";
import Document from "./document";

export default defineRender(async (c, assetTags) => {
  const event = createRequestEvent(c.req.raw);

  return await provideRequestEvent(event, async () => {
    const html = await renderToStream(
      () => (
        <Document>
          <App />
        </Document>
      ),
      { signal: c.req.raw.signal }
    );

    const headInjection = `${assetTags.css}${assetTags.preloads}`;

    const injected = html
      .replace("</head>", `${headInjection}</head>`)
      .replace("</body>", `${assetTags.body}</body>`);

    return createSSRResponse(injected, event);
  });
});
