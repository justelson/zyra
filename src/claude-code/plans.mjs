// Only plans the CLI and Agent SDK both identify as subscription products.
const plans = new Set(['pro', 'max', 'ultra', 'team', 'enterprise']);
export const isSubscriptionPlan = value => plans.has(value);
