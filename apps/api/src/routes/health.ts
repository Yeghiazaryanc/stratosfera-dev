import { Router } from 'express';

export const READINESS_TIMEOUT_MS = 2_000;

export type HealthCheck = () => Promise<void>;

export interface HealthChecks {
  postgres: HealthCheck;
  redis: HealthCheck;
}

export type ComponentStatus = 'up' | 'down';

export interface ComponentHealth {
  status: ComponentStatus;
  latencyMs: number;
  /** Client-safe reason only (no stack, no driver message). */
  reason?: 'timeout' | 'error';
}

export interface ReadinessReport {
  status: 'ok' | 'degraded';
  components: Record<keyof HealthChecks, ComponentHealth>;
}

class CheckTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Health check timed out after ${String(timeoutMs)}ms`);
    this.name = 'CheckTimeoutError';
  }
}

async function withTimeout(check: HealthCheck, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new CheckTimeoutError(timeoutMs));
    }, timeoutMs);
  });
  try {
    await Promise.race([check(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export interface CheckFailure {
  component: keyof HealthChecks;
  error: unknown;
}

async function runCheck(
  check: HealthCheck,
  timeoutMs: number,
): Promise<{ health: ComponentHealth; error?: unknown }> {
  const startedAt = performance.now();
  try {
    await withTimeout(check, timeoutMs);
    return { health: { status: 'up', latencyMs: Math.round(performance.now() - startedAt) } };
  } catch (error: unknown) {
    return {
      health: {
        status: 'down',
        latencyMs: Math.round(performance.now() - startedAt),
        reason: error instanceof CheckTimeoutError ? 'timeout' : 'error',
      },
      error,
    };
  }
}

export async function checkReadiness(
  checks: HealthChecks,
  timeoutMs: number = READINESS_TIMEOUT_MS,
): Promise<{ report: ReadinessReport; failures: CheckFailure[] }> {
  const [postgres, redis] = await Promise.all([
    runCheck(checks.postgres, timeoutMs),
    runCheck(checks.redis, timeoutMs),
  ]);
  const failures: CheckFailure[] = [];
  if (postgres.health.status === 'down')
    failures.push({ component: 'postgres', error: postgres.error });
  if (redis.health.status === 'down') failures.push({ component: 'redis', error: redis.error });
  return {
    report: {
      status: failures.length === 0 ? 'ok' : 'degraded',
      components: { postgres: postgres.health, redis: redis.health },
    },
    failures,
  };
}

export interface HealthRouterDeps {
  checks: HealthChecks;
  onCheckFailure: (failure: CheckFailure, correlationId: string) => void;
  timeoutMs?: number;
}

export function createHealthRouter({
  checks,
  onCheckFailure,
  timeoutMs,
}: HealthRouterDeps): Router {
  const router = Router();

  router.get('/live', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  router.get('/ready', async (req, res) => {
    const { report, failures } = await checkReadiness(checks, timeoutMs);
    for (const failure of failures) {
      onCheckFailure(failure, req.correlationId);
    }
    res.status(report.status === 'ok' ? 200 : 503).json(report);
  });

  return router;
}
