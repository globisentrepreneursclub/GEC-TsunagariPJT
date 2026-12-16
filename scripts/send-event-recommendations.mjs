// 関心テーマ・フェーズに合う「これから開催」のイベントを、受け取ると決めた人にメールで知らせる。
// 既定はドライラン（何も送らない）。ログは公開されるので、メールアドレス・氏名・イベント名は出力しない。
import '../docs/lib/match.js';

const { reasons } = globalThis.GecMatch;

export function pickEvents(user, events, sent, max = 5) {
  return events
    .filter(e => (!e.members_only || user.is_member) && !sent.has(`${user.user_id}:${e.id}`))
    .map(e => ({ e, why: reasons(e, user) }))
    .filter(x => x.why.length)
    .sort((a, b) => b.why.length - a.why.length || new Date(a.e.starts_at) - new Date(b.e.starts_at))
    .slice(0, max);
}

export function buildMail({ nickname, picks, siteUrl }) {
  const when = d => new Date(d).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
  return {
    subject: '【GEC】あなたの関心に合うイベントのお知らせ',
    text: [
      `${nickname ? nickname + 'さん' : 'メンバーの皆さま'}、こんにちは。`,
      '登録されている関心テーマ・フェーズに合いそうなイベントをお知らせします。',
      '',
      ...picks.flatMap(({ e, why }) => [
        `■ ${e.title}`, `日時：${when(e.starts_at)}`,
        ...(e.location ? [`場所：${e.location}`] : []),
        `合う理由：${why.join('・')}`,
        ...(e.apply_url ? [`申込：${e.apply_url}`] : []),
        ...(e.members_only ? ['（会員限定のイベントです）'] : []),
        '',
      ]),
      `▼ イベント一覧`, siteUrl, '',
      '※ このメールを止めるには、ポータルで自分のプロフィールを開き、「おすすめメールを受け取る」のチェックを外してください。',
      '', 'GEC 運営',
    ].join('\n'),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function run({ env, fetchImpl = fetch, log = console.log }) {
  if (!env.SUPABASE_ACCESS_TOKEN) { log('SUPABASE_ACCESS_TOKEN が未設定のためスキップします。'); return { sent: 0 }; }
  const ref = env.PROJECT_REF || 'rxfywgedrrtukdhdguxu';
  const siteUrl = env.SITE_URL || 'https://globisentrepreneursclub.github.io/GEC-TsunagariPJT/index.html';
  const dryRun = env.DRY_RUN !== 'false';
  const query = async sql => {
    const res = await fetchImpl(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: sql }),
    });
    if (!res.ok) throw new Error(`database query failed: HTTP ${res.status}`);
    return res.json();
  };

  const users = await query(`select u.id as user_id, u.email, d.nickname, d.stage, d.interests,
      exists (select 1 from public.gec_members m where m.user_id = u.id) as is_member
    from auth.users u
    join public.user_progress up on up.user_id = u.id and up.event_mail_opt_in
    join lateral (select nickname, stage, interests from public.diagnosis_results x where x.user_id = u.id order by created_at desc limit 1) d on true
    where u.email is not null
      and (exists (select 1 from public.gec_members g where g.user_id = u.id)
        or exists (select 1 from public.admin_users a where lower(a.email) = lower(u.email)))`);
  const events = await query(`select id, title, starts_at, location, description, apply_url, tags, members_only
    from public.events where is_published and starts_at > now()`);
  const sent = new Set((await query('select user_id, event_id from public.event_mail_log')).map(r => `${r.user_id}:${r.event_id}`));

  const jobs = users.map(u => ({ u, picks: pickEvents(u, events, sent) })).filter(j => j.picks.length).slice(0, 50);
  log(`受け取る人 ${users.length}人 / 今回送る人 ${jobs.length}人 / ${dryRun ? 'ドライラン（送信しません）' : '実送信'}`);
  if (dryRun) return { dryRun: true, wouldSend: jobs.length, sent: 0 };
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) throw new Error('実送信には RESEND_API_KEY と MAIL_FROM が必要です。');

  let count = 0;
  for (const { u, picks } of jobs) {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM, to: [u.email], ...buildMail({ nickname: u.nickname, picks, siteUrl }) }),
    });
    if (!res.ok) { log(`送信失敗 HTTP ${res.status}`); continue; }
    const ids = [u.user_id, ...picks.map(p => p.e.id)];
    if (!ids.every(id => UUID.test(id))) throw new Error('unexpected id');
    // 記録に失敗したら次回また送ってしまうので、例外でここで止まる
    await query(`insert into public.event_mail_log (user_id, event_id) values ${picks.map(p => `('${u.user_id}', '${p.e.id}')`).join(',')} on conflict do nothing`);
    count++;
  }
  log(`送信 ${count}人`);
  return { dryRun: false, sent: count };
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('/send-event-recommendations.mjs')) {
  run({ env: process.env }).catch(e => { console.error(e.message); process.exit(1); });
}
