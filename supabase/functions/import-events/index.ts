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
// 投稿の見出しから、募集の決まり文句・日付・飾りを落としてイベント名らしくする（Muse が event_name を送らないとき用）
function cleanTitle(title: string): string {
  const t = title
    .replace(/【[^【】]*(募集|開催|締切|再告知|リマインド|限定|予告)[^【】]*】/g, " ")
    .replace(/^[^【】]*(募集|開催)[^【】]*】/, " ")
    .replace(/^\s*[0-9０-９]{1,2}[/／月][0-9０-９]{1,2}日?\s*([（(][月火水木金土日祝・]+[）)])?\s*(開催)?\s*[|｜:：]?/, "")
    .replace(/(参加者|参加)募集(中)?[！!]*/g, " ")
    .replace(/^[\s|｜:：・★☆■□◆◇●○▼▶【】\p{Extended_Pictographic}\uFE0F]+|[\s|｜:：・★☆■□◆◇●○▲◀【】\p{Extended_Pictographic}\uFE0F]+$/gu, "")
    .replace(/\s{2,}/g, " ");
  return t.length >= 4 ? t : title;
}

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
    title: str(item.event_name, 100) ?? cleanTitle(str(item.title, 200) ?? "（タイトルなし）"),
    starts_at: startsAt,
    ends_at: endsAt,
    location,
    description,
    // 以下2つは画像探し用で、データベースには入れない
    muse_image_url: museImage(item.image_url),
    og_pages: (Array.isArray(links.other) ? links.other : []).slice(0, 5).map((x) => httpUrl(x)).filter(Boolean),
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

// ===== サムネイル：申込ページ（Peatix など）の OGP 画像を取る =====
// Facebook（ログインが要る）と Google フォーム（どれも同じロゴ）は取らない。ポータル側で自動のサムネイルを出す。
const OG_SKIP_HOSTS = /(^|\.)(facebook\.com|fb\.me|fb\.com|instagram\.com|docs\.google\.com|forms\.gle|forms\.office\.com)$/i;
const OG_MAX_PER_RUN = 25;
const OG_MAX_BYTES = 400_000;

// 社内ネットワークなどに向いたURLは開かない（IPアドレス直書き・localhost 等を断る）
function publicHttpUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const h = u.hostname.toLowerCase();
    if (!h.includes(".") || h === "localhost" || /\.(local|internal|localhost)$/.test(h)) return null;
    if (/^[\d.]+$/.test(h) || h.includes(":") || h.startsWith("[")) return null;
    return u;
  } catch {
    return null;
  }
}

// 画像を探しに行くページ：申込URL → 詳細URL → 投稿にあったその他のリンク の順
function ogCandidate(row: Obj): string | null {
  const pages = [row.apply_url, row.info_url, ...((row.og_pages as unknown[]) ?? [])];
  for (const p of pages) {
    const u = typeof p === "string" ? publicHttpUrl(p) : null;
    if (u && !OG_SKIP_HOSTS.test(u.hostname)) return u.href;
  }
  return null;
}

// Muse が送ってきた画像URL。https で、誰でも開ける場所のものだけ使う（Facebook の画像は非公開グループのものなので使わない）。
const MUSE_IMG_SKIP_HOSTS = /(^|\.)(fbcdn\.net|facebook\.com|fb\.com|instagram\.com|cdninstagram\.com)$/i;
function museImage(v: unknown): string | null {
  const u = typeof v === "string" ? publicHttpUrl(v.trim()) : null;
  return u && u.protocol === "https:" && !MUSE_IMG_SKIP_HOSTS.test(u.hostname) && u.href.length <= 1000 ? u.href : null;
}

const decodeEntities = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

function findMetaImage(html: string): string | null {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = /(?:property|name)\s*=\s*["']?(og:image(?::secure_url)?|twitter:image(?::src)?)["'\s>]/i.exec(tag);
    if (!key) continue;
    const content = /content\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const v = content && (content[1] ?? content[2] ?? content[3]);
    if (v) return decodeEntities(v.trim());
  }
  return null;
}

async function fetchOgImage(pageUrl: string): Promise<string | null> {
  let url = publicHttpUrl(pageUrl);
  // リダイレクトは自分でたどり、行き先も毎回確かめる
  for (let hop = 0; url && hop < 4; hop++) {
    const res = await fetch(url.href, {
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; GECPortalBot/1.0)", Accept: "text/html" },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      await res.body?.cancel();
      url = loc ? publicHttpUrl(new URL(loc, url).href) : null;
      continue;
    }
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("html") || !res.body) {
      await res.body?.cancel();
      return null;
    }
    // 先頭だけ読む（OGP は <head> にある）
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size < OG_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (new TextDecoder().decode(value).includes("</head>")) break;
    }
    await reader.cancel();
    const html = new TextDecoder().decode(await new Blob(chunks).arrayBuffer());
    const found = findMetaImage(html);
    if (!found) return null;
    try {
      const img = new URL(found, url);
      // http の画像は https のポータルで警告になるので、https だけ使う
      return img.protocol === "https:" && img.href.length <= 1000 ? img.href : null;
    } catch {
      return null;
    }
  }
  return null;
}

// まだ取りに行っていない下書き（または申込URLが変わったもの）だけ、少しずつ並べて取りに行く
async function attachOgImages(sb: ReturnType<typeof createClient>, rows: Obj[]): Promise<number> {
  const ids = rows.map((r) => r.source_post_id as string);
  const known = new Map<string, { og_checked_at: string | null; apply_url: string | null; info_url: string | null }>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await sb.from("event_imports").select("source_post_id, og_checked_at, apply_url, info_url")
      .in("source_post_id", ids.slice(i, i + 200));
    for (const k of data ?? []) known.set(k.source_post_id, k);
  }
  let found = 0;
  // Muse が画像URLを付けてきたものは、取りに行かずにそれを使う（毎回上書きしてよい）
  for (const r of rows) {
    if (r.muse_image_url) { r.og_checked = true; r.image_url = r.muse_image_url; found++; }
  }
  const todo = rows.filter((r) => {
    if (r.muse_image_url) return false;
    const k = known.get(r.source_post_id as string);
    return !k || !k.og_checked_at || k.apply_url !== r.apply_url || k.info_url !== r.info_url;
  }).slice(0, OG_MAX_PER_RUN);
  for (let i = 0; i < todo.length; i += 5) {
    await Promise.all(todo.slice(i, i + 5).map(async (r) => {
      const page = ogCandidate(r);
      let img: string | null = null;
      if (page) {
        try { img = await fetchOgImage(page); } catch { img = null; }
      }
      r.og_checked = true;
      r.image_url = img;
      if (img) found++;
    }));
  }
  return found;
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
  let images = 0;
  try {
    images = await attachOgImages(sb, rows);
  } catch (e) {
    console.error("og images", e); // 画像が取れなくても取り込みは続ける
  }
  const { data, error } = await sb.rpc("import_upsert_events", { p_rows: rows });
  if (error) {
    console.error(error);
    return json({ error: "保存に失敗しました。" }, 500);
  }
  return json({ received: items.length, skipped_reports: reports, invalid, images_found: images, ...data });
});
