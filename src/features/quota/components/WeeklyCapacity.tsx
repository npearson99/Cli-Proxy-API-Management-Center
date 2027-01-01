import { useTranslation } from 'react-i18next';
import {
  getAuthFileIcon,
  getThemeSurfaceIconBackground,
  getTypeLabel,
  isThemeSurfaceIconProvider,
  type ResolvedTheme,
} from '@/features/authFiles/constants';
import type { CapacityRow, CapacitySummary } from '../weeklyCapacity';
import { QUOTA_PROGRESS_HIGH_THRESHOLD, QUOTA_PROGRESS_MEDIUM_THRESHOLD } from './QuotaMeter';
import styles from './WeeklyCapacity.module.scss';

export type CapacityStripProps = {
  summary: CapacitySummary;
  fiveHour: CapacitySummary;
  resolvedTheme: ResolvedTheme;
};

/**
 * 7 天余量总览：按提供商汇总「还剩几个账号」，跟随上方 tab 过滤。
 *
 * The card grid answers "is this credential nearly out". This answers the
 * question you actually act on — how much room is left in total — in the only
 * unit that survives being summed across a fleet: accounts.
 *
 * One decimal, always. 5.5 is the point of the unit; rounding to 6 would erase
 * exactly the resolution that makes half an account visible.
 */
const formatAccounts = (value: number) => value.toFixed(1);

type Figure = Pick<CapacityRow, 'accountsFree' | 'measured'>;

/** Same remaining-share cut points as the card meters below, so the two agree. */
const toneFor = (figure: Figure): string => {
  if (figure.measured === 0) return styles.toneUnknown;
  const remaining = (figure.accountsFree / figure.measured) * 100;
  if (remaining >= QUOTA_PROGRESS_HIGH_THRESHOLD) return styles.toneOk;
  if (remaining >= QUOTA_PROGRESS_MEDIUM_THRESHOLD) return styles.toneWarn;
  return styles.toneCritical;
};

function AccountsFigure({ figure, className }: { figure: Figure; className: string }) {
  const { t } = useTranslation();
  return (
    <span className={`${className} ${toneFor(figure)}`}>
      {/* `count` drives i18next pluralisation, so a single-seat provider reads
          "of 1 account" rather than "1 accounts". */}
      {t('quota_management.capacity_accounts', {
        free: formatAccounts(figure.accountsFree),
        count: figure.measured,
      })}
    </span>
  );
}

function WindowFigure({ row }: { row: CapacityRow }) {
  const { t } = useTranslation();
  const missing = row.total - row.measured - row.noLimitReported;
  return (
    <div className={styles.body}>
      {row.total === 0 ? (
        <span className={styles.note}>{t('quota_management.capacity_none_enabled')}</span>
      ) : row.measured > 0 ? (
        <AccountsFigure figure={row} className={styles.value} />
      ) : row.noLimitReported === 0 ? (
        <span className={styles.note}>{t('quota_management.capacity_none_measured')}</span>
      ) : null}
      {row.scoped.map((scope) => (
        <span key={scope.id} className={styles.scoped}>
          <span className={styles.label}>{t(scope.labelKey)}</span>
          <AccountsFigure
            figure={{ accountsFree: scope.accountsFree, measured: row.measured }}
            className={styles.scopedValue}
          />
        </span>
      ))}
      {row.weeklyBlocked > 0 && (
        <span className={styles.note}>
          {t('quota_management.capacity_weekly_blocked', { count: row.weeklyBlocked })}
        </span>
      )}
      {row.noLimitReported > 0 && (
        <span className={styles.note}>
          {t('quota_management.capacity_no_limit', { count: row.noLimitReported })}
        </span>
      )}
      {missing > 0 && (row.measured > 0 || row.noLimitReported > 0) && (
        <span className={styles.note}>
          {t('quota_management.capacity_unmeasured', { count: missing })}
        </span>
      )}
    </div>
  );
}

export function CapacityStrip({ summary, resolvedTheme, fiveHour }: CapacityStripProps) {
  const { t } = useTranslation();
  if (!summary.rows.length) return null;
  const hasShort = fiveHour.rows.length > 0;
  return (
    <section className={styles.strip} data-reveal>
      <table className={styles.capacity}>
        <thead>
          <tr>
            <th scope="col">{t('quota_management.capacity_provider')}</th>
            <th scope="col">{t('quota_management.capacity_title')}</th>
            {hasShort && <th scope="col">{t('quota_management.capacity_five_hour')}</th>}
          </tr>
        </thead>
        <tbody>
          {summary.rows.map((row) => {
            const label = getTypeLabel(t, row.provider);
            const iconSrc = getAuthFileIcon(row.provider, resolvedTheme);
            const short = fiveHour.rows.find((item) => item.provider === row.provider);
            return (
              <tr key={row.provider}>
                <th scope="row">
                  <div className={styles.stat}>
                    <span
                      className={styles.iconWrap}
                      style={
                        isThemeSurfaceIconProvider(row.provider)
                          ? { background: getThemeSurfaceIconBackground(resolvedTheme) }
                          : undefined
                      }
                    >
                      {iconSrc ? (
                        <img src={iconSrc} alt="" className={styles.icon} />
                      ) : (
                        label.slice(0, 1)
                      )}
                    </span>
                    {label}
                  </div>
                  {row.disabled > 0 && (
                    <span className={styles.note}>
                      {t('quota_management.capacity_disabled', { count: row.disabled })}
                    </span>
                  )}
                </th>
                <td>
                  <WindowFigure row={row} />
                </td>
                {hasShort && (
                  <td>
                    {short ? (
                      <>
                        <WindowFigure row={short} />
                        {short.provider === 'antigravity' && short.measured > 0 && (
                          <span className={styles.note}>
                            {t('quota_management.capacity_gemini_note')}
                          </span>
                        )}
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {(summary.partial || fiveHour.partial) && (
        <span className={styles.partialHint}>{t('quota_management.capacity_partial')}</span>
      )}
    </section>
  );
}
