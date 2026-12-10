// 端末内データベース（IndexedDB）の読み書き
// locations : 場所リスト
// photos    : 写真の軽い情報（どの場所・区分・日時）… 起動時に全部読む
// photoData : 写真本体とサムネイル（重いので必要なときだけ読む）
// settings  : 設定（キー 'app' に 1 つのオブジェクト）

const DB_NAME = 'led-photo-records';
const DB_VERSION = 1;
let dbPromise = null;

export function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('locations')) db.createObjectStore('locations', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('photos')) {
          db.createObjectStore('photos', { keyPath: 'id' }).createIndex('locationId', 'locationId');
        }
        if (!db.objectStoreNames.contains('photoData')) db.createObjectStore('photoData', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('DB_BLOCKED'));
    });
  }
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('TX_ABORT'));
  });
}

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getAll(store) {
  const db = await open();
  return request(db.transaction(store).objectStore(store).getAll());
}

export async function getSettings() {
  const db = await open();
  return (await request(db.transaction('settings').objectStore('settings').get('app'))) || {};
}

export async function saveSettings(settings) {
  const db = await open();
  const tx = db.transaction('settings', 'readwrite');
  tx.objectStore('settings').put(settings, 'app');
  return done(tx);
}

/** 場所リストを丸ごと入れ替える */
export async function replaceLocations(list) {
  const db = await open();
  const tx = db.transaction('locations', 'readwrite');
  const st = tx.objectStore('locations');
  st.clear();
  for (const loc of list) st.put(loc);
  return done(tx);
}

export async function savePhoto(meta, data) {
  const db = await open();
  const tx = db.transaction(['photos', 'photoData'], 'readwrite');
  tx.objectStore('photos').put(meta);
  tx.objectStore('photoData').put({ id: meta.id, image: data.image, thumb: data.thumb });
  return done(tx);
}

export async function getPhotoData(id) {
  const db = await open();
  return request(db.transaction('photoData').objectStore('photoData').get(id));
}

export async function deletePhoto(id) {
  const db = await open();
  const tx = db.transaction(['photos', 'photoData'], 'readwrite');
  tx.objectStore('photos').delete(id);
  tx.objectStore('photoData').delete(id);
  return done(tx);
}

export async function clearPhotos() {
  const db = await open();
  const tx = db.transaction(['photos', 'photoData'], 'readwrite');
  tx.objectStore('photos').clear();
  tx.objectStore('photoData').clear();
  return done(tx);
}

export async function clearAll() {
  const db = await open();
  const stores = ['locations', 'photos', 'photoData', 'settings'];
  const tx = db.transaction(stores, 'readwrite');
  for (const s of stores) tx.objectStore(s).clear();
  return done(tx);
}
