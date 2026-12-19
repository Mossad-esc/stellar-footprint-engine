import { logger } from "./logger";

type State = "closed" | "open" | "half-open";

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  recoveryTimeMs?: number;
  shouldRecordFailure?: (err: unknown) => boolean;
}

export class CircuitBreaker {
  private state: State = "closed";
  private failures = 0;
  private openedAt: number | null = null;
  private halfOpenInFlight = false;

  private readonly failureThreshold: number;
  private readonly recoveryTimeMs: number;
  private readonly shouldRecordFailure: (err: unknown) => boolean;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 5;
    this.recoveryTimeMs = options.recoveryTimeMs ?? 30_000;
    this.shouldRecordFailure = options.shouldRecordFailure ?? (() => true);
  }

  getState(): { state: State; failures: number; retryAfter?: number } {
    if (this.state === "open" && this.openedAt !== null) {
      const retryAfter = Math.ceil(
        (this.openedAt + this.recoveryTimeMs - Date.now()) / 1000,
      );
      return {
        state: "open",
        failures: this.failures,
        retryAfter: Math.max(0, retryAfter),
      };
    }
    return { state: this.state, failures: this.failures };
  }

  private transitionState(next: State): void {
    if (this.state === next) return;
    const previousState = this.state;
    this.state = next;
    const logFn = next === "open" ? logger.warn.bind(logger) : logger.info.bind(logger);
    logFn(
      { previousState, state: next, failures: this.failures },
      "Circuit breaker state transition",
    );
  }

  private createCircuitOpenError(): Error & {
    circuitOpen: true;
    retryAfter: number;
  } {
    const retryAfter = Math.ceil(
      ((this.openedAt ?? Date.now()) + this.recoveryTimeMs - Date.now()) / 1000,
    );
    const err = new Error("Circuit breaker is open") as Error & {
      circuitOpen: true;
      retryAfter: number;
    };
    err.circuitOpen = true;
    err.retryAfter = Math.max(1, retryAfter);
    return err;
  }

  async call<T>(fn: () => Promise<T>): Promise<T> {
    let isHalfOpenProbe = false;

    if (this.state === "open") {
      if (Date.now() - (this.openedAt ?? 0) >= this.recoveryTimeMs) {
        this.transitionState("half-open");
        this.halfOpenInFlight = true;
        isHalfOpenProbe = true;
      } else {
        throw this.createCircuitOpenError();
      }
    } else if (this.state === "half-open") {
      if (this.halfOpenInFlight) {
        throw this.createCircuitOpenError();
      }
      this.halfOpenInFlight = true;
      isHalfOpenProbe = true;
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (err) {
      if ((err as { circuitOpen?: boolean }).circuitOpen) throw err;
      if (this.shouldRecordFailure(err)) {
        this.onFailure();
      }
      throw err;
    } finally {
      if (isHalfOpenProbe) {
        this.halfOpenInFlight = false;
      }
    }
  }

  private onSuccess(): void {
    this.failures = 0;
    this.openedAt = null;
    this.halfOpenInFlight = false;
    this.transitionState("closed");
  }

  private onFailure(): void {
    this.failures += 1;
    if (this.state === "half-open" || this.failures >= this.failureThreshold) {
      this.openedAt = Date.now();
      this.halfOpenInFlight = false;
      this.transitionState("open");
    }
  }
}

const DEFAULT_FAILURE_THRESHOLD = 5;
const DEFAULT_RECOVERY_TIME_MS = 30_000;

const parsedFailureThreshold = parseInt(
  process.env.CB_FAILURE_THRESHOLD ?? String(DEFAULT_FAILURE_THRESHOLD),
  10,
);
const parsedRecoveryTimeMs = parseInt(
  process.env.CB_RECOVERY_MS ?? String(DEFAULT_RECOVERY_TIME_MS),
  10,
);

const rpcFailureThreshold =
  Number.isFinite(parsedFailureThreshold) && parsedFailureThreshold > 0
    ? parsedFailureThreshold
    : DEFAULT_FAILURE_THRESHOLD;
const rpcRecoveryTimeMs =
  Number.isFinite(parsedRecoveryTimeMs) && parsedRecoveryTimeMs > 0
    ? parsedRecoveryTimeMs
    : DEFAULT_RECOVERY_TIME_MS;

export const rpcCircuitBreaker = new CircuitBreaker({
  failureThreshold: rpcFailureThreshold,
  recoveryTimeMs: rpcRecoveryTimeMs,
});
