// Lưu trữ cục bộ bằng IndexedDB: sách (metadata), file EPUB, ghi chú/đánh dấu
const DB = (() => {
  let dbp;
  function open() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open('doc-epub', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('books', { keyPath: 'id' });
        d.createObjectStore('files');
        const a = d.createObjectStore('annotations', { keyPath: 'id' });
        a.createIndex('bookId', 'bookId');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function run(stores, mode, fn) {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(stores, mode);
      const out = fn(t);
      t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  }
  return {
    getBooks: () => run('books', 'readonly', t => t.objectStore('books').getAll()),
    getBook: id => run('books', 'readonly', t => t.objectStore('books').get(id)),
    putBook: b => run('books', 'readwrite', t => t.objectStore('books').put(b)),
    getFile: id => run('files', 'readonly', t => t.objectStore('files').get(id)),
    addBook: (b, buf) => run(['books', 'files'], 'readwrite', t => {
      t.objectStore('books').put(b); t.objectStore('files').put(buf, b.id);
    }),
    deleteBook: id => run(['books', 'files', 'annotations'], 'readwrite', t => {
      t.objectStore('books').delete(id); t.objectStore('files').delete(id);
      const idx = t.objectStore('annotations').index('bookId');
      idx.openKeyCursor(IDBKeyRange.only(id)).onsuccess = e => {
        const c = e.target.result; if (c) { t.objectStore('annotations').delete(c.primaryKey); c.continue(); }
      };
    }),
    getAnnotations: bookId => run('annotations', 'readonly', t => t.objectStore('annotations').index('bookId').getAll(bookId)),
    putAnnotation: a => run('annotations', 'readwrite', t => t.objectStore('annotations').put(a)),
    deleteAnnotation: id => run('annotations', 'readwrite', t => t.objectStore('annotations').delete(id)),
  };
})();
