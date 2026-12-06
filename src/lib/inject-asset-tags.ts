interface Writable {
  end: () => void;
  write: (chunk: string) => void;
}

interface AssetTags {
  body: string;
  head: string;
}

const insertBefore = (chunk: string, marker: string, tags: string) => {
  const index = chunk.indexOf(marker);

  return index === -1
    ? null
    : `${chunk.slice(0, index)}${tags}${chunk.slice(index)}`;
};

/**
 * Wraps a streamed render's writer so the build's asset tags land before the
 * first `</head>` and `</body>`. Solid writes the document shell in one chunk;
 * body tags that never found `</body>` are written before the stream ends.
 */
export const injectAssetTags = (writable: Writable, tags: AssetTags) => {
  let headDone = tags.head === "";
  let bodyDone = tags.body === "";

  const wrapped: Writable = {
    end: () => {
      if (!bodyDone) {
        writable.write(tags.body);
      }

      writable.end();
    },
    write: (chunk) => {
      let next = chunk;

      if (!headDone) {
        const withHead = insertBefore(next, "</head>", tags.head);

        if (withHead !== null) {
          next = withHead;
          headDone = true;
        }
      }

      if (!bodyDone) {
        const withBody = insertBefore(next, "</body>", tags.body);

        if (withBody !== null) {
          next = withBody;
          bodyDone = true;
        }
      }

      writable.write(next);
    },
  };

  return wrapped;
};
