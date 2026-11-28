import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TFunction } from 'i18next';
import i18n from '@/i18n';
import {
  resolveAntigravityBucketLabelKey,
  resolveAntigravityGroupLabelKey,
  resolveAntigravityGroupModels,
  shouldShowAntigravityQuotaAvailable,
} from '@/features/quota/providers/antigravity/labels';
import { AntigravityQuotaBody } from '@/features/quota/providers/antigravity/AntigravityQuotaBody';
import { ANTIGRAVITY_CONFIG } from '@/features/quota/providers/antigravity/data';
import { QUOTA_ADAPTERS, type QuotaCardState } from '@/features/quota/providers';
import { QUOTA_CLASS_KEYS, bindQuotaClasses } from '@/features/quota/types';
import { pendingFreeReads, scheduleFreeReads } from '@/features/quota/supplement';
import type { FetchQueue } from '@/features/quota/fetchQueue';
import type { QuotaFileEntry } from '@/features/quota/logic';
import { apiCallApi, type ApiCallRequest, type ApiCallResult } from '@/services/api';
import type { AntigravityQuotaState, AuthFileItem } from '@/types';
import {
  ANTIGRAVITY_CODE_ASSIST_URL,
  ANTIGRAVITY_HUB_PLATFORM,
  ANTIGRAVITY_HUB_VERSION,
  ANTIGRAVITY_QUOTA_URLS,
  ANTIGRAVITY_USER_AGENT,
  buildAntigravityQuotaGroups,
  buildAntigravityUserAgent,
} from '@/utils/quota';

const t = ((key: string) => key) as unknown as TFunction;
const classes = bindQuotaClasses(
  Object.fromEntries(QUOTA_CLASS_KEYS.map((key) => [key, key])),
  'test-host'
);

const originalRequest = apiCallApi.request;
beforeAll(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => {
  apiCallApi.request = originalRequest;
});

const result = (statusCode: number, body: unknown = null): ApiCallResult => ({
  statusCode,
  header: {},
  bodyText: body === null ? '' : JSON.stringify(body),
  body,
});

const immediateQueue: FetchQueue = {
  run: <T>(task: () => Promise<T>) => task(),
};

describe('Antigravity User-Agent', () => {
  test('uses the Antigravity Hub format expected by Cloud Code', () => {
    expect(ANTIGRAVITY_USER_AGENT).toBe(
      `antigravity/hub/${ANTIGRAVITY_HUB_VERSION} ${ANTIGRAVITY_HUB_PLATFORM}`
    );
    expect(buildAntigravityUserAgent({ version: '2.23.0', platform: 'linux/amd64' })).toBe(
      'antigravity/hub/2.23.0 linux/amd64'
    );
  });
});

describe('Antigravity quota label keys', () => {
  test('matches group names case-insensitively and tolerates nullish input', () => {
    expect(resolveAntigravityGroupLabelKey('Gemini Models')).toBe('group_gemini_models');
    expect(resolveAntigravityGroupLabelKey(' Claude and  GPT models ')).toBe(
      'group_claude_gpt_models'
    );
    expect(resolveAntigravityGroupLabelKey('Image Models')).toBeNull();
    expect(resolveAntigravityGroupLabelKey(null)).toBeNull();
    expect(resolveAntigravityGroupLabelKey(undefined)).toBeNull();
  });

  test('appends Gemini Argon only when no Gemini Argon variant is listed', () => {
    expect(
      resolveAntigravityGroupModels(
        'Gemini Models',
        'Models within this group: Gemini Flash, Gemini Pro'
      )
    ).toEqual(['Gemini Flash', 'Gemini Pro', 'Gemini Argon']);
    expect(
      resolveAntigravityGroupModels(
        'Gemini Models',
        'Models within this group: Gemini Flash, gemini argon'
      )
    ).toEqual(['Gemini Flash', 'gemini argon']);
    expect(
      resolveAntigravityGroupModels(
        'Gemini Models',
        'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Argon, Gemini 4 Hydrogen, Gemini 3.8 Flash'
      )
    ).toEqual([
      'Gemini 4 Neon',
      'Gemini 4 Carbon',
      'Gemini 4 Argon',
      'Gemini 4 Hydrogen',
      'Gemini 3.8 Flash',
    ]);
  });

  test('handles multiline descriptions and rejects comma-only or empty lists', () => {
    expect(
      resolveAntigravityGroupModels(
        'Gemini Models',
        'Models  within  this  group:\nGemini 4 Neon,\nGemini 4 Argon'
      )
    ).toEqual(['Gemini 4 Neon', 'Gemini 4 Argon']);
    expect(resolveAntigravityGroupModels('Gemini Models', 'Models within this group: , ,')).toBeNull();
    expect(
      resolveAntigravityGroupModels('Claude and GPT models', 'Models within this group: , ')
    ).toBeNull();
  });

  test('leaves other groups and non-list descriptions untouched', () => {
    expect(
      resolveAntigravityGroupModels(
        'Claude and GPT models',
        'Models within this group: Claude Opus, Claude Sonnet, GPT-OSS'
      )
    ).toEqual(['Claude Opus', 'Claude Sonnet', 'GPT-OSS']);
    expect(resolveAntigravityGroupModels('Gemini Models', 'Shared Gemini quota')).toBeNull();
    expect(resolveAntigravityGroupModels('Gemini Models', undefined)).toBeNull();
  });

  test('ignores the upstream "Remaining" suffix on bucket names with delimiter boundary', () => {
    expect(resolveAntigravityBucketLabelKey('Five Hour Limit Remaining', '5h')).toBe(
      'five_hour_limit'
    );
    expect(resolveAntigravityBucketLabelKey('Weekly Limit - Remaining', 'weekly')).toBe(
      'weekly_limit'
    );
    expect(resolveAntigravityBucketLabelKey('Weekly Limitremaining', undefined)).toBeNull();
    expect(resolveAntigravityBucketLabelKey('5-hour limit', undefined)).toBe('five_hour_limit');
    expect(resolveAntigravityBucketLabelKey(null, 'weekly')).toBe('weekly_limit');
  });

  test('falls back to the structured window for unknown bucket names', () => {
    expect(resolveAntigravityBucketLabelKey('Rolling quota', '5h')).toBe('five_hour_limit');
    expect(resolveAntigravityBucketLabelKey('Rolling quota', 'Weekly')).toBe('weekly_limit');
    expect(resolveAntigravityBucketLabelKey('Rolling quota', 'hourly')).toBeNull();
    expect(resolveAntigravityBucketLabelKey('Rolling quota', undefined)).toBeNull();
  });

  test('resolves every group and bucket from the current upstream payload', () => {
    const bucket = (id: string, name: string, window: string) => ({
      bucketId: id,
      displayName: name,
      window,
      resetTime: '2026-10-23T02:43:12Z',
      remainingFraction: 1,
    });
    const groups = buildAntigravityQuotaGroups({
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            bucket('gemini-weekly', 'Weekly Limit Remaining', 'weekly'),
            bucket('gemini-5h', 'Five Hour Limit Remaining', '5h'),
          ],
        },
        {
          displayName: 'Claude and GPT models',
          buckets: [
            bucket('3p-weekly', 'Weekly Limit Remaining', 'weekly'),
            bucket('3p-5h', 'Five Hour Limit Remaining', '5h'),
          ],
        },
      ],
    });

    expect(groups.map((group) => resolveAntigravityGroupLabelKey(group.label))).toEqual([
      'group_gemini_models',
      'group_claude_gpt_models',
    ]);
    expect(
      groups.flatMap((group) =>
        group.buckets.map((b) => resolveAntigravityBucketLabelKey(b.label, b.window))
      )
    ).toEqual(['five_hour_limit', 'weekly_limit', 'five_hour_limit', 'weekly_limit']);
  });

  test('hides "Quota available" on a full 5h bucket only when weekly is numerically <= 0', () => {
    const fiveHour = {
      label: 'Five Hour Limit Remaining',
      window: '5h',
      remainingFraction: 1,
    };
    const spentWeekly = {
      label: 'Weekly Limit Remaining',
      window: 'weekly',
      remainingFraction: 0,
    };
    const healthyWeekly = {
      label: 'Weekly Limit Remaining',
      window: 'weekly',
      remainingFraction: 0.5,
    };
    const malformedWeekly = {
      label: 'Weekly Limit Remaining',
      window: 'weekly',
      remainingFraction: null,
    };

    expect(shouldShowAntigravityQuotaAvailable(fiveHour, [fiveHour, spentWeekly])).toBe(false);
    expect(shouldShowAntigravityQuotaAvailable(fiveHour, [fiveHour, healthyWeekly])).toBe(true);
    expect(shouldShowAntigravityQuotaAvailable(fiveHour, [fiveHour, malformedWeekly])).toBe(true);
    expect(shouldShowAntigravityQuotaAvailable(spentWeekly, [fiveHour, spentWeekly])).toBe(false);
    expect(shouldShowAntigravityQuotaAvailable(null, [fiveHour])).toBe(false);
    expect(shouldShowAntigravityQuotaAvailable(fiveHour, null)).toBe(true);
  });
});

describe('AntigravityQuotaBody rendering', () => {
  test('renders translated Remaining bucket labels without duplicating Gemini Argon', () => {
    const quota: AntigravityQuotaState = {
      status: 'success',
      subscription: { plan: 'ultra', tierId: 'g1-ultra-tier', tierName: 'Google AI Ultra' },
      serverTimeOffsetMs: 0,
      groups: buildAntigravityQuotaGroups({
        groups: [
          {
            displayName: 'Gemini Models',
            description:
              'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Argon, Gemini 3.8 Flash',
            buckets: [
              {
                bucketId: 'gemini-weekly',
                displayName: 'Weekly Limit Remaining',
                window: 'weekly',
                resetTime: new Date(Date.now() + 86_400_000).toISOString(),
                remainingFraction: 0,
              },
              {
                bucketId: 'gemini-5h',
                displayName: 'Five Hour Limit Remaining',
                window: '5h',
                resetTime: new Date(Date.now() + 3_600_000).toISOString(),
                remainingFraction: 1,
              },
            ],
          },
        ],
      }),
    };
    const markup = renderToStaticMarkup(createElement(AntigravityQuotaBody, { quota, classes }));
    expect(markup).toContain('Gemini models');
    expect(markup).toContain('Weekly limit');
    expect(markup).toContain('5-hour limit');
    expect(markup).toContain('100% remaining');
    expect(markup).not.toContain('Quota available');
    expect(markup).not.toContain('Gemini 3.8 Flash, Gemini Argon');
  });
});

describe('Antigravity quota priming and error handling', () => {
  const file = {
    name: 'antigravity-seat.json',
    auth_index: 'ag-1',
    project_id: 'aicode-consumers',
  } as unknown as AuthFileItem;

  test('schedules unpainted Antigravity cards for priming', () => {
    const entry = { file, type: 'antigravity' } as QuotaFileEntry;
    expect(pendingFreeReads([entry], {}, QUOTA_ADAPTERS.antigravity, new Set())).toEqual([entry]);
  });

  test('primes quota with the Hub User-Agent and reads Gemini + 3p groups', async () => {
    const calls: ApiCallRequest[] = [];
    apiCallApi.request = (async (payload: ApiCallRequest) => {
      calls.push(payload);
      if (payload.url === ANTIGRAVITY_CODE_ASSIST_URL) {
        return result(200, { paidTier: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } });
      }
      return result(200, {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              {
                bucketId: 'gemini-weekly',
                displayName: 'Weekly Limit Remaining',
                window: 'weekly',
                resetTime: '2026-12-03T07:31:11Z',
                remainingFraction: 0.74,
              },
            ],
          },
        ],
      });
    }) as typeof apiCallApi.request;

    const data = await ANTIGRAVITY_CONFIG.primeQuota!(file, t);
    expect(data.groups).toHaveLength(1);
    expect(data.groups[0].buckets[0].remainingFraction).toBe(0.74);
    expect(data.subscription?.plan).toBe('ultra');
    expect(calls.every((call) => call.header?.['User-Agent'] === ANTIGRAVITY_USER_AGENT)).toBe(
      true
    );
  });

  test('stops trying fallback hosts on 403 VALIDATION_REQUIRED (case-insensitive) and does not loop in scheduleFreeReads', async () => {
    const quotaUrls: string[] = [];
    apiCallApi.request = (async (payload: ApiCallRequest) => {
      if (payload.url === ANTIGRAVITY_CODE_ASSIST_URL) {
        return result(200, { paidTier: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } });
      }
      quotaUrls.push(payload.url);
      return result(403, {
        error: {
          code: 403,
          message: 'Verify your account to continue.',
          details: [{ reason: 'validation_required' }],
        },
      });
    }) as typeof apiCallApi.request;

    let store: Record<string, QuotaCardState> = {};
    const asked = new Set<string>();
    const entry = { file, type: 'antigravity' } as QuotaFileEntry;
    const ctx = {
      adapter: QUOTA_ADAPTERS.antigravity,
      t,
      queue: immediateQueue,
      asked,
      isCurrent: () => true,
      read: () => store,
      write: (update: (prev: Record<string, QuotaCardState>) => Record<string, QuotaCardState>) => {
        store = update(store);
      },
    };

    await Promise.all(scheduleFreeReads([entry], ctx));
    expect(quotaUrls).toEqual([ANTIGRAVITY_QUOTA_URLS[0]]);
    expect(store[file.name]?.status).toBe('error');
    expect(store[file.name]?.errorStatus).toBe(403);
    expect(store[file.name]?.primeFailed).toBe(true);

    // Subsequent re-renders must not re-queue a card that already landed in error.
    await Promise.all(scheduleFreeReads([entry], ctx));
    expect(quotaUrls).toEqual([ANTIGRAVITY_QUOTA_URLS[0]]);
  });

  test('continues trying fallback hosts on non-validation 403 or undefined bodyText', async () => {
    const quotaUrls: string[] = [];
    apiCallApi.request = (async (payload: ApiCallRequest) => {
      if (payload.url === ANTIGRAVITY_CODE_ASSIST_URL) {
        return result(200, { paidTier: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } });
      }
      quotaUrls.push(payload.url);
      return {
        statusCode: 403,
        header: {},
        bodyText: undefined as unknown as string,
        body: { error: { message: 'Forbidden on this host' } },
      };
    }) as typeof apiCallApi.request;

    await expect(ANTIGRAVITY_CONFIG.primeQuota!(file, t)).rejects.toThrow(
      '403 Forbidden on this host'
    );
    expect(quotaUrls).toEqual(ANTIGRAVITY_QUOTA_URLS);
  });
});
