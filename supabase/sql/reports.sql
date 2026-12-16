-- 開催報告：イベントごとの報告文と写真。何度流しても壊れない。
alter table public.events add column if not exists report text;

create table if not exists public.event_photos (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  path text not null unique,
  created_at timestamptz not null default now()
);
alter table public.event_photos enable row level security;
revoke all on public.event_photos from anon, authenticated;
grant select on public.event_photos to anon, authenticated;
grant insert, delete on public.event_photos to authenticated;

-- 写真が見えるのは、そのイベントが見える人（中の問い合わせにも events の決まりが効くので、会員限定は会員だけ）
drop policy if exists event_photos_read on public.event_photos;
create policy event_photos_read on public.event_photos for select to anon, authenticated
  using (exists (select 1 from public.events e where e.id = event_id));
drop policy if exists event_photos_admin on public.event_photos;
create policy event_photos_admin on public.event_photos for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

create or replace function public.admin_set_event_report(p_id uuid, p_report text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  update events set report = nullif(trim(coalesce(p_report, '')), '') where id = p_id;
end $$;
revoke all on function public.admin_set_event_report(uuid, text) from public, anon;
grant execute on function public.admin_set_event_report(uuid, text) to authenticated;

-- 写真の保管場所は非公開。表示には期限付きのURLを使う。
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('event-photos', 'event-photos', false, 5242880, array['image/jpeg'])
  on conflict (id) do update set public = false, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg'];
drop policy if exists "event photos read" on storage.objects;
create policy "event photos read" on storage.objects for select to anon, authenticated
  using (bucket_id = 'event-photos' and exists (select 1 from public.event_photos p where p.path = storage.objects.name));
drop policy if exists "event photos admin" on storage.objects;
create policy "event photos admin" on storage.objects for all to authenticated
  using (bucket_id = 'event-photos' and public.is_admin()) with check (bucket_id = 'event-photos' and public.is_admin());
