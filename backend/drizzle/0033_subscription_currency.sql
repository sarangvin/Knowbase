-- What a subscription is charged in. Everything sold before this was in rupees.
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'INR' NOT NULL;
