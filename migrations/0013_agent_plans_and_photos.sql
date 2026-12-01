-- Step 3: Partner Plans (Starter ₹499 / Pro ₹1,499) & Agent Photos

UPDATE subscription_plans
SET name = 'Starter',
    price_inr = 499,
    entitlements_json = '["15 quote replies per month","Up to 5 profile photos","Up to 2 service cities","Standard verified badge & in-app alerts","Profile-view analytics & review request links"]',
    updated_at = '2026-12-01T00:00:00.000Z'
WHERE id = 'starter';

UPDATE subscription_plans
SET name = 'Pro',
    price_inr = 1499,
    entitlements_json = '["Unlimited quote replies, photos & reels, and cities","Bounded ranking boost with Featured badge","Full analytics (views, quote conversion, top cities)","Email alerts, auto review reminders & priority support"]',
    updated_at = '2026-12-01T00:00:00.000Z'
WHERE id = 'pro';

ALTER TABLE agent_profiles ADD COLUMN photos_json TEXT NOT NULL DEFAULT '[]';
