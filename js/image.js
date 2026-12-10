// 写真の縮小・文字の焼き込み・サムネイル作成

const FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic", Meiryo, sans-serif';

function toBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('TO_BLOB_FAILED'))), type, quality);
  });
}

async function loadImage(file) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  try {
    await img.decode();
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
  return { img, url };
}

/** 写真の左下に、黒い半透明の帯つきで文字を描く */
export function drawStamp(ctx, w, h, lines) {
  const short = Math.min(w, h);
  let fs = Math.max(16, Math.round(short * 0.055));
  const margin = Math.round(fs * 0.5);
  const maxW = w - margin * 2;
  let pad = 0;
  let textW = 0;
  for (let i = 0; i < 20; i++) {
    ctx.font = `bold ${fs}px ${FONT_FAMILY}`;
    pad = Math.round(fs * 0.45);
    textW = Math.max(...lines.map((l) => ctx.measureText(l).width));
    if (textW + pad * 2 <= maxW || fs <= 12) break;
    fs = Math.floor(fs * 0.9);
  }
  const lineH = Math.round(fs * 1.3);
  const boxW = Math.min(maxW, Math.ceil(textW + pad * 2));
  const boxH = pad * 2 + lineH * (lines.length - 1) + Math.round(fs * 1.1);
  const x = margin;
  const y = h - margin - boxH;

  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, boxW, boxH, Math.round(fs * 0.3));
  else ctx.rect(x, y, boxW, boxH);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'top';
  lines.forEach((line, i) => ctx.fillText(line, x + pad, y + pad + i * lineH, boxW - pad * 2));
  ctx.restore();
}

/**
 * 撮影した写真を保存用に加工する。
 * 長辺 maxSide px に縮小 → （ONなら）文字を焼き込み → JPEG 品質 quality で保存。サムネイルも作る。
 */
export async function processPhoto(file, { stamp = true, lines = [], maxSide = 2000, quality = 0.85, thumbSide = 360 } = {}) {
  const { img, url } = await loadImage(file);
  try {
    const w0 = img.naturalWidth;
    const h0 = img.naturalHeight;
    if (!w0 || !h0) throw new Error('IMAGE_EMPTY');
    const scale = Math.min(1, maxSide / Math.max(w0, h0));
    const w = Math.round(w0 * scale);
    const h = Math.round(h0 * scale);

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    if (stamp && lines.length) drawStamp(ctx, w, h, lines);
    const image = await toBlob(canvas, 'image/jpeg', quality);

    const ts = Math.min(1, thumbSide / Math.max(w, h));
    const tc = document.createElement('canvas');
    tc.width = Math.max(1, Math.round(w * ts));
    tc.height = Math.max(1, Math.round(h * ts));
    const tctx = tc.getContext('2d');
    tctx.imageSmoothingQuality = 'high';
    tctx.drawImage(canvas, 0, 0, tc.width, tc.height);
    const thumb = await toBlob(tc, 'image/jpeg', 0.7);

    // iPhone はキャンバスのメモリ上限が小さいので、使い終わったらすぐ解放する
    canvas.width = canvas.height = 0;
    tc.width = tc.height = 0;
    return { image, thumb, width: w, height: h };
  } finally {
    URL.revokeObjectURL(url);
  }
}
