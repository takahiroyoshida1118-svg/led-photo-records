// 場所リスト（CSV / Excel .xlsx）の読み込み
import { readZip } from './zip.js';

/** 利用者に見せてよいエラー（メッセージは日本語） */
export class UserError extends Error {}

/** ファイルを読み、{ locations, skipped, duplicates } を返す */
export async function readLocationFile(file) {
  const name = (file.name || '').toLowerCase();
  const buffer = await file.arrayBuffer();
  let rows;
  if (name.endsWith('.xlsx')) {
    rows = await readXlsxRows(buffer);
  } else if (name.endsWith('.xls')) {
    throw new UserError('古いExcel形式（.xls）には対応していません。Excelで「.xlsx」または「CSV」形式で保存し直してください。');
  } else {
    rows = parseCSV(decodeText(buffer));
  }
  return rowsToLocations(rows);
}

/** UTF-8 で読めなければ Shift_JIS（日本語版 Excel の CSV でよくある形式）として読む */
export function decodeText(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('shift_jis').decode(buffer);
  }
}

/** CSV を 2 次元配列にする（"…" で囲まれたカンマ・改行にも対応。タブ区切りも可） */
export function parseCSV(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const sep = !firstLine.includes(',') && firstLine.includes('\t') ? '\t' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === sep) {
      row.push(cell); cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const compact = (s) => String(s ?? '').replace(/[\s　]+/g, '');
const clean = (s) => String(s ?? '').replace(/[\s　]+/g, ' ').trim();

/**
 * 行の配列から場所リストを作る。
 * 1行目が見出し（「階」「教室・エリア名」「備考」）ならその列を使う。見出しが無ければ 1列目=階, 2列目=名前, 3列目=備考。
 * 階が空欄の行は、上の行の階を引き継ぐ（Excel のセル結合対策）。
 */
export function rowsToLocations(rawRows) {
  const rows = rawRows.map((r) => r.map((c) => String(c ?? ''))).filter((r) => r.some((c) => c.trim() !== ''));
  if (!rows.length) throw new UserError('ファイルにデータがありません。');

  const header = rows[0].map(compact);
  let fi = header.findIndex((h) => /^(階|階数|フロア|floor)$/i.test(h));
  let ni = header.findIndex((h, i) => i !== fi && /(教室|エリア|場所|部屋|室名|名称|name)/i.test(h) && !/備考/.test(h));
  let oi = header.findIndex((h) => /(備考|メモ|note)/i.test(h));
  let start = 1;
  if (fi < 0 || ni < 0) {
    fi = 0; ni = 1; oi = 2; start = 0;
    if (rows[0].length < 2) throw new UserError('列が足りません。「階」「教室・エリア名」の2列が必要です。');
  }

  const locations = [];
  const seen = new Set();
  let skipped = 0;
  let duplicates = 0;
  let lastFloor = '';
  for (let r = start; r < rows.length; r++) {
    const row = rows[r];
    let floor = clean(row[fi]).normalize('NFKC');
    const name = clean(row[ni]);
    const note = oi >= 0 ? clean(row[oi]) : '';
    if (!floor) floor = lastFloor;
    if (!floor || !name) { skipped++; continue; }
    lastFloor = floor;
    const key = floor + '\u0000' + name;
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    locations.push({ floor, name, note });
  }
  if (!locations.length) throw new UserError('読み込める行がありませんでした。「階」「教室・エリア名」の列を確認してください。');
  return { locations, skipped, duplicates };
}

// ---------- Excel (.xlsx) ----------

function decodeXml(s) {
  return s
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
      const k = e.toLowerCase();
      if (k === 'amp') return '&';
      if (k === 'lt') return '<';
      if (k === 'gt') return '>';
      if (k === 'quot') return '"';
      if (k === 'apos') return "'";
      if (k.startsWith('#x')) return String.fromCodePoint(parseInt(k.slice(2), 16));
      return String.fromCodePoint(parseInt(k.slice(1), 10));
    })
    .replace(/_x([0-9A-F]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
}

/** <si> や <is> の中の文字だけを取り出す（ふりがな <rPh> は除く） */
function textOf(xml) {
  const body = xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '');
  let out = '';
  for (const m of body.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)) out += m[1];
  return decodeXml(out);
}

function colIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function parseSharedStrings(xml) {
  if (!xml) return [];
  return [...xml.matchAll(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => textOf(m[1]));
}

export function parseSheet(xml, shared) {
  const rows = [];
  for (const m of xml.matchAll(/<(?:\w+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const cells = [];
    for (const c of (m[1] || '').matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attrs = c[1];
      const body = c[2] || '';
      const ref = /\br="([A-Z]+)\d*"/.exec(attrs);
      const type = (/\bt="(\w+)"/.exec(attrs) || [])[1];
      const col = ref ? colIndex(ref[1]) : cells.length;
      const v = (/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body) || [])[1];
      let value = '';
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = textOf(body);
      else if (v != null) value = decodeXml(v);
      cells[col] = value;
    }
    rows.push(Array.from(cells, (x) => x ?? ''));
  }
  return rows;
}

/** xlsx の 1 枚目のシートを 2 次元配列で返す */
export async function readXlsxRows(buffer) {
  let zip;
  try {
    zip = readZip(buffer);
  } catch {
    throw new UserError('Excelファイルを開けませんでした。ファイルが壊れていないか確認してください。');
  }
  try {
    let sheetPath = null;
    const wb = await zip.text('xl/workbook.xml');
    const rels = await zip.text('xl/_rels/workbook.xml.rels');
    if (wb && rels) {
      const sheet = /<(?:\w+:)?sheet\b[^>]*>/.exec(wb);
      const rid = sheet && /\b[\w]+:id="([^"]+)"/.exec(sheet[0]);
      if (rid) {
        for (const rel of rels.matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)) {
          if ((/\bId="([^"]+)"/.exec(rel[0]) || [])[1] !== rid[1]) continue;
          const target = (/\bTarget="([^"]+)"/.exec(rel[0]) || [])[1];
          if (target) sheetPath = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
        }
      }
    }
    if (!sheetPath || !zip.has(sheetPath)) {
      sheetPath = zip.names.filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort()[0];
    }
    if (!sheetPath) throw new Error('NO_SHEET');
    const shared = parseSharedStrings(await zip.text('xl/sharedStrings.xml'));
    return parseSheet(await zip.text(sheetPath), shared);
  } catch (e) {
    if (e instanceof UserError) throw e;
    if (e && e.message === 'NO_DECOMPRESSION') {
      throw new UserError('このブラウザはExcelの読み込みに対応していません。ExcelでCSV形式に保存してから読み込んでください。');
    }
    throw new UserError('Excelファイルを読み込めませんでした。CSV形式で保存してから読み込んでみてください。');
  }
}
