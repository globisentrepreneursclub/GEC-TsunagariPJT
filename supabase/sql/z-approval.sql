-- 管理者の承認制とアカウント削除。何度流しても壊れない。
-- ファイル名の z は、ほかの SQL より後に流すため（ここの決まりが最後に効くように）。
-- 「承認」= gec_members に入っていること。管理者は常に承認扱い。

-- ある人が承認済みか（メンバー一覧に未承認の人を出さないために使う）
create or replace function public.is_approved(p_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from gec_members where user_id = p_user_id)
      or exists (select 1 from auth.users u join admin_users a on lower(a.email) = lower(u.email) where u.id = p_user_id)
$$;
grant execute on function public.is_approved(uuid) to anon, authenticated;

-- イベント：承認済みの人だけ（写真と開催報告もこの決まりに従う）
drop policy if exists events_public_read on public.events;
create policy events_public_read on public.events for select to anon, authenticated
  using (is_published and public.is_member());

-- 診断の表：本人の分か、承認済みの人だけが読める
drop policy if exists "public can read public columns" on public.diagnosis_results;
drop policy if exists diagnosis_read on public.diagnosis_results;
create policy diagnosis_read on public.diagnosis_results for select to anon, authenticated
  using (user_id = auth.uid() or public.is_member());
-- ログインなしの追加・書き換えは使わなくなったので閉じる
drop policy if exists "allow anonymous insert" on public.diagnosis_results;
drop policy if exists "anon can update character_image" on public.diagnosis_results;
revoke insert, update, delete on public.diagnosis_results from anon;
alter policy "authenticated can insert" on public.diagnosis_results with check (user_id = auth.uid());

-- 公開プロフィールの窓口は表の決まりを飛び越えるので、ここでも同じ条件を付ける
create or replace view public.public_profiles as
  select id, nickname, main_character, sub_character, is_hybrid, parameter_scores, character_image, created_at,
         user_id, stage, interests, skills, goal, bio, facebook_url, globis_campus, globis_enrollment_year
  from public.diagnosis_results d
  where d.user_id = auth.uid()
     or (public.is_member() and (d.user_id is null or public.is_approved(d.user_id)));
revoke insert, update, delete, truncate on public.public_profiles from public, anon, authenticated;

create or replace function public.get_public_levels(p_user_ids uuid[] default null)
returns table(user_id uuid, level integer, last_active_at timestamptz)
language sql stable security definer set search_path = public as $$
  select up.user_id, up.level, up.last_active_at from user_progress up
  where (public.is_member() or up.user_id = auth.uid()) and (p_user_ids is null or up.user_id = any(p_user_ids))
$$;

-- クエストの申請と承認は、承認済みの人だけ
create or replace function public.require_member()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_member() then raise exception 'not approved' using errcode = '42501'; end if;
  return new;
end $$;
drop trigger if exists level_claims_member on public.level_claims;
create trigger level_claims_member before insert on public.level_claims for each row execute function public.require_member();
drop trigger if exists level_approvals_member on public.level_approvals;
create trigger level_approvals_member before insert on public.level_approvals for each row execute function public.require_member();

create or replace function public.get_pending_claims_to_approve()
returns table(claim_id uuid, nickname text, main_character text, achievement_text text, from_level integer, to_level integer, approvals_required integer, approvals_count integer, already_approved boolean, created_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_member() then return; end if;
  return query
    select c.id, d.nickname, d.main_character, c.achievement_text, c.from_level, c.to_level, c.approvals_required,
      (select count(*)::integer from level_approvals a where a.claim_id = c.id),
      exists (select 1 from level_approvals a2 where a2.claim_id = c.id and a2.approver_user_id = auth.uid()), c.created_at
    from level_claims c
    join lateral (select dr.nickname, dr.main_character from diagnosis_results dr where dr.user_id = c.user_id order by dr.created_at desc limit 1) d on true
    where c.status = 'pending' and c.user_id != auth.uid()
    order by c.created_at asc;
end $$;

-- 本人によるアカウント削除。診断・プロフィール・Lv・申請・承認の記録と、ログインの情報を消す。
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public as $$
declare u uuid := auth.uid(); v text;
begin
  if u is null then raise exception 'not authenticated'; end if;
  -- 管理者が0人にならないように。先に管理者から外してもらう
  if public.is_admin() then raise exception 'admin cannot delete' using errcode = '42501'; end if;
  select lower(email) into v from auth.users where id = u;
  delete from level_approvals where approver_user_id = u or claim_id in (select id from level_claims where user_id = u);
  delete from level_claims where user_id = u;
  delete from status_reminders where user_id = u;
  delete from user_progress where user_id = u;
  delete from diagnosis_email_links where email = v or diagnosis_id in (select id from diagnosis_results where user_id = u);
  delete from diagnosis_results where user_id = u;
  delete from auth.users where id = u;   -- 承認の印とメール送信の記録は一緒に消える
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
