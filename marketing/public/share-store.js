export async function shareStore(method, key, value) {
  const db = await new Promise((resolve, reject) => {
    const r = indexedDB.open('onair-shares', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('shares');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('shares', method === 'get' ? 'readonly' : 'readwrite'),
        store = tx.objectStore('shares');
      const request =
        method === 'put'
          ? store.put(value, key)
          : method === 'delete'
            ? store.delete(key)
            : store.get(key);
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || Error('공유 데이터를 저장할 수 없습니다.'));
    });
  } finally {
    db.close();
  }
}
