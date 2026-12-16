// GECサイト共通: ヘッダー（メニュー開閉・ログイン状態）と小さなユーティリティ。
// 各ページの Supabase クライアントを受け取って使う（クライアントを二重に作らないため）。
function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function safeUrl(u){return /^https?:\/\//i.test(u||'')?u:''}
function safeImg(u){return /^(https?:\/\/|data:image\/)/i.test(u||'')?u:''}

const INTEREST_LABELS={education:'教育',local:'地域',tech:'テクノロジー',health:'医療・福祉',env:'環境',community:'コミュニティ',ent:'エンタメ',food:'食',work:'働き方',saas:'SaaS・ソフトウェア',d2c:'D2C・EC',fintech:'フィンテック',global:'海外展開',funding:'資金調達・投資',deeptech:'ディープテック',social:'ソーシャルビジネス',manufacturing:'ものづくり'};
const STAGE_LABELS={interested:'起業に興味',preparing:'起業準備',side:'副業・個人活動',founded:'起業済み',corporate:'新規事業'};

function relativeDays(iso){
  const d=Math.floor((Date.now()-new Date(iso).getTime())/86400000);
  return d<=0?'今日':d===1?'昨日':d<7?`${d}日前`:d<30?`${Math.floor(d/7)}週間前`:d<365?`${Math.floor(d/30)}か月前`:`${Math.floor(d/365)}年以上前`;
}

function initSiteHeader(){
  const btn=document.getElementById('menu-btn'), nav=document.getElementById('nav-sp');
  if(!btn||!nav)return;
  btn.addEventListener('click',()=>{
    const open=nav.classList.toggle('hidden')===false;
    btn.setAttribute('aria-expanded',String(open));
    btn.setAttribute('aria-label',open?'メニューを閉じる':'メニューを開く');
    document.getElementById('ico-open').classList.toggle('hidden',open);
    document.getElementById('ico-close').classList.toggle('hidden',!open);
  });
}

// ログイン済みなら「ログイン」をアバターに差し替える。session を返す。
async function applyLoginState(sb){
  let session=null;
  try{({data:{session}}=await sb.auth.getSession())}catch(_){}
  if(session){
    document.getElementById('head-login')?.classList.add('hidden');
    document.getElementById('head-avatar')?.classList.remove('hidden');
    const cta=document.getElementById('nav-sp-cta'); if(cta)cta.textContent='マイルーム';
  }
  return session;
}
function setHeaderInitial(name){const el=document.getElementById('head-avatar-initial');if(el&&name)el.textContent=name.slice(0,1)}

initSiteHeader();

// 管理者の承認を受けたアカウントか。イベントやメンバーは、承認されていないとデータベースが返さない。
async function isApproved(sb,session){
  if(!session)return false;
  try{const {data}=await sb.rpc('is_member');return data===true}catch(_){return false}
}
function gateHtml(session){
  return `<div class="empty" style="grid-column:1/-1">${session
    ?'管理者の承認後に見られるようになります。<br><a href="quest.html?openRoom=1">マイルームで情報を入力して、お待ちください</a>'
    :'承認されたメンバーだけが見られます。<br><a href="index.html">ポータルでログインしてください</a>'}</div>`;
}
