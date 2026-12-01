export class GameError extends Error {
  override name = "GameError";
  readonly stale: boolean;

  constructor(message: string, options?: { stale?: boolean }) {
    super(message);
    this.stale = options?.stale ?? false;
  }
}
