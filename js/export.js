// 書き出し（ZIP の中身の並べ方・ファイル名・一覧表CSV）を決める部分

export const PHASE_LABELS = { before: '施工前', after: '施工後' };
export const PHASE_ORDER = ['before', 'after'];

/** ファイル名・フォルダ名に使えない文字を「_」に置き換える */
export function sanitizeFileName(s) {
  let t = String(s ?? '')
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '_')
    .replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(t)) t += '_';
  if (t.length > 60) t = t.slice(0, 60);
  return t || '名称なし';
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

export function formatDateTime(ms, withSeconds = true) {
  const d = new Date(ms);
  const s = `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return withSeconds ? `${s}:${pad(d.getSeconds())}` : s;
}

/**
 * 書き出す写真の一覧を作る。
 * フォルダ：「施工前/3F/」  ファイル名：「3F_理科室_施工前_01.jpg」
 * @param {Array} locations 場所 {id, floor, name, order}
 * @param {Array} photos 写真 {id, locationId, phase, takenAt}
 * @param {{floor?: string|null}} opts floor を指定するとその階だけ
 */
export function buildExportEntries(locations, photos, { floor = null } = {}) {
  const locs = [...locations]
    .sort((a, b) => a.order - b.order)
    .filter((l) => floor == null || l.floor === floor);
  const byKey = new Map();
  for (const p of photos) {
    const k = p.locationId + '|' + p.phase;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(p);
  }

  const entries = [];
  for (const phase of PHASE_ORDER) {
    const label = PHASE_LABELS[phase];
    const usedByFolder = new Map();
    for (const loc of locs) {
      const list = (byKey.get(loc.id + '|' + phase) || []).slice().sort((a, b) => a.takenAt - b.takenAt);
      if (!list.length) continue;
      const floorDir = sanitizeFileName(loc.floor);
      const folder = `${label}/${floorDir}`;
      if (!usedByFolder.has(folder)) usedByFolder.set(folder, new Set());
      const used = usedByFolder.get(folder);
      // 同じ名前の場所が重なったら「-2」を付けて区別する
      let prefix = `${floorDir}_${sanitizeFileName(loc.name)}`;
      if (used.has(prefix.toLowerCase())) {
        let k = 2;
        while (used.has(`${prefix}-${k}`.toLowerCase())) k++;
        prefix = `${prefix}-${k}`;
      }
      used.add(prefix.toLowerCase());
      const width = Math.max(2, String(list.length).length);
      list.forEach((p, i) => {
        const fileName = `${prefix}_${label}_${pad(i + 1, width)}.jpg`;
        entries.push({
          path: `${folder}/${fileName}`,
          fileName,
          floor: loc.floor,
          name: loc.name,
          phase,
          phaseLabel: label,
          takenAt: p.takenAt,
          photoId: p.id,
        });
      });
    }
  }
  return entries;
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** ZIP に入れる一覧表（Excel で文字化けしないよう BOM 付き UTF-8） */
export function buildIndexCsv(entries) {
  const lines = [['階', '教室・エリア名', '撮影区分', 'ファイル名', '撮影日時']];
  for (const e of entries) lines.push([e.floor, e.name, e.phaseLabel, e.fileName, formatDateTime(e.takenAt)]);
  return '﻿' + lines.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function exportZipName(floor, now = new Date()) {
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `照明写真_${floor == null ? '全体' : sanitizeFileName(floor)}_${stamp}.zip`;
}
