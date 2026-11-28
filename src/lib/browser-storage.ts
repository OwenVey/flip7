export type ItemStorage = Pick<Storage, "getItem" | "removeItem" | "setItem">;

/**
 * Wraps browser storage so a refusal never breaks the page. Reading
 * `localStorage` or `sessionStorage` can throw (blocked site data, some
 * private windows), and writes can throw when storage is full, so each
 * operation reads `null` or does nothing instead.
 */
export const browserStorage = (getStorage: () => Storage) => {
  const access = <T>(operation: (storage: Storage) => T) => {
    try {
      return operation(getStorage());
    } catch {
      return null;
    }
  };

  return {
    getItem: (key) => access((storage) => storage.getItem(key)),
    removeItem: (key) => {
      access((storage) => {
        storage.removeItem(key);
      });
    },
    setItem: (key, value) => {
      access((storage) => {
        storage.setItem(key, value);
      });
    },
  } satisfies ItemStorage;
};
