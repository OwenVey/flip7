import { createSignal, onSettled } from "solid-js";

/** Tracks whether the browser tab is hidden and optionally notifies when it becomes visible again. */
export const createTabHidden = (onVisible?: () => void) => {
  const [hidden, setHidden] = createSignal(
    typeof document !== "undefined" && document.visibilityState === "hidden"
  );

  const sync = () => {
    const isHidden = document.visibilityState === "hidden";
    setHidden(isHidden);

    if (!isHidden) {
      onVisible?.();
    }
  };

  onSettled(() => {
    setHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", sync);

    return () => {
      document.removeEventListener("visibilitychange", sync);
    };
  });

  return hidden;
};
