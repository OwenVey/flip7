import { defineDurableState } from "void/durable";

export const ROOM_CREATE_RATE_LIMIT = { limit: 20, period: 60 } as const;

interface RateLimitState {
  count: number;
  resetAt: number;
}

const INITIAL_STATE: RateLimitState = {
  count: 0,
  resetAt: 0,
};

export default defineDurableState({
  alarm: async (context) => {
    if (Date.now() >= context.state.resetAt) {
      context.state = { ...INITIAL_STATE };
      await context.storage.deleteAll();
    }
  },
  initialState: () => ({ ...INITIAL_STATE }) satisfies RateLimitState,
  methods: {
    limit: async (context, limit: number, periodMs: number) => {
      const now = Date.now();

      if (now >= context.state.resetAt) {
        const resetAt = now + periodMs;
        context.state = { count: 1, resetAt };
        await context.setAlarm(resetAt);

        return { success: true };
      }

      if (context.state.count >= limit) {
        return { success: false };
      }

      context.state.count += 1;

      return { success: true };
    },
  },
  name: "room-create-rate-limiter",
});
