/**
 * Antigravity quota label and display helpers (pure, React-free).
 *
 * Upstream displayName strings shift across Hub versions (e.g. "Weekly Limit Remaining"
 * vs "Weekly Limit"), so bucket matching normalizes and strips trailing "Remaining"
 * before falling back to the structured `window` field.
 */

const GROUP_LABEL_KEYS = new Map<string, string>([
  ['gemini models', 'group_gemini_models'],
  ['claude and gpt models', 'group_claude_gpt_models'],
]);

const BUCKET_LABEL_KEYS = new Map<string, string>([
  ['weekly limit', 'weekly_limit'],
  ['daily limit', 'daily_limit'],
  ['5 hour limit', 'five_hour_limit'],
  ['5-hour limit', 'five_hour_limit'],
  ['five hour limit', 'five_hour_limit'],
  ['five-hour limit', 'five_hour_limit'],
  ['monthly limit', 'monthly_limit'],
]);

const BUCKET_WINDOW_KEYS = new Map<string, string>([
  ['5h', 'five_hour_limit'],
  ['five-hour', 'five_hour_limit'],
  ['five_hour', 'five_hour_limit'],
  ['daily', 'daily_limit'],
  ['day', 'daily_limit'],
  ['weekly', 'weekly_limit'],
  ['week', 'weekly_limit'],
  ['monthly', 'monthly_limit'],
  ['month', 'monthly_limit'],
]);

/**
 * Older Hub/server descriptions omitted Gemini Argon even though it shares the
 * Gemini quota group. Append it only when no Gemini Argon variant (e.g. "Gemini 4 Argon")
 * is already listed.
 */
const GROUP_EXTRA_MODELS = new Map<string, readonly { label: string; coveredBy: RegExp }[]>([
  ['group_gemini_models', [{ label: 'Gemini Argon', coveredBy: /\bgemini\b.*\bargon\b/i }]],
]);

const GROUP_MODELS_PATTERN = /^models\s+within\s+this\s+group:\s*([\s\S]+)$/i;

const normalizeText = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';

/** Strip upstream "Remaining" suffix, e.g. "Weekly Limit Remaining" -> "weekly limit". */
const stripRemainingSuffix = (value: string): string =>
  value.replace(/(?:\s*[-:]\s*|\s+)remaining$/, '').trim();

export function resolveAntigravityGroupLabelKey(label: string | null | undefined): string | null {
  const normalized = normalizeText(label);
  return normalized ? (GROUP_LABEL_KEYS.get(normalized) ?? null) : null;
}

/**
 * Parse a "Models within this group: ..." description and ensure known shared models
 * missing from legacy responses are listed without duplicating versioned variants.
 * Returns null for non-list or empty descriptions so the caller renders the original string.
 */
export function resolveAntigravityGroupModels(
  label: string | null | undefined,
  description: string | null | undefined
): string[] | null {
  if (typeof description !== 'string') return null;
  const match = description.trim().match(GROUP_MODELS_PATTERN);
  if (!match) return null;

  const models = match[1]
    .split(',')
    .map((model) => model.trim())
    .filter(Boolean);
  if (models.length === 0) return null;

  const groupKey = resolveAntigravityGroupLabelKey(label);
  const extras = groupKey ? (GROUP_EXTRA_MODELS.get(groupKey) ?? []) : [];
  const seen = new Set(models.map(normalizeText));
  extras.forEach(({ label: extraLabel, coveredBy }) => {
    const normalized = normalizeText(extraLabel);
    if (seen.has(normalized) || models.some((existing) => coveredBy.test(existing))) return;
    seen.add(normalized);
    models.push(extraLabel);
  });
  return models;
}

export function resolveAntigravityBucketLabelKey(
  label: string | null | undefined,
  window: string | null | undefined
): string | null {
  const normalized = normalizeText(label);
  if (normalized) {
    const byLabel =
      BUCKET_LABEL_KEYS.get(normalized) ?? BUCKET_LABEL_KEYS.get(stripRemainingSuffix(normalized));
    if (byLabel) return byLabel;
  }
  const normalizedWindow = normalizeText(window);
  return normalizedWindow ? (BUCKET_WINDOW_KEYS.get(normalizedWindow) ?? null) : null;
}

interface AntigravityBucketLike {
  label?: string | null;
  window?: string | null;
  remainingFraction?: number | null;
}

/**
 * A 100% 5-hour bucket is not actually available when its group's weekly bucket is
 * exhausted (upstream leaves the 5h bucket at 1.0 even while the group is blocked).
 */
export function shouldShowAntigravityQuotaAvailable(
  bucket: AntigravityBucketLike | null | undefined,
  groupBuckets: readonly (AntigravityBucketLike | null | undefined)[] | null | undefined
): boolean {
  if (!bucket || bucket.remainingFraction !== 1) return false;
  if (resolveAntigravityBucketLabelKey(bucket.label, bucket.window) !== 'five_hour_limit') {
    return true;
  }
  if (!Array.isArray(groupBuckets)) return true;
  return !groupBuckets.some(
    (item) =>
      item != null &&
      resolveAntigravityBucketLabelKey(item.label, item.window) === 'weekly_limit' &&
      typeof item.remainingFraction === 'number' &&
      Number.isFinite(item.remainingFraction) &&
      item.remainingFraction <= 0
  );
}
