CREATE TABLE push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id),
  session_id uuid NOT NULL REFERENCES auth_sessions(id),
  installation_id uuid NOT NULL,
  provider text NOT NULL,
  platform text NOT NULL,
  token_hash text NOT NULL,
  token_ciphertext text,
  status text NOT NULL DEFAULT 'active',
  registered_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz,
  disabled_reason text,
  CONSTRAINT push_devices_provider_ck CHECK (provider = 'expo'),
  CONSTRAINT push_devices_platform_ck CHECK (platform = 'android'),
  CONSTRAINT push_devices_token_hash_ck CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT push_devices_status_ck CHECK (
    (status = 'active' AND token_ciphertext IS NOT NULL AND disabled_at IS NULL AND disabled_reason IS NULL)
    OR (status = 'disabled' AND token_ciphertext IS NULL AND disabled_at IS NOT NULL
      AND disabled_reason IS NOT NULL
      AND disabled_reason IN ('CUSTOMER','REPLACED','SESSION_ENDED','DEVICE_NOT_REGISTERED')))
);--> statement-breakpoint
CREATE UNIQUE INDEX push_devices_token_active_uq ON push_devices(token_hash) WHERE status = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX push_devices_session_active_uq ON push_devices(session_id) WHERE status = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX push_devices_installation_active_uq ON push_devices(account_id,installation_id)
  WHERE status = 'active';--> statement-breakpoint
CREATE TABLE push_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES notification_jobs(id),
  device_id uuid NOT NULL REFERENCES push_devices(id),
  status text NOT NULL DEFAULT 'PENDING',
  ticket_id text,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  ticketed_at timestamptz,
  next_receipt_at timestamptz,
  finished_at timestamptz,
  CONSTRAINT push_deliveries_status_ck CHECK (status IN ('PENDING','TICKETED','RECEIPT_OK','FAILED','UNKNOWN')),
  CONSTRAINT push_deliveries_ticket_ck CHECK ((ticket_id IS NULL) = (ticketed_at IS NULL)
    AND (ticket_id IS NULL OR length(ticket_id) BETWEEN 1 AND 100)
    AND (status NOT IN ('TICKETED','RECEIPT_OK','UNKNOWN') OR ticket_id IS NOT NULL)
    AND (status <> 'PENDING' OR ticket_id IS NULL)),
  CONSTRAINT push_deliveries_receipt_ck CHECK ((status = 'TICKETED') = (next_receipt_at IS NOT NULL)),
  CONSTRAINT push_deliveries_error_ck CHECK ((status IN ('FAILED','UNKNOWN')) = (error_code IS NOT NULL)
    AND (error_code IS NULL OR error_code ~ '^[A-Z0-9_]{1,80}$')),
  CONSTRAINT push_deliveries_finished_ck CHECK ((status IN ('PENDING','TICKETED')) = (finished_at IS NULL))
);--> statement-breakpoint
CREATE UNIQUE INDEX push_deliveries_job_device_uq ON push_deliveries(job_id,device_id);--> statement-breakpoint
CREATE INDEX push_deliveries_receipt_idx ON push_deliveries(next_receipt_at) WHERE status = 'TICKETED';
