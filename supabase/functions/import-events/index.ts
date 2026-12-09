// Muse（Meta の個人向け AI エージェント）が Facebook グループの投稿から抜き出したイベントを、毎朝まとめて受け取る。
// 受け取ったものは event_imports（下書き）に入れるだけで、ポータルには出さない。運営が管理画面で確かめてから公開する。
// 呼び出しには Bearer トークン（Supabase の関数用シークレット IMPORT_EVENTS_TOKEN）が要る。Supabase のログインは要らない（--no-verify-jwt でデプロイ）。
import { createClient } from "npm:@supabase/supabase-js@2";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const MAX_BODY_CHARS = 3_000_000;
const MAX_ITEMS = 2000;
const MAX_ITEM_CHARS = 20_000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};
const httpUrl = (v: unknown): string | null => {
  const s = str(v, 2000);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
};
const firstUrl = (v: unknown): string | null => {
  const list = Array.isArray(v) ? v : [v];
  for (const x of list) {
    const u = httpUrl(x);
    if (u) return u;
  }
  return null;
};

// "2026-12-05" と "13:30"（"13:30〜" なども可）から日本時間の日時を作る。読めなければ null。
function tokyoTime(date: unknown, time: unknown): string | null {
  const d = str(date, 20);
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const m = /(\d{1,2}):(\d{2})/.exec(String(time ?? ""));
  const hh = m ? m[1].padStart(2, "0") : "00";
  const mm = m ? m[2] : "00";
  if (Number(hh) > 23 || Number(mm) > 59) return null;
  const iso = `${d}T${hh}:${mm}:00+09:00`;
  return isNaN(Date.parse(iso)) ? null : iso;
}

// Muse が event_date を空で送ってきたときの予備：タイトルや抜粋の「12/5」「12月5日 19:00」などから日時を拾う。
// 年が無ければ、投稿日（無ければ今日）から見て一番近い、30日以上は過去にならない年にする。
function dateFromText(text: string, base: Date): string | null {
  const t = text.replace(/[０-９：／]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const m = /(?:(20\d{2})\s*[\/年.-]\s*)?(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*日?/.exec(t);
  if (!m) return null;
  const month = Number(m[2]), day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const after = t.slice(m.index + m[0].length, m.index + m[0].length + 30);
  const tm = /(\d{1,2})\s*(?::|時)\s*(\d{2})?/.exec(after);
  const time = tm ? `${tm[1]}:${tm[2] ?? "00"}` : "";
  let year = m[1] ? Number(m[1]) : Number(new Intl.DateTimeFormat("en", { timeZone: "Asia/Tokyo", year: "numeric" }).format(base));
  const pad = (n: number) => String(n).padStart(2, "0");
  let iso = tokyoTime(`${year}-${pad(month)}-${pad(day)}`, time);
  if (!m[1] && iso && Date.parse(iso) < base.getTime() - 30 * 86400_000) {
    year += 1;
    iso = tokyoTime(`${year}-${pad(month)}-${pad(day)}`, time);
  }
  return iso;
}

// 1件を event_imports の行に整える。post_id が無いもの・開催報告は null（取り込まない）。
function toRow(item: Obj): Obj | "report" | null {
  const source = isObj(item.source) ? item.source : {};
  const postId = str(source.post_id, 200);
  if (!postId) return null;
  const postType = str(item.post_type, 20);
  if (postType === "開催報告") return "report";

  const postedAtRaw = str(source.posted_at, 40);
  const postedAtMs = postedAtRaw ? Date.parse(postedAtRaw) : NaN;

  const ev = isObj(item.event_date) ? item.event_date : {};
  let startsAt = tokyoTime(ev.date, ev.start_time);
  let endsAt = tokyoTime(ev.date, ev.end_time);
  if (!ev.end_time || (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt))) endsAt = null;
  let dateGuessed = false;
  if (!startsAt) {
    const base = isNaN(postedAtMs) ? new Date() : new Date(postedAtMs);
    startsAt = dateFromText([str(ev.raw, 200), str(item.title, 200), str(item.excerpt, 400)].filter(Boolean).join("\n"), base);
    endsAt = null;
    dateGuessed = !!startsAt;
  }

  const venue = str(item.venue, 200);
  const format = str(item.format, 40);
  const location = venue && format && !venue.includes(format) ? `${venue}（${format}）` : venue ?? format;

  const fee = str(item.fee, 100);
  const deadline = str(item.application_deadline, 100);
  const others = Array.isArray(item.all_dates_found) && item.all_dates_found.length > 1
    ? item.all_dates_found.map((x) => (isObj(x) ? str(x.raw, 60) ?? str(x.date, 20) : str(x, 60))).filter(Boolean).join("、")
    : "";
  const lines = [
    dateGuessed ? "※日時は本文から推定しました。確かめてください。" : "",
    fee ? `参加費：${fee}` : "",
    deadline ? `申込締切：${deadline}` : "",
    others ? `日程：${others}` : "",
  ].filter(Boolean);
  const excerpt = str(item.excerpt, 400) ?? "";
  const description = [lines.join("\n"), excerpt].filter(Boolean).join("\n\n") || null;

  const links = isObj(item.links) ? item.links : {};
  const postUrl = httpUrl(source.post_url);

  // 反応数・コメント数は毎日変わるので、変更の判定に使う payload からは外す。
  const { react_count: _r, comment_count: _c, ...stableSource } = source;
  const payload = { ...item, source: stableSource };

  return {
    source_post_id: postId,
    payload,
    title: str(item.title, 200) ?? "（タイトルなし）",
    starts_at: startsAt,
    ends_at: endsAt,
    location,
    description,
    apply_url: firstUrl(links.application),
    info_url: firstUrl(links.facebook_event) ?? postUrl,
    fee,
    application_deadline: deadline,
    is_external: item.is_external === true,
    post_type: postType,
    author_name: str(item.author_name, 100),
    post_url: postUrl,
    posted_at: isNaN(postedAtMs) ? null : new Date(postedAtMs).toISOString(),
    // 「その他」の投稿で日付がどこにも無いものは、イベントではない見込みが高いので、はじめから「見送り」に入れる（戻せる）。
    initial_status: postType === "その他" && !startsAt ? "skipped" : "pending",
  };
}

// 長さで中身が漏れないよう、両方を SHA-256 にしてから比べる。
async function sameToken(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const expected = Deno.env.get("IMPORT_EVENTS_TOKEN") ?? "";
  if (expected.length < 32) return json({ error: "受け口のトークンが設定されていません。" }, 503);
  const given = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!given || !(await sameToken(given, expected))) return json({ error: "unauthorized" }, 401);

  const body = await req.text();
  if (body.length > MAX_BODY_CHARS) return json({ error: "データが大きすぎます。" }, 413);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return json({ error: "JSON として読めませんでした。" }, 400);
  }
  const items = Array.isArray(parsed) ? parsed : isObj(parsed) && Array.isArray(parsed.events) ? parsed.events : null;
  if (!items) return json({ error: "イベントの配列を送ってください。" }, 400);
  if (items.length > MAX_ITEMS) return json({ error: `一度に送れるのは ${MAX_ITEMS} 件までです。` }, 413);

  const rows: Obj[] = [];
  const seen = new Set<string>();
  let invalid = 0, reports = 0;
  for (const item of items) {
    if (!isObj(item) || JSON.stringify(item).length > MAX_ITEM_CHARS) { invalid++; continue; }
    const row = toRow(item);
    if (row === "report") { reports++; continue; }
    if (!row || seen.has(row.source_post_id as string)) { invalid++; continue; }
    seen.add(row.source_post_id as string);
    rows.push(row);
  }

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data, error } = await sb.rpc("import_upsert_events", { p_rows: rows });
  if (error) {
    console.error(error);
    return json({ error: "保存に失敗しました。" }, 500);
  }
  return json({ received: items.length, skipped_reports: reports, invalid, ...data });
});
