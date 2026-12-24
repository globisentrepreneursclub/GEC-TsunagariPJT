-- 会員（管理者が認めた人）、会員限定イベント、診断とアカウントの紐づけ、おすすめメールの設定。何度流しても壊れない。

create table if not exists public.gec_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  approved_at timestamptz not null default now()
);
alter table public.gec_members enable row level security;
revoke all on public.gec_members from anon, authenticated;

create or replace function public.is_member()
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_admin() or exists (select 1 from gec_members where user_id = auth.uid())
$$;
grant execute on function public.is_member() to anon, authenticated;

-- 会員限定のイベントは、会員と管理者にだけ返す
drop policy if exists events_public_read on public.events;
create policy events_public_read on public.events for select to anon, authenticated
  using (is_published and (not members_only or public.is_member()));

-- 管理画面：アカウントの一覧
create or replace function public.admin_list_accounts()
returns table(user_id uuid, email text, nickname text, is_member boolean, created_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  return query
    select u.id, u.email::text,
      (select d.nickname from diagnosis_results d where d.user_id = u.id order by d.created_at desc limit 1),
      exists (select 1 from gec_members m where m.user_id = u.id), u.created_at
    from auth.users u order by u.created_at desc;
end $$;

create or replace function public.admin_set_member(p_user_id uuid, p_member boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  if p_member then
    insert into gec_members (user_id) values (p_user_id) on conflict do nothing;
  else
    delete from gec_members where user_id = p_user_id;
  end if;
end $$;

-- 管理画面：診断をアカウントに紐づける（p_user_id が null なら紐づけを外す）
create or replace function public.admin_link_diagnosis(p_id uuid, p_user_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  update diagnosis_results set user_id = p_user_id where id = p_id;
  if not found then raise exception 'diagnosis not found'; end if;
end $$;

-- おすすめメール：本人が「受け取る」にした人にだけ送る
alter table public.user_progress add column if not exists event_mail_opt_in boolean not null default false;

create or replace function public.get_my_event_mail()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select event_mail_opt_in from user_progress where user_id = auth.uid()), false)
$$;

create or replace function public.set_my_event_mail(p_on boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  insert into user_progress (user_id, event_mail_opt_in) values (auth.uid(), coalesce(p_on, false))
    on conflict (user_id) do update set event_mail_opt_in = excluded.event_mail_opt_in;
end $$;

-- 同じイベントを同じ人に2回送らないための記録
create table if not exists public.event_mail_log (
  user_id uuid not null references auth.users(id) on delete cascade,
  event_id uuid not null references public.events(id) on delete cascade,
  sent_at timestamptz not null default now(),
  primary key (user_id, event_id)
);
alter table public.event_mail_log enable row level security;
revoke all on public.event_mail_log from anon, authenticated;

revoke all on function public.admin_list_accounts() from public, anon;
revoke all on function public.admin_set_member(uuid, boolean) from public, anon;
revoke all on function public.admin_link_diagnosis(uuid, uuid) from public, anon;
revoke all on function public.get_my_event_mail() from public, anon;
revoke all on function public.set_my_event_mail(boolean) from public, anon;
grant execute on function public.admin_list_accounts() to authenticated;
grant execute on function public.admin_set_member(uuid, boolean) to authenticated;
grant execute on function public.admin_link_diagnosis(uuid, uuid) to authenticated;
grant execute on function public.get_my_event_mail() to authenticated;
grant execute on function public.set_my_event_mail(boolean) to authenticated;

-- 管理画面：管理者の一覧・追加・削除。操作できるのは管理者だけ。自分自身は外せない（管理者が0人にならないように）。
create or replace function public.admin_list_admins()
returns table(email text, is_me boolean) language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  return query select a.email::text, lower(a.email) = lower(coalesce(auth.jwt() ->> 'email', '')) from admin_users a order by 1;
end $$;

create or replace function public.admin_add_admin(p_email text)
returns void language plpgsql security definer set search_path = public as $$
declare v text := lower(trim(p_email));
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  if v is null or v !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'bad email'; end if;
  insert into admin_users (email) select v where not exists (select 1 from admin_users where lower(email) = v);
end $$;

create or replace function public.admin_remove_admin(p_email text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  if lower(p_email) = lower(coalesce(auth.jwt() ->> 'email', '')) then raise exception 'cannot remove yourself'; end if;
  delete from admin_users where lower(email) = lower(p_email);
end $$;

revoke all on function public.admin_list_admins() from public, anon;
revoke all on function public.admin_add_admin(text) from public, anon;
revoke all on function public.admin_remove_admin(text) from public, anon;
grant execute on function public.admin_list_admins() to authenticated;
grant execute on function public.admin_add_admin(text) to authenticated;
grant execute on function public.admin_remove_admin(text) to authenticated;

-- public_profiles は読むためだけの窓口。書き込みを許すと、診断の表の行レベルの決まりを飛び越えて追加・削除できてしまう。
revoke insert, update, delete, truncate on public.public_profiles from public, anon, authenticated;

-- 診断の追加は「ログインなし」か「自分の名前」でだけ。他人のアカウントになりすました行を作れないようにする。
drop policy if exists "allow anonymous insert" on public.diagnosis_results;   -- ログインなしの追加は z-approval.sql で閉じた
alter policy "authenticated can insert" on public.diagnosis_results with check (user_id is null or user_id = auth.uid());

-- 診断をメールアドレスで紐づける。まだログインしたことがない人の分は予約して、本人の初回ログインで紐づける。
create table if not exists public.diagnosis_email_links (
  diagnosis_id uuid primary key references public.diagnosis_results(id) on delete cascade,
  email text not null
);
alter table public.diagnosis_email_links enable row level security;
revoke all on public.diagnosis_email_links from anon, authenticated;

create or replace function public.admin_list_email_links()
returns table(diagnosis_id uuid, email text) language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  return query select l.diagnosis_id, l.email from diagnosis_email_links l;
end $$;

-- 戻り値：'linked'（紐づけた）、'reserved'（予約した）、'cleared'（外した）
create or replace function public.admin_link_diagnosis_email(p_id uuid, p_email text)
returns text language plpgsql security definer set search_path = public as $$
declare v text := lower(trim(coalesce(p_email, ''))); u uuid;
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  if not exists (select 1 from diagnosis_results where id = p_id) then raise exception 'diagnosis not found'; end if;
  delete from diagnosis_email_links where diagnosis_id = p_id;
  if v = '' then
    update diagnosis_results set user_id = null where id = p_id;
    return 'cleared';
  end if;
  if v !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'bad email'; end if;
  select id into u from auth.users where lower(email) = v and email_confirmed_at is not null limit 1;
  update diagnosis_results set user_id = u where id = p_id;
  if u is not null then return 'linked'; end if;
  insert into diagnosis_email_links (diagnosis_id, email) values (p_id, v);
  return 'reserved';
end $$;

-- ログインのたびにサイトが呼ぶ。同じ端末の匿名診断と、このメールアドレスに予約された診断を引き取る。
create or replace function public.claim_anonymous_diagnosis(p_device_id text)
returns integer language plpgsql security definer set search_path = public as $$
declare by_device int; by_email int; v text;
begin
  if auth.uid() is null then return 0; end if;
  update diagnosis_results set user_id = auth.uid() where device_id = p_device_id and user_id is null;
  get diagnostics by_device = row_count;
  -- 本人のものと確認できたメールアドレスだけを使う
  select lower(email) into v from auth.users where id = auth.uid() and email_confirmed_at is not null;
  update diagnosis_results d set user_id = auth.uid()
    from diagnosis_email_links l where l.diagnosis_id = d.id and l.email = v and d.user_id is null;
  get diagnostics by_email = row_count;
  delete from diagnosis_email_links where email = v;
  return by_device + by_email;
end $$;

revoke all on function public.admin_list_email_links() from public, anon;
revoke all on function public.admin_link_diagnosis_email(uuid, text) from public, anon;
grant execute on function public.admin_list_email_links() to authenticated;
grant execute on function public.admin_link_diagnosis_email(uuid, text) to authenticated;

-- 自分の Lv。戻り値の列名 level と表の列名が同じで「どちらか分からない」エラーになっていたので、表の名前を付けて書く。
create or replace function public.get_my_level()
returns table(level integer, pending_claim_id uuid, pending_achievement_text text, pending_approvals_required integer, pending_approvals_count integer, pending_created_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare v_level integer; v_claim record;
begin
  if auth.uid() is null then return; end if;
  select coalesce((select up.level from user_progress up where up.user_id = auth.uid()), 1) into v_level;
  select c.id, c.achievement_text, c.approvals_required, c.created_at into v_claim
    from level_claims c where c.user_id = auth.uid() and c.status = 'pending' limit 1;
  if v_claim.id is null then
    return query select v_level, null::uuid, null::text, null::integer, null::integer, null::timestamptz;
  else
    return query select v_level, v_claim.id, v_claim.achievement_text, v_claim.approvals_required,
      (select count(*)::integer from level_approvals a where a.claim_id = v_claim.id), v_claim.created_at;
  end if;
end $$;
