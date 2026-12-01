// Offline/local shim for BHAR Planner (replaces Firebase SDK modules).
const FAKE_USER = { uid: 'guest', email: 'guest@bhar.local', displayName: 'Guest' };

function storageKey(path) {
  return 'bhar_planner::' + path.join('/');
}

const listeners = new Map();

function readCollection(path) {
  try {
    return JSON.parse(localStorage.getItem(storageKey(path)) || '[]');
  } catch (e) {
    return [];
  }
}

function writeCollection(path, items) {
  localStorage.setItem(storageKey(path), JSON.stringify(items));
}

function notify(path) {
  const key = path.join('/');
  const set = listeners.get(key);
  if (!set) return;
  const items = readCollection(path);
  const snapshot = {
    docs: items.map(item => ({ id: item.id, data: () => item.data })),
    metadata: { fromCache: true }
  };
  set.forEach(cb => {
    try { cb(snapshot); } catch (e) { console.error(e); }
  });
}

function toPath(ref) {
  return Array.isArray(ref?.__path) ? ref.__path : [];
}

export function initializeApp() { return {}; }
export function getApps() { return []; }
export function getApp() { return {}; }
export function getFirestore() { return {}; }
export function getAuth() {
  return {
    currentUser: FAKE_USER,
    onAuthStateChanged(cb) {
      if (typeof cb === 'function') setTimeout(() => cb(FAKE_USER), 0);
      return () => {};
    }
  };
}

export function collection(db, ...segments) {
  return { __path: segments.map(String) };
}

export function doc(db, ...segments) {
  // supports doc(db, 'users', uid, 'kanban_tasks', id) or doc(collectionRef, id)
  if (segments.length === 1 && segments[0]?.__path) {
    // doc(collectionRef) not used
  }
  const path = segments.map(s => (s && s.__path) ? s.__path : String(s)).flat();
  return { __path: path };
}

export function query(ref, ...constraints) {
  return { __ref: ref, __constraints: constraints || [] };
}

export function orderBy(field, direction = 'asc') {
  return { type: 'orderBy', field, direction };
}

export function onSnapshot(q, cb, err) {
  const ref = q?.__ref || q;
  const path = toPath(ref);
  const key = path.join('/');
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key).add(cb);

  // initial
  setTimeout(() => {
    try {
      const items = readCollection(path);
      const sorted = [...items];
      // apply orderBy if present
      const constraints = q?.__constraints || [];
      const ob = constraints.find(c => c?.type === 'orderBy');
      if (ob) {
        sorted.sort((a, b) => {
          const av = a.data?.[ob.field];
          const bv = b.data?.[ob.field];
          if (av < bv) return ob.direction === 'desc' ? 1 : -1;
          if (av > bv) return ob.direction === 'desc' ? -1 : 1;
          return 0;
        });
      }
      cb({ docs: sorted.map(item => ({ id: item.id, data: () => item.data })), metadata: { fromCache: true } });
    } catch (e) {
      if (err) err(e);
    }
  }, 0);

  return () => {
    const set = listeners.get(key);
    if (set) set.delete(cb);
  };
}

export async function addDoc(ref, data) {
  const path = toPath(ref);
  const items = readCollection(path);
  const id = 'local_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  items.push({ id, data: { ...data } });
  writeCollection(path, items);
  notify(path);
  return { id };
}

export async function updateDoc(docRef, data) {
  const path = toPath(docRef);
  // path last segment is id
  const id = path[path.length - 1];
  const collPath = path.slice(0, -1);
  const items = readCollection(collPath);
  const idx = items.findIndex(it => it.id === id);
  if (idx >= 0) {
    items[idx].data = { ...items[idx].data, ...data };
    writeCollection(collPath, items);
    notify(collPath);
  }
  return true;
}

export async function deleteDoc(docRef) {
  const path = toPath(docRef);
  const id = path[path.length - 1];
  const collPath = path.slice(0, -1);
  const items = readCollection(collPath).filter(it => it.id !== id);
  writeCollection(collPath, items);
  notify(collPath);
  return true;
}

export function onAuthStateChanged(auth, cb) {
  if (typeof cb === 'function') setTimeout(() => cb(FAKE_USER), 0);
  return () => {};
}

export async function signInWithEmailAndPassword(auth, email, password) {
  return { user: FAKE_USER };
}

export async function signOut(auth) {
  return true;
}
