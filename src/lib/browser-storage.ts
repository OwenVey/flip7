export type ItemStorage = Pick<Storage, "getItem" | "removeItem" | "setItem">;

export const browserStorage = (pick: () => Storage) => {
  const access = <T>(operation: (storage: Storage) => T) => {
    try {
      return operation(pick());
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
