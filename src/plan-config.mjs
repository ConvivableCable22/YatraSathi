/**
 * YatraSathi — Single Source of Truth for Partner Subscription Plans & Entitlements
 * Enforced on the server in src/agent.mjs and rendered in agent/agent.js.
 */

export const PARTNER_PLANS = {
  starter: {
    id: 'starter',
    name: 'Starter',
    monthlyPriceINR: 499,
    annualDiscountPct: 15,
    monthlyQuoteLimit: 15,
    maxPhotos: 5,
    maxCities: 2,
    badgeLabel: 'Standard',
    rankingBoost: 0,
    analyticsLevel: 'views_only',
    emailAlerts: false,
    autoReviewReminders: false,
    prioritySupport: false,
    features: [
      '15 quote replies per month',
      'Up to 5 profile photos',
      'Up to 2 service cities',
      'Standard verified badge & in-app alerts',
      'Profile-view analytics & review request links',
    ],
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    monthlyPriceINR: 1499,
    annualDiscountPct: 15,
    monthlyQuoteLimit: Infinity,
    maxPhotos: Infinity,
    maxCities: Infinity,
    badgeLabel: 'Featured',
    rankingBoost: 0.35, // Bounded boost so rating and relevance still matter
    analyticsLevel: 'full',
    emailAlerts: true,
    autoReviewReminders: true,
    prioritySupport: true,
    features: [
      'Unlimited quote replies, photos & reels, and cities',
      'Bounded ranking boost with "Featured" badge in Find Experts',
      'Full analytics (views, quote conversion, top cities)',
      'Email alerts, auto review reminders & priority support',
    ],
  },
};

export function getPlanEntitlements(planId) {
  return PARTNER_PLANS[planId === 'pro' ? 'pro' : 'starter'];
}

export function computePlanPriceINR(planId, billingCycle = 'monthly') {
  const plan = getPlanEntitlements(planId);
  if (billingCycle === 'annual') {
    return Math.round(plan.monthlyPriceINR * 12 * (1 - plan.annualDiscountPct / 100));
  }
  return plan.monthlyPriceINR;
}

export const FREE_TRIAL_DEALS_LIMIT = 3;

export async function resolveAgentEffectivePlan(db, agentUserId) {
  const sub = await db
    .prepare(
      `SELECT id, plan_id, billing_cycle, status, started_at, current_period_end, trial_ends_at, cancel_at_period_end
       FROM agent_subscriptions
       WHERE agent_id = ?
       ORDER BY updated_at DESC LIMIT 1`
    )
    .bind(agentUserId)
    .first()
    .catch(() => null);

  if (!sub) {
    return { planId: 'starter', status: 'starter_free', entitlements: PARTNER_PLANS.starter, subscription: null };
  }

  const nowMs = Date.now();
  const endMs = Date.parse(sub.current_period_end) || 0;
  const isEffectiveActive = (sub.status === 'active' || sub.status === 'trial') && (!endMs || endMs > nowMs);
  const effectivePlanId = isEffectiveActive && sub.plan_id === 'pro' ? 'pro' : 'starter';

  return {
    planId: effectivePlanId,
    status: isEffectiveActive ? sub.status : 'expired',
    entitlements: getPlanEntitlements(effectivePlanId),
    subscription: sub,
  };
}

export async function resolveAgentTrialAndPlan(db, agentUserId) {
  const planInfo = await resolveAgentEffectivePlan(db, agentUserId);
  const jobsRow = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM expert_jobs WHERE agent_user_id = ?`)
    .bind(agentUserId)
    .first()
    .catch(() => ({ cnt: 0 }));
  const dealsUsed = Number(jobsRow?.cnt || 0);
  const endMs = Date.parse(planInfo.subscription?.current_period_end || '') || 0;
  const hasPaidPlan = Boolean(
    planInfo.subscription &&
    planInfo.subscription.status === 'active' &&
    (!endMs || endMs > Date.now())
  );
  const freeDealsRemaining = Math.max(0, FREE_TRIAL_DEALS_LIMIT - dealsUsed);
  const trialExhausted = !hasPaidPlan && dealsUsed >= FREE_TRIAL_DEALS_LIMIT;
  return {
    ...planInfo,
    freeDealsLimit: FREE_TRIAL_DEALS_LIMIT,
    freeDealsUsed: dealsUsed,
    freeDealsRemaining,
    hasPaidPlan,
    trialExhausted,
    canSendQuotes: !trialExhausted,
  };
}
