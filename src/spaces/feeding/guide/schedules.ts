/**
 * Check-up and screening schedules, in months of chronological age.
 * NHC: 国家基本公共卫生服务规范 child health visits (满月, 3, 6, 8, 12, 18, 24 months;
 * the 3–36 month visits match the Shanghai 0–6 岁儿童心理行为发育档案 screening ages).
 * AAP: Bright Futures periodicity schedule (Feb 2025): by 1 month, 2, 4, 6, 9, 12, 15,
 * 18 and 24 months (the 3–5 day visit is usually arranged at discharge).
 * CDC: the "Learn the Signs. Act Early." milestone checklist ages.
 */
export const NHC_CHECKUPS: readonly number[] = [1, 3, 6, 8, 12, 18, 24];
export const AAP_CHECKUPS: readonly number[] = [1, 2, 4, 6, 9, 12, 15, 18, 24];
export const CDC_SELF_CHECKS: readonly number[] = [2, 4, 6, 9, 12, 15, 18, 24];
/** Ages with NHC 预警征象 (儿童心理行为发育问题预警征象筛查表, 0–2 years). */
export const NHC_WARNING_AGES: readonly number[] = [3, 6, 8, 12, 18, 24];
