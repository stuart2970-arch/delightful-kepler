-- STYL-284: atomic booked-appointment insert with overlap guard. Service role only.

CREATE OR REPLACE FUNCTION public.insert_booked_appointment_if_free(
  p_tenant_id uuid,
  p_staff_id uuid,
  p_service_id uuid,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_start_time timestamptz,
  p_end_time timestamptz,
  p_google_event_id text DEFAULT NULL,
  p_microsoft_event_id text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_email text := lower(trim(coalesce(p_customer_email, '')));
BEGIN
  IF p_tenant_id IS NULL OR p_staff_id IS NULL OR p_start_time IS NULL OR p_end_time IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_end_time <= p_start_time THEN
    RETURN NULL;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text || ':' || p_staff_id::text, 0));

  IF EXISTS (
    SELECT 1
      FROM public.appointments a
     WHERE a.tenant_id = p_tenant_id
       AND a.staff_id = p_staff_id
       AND a.status = 'booked'
       AND a.start_time < p_end_time
       AND a.end_time > p_start_time
       AND (v_email = '' OR lower(trim(coalesce(a.customer_email, ''))) IS DISTINCT FROM v_email)
  ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.appointments (
    tenant_id,
    staff_id,
    service_id,
    customer_name,
    customer_email,
    customer_phone,
    start_time,
    end_time,
    status,
    google_event_id,
    microsoft_event_id
  ) VALUES (
    p_tenant_id,
    p_staff_id,
    p_service_id,
    p_customer_name,
    v_email,
    p_customer_phone,
    p_start_time,
    p_end_time,
    'booked',
    p_google_event_id,
    p_microsoft_event_id
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.insert_booked_appointment_if_free(
  uuid, uuid, uuid, text, text, text, timestamptz, timestamptz, text, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.insert_booked_appointment_if_free(
  uuid, uuid, uuid, text, text, text, timestamptz, timestamptz, text, text
) TO postgres, service_role;