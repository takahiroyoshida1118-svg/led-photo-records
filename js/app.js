// 照明写真記録 — 画面と操作
import * as db from './db.js';
import { readLocationFile, UserError } from './importer.js';
import { processPhoto } from './image.js';
import { PHASE_LABELS, buildExportEntries, buildIndexCsv, exportZipName, formatDateTime } from './export.js';
import { createZip } from './zip.js';

const APP_VERSION = '1.0.0';
const SAMPLE_URL = 'sample/sample_locations.csv';
const DEFAULT_SETTINGS = { phase: 'before', stamp: true, onlyTodo: false, lastExportAt: null };

const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const newId = () =>
  (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

const state = {
  locations: [], // 並び順どおり
  photos: [], // 軽い情報のみ
  settings: { ...DEFAULT_SETTINGS },
  route: { view: 'home', floor: null, locationId: null, depth: 0 },
  pending: null, // 撮影直後・保存前の写真
  viewer: null, // { ids, index, url }
  exportResult: null, // { blob, name, url, count }
};
let viewUrls = []; // 画面で使っているサムネイルの一時URL（画面が変わったら解放）

const main = $('#main');
const bottombar = $('#bottombar');
const cameraInput = $('#camera-input');
const listInput = $('#list-input');

// ---------- 集計 ----------
const phaseLabel = (p = state.settings.phase) => PHASE_LABELS[p];
const otherPhase = (p = state.settings.phase) => (p === 'before' ? 'after' : 'before');

function floorList() {
  const out = [];
  for (const l of state.locations) if (!out.includes(l.floor)) out.push(l.floor);
  return out;
}
const locationsOf = (floor) => state.locations.filter((l) => l.floor === floor);
const findLocation = (id) => state.locations.find((l) => l.id === id) || null;

function countMap() {
  const m = new Map();
  for (const p of state.photos) {
    const k = p.locationId + '|' + p.phase;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
}
const countOf = (m, locId, phase = state.settings.phase) => m.get(locId + '|' + phase) || 0;

function progress(locs, m, phase = state.settings.phase) {
  const total = locs.length;
  const done = locs.filter((l) => countOf(m, l.id, phase) > 0).length;
  return { done, total, pct: total ? Math.floor((done / total) * 100) : 0 };
}

function photosOf(locId, phase = state.settings.phase) {
  return state.photos.filter((p) => p.locationId === locId && p.phase === phase).sort((a, b) => a.takenAt - b.takenAt);
}

// ---------- 小さな表示部品 ----------
let toastTimer = 0;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
function busy(msg) {
  $('#busy-text').textContent = msg;
  $('#busy').hidden = false;
}
function unbusy() {
  $('#busy').hidden = true;
}
const bar = (pct) => `<span class="bar" aria-hidden="true"><span style="width:${pct}%"></span></span>`;
const fmtMB = (bytes) => (!bytes ? '0 MB' : bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' GB' : Math.max(0.1, bytes / 1e6).toFixed(1) + ' MB');

async function saveSettings() {
  try {
    await db.saveSettings(state.settings);
  } catch {
    /* 設定が保存できなくても撮影は続けられる */
  }
}

// ---------- 画面の切り替え（ブラウザの「戻る」にも対応） ----------
function go(view, params = {}, { replace = false } = {}) {
  const depth = replace ? state.route.depth : state.route.depth + 1;
  const route = { view, floor: params.floor ?? null, locationId: params.locationId ?? null, depth };
  if (replace) history.replaceState(route, '');
  else history.pushState(route, '');
  state.route = route;
  render();
  window.scrollTo(0, 0);
}

/** 一つ上の画面へ（アプリ内の履歴があれば「戻る」、無ければ置き換え） */
function goUp() {
  const r = state.route;
  if (r.depth > 0) return history.back();
  if (r.view === 'location') go('floor', { floor: r.floor }, { replace: true });
  else go('home', {}, { replace: true });
}

window.addEventListener('popstate', (e) => {
  hideOverlays();
  const r = e.state && e.state.view ? e.state : { view: 'home', depth: 0 };
  state.route = { ...r, overlay: undefined };
  render();
});

function openOverlay(id) {
  history.pushState({ ...state.route, overlay: id }, '');
  $('#' + id).hidden = false;
}
function closeOverlay() {
  if (history.state && history.state.overlay) history.back();
  else hideOverlays();
}
function hideOverlays() {
  for (const id of ['preview', 'viewer']) $('#' + id).hidden = true;
  $('#viewer-body').classList.remove('zoomed');
  if (state.pending) {
    URL.revokeObjectURL(state.pending.url);
    state.pending = null;
  }
  if (state.viewer) {
    if (state.viewer.url) URL.revokeObjectURL(state.viewer.url);
    state.viewer = null;
  }
}

// ---------- 描画 ----------
function render() {
  viewUrls.forEach((u) => URL.revokeObjectURL(u));
  viewUrls = [];
  document.body.dataset.phase = state.settings.phase;
  for (const b of document.querySelectorAll('[data-action="phase"]')) {
    b.setAttribute('aria-pressed', String(b.dataset.phase === state.settings.phase));
  }
  let { view } = state.route;
  if (view === 'location' && !findLocation(state.route.locationId)) view = 'home';
  if (view === 'floor' && !floorList().includes(state.route.floor)) view = 'home';
  ({ home: renderHome, floor: renderFloor, location: renderLocation, export: renderExport, settings: renderSettings })[view]();
}

function setWhere(text, empty = false) {
  const el = $('#where-text');
  el.textContent = text;
  el.classList.toggle('is-empty', empty);
}

function renderHome() {
  setWhere('階を選んでください', true);
  if (!state.locations.length) {
    main.innerHTML = `
      <section class="card stack">
        <h1>はじめに</h1>
        <p>教室・エリアのリスト（CSV または Excel）を読み込んでください。</p>
        <button type="button" class="btn btn-primary btn-lg" data-action="import-list">📄 場所リストを読み込む</button>
        <button type="button" class="btn btn-lg" data-action="load-sample">サンプルのリストで試す</button>
        <p class="hint">列は「階」「教室・エリア名」「備考（任意）」です。並び順はファイルの順番どおりになります。</p>
      </section>`;
    bottombar.innerHTML = `<button type="button" class="btn" data-action="go-settings">⚙️ 設定</button>`;
    return;
  }
  const m = countMap();
  const all = progress(state.locations, m);
  const floors = floorList();
  const lastExport = state.settings.lastExportAt
    ? `最後の書き出し：${formatDateTime(state.settings.lastExportAt, false)}`
    : state.photos.length ? 'まだ書き出していません（こまめな書き出しがおすすめです）' : '';
  main.innerHTML = `
    <section class="card">
      <div class="progress-head">
        <span>全体の進み具合 <span class="phase-chip">${phaseLabel()}</span></span>
        <span class="big-pct">${all.pct}%</span>
      </div>
      ${bar(all.pct)}
      <p class="muted">${all.done} / ${all.total} か所 撮影済み・写真 ${state.photos.length} 枚</p>
      ${lastExport ? `<p class="hint">${esc(lastExport)}</p>` : ''}
    </section>
    <h2>階を選ぶ</h2>
    <ul class="plain">
      ${floors
        .map((f) => {
          const p = progress(locationsOf(f), m);
          return `<li><button type="button" class="floor-item ${p.done === p.total ? 'is-done' : ''}" data-action="open-floor" data-floor="${esc(f)}">
            <span class="floor-name">${p.done === p.total ? '✓ ' : ''}${esc(f)}</span>
            <span class="floor-meta">${p.done}/${p.total}か所 <b>${p.pct}%</b></span>
            ${bar(p.pct)}
          </button></li>`;
        })
        .join('')}
    </ul>`;
  bottombar.innerHTML = `
    <button type="button" class="btn" data-action="go-export">📦 書き出し</button>
    <button type="button" class="btn" data-action="go-settings">⚙️ 設定</button>`;
}

function renderFloor() {
  const floor = state.route.floor;
  setWhere(`${floor} › （教室を選択）`);
  const m = countMap();
  const locs = locationsOf(floor);
  const p = progress(locs, m);
  const shown = state.settings.onlyTodo ? locs.filter((l) => countOf(m, l.id) === 0) : locs;
  const other = otherPhase();
  main.innerHTML = `
    <section class="card">
      <div class="progress-head">
        <span><b>${esc(floor)}</b> の進み具合 <span class="phase-chip">${phaseLabel()}</span></span>
        <span class="big-pct">${p.pct}%</span>
      </div>
      ${bar(p.pct)}
      <p class="muted">${p.done} / ${p.total} か所 撮影済み</p>
    </section>
    ${state.settings.onlyTodo ? '<h2>未撮影の場所だけ表示中</h2>' : '<h2>教室・エリアを選ぶ</h2>'}
    ${
      shown.length
        ? `<ul class="plain">${shown
            .map((l) => {
              const n = countOf(m, l.id);
              const o = countOf(m, l.id, other);
              return `<li><button type="button" class="loc-item ${n ? 'is-done' : ''}" data-action="open-loc" data-id="${esc(l.id)}">
                <span class="loc-status" aria-hidden="true">${n ? '✓' : ''}</span>
                <span><span class="loc-title">${esc(l.name)}</span>${l.note ? `<span class="loc-note">${esc(l.note)}</span>` : ''}</span>
                <span class="loc-count"><span class="visually-hidden">${n ? '撮影済み' : '未撮影'}</span><b>${n}</b>枚<small>${phaseLabel(other)} ${o}枚</small></span>
              </button></li>`;
            })
            .join('')}</ul>`
        : `<p class="done-msg">🎉 この階の「${phaseLabel()}」はすべて撮影済みです</p>`
    }`;
  bottombar.innerHTML = `
    <button type="button" class="btn" data-action="up">‹ 階の一覧</button>
    <button type="button" class="btn btn-toggle" data-action="toggle-todo" aria-pressed="${state.settings.onlyTodo}">未撮影だけ表示</button>`;
}

function nextLocationId(loc) {
  const locs = locationsOf(loc.floor);
  const i = locs.findIndex((l) => l.id === loc.id);
  return locs[i + 1] ? locs[i + 1].id : null;
}

function renderLocation() {
  const loc = findLocation(state.route.locationId);
  setWhere(`${loc.floor} › ${loc.name}`);
  const photos = photosOf(loc.id);
  const otherCount = photosOf(loc.id, otherPhase()).length;
  main.innerHTML = `
    <section class="card loc-head">
      <div class="floor-tag">${esc(loc.floor)}</div>
      <h1>${esc(loc.name)}</h1>
      ${loc.note ? `<p class="hint">備考：${esc(loc.note)}</p>` : ''}
      <div class="counts">
        <span class="count-pill current">${phaseLabel()} ${photos.length}枚</span>
        <span class="count-pill">${phaseLabel(otherPhase())} ${otherCount}枚</span>
      </div>
    </section>
    <h2>${phaseLabel()}の写真（${photos.length}枚）</h2>
    ${
      photos.length
        ? `<div class="thumbs">${photos
            .map(
              (p, i) => `<button type="button" class="thumb" data-action="view-photo" data-id="${esc(p.id)}" aria-label="${i + 1}枚目を拡大">
                <img alt="" data-thumb="${esc(p.id)}"><span class="num">${i + 1}</span></button>`
            )
            .join('')}</div>`
        : `<p class="empty">まだ撮影していません。<br>下の「📷 撮影する」を押してください。</p>`
    }`;
  const next = nextLocationId(loc);
  bottombar.innerHTML = `
    <button type="button" class="btn" data-action="up">‹ 一覧</button>
    <button type="button" class="btn btn-shoot grow" data-action="shoot">📷 撮影する</button>
    <button type="button" class="btn" data-action="next-loc" ${next ? '' : 'disabled'}>次へ ›</button>`;
  loadThumbs();
}

async function loadThumbs() {
  const route = state.route;
  for (const img of main.querySelectorAll('img[data-thumb]')) {
    try {
      const data = await db.getPhotoData(img.dataset.thumb);
      if (state.route !== route || !data) return;
      const url = URL.createObjectURL(data.thumb);
      viewUrls.push(url);
      img.src = url;
    } catch {
      /* サムネイルが読めなくても続ける */
    }
  }
}

function renderExport() {
  setWhere('写真の書き出し', true);
  const before = state.photos.filter((p) => p.phase === 'before').length;
  const after = state.photos.length - before;
  const floors = floorList();
  const r = state.exportResult;
  const canShare = r && navigator.canShare && navigator.canShare({ files: [r.file] });
  main.innerHTML = `
    <section class="card">
      <h1>パソコンへ書き出す</h1>
      <p>写真 合計 <b>${state.photos.length}</b> 枚（施工前 ${before}枚・施工後 ${after}枚）</p>
      <p class="hint">ZIPの中は「施工前/3F/3F_理科室_施工前_01.jpg」の形で整理され、一覧表（CSV）も入ります。</p>
    </section>
    ${
      r
        ? `<section class="card stack" id="export-result">
            <p>✅ 準備できました：<b>${esc(r.name)}</b>（${r.count}枚・${fmtMB(r.blob.size)}）</p>
            <button type="button" class="btn btn-primary btn-lg" data-action="save-zip">💾 ZIPを保存する</button>
            ${canShare ? `<button type="button" class="btn btn-lg" data-action="share-zip">📤 共有（AirDrop・ファイルに保存など）</button>` : ''}
          </section>`
        : ''
    }
    <section class="card stack">
      <button type="button" class="btn btn-lg ${r ? '' : 'btn-primary'}" data-action="export" ${state.photos.length ? '' : 'disabled'}>📦 すべての写真をZIPにまとめる</button>
      <h2>階ごとにまとめる</h2>
      <div class="row2">
        ${floors
          .map((f) => {
            const n = state.photos.filter((p) => findLocation(p.locationId)?.floor === f).length;
            return `<button type="button" class="btn" data-action="export" data-floor="${esc(f)}" ${n ? '' : 'disabled'}>${esc(f)}（${n}枚）</button>`;
          })
          .join('')}
      </div>
    </section>
    <section class="card">
      <details class="howto">
        <summary>iPhoneからパソコンへ送る方法</summary>
        <ol>
          <li>「ZIPを保存する」を押し、表示に従って保存します（「ファイル」アプリの「ダウンロード」に入ります）。</li>
          <li>または「共有」を押し、<b>AirDrop</b>（Macの場合）や <b>ファイルに保存</b>、OneDrive・Googleドライブなどを選びます。</li>
          <li>パソコンでZIPを右クリック →「すべて展開」で、フォルダに分かれた写真が出てきます。</li>
        </ol>
      </details>
      <details class="howto">
        <summary>Androidからパソコンへ送る方法</summary>
        <ol>
          <li>「ZIPを保存する」を押すと「ダウンロード」フォルダに保存されます。</li>
          <li>USBケーブルでパソコンにつなぐか、「共有」からGoogleドライブ・メールなどで送ります。</li>
        </ol>
      </details>
    </section>`;
  bottombar.innerHTML = `<button type="button" class="btn" data-action="up">‹ ホームへ</button>`;
}

function renderSettings() {
  setWhere('設定・データ管理', true);
  const floors = floorList();
  main.innerHTML = `
    <section class="card stack">
      <h1>場所リスト</h1>
      <p>${state.locations.length ? `${floors.length}フロア・${state.locations.length}か所 を登録中` : 'まだ読み込んでいません'}</p>
      <button type="button" class="btn btn-primary" data-action="import-list">📄 CSV・Excelを読み込む</button>
      <div class="row2">
        <button type="button" class="btn" data-action="load-sample">サンプルを使う</button>
        <a class="btn" href="${SAMPLE_URL}" download="場所リスト_サンプル.csv">サンプルCSVを保存</a>
      </div>
      <p class="hint">読み込み直しても、同じ「階・教室名」の写真はそのまま引き継がれます。</p>
    </section>

    <section class="card">
      <h1>写真への文字の焼き込み</h1>
      <label class="toggle">
        <span>階・教室名・区分・日時を写真に入れる</span>
        <input type="checkbox" id="stamp-toggle" ${state.settings.stamp ? 'checked' : ''}>
      </label>
      <p class="hint">これから撮る写真に反映されます。文字は写真の左下に、黒い帯つきで入ります。</p>
    </section>

    <section class="card">
      <h1>保存容量</h1>
      <dl class="kv" id="storage-info"><dt>確認中…</dt><dd></dd></dl>
      <p class="notice">写真はこのスマホの中にだけ保存されます。<b>こまめに「書き出し」でパソコンへ移してください。</b>
      iPhoneは「ホーム画面に追加」して使うと、データが消えにくくなります。</p>
    </section>

    <section class="card stack">
      <h1>データの削除</h1>
      <button type="button" class="btn btn-danger" data-action="delete-photos">🗑 撮影した写真をすべて削除</button>
      <button type="button" class="btn btn-danger" data-action="reset-all">すべて初期化（場所リストも削除）</button>
    </section>
    <p class="hint" style="text-align:center">照明写真記録 v${APP_VERSION}</p>`;
  bottombar.innerHTML = `<button type="button" class="btn" data-action="up">‹ ホームへ</button>`;
  fillStorageInfo();
}

async function fillStorageInfo() {
  const el = $('#storage-info');
  const size = state.photos.reduce((s, p) => s + (p.size || 0), 0);
  let html = `<dt>写真</dt><dd>${state.photos.length}枚（約 ${fmtMB(size)}）</dd>`;
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const { usage, quota } = await navigator.storage.estimate();
      if (quota) {
        html += `<dt>アプリの使用量</dt><dd>約 ${fmtMB(usage || 0)}</dd>`;
        html += `<dt>使える容量の目安</dt><dd>約 ${fmtMB(quota)}</dd>`;
        const left = Math.max(0, quota - (usage || 0));
        const avg = state.photos.length ? size / state.photos.length : 800e3;
        html += `<dt>あと撮れる枚数の目安</dt><dd>約 ${Math.floor(left / avg).toLocaleString()} 枚</dd>`;
      }
    }
    if (navigator.storage && navigator.storage.persisted) {
      html += `<dt>消えにくい保存</dt><dd>${(await navigator.storage.persisted()) ? '有効' : '未設定'}</dd>`;
    }
  } catch {
    /* 目安が取れないブラウザもある */
  }
  if (el.isConnected) el.innerHTML = html;
}

// ---------- 撮影 ----------
function stampLines(loc, phase, takenAt) {
  return [`${loc.floor} › ${loc.name}`, `${PHASE_LABELS[phase]}　${formatDateTime(takenAt, false)}`];
}

cameraInput.addEventListener('change', async () => {
  const file = cameraInput.files && cameraInput.files[0];
  cameraInput.value = '';
  const loc = findLocation(state.route.locationId);
  if (!file || !loc || state.route.view !== 'location') return;
  busy('写真を準備しています…');
  try {
    const takenAt = Date.now();
    const phase = state.settings.phase;
    const result = await processPhoto(file, { stamp: state.settings.stamp, lines: stampLines(loc, phase, takenAt) });
    const url = URL.createObjectURL(result.image);
    state.pending = { ...result, url, takenAt, phase, locationId: loc.id };
    $('#preview-img').src = url;
    $('#preview-where').textContent = `${loc.floor} › ${loc.name}（${PHASE_LABELS[phase]}）`;
    openOverlay('preview');
  } catch {
    alert('写真を読み込めませんでした。もう一度撮影してください。');
  } finally {
    unbusy();
  }
});

async function savePending() {
  const p = state.pending;
  if (!p) return;
  state.pending = null; // 二度押しで2枚保存されないように
  const meta = {
    id: newId(),
    locationId: p.locationId,
    phase: p.phase,
    takenAt: p.takenAt,
    width: p.width,
    height: p.height,
    size: p.image.size + p.thumb.size,
  };
  try {
    await db.savePhoto(meta, { image: p.image, thumb: p.thumb });
  } catch (e) {
    alert(
      e && e.name === 'QuotaExceededError'
        ? '保存できませんでした。スマホの空き容量が足りません。写真を書き出してから削除してください。'
        : '保存できませんでした。もう一度お試しください。'
    );
    state.pending = p; // もう一度「保存」を押せるように戻す
    return;
  }
  URL.revokeObjectURL(p.url);
  state.photos.push(meta);
  const n = photosOf(p.locationId, p.phase).length;
  closeOverlay();
  toast(`保存しました（${PHASE_LABELS[p.phase]} ${n}枚目）`);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

// ---------- 写真の拡大・削除 ----------
async function showViewer(index) {
  const v = state.viewer;
  if (!v) return;
  v.index = (index + v.ids.length) % v.ids.length;
  const id = v.ids[v.index];
  const meta = state.photos.find((p) => p.id === id);
  const loc = findLocation(meta.locationId);
  $('#viewer-info').textContent = `${loc.floor} › ${loc.name}（${PHASE_LABELS[meta.phase]} ${v.index + 1}/${v.ids.length}）`;
  $('#viewer-body').classList.remove('zoomed');
  const data = await db.getPhotoData(id);
  if (state.viewer !== v || v.ids[v.index] !== id || !data) return;
  if (v.url) URL.revokeObjectURL(v.url);
  v.url = URL.createObjectURL(data.image);
  $('#viewer-img').src = v.url;
}

async function deleteCurrentPhoto() {
  const v = state.viewer;
  if (!v) return;
  const id = v.ids[v.index];
  if (!confirm(`この写真（${v.index + 1}枚目）を削除しますか？\n削除すると元に戻せません。`)) return;
  try {
    await db.deletePhoto(id);
  } catch {
    alert('削除できませんでした。もう一度お試しください。');
    return;
  }
  state.photos = state.photos.filter((p) => p.id !== id);
  v.ids.splice(v.index, 1);
  toast('削除しました');
  if (!v.ids.length) closeOverlay();
  else {
    await showViewer(Math.min(v.index, v.ids.length - 1));
    render();
  }
}

// ---------- 場所リストの取り込み ----------
async function importLocations(parsed) {
  const { locations, skipped, duplicates } = parsed;
  const floors = new Set(locations.map((l) => l.floor)).size;
  let msg = `${floors}フロア・${locations.length}か所を読み込みます。`;
  if (state.locations.length) {
    msg += '\n\n今のリストは置き換えます。撮影済みの写真は、同じ「階・教室名」の場所にそのまま引き継がれます。';
  }
  if (skipped) msg += `\n（空欄などの ${skipped} 行は読み飛ばします）`;
  if (duplicates) msg += `\n（同じ場所の重複 ${duplicates} 行は1つにまとめます）`;
  if (!confirm(msg)) return;

  const key = (l) => l.floor + '\u0000' + l.name;
  const oldByKey = new Map(state.locations.map((l) => [key(l), l]));
  const list = locations.map((l, i) => ({ id: oldByKey.get(key(l))?.id || newId(), floor: l.floor, name: l.name, note: l.note, order: i }));
  // 新しいリストに無いが写真がある場所は、消さずに残す
  const newKeys = new Set(list.map(key));
  const withPhotos = new Set(state.photos.map((p) => p.locationId));
  let kept = 0;
  for (const old of state.locations) {
    if (!newKeys.has(key(old)) && withPhotos.has(old.id)) {
      list.push({ ...old, note: old.note || '新しいリストに無い場所', order: list.length });
      kept++;
    }
  }
  await db.replaceLocations(list);
  state.locations = list;
  toast(`${list.length}か所を読み込みました`);
  if (kept) alert(`新しいリストに無い場所のうち、写真がある ${kept} か所は消さずに残しました。`);
  go('home', {}, { replace: state.route.view === 'home' });
}

listInput.addEventListener('change', async () => {
  const file = listInput.files && listInput.files[0];
  listInput.value = '';
  if (!file) return;
  busy('リストを読み込んでいます…');
  let parsed;
  try {
    parsed = await readLocationFile(file);
  } catch (e) {
    unbusy();
    alert(e instanceof UserError ? e.message : 'ファイルを読み込めませんでした。CSVまたはExcel（.xlsx）か確認してください。');
    return;
  }
  unbusy();
  await importLocations(parsed);
});

async function loadSample() {
  try {
    const res = await fetch(SAMPLE_URL);
    const file = new File([await res.arrayBuffer()], 'sample.csv');
    await importLocations(await readLocationFile(file));
  } catch {
    alert('サンプルを読み込めませんでした。');
  }
}

// ---------- 書き出し ----------
async function buildZip(floor) {
  const entries = buildExportEntries(state.locations, state.photos, { floor });
  if (!entries.length) return toast('書き出す写真がありません');
  if (state.exportResult) URL.revokeObjectURL(state.exportResult.url);
  state.exportResult = null;
  busy('写真を集めています…');
  try {
    const files = [];
    for (let i = 0; i < entries.length; i++) {
      $('#busy-text').textContent = `写真を集めています… ${i + 1} / ${entries.length}`;
      const data = await db.getPhotoData(entries[i].photoId);
      if (data) files.push({ name: entries[i].path, data: data.image, date: new Date(entries[i].takenAt) });
    }
    files.push({ name: '一覧表.csv', data: buildIndexCsv(entries), date: new Date() });
    const blob = await createZip(files, (n, total) => {
      $('#busy-text').textContent = `ZIPを作っています… ${n} / ${total}`;
    });
    const name = exportZipName(floor);
    state.exportResult = {
      blob,
      name,
      url: URL.createObjectURL(blob),
      file: new File([blob], name, { type: 'application/zip' }),
      count: entries.length,
    };
    state.settings.lastExportAt = Date.now();
    saveSettings();
    render();
    $('#export-result')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (e) {
    alert(
      e && e.message === 'ZIP_TOO_LARGE'
        ? '写真が多すぎて1つのZIPにできません。階ごとに書き出してください。'
        : '書き出しに失敗しました。階ごとに分けて書き出してみてください。'
    );
  } finally {
    unbusy();
  }
}

function saveZip() {
  const r = state.exportResult;
  if (!r) return;
  const a = document.createElement('a');
  a.href = r.url;
  a.download = r.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function shareZip() {
  const r = state.exportResult;
  if (!r) return;
  try {
    await navigator.share({ files: [r.file], title: r.name });
  } catch (e) {
    if (e && e.name !== 'AbortError') alert('共有できませんでした。「ZIPを保存する」をお試しください。');
  }
}

// ---------- データ削除 ----------
async function deleteAllPhotos() {
  if (!state.photos.length) return toast('削除する写真はありません');
  if (!confirm(`撮影した写真 ${state.photos.length} 枚をすべて削除します。\n書き出していない写真は元に戻せません。よろしいですか？`)) return;
  if (!confirm('本当に削除しますか？（最終確認）')) return;
  await db.clearPhotos();
  state.photos = [];
  toast('写真をすべて削除しました');
  render();
}

async function resetAll() {
  if (!confirm('場所リストと写真をすべて削除して、最初の状態に戻します。\n元に戻せません。よろしいですか？')) return;
  if (!confirm('本当に初期化しますか？（最終確認）')) return;
  await db.clearAll();
  state.locations = [];
  state.photos = [];
  state.settings = { ...DEFAULT_SETTINGS };
  if (state.exportResult) URL.revokeObjectURL(state.exportResult.url);
  state.exportResult = null;
  toast('初期化しました');
  go('home', {}, { replace: true });
}

// ---------- ボタン操作 ----------
const actions = {
  phase(el) {
    if (state.settings.phase === el.dataset.phase) return;
    state.settings.phase = el.dataset.phase;
    saveSettings();
    render();
    toast(`撮影区分を「${phaseLabel()}」に切り替えました`);
  },
  'open-floor': (el) => go('floor', { floor: el.dataset.floor }),
  'open-loc': (el) => {
    const loc = findLocation(el.dataset.id);
    if (loc) go('location', { floor: loc.floor, locationId: loc.id });
  },
  'next-loc': () => {
    const loc = findLocation(state.route.locationId);
    const next = loc && nextLocationId(loc);
    if (next) go('location', { floor: loc.floor, locationId: next }, { replace: true });
  },
  up: goUp,
  'toggle-todo': () => {
    state.settings.onlyTodo = !state.settings.onlyTodo;
    saveSettings();
    render();
  },
  shoot: () => cameraInput.click(),
  retake: () => {
    closeOverlay();
    cameraInput.click();
  },
  'save-photo': savePending,
  'view-photo': (el) => {
    const ids = photosOf(state.route.locationId).map((p) => p.id);
    state.viewer = { ids, index: 0, url: null };
    openOverlay('viewer');
    showViewer(ids.indexOf(el.dataset.id));
  },
  'viewer-prev': () => showViewer(state.viewer.index - 1),
  'viewer-next': () => showViewer(state.viewer.index + 1),
  'delete-photo': deleteCurrentPhoto,
  'close-overlay': closeOverlay,
  zoom: (el) => el.classList.toggle('zoomed'),
  'import-list': () => listInput.click(),
  'load-sample': loadSample,
  'go-export': () => go('export'),
  'go-settings': () => go('settings'),
  export: (el) => buildZip(el.dataset.floor ?? null),
  'save-zip': saveZip,
  'share-zip': shareZip,
  'delete-photos': deleteAllPhotos,
  'reset-all': resetAll,
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.action];
  if (fn) fn(el, e);
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'stamp-toggle') {
    state.settings.stamp = e.target.checked;
    saveSettings();
    toast(e.target.checked ? '文字の焼き込み：ON' : '文字の焼き込み：OFF');
  }
});

// ---------- 起動 ----------
async function init() {
  try {
    await db.open();
    state.settings = { ...DEFAULT_SETTINGS, ...(await db.getSettings()) };
    state.locations = (await db.getAll('locations')).sort((a, b) => a.order - b.order);
    state.photos = await db.getAll('photos');
  } catch {
    main.innerHTML = `<section class="card"><h1>保存機能が使えません</h1>
      <p>このブラウザでは端末内にデータを保存できません。プライベートブラウズ（シークレットモード）を解除して開き直してください。</p></section>`;
    setWhere('エラー', true);
    return;
  }
  const s = history.state;
  if (s && s.view) state.route = { view: s.view, floor: s.floor ?? null, locationId: s.locationId ?? null, depth: s.depth || 0 };
  history.replaceState(state.route, '');
  render();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

init();
