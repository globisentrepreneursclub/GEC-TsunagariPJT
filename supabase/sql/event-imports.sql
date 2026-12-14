-- Muse（Facebookグループの投稿から抜き出したイベント）を受け取る下書き置き場。
-- 投稿者名や本文の抜粋はグループ内の情報なので、このテーブルは誰にも直接見せない（RLS有効・ポリシーなし）。
-- 書き込みは import-events 関数（service_role）だけ、読み書きは管理者用の関数だけ。
-- Supabase の SQL Editor に貼って一度実行する。何度実行しても壊れない。

create table if not exists public.event_imports (
  source_post_id text primary key,
  payload jsonb not null,                 -- 受け取った1件そのまま
  title text,
  starts_at timestamptz,
  ends_at timestamptz,
  location text,
  description text,
  apply_url text,
  info_url text,
  fee text,
  application_deadline text,
  is_external boolean not null default false,
  post_type text,
  author_name text,
  post_url text,
  posted_at timestamptz,
  status text not null default 'pending' check (status in ('pending', 'approved', 'skipped')),
  event_id uuid references public.events(id) on delete set null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  changed_at timestamptz                  -- 承認・見送りの後に、元の投稿の内容が変わった時刻
);
-- サムネイル：申込ページの OGP 画像（import-events が取る）。og_checked_at は取りに行った時刻（取れなくても入れて、毎回は行かない）。
alter table public.event_imports add column if not exists image_url text;
alter table public.event_imports add column if not exists og_checked_at timestamptz;
alter table public.event_imports enable row level security;
revoke all on public.event_imports from anon, authenticated;

-- import-events 関数から呼ぶ。p_rows は関数側で項目を整えた配列。
create or replace function public.import_upsert_events(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r jsonb;
  old_payload jsonb;
  n_new int := 0; n_upd int := 0; n_same int := 0;
begin
  for r in select * from jsonb_array_elements(p_rows) loop
    select payload into old_payload from event_imports where source_post_id = r->>'source_post_id';
    if not found then
      insert into event_imports (source_post_id, payload, title, starts_at, ends_at, location, description,
        apply_url, info_url, fee, application_deadline, is_external, post_type, author_name, post_url, posted_at, status,
        image_url, og_checked_at)
      values (r->>'source_post_id', r->'payload', r->>'title', (r->>'starts_at')::timestamptz, (r->>'ends_at')::timestamptz,
        r->>'location', r->>'description', r->>'apply_url', r->>'info_url', r->>'fee', r->>'application_deadline',
        coalesce((r->>'is_external')::boolean, false), r->>'post_type', r->>'author_name', r->>'post_url', (r->>'posted_at')::timestamptz,
        case when r->>'initial_status' = 'skipped' then 'skipped' else 'pending' end,
        r->>'image_url', case when r ? 'og_checked' then now() end);
      n_new := n_new + 1;
    -- 元の投稿が変わったとき、またはまだ誰も触っていない下書きのとき（読み取り方を直したら次の送信で反映される）は、項目を書き直す。
    elsif old_payload is distinct from r->'payload'
       or exists (select 1 from event_imports where source_post_id = r->>'source_post_id' and status = 'pending') then
      update event_imports set payload = r->'payload', title = r->>'title',
        starts_at = (r->>'starts_at')::timestamptz, ends_at = (r->>'ends_at')::timestamptz,
        location = r->>'location', description = r->>'description', apply_url = r->>'apply_url', info_url = r->>'info_url',
        fee = r->>'fee', application_deadline = r->>'application_deadline',
        is_external = coalesce((r->>'is_external')::boolean, false), post_type = r->>'post_type',
        author_name = r->>'author_name', post_url = r->>'post_url', posted_at = (r->>'posted_at')::timestamptz,
        last_seen_at = now(),
        changed_at = case when status <> 'pending' then now() else changed_at end,
        image_url = case when r ? 'og_checked' then r->>'image_url' else image_url end,
        og_checked_at = case when r ? 'og_checked' then now() else og_checked_at end
      where source_post_id = r->>'source_post_id';
      if old_payload is distinct from r->'payload' then n_upd := n_upd + 1; else n_same := n_same + 1; end if;
    else
      update event_imports set last_seen_at = now(),
        image_url = case when r ? 'og_checked' then r->>'image_url' else image_url end,
        og_checked_at = case when r ? 'og_checked' then now() else og_checked_at end
      where source_post_id = r->>'source_post_id';
      n_same := n_same + 1;
    end if;
  end loop;
  perform public.refresh_event_images();
  return jsonb_build_object('new', n_new, 'updated', n_upd, 'unchanged', n_same);
end $$;

-- ===== サムネイルの整理 =====
-- 会場や主催団体のサイト共通の画像（SHIBUYA QWS など）は、表紙として弱いので使わない。
-- 「開催日の違う2つ以上のイベントで同じ画像」なら共通画像とみなして覚えておき、下書きからも公開済みイベントからも外す
-- （ポータルでは自動の表紙になる）。同じイベントの重複投稿どうしで同じ画像なのは問題ない。
create table if not exists public.event_image_blocklist (
  image_url text primary key,
  reason text not null default 'shared',
  created_at timestamptz not null default now()
);
alter table public.event_image_blocklist enable row level security;
revoke all on public.event_image_blocklist from anon, authenticated;

-- 画像がイベント専用のサイトのものか：申込ページと同じサイト、またはサイト名（例 techgala）がタイトルに入っている
create or replace function public.event_image_is_event_site(p_img text, p_apply_url text, p_title text)
returns boolean language sql immutable as $$
  select coalesce(
    substring(p_img from '^https?://(?:www\.)?([^/:]+)') = substring(p_apply_url from '^https?://(?:www\.)?([^/:]+)'), false)
    or coalesce((
      length(regexp_replace(lower(split_part(substring(p_img from '^https?://(?:www\.)?([^/:]+)'), '.', 1)), '[^a-z0-9]', '', 'g')) >= 4
      and position(
        regexp_replace(lower(split_part(substring(p_img from '^https?://(?:www\.)?([^/:]+)'), '.', 1)), '[^a-z0-9]', '', 'g')
        in regexp_replace(lower(coalesce(p_title, '')), '[^a-z0-9]', '', 'g')) > 0
    ), false)
$$;

create or replace function public.refresh_event_images()
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into event_image_blocklist (image_url)
    select image_url from event_imports
    where image_url is not null
    group by image_url
    having count(distinct coalesce((starts_at at time zone 'Asia/Tokyo')::date::text, title)) >= 2
  on conflict do nothing;

  -- 1件だけでも、ファイル名がサイト共通の画像らしく（og_image.jpg、ogp.png、default.png など）、
  -- イベント専用のサイトでもない画像なら、会場・団体のサイトの画像とみなす。
  -- イベント専用のサイト＝申込ページと同じサイト、またはサイト名がタイトルに入っている（TechGALA と techgala.jp など）。
  -- 画像は、外した後でも分かるように、Muse が送ってきた元の値（payload）も見る。
  insert into event_image_blocklist (image_url, reason)
    select distinct img, 'site_default' from (
      select coalesce(image_url, payload->>'image_url') as img, apply_url, title from event_imports
    ) s
    where img ~* '/(og[_-]?image|ogp|og|share|default|common|no[_-]?image)([_-][a-z0-9]+)?\.(jpe?g|png|webp|gif)(\?|$)'
      and not public.event_image_is_event_site(img, apply_url, title)
  on conflict do nothing;
  -- 前の決まりで外してしまった、イベント専用サイトの画像を戻す
  delete from event_image_blocklist b
    where b.reason = 'site_default'
      and exists (select 1 from event_imports i
        where coalesce(i.image_url, i.payload->>'image_url') = b.image_url
          and public.event_image_is_event_site(b.image_url, i.apply_url, i.title));
  update event_imports set image_url = payload->>'image_url'
    where image_url is null and payload->>'image_url' ~* '^https://'
      and payload->>'image_url' !~* '^https://([^/]*\.)?(fbcdn\.net|facebook\.com|fb\.com|instagram\.com|cdninstagram\.com)/'
      and payload->>'image_url' not in (select image_url from event_image_blocklist);

  -- 公開済みイベントのうち、下書きから来た共通画像だけを外す（管理画面で手で入れた別の画像はそのまま）
  update events e set image_url = null
    where e.image_url in (select image_url from event_image_blocklist)
      and exists (select 1 from event_imports i where i.event_id = e.id and i.image_url = e.image_url);
  update event_imports set image_url = null where image_url in (select image_url from event_image_blocklist);

  -- 公開済みのイベントに画像が無く、後から下書きの方に画像が取れたら、イベントにも付ける（手で入れた画像は上書きしない）
  update events e set image_url = i.image_url
    from event_imports i
    where i.event_id = e.id and i.status = 'approved' and e.image_url is null and i.image_url ~* '^https://';
end $$;
revoke all on function public.refresh_event_images() from public, anon, authenticated;
grant execute on function public.refresh_event_images() to service_role;

-- いまのデータにも、この場で一度反映しておく（何度流しても同じ結果）
select public.refresh_event_images();
revoke all on function public.import_upsert_events(jsonb) from public, anon, authenticated;
grant execute on function public.import_upsert_events(jsonb) to service_role;

-- 管理画面：下書きの一覧（p_status が null なら全部）
create or replace function public.admin_list_event_imports(p_status text)
returns setof public.event_imports language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  return query select * from event_imports
    where p_status is null or status = p_status or (p_status = 'changed' and changed_at is not null)
    order by starts_at desc nulls last, posted_at desc nulls last;
end $$;

-- 管理画面：承認（イベントとして保存した後に、そのIDを結びつける）・見送り・下書きに戻す
create or replace function public.admin_set_event_import(p_source_post_id text, p_status text, p_event_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  if p_status not in ('pending', 'approved', 'skipped') then raise exception 'bad status'; end if;
  update event_imports set status = p_status, changed_at = null,
    event_id = case when p_status = 'approved' then coalesce(p_event_id, event_id) else event_id end
  where source_post_id = p_source_post_id;
end $$;

-- 管理画面：まとめて公開。p_groups は [{id: 公開する下書き, dups: [同じ内容の下書き, ...]}, ...]。
-- 公開した下書きは approved、同じ内容の下書きは同じイベントに結びつけて skipped にする。
-- p_with_excerpt が false なら、説明には参加費と申込締切だけを載せる（投稿の本文はグループ内の情報なので）。
create or replace function public.admin_publish_imports(p_groups jsonb, p_with_excerpt boolean)
returns int language plpgsql security definer set search_path = public as $$
declare
  g jsonb;
  r event_imports;
  v uuid;
  n int := 0;
  descr text;
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  for g in select * from jsonb_array_elements(coalesce(p_groups, '[]'::jsonb)) loop
    select * into r from event_imports
      where source_post_id = g->>'id' and status = 'pending' and starts_at is not null;
    if not found then continue; end if;
    if p_with_excerpt then
      descr := nullif(trim(regexp_replace(coalesce(r.description, ''), '^※日時は本文から推定しました。確かめてください。\n?', '')), '');
    else
      descr := nullif(concat_ws(E'\n',
        case when r.fee is not null then '参加費：' || r.fee end,
        case when r.application_deadline is not null then '申込締切：' || r.application_deadline end), '');
    end if;
    insert into events (title, starts_at, ends_at, location, description, apply_url, info_url, tags, is_published, image_url)
    values (r.title, r.starts_at, r.ends_at, r.location, descr,
      case when r.apply_url ~* '^https?://' then r.apply_url end,
      case when r.info_url ~* '^https?://' then r.info_url end,
      '{}', true,
      case when r.image_url ~* '^https://' then r.image_url end)
    returning id into v;
    update event_imports set status = 'approved', event_id = v, changed_at = null where source_post_id = r.source_post_id;
    update event_imports set status = 'skipped', event_id = v, changed_at = null
      where status = 'pending' and source_post_id in (select jsonb_array_elements_text(coalesce(g->'dups', '[]'::jsonb)));
    n := n + 1;
  end loop;
  return n;
end $$;

-- 管理画面：まとめて見送る（同じ内容の公開済みイベントがあれば、そのIDに結びつける）
create or replace function public.admin_skip_imports(p_ids text[], p_event_id uuid)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_admin() then raise exception 'not admin' using errcode = '42501'; end if;
  update event_imports set status = 'skipped', changed_at = null, event_id = coalesce(p_event_id, event_id)
    where source_post_id = any(p_ids) and status = 'pending';
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.admin_list_event_imports(text), public.admin_set_event_import(text, text, uuid),
  public.admin_publish_imports(jsonb, boolean), public.admin_skip_imports(text[], uuid) from public, anon;
grant execute on function public.admin_list_event_imports(text), public.admin_set_event_import(text, text, uuid),
  public.admin_publish_imports(jsonb, boolean), public.admin_skip_imports(text[], uuid) to authenticated;
