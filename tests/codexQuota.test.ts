import { afterEach, describe, expect, test } from 'bun:test';
import type { TFunction } from 'i18next';
import type { FetchQueue } from '@/features/quota/fetchQueue';
import type { QuotaFileEntry } from '@/features/quota/logic';
import { QUOTA_ADAPTERS, type QuotaCardState } from '@/features/quota/providers';
import { CODEX_CONFIG, buildCodexQuotaWindows } from '@/features/quota/providers/codex/data';
import { pendingFreeReads, scheduleFreeReads } from '@/features/quota/supplement';
import { apiCallApi, type ApiCallRequest, type ApiCallResult } from '@/services/api';
import type { AuthFileItem, CodexQuotaState, CodexUsagePayload } from '@/types';
import {
  CODEX_RATE_LIMIT_RESET_CREDITS_URL,
  CODEX_USAGE_URL,
  WEEKLY_PERIOD_HOURS,
  normalizeCodexResetCreditsPayload,
  parseCodexUsagePayload,
} from '@/utils/quota';

const t = ((key: string) => key) as TFunction;

const originalRequest = apiCallApi.request;
afterEach(() => {
  apiCallApi.request = originalRequest;
});

const immediateQueue: FetchQueue = {
  run: (task) => task(),
};

const apiResult = (statusCode: number, body: unknown): ApiCallResult => ({
  statusCode,
  header: {},
  bodyText: typeof body === 'string' ? body : JSON.stringify(body),
  body,
});

const CURRENT_CODEX_USAGE_PAYLOAD: CodexUsagePayload = {
  plan_type: 'pro',
  rate_limit: {
    allowed: true,
    limit_reached: false,
    primary_window: {
      used_percent: 1,
      limit_window_seconds: 604800,
      reset_after_seconds: 601888,
      reset_at: 1785902974,
    },
    secondary_window: null,
  },
  code_review_rate_limit: null,
  additional_rate_limits: [
    {
      limit_name: 'GPT-5.3-Codex-Spark',
      metered_feature: 'codex_bengalfox',
      rate_limit: {
        allowed: true,
        limit_reached: false,
        primary_window: {
          used_percent: 0,
          limit_window_seconds: 604800,
          reset_after_seconds: 602111,
          reset_at: 1785903197,
        },
        secondary_window: null,
      },
    },
  ],
  rate_limit_reset_credits: {
    available_count: 1,
    applicable_available_count: 0,
  },
};

describe('Codex current usage payload', () => {
  test('parses the proxied JSON body and classifies both primary weekly windows', () => {
    const payload = parseCodexUsagePayload(JSON.stringify(CURRENT_CODEX_USAGE_PAYLOAD));
    expect(payload).not.toBeNull();

    const windows = buildCodexQuotaWindows(payload!, t);

    expect(windows.map(({ id }) => id)).toEqual(['weekly', 'gpt-5-3-codex-spark-weekly-0']);
    expect(windows.map(({ labelKey }) => labelKey)).toEqual([
      'codex_quota.secondary_window',
      'codex_quota.additional_secondary_window',
    ]);
    expect(windows.map(({ usedPercent }) => usedPercent)).toEqual([1, 0]);
    expect(windows[1]?.labelParams).toEqual({ name: 'GPT-5.3-Codex-Spark' });
  });

  test('backfills the weekly period on legacy payloads without window seconds', () => {
    // No limit_window_seconds anywhere: classification falls back to
    // primary/secondary ordering. The card labels the secondary window weekly,
    // so the weekly sort and the timeline must see it as one too.
    const legacy: CodexUsagePayload = {
      plan_type: 'plus',
      rate_limit: {
        allowed: true,
        limit_reached: false,
        primary_window: { used_percent: 10, reset_after_seconds: 3600 },
        secondary_window: { used_percent: 20, reset_after_seconds: 24 * 3600 },
      },
    };

    const windows = buildCodexQuotaWindows(legacy, t);
    expect(windows.map(({ id }) => id)).toEqual(['five-hour', 'weekly']);
    expect(windows.find(({ id }) => id === 'weekly')?.periodHours).toBe(WEEKLY_PERIOD_HOURS);
    // The five-hour guess stays unstated — session-mode rendering must not
    // treat an unknown window as a real 5-hour one.
    expect(windows.find(({ id }) => id === 'five-hour')?.periodHours).toBeNull();
  });

  test('shows reset support when total credits remain but none currently apply', () => {
    const summary = normalizeCodexResetCreditsPayload(
      CURRENT_CODEX_USAGE_PAYLOAD.rate_limit_reset_credits
    );

    expect(summary.invalidPayload).toBeFalse();
    expect(summary.availableCount).toBe(1);
    expect(summary.applicableAvailableCount).toBe(0);

    const quota: CodexQuotaState = {
      status: 'success',
      windows: [],
      rateLimitResetCreditsAvailableCount: summary.availableCount,
      rateLimitResetCreditsApplicableAvailableCount: summary.applicableAvailableCount,
    };
    expect(CODEX_CONFIG.canResetQuota?.(quota)).toBeTrue();
  });

  test('keeps reset support for legacy payloads without applicable count', () => {
    const quota: CodexQuotaState = {
      status: 'success',
      windows: [],
      rateLimitResetCreditsAvailableCount: 1,
    };

    expect(CODEX_CONFIG.canResetQuota?.(quota)).toBeTrue();
  });
});

describe('Codex quota auto-priming', () => {
  const file = {
    name: 'codex-seat.json',
    auth_index: 'codex-1',
    id_token: { chatgpt_account_id: 'acct-123' },
  } as unknown as AuthFileItem;

  const makeHarness = (initial: Record<string, QuotaCardState> = {}) => {
    let store: Record<string, QuotaCardState> = { ...initial };
    const asked = new Set<string>();
    const ctx = {
      adapter: QUOTA_ADAPTERS.codex,
      t,
      queue: immediateQueue,
      asked,
      isCurrent: () => true,
      read: () => store,
      write: (update: (prev: Record<string, QuotaCardState>) => Record<string, QuotaCardState>) => {
        store = update(store);
      },
    };
    return {
      ctx,
      getStore: () => store,
      setStore: (next: Record<string, QuotaCardState>) => {
        store = next;
      },
    };
  };

  test('schedules unpainted Codex cards (including disabled seats) for priming', () => {
    const enabledEntry = { file, type: 'codex' } as QuotaFileEntry;
    const disabledEntry = {
      file: { ...file, name: 'codex-disabled.json', disabled: true } as unknown as AuthFileItem,
      type: 'codex',
    } as QuotaFileEntry;

    expect(
      pendingFreeReads([enabledEntry, disabledEntry], {}, QUOTA_ADAPTERS.codex, new Set())
    ).toEqual([enabledEntry, disabledEntry]);
    expect(
      pendingFreeReads(
        [enabledEntry],
        { [file.name]: { status: 'idle' } },
        QUOTA_ADAPTERS.codex,
        new Set()
      )
    ).toEqual([enabledEntry]);
  });

  test('primes windows, plan tier, and reset credits once per generation', async () => {
    const calls: ApiCallRequest[] = [];
    apiCallApi.request = (async (payload: ApiCallRequest) => {
      calls.push(payload);
      if (payload.url === CODEX_USAGE_URL) {
        return apiResult(200, CURRENT_CODEX_USAGE_PAYLOAD);
      }
      if (payload.url === CODEX_RATE_LIMIT_RESET_CREDITS_URL) {
        return apiResult(200, {
          available_count: 1,
          credits: [
            {
              id: 'rc-1',
              reset_type: 'codex_rate_limits',
              status: 'available',
              granted_at: '2026-12-01T00:00:00Z',
              expires_at: '2027-01-15T00:00:00Z',
            },
          ],
        });
      }
      throw new Error(`Unexpected URL: ${payload.url}`);
    }) as typeof apiCallApi.request;

    const entry = { file, type: 'codex' } as QuotaFileEntry;
    const h = makeHarness();

    await Promise.all(scheduleFreeReads([entry], h.ctx));

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${CODEX_USAGE_URL}`,
      `GET ${CODEX_RATE_LIMIT_RESET_CREDITS_URL}`,
    ]);
    expect(calls[0]?.header?.['Authorization']).toBe('Bearer $TOKEN$');
    expect(calls[0]?.header?.['Chatgpt-Account-Id']).toBe('acct-123');

    const primed = h.getStore()[file.name] as CodexQuotaState | undefined;
    expect(primed?.status).toBe('success');
    expect(primed?.planType).toBe('pro');
    expect(primed?.windows.map((w) => w.id)).toEqual(['weekly', 'gpt-5-3-codex-spark-weekly-0']);
    expect(primed?.rateLimitResetCreditsAvailableCount).toBe(1);
    expect(primed?.rateLimitResetCredits).toHaveLength(1);
    expect(primed && CODEX_CONFIG.canResetQuota?.(primed)).toBeTrue();

    // Subsequent renders in the same generation must not re-fetch.
    await Promise.all(scheduleFreeReads([entry], h.ctx));
    expect(calls).toHaveLength(2);
  });

  test('records 401 prime error without calling reset credits or retry-looping', async () => {
    const calls: ApiCallRequest[] = [];
    apiCallApi.request = (async (payload: ApiCallRequest) => {
      calls.push(payload);
      return apiResult(401, { error: { code: 'token_revoked', message: 'Token revoked' } });
    }) as typeof apiCallApi.request;

    const entry = { file, type: 'codex' } as QuotaFileEntry;
    const h = makeHarness();

    await Promise.all(scheduleFreeReads([entry], h.ctx));

    expect(calls.map((c) => c.url)).toEqual([CODEX_USAGE_URL]);
    const state = h.getStore()[file.name];
    expect(state?.status).toBe('error');
    expect(state?.errorStatus).toBe(401);
    expect(state?.primeFailed).toBeTrue();

    // Re-running scheduleFreeReads on subsequent renders must not loop.
    await Promise.all(scheduleFreeReads([entry], h.ctx));
    expect(calls).toHaveLength(1);
  });

  test('keeps primed windows when reset-credits fetch fails', async () => {
    apiCallApi.request = (async (payload: ApiCallRequest) => {
      if (payload.url === CODEX_USAGE_URL) {
        return apiResult(200, CURRENT_CODEX_USAGE_PAYLOAD);
      }
      return apiResult(500, { error: { message: 'Upstream credits error' } });
    }) as typeof apiCallApi.request;

    const entry = { file, type: 'codex' } as QuotaFileEntry;
    const h = makeHarness();

    await Promise.all(scheduleFreeReads([entry], h.ctx));

    const primed = h.getStore()[file.name] as CodexQuotaState | undefined;
    expect(primed?.status).toBe('success');
    expect(primed?.windows).toHaveLength(2);
    expect(primed?.rateLimitResetCreditsAvailableCount).toBe(1);
    expect(primed?.rateLimitResetCreditsError).toContain('Upstream credits error');
  });

  test('drops prime result when a manual refresh started while prime was in flight', async () => {
    let usageCalls = 0;
    let resolveUsage!: (value: ApiCallResult) => void;
    let markUsageStarted!: () => void;
    const usageStarted = new Promise<void>((resolve) => {
      markUsageStarted = resolve;
    });
    apiCallApi.request = (async (payload: ApiCallRequest) => {
      if (payload.url === CODEX_USAGE_URL) {
        usageCalls += 1;
        markUsageStarted();
        return new Promise<ApiCallResult>((resolve) => {
          resolveUsage = resolve;
        });
      }
      return apiResult(200, { available_count: 0, credits: [] });
    }) as typeof apiCallApi.request;

    const entry = { file, type: 'codex' } as QuotaFileEntry;
    const h = makeHarness();

    const pending = Promise.all(scheduleFreeReads([entry], h.ctx));
    await usageStarted;
    expect(usageCalls).toBe(1);
    // Simulate manual click setting loading state before prime responds.
    h.setStore({ [file.name]: { status: 'loading' } });
    resolveUsage(apiResult(200, CURRENT_CODEX_USAGE_PAYLOAD));
    await pending;

    expect(h.getStore()[file.name]).toEqual({ status: 'loading' });
  });
});
