// Offline shim replacing Firebase SDK for the BHAR desktop app.
// Authentication is not required; a guest user is always signed in.
(function () {
  const fakeUser = { uid: 'guest', email: 'guest@bhar.local', displayName: 'Guest' };

  const authInstance = {
    currentUser: fakeUser,
    onAuthStateChanged(callback) {
      if (typeof callback === 'function') {
        setTimeout(() => callback(fakeUser), 0);
      }
      return function unsubscribe() {};
    },
    signOut() { return Promise.resolve(); },
    createUserWithEmailAndPassword() { return Promise.resolve({ user: fakeUser }); },
    signInWithEmailAndPassword() { return Promise.resolve({ user: fakeUser }); },
    sendPasswordResetEmail() { return Promise.resolve(); }
  };

  const firestoreInstance = function () {
    const docRef = { set() { return Promise.resolve(); }, get() { return Promise.resolve({ exists: false, data: () => ({}) }); }, update() { return Promise.resolve(); }, delete() { return Promise.resolve(); } };
    const collectionRef = { doc() { return docRef; }, add() { return Promise.resolve({ id: 'local' }); }, where() { return collectionRef; }, orderBy() { return collectionRef; }, onSnapshot(cb) { if (cb) setTimeout(() => cb({ docs: [], metadata: { fromCache: true } }), 0); return () => {}; } };
    return { collection() { return collectionRef; } };
  };

  window.firebase = {
    apps: [],
    initializeApp() { return {}; },
    auth() { return authInstance; },
    firestore() { return firestoreInstance(); }
  };
})();
