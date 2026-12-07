-- Kora : Migration additive pour les Axes 1 à 6
-- 1. Reprise épisode par épisode (season_num, episode_num sur watch_progress)
-- 2. Abonnement aux chaînes créateurs (creator_follows)
-- 4. Diffusion automatique de notifications de sortie aux abonnés & rappels (notify_release_followers)
-- 5. Collections éditoriales & Sélections Festivals (editorial_collections)
-- 6. Tableau de bord financier consolidé Admin (admin_finance_overview)

-- ============================================================================
-- AXE 1 : REPRISE PRÉCISE PAR SAISON & ÉPISODE
-- ============================================================================
ALTER TABLE public.watch_progress
  ADD COLUMN IF NOT EXISTS season_num smallint,
  ADD COLUMN IF NOT EXISTS episode_num smallint;

-- ============================================================================
-- AXE 2 : SUIVRE UNE CHAÎNE CRÉATEUR / RÉALISATEUR
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.creator_follows (
  follower_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, creator_id),
  CONSTRAINT creator_follows_no_self CHECK (follower_id <> creator_id)
);

CREATE INDEX IF NOT EXISTS idx_creator_follows_creator ON public.creator_follows (creator_id);

ALTER TABLE public.creator_follows ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "lecture publique compteur abonnes chaine"
    ON public.creator_follows
    FOR SELECT
    TO anon, authenticated
    USING (true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "suivre une chaine"
    ON public.creator_follows
    FOR INSERT
    TO authenticated
    WITH CHECK (follower_id = (SELECT auth.uid()));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "ne plus suivre une chaine"
    ON public.creator_follows
    FOR DELETE
    TO authenticated
    USING (follower_id = (SELECT auth.uid()));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ============================================================================
-- AXE 4 : NOTIFICATIONS AUTOMATIQUES LORS D'UNE NOUVELLE SORTIE OU ÉPISODE
-- ============================================================================
CREATE OR REPLACE FUNCTION public.notify_release_followers(
  p_title_id bigint,
  p_episode_label text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_title record;
  v_channel_name text;
  v_notif_title text;
  v_notif_body text;
  v_link text;
  v_inserted integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN 0;
  END IF;

  SELECT role INTO v_role FROM public.accounts WHERE id = v_uid;
  SELECT id, title, creator_id, status::text AS status INTO v_title FROM public.titles WHERE id = p_title_id;

  IF NOT FOUND OR v_title.status <> 'published' THEN
    RETURN 0;
  END IF;

  IF coalesce(v_role, 'user') <> 'admin' AND v_title.creator_id IS DISTINCT FROM v_uid THEN
    RETURN 0;
  END IF;

  IF v_title.creator_id IS NOT NULL THEN
    SELECT channel_name INTO v_channel_name FROM public.creator_channels WHERE account_id = v_title.creator_id;
  END IF;

  v_link := '#/titre/' || v_title.id::text;
  v_notif_title := CASE
    WHEN p_episode_label IS NOT NULL AND length(trim(p_episode_label)) > 0
      THEN 'Nouvel épisode disponible : ' || v_title.title
    ELSE 'Nouvelle sortie sur Kora : ' || v_title.title
  END;
  v_notif_body := CASE
    WHEN v_channel_name IS NOT NULL AND length(trim(v_channel_name)) > 0
      THEN v_channel_name || ' vient de mettre en ligne « ' || v_title.title || ' »' || coalesce(' (' || nullif(trim(p_episode_label), '') || ')', '') || '.'
    ELSE '« ' || v_title.title || ' » est maintenant disponible en streaming sur Kora.'
  END;

  WITH recipients AS (
    SELECT follower_id AS account_id
    FROM public.creator_follows
    WHERE v_title.creator_id IS NOT NULL AND creator_id = v_title.creator_id
    UNION
    SELECT account_id
    FROM public.premiere_reminders
    WHERE title_id = v_title.id
  ),
  dedup AS (
    SELECT r.account_id
    FROM recipients r
    WHERE r.account_id <> v_uid
      AND NOT EXISTS (
        SELECT 1
        FROM public.notifications n
        WHERE n.account_id = r.account_id
          AND n.link = v_link
          AND n.created_at > now() - interval '6 hours'
      )
  ),
  ins AS (
    INSERT INTO public.notifications (account_id, title, body, kind, link)
    SELECT d.account_id, v_notif_title, v_notif_body, 'release', v_link
    FROM dedup d
    RETURNING 1
  )
  SELECT count(*) INTO v_inserted FROM ins;

  RETURN v_inserted;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.notify_release_followers(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.notify_release_followers(bigint, text) TO authenticated;

-- ============================================================================
-- AXE 5 : COLLECTIONS ÉDITORIALES & SÉLECTIONS FESTIVALS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.editorial_collections (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  title text NOT NULL CHECK (char_length(title) <= 120),
  subtitle text CHECK (subtitle IS NULL OR char_length(subtitle) <= 240),
  badge text NOT NULL DEFAULT 'Sélection Kora' CHECK (char_length(badge) <= 60),
  title_ids bigint[] NOT NULL DEFAULT '{}',
  position integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.editorial_collections ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "collections editoriales publiques"
    ON public.editorial_collections
    FOR SELECT
    TO anon, authenticated
    USING (active = true OR EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = (SELECT auth.uid()) AND a.role = 'admin'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "admin gere collections editoriales"
    ON public.editorial_collections
    FOR ALL
    TO authenticated
    USING (EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = (SELECT auth.uid()) AND a.role = 'admin'))
    WITH CHECK (EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = (SELECT auth.uid()) AND a.role = 'admin'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ============================================================================
-- AXE 6 : TABLEAU DE BORD FINANCIER UNIFIÉ ADMIN
-- ============================================================================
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
  SELECT role INTO v_role FROM public.accounts WHERE id = v_uid;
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
    coalesce(sum(amount) FILTER (WHERE lower(status) = 'completed'), 0)::bigint,
    coalesce(sum(amount) FILTER (WHERE lower(status) = 'pending'), 0)::bigint
  INTO v_payout_completed, v_payout_pending
  FROM public.ligdicash_payouts;

  SELECT coalesce(jsonb_agg(row_to_json(p)), '[]'::jsonb)
  INTO v_recent_payments
  FROM (
    SELECT
      py.id,
      py.tx_id,
      coalesce(py.purchase_kind, 'subscription') AS purchase_kind,
      py.plan_id,
      py.amount_xof,
      py.currency,
      py.provider,
      py.operator_name,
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
      lp.id,
      lp.tx_id,
      lp.payout_mode,
      lp.amount,
      lp.currency,
      lp.country,
      lp.recipient_phone,
      lp.operator_name,
      lp.status,
      lp.created_at,
      coalesce(cc.channel_name, ac.name, 'Créateur') AS creator_name
    FROM public.ligdicash_payouts lp
    LEFT JOIN public.accounts ac ON ac.id = lp.account_id
    LEFT JOIN public.creator_channels cc ON cc.account_id = lp.account_id
    ORDER BY lp.created_at DESC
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

REVOKE EXECUTE ON FUNCTION public.admin_finance_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_finance_overview() TO authenticated;
