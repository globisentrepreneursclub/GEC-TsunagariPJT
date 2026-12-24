-- 起業家クエストの経験値（XP）。何度流しても壊れない。
-- 守り：受け取るのは「行動の種類・回数・日付・案件の目印」だけ。文章や名前や金額を入れる欄そのものが無い。
--   kind: repeat=何度でも（1日の上限あり・その日の合計を送る）／once=一度だけ（★）／case=同じ案件では一度（◇）

create table if not exists public.xp_actions (
  code text primary key,
  category text not null check (category in ('sales','event','pitch','funding','product','org')),
  label text not null,
  xp integer not null check (xp > 0),
  kind text not null check (kind in ('repeat','once','case')),
  daily_cap integer,
  sort integer not null
);
alter table public.xp_actions enable row level security;
revoke all on public.xp_actions from anon, authenticated;
grant select on public.xp_actions to anon, authenticated;
drop policy if exists xp_actions_read on public.xp_actions;
create policy xp_actions_read on public.xp_actions for select to anon, authenticated using (true);

insert into public.xp_actions (code, category, label, xp, kind, daily_cap, sort) values
 ('sales_call','sales','営業電話をかける',3,'repeat',5,101),
 ('sales_mail','sales','相手に合わせた営業メールを送る',3,'repeat',5,102),
 ('sales_talk','sales','担当者と話せた',5,'repeat',10,103),
 ('customer_hearing','sales','顧客ヒアリング',10,'repeat',10,104),
 ('meeting','sales','商談を実施',15,'repeat',10,105),
 ('proposal','sales','正式な見積・提案を出す',10,'repeat',10,106),
 ('lost_reason','sales','失注理由を聞いて次の提案に反映',25,'case',null,107),
 ('revive_deal','sales','「検討します」で止まった案件を再始動',30,'case',null,108),
 ('paid_trial','sales','有償トライアルを受注',70,'case',null,109),
 ('contract_signed','sales','顧客の社内稟議を通して本契約',120,'case',null,110),
 ('first_paid','sales','初めてお金を払ってもらう',180,'once',null,111),
 ('second_customer','sales','別のお客さんから2件目の受注',100,'once',null,112),
 ('first_repeat','sales','初のリピート購入・契約更新',120,'once',null,113),
 ('revenue_100k','sales','月商10万円に到達',100,'once',null,114),
 ('revenue_1m','sales','月商100万円に到達',300,'once',null,115),
 ('revenue_10m','sales','月商1,000万円に到達',800,'once',null,116),
 ('booth','event','展示会にブースを出す',60,'repeat',10,201),
 ('popup','event','ポップアップやイベントに出店',50,'repeat',10,202),
 ('host_event','event','自分でイベントを主催',80,'repeat',10,203),
 ('sold_on_site','event','会場で「欲しい」と言われたものを実際に売る',35,'case',null,204),
 ('card_to_meeting','event','名刺交換から後日の商談につなげる',20,'case',null,205),
 ('pilot_start','event','モールや法人と実証を始める',90,'case',null,206),
 ('to_standing','event','単発の出店・実証を常設や定期契約に変える',240,'case',null,207),
 ('first_overseas','event','初の海外現地売上',250,'once',null,208),
 ('pitch_peer','pitch','GECなど仲間内でピッチ',20,'repeat',10,301),
 ('pitch_public','pitch','公開の場（TiB・日本ベンチャーキャピタル協会など）でピッチ',50,'repeat',10,302),
 ('contest_apply','pitch','ビジコンに応募',10,'case',null,303),
 ('contest_stage','pitch','選考を通ってビジコンで登壇',80,'case',null,304),
 ('contest_win','pitch','ビジコンで優勝',300,'case',null,305),
 ('big_stage','pitch','IVS・ICC級の大型大会で登壇',180,'case',null,306),
 ('big_win','pitch','IVS・ICC級の大型大会で優勝',700,'case',null,307),
 ('prize_paid','pitch','賞金が実際に入金された',100,'case',null,308),
 ('angel_meeting','funding','エンジェル面談',15,'repeat',10,401),
 ('vc_meeting','funding','VC面談',20,'repeat',10,402),
 ('angel_feedback','funding','刺さった指摘を言語化',30,'case',null,403),
 ('pivot_after_feedback','funding','指摘をもとに仮説やピッチを変え、次の相手で試す',60,'case',null,404),
 ('angel_interest','funding','別のエンジェルに惚れ込まれ、投資検討や具体的な紹介に進む',80,'case',null,405),
 ('vc_partner','funding','VCのパートナー面談に進む',60,'case',null,406),
 ('term_sheet','funding','タームシートを受け取る',120,'case',null,407),
 ('angel_funded','funding','初のエンジェル投資が着金',350,'once',null,408),
 ('vc_funded','funding','初のVC投資が着金',600,'once',null,409),
 ('series_a','funding','シリーズAがクローズして着金',1800,'once',null,410),
 ('series_b','funding','シリーズBがクローズして着金',2800,'once',null,411),
 ('bank_loan','funding','銀行・公庫から初めて事業融資が実行される',300,'once',null,412),
 ('prototype_test','product','試作品を顧客に触ってもらう',20,'repeat',10,501),
 ('improvement_delivered','product','顧客の声を受けて改善版を届ける',30,'repeat',10,502),
 ('incident_recovered','product','本番障害を復旧して再発防止までやる',40,'repeat',10,503),
 ('mvp_release','product','MVPを公開',100,'once',null,504),
 ('self_serve_purchase','product','創業者が説明しなくてもお客さんが購入できた',150,'once',null,505),
 ('price_up','product','売れていても赤字の商品を値上げし、粗利を改善',100,'case',null,506),
 ('discontinue_old','product','今までのサービス・商品を捨てる決断をし、顧客への案内と移行を終える',100,'case',null,507),
 ('relaunch','product','新しく作り直したサービスを出す',150,'case',null,508),
 ('relaunch_first_paid','product','その新サービスに初めてお金を払う顧客がつく',200,'case',null,509),
 ('store_closed','product','店舗を解約し、原状回復・引き渡しまで終える',100,'case',null,510),
 ('post_exit_sales','product','撤退後に別の販路で売上を作る',180,'case',null,511),
 ('interview','org','採用面談',10,'repeat',10,601),
 ('onboarding','org','役割と期待する成果をすり合わせてオンボーディング完了',25,'repeat',10,602),
 ('first_parttime','org','初めてバイトを雇う',60,'once',null,603),
 ('first_intern','org','初めてインターンを迎える',70,'once',null,604),
 ('first_contractor','org','初めて業務委託を迎える',75,'once',null,605),
 ('first_fulltime','org','初めて正社員を迎える',180,'once',null,606),
 ('exec_joined','org','役員を迎える',250,'once',null,607),
 ('member_swap','org','メンバーを入れ替え、引き継ぎまで終える',80,'case',null,608),
 ('stock_option','org','ストックオプションの付与手続きが完了',150,'case',null,609),
 ('team_runs_alone','org','自分がいなくてもチームだけで納品・イベント運営ができた',180,'once',null,610),
 ('self_funded_3m','org','売上で事業の支出を賄える月が3か月続いた',600,'once',null,611),
 ('cashflow_fix','org','資金繰り表でショートする日を見つけ、入金前倒しや固定費見直しで回避',150,'case',null,612),
 ('late_payment_solved','org','大きな入金遅延を解消',80,'case',null,613)
on conflict (code) do update set category = excluded.category, label = excluded.label, xp = excluded.xp,
  kind = excluded.kind, daily_cap = excluded.daily_cap, sort = excluded.sort;

-- 記録。画面や API からは、下の関数を通してしか読み書きできない
create table if not exists public.xp_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null references public.xp_actions(code),
  qty integer not null default 1,
  xp integer not null,
  occurred_on date not null,
  unique_key text,          -- once は '-'、case は案件の目印。repeat は null
  source text not null default 'manual',
  created_at timestamptz not null default now()
);
alter table public.xp_log enable row level security;
revoke all on public.xp_log from anon, authenticated;
create unique index if not exists xp_log_repeat_uq on public.xp_log (user_id, action, occurred_on) where unique_key is null;
create unique index if not exists xp_log_once_uq on public.xp_log (user_id, action, unique_key) where unique_key is not null;
create index if not exists xp_log_user_idx on public.xp_log (user_id);

-- 自分のAIをつなぐための合言葉。保存するのは、元に戻せない形（ハッシュ）だけ
create table if not exists public.xp_tokens (
  user_id uuid primary key references auth.users(id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
alter table public.xp_tokens enable row level security;
revoke all on public.xp_tokens from anon, authenticated;

-- 取り込みの本体。受け取る項目は action / count / date / case だけ。ほかの項目や知らない行動は、全体を断る。
create or replace function public.xp_apply(p_user uuid, p_events jsonb, p_source text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e jsonb; k text; a record; cnt integer; d date; ck text; n integer := 0;
        today date := (now() at time zone 'Asia/Tokyo')::date; fresh integer;
begin
  if jsonb_typeof(p_events) is distinct from 'array' or jsonb_array_length(p_events) > 50 then raise exception 'bad request' using errcode = '22023'; end if;
  select count(*) into fresh from xp_log where user_id = p_user and unique_key is not null and created_at > now() - interval '1 day';
  for e in select * from jsonb_array_elements(p_events) loop
    if jsonb_typeof(e) is distinct from 'object' then raise exception 'bad request' using errcode = '22023'; end if;
    for k in select jsonb_object_keys(e) loop
      if k not in ('action','count','date','case') then raise exception 'bad request' using errcode = '22023'; end if;
    end loop;
    select * into a from xp_actions where code = e->>'action';
    if not found then raise exception 'bad request' using errcode = '22023'; end if;
    if e ? 'date' then
      if e->>'date' !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'bad request' using errcode = '22023'; end if;
      d := (e->>'date')::date;
    else d := today; end if;
    if d > today or d < today - 14 then raise exception 'bad request' using errcode = '22023'; end if;
    if a.kind = 'repeat' then
      if e ? 'case' then raise exception 'bad request' using errcode = '22023'; end if;
      if e ? 'count' then
        if e->>'count' !~ '^\d{1,3}$' then raise exception 'bad request' using errcode = '22023'; end if;
        cnt := (e->>'count')::integer;
      else cnt := 1; end if;
      if cnt < 1 then raise exception 'bad request' using errcode = '22023'; end if;
      cnt := least(cnt, coalesce(a.daily_cap, 10));
      -- その日の合計として置き換える（同じ内容を送り直しても増えない）
      insert into xp_log (user_id, action, qty, xp, occurred_on, source) values (p_user, a.code, cnt, cnt * a.xp, d, p_source)
        on conflict (user_id, action, occurred_on) where unique_key is null
        do update set qty = excluded.qty, xp = excluded.xp, source = excluded.source;
    else
      if e ? 'count' then raise exception 'bad request' using errcode = '22023'; end if;
      if a.kind = 'case' then
        ck := e->>'case';
        if ck is null or ck !~ '^[a-z0-9_-]{1,24}$' then raise exception 'bad request' using errcode = '22023'; end if;
      else
        if e ? 'case' then raise exception 'bad request' using errcode = '22023'; end if;
        ck := '-';
      end if;
      if fresh >= 60 then raise exception 'too many' using errcode = '22023'; end if;
      insert into xp_log (user_id, action, qty, xp, occurred_on, unique_key, source) values (p_user, a.code, 1, a.xp, d, ck, p_source)
        on conflict (user_id, action, unique_key) where unique_key is not null do nothing;
      if found then fresh := fresh + 1; end if;
    end if;
    n := n + 1;
  end loop;
  return jsonb_build_object('accepted', n, 'total_xp', (select coalesce(sum(xp), 0) from xp_log where user_id = p_user));
exception when others then
  -- 何が悪かったかは、中身を返さない（送った内容を跳ね返さないため）
  raise exception 'rejected' using errcode = '22023';
end $$;
revoke all on function public.xp_apply(uuid, jsonb, text) from public, anon, authenticated;

-- AI から（ログインなし・合言葉で本人確認）
create or replace function public.xp_ingest(p_token text, p_events jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  select user_id into u from xp_tokens where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'utf8')), 'hex');
  if u is null or not public.is_approved(u) then raise exception 'unauthorized' using errcode = '28000'; end if;
  update xp_tokens set last_used_at = now() where user_id = u;
  return public.xp_apply(u, p_events, 'api');
end $$;
revoke all on function public.xp_ingest(text, jsonb) from public;
grant execute on function public.xp_ingest(text, jsonb) to anon, authenticated;

-- 画面から（ログイン中の本人）
create or replace function public.log_my_xp(p_events jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_member() then raise exception 'unauthorized' using errcode = '28000'; end if;
  return public.xp_apply(auth.uid(), p_events, 'manual');
end $$;
revoke all on function public.log_my_xp(jsonb) from public, anon;
grant execute on function public.log_my_xp(jsonb) to authenticated;

-- 合言葉の発行（古いものは使えなくなる）。平文は、この一度しか返さない
create or replace function public.create_xp_token()
returns text language plpgsql security definer set search_path = public as $$
declare t text;
begin
  if auth.uid() is null or not public.is_member() then raise exception 'unauthorized' using errcode = '28000'; end if;
  t := 'gecxp_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  delete from xp_tokens where user_id = auth.uid();
  insert into xp_tokens (user_id, token_hash) values (auth.uid(), encode(sha256(convert_to(t, 'utf8')), 'hex'));
  return t;
end $$;
create or replace function public.revoke_xp_token()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'unauthorized' using errcode = '28000'; end if;
  delete from xp_tokens where user_id = auth.uid();
end $$;
create or replace function public.get_my_xp_token()
returns table(active boolean, created_at timestamptz, last_used_at timestamptz)
language sql stable security definer set search_path = public as $$
  select true, t.created_at, t.last_used_at from xp_tokens t where t.user_id = auth.uid()
$$;
revoke all on function public.create_xp_token() from public, anon;
revoke all on function public.revoke_xp_token() from public, anon;
revoke all on function public.get_my_xp_token() from public, anon;
grant execute on function public.create_xp_token() to authenticated;
grant execute on function public.revoke_xp_token() to authenticated;
grant execute on function public.get_my_xp_token() to authenticated;

-- 見る側：合計XPと、6分野の内訳。内訳は、一度きりの大きな成果が偏らないよう1つの行動あたり300XPまで
create or replace function public.get_public_xp(p_user_ids uuid[] default null)
returns table(user_id uuid, total_xp integer, recent_xp integer, by_category jsonb)
language sql stable security definer set search_path = public as $$
  with per_action as (
    select l.user_id, a.category, a.kind, l.action, sum(l.xp)::integer as xp,
           sum(l.xp) filter (where l.occurred_on > (now() at time zone 'Asia/Tokyo')::date - 30)::integer as recent
    from xp_log l join xp_actions a on a.code = l.action
    where (l.user_id = auth.uid() or (public.is_member() and public.is_approved(l.user_id)))
      and (p_user_ids is null or l.user_id = any(p_user_ids))
    group by l.user_id, a.category, a.kind, l.action
  ), per_cat as (
    select user_id, category, sum(case when kind = 'repeat' then xp else least(xp, 300) end)::integer as shown,
           sum(xp)::integer as xp, coalesce(sum(recent), 0)::integer as recent
    from per_action group by user_id, category
  )
  select user_id, sum(xp)::integer, sum(recent)::integer, jsonb_object_agg(category, shown) from per_cat group by user_id
$$;
grant execute on function public.get_public_xp(uuid[]) to anon, authenticated;

-- アカウント削除でも、経験値の記録とAIの合言葉は消える（どちらも user_id に紐づき、ユーザーを消すと一緒に消える）

-- ===== 経験値で決まる Lv =====
-- 表示する Lv は、「仲間の承認で上がった Lv」と「経験値で決まる Lv」の高いほう（今の Lv は下がらない）。
-- 必要な経験値は、この表を書き換えれば変えられる。
create table if not exists public.xp_levels (level integer primary key, min_xp integer not null);
alter table public.xp_levels enable row level security;
revoke all on public.xp_levels from anon, authenticated;
grant select on public.xp_levels to anon, authenticated;
drop policy if exists xp_levels_read on public.xp_levels;
create policy xp_levels_read on public.xp_levels for select to anon, authenticated using (true);
insert into public.xp_levels (level, min_xp) values
  (1,0),(2,50),(3,150),(4,300),(5,500),(6,800),(7,1200),(8,1800),(9,2600),(10,3600),(11,5000),(12,7000),(13,10000),(14,15000)
on conflict (level) do update set min_xp = excluded.min_xp;

create or replace function public.effective_level(p_user uuid)
returns integer language sql stable security definer set search_path = public as $$
  select greatest(
    coalesce((select up.level from user_progress up where up.user_id = p_user), 1),
    coalesce((select max(l.level) from xp_levels l where l.min_xp <= coalesce((select sum(x.xp) from xp_log x where x.user_id = p_user), 0)), 1))
$$;
revoke all on function public.effective_level(uuid) from public, anon, authenticated;

create or replace function public.get_my_level()
returns table(level integer, pending_claim_id uuid, pending_achievement_text text, pending_approvals_required integer, pending_approvals_count integer, pending_created_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare v_level integer; v_claim record;
begin
  if auth.uid() is null then return; end if;
  v_level := public.effective_level(auth.uid());
  select c.id, c.achievement_text, c.approvals_required, c.created_at into v_claim
    from level_claims c where c.user_id = auth.uid() and c.status = 'pending' limit 1;
  if v_claim.id is null then
    return query select v_level, null::uuid, null::text, null::integer, null::integer, null::timestamptz;
  else
    return query select v_level, v_claim.id, v_claim.achievement_text, v_claim.approvals_required,
      (select count(*)::integer from level_approvals a where a.claim_id = v_claim.id), v_claim.created_at;
  end if;
end $$;

create or replace function public.get_public_levels(p_user_ids uuid[] default null)
returns table(user_id uuid, level integer, last_active_at timestamptz)
language sql stable security definer set search_path = public as $$
  select u.uid, public.effective_level(u.uid), (select up.last_active_at from user_progress up where up.user_id = u.uid)
  from (select up.user_id as uid from user_progress up union select x.user_id from xp_log x) u
  where (public.is_member() or u.uid = auth.uid()) and (p_user_ids is null or u.uid = any(p_user_ids))
$$;

-- 申請は、いまの（経験値を含む）Lv から次の Lv へ
create or replace function public.submit_level_claim(p_achievement_text text)
returns void language plpgsql security definer set search_path = public as $$
declare v_level integer;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  if p_achievement_text is null or length(trim(p_achievement_text)) = 0 then raise exception 'achievement text required'; end if;
  if exists (select 1 from level_claims where user_id = auth.uid() and status = 'pending') then raise exception 'claim already pending'; end if;
  v_level := public.effective_level(auth.uid());
  insert into level_claims (user_id, from_level, to_level, achievement_text, approvals_required)
    values (auth.uid(), v_level, v_level + 1, trim(p_achievement_text), power(2, v_level - 1)::integer);
end $$;
