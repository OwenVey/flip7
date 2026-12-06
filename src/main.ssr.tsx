import {
  createRequestEvent,
  createSSRResponse,
  renderToStream,
} from "@solidjs/web";
import { provideRequestEvent } from "@solidjs/web/storage";
import { defineRender } from "void";

import App from "./app";
import Document from "./document";
import { injectAssetTags } from "./lib/inject-asset-tags";

export default defineRender(async (c, assetTags) => {
  const event = createRequestEvent(c.req.raw);

  return await provideRequestEvent(event, async () => {
    const stream = renderToStream(
      () => (
        <Document>
          <App />
        </Document>
      ),
      { signal: c.req.raw.signal }
    );

    return await createSSRResponse(
      {
        pipe: (writable) => {
          stream.pipe(
            injectAssetTags(writable, {
              body: assetTags.body,
              head: `${assetTags.css}${assetTags.preloads}`,
            })
          );
        },
      },
      event
    );
  });
});
