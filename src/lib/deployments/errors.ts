export class DeliveryError extends Error {
  constructor(message: string, public readonly retryable = false, public readonly uncertain = false, public readonly retryAfterMs?: number) {
    super(message); this.name = "DeliveryError";
  }
}
