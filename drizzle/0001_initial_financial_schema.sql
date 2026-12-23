-- Migration SQL explicite et non destructive : schéma financier PostgreSQL de Librairie Kœur
-- Compatible Cloud SQL for PostgreSQL et PostgreSQL standard (ex. Neon)
-- Utilise CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS pour préserver les données existantes.

CREATE TABLE IF NOT EXISTS users (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
  order_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE RESTRICT,
  user_email TEXT,
  idempotency_key TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  operator TEXT NOT NULL,
  operator_confirmed_by_user BOOLEAN NOT NULL DEFAULT FALSE,
  operator_confidence TEXT NOT NULL,
  books_json JSONB NOT NULL,
  book_ids_json JSONB NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  subtotal_fc INTEGER NOT NULL CHECK (subtotal_fc >= 0),
  credit_applied_fc INTEGER NOT NULL DEFAULT 0 CHECK (credit_applied_fc >= 0),
  amount_due_fc INTEGER NOT NULL CHECK (amount_due_fc >= 0),
  beneficiary_name TEXT NOT NULL,
  beneficiary_number TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending_payment', 'paid', 'expired', 'cancelled', 'manual_review')),
  gateway_status TEXT NOT NULL,
  gateway_attempts INTEGER NOT NULL DEFAULT 0,
  gateway_last_attempt_at_iso TEXT,
  gateway_last_error TEXT,
  created_at_iso TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL,
  expires_at_iso TEXT NOT NULL,
  expires_at_ms BIGINT NOT NULL,
  updated_at_iso TEXT NOT NULL,
  transaction_ref TEXT UNIQUE,
  amount_received_fc INTEGER,
  payer_phone TEXT,
  confirmed_at_iso TEXT,
  otp_hash TEXT,
  otp_salt TEXT,
  otp_generated_at_iso TEXT,
  otp_attempts INTEGER NOT NULL DEFAULT 0 CHECK (otp_attempts >= 0),
  otp_locked_until_ms BIGINT,
  otp_used BOOLEAN NOT NULL DEFAULT FALSE,
  otp_verified_at_iso TEXT,
  sms_delivery_status TEXT NOT NULL DEFAULT 'not_generated',
  sms_attempts INTEGER NOT NULL DEFAULT 0,
  sms_last_attempt_at_iso TEXT,
  sms_last_error TEXT,
  encrypted_otp_for_retry_json JSONB,
  CONSTRAINT orders_due_formula_chk CHECK (amount_due_fc = subtotal_fc - credit_applied_fc)
);

CREATE UNIQUE INDEX IF NOT EXISTS orders_user_idempotency_uidx ON orders (user_id, idempotency_key);
CREATE INDEX IF NOT EXISTS orders_user_created_idx ON orders (user_id, created_at_ms);
CREATE INDEX IF NOT EXISTS orders_phone_status_idx ON orders (phone_number, status);

CREATE TABLE IF NOT EXISTS mobile_money_transactions (
  transaction_ref TEXT PRIMARY KEY,
  order_id TEXT REFERENCES orders(order_id) ON DELETE RESTRICT,
  sms_direction TEXT NOT NULL,
  sms_sender TEXT NOT NULL DEFAULT '',
  raw_sms_text TEXT NOT NULL DEFAULT '',
  message_type TEXT NOT NULL DEFAULT '',
  payer_phone TEXT NOT NULL,
  amount_received_fc INTEGER NOT NULL CHECK (amount_received_fc > 0),
  outcome TEXT NOT NULL CHECK (outcome IN ('confirmed', 'confirmed_with_surplus', 'manual_review')),
  reason TEXT,
  received_at_iso TEXT NOT NULL,
  processed_at_iso TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS mm_tx_order_idx ON mobile_money_transactions (order_id);

CREATE TABLE IF NOT EXISTS entitlements (
  entitlement_key TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE RESTRICT,
  book_id TEXT NOT NULL,
  order_id TEXT NOT NULL REFERENCES orders(order_id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  unlocked_at_iso TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS entitlements_user_book_uidx ON entitlements (user_id, book_id);

CREATE TABLE IF NOT EXISTS surplus_records (
  surplus_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE RESTRICT,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(order_id) ON DELETE RESTRICT,
  transaction_ref TEXT NOT NULL UNIQUE,
  payer_phone TEXT NOT NULL,
  expected_amount_fc INTEGER NOT NULL CHECK (expected_amount_fc >= 0),
  amount_received_fc INTEGER NOT NULL CHECK (amount_received_fc > 0),
  surplus_fc INTEGER NOT NULL CHECK (surplus_fc > 0),
  remaining_fc INTEGER NOT NULL CHECK (remaining_fc >= 0),
  status TEXT NOT NULL CHECK (status IN ('available', 'applied_to_credit', 'refund_requested', 'refund_completed')),
  choice TEXT,
  created_at_iso TEXT NOT NULL,
  updated_at_iso TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS surplus_user_idx ON surplus_records (user_id);

CREATE TABLE IF NOT EXISTS credit_ledger (
  entry_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (type IN ('surplus_credit', 'credit_used', 'refund_reserved', 'refund_completed', 'refund_rejected_restored')),
  amount_fc INTEGER NOT NULL,
  order_id TEXT,
  surplus_id TEXT,
  refund_id TEXT,
  idempotency_tag TEXT UNIQUE,
  description TEXT NOT NULL,
  created_at_iso TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS credit_ledger_user_idx ON credit_ledger (user_id);

CREATE TABLE IF NOT EXISTS refund_requests (
  refund_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE RESTRICT,
  surplus_id TEXT NOT NULL UNIQUE REFERENCES surplus_records(surplus_id) ON DELETE RESTRICT,
  order_id TEXT NOT NULL REFERENCES orders(order_id) ON DELETE RESTRICT,
  payer_phone TEXT NOT NULL,
  requested_amount_fc INTEGER NOT NULL CHECK (requested_amount_fc > 0),
  transfer_fee_fc INTEGER NOT NULL DEFAULT 0 CHECK (transfer_fee_fc >= 0),
  net_refunded_fc INTEGER NOT NULL CHECK (net_refunded_fc >= 0),
  status TEXT NOT NULL CHECK (status IN ('requested', 'completed', 'rejected')),
  created_at_iso TEXT NOT NULL,
  completed_at_iso TEXT,
  note TEXT,
  CONSTRAINT refund_formula_chk CHECK (net_refunded_fc = requested_amount_fc - transfer_fee_fc)
);

CREATE INDEX IF NOT EXISTS refund_requests_user_idx ON refund_requests (user_id);

CREATE TABLE IF NOT EXISTS notifications (
  notification_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at_iso TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id);

CREATE TABLE IF NOT EXISTS manual_reviews (
  id TEXT PRIMARY KEY,
  order_id TEXT,
  transaction_ref TEXT,
  sms_direction TEXT,
  sms_sender TEXT,
  raw_sms_text TEXT,
  payer_phone TEXT NOT NULL,
  amount_received_fc INTEGER,
  expected_amount_fc INTEGER,
  reason TEXT NOT NULL,
  message_type TEXT,
  received_at_iso TEXT NOT NULL,
  created_at_iso TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'rejected')),
  resolution_note TEXT
);

CREATE INDEX IF NOT EXISTS manual_reviews_status_idx ON manual_reviews (status);

CREATE TABLE IF NOT EXISTS daily_reports (
  date_key TEXT PRIMARY KEY,
  timezone TEXT NOT NULL DEFAULT 'Africa/Lubumbashi',
  generated_at_iso TEXT NOT NULL,
  orders_count INTEGER NOT NULL DEFAULT 0,
  paid_orders_count INTEGER NOT NULL DEFAULT 0,
  books_sold_count INTEGER NOT NULL DEFAULT 0,
  total_sales_amount_fc INTEGER NOT NULL DEFAULT 0,
  total_collected_amount_fc INTEGER NOT NULL DEFAULT 0,
  credits_still_owed_fc INTEGER NOT NULL DEFAULT 0,
  surplus_received_fc INTEGER NOT NULL DEFAULT 0,
  surplus_clients_json JSONB NOT NULL,
  refunds_requested_count INTEGER NOT NULL DEFAULT 0,
  refunds_requested_fc INTEGER NOT NULL DEFAULT 0,
  refunds_completed_count INTEGER NOT NULL DEFAULT 0,
  refunds_completed_fc INTEGER NOT NULL DEFAULT 0,
  total_fees_fc INTEGER NOT NULL DEFAULT 0,
  expired_orders_count INTEGER NOT NULL DEFAULT 0,
  pending_manual_review_count INTEGER NOT NULL DEFAULT 0,
  anomalies_json JSONB NOT NULL,
  sms_dispatch_status TEXT NOT NULL DEFAULT 'not_configured' CHECK (sms_dispatch_status IN ('not_configured', 'sending', 'sent', 'failed')),
  dispatch_lock_owner TEXT,
  dispatch_locked_until_ms BIGINT,
  dispatch_attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  sent_at_iso TEXT
);

CREATE TABLE IF NOT EXISTS anomalies (
  id TEXT PRIMARY KEY,
  order_id TEXT,
  message TEXT NOT NULL,
  created_at_iso TEXT NOT NULL
);
