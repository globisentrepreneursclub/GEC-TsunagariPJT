-- イベントのサムネイル画像。申込ページ（Peatix など）の OGP 画像を import-events が取ってくるか、管理画面で手で入れる。
-- 何度流しても壊れない。

alter table public.events add column if not exists image_url text;
-- 下書き側の列は event-imports.sql で足す
-- 会員限定イベント（見える人は members.sql の決まりで絞る）
alter table public.events add column if not exists members_only boolean not null default false;

-- admin_save_event に画像URLと会員限定を足す（古い版は消して作り直す）
drop function if exists public.admin_save_event(uuid, text, timestamptz, timestamptz, text, text, text, text, text[], boolean);
drop function if exists public.admin_save_event(uuid, text, timestamptz, timestamptz, text, text, text, text, text[], boolean, text);
create or replace function public.admin_save_event(p_id uuid, p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_location text, p_description text, p_apply_url text, p_info_url text, p_tags text[], p_is_published boolean,
  p_image_url text default null, p_members_only boolean default false)
returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  if coalesce(trim(p_title), '') = '' then raise exception 'title required'; end if;
  if p_apply_url is not null and p_apply_url <> '' and p_apply_url !~* '^https?://' then raise exception 'bad url'; end if;
  if p_info_url is not null and p_info_url <> '' and p_info_url !~* '^https?://' then raise exception 'bad url'; end if;
  if p_image_url is not null and p_image_url <> '' and p_image_url !~* '^https://' then raise exception 'bad image url'; end if;
  if p_id is null then
    insert into events (title, starts_at, ends_at, location, description, apply_url, info_url, tags, is_published, image_url, members_only)
    values (p_title, p_starts_at, p_ends_at, nullif(p_location, ''), nullif(p_description, ''), nullif(p_apply_url, ''),
      nullif(p_info_url, ''), coalesce(p_tags, '{}'), coalesce(p_is_published, true), nullif(p_image_url, ''), coalesce(p_members_only, false))
    returning id into v;
  else
    update events set title = p_title, starts_at = p_starts_at, ends_at = p_ends_at, location = nullif(p_location, ''),
      description = nullif(p_description, ''), apply_url = nullif(p_apply_url, ''), info_url = nullif(p_info_url, ''),
      tags = coalesce(p_tags, '{}'), is_published = coalesce(p_is_published, true), image_url = nullif(p_image_url, ''),
      members_only = coalesce(p_members_only, false)
    where id = p_id returning id into v;
  end if;
  return v;
end $$;
revoke all on function public.admin_save_event(uuid, text, timestamptz, timestamptz, text, text, text, text, text[], boolean, text, boolean) from public, anon;
grant execute on function public.admin_save_event(uuid, text, timestamptz, timestamptz, text, text, text, text, text[], boolean, text, boolean) to authenticated;
