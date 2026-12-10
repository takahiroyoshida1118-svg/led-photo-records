// 画面以外の部品のテスト（node --test で実行。テストデータはすべて架空）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseCSV, decodeText, rowsToLocations, readXlsxRows, UserError } from '../js/importer.js';
import { sanitizeFileName, buildExportEntries, buildIndexCsv, exportZipName } from '../js/export.js';
import { createZip, readZip, crc32 } from '../js/zip.js';

test('CSV: 引用符・改行・CRLF を正しく読む', () => {
  const rows = parseCSV('階,教室・エリア名,備考\r\n3F,"理科室, 第1","天井""直付け""\n2灯"\r\n');
  assert.deepEqual(rows, [
    ['階', '教室・エリア名', '備考'],
    ['3F', '理科室, 第1', '天井"直付け"\n2灯'],
  ]);
});

test('CSV: UTF-8(BOM付き) と Shift_JIS の両方を読める', () => {
  const utf8 = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('階,教室\n')]);
  assert.equal(decodeText(utf8.buffer), '階,教室\n');
  // 「階」の Shift_JIS は 0x8A 0x4B
  const sjis = new Uint8Array([0x8a, 0x4b, 0x2c, 0x41]);
  assert.equal(decodeText(sjis.buffer), '階,A');
});

test('場所リスト: 見出しあり・階の空欄は上を引き継ぐ・重複と空行を除く', () => {
  const r = rowsToLocations([
    ['階', '教室・エリア名', '備考'],
    ['３F', '理科室', '直付け'],
    ['', '音楽室', ''],
    ['3F', '理科室', ''],
    ['', '', ''],
    ['1F', '', 'なし'],
    ['体育館', 'アリーナ', '高天井'],
  ]);
  assert.deepEqual(r.locations, [
    { floor: '3F', name: '理科室', note: '直付け' },
    { floor: '3F', name: '音楽室', note: '' },
    { floor: '体育館', name: 'アリーナ', note: '高天井' },
  ]);
  assert.equal(r.duplicates, 1);
  assert.equal(r.skipped, 1);
});

test('場所リスト: 見出しが無くても 1列目=階, 2列目=名前 で読む', () => {
  const r = rowsToLocations([['1階', '職員室'], ['2階', '図書室', 'メモ']]);
  assert.deepEqual(r.locations.map((l) => l.floor + '/' + l.name + '/' + l.note), ['1階/職員室/', '2階/図書室/メモ']);
});

test('場所リスト: 中身が無いと分かりやすいエラー', () => {
  assert.throws(() => rowsToLocations([['', '']]), UserError);
});

test('ファイル名: 使えない文字を置き換える', () => {
  assert.equal(sanitizeFileName('理科/実験:室*?"<>|'), '理科_実験_室______');
  assert.equal(sanitizeFileName('  音楽室.  '), '音楽室');
  assert.equal(sanitizeFileName(''), '名称なし');
  assert.equal(sanitizeFileName('CON'), 'CON_');
});

test('書き出し: フォルダ構成・連番・同名の区別・階の絞り込み', () => {
  const locations = [
    { id: 'a', floor: '3F', name: '理科室', order: 0 },
    { id: 'b', floor: '3F', name: '理科/室', order: 1 }, // 置換後「理科_室」
    { id: 'c', floor: '3F', name: '理科_室', order: 2 }, // ↑と同じ名前になる
    { id: 'd', floor: '1F', name: '職員室', order: 3 },
  ];
  const photos = [
    { id: 'p2', locationId: 'a', phase: 'before', takenAt: 2000 },
    { id: 'p1', locationId: 'a', phase: 'before', takenAt: 1000 },
    { id: 'p3', locationId: 'a', phase: 'after', takenAt: 3000 },
    { id: 'p4', locationId: 'b', phase: 'before', takenAt: 4000 },
    { id: 'p5', locationId: 'c', phase: 'before', takenAt: 5000 },
    { id: 'p6', locationId: 'd', phase: 'before', takenAt: 6000 },
  ];
  const all = buildExportEntries(locations, photos);
  assert.deepEqual(all.map((e) => e.path + '#' + e.photoId), [
    '施工前/3F/3F_理科室_施工前_01.jpg#p1',
    '施工前/3F/3F_理科室_施工前_02.jpg#p2',
    '施工前/3F/3F_理科_室_施工前_01.jpg#p4',
    '施工前/3F/3F_理科_室-2_施工前_01.jpg#p5',
    '施工前/1F/1F_職員室_施工前_01.jpg#p6',
    '施工後/3F/3F_理科室_施工後_01.jpg#p3',
  ]);
  const only1F = buildExportEntries(locations, photos, { floor: '1F' });
  assert.deepEqual(only1F.map((e) => e.fileName), ['1F_職員室_施工前_01.jpg']);

  const csv = buildIndexCsv(only1F);
  assert.ok(csv.startsWith('\uFEFF階,教室・エリア名,撮影区分,ファイル名,撮影日時\r\n1F,職員室,施工前,1F_職員室_施工前_01.jpg,'));
  assert.match(exportZipName('3/F', new Date(2026, 11, 11, 9, 5)), /^照明写真_3_F_20261211_0905\.zip$/);
});

test('CRC32 が正しい', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

function findTar() {
  const sys = 'C:\\Windows\\System32\\tar.exe';
  return existsSync(sys) ? sys : 'tar';
}

test('ZIP: 作ったZIPを標準の tar で展開でき、中身が一致する', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledzip-'));
  try {
    const jpeg = new Uint8Array(5000).map((_, i) => (i * 7) % 256);
    const blob = await createZip([
      { name: '施工前/3F/3F_理科室_施工前_01.jpg', data: new Blob([jpeg]), date: new Date(2026, 11, 11, 10, 0) },
      { name: '一覧表.csv', data: '\uFEFF階,教室\r\n' },
    ]);
    const zipPath = join(dir, 'out.zip');
    writeFileSync(zipPath, new Uint8Array(await blob.arrayBuffer()));
    const out = join(dir, 'x');
    mkdirSync(out);
    execFileSync(findTar(), ['-xf', zipPath, '-C', out]);
    assert.deepEqual(new Uint8Array(readFileSync(join(out, '施工前', '3F', '3F_理科室_施工前_01.jpg'))), jpeg);
    assert.equal(readFileSync(join(out, '一覧表.csv'), 'utf8'), '\uFEFF階,教室\r\n');

    // 自前の読み取りでも同じ中身になる
    const zip = readZip(await blob.arrayBuffer());
    assert.equal(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await zip.bytes('一覧表.csv')),'\uFEFF階,教室\r\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Excel(.xlsx): 圧縮された xlsx から1枚目のシートを読む（ふりがな・空セル対応）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledxlsx-'));
  try {
    const files = {
      '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      'xl/workbook.xml':
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="一覧" sheetId="1" r:id="rId3"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x" Target="styles.xml"/><Relationship Id="rId3" Type="y" Target="worksheets/sheet2.xml"/></Relationships>',
      'xl/sharedStrings.xml':
        '<sst><si><t>階</t></si><si><t>教室・エリア名</t></si><si><r><t>理科</t></r><r><t>室</t></r><rPh sb="0" eb="2"><t>リカ</t></rPh></si><si><t>A&amp;B教室</t></si></sst>',
      'xl/worksheets/sheet2.xml':
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
        '<row r="2"><c r="A2"><v>3</v></c><c r="B2" t="s"><v>2</v></c></row>' +
        '<row r="4"><c r="A4" s="1"/><c r="B4" t="inlineStr"><is><t>音楽室</t></is></c></row>' +
        '<row r="5"><c r="A5" t="str"><v>2F</v></c><c r="C5" t="s"><v>3</v></c><c r="B5" t="s"><v>3</v></c></row></sheetData></worksheet>',
    };
    const src = join(dir, 'src');
    for (const [name, body] of Object.entries(files)) {
      const p = join(src, ...name.split('/'));
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, body);
    }
    const xlsx = join(dir, 'list.zip');
    execFileSync(findTar(), ['-a', '-cf', xlsx, '-C', src, '[Content_Types].xml', 'xl']);
    const buf = readFileSync(xlsx);
    const rows = await readXlsxRows(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const { locations } = rowsToLocations(rows);
    assert.deepEqual(locations, [
      { floor: '3', name: '理科室', note: '' },
      { floor: '3', name: '音楽室', note: '' },
      { floor: '2F', name: 'A&B教室', note: '' },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
