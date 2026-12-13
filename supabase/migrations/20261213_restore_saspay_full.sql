-- ============================================================================
-- RESTAURATION COMPLÈTE DE SASPAY (Softpay, Checkout Sessions, Webhooks signés,
-- Pass 24h/Week-end, Locations 48h, Cartes cadeaux, Retraits Créateurs & Finances Admin)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.saspay_register_pending_payment_v2(
  p_payment_id text,
  p_idempotency_key text,
  p_purchase_kind text,
  p_plan_id text,
  p_billing_cycle text,
  p_amount_xof integer,
  p_amount_decimal text,
  p_currency text,
  p_country_iso text,
  p_network_code text,
  p_provider_label text,
  p_checkout_url text DEFAULT NULL,
  p_target_title_id bigint DEFAULT NULL,
  p_gift_code text DEFAULT NULL,
  p_recipient_note text DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_pay_id text := trim(coalesce(p_payment_id, ''));
  v_idem text := nullif(trim(coalesce(p_idempotency_key, '')), '');
  v_kind text := coalesce(nullif(trim(p_purchase_kind), ''), 'subscription');
  v_plan text := nullif(trim(coalesce(p_plan_id, '')), '');
  v_gift text := nullif(upper(trim(coalesce(p_gift_code, ''))), '');
  v_url text := nullif(trim(coalesce(p_checkout_url, '')), '');
  v_dur_days integer := 30;
  v_id bigint;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Connexion requise';
  END IF;
  IF length(v_pay_id) = 0 THEN
    RAISE EXCEPTION 'Identifiant de paiement SasPay manquant';
  END IF;
  IF v_kind NOT IN ('subscription', 'pass', 'rental', 'gift') THEN
    RAISE EXCEPTION 'Type d’achat invalide';
  END IF;

  SELECT id INTO v_id
  FROM public.payments
  WHERE provider_ref = v_pay_id
     OR tx_id = v_pay_id
     OR (v_idem IS NOT NULL AND idempotency_key = v_idem)
  ORDER BY id DESC
  LIMIT 1;

  IF v_id IS NOT NULL THEN
    UPDATE public.payments
    SET checkout_url = coalesce(v_url, checkout_url),
        updated_at = now()
    WHERE id = v_id;
  ELSE
    INSERT INTO public.payments (
      account_id,
      tx_id,
      purchase_kind,
      target_title_id,
      gift_code,
      amount_xof,
      amount_decimal,
      currency,
      country_iso,
      network_code,
      operator_name,
      plan_id,
      billing_cycle,
      provider,
      provider_ref,
      idempotency_key,
      checkout_url,
      status,
      created_at,
      updated_at
    )
    VALUES (
      v_uid,
      v_pay_id,
      v_kind,
      p_target_title_id,
      v_gift,
      p_amount_xof,
      p_amount_decimal,
      coalesce(nullif(trim(p_currency), ''), 'XOF'),
      upper(trim(coalesce(p_country_iso, 'ML'))),
      trim(coalesce(p_network_code, '')),
      coalesce(nullif(trim(p_provider_label), ''), 'SasPay'),
      v_plan,
      coalesce(nullif(trim(p_billing_cycle), ''), 'month'),
      coalesce(nullif(trim(p_provider_label), ''), 'SasPay'),
      v_pay_id,
      v_idem,
      v_url,
      'pending',
      now(),
      now()
    )
    RETURNING id INTO v_id;
  END IF;

  IF v_kind = 'gift' AND v_gift IS NOT NULL THEN
    v_dur_days := CASE
      WHEN v_plan = 'pass_24h' THEN 1
      WHEN v_plan = 'pass_weekend' THEN 3
      WHEN p_billing_cycle = 'year' THEN 365
      ELSE 30
    END;
    INSERT INTO public.gift_codes (
      code,
      plan_id,
      duration_days,
      amount_xof,
      purchaser_id,
      recipient_note,
      status,
      tx_id
    )
    VALUES (
      v_gift,
      coalesce(v_plan, 'premium'),
      v_dur_days,
      p_amount_xof,
      v_uid,
      nullif(trim(coalesce(p_recipient_note, '')), ''),
      'pending_payment',
      v_pay_id
    )
    ON CONFLICT (code) DO NOTHING;
  END IF;

  RETURN v_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.saspay_register_pending_payment_v2(text, text, text, text, text, integer, text, text, text, text, text, text, bigint, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saspay_register_pending_payment_v2(text, text, text, text, text, integer, text, text, text, text, text, text, bigint, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.saspay_apply_verified_transaction_v2(
  p_gate_secret text,
  p_payment_id text,
  p_saspay_status text,
  p_charged_amount text DEFAULT NULL,
  p_net_amount text DEFAULT NULL,
  p_fee_amount text DEFAULT NULL,
  p_fee_charge_mode text DEFAULT NULL,
  p_currency text DEFAULT NULL,
  p_external_reference text DEFAULT NULL,
  p_event_key text DEFAULT NULL,
  p_raw_payload jsonb DEFAULT NULL,
  p_session_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_expected_secret text;
  v_pay_id text := trim(coalesce(p_payment_id, ''));
  v_sess_id text := nullif(trim(coalesce(p_session_id, '')), '');
  v_pay record;
  v_kind text;
  v_period_end timestamptz;
  v_sub_id bigint;
  v_already_delivered boolean := false;
  v_is_micro boolean := false;
BEGIN
  SELECT gate_secret INTO v_expected_secret
  FROM public.private_server_gates
  WHERE gate_name = 'saspay_bff';

  IF v_expected_secret IS NULL OR p_gate_secret IS DISTINCT FROM v_expected_secret THEN
    RAISE EXCEPTION 'Appel serveur non autorisé';
  END IF;

  IF p_event_key IS NOT NULL AND length(trim(p_event_key)) > 0 THEN
    INSERT INTO public.saspay_webhook_logs (event_key, event_type, resource_id, payload)
    VALUES (trim(p_event_key), coalesce(p_raw_payload->>'event', 'verify'), v_pay_id, coalesce(p_raw_payload, '{}'::jsonb))
    ON CONFLICT (event_key) DO NOTHING;
  END IF;

  SELECT * INTO v_pay
  FROM public.payments
  WHERE (length(v_pay_id) > 0 AND (provider_ref = v_pay_id OR tx_id = v_pay_id))
     OR (v_sess_id IS NOT NULL AND (provider_ref = v_sess_id OR tx_id = v_sess_id))
  ORDER BY id DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false, 'status', upper(trim(coalesce(p_saspay_status, 'PENDING'))), 'delivered', false);
  END IF;

  IF length(v_pay_id) > 0 AND v_pay.provider_ref IS DISTINCT FROM v_pay_id THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.payments p2
      WHERE (p2.provider_ref = v_pay_id OR p2.tx_id = v_pay_id)
        AND p2.id <> v_pay.id
    ) THEN
      UPDATE public.payments
      SET provider_ref = v_pay_id,
          tx_id = v_pay_id
      WHERE id = v_pay.id;
      v_pay.provider_ref := v_pay_id;
      v_pay.tx_id := v_pay_id;
    END IF;
  END IF;

  v_kind := coalesce(v_pay.purchase_kind, 'subscription');
  v_already_delivered := (v_pay.fulfilled_at IS NOT NULL OR v_pay.status = 'paid');

  IF upper(trim(coalesce(p_saspay_status, ''))) = 'SUCCESS' THEN
    IF NOT v_already_delivered THEN
      IF v_kind = 'rental' AND v_pay.target_title_id IS NOT NULL THEN
        v_period_end := now() + interval '48 hours';
        INSERT INTO public.title_rentals (account_id, title_id, amount_xof, tx_id, expires_at)
        VALUES (v_pay.account_id, v_pay.target_title_id, v_pay.amount_xof, v_pay.provider_ref, v_period_end);

        INSERT INTO public.notifications (account_id, title, body, kind, link)
        VALUES (
          v_pay.account_id,
          'Location 48h activée',
          'Votre location Kora (48 heures) est confirmée. Bon film !',
          'account',
          '#/titre/' || v_pay.target_title_id::text
        );
      ELSIF v_kind = 'gift' AND v_pay.gift_code IS NOT NULL THEN
        UPDATE public.gift_codes
        SET status = 'active',
            tx_id = coalesce(v_pay.provider_ref, tx_id)
        WHERE code = upper(trim(v_pay.gift_code));

        INSERT INTO public.notifications (account_id, title, body, kind, link)
        VALUES (
          v_pay.account_id,
          'Carte cadeau Kora prête',
          'Votre code cadeau ' || v_pay.gift_code || ' est actif et prêt à être partagé.',
          'account',
          '#/abonnement'
        );
      ELSE
        v_is_micro := (coalesce(v_pay.plan_id, '') IN ('pass_24h', 'pass_weekend') OR coalesce(v_pay.billing_cycle, '') IN ('24h', 'weekend'));
        v_period_end := CASE
          WHEN v_pay.plan_id = 'pass_24h' OR v_pay.billing_cycle = '24h' THEN now() + interval '24 hours'
          WHEN v_pay.plan_id = 'pass_weekend' OR v_pay.billing_cycle = 'weekend' THEN now() + interval '72 hours'
          WHEN v_pay.billing_cycle = 'year' THEN now() + interval '365 days'
          ELSE now() + interval '30 days'
        END;

        UPDATE public.subscriptions
        SET status = 'expired'
        WHERE account_id = v_pay.account_id AND status = 'active';

        INSERT INTO public.subscriptions (
          account_id,
          plan_id,
          status,
          current_period_end,
          cancel_at_period_end,
          provider,
          provider_ref,
          created_at
        )
        VALUES (
          v_pay.account_id,
          coalesce(v_pay.plan_id, 'premium'),
          'active',
          v_period_end,
          v_is_micro,
          v_pay.provider,
          v_pay.provider_ref,
          now()
        )
        RETURNING id INTO v_sub_id;

        INSERT INTO public.notifications (account_id, title, body, kind, link)
        VALUES (
          v_pay.account_id,
          'Accès Kora activé',
          'Votre paiement (' || coalesce(p_charged_amount, v_pay.amount_decimal, v_pay.amount_xof::text) || ' ' || coalesce(v_pay.currency, 'XOF') || ') a été confirmé.',
          'account',
          '#/abonnement'
        );
      END IF;

      UPDATE public.payments
      SET status = 'paid',
          subscription_id = coalesce(v_sub_id, subscription_id),
          charged_amount = coalesce(p_charged_amount, charged_amount, amount_decimal),
          net_amount = coalesce(p_net_amount, net_amount, amount_decimal),
          fee_amount = coalesce(p_fee_amount, fee_amount),
          fee_charge_mode = coalesce(p_fee_charge_mode, fee_charge_mode),
          currency = coalesce(nullif(trim(p_currency), ''), currency),
          external_reference = coalesce(nullif(trim(p_external_reference), ''), external_reference),
          fulfilled_at = now(),
          updated_at = now()
      WHERE id = v_pay.id;
    ELSE
      UPDATE public.payments
      SET charged_amount = coalesce(p_charged_amount, charged_amount),
          net_amount = coalesce(p_net_amount, net_amount),
          fee_amount = coalesce(p_fee_amount, fee_amount),
          fee_charge_mode = coalesce(p_fee_charge_mode, fee_charge_mode),
          external_reference = coalesce(nullif(trim(p_external_reference), ''), external_reference),
          updated_at = now()
      WHERE id = v_pay.id;
    END IF;

    RETURN jsonb_build_object(
      'found', true,
      'status', 'SUCCESS',
      'delivered', true,
      'already_delivered', v_already_delivered,
      'purchase_kind', v_kind,
      'target_title_id', v_pay.target_title_id,
      'gift_code', v_pay.gift_code,
      'plan_id', coalesce(v_pay.plan_id, 'premium'),
      'billing_cycle', coalesce(v_pay.billing_cycle, 'month'),
      'expires_at', v_period_end,
      'account_id', v_pay.account_id
    );
  ELSIF upper(trim(coalesce(p_saspay_status, ''))) IN ('FAILED', 'CANCELLED', 'EXPIRED') THEN
    IF NOT v_already_delivered THEN
      UPDATE public.payments
      SET status = 'failed',
          updated_at = now()
      WHERE id = v_pay.id;
    END IF;
    RETURN jsonb_build_object(
      'found', true,
      'status', upper(trim(p_saspay_status)),
      'delivered', v_already_delivered,
      'purchase_kind', v_kind,
      'target_title_id', v_pay.target_title_id,
      'gift_code', v_pay.gift_code,
      'plan_id', v_pay.plan_id,
      'billing_cycle', v_pay.billing_cycle
    );
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'status', upper(trim(coalesce(p_saspay_status, 'PENDING'))),
    'delivered', v_already_delivered,
    'purchase_kind', v_kind,
    'target_title_id', v_pay.target_title_id,
    'gift_code', v_pay.gift_code,
    'plan_id', v_pay.plan_id,
    'billing_cycle', v_pay.billing_cycle
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.saspay_apply_verified_transaction_v2(text, text, text, text, text, text, text, text, text, text, jsonb, text) TO anon, authenticated, service_role;

-- Rétrocompatibilité des 2 surcharges historiques saspay_apply_verified_transaction
CREATE OR REPLACE FUNCTION public.saspay_apply_verified_transaction(
  p_gate_secret text,
  p_payment_id text,
  p_saspay_status text,
  p_charged_amount text DEFAULT NULL,
  p_net_amount text DEFAULT NULL,
  p_fee_amount text DEFAULT NULL,
  p_fee_charge_mode text DEFAULT NULL,
  p_currency text DEFAULT NULL,
  p_external_reference text DEFAULT NULL,
  p_event_key text DEFAULT NULL,
  p_raw_payload jsonb DEFAULT NULL,
  p_session_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.saspay_apply_verified_transaction_v2(
    p_gate_secret, p_payment_id, p_saspay_status, p_charged_amount, p_net_amount,
    p_fee_amount, p_fee_charge_mode, p_currency, p_external_reference, p_event_key,
    p_raw_payload, p_session_id
  );
$$;

CREATE OR REPLACE FUNCTION public.saspay_apply_verified_transaction(
  p_gate_secret text,
  p_payment_id text,
  p_saspay_status text,
  p_charged_amount text DEFAULT NULL,
  p_net_amount text DEFAULT NULL,
  p_fee_amount text DEFAULT NULL,
  p_fee_charge_mode text DEFAULT NULL,
  p_currency text DEFAULT NULL,
  p_external_reference text DEFAULT NULL,
  p_event_key text DEFAULT NULL,
  p_raw_payload jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.saspay_apply_verified_transaction_v2(
    p_gate_secret, p_payment_id, p_saspay_status, p_charged_amount, p_net_amount,
    p_fee_amount, p_fee_charge_mode, p_currency, p_external_reference, p_event_key,
    p_raw_payload, NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.saspay_apply_payout_webhook(
  p_gate_secret text,
  p_payout_id text,
  p_status text,
  p_debited_amount text DEFAULT NULL,
  p_net_amount text DEFAULT NULL,
  p_reference text DEFAULT NULL,
  p_external_reference text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_expected_secret text;
BEGIN
  SELECT gate_secret INTO v_expected_secret
  FROM public.private_server_gates
  WHERE gate_name = 'saspay_bff';

  IF v_expected_secret IS NULL OR p_gate_secret IS DISTINCT FROM v_expected_secret THEN
    RAISE EXCEPTION 'Appel serveur non autorisé';
  END IF;

  IF p_payout_id IS NULL OR length(trim(p_payout_id)) = 0 THEN
    RETURN;
  END IF;

  UPDATE public.saspay_payouts
  SET status = upper(trim(coalesce(p_status, status))),
      debited_amount = coalesce(p_debited_amount, debited_amount),
      net_amount = coalesce(p_net_amount, net_amount),
      reference = coalesce(p_reference, reference),
      external_reference = coalesce(p_external_reference, external_reference),
      updated_at = now()
  WHERE saspay_payout_id = trim(p_payout_id)
     OR reference = trim(p_payout_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.saspay_apply_payout_webhook(text, text, text, text, text, text, text) TO anon, authenticated, service_role;

-- Synchroniser studio_creator_dashboard sur saspay_payouts
CREATE OR REPLACE FUNCTION public.studio_creator_dashboard()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_items jsonb := '[]'::jsonb;
  v_total_views bigint := 0;
  v_total_minutes bigint := 0;
  v_rental_rev bigint := 0;
  v_stream_rev bigint := 0;
  v_gross bigint := 0;
  v_paid_out bigint := 0;
  v_pending_out bigint := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Connexion requise';
  END IF;

  WITH my_titles AS (
    SELECT id, title, type::text AS type, status::text AS status, rental_price_xof, premiere_at, created_at
    FROM public.titles
    WHERE creator_id = v_uid
  ),
  prog AS (
    SELECT
      wp.title_id,
      count(*)::bigint AS views,
      coalesce(sum(greatest(wp.position_sec, 60)) / 60, 0)::bigint AS minutes_watched
    FROM public.watch_progress wp
    JOIN my_titles mt ON mt.id = wp.title_id
    WHERE wp.episode_id = 0
    GROUP BY wp.title_id
  ),
  likes AS (
    SELECT
      r.title_id,
      count(*) FILTER (WHERE r.value IN ('like', 'love'))::bigint AS positive_ratings
    FROM public.ratings r
    JOIN my_titles mt ON mt.id = r.title_id
    GROUP BY r.title_id
  ),
  rents AS (
    SELECT
      tr.title_id,
      count(*)::bigint AS rentals_count,
      coalesce(sum(round(tr.amount_xof * 0.70))::bigint, 0) AS creator_rental_xof
    FROM public.title_rentals tr
    JOIN my_titles mt ON mt.id = tr.title_id
    GROUP BY tr.title_id
  ),
  enriched AS (
    SELECT
      mt.id,
      mt.title,
      mt.type,
      mt.status,
      mt.rental_price_xof,
      mt.premiere_at,
      coalesce(p.views, 0) AS views,
      coalesce(p.minutes_watched, 0) AS minutes_watched,
      coalesce(l.positive_ratings, 0) AS likes,
      coalesce(rn.rentals_count, 0) AS rentals_count,
      coalesce(rn.creator_rental_xof, 0) AS rental_revenue_xof,
      round((coalesce(p.minutes_watched, 0)::numeric / 60.0) * 15.0)::bigint AS stream_revenue_xof
    FROM my_titles mt
    LEFT JOIN prog p ON p.title_id = mt.id
    LEFT JOIN likes l ON l.title_id = mt.id
    LEFT JOIN rents rn ON rn.title_id = mt.id
    ORDER BY (coalesce(rn.creator_rental_xof, 0) + round((coalesce(p.minutes_watched, 0)::numeric / 60.0) * 15.0)::bigint) DESC, mt.id DESC
  )
  SELECT
    coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id,
      'title', e.title,
      'type', e.type,
      'status', e.status,
      'rental_price_xof', e.rental_price_xof,
      'premiere_at', e.premiere_at,
      'views', e.views,
      'minutes_watched', e.minutes_watched,
      'likes', e.likes,
      'rentals_count', e.rentals_count,
      'rental_revenue_xof', e.rental_revenue_xof,
      'stream_revenue_xof', e.stream_revenue_xof,
      'total_revenue_xof', (e.rental_revenue_xof + e.stream_revenue_xof)
    )), '[]'::jsonb),
    coalesce(sum(e.views), 0)::bigint,
    coalesce(sum(e.minutes_watched), 0)::bigint,
    coalesce(sum(e.rental_revenue_xof), 0)::bigint,
    coalesce(sum(e.stream_revenue_xof), 0)::bigint
  INTO v_items, v_total_views, v_total_minutes, v_rental_rev, v_stream_rev
  FROM enriched e;

  v_gross := v_rental_rev + v_stream_rev;

  SELECT
    coalesce(sum(round(coalesce(nullif(regexp_replace(amount, '[^0-9.]', '', 'g'), ''), '0')::numeric)) FILTER (WHERE upper(status) IN ('SUCCESS', 'COMPLETED', 'APPROVED')), 0)::bigint,
    coalesce(sum(round(coalesce(nullif(regexp_replace(amount, '[^0-9.]', '', 'g'), ''), '0')::numeric)) FILTER (WHERE upper(status) IN ('PENDING', 'PROCESSING', 'REQUESTED')), 0)::bigint
  INTO v_paid_out, v_pending_out
  FROM public.saspay_payouts
  WHERE account_id = v_uid;

  RETURN jsonb_build_object(
    'titles', v_items,
    'total_views', v_total_views,
    'total_minutes', v_total_minutes,
    'rental_revenue_xof', v_rental_rev,
    'stream_revenue_xof', v_stream_rev,
    'gross_earnings_xof', v_gross,
    'paid_out_xof', v_paid_out,
    'pending_payout_xof', v_pending_out,
    'available_balance_xof', greatest(0, v_gross - v_paid_out - v_pending_out)
  );
END;
$$;

-- Synchroniser admin_finance_overview sur saspay_payouts
CREATE OR REPLACE FUNCTION public.admin_finance_overview()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_sub_rev bigint := 0;
  v_pass_rev bigint := 0;
  v_rent_rev bigint := 0;
  v_gift_rev bigint := 0;
  v_total_rev bigint := 0;
  v_active_subs bigint := 0;
  v_active_passes bigint := 0;
  v_active_rentals bigint := 0;
  v_gifts_active bigint := 0;
  v_gifts_redeemed bigint := 0;
  v_payout_completed bigint := 0;
  v_payout_pending bigint := 0;
  v_recent_payments jsonb := '[]'::jsonb;
  v_recent_payouts jsonb := '[]'::jsonb;
BEGIN
  SELECT role::text INTO v_role FROM public.accounts WHERE id = v_uid;
  IF coalesce(v_role, '') <> 'admin' THEN
    RAISE EXCEPTION 'Accès réservé aux administrateurs';
  END IF;

  SELECT
    coalesce(sum(amount_xof) FILTER (WHERE status = 'paid' AND coalesce(purchase_kind, 'subscription') = 'subscription'), 0)::bigint,
    coalesce(sum(amount_xof) FILTER (WHERE status = 'paid' AND purchase_kind = 'pass'), 0)::bigint,
    coalesce(sum(amount_xof) FILTER (WHERE status = 'paid' AND purchase_kind = 'rental'), 0)::bigint,
    coalesce(sum(amount_xof) FILTER (WHERE status = 'paid' AND purchase_kind = 'gift'), 0)::bigint,
    coalesce(sum(amount_xof) FILTER (WHERE status = 'paid'), 0)::bigint
  INTO v_sub_rev, v_pass_rev, v_rent_rev, v_gift_rev, v_total_rev
  FROM public.payments;

  SELECT
    count(*) FILTER (WHERE status = 'active' AND plan_id IN ('premium', 'family') AND (current_period_end IS NULL OR current_period_end > now()))::bigint,
    count(*) FILTER (WHERE status = 'active' AND plan_id IN ('pass_24h', 'pass_weekend') AND (current_period_end IS NULL OR current_period_end > now()))::bigint
  INTO v_active_subs, v_active_passes
  FROM public.subscriptions;

  SELECT count(*)::bigint INTO v_active_rentals
  FROM public.title_rentals
  WHERE expires_at > now();

  SELECT
    count(*) FILTER (WHERE status = 'active')::bigint,
    count(*) FILTER (WHERE status = 'redeemed')::bigint
  INTO v_gifts_active, v_gifts_redeemed
  FROM public.gift_codes;

  SELECT
    coalesce(sum(round(coalesce(nullif(regexp_replace(amount, '[^0-9.]', '', 'g'), ''), '0')::numeric)) FILTER (WHERE upper(status) IN ('SUCCESS', 'COMPLETED', 'APPROVED')), 0)::bigint,
    coalesce(sum(round(coalesce(nullif(regexp_replace(amount, '[^0-9.]', '', 'g'), ''), '0')::numeric)) FILTER (WHERE upper(status) IN ('PENDING', 'PROCESSING', 'REQUESTED')), 0)::bigint
  INTO v_payout_completed, v_payout_pending
  FROM public.saspay_payouts;

  SELECT coalesce(jsonb_agg(row_to_json(p)), '[]'::jsonb)
  INTO v_recent_payments
  FROM (
    SELECT
      py.id,
      coalesce(py.provider_ref, py.tx_id) AS tx_id,
      coalesce(py.purchase_kind, 'subscription') AS purchase_kind,
      py.plan_id,
      py.amount_xof,
      py.currency,
      py.provider,
      coalesce(py.network_code, py.operator_name) AS operator_name,
      py.status,
      py.created_at,
      ac.name AS account_name
    FROM public.payments py
    LEFT JOIN public.accounts ac ON ac.id = py.account_id
    ORDER BY py.created_at DESC
    LIMIT 30
  ) p;

  SELECT coalesce(jsonb_agg(row_to_json(w)), '[]'::jsonb)
  INTO v_recent_payouts
  FROM (
    SELECT
      sp.id,
      sp.saspay_payout_id AS payout_id,
      sp.saspay_payout_id AS tx_id,
      sp.method AS payout_mode,
      round(coalesce(nullif(regexp_replace(sp.amount, '[^0-9.]', '', 'g'), ''), '0')::numeric)::bigint AS amount,
      sp.currency,
      sp.country,
      sp.recipient_msisdn AS recipient_phone,
      sp.method AS operator_name,
      sp.status,
      sp.created_at,
      coalesce(cc.channel_name, ac.name, 'Créateur') AS creator_name
    FROM public.saspay_payouts sp
    LEFT JOIN public.accounts ac ON ac.id = sp.account_id
    LEFT JOIN public.creator_channels cc ON cc.account_id = sp.account_id
    ORDER BY sp.created_at DESC
    LIMIT 30
  ) w;

  RETURN jsonb_build_object(
    'total_revenue_xof', v_total_rev,
    'subscription_revenue_xof', v_sub_rev,
    'pass_revenue_xof', v_pass_rev,
    'rental_revenue_xof', v_rent_rev,
    'gift_revenue_xof', v_gift_rev,
    'active_subscriptions', v_active_subs,
    'active_passes', v_active_passes,
    'active_rentals', v_active_rentals,
    'gifts_active', v_gifts_active,
    'gifts_redeemed', v_gifts_redeemed,
    'payout_completed_xof', v_payout_completed,
    'payout_pending_xof', v_payout_pending,
    'net_platform_xof', greatest(0, v_total_rev - v_payout_completed - v_payout_pending),
    'recent_payments', v_recent_payments,
    'recent_payouts', v_recent_payouts
  );
END;
$$;
