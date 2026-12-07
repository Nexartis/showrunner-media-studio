-- Incurred provider spend is always recorded, even when it exceeds the
-- admission reservation. The overage is accounted separately so admission can
-- see that the tenant/day budget is exhausted, while the reservation keeps the
-- evidence of exactly how much of its approved amount was exceeded.
ALTER TABLE generation_daily_budgets ADD COLUMN overage_microusd INTEGER NOT NULL DEFAULT 0;
ALTER TABLE generation_budget_reservations ADD COLUMN overage_microusd INTEGER NOT NULL DEFAULT 0;
