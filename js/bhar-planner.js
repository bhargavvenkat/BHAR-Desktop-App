/* ==========================================================================
   BHAR Planner — Firestore-backed Studio Kanban
   Compact AppFlowy-inspired board with real-time sync.
   ========================================================================== */

import { initializeApp, getApps, getApp } from './firebase-planner-shim.js';
import {
  getFirestore,
  collection,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  orderBy,
  onSnapshot
} from './firebase-planner-shim.js';
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut
} from './firebase-planner-shim.js';

if (window.gsap && window.Flip) {
  gsap.registerPlugin(Flip);
}

// ==========================================================================
// CONFIGURATION
// ==========================================================================
const firebaseConfig = window.APP_CONFIG?.firebase || null;

const COLUMNS = [
  { id: 'todo', title: 'To Do' },
  { id: 'doing', title: 'In Progress' },
  { id: 'done', title: 'Done' }
];

const COLUMN_IDS = COLUMNS.map(column => column.id);

const TYPE_LABELS = {
  task: 'Task',
  idea: 'Idea',
  meeting: 'Meeting',
  research: 'Research',
  admin: 'Admin',
  // Legacy studio categories, kept so older cards still render correctly.
  composition: 'Composition',
  practice: 'Practice',
  recording: 'Recording',
  production: 'Production'
};

const PRIORITY_LABELS = {
  high: 'High',
  medium: 'Medium',
  low: 'Low'
};

const SYNC_LABELS = {
  synced: 'Synced',
  saving: 'Saving…',
  error: 'Sync error',
  offline: 'Offline',
  connecting: 'Connecting…',
  signedout: 'Signed out'
};

const AUTH_ERRORS = {
  'auth/invalid-credential': 'Incorrect email or password. Please try again.',
  'auth/invalid-email': 'Please enter a valid email address.',
  'auth/user-not-found': 'No account exists for this email address.',
  'auth/wrong-password': 'Incorrect password. Please try again.',
  'auth/too-many-requests': 'Too many attempts. Please wait a moment and try again.',
  'auth/network-request-failed': 'Network error. Check your connection and try again.',
  'auth/operation-not-allowed': 'Email/password sign-in is not enabled for this Firebase project.',
  'auth/configuration-not-found': 'Firebase Authentication is not configured for this project.'
};

function authErrorMessage(error) {
  const code = error?.code || '';
  if (code.startsWith('auth/requests-from-referer')) {
    return 'This domain is not authorized for sign-in. Add it to the Firebase API key restrictions.';
  }
  return AUTH_ERRORS[code] || 'Could not sign in. Please try again.';
}

// ==========================================================================
// CARD DETAIL CONFIGURATION
// ==========================================================================
const TEAM_MEMBERS = [
  { name: 'Bhargav', role: 'Owner' },
  { name: 'Meera', role: 'Design' },
  { name: 'Arjun', role: 'Engineering' },
  { name: 'Sara', role: 'Research' }
];

const PROPERTY_TYPE_IDS = ['text', 'select', 'date', 'checkbox', 'url'];

const BLOCK_DEFS = [
  { type: 'paragraph', label: 'Text', hint: 'Plain body text', keywords: 'text paragraph body', icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="5" y1="7" x2="19" y2="7"/><line x1="5" y1="12" x2="19" y2="12"/><line x1="5" y1="17" x2="14" y2="17"/></svg>' },
  { type: 'h1', label: 'Heading 1', hint: 'Large section heading', keywords: 'h1 title heading large', icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 5v14M19 5v14M5 12h14"/></svg>' },
  { type: 'h2', label: 'Heading 2', hint: 'Medium section heading', keywords: 'h2 subtitle heading medium', icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M5 6v12M13 6v12M5 12h8"/><path d="M17 10a3 3 0 0 1 4 2.7c0 2-4 3.5-4 5.3h4" stroke-width="1.6"/></svg>' },
  { type: 'todo', label: 'To-do list', hint: 'Track a task with a checkbox', keywords: 'todo task checkbox check', icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"/><polyline points="8 12 11 15 16 9"/></svg>' },
  { type: 'bullet', label: 'Bulleted list', hint: 'Simple bullet point', keywords: 'bullet list ul point', icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><circle cx="6" cy="7" r="1.6"/><circle cx="6" cy="12" r="1.6"/><circle cx="6" cy="17" r="1.6"/><rect x="10" y="6" width="10" height="2" rx="1"/><rect x="10" y="11" width="10" height="2" rx="1"/><rect x="10" y="16" width="7" height="2" rx="1"/></svg>' },
  { type: 'code', label: 'Code block', hint: 'Monospaced code or snippet', keywords: 'code pre snippet monospace', icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 7 4 12 9 17"/><polyline points="15 7 20 12 15 17"/></svg>' },
  { type: 'callout', label: 'Callout', hint: 'Highlighted note or quote', keywords: 'callout quote note info highlight', icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 3l2.2 5.2L20 10l-5.8 1.8L12 17l-2.2-5.2L4 10l5.8-1.8z" stroke-linejoin="round"/></svg>' },
  { type: 'divider', label: 'Divider', hint: 'Horizontal rule', keywords: 'divider hr line separator', icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="4" y1="12" x2="20" y2="12"/></svg>' }
];

const BLOCK_TYPE_IDS = BLOCK_DEFS.map(block => block.type);

const PROPERTY_ICONS = {
  status: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none"/></svg>',
  priority: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M5 21V4"/><path d="M5 5h11l-2 4 2 4H5"/></svg>',
  type: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13l-7 7-9-9V4h7z"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"/></svg>',
  dueDate: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="4" y="5" width="16" height="15" rx="2.5"/><line x1="4" y1="10" x2="20" y2="10"/><line x1="8" y1="3" x2="8" y2="7"/><line x1="16" y1="3" x2="16" y2="7"/></svg>',
  assignee: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="8" r="3.4"/><path d="M5 20c0-3.3 3.1-5.5 7-5.5s7 2.2 7 5.5"/></svg>',
  tags: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><line x1="9" y1="4" x2="7" y2="20"/><line x1="17" y1="4" x2="15" y2="20"/><line x1="4" y1="9" x2="20" y2="9"/><line x1="3" y1="15" x2="19" y2="15"/></svg>',
  text: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="5" y1="7" x2="19" y2="7"/><line x1="5" y1="12" x2="19" y2="12"/><line x1="5" y1="17" x2="13" y2="17"/></svg>',
  select: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="12" rx="3"/><polyline points="8 12 11 15 16 9"/></svg>',
  date: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="4" y="5" width="16" height="15" rx="2.5"/><line x1="4" y1="10" x2="20" y2="10"/></svg>',
  checkbox: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"/><polyline points="8 12 11 15 16 9"/></svg>',
  url: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7L11.5 7"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.7"/></svg>'
};

// ==========================================================================
// STATE
// ==========================================================================
const state = {
  user: null,
  authResolved: false,
  firebaseError: false,
  tasks: [],
  tasksLoaded: false,
  filters: { search: '', type: '', priority: '' },
  draggedTaskId: null,
  compactView: false,
  activeInlineColumn: null,
  pendingWrites: 0,
  syncStatus: 'connecting',
  hasAnimatedBoard: false,
  drawerReturnFocus: null,
  // Card detail view
  activeTaskId: null,
  detailBlocks: [],
  detailSaveTimer: null,
  detailSaveQueue: {},
  detailReturnFocus: null,
  slashMenu: { open: false, blockId: null, query: '', index: 0 },
  mention: { open: false, start: -1, query: '', index: 0 },
  unsubTasks: null
};

// ==========================================================================
// DOM HELPERS
// ==========================================================================
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const escapeHtml = (value) => {
  if (value === null || value === undefined) return '';
  const div = document.createElement('div');
  div.textContent = String(value);
  return div.innerHTML;
};

const escapeAttr = (value) => escapeHtml(value).replace(/"/g, '&quot;');

const parseTags = (value) => Array.from(new Set(
  String(value || '')
    .split(',')
    .map(tag => tag.trim().replace(/^#+/, '').trim())
    .filter(Boolean)
)).slice(0, 10);

const uid = () => (window.crypto?.randomUUID
  ? window.crypto.randomUUID()
  : `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`);

function normalizeBlocks(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter(block => block && typeof block === 'object')
    .map(block => ({
      id: block.id || uid(),
      type: BLOCK_TYPE_IDS.includes(block.type) ? block.type : 'paragraph',
      content: typeof block.content === 'string' ? block.content : '',
      checked: block.checked === true
    }));
}

function normalizeCustomProperties(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter(property => property && typeof property.name === 'string' && PROPERTY_TYPE_IDS.includes(property.type))
    .map(property => ({
      id: property.id || uid(),
      name: property.name.trim() || 'Property',
      type: property.type,
      value: property.type === 'checkbox'
        ? property.value === true
        : (property.value == null ? '' : String(property.value)),
      options: Array.isArray(property.options) ? property.options.map(String) : []
    }));
}

function normalizeComments(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter(comment => comment && typeof comment.text === 'string')
    .map(comment => ({
      id: comment.id || uid(),
      author: typeof comment.author === 'string' && comment.author.trim() ? comment.author.trim() : 'You',
      text: comment.text,
      createdAt: comment.createdAt || isoNow()
    }));
}

const debounce = (fn, delay) => {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
};

const isoNow = () => new Date().toISOString();

const formatDateISO = (date) => date.toISOString().split('T')[0];

const isOverdue = (dateStr, status) => {
  if (!dateStr || status === 'done') return false;
  return dateStr < formatDateISO(new Date());
};

const formatDueDate = (dateStr) => {
  if (!dateStr) return '';
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const due = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(due.getTime())) return dateStr;

  const diffDays = Math.round((due - today) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Tomorrow';
  if (diffDays === -1) return 'Yesterday';

  const options = { month: 'short', day: 'numeric' };
  if (due.getFullYear() !== today.getFullYear()) options.year = 'numeric';
  return due.toLocaleDateString('en-US', options);
};

const setSyncStatus = (status) => {
  state.syncStatus = status;
  const el = $('#sync-status');
  const text = $('#sync-text');
  if (!el || !text) return;
  el.classList.remove('synced', 'saving', 'error', 'offline', 'connecting', 'signedout');
  el.classList.add(status);
  text.textContent = SYNC_LABELS[status] || 'Synced';
};

const setBtnLoading = (btn, loading) => {
  if (!btn) return;
  btn.disabled = loading;
  const text = btn.querySelector('.btn-text');
  const loader = btn.querySelector('.btn-loader');
  if (text) text.hidden = loading;
  if (loader) loader.hidden = !loading;
};

// ==========================================================================
// TOASTS
// ==========================================================================
function showToast(message, type = 'info') {
  let container = $('#toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    container.setAttribute('aria-live', 'polite');
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('toast-out');
    setTimeout(() => toast.remove(), 220);
  }, 3200);
}

// ==========================================================================
// FIREBASE INITIALIZATION
// ==========================================================================
let app = null;
let db = null;
let auth = null;

function initFirebase() {
  try {
    if (!firebaseConfig?.apiKey) return false;
    app = getApps().length ? getApp() : initializeApp(firebaseConfig);
    db = getFirestore(app);
    auth = getAuth(app);
    return true;
  } catch (error) {
    console.error('Firebase init error:', error);
    state.firebaseError = true;
    return false;
  }
}

function friendlyFirestoreError(error) {
  switch (error?.code) {
    case 'permission-denied':
      return 'Permission denied. Check your Firestore security rules.';
    case 'unavailable':
      return 'Network unavailable. Changes will sync when you reconnect.';
    case 'unauthenticated':
      return 'Your session expired. Please sign in again.';
    default:
      return error?.message || 'Something went wrong while saving.';
  }
}

async function persist(action) {
  state.pendingWrites += 1;
  setSyncStatus('saving');
  let failed = false;

  try {
    await action();
    return true;
  } catch (error) {
    failed = true;
    console.error('Firestore write error:', error);
    setSyncStatus('error');
    showToast(friendlyFirestoreError(error), 'error');
    return false;
  } finally {
    state.pendingWrites = Math.max(0, state.pendingWrites - 1);
    if (state.pendingWrites === 0 && state.user) {
      setSyncStatus(failed ? 'error' : 'synced');
    }
  }
}

// ==========================================================================
// AUTH
// ==========================================================================
function handleAuthChange(user) {
  state.authResolved = true;

  if (state.unsubTasks) {
    state.unsubTasks();
    state.unsubTasks = null;
  }

  state.user = user || null;
  state.tasksLoaded = !user;
  state.activeInlineColumn = null;

  if (!user) {
    state.tasks = [];
    closeEditorModal();
    closeCardDetail({ skipFlush: true });
    updateUserProfile();
    updateAuthGate();
    setSyncStatus('signedout');
    renderKanbanBoard();
    return;
  }

  updateUserProfile();
  updateAuthGate();
  setSyncStatus('connecting');
  renderKanbanBoard();
  subscribeToTasks(user.uid);
}

function subscribeToTasks(uid) {
  const tasksRef = collection(db, 'users', uid, 'kanban_tasks');
  const tasksQuery = query(tasksRef, orderBy('orderIndex', 'asc'));

  state.unsubTasks = onSnapshot(tasksQuery, (snapshot) => {
    state.tasks = snapshot.docs.map(docSnap => normalizeTask(docSnap.id, docSnap.data()));
    state.tasksLoaded = true;

    if (state.pendingWrites === 0) {
      setSyncStatus(snapshot.metadata.fromCache ? 'offline' : 'synced');
    }

    renderKanbanBoard();
    if (state.activeTaskId) syncDetailFromSnapshot();
  }, (error) => {
    console.error('Firestore listener error:', error);
    state.tasksLoaded = true;
    setSyncStatus('error');
    showToast(friendlyFirestoreError(error), 'error');
    renderKanbanBoard();
  });
}

function normalizeTask(id, data = {}) {
  const legacyTags = [data.keyOrRaga, data.instrument].filter(Boolean).map(String);
  const tags = Array.isArray(data.tags)
    ? data.tags.map(tag => String(tag))
    : legacyTags;

  return {
    ...data,
    id,
    title: typeof data.title === 'string' && data.title.trim() ? data.title.trim() : 'Untitled card',
    status: COLUMN_IDS.includes(data.status) ? data.status : 'todo',
    priority: ['high', 'medium', 'low'].includes(data.priority) ? data.priority : 'medium',
    type: data.type || 'task',
    dueDate: data.dueDate || null,
    tags: tags.map(tag => tag.trim()).filter(Boolean).slice(0, 10),
    assignee: typeof data.assignee === 'string' && data.assignee.trim() ? data.assignee.trim() : null,
    favorite: data.favorite === true,
    properties: normalizeCustomProperties(data.properties),
    comments: normalizeComments(data.comments),
    blocks: normalizeBlocks(data.blocks),
    description: data.description || null,
    orderIndex: Number.isFinite(Number(data.orderIndex)) ? Number(data.orderIndex) : 0
  };
}

function updateUserProfile() {
  const nameEl = $('#user-name');
  const emailEl = $('#user-email');
  const avatarEl = $('#user-avatar');
  if (!nameEl || !emailEl || !avatarEl) return;

  if (state.user) {
    const fallback = state.user.email ? state.user.email.split('@')[0] : 'Account';
    const name = state.user.displayName || fallback;
    nameEl.textContent = name;
    emailEl.textContent = state.user.email || 'Signed in';
    avatarEl.textContent = name.charAt(0).toUpperCase();
  } else {
    nameEl.textContent = 'Guest';
    emailEl.textContent = state.authResolved ? 'Not signed in' : 'Connecting…';
    avatarEl.textContent = 'B';
  }
}

function updateAuthGate() {
  const gate = $('#auth-gate');
  if (!gate) return;

  const signedIn = Boolean(state.user);
  const form = $('#planner-signin-form');
  const titleEl = $('#auth-gate-title');
  const textEl = $('#auth-gate-text');
  const errorEl = $('#planner-auth-error');

  gate.hidden = signedIn;
  $('#kanban-toolbar').hidden = !signedIn;
  $('#mobile-stage-tabs').hidden = !signedIn;
  $('#global-add-btn').disabled = !signedIn;
  $('#user-signout-btn').hidden = !signedIn;

  if (signedIn) return;

  if (errorEl) {
    errorEl.hidden = true;
    errorEl.textContent = '';
  }

  if (state.firebaseError) {
    titleEl.textContent = 'Firebase is not configured';
    textEl.textContent = 'Add your Firebase project settings to js/config.js to enable cloud sync.';
    form.hidden = true;
    return;
  }

  if (!state.authResolved) {
    titleEl.textContent = 'Connecting to your workspace';
    textEl.textContent = 'Checking your session…';
    form.hidden = true;
    return;
  }

  titleEl.textContent = 'Sign in to your studio board';
  textEl.textContent = 'Your cards are stored in Firestore and stay in sync across every device.';
  form.hidden = false;
}

function showAuthError(message) {
  const errorEl = $('#planner-auth-error');
  if (!errorEl) return;
  errorEl.textContent = message;
  errorEl.hidden = false;
}

function initAuthForm() {
  const form = $('#planner-signin-form');
  if (!form) return;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!auth) {
      showAuthError('Firebase is not configured. Add your project settings to js/config.js.');
      return;
    }

    const email = form.elements.namedItem('email').value.trim();
    const password = form.elements.namedItem('password').value;
    const submitBtn = $('#planner-signin-btn');

    if (!email || !password) {
      showAuthError('Enter your email and password to continue.');
      return;
    }

    const errorEl = $('#planner-auth-error');
    if (errorEl) errorEl.hidden = true;
    setBtnLoading(submitBtn, true);

    try {
      await signInWithEmailAndPassword(auth, email, password);
      form.reset();
    } catch (error) {
      console.error('Sign-in error:', error);
      showAuthError(authErrorMessage(error));
    } finally {
      setBtnLoading(submitBtn, false);
    }
  });

  form.addEventListener('input', () => {
    const errorEl = $('#planner-auth-error');
    if (errorEl && !errorEl.hidden) errorEl.hidden = true;
  });
}

// ==========================================================================
// INITIALIZATION
// ==========================================================================
function init() {
  state.compactView = localStorage.getItem('bharPlannerCompact') === '1';
  $('#kanban-view-toggle')?.classList.toggle('active', state.compactView);

  initGlobalActions();
  initAuthForm();
  initDetailView();
  updateUserProfile();
  updateAuthGate();
  setSyncStatus('connecting');
  renderKanbanBoard();
  animateEntrance();

  if (!initFirebase()) {
    state.authResolved = true;
    state.firebaseError = true;
    state.tasksLoaded = true;
    updateAuthGate();
    setSyncStatus('error');
    renderKanbanBoard();
    return;
  }

  onAuthStateChanged(auth, handleAuthChange);
}

function animateEntrance() {
  if (!window.gsap) return;

  // Only animate the sidebar on desktop. On tablet/mobile the sidebar is an
  // off-canvas drawer controlled by CSS transforms, and GSAP would otherwise
  // leave an inline transform behind that overrides the .open class.
  if (!isMobileLayout()) {
    gsap.from('.sidebar', {
      x: -16,
      autoAlpha: 0,
      duration: 0.35,
      ease: 'power2.out',
      clearProps: 'transform,opacity,visibility'
    });
  }

  gsap.from('.top-bar', {
    y: -10,
    autoAlpha: 0,
    duration: 0.32,
    ease: 'power2.out',
    clearProps: 'transform,opacity,visibility'
  });
}

function animateBoardOnce() {
  if (state.hasAnimatedBoard || !window.gsap) return;
  state.hasAnimatedBoard = true;
  requestAnimationFrame(() => {
    gsap.from('.kanban-column', {
      y: 10,
      autoAlpha: 0,
      duration: 0.3,
      stagger: 0.05,
      ease: 'power2.out'
    });
  });
}

// ==========================================================================
// GLOBAL ACTIONS & FILTERS
// ==========================================================================
function initGlobalActions() {
  // Add card
  $('#global-add-btn')?.addEventListener('click', () => openEditorModal());

  // Reset filters
  $('#clear-filters-btn')?.addEventListener('click', clearFilters);

  // Sidebar quick filters
  $$('.nav-filter-item').forEach(btn => {
    btn.addEventListener('click', () => {
      $$('.nav-filter-item').forEach(item => item.classList.remove('active'));
      btn.classList.add('active');

      const filter = btn.dataset.quickFilter;
      state.filters = { search: '', type: '', priority: '' };
      $('#filter-search').value = '';
      $('#filter-type').value = '';
      $('#filter-priority').value = '';

      if (filter === 'high') {
        state.filters.priority = 'high';
        $('#filter-priority').value = 'high';
      } else if (['task', 'idea', 'meeting', 'research', 'admin'].includes(filter)) {
        state.filters.type = filter;
        $('#filter-type').value = filter;
      }

      closeMobileSidebar();
      renderKanbanBoard();
    });
  });

  // Search & selects
  $('#filter-search')?.addEventListener('input', debounce(event => {
    state.filters.search = event.target.value.trim();
    renderKanbanBoard();
  }, 160));

  $('#filter-type')?.addEventListener('change', event => {
    state.filters.type = event.target.value;
    renderKanbanBoard();
  });

  $('#filter-priority')?.addEventListener('change', event => {
    state.filters.priority = event.target.value;
    renderKanbanBoard();
  });

  // Compact view
  $('#kanban-view-toggle')?.addEventListener('click', event => {
    state.compactView = !state.compactView;
    localStorage.setItem('bharPlannerCompact', state.compactView ? '1' : '0');
    event.currentTarget.classList.toggle('active', state.compactView);
    renderKanbanBoard();
  });

  // Mobile drawer
  $('#mobile-menu-btn')?.addEventListener('click', () => {
    if (isSidebarOpen()) {
      closeMobileSidebar();
    } else {
      openMobileSidebar();
    }
  });
  $('#sidebar-close-btn')?.addEventListener('click', () => closeMobileSidebar());
  $('#sidebar-backdrop')?.addEventListener('click', () => closeMobileSidebar());

  // Board nav item: close the drawer and reset any active filters
  $$('.nav-item[data-view="kanban"]').forEach(btn => {
    btn.addEventListener('click', () => {
      closeMobileSidebar();
      clearFilters();
    });
  });

  // Keep drawer state correct when rotating or resizing across the breakpoint.
  const mobileQuery = window.matchMedia('(max-width: 1024px)');
  const handleViewportChange = () => {
    if (!mobileQuery.matches) closeMobileSidebar();
    syncSidebarA11y();
  };
  if (mobileQuery.addEventListener) {
    mobileQuery.addEventListener('change', handleViewportChange);
  } else if (mobileQuery.addListener) {
    mobileQuery.addListener(handleViewportChange);
  }
  syncSidebarA11y();

  // Mobile stage navigation
  $$('.stage-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const column = document.querySelector(`.kanban-column[data-status="${tab.dataset.jumpStatus}"]`);
      if (!column) return;
      column.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      $$('.stage-tab').forEach(item => item.classList.remove('active'));
      tab.classList.add('active');
    });
  });

  // Sign out
  $('#user-signout-btn')?.addEventListener('click', async () => {
    if (!auth) return;
    try {
      await signOut(auth);
      showToast('Signed out.', 'info');
    } catch (error) {
      console.error('Sign-out error:', error);
      showToast('Could not sign out. Please try again.', 'error');
    }
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      if (handleDetailEscape()) {
        event.preventDefault();
        return;
      }
      closeEditorModal();
      closeMobileSidebar();
    }

    if (!(event.metaKey || event.ctrlKey)) return;

    if (event.key.toLowerCase() === 'k') {
      event.preventDefault();
      $('#filter-search')?.focus();
    }

    if (event.key.toLowerCase() === 'n') {
      event.preventDefault();
      if (state.user) openEditorModal();
    }
  });
}

function clearFilters() {
  state.filters = { search: '', type: '', priority: '' };
  $('#filter-search').value = '';
  $('#filter-type').value = '';
  $('#filter-priority').value = '';
  $$('.nav-filter-item').forEach(item => item.classList.remove('active'));
  $$('.nav-filter-item')[0]?.classList.add('active');
  renderKanbanBoard();
}

function isMobileLayout() {
  return window.matchMedia('(max-width: 1024px)').matches;
}

function isSidebarOpen() {
  return $('#sidebar')?.classList.contains('open') ?? false;
}

function syncSidebarA11y() {
  const sidebar = $('#sidebar');
  if (!sidebar) return;
  if (isMobileLayout()) {
    sidebar.setAttribute('aria-hidden', sidebar.classList.contains('open') ? 'false' : 'true');
  } else {
    sidebar.removeAttribute('aria-hidden');
  }
}

function openMobileSidebar() {
  if (!isMobileLayout()) return;

  const sidebar = $('#sidebar');
  if (!sidebar) return;

  state.drawerReturnFocus = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;

  sidebar.classList.add('open');
  $('#sidebar-backdrop')?.classList.add('open');
  document.body.classList.add('drawer-open');
  $('#mobile-menu-btn')?.setAttribute('aria-expanded', 'true');
  sidebar.setAttribute('aria-hidden', 'false');

  requestAnimationFrame(() => {
    $('#sidebar-close-btn')?.focus({ preventScroll: true });
  });
}

function closeMobileSidebar({ restoreFocus = true } = {}) {
  const sidebar = $('#sidebar');
  if (!sidebar) return;

  const wasOpen = sidebar.classList.contains('open');

  sidebar.classList.remove('open');
  $('#sidebar-backdrop')?.classList.remove('open');
  document.body.classList.remove('drawer-open');
  $('#mobile-menu-btn')?.setAttribute('aria-expanded', 'false');

  if (isMobileLayout()) {
    if (wasOpen && restoreFocus) {
      const target = state.drawerReturnFocus instanceof HTMLElement
        ? state.drawerReturnFocus
        : $('#mobile-menu-btn');
      target?.focus({ preventScroll: true });
    }
    sidebar.setAttribute('aria-hidden', 'true');
  } else {
    sidebar.removeAttribute('aria-hidden');
  }

  state.drawerReturnFocus = null;
}

// ==========================================================================
// STATS
// ==========================================================================
function updateStatsAndProgress() {
  const total = state.tasks.length;
  const completed = state.tasks.filter(task => task.status === 'done').length;
  const percent = total === 0 ? 0 : Math.round((completed / total) * 100);

  $('#sidebar-total-count').textContent = total;
  $('#progress-percent').textContent = `${percent}%`;
  $('#progress-fill').style.width = `${percent}%`;
  $('#progress-caption').textContent = `${completed} of ${total} cards done`;

  const counts = { todo: 0, doing: 0, done: 0 };
  state.tasks.forEach(task => { counts[task.status] = (counts[task.status] || 0) + 1; });
  $('#tab-count-todo').textContent = counts.todo;
  $('#tab-count-doing').textContent = counts.doing;
  $('#tab-count-done').textContent = counts.done;

  const hasFilters = Boolean(state.filters.search || state.filters.type || state.filters.priority);
  $('#clear-filters-btn').hidden = !hasFilters;
}

// ==========================================================================
// BOARD RENDERING
// ==========================================================================
function getFilteredTasks() {
  let tasks = [...state.tasks].sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
  const { search, type, priority } = state.filters;

  if (search) {
    const needle = search.toLowerCase();
    tasks = tasks.filter(task => {
      const haystack = [
        task.title,
        task.description,
        task.assignee,
        ...(task.tags || []),
        TYPE_LABELS[task.type] || task.type
      ].join(' ').toLowerCase();
      return haystack.includes(needle);
    });
  }

  if (type) tasks = tasks.filter(task => task.type === type);
  if (priority) tasks = tasks.filter(task => task.priority === priority);
  return tasks;
}

function renderKanbanBoard() {
  updateStatsAndProgress();

  const board = $('#kanban-board');
  if (!board) return;

  if (!state.user) {
    board.innerHTML = '';
    board.hidden = true;
    return;
  }

  const filteredTasks = getFilteredTasks();

  board.hidden = false;

  let flipState = null;
  try {
    flipState = Flip.getState('.kanban-card');
  } catch (error) {
    flipState = null;
  }

  board.innerHTML = COLUMNS.map(column => {
    const columnTasks = filteredTasks.filter(task => task.status === column.id);
    const isInlineOpen = state.activeInlineColumn === column.id;

    return `
      <section class="kanban-column" data-status="${column.id}" role="list" aria-label="${column.title}">
        <header class="kanban-column-header">
          <div class="column-title-group">
            <span class="column-indicator" aria-hidden="true"></span>
            <h2 class="column-title">${column.title}</h2>
            <span class="column-count">${state.tasksLoaded ? columnTasks.length : '…'}</span>
          </div>
          <div class="column-header-actions">
            <button class="column-quick-add-btn" type="button" data-add-status="${column.id}" title="Add a card to ${column.title}" aria-label="Add a card to ${column.title}">
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                <line x1="12" y1="5" x2="12" y2="19" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
                <line x1="5" y1="12" x2="19" y2="12" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
              </svg>
            </button>
          </div>
        </header>

        <div class="kanban-cards" data-status="${column.id}" role="listbox" aria-label="${column.title} cards">
          ${state.tasksLoaded ? columnTasks.map(task => renderTaskCard(task)).join('') : ''}
        </div>

        <div class="inline-add-wrapper">
          ${isInlineOpen ? `
            <form class="inline-add-form" data-status="${column.id}">
              <input type="text" class="inline-add-input" name="quickTitle" placeholder="Card title…" required maxlength="120" autofocus>
              <div class="inline-add-controls">
                <select name="quickPriority" class="form-select" aria-label="Priority">
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="low">Low</option>
                </select>
                <div class="inline-add-actions">
                  <button type="button" class="btn btn-ghost btn-sm inline-cancel-btn">Cancel</button>
                  <button type="submit" class="btn btn-primary btn-sm">Add</button>
                </div>
              </div>
            </form>
          ` : `
            <button class="inline-add-trigger" type="button" data-inline-trigger="${column.id}">
              <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
                <line x1="12" y1="5" x2="12" y2="19" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
                <line x1="5" y1="12" x2="19" y2="12" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
              </svg>
              <span>Add card</span>
            </button>
          `}
        </div>
      </section>
    `;
  }).join('');

  if (flipState) {
    try {
      Flip.from(flipState, {
        duration: 0.28,
        ease: 'power2.out',
        stagger: 0.015,
        absolute: false
      });
    } catch (error) {
      /* Flip is a progressive enhancement only. */
    }
  }

  bindBoardEvents();
  animateBoardOnce();
}

function renderTaskCard(task) {
  const isDone = task.status === 'done';
  const overdue = isOverdue(task.dueDate, task.status);

  const meta = [
    `<span class="meta-chip priority-${task.priority}"><span class="priority-dot"></span>${PRIORITY_LABELS[task.priority] || 'Medium'}</span>`,
    `<span class="meta-chip type-chip">${escapeHtml(TYPE_LABELS[task.type] || task.type)}</span>`
  ];

  if (task.dueDate) {
    meta.push(`
      <span class="meta-chip due-chip ${overdue ? 'overdue' : ''}">
        <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
          <rect x="4" y="5" width="16" height="15" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/>
          <line x1="4" y1="10" x2="20" y2="10" stroke="currentColor" stroke-width="2"/>
          <line x1="8" y1="3" x2="8" y2="7" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <line x1="16" y1="3" x2="16" y2="7" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
        <span>${escapeHtml(formatDueDate(task.dueDate))}</span>
      </span>
    `);
  }

  const tags = Array.isArray(task.tags) ? task.tags : [];
  const visibleTags = tags.slice(0, 2);
  const hiddenTagCount = tags.length - visibleTags.length;

  const tagChips = visibleTags
    .map(tag => `<span class="meta-chip tag-chip">#${escapeHtml(tag)}</span>`)
    .join('') +
    (hiddenTagCount > 0 ? `<span class="meta-chip tag-chip tag-more">+${hiddenTagCount}</span>` : '');

  const assignee = task.assignee
    ? `<span class="card-assignee" title="${escapeAttr(task.assignee)}" aria-label="Assigned to ${escapeAttr(task.assignee)}"><span class="assignee-avatar">${escapeHtml(task.assignee.charAt(0).toUpperCase())}</span></span>`
    : '';

  const footer = tagChips || assignee
    ? `<div class="card-footer"><div class="card-tags">${tagChips}</div>${assignee}</div>`
    : '';

  const tooltip = task.description ? escapeAttr(task.description) : '';

  return `
    <article class="kanban-card ${state.compactView ? 'compact' : ''} ${isDone ? 'completed-card' : ''}"
             draggable="true"
             data-task-id="${task.id}"
             role="listitem"
             tabindex="0"
             title="${tooltip}">
      <div class="card-main">
        <button class="card-check-btn ${isDone ? 'checked' : ''}"
                type="button"
                data-toggle-done="${task.id}"
                title="${isDone ? 'Move back to To Do' : 'Mark as done'}"
                aria-label="${isDone ? 'Mark as not done' : 'Mark as done'}">
          <svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true">
            <polyline points="20 6 9 17 4 12" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>

        <div class="card-content">
          <h3 class="card-title">${escapeHtml(task.title)}</h3>
          <div class="card-meta">${meta.join('')}</div>
          ${footer}
        </div>
      </div>

      <div class="card-actions">
        ${task.status !== 'todo' ? `<button class="move-step-btn" type="button" data-move-prev="${task.id}" title="Move left" aria-label="Move card left">←</button>` : ''}
        ${task.status !== 'done' ? `<button class="move-step-btn" type="button" data-move-next="${task.id}" title="Move right" aria-label="Move card right">→</button>` : ''}
        <span class="card-grip" data-no-open aria-hidden="true">
          <svg viewBox="0 0 24 24" width="14" height="14">
            <circle cx="9" cy="6" r="1.4" fill="currentColor"/><circle cx="15" cy="6" r="1.4" fill="currentColor"/>
            <circle cx="9" cy="12" r="1.4" fill="currentColor"/><circle cx="15" cy="12" r="1.4" fill="currentColor"/>
            <circle cx="9" cy="18" r="1.4" fill="currentColor"/><circle cx="15" cy="18" r="1.4" fill="currentColor"/>
          </svg>
        </span>
      </div>
    </article>
  `;
}

// ==========================================================================
// BOARD EVENTS
// ==========================================================================
function bindBoardEvents() {
  $$('.kanban-card').forEach(card => {
    card.addEventListener('dragstart', handleDragStart);
    card.addEventListener('dragend', handleDragEnd);

    card.addEventListener('click', event => {
      if (event.target.closest('button, .card-grip, [data-no-open]')) return;
      openCardDetail(card.dataset.taskId);
    });

    card.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        openCardDetail(card.dataset.taskId);
      }
    });
  });

  $$('.kanban-cards').forEach(zone => {
    zone.addEventListener('dragover', handleDragOver);
    zone.addEventListener('dragleave', handleDragLeave);
    zone.addEventListener('drop', handleDrop);
  });

  $$('[data-add-status]').forEach(btn => {
    btn.addEventListener('click', () => openEditorModal(null, btn.dataset.addStatus));
  });

  $$('[data-inline-trigger]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeInlineColumn = btn.dataset.inlineTrigger;
      renderKanbanBoard();
      requestAnimationFrame(() => $('.inline-add-input')?.focus());
    });
  });

  $$('.inline-cancel-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeInlineColumn = null;
      renderKanbanBoard();
    });
  });

  $$('.inline-add-form').forEach(form => {
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const title = form.elements.namedItem('quickTitle').value.trim();
      if (!title) return;

      await createQuickTask({
        title,
        status: form.dataset.status,
        priority: form.elements.namedItem('quickPriority').value
      });
    });
  });

  $$('[data-toggle-done]').forEach(btn => {
    btn.addEventListener('click', event => {
      event.stopPropagation();
      const task = state.tasks.find(item => item.id === btn.dataset.toggleDone);
      if (!task) return;
      moveTaskToColumn(task.id, task.status === 'done' ? 'todo' : 'done');
    });
  });

  $$('[data-move-prev]').forEach(btn => {
    btn.addEventListener('click', event => {
      event.stopPropagation();
      const task = state.tasks.find(item => item.id === btn.dataset.movePrev);
      if (!task) return;
      const index = COLUMN_IDS.indexOf(task.status);
      moveTaskToColumn(task.id, COLUMN_IDS[Math.max(0, index - 1)]);
    });
  });

  $$('[data-move-next]').forEach(btn => {
    btn.addEventListener('click', event => {
      event.stopPropagation();
      const task = state.tasks.find(item => item.id === btn.dataset.moveNext);
      if (!task) return;
      const index = COLUMN_IDS.indexOf(task.status);
      moveTaskToColumn(task.id, COLUMN_IDS[Math.min(COLUMN_IDS.length - 1, index + 1)]);
    });
  });
}

// ==========================================================================
// DRAG & DROP
// ==========================================================================
function handleDragStart(event) {
  const card = event.target.closest('.kanban-card');
  if (!card) return;
  state.draggedTaskId = card.dataset.taskId;
  card.classList.add('dragging');
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', state.draggedTaskId);
}

function handleDragEnd(event) {
  const card = event.target.closest('.kanban-card');
  if (card) card.classList.remove('dragging');
  $$('.kanban-column').forEach(column => column.classList.remove('drag-over'));
  $$('.drag-insertion-indicator').forEach(el => el.remove());
  state.draggedTaskId = null;
}

function handleDragOver(event) {
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';

  const dropzone = event.currentTarget;
  dropzone.closest('.kanban-column')?.classList.add('drag-over');

  $$('.drag-insertion-indicator', dropzone).forEach(el => el.remove());

  const cards = Array.from(dropzone.querySelectorAll('.kanban-card:not(.dragging)'));
  const afterCard = cards.find(card => {
    const rect = card.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2;
  });

  const indicator = document.createElement('div');
  indicator.className = 'drag-insertion-indicator';
  if (afterCard) {
    dropzone.insertBefore(indicator, afterCard);
  } else {
    dropzone.appendChild(indicator);
  }
}

function handleDragLeave(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) {
    event.currentTarget.closest('.kanban-column')?.classList.remove('drag-over');
    $$('.drag-insertion-indicator', event.currentTarget).forEach(el => el.remove());
  }
}

async function handleDrop(event) {
  event.preventDefault();

  const dropzone = event.currentTarget;
  dropzone.closest('.kanban-column')?.classList.remove('drag-over');
  $$('.drag-insertion-indicator', dropzone).forEach(el => el.remove());

  const taskId = state.draggedTaskId || event.dataTransfer.getData('text/plain');
  const newStatus = dropzone.dataset.status;
  const task = state.tasks.find(item => item.id === taskId);
  if (!task || !COLUMN_IDS.includes(newStatus)) return;

  const cards = Array.from(dropzone.querySelectorAll('.kanban-card:not(.dragging)'));
  const afterCard = cards.find(card => {
    const rect = card.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2;
  });

  const columnTasks = state.tasks
    .filter(item => item.status === newStatus && item.id !== taskId)
    .sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));

  let orderIndex = nextOrderIndex(newStatus);

  if (afterCard) {
    const afterIndex = columnTasks.findIndex(item => item.id === afterCard.dataset.taskId);
    if (afterIndex !== -1) {
      const afterTask = columnTasks[afterIndex];
      const beforeTask = afterIndex > 0 ? columnTasks[afterIndex - 1] : null;
      orderIndex = beforeTask
        ? (beforeTask.orderIndex + afterTask.orderIndex) / 2
        : (afterTask.orderIndex || 1024) - 512;
    }
  } else if (columnTasks.length) {
    orderIndex = (columnTasks[columnTasks.length - 1].orderIndex || 0) + 1024;
  }

  moveTaskToColumn(taskId, newStatus, orderIndex);
}

// ==========================================================================
// CARD DETAIL VIEW
// ==========================================================================
const cssEscape = (value) => (window.CSS?.escape
  ? window.CSS.escape(String(value))
  : String(value).replace(/["\\]/g, '\\$&'));

function getActiveTask() {
  return state.tasks.find(task => task.id === state.activeTaskId) || null;
}

function isDetailOpen() {
  const view = $('#card-detail-view');
  return Boolean(state.activeTaskId) && Boolean(view) && !view.hidden;
}

function currentUserName() {
  if (!state.user) return 'You';
  return state.user.displayName
    || (state.user.email ? state.user.email.split('@')[0] : 'You');
}

function initDetailView() {
  $('#detail-board-crumb')?.addEventListener('click', () => closeCardDetail());
  $('#detail-close-btn')?.addEventListener('click', () => closeCardDetail());
  $('#detail-favorite-btn')?.addEventListener('click', toggleDetailFavorite);
  $('#detail-delete-btn')?.addEventListener('click', deleteActiveCard);

  const title = $('#detail-title');
  title?.addEventListener('input', handleDetailTitleInput);
  title?.addEventListener('blur', finalizeDetailTitle);
  title?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      const first = state.detailBlocks[0];
      if (first) focusBlock(first.id);
    }
  });

  const properties = $('#detail-properties');
  properties?.addEventListener('click', handlePropertyClick);
  properties?.addEventListener('change', handlePropertyChange);
  properties?.addEventListener('input', handlePropertyNameInput);

  // Add-property popover
  $('#detail-add-property-btn')?.addEventListener('click', event => {
    event.stopPropagation();
    toggleAddPropertyPopover();
  });
  $('#new-property-type')?.addEventListener('change', event => {
    const wrap = $('#new-property-options-wrap');
    if (wrap) wrap.hidden = event.target.value !== 'select';
  });
  $('#new-property-cancel')?.addEventListener('click', closeAddPropertyPopover);
  $('#new-property-submit')?.addEventListener('click', addCustomProperty);
  $('#new-property-name')?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addCustomProperty();
    }
  });

  // Comments + mentions
  $('#detail-comment-form')?.addEventListener('submit', handleCommentSubmit);
  const commentInput = $('#detail-comment-input');
  commentInput?.addEventListener('input', handleMentionInput);
  commentInput?.addEventListener('keydown', handleMentionKeydown);
  commentInput?.addEventListener('blur', () => setTimeout(closeMentionMenu, 130));
  $('#mention-popover')?.addEventListener('mousedown', event => {
    const item = event.target.closest('[data-mention-name]');
    if (!item) return;
    event.preventDefault();
    insertMention(item.dataset.mentionName);
  });

  // Block editor
  const blocks = $('#blocks-editor');
  blocks?.addEventListener('input', handleBlockInput);
  blocks?.addEventListener('keydown', handleBlockKeydown);
  blocks?.addEventListener('change', handleBlockChange);

  // Slash menu items
  $('#slash-menu')?.addEventListener('mousedown', event => {
    const item = event.target.closest('[data-slash-type]');
    if (!item) return;
    event.preventDefault();
    applySlashCommand(item.dataset.slashType);
  });

  $('#detail-scroll')?.addEventListener('scroll', () => {
    closeSlashMenu();
    closeAddPropertyPopover();
  }, { passive: true });

  document.addEventListener('mousedown', event => {
    if (!event.target.closest('.detail-add-property-wrap')) closeAddPropertyPopover();
    if (!event.target.closest('.comment-form')) closeMentionMenu();
  });

  document.addEventListener('keydown', handleSlashKeydown);
}

// --------------------------------------------------------------------------
// Open / close / render
// --------------------------------------------------------------------------
function openCardDetail(taskId) {
  if (!state.user) return;

  const task = state.tasks.find(item => item.id === taskId);
  if (!task || state.activeTaskId === taskId) return;

  flushDetailSave();
  state.activeTaskId = taskId;
  state.detailReturnFocus = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;
  state.detailSaveQueue = {};
  clearTimeout(state.detailSaveTimer);
  state.detailSaveTimer = null;

  state.detailBlocks = task.blocks.length
    ? task.blocks.map(block => ({ ...block }))
    : [{ id: uid(), type: 'paragraph', content: task.description || '', checked: false }];

  renderDetail(task);

  const view = $('#card-detail-view');
  if (!view) return;
  view.hidden = false;
  view.removeAttribute('aria-hidden');
  document.body.classList.add('detail-open');
  closeMobileSidebar();
  const scroll = $('#detail-scroll');
  if (scroll) scroll.scrollTop = 0;

  if (window.matchMedia('(min-width: 641px)').matches) {
    requestAnimationFrame(() => $('#detail-title')?.focus());
  }
}

function closeCardDetail({ skipFlush = false } = {}) {
  if (!state.activeTaskId) return;
  if (!skipFlush) flushDetailSave();

  closeSlashMenu();
  closeMentionMenu();
  closeAddPropertyPopover();

  state.activeTaskId = null;
  state.detailBlocks = [];
  state.detailSaveQueue = {};
  clearTimeout(state.detailSaveTimer);
  state.detailSaveTimer = null;

  const view = $('#card-detail-view');
  if (view) view.hidden = true;
  document.body.classList.remove('detail-open');

  const target = state.detailReturnFocus;
  const returnTaskId = target?.dataset?.taskId || null;
  state.detailReturnFocus = null;

  // Re-render first so the focus target (the board card) exists again.
  renderKanbanBoard();

  const focusTarget = returnTaskId
    ? document.querySelector(`.kanban-card[data-task-id="${cssEscape(returnTaskId)}"]`)
    : target;
  if (focusTarget instanceof HTMLElement) focusTarget.focus({ preventScroll: true });
}

function handleDetailEscape() {
  if (!state.activeTaskId) return false;
  if (state.slashMenu.open) { closeSlashMenu(); return true; }
  if (state.mention.open) { closeMentionMenu(); return true; }
  if ($('#add-property-popover') && !$('#add-property-popover').hidden) {
    closeAddPropertyPopover();
    return true;
  }
  closeCardDetail();
  return true;
}

function renderDetail(task) {
  renderProperties(task);
  renderComments(task);
  renderBlocks();

  const titleEl = $('#detail-title');
  if (titleEl) {
    titleEl.textContent = task.title === 'Untitled card' ? '' : task.title;
    const crumb = $('#detail-title-crumb');
    if (crumb) crumb.textContent = task.title;
  }

  updateDetailChrome(task);

  const avatar = $('#detail-comment-avatar');
  if (avatar) avatar.textContent = currentUserName().charAt(0).toUpperCase();
}

function updateDetailChrome(task) {
  const crumb = $('#detail-status-crumb');
  if (crumb) {
    const column = COLUMNS.find(item => item.id === task.status);
    crumb.textContent = column ? column.title : 'To Do';
    crumb.dataset.status = task.status;
  }

  $$('#detail-properties [data-detail-status]').forEach(button => {
    button.classList.toggle('active', button.dataset.detailStatus === task.status);
  });

  updateFavoriteUI(task.favorite === true);
}

function updateFavoriteUI(active) {
  const button = $('#detail-favorite-btn');
  if (!button) return;
  button.classList.toggle('active', active);
  button.setAttribute('aria-pressed', String(active));
  button.setAttribute('aria-label', active ? 'Remove from favorites' : 'Add to favorites');
}

function syncDetailFromSnapshot() {
  const task = getActiveTask();
  if (!task) {
    closeCardDetail({ skipFlush: true });
    return;
  }

  updateDetailChrome(task);
  renderComments(task);

  const titleEl = $('#detail-title');
  if (titleEl && document.activeElement !== titleEl) {
    const nextTitle = task.title === 'Untitled card' ? '' : task.title;
    if (titleEl.textContent !== nextTitle) titleEl.textContent = nextTitle;
    const crumb = $('#detail-title-crumb');
    if (crumb) crumb.textContent = task.title;
  }
}

// --------------------------------------------------------------------------
// Persistence
// --------------------------------------------------------------------------
function queueDetailPatch(patch, { immediate = false } = {}) {
  if (!state.user || !state.activeTaskId) return;
  Object.assign(state.detailSaveQueue, patch);
  clearTimeout(state.detailSaveTimer);

  if (immediate) {
    flushDetailSave();
  } else {
    state.detailSaveTimer = setTimeout(() => flushDetailSave(), 550);
  }
}

async function flushDetailSave() {
  clearTimeout(state.detailSaveTimer);
  state.detailSaveTimer = null;

  const taskId = state.activeTaskId;
  const data = state.detailSaveQueue;
  state.detailSaveQueue = {};

  if (!taskId || !state.user || !db || !Object.keys(data).length) return;

  await persist(() => updateDoc(
    doc(db, 'users', state.user.uid, 'kanban_tasks', taskId),
    { ...data, updatedAt: isoNow() }
  ));
}

// --------------------------------------------------------------------------
// Title
// --------------------------------------------------------------------------
function handleDetailTitleInput() {
  const task = getActiveTask();
  const titleEl = $('#detail-title');
  if (!task || !titleEl) return;

  const value = titleEl.innerText.replace(/\n+/g, ' ').trim();
  task.title = value || 'Untitled card';

  const crumb = $('#detail-title-crumb');
  if (crumb) crumb.textContent = task.title;

  updateBoardCardTitle(task.id, task.title);
  queueDetailPatch({ title: task.title });
}

function finalizeDetailTitle() {
  const task = getActiveTask();
  const titleEl = $('#detail-title');
  if (!task || !titleEl) return;

  const value = titleEl.innerText.replace(/\n+/g, ' ').trim();
  if (!value) {
    titleEl.textContent = '';
    task.title = 'Untitled card';
    updateBoardCardTitle(task.id, task.title);
    const crumb = $('#detail-title-crumb');
    if (crumb) crumb.textContent = task.title;
    queueDetailPatch({ title: 'Untitled card' }, { immediate: true });
    return;
  }

  if (titleEl.textContent !== value) titleEl.textContent = value;
}

function updateBoardCardTitle(taskId, title) {
  const node = document.querySelector(
    `.kanban-card[data-task-id="${cssEscape(taskId)}"] .card-title`
  );
  if (!node) return;
  const star = node.querySelector('.card-star');
  node.textContent = title;
  if (star) node.prepend(star);
}

// --------------------------------------------------------------------------
// Properties
// --------------------------------------------------------------------------
function renderProperties(task) {
  const wrap = $('#detail-properties');
  if (!wrap) return;

  const statusPills = COLUMNS.map(column => `
    <button type="button"
            class="status-pill ${column.id === task.status ? 'active' : ''}"
            data-detail-status="${column.id}">
      <span class="status-dot status-dot-${column.id}"></span>${column.title}
    </button>
  `).join('');

  const priorityOptions = Object.entries(PRIORITY_LABELS).map(([value, label]) => `
    <option value="${value}" ${task.priority === value ? 'selected' : ''}>${label}</option>
  `).join('');

  const typeValues = ['task', 'idea', 'meeting', 'research', 'admin'];
  if (task.type && !typeValues.includes(task.type)) typeValues.push(task.type);
  const typeOptions = typeValues.map(value => `
    <option value="${escapeAttr(value)}" ${task.type === value ? 'selected' : ''}>${escapeHtml(TYPE_LABELS[value] || value)}</option>
  `).join('');

  wrap.innerHTML = `
    <div class="detail-property-row">
      <div class="detail-property-label"><span class="detail-property-icon">${PROPERTY_ICONS.status}</span><span>Status</span></div>
      <div class="detail-property-value"><div class="status-pills" role="group" aria-label="Status">${statusPills}</div></div>
    </div>

    <div class="detail-property-row">
      <div class="detail-property-label"><span class="detail-property-icon">${PROPERTY_ICONS.priority}</span><span>Priority</span></div>
      <div class="detail-property-value">
        <select class="property-value-input property-select" data-detail-field="priority" aria-label="Priority">
          ${priorityOptions}
        </select>
      </div>
    </div>

    <div class="detail-property-row">
      <div class="detail-property-label"><span class="detail-property-icon">${PROPERTY_ICONS.type}</span><span>Category</span></div>
      <div class="detail-property-value">
        <select class="property-value-input property-select" data-detail-field="type" aria-label="Category">
          ${typeOptions}
        </select>
      </div>
    </div>

    <div class="detail-property-row">
      <div class="detail-property-label"><span class="detail-property-icon">${PROPERTY_ICONS.dueDate}</span><span>Due date</span></div>
      <div class="detail-property-value">
        <input type="date" class="property-value-input" data-detail-field="dueDate" value="${escapeAttr(task.dueDate || '')}" aria-label="Due date">
      </div>
    </div>

    <div class="detail-property-row">
      <div class="detail-property-label"><span class="detail-property-icon">${PROPERTY_ICONS.assignee}</span><span>Assignee</span></div>
      <div class="detail-property-value">
        <input type="text" class="property-value-input" data-detail-field="assignee" value="${escapeAttr(task.assignee || '')}" placeholder="Unassigned" maxlength="80" aria-label="Assignee">
      </div>
    </div>

    <div class="detail-property-row">
      <div class="detail-property-label"><span class="detail-property-icon">${PROPERTY_ICONS.tags}</span><span>Tags</span></div>
      <div class="detail-property-value">
        <input type="text" class="property-value-input" data-detail-field="tags" value="${escapeAttr((task.tags || []).join(', '))}" placeholder="Comma-separated tags" maxlength="160" aria-label="Tags">
      </div>
    </div>
  `;

  task.properties.forEach(property => {
    const icon = PROPERTY_ICONS[property.type] || PROPERTY_ICONS.text;
    wrap.insertAdjacentHTML('beforeend', `
      <div class="detail-property-row custom-property" data-property-id="${escapeAttr(property.id)}">
        <div class="detail-property-label">
          <span class="detail-property-icon">${icon}</span>
          <input type="text" class="property-name-input" data-property-name="${escapeAttr(property.id)}" value="${escapeAttr(property.name)}" maxlength="60" aria-label="Property name">
        </div>
        <div class="detail-property-value">
          ${customPropertyControl(property)}
          <button type="button" class="property-remove-btn" data-remove-property="${escapeAttr(property.id)}" title="Remove property" aria-label="Remove ${escapeAttr(property.name)}">&times;</button>
        </div>
      </div>
    `);
  });
}

function customPropertyControl(property) {
  const attrs = `data-custom-property="${escapeAttr(property.id)}"`;

  switch (property.type) {
    case 'checkbox':
      return `
        <label class="property-checkbox">
          <input type="checkbox" ${attrs} ${property.value === true ? 'checked' : ''}>
          <span>${property.value === true ? 'Done' : 'Not done'}</span>
        </label>`;
    case 'date':
      return `<input type="date" class="property-value-input" ${attrs} value="${escapeAttr(property.value || '')}" aria-label="${escapeAttr(property.name)}">`;
    case 'url':
      return `<input type="url" class="property-value-input" ${attrs} value="${escapeAttr(property.value || '')}" placeholder="https://" aria-label="${escapeAttr(property.name)}">`;
    case 'select':
      return `
        <select class="property-value-input property-select" ${attrs} aria-label="${escapeAttr(property.name)}">
          <option value="">Select…</option>
          ${(property.options || []).map(option => `
            <option value="${escapeAttr(option)}" ${property.value === option ? 'selected' : ''}>${escapeHtml(option)}</option>
          `).join('')}
        </select>`;
    default:
      return `<input type="text" class="property-value-input" ${attrs} value="${escapeAttr(property.value || '')}" placeholder="Empty" aria-label="${escapeAttr(property.name)}">`;
  }
}

function handlePropertyClick(event) {
  const statusButton = event.target.closest('[data-detail-status]');
  if (statusButton) {
    setDetailStatus(statusButton.dataset.detailStatus);
    return;
  }

  const removeButton = event.target.closest('[data-remove-property]');
  if (removeButton) {
    removeCustomProperty(removeButton.dataset.removeProperty);
  }
}

function handlePropertyChange(event) {
  const task = getActiveTask();
  if (!task) return;

  const customId = event.target.dataset.customProperty;
  if (customId) {
    const property = task.properties.find(item => item.id === customId);
    if (!property) return;

    if (property.type === 'checkbox') {
      property.value = event.target.checked;
      const label = event.target.parentElement?.querySelector('span');
      if (label) label.textContent = event.target.checked ? 'Done' : 'Not done';
    } else {
      property.value = event.target.value;
    }

    queueDetailPatch({ properties: task.properties.map(item => ({ ...item })) });
    return;
  }

  const field = event.target.dataset.detailField;
  if (!field) return;

  switch (field) {
    case 'priority':
      task.priority = event.target.value;
      break;
    case 'type':
      task.type = event.target.value;
      break;
    case 'dueDate':
      task.dueDate = event.target.value || null;
      break;
    case 'assignee':
      task.assignee = event.target.value.trim() || null;
      break;
    case 'tags':
      task.tags = parseTags(event.target.value);
      event.target.value = task.tags.join(', ');
      break;
    default:
      return;
  }

  queueDetailPatch({ [field]: task[field] });
  renderKanbanBoard();
}

function handlePropertyNameInput(event) {
  const id = event.target.dataset.propertyName;
  if (!id) return;

  const task = getActiveTask();
  if (!task) return;

  const property = task.properties.find(item => item.id === id);
  if (!property) return;

  property.name = event.target.value.trim() || 'Property';
  queueDetailPatch({ properties: task.properties.map(item => ({ ...item })) });
}

function removeCustomProperty(id) {
  const task = getActiveTask();
  if (!task) return;

  task.properties = task.properties.filter(property => property.id !== id);
  renderProperties(task);
  queueDetailPatch({ properties: task.properties.map(item => ({ ...item })) }, { immediate: true });
}

function toggleAddPropertyPopover() {
  const popover = $('#add-property-popover');
  if (!popover) return;

  const willOpen = popover.hidden;
  popover.hidden = !willOpen;
  if (!willOpen) return;

  const name = $('#new-property-name');
  const type = $('#new-property-type');
  const options = $('#new-property-options');
  const optionsWrap = $('#new-property-options-wrap');

  if (name) name.value = '';
  if (type) type.value = 'text';
  if (options) options.value = '';
  if (optionsWrap) optionsWrap.hidden = true;

  requestAnimationFrame(() => name?.focus());
}

function closeAddPropertyPopover() {
  const popover = $('#add-property-popover');
  if (popover) popover.hidden = true;
}

function addCustomProperty() {
  const task = getActiveTask();
  if (!task) return;

  const nameInput = $('#new-property-name');
  const typeInput = $('#new-property-type');
  const optionsInput = $('#new-property-options');
  if (!nameInput || !typeInput) return;

  const name = nameInput.value.trim();
  if (!name) {
    nameInput.focus();
    return;
  }

  const type = typeInput.value;
  const options = type === 'select'
    ? Array.from(new Set(String(optionsInput?.value || '').split(',').map(option => option.trim()).filter(Boolean)))
    : [];

  task.properties.push({
    id: uid(),
    name,
    type,
    value: type === 'checkbox' ? false : '',
    options
  });

  closeAddPropertyPopover();
  renderProperties(task);
  queueDetailPatch({ properties: task.properties.map(item => ({ ...item })) }, { immediate: true });
}

async function setDetailStatus(status) {
  const task = getActiveTask();
  if (!task || !state.user || !COLUMN_IDS.includes(status) || task.status === status) return;

  const previous = task.status;
  task.status = status;

  updateDetailChrome(task);
  renderKanbanBoard();

  await moveTaskToColumn(task.id, status);

  const fresh = getActiveTask();
  if (fresh && fresh.status !== status) {
    fresh.status = previous;
    updateDetailChrome(fresh);
    renderKanbanBoard();
  }
}

async function toggleDetailFavorite() {
  const task = getActiveTask();
  if (!task) return;

  task.favorite = !task.favorite;
  updateFavoriteUI(task.favorite);
  queueDetailPatch({ favorite: task.favorite }, { immediate: true });
}

async function deleteActiveCard() {
  const task = getActiveTask();
  if (!task || !state.user) return;
  if (!window.confirm('Delete this card permanently? This cannot be undone.')) return;

  const ok = await persist(() => deleteDoc(
    doc(db, 'users', state.user.uid, 'kanban_tasks', task.id)
  ));

  if (ok) {
    showToast('Card deleted.', 'info');
    closeCardDetail({ skipFlush: true });
    renderKanbanBoard();
  }
}

// --------------------------------------------------------------------------
// Comments
// --------------------------------------------------------------------------
function renderComments(task) {
  const list = $('#detail-comment-list');
  if (!list) return;

  const comments = (task.comments || [])
    .slice()
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

  const count = $('#detail-comment-count');
  if (count) count.textContent = comments.length;

  if (!comments.length) {
    list.innerHTML = '<p class="comment-empty">No comments yet. Start the conversation below.</p>';
    return;
  }

  list.innerHTML = comments.map(comment => `
    <article class="comment-item">
      <span class="comment-avatar" aria-hidden="true">${escapeHtml(comment.author.charAt(0).toUpperCase())}</span>
      <div class="comment-body">
        <div class="comment-meta">
          <span class="comment-author">${escapeHtml(comment.author)}</span>
          <time datetime="${escapeAttr(comment.createdAt)}">${escapeHtml(formatCommentTime(comment.createdAt))}</time>
        </div>
        <p class="comment-text">${renderCommentText(comment.text)}</p>
      </div>
    </article>
  `).join('');
}

function renderCommentText(text) {
  return escapeHtml(text).replace(/@([A-Za-z][\w.-]*)/g, '<span class="mention-token">@$1</span>');
}

function formatCommentTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const diff = Date.now() - date.getTime();

  if (diff < 60000) return 'Just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;

  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

function handleCommentSubmit(event) {
  event.preventDefault();

  const task = getActiveTask();
  const input = $('#detail-comment-input');
  if (!task || !input) return;

  const text = input.value.trim();
  if (!text) {
    input.focus();
    return;
  }

  task.comments.push({
    id: uid(),
    author: currentUserName(),
    text,
    createdAt: isoNow()
  });

  input.value = '';
  closeMentionMenu();
  renderComments(task);
  queueDetailPatch({ comments: task.comments.map(comment => ({ ...comment })) }, { immediate: true });
  input.focus();
}

function getMentionMatches() {
  const input = $('#detail-comment-input');
  if (!input) return [];

  const caret = input.selectionStart ?? input.value.length;
  const match = input.value.slice(0, caret).match(/(^|\s)@([\w.-]*)$/);
  if (!match) return [];

  const query = match[2].toLowerCase();
  return TEAM_MEMBERS.filter(member =>
    member.name.toLowerCase().startsWith(query)
    || member.role.toLowerCase().includes(query)
  );
}

function handleMentionInput() {
  const input = $('#detail-comment-input');
  if (!input) return;

  const matches = getMentionMatches();
  if (!matches.length) {
    closeMentionMenu();
    return;
  }

  const caret = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, caret);
  const match = before.match(/(^|\s)@([\w.-]*)$/);
  if (!match) {
    closeMentionMenu();
    return;
  }

  state.mention = {
    open: true,
    start: caret - match[2].length - 1,
    query: match[2].toLowerCase(),
    index: 0
  };
  renderMentionMenu(matches);
}

function renderMentionMenu(members) {
  const popover = $('#mention-popover');
  if (!popover) return;

  popover.innerHTML = members.map((member, index) => `
    <button type="button" role="option" aria-selected="${index === state.mention.index}" class="mention-item ${index === state.mention.index ? 'active' : ''}" data-mention-name="${escapeAttr(member.name)}">
      <span class="mention-avatar">${escapeHtml(member.name.charAt(0).toUpperCase())}</span>
      <span class="mention-copy">
        <span class="mention-name">${escapeHtml(member.name)}</span>
        <span class="mention-role">${escapeHtml(member.role)}</span>
      </span>
    </button>
  `).join('');

  popover.hidden = false;
}

function handleMentionKeydown(event) {
  if (!state.mention.open) return;

  const members = getMentionMatches();
  if (!members.length) return;

  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    state.mention.index = (state.mention.index + delta + members.length) % members.length;
    renderMentionMenu(members);
  } else if (event.key === 'Enter' || event.key === 'Tab') {
    event.preventDefault();
    insertMention(members[state.mention.index].name);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closeMentionMenu();
  }
}

function insertMention(name) {
  const input = $('#detail-comment-input');
  if (!input || !state.mention.open) return;

  const caret = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, state.mention.start);
  const after = input.value.slice(caret);
  const inserted = `@${name} `;

  input.value = `${before}${inserted}${after}`;
  const cursor = before.length + inserted.length;
  input.setSelectionRange(cursor, cursor);
  closeMentionMenu();
  input.focus();
}

function closeMentionMenu() {
  state.mention = { open: false, start: -1, query: '', index: 0 };
  const popover = $('#mention-popover');
  if (popover) {
    popover.hidden = true;
    popover.innerHTML = '';
  }
}

// --------------------------------------------------------------------------
// Block editor
// --------------------------------------------------------------------------
function createBlock(type = 'paragraph', content = '') {
  return {
    id: uid(),
    type: BLOCK_TYPE_IDS.includes(type) ? type : 'paragraph',
    content,
    checked: false
  };
}

function plainBlocks() {
  return state.detailBlocks.map(({ id, type, content, checked }) => ({ id, type, content, checked }));
}

// Persist the block list and mirror it onto the live task immediately so the
// card stays consistent even before the Firestore snapshot round-trips.
function saveBlocks() {
  const blocks = plainBlocks();
  const task = getActiveTask();
  if (task) task.blocks = blocks.map(block => ({ ...block }));
  queueDetailPatch({ blocks });
}

function renderBlocks() {
  const wrap = $('#blocks-editor');
  if (!wrap) return;

  if (!state.detailBlocks.length) state.detailBlocks.push(createBlock());

  wrap.innerHTML = '';
  state.detailBlocks.forEach(block => wrap.appendChild(createBlockElement(block)));
}

function createBlockElement(block) {
  const wrapper = document.createElement('div');
  wrapper.className = `block block-${block.type}${block.checked ? ' block-done' : ''}`;
  wrapper.dataset.blockId = block.id;
  wrapper.dataset.type = block.type;

  if (block.type === 'divider') {
    wrapper.tabIndex = 0;
    wrapper.setAttribute('role', 'separator');
    wrapper.innerHTML = '<hr class="block-hr">';
    return wrapper;
  }

  if (block.type === 'todo') {
    wrapper.innerHTML = `
      <label class="block-todo">
        <input type="checkbox" class="block-checkbox" ${block.checked ? 'checked' : ''} aria-label="Mark to-do complete">
        <span class="block-content" contenteditable="true" data-placeholder="To-do"></span>
      </label>`;
  } else if (block.type === 'bullet') {
    wrapper.innerHTML = `
      <div class="block-bullet">
        <span class="bullet-marker" aria-hidden="true"></span>
        <span class="block-content" contenteditable="true" data-placeholder="List item"></span>
      </div>`;
  } else if (block.type === 'code') {
    wrapper.innerHTML = '<pre class="block-content block-code" contenteditable="true" data-placeholder="Code"></pre>';
  } else if (block.type === 'callout') {
    wrapper.innerHTML = `
      <div class="block-callout">
        <span class="callout-icon" aria-hidden="true">&#128161;</span>
        <span class="block-content" contenteditable="true" data-placeholder="Callout"></span>
      </div>`;
  } else {
    const tag = block.type === 'h1' ? 'h1' : block.type === 'h2' ? 'h2' : 'div';
    wrapper.innerHTML = `<${tag} class="block-content" contenteditable="true" data-placeholder="${blockPlaceholder(block.type)}"></${tag}>`;
  }

  const content = wrapper.querySelector('.block-content');
  if (content) content.textContent = block.content || '';
  return wrapper;
}

function blockPlaceholder(type) {
  switch (type) {
    case 'h1': return 'Heading 1';
    case 'h2': return 'Heading 2';
    case 'code': return 'Code';
    case 'callout': return 'Callout';
    default: return "Type '/' to insert a block, or start typing";
  }
}

function handleBlockInput(event) {
  const contentEl = event.target.closest('.block-content');
  if (!contentEl) return;

  const wrapper = contentEl.closest('.block');
  const block = state.detailBlocks.find(item => item.id === wrapper?.dataset.blockId);
  if (!block) return;

  block.content = contentEl.innerText.replace(/\u00a0/g, ' ');
  saveBlocks();
  updateSlashMenuFromCaret(block, contentEl);
}

function handleBlockKeydown(event) {
  if (state.slashMenu.open) return;

  const wrapper = event.target.closest('.block');
  if (!wrapper) return;

  const block = state.detailBlocks.find(item => item.id === wrapper.dataset.blockId);
  if (!block) return;

  if (event.key === 'Enter' && !event.shiftKey && block.type !== 'divider') {
    event.preventDefault();
    insertBlockAfter(block.id);
    return;
  }

  if (event.key !== 'Backspace') return;

  if (block.type === 'divider') {
    event.preventDefault();
    removeBlock(block.id);
    return;
  }

  const contentEl = event.target.closest('.block-content');
  if (!contentEl) return;

  const text = contentEl.innerText.replace(/\u00a0/g, '');
  if (text.length !== 0) return;

  const index = state.detailBlocks.findIndex(item => item.id === block.id);
  if (index <= 0) return;

  event.preventDefault();
  removeBlock(block.id);
}

function handleBlockChange(event) {
  if (!event.target.matches('.block-checkbox')) return;

  const wrapper = event.target.closest('.block');
  const block = state.detailBlocks.find(item => item.id === wrapper?.dataset.blockId);
  if (!block) return;

  block.checked = event.target.checked;
  wrapper.classList.toggle('block-done', block.checked);
  saveBlocks();
}

function insertBlockAfter(blockId) {
  const index = state.detailBlocks.findIndex(item => item.id === blockId);
  if (index < 0) return;

  const block = createBlock('paragraph');
  state.detailBlocks.splice(index + 1, 0, block);
  renderBlocks();
  saveBlocks();
  requestAnimationFrame(() => focusBlock(block.id));
}

function removeBlock(blockId) {
  const index = state.detailBlocks.findIndex(item => item.id === blockId);
  if (index < 0) return;

  const previousId = state.detailBlocks[index - 1]?.id || null;
  state.detailBlocks.splice(index, 1);

  if (!state.detailBlocks.length) state.detailBlocks.push(createBlock());

  renderBlocks();
  saveBlocks();

  const targetId = previousId || state.detailBlocks[0].id;
  requestAnimationFrame(() => focusBlock(targetId));
}

function focusBlock(blockId) {
  const wrapper = document.querySelector(`.block[data-block-id="${cssEscape(blockId)}"]`);
  if (!wrapper) return;

  const content = wrapper.querySelector('.block-content');
  if (!content) {
    wrapper.focus();
    return;
  }

  content.focus();
  const range = document.createRange();
  range.selectNodeContents(content);
  range.collapse(false);
  const selection = window.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(range);
}

// --------------------------------------------------------------------------
// Slash command menu
// --------------------------------------------------------------------------
function getSlashItems(query) {
  const needle = String(query || '').toLowerCase();
  if (!needle) return BLOCK_DEFS;
  return BLOCK_DEFS.filter(item =>
    item.label.toLowerCase().includes(needle)
    || item.type.includes(needle)
    || item.keywords.includes(needle)
  );
}

function updateSlashMenuFromCaret(block, contentEl) {
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount) {
    closeSlashMenu();
    return;
  }

  const range = selection.getRangeAt(0);
  if (!contentEl.contains(range.startContainer)) {
    closeSlashMenu();
    return;
  }

  const preRange = range.cloneRange();
  preRange.selectNodeContents(contentEl);
  preRange.setEnd(range.endContainer, range.endOffset);
  const before = preRange.toString();
  const match = before.match(/(?:^|\s)\/([\w-]*)$/);

  if (!match) {
    closeSlashMenu();
    return;
  }

  const query = match[1].toLowerCase();
  const items = getSlashItems(query);
  if (!items.length) {
    closeSlashMenu();
    return;
  }

  const caretRect = range.getBoundingClientRect();
  const blockRect = contentEl.getBoundingClientRect();
  const anchor = caretRect && (caretRect.width || caretRect.height) ? caretRect : blockRect;

  state.slashMenu = {
    open: true,
    blockId: block.id,
    query,
    index: 0,
    x: anchor.left,
    y: anchor.bottom + 6
  };
  renderSlashMenu();
}

function renderSlashMenu() {
  const menu = $('#slash-menu');
  if (!menu) return;

  const items = getSlashItems(state.slashMenu.query);
  if (!items.length) {
    closeSlashMenu();
    return;
  }

  state.slashMenu.index = Math.min(state.slashMenu.index, items.length - 1);

  menu.innerHTML = items.map((item, index) => `
    <button type="button" role="option" aria-selected="${index === state.slashMenu.index}" class="slash-item ${index === state.slashMenu.index ? 'active' : ''}" data-slash-type="${item.type}">
      <span class="slash-item-icon">${item.icon}</span>
      <span class="slash-item-copy">
        <span class="slash-item-label">${item.label}</span>
        <span class="slash-item-hint">${item.hint}</span>
      </span>
    </button>
  `).join('');

  menu.hidden = false;

  const width = 286;
  const menuHeight = menu.offsetHeight || 280;
  const x = state.slashMenu.x ?? 24;
  const y = state.slashMenu.y ?? 120;
  const left = Math.max(12, Math.min(x, window.innerWidth - width - 12));
  const top = y + menuHeight + 16 > window.innerHeight
    ? Math.max(12, y - menuHeight - 40)
    : y;

  menu.style.width = `${width}px`;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function closeSlashMenu() {
  state.slashMenu = { open: false, blockId: null, query: '', index: 0 };
  const menu = $('#slash-menu');
  if (menu) {
    menu.hidden = true;
    menu.innerHTML = '';
  }
}

function handleSlashKeydown(event) {
  if (!state.slashMenu.open) return;

  const items = getSlashItems(state.slashMenu.query);
  if (!items.length) return;

  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    state.slashMenu.index = (state.slashMenu.index + delta + items.length) % items.length;
    renderSlashMenu();
  } else if (event.key === 'Enter' || event.key === 'Tab') {
    event.preventDefault();
    applySlashCommand(items[state.slashMenu.index].type);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closeSlashMenu();
  }
}

function applySlashCommand(type) {
  const { blockId } = state.slashMenu;
  const block = state.detailBlocks.find(item => item.id === blockId);
  closeSlashMenu();
  if (!block) return;

  block.content = block.content
    .replace(/(^|\s)\/[\w-]*$/, '$1')
    .replace(/\s+$/, '');
  block.type = type;
  if (type === 'divider') block.content = '';

  renderBlocks();
  saveBlocks();

  requestAnimationFrame(() => focusBlock(block.id));
}

// ==========================================================================
// TASK MUTATIONS
// ==========================================================================
function nextOrderIndex(status) {
  const max = state.tasks
    .filter(task => task.status === status)
    .reduce((highest, task) => Math.max(highest, task.orderIndex || 0), 0);
  return max + 1024;
}

async function moveTaskToColumn(taskId, newStatus, customOrderIndex = null) {
  if (!state.user || !COLUMN_IDS.includes(newStatus)) return;

  const task = state.tasks.find(item => item.id === taskId);
  if (!task) return;

  const orderIndex = customOrderIndex !== null ? customOrderIndex : nextOrderIndex(newStatus);

  await persist(() => updateDoc(
    doc(db, 'users', state.user.uid, 'kanban_tasks', taskId),
    {
      status: newStatus,
      orderIndex,
      updatedAt: isoNow()
    }
  ));
}

async function createQuickTask({ title, status = 'todo', priority = 'medium' }) {
  if (!state.user) return;

  const data = {
    title,
    type: 'task',
    priority,
    status,
    dueDate: null,
    tags: [],
    assignee: null,
    description: null,
    orderIndex: nextOrderIndex(status),
    createdAt: isoNow(),
    updatedAt: isoNow()
  };

  const ok = await persist(() => addDoc(collection(db, 'users', state.user.uid, 'kanban_tasks'), data));

  if (ok) {
    state.activeInlineColumn = null;
    renderKanbanBoard();
  }
}

// ==========================================================================
// CARD EDITOR
// ==========================================================================
function openEditorModal(taskId = null, defaultStatus = 'todo') {
  if (!state.user) {
    showToast('Sign in to add cards to your board.', 'info');
    return;
  }

  const template = $('#editor-modal-template');
  const container = $('#modals-container');
  if (!template || !container) return;

  // Open only one editor at a time.
  $$('#modals-container .modal-overlay').forEach(modal => modal.remove());

  const isEdit = Boolean(taskId);
  const task = isEdit ? state.tasks.find(item => item.id === taskId) : null;
  const fragment = template.content.cloneNode(true);
  const overlay = fragment.querySelector('.modal-overlay');
  const form = fragment.querySelector('#editor-form');
  const deleteBtn = fragment.querySelector('#editor-delete-btn');
  const cancelBtn = fragment.querySelector('#editor-cancel-btn');
  const closeBtn = fragment.querySelector('.modal-close');
  const titleLabel = fragment.querySelector('#editor-modal-title');

  if (!overlay || !form) return;

  titleLabel.textContent = isEdit ? 'Card details' : 'New card';

  const field = (name) => form.elements.namedItem(name);

  const ensureOption = (select, value, label) => {
    if (!select || !value) return;
    if (!Array.from(select.options).some(option => option.value === value)) {
      select.add(new Option(label || value, value));
    }
  };

  const setValue = (name, value) => {
    const input = field(name);
    if (input) input.value = value ?? '';
  };

  setValue('itemId', task?.id || '');
  setValue('title', task?.title || '');
  setValue('dueDate', task?.dueDate || '');
  setValue('tags', task?.tags?.join(', ') || '');
  setValue('assignee', task?.assignee || '');
  setValue('description', task?.description || '');

  const statusSelect = field('status');
  const prioritySelect = field('priority');
  const typeSelect = field('type');

  ensureOption(statusSelect, task?.status, task?.status);
  ensureOption(prioritySelect, task?.priority, PRIORITY_LABELS[task?.priority]);
  ensureOption(typeSelect, task?.type, TYPE_LABELS[task?.type]);

  setValue('status', task?.status || defaultStatus);
  setValue('priority', task?.priority || 'medium');
  setValue('type', task?.type || 'task');

  deleteBtn.hidden = !isEdit;
  container.appendChild(fragment);

  const modalContainer = overlay.querySelector('.modal-container');
  if (window.gsap && modalContainer) {
    gsap.from(modalContainer, { scale: 0.96, y: 10, autoAlpha: 0, duration: 0.22, ease: 'back.out(1.5)' });
  }

  requestAnimationFrame(() => field('title')?.focus());

  form.addEventListener('submit', async event => {
    event.preventDefault();
    await handleEditorSubmit(event, isEdit, task?.id || null);
  });

  deleteBtn.addEventListener('click', () => handleEditorDelete(task?.id));
  cancelBtn.addEventListener('click', () => closeEditorModal(overlay));
  closeBtn.addEventListener('click', () => closeEditorModal(overlay));
  overlay.addEventListener('click', event => {
    if (event.target === overlay) closeEditorModal(overlay);
  });
}

function closeEditorModal(overlay = null) {
  const modal = overlay || $('#modals-container .modal-overlay:last-child');
  if (!modal) return;

  const container = modal.querySelector('.modal-container');
  const remove = () => modal.remove();

  if (window.gsap && container) {
    gsap.to(container, {
      scale: 0.96,
      y: 8,
      autoAlpha: 0,
      duration: 0.16,
      ease: 'power2.in',
      onComplete: remove
    });
  } else {
    remove();
  }
}

async function handleEditorSubmit(event, isEdit, taskId = null) {
  if (!state.user) return;

  const form = event.currentTarget;
  const field = (name) => form.elements.namedItem(name);
  const submitBtn = form.querySelector('button[type="submit"]');
  const title = field('title').value.trim();

  if (!title) {
    field('title').focus();
    return;
  }

  const data = {
    title,
    type: field('type').value,
    priority: field('priority').value,
    status: field('status').value,
    dueDate: field('dueDate').value || null,
    tags: parseTags(field('tags')?.value),
    assignee: field('assignee')?.value.trim() || null,
    description: field('description').value.trim() || null,
    updatedAt: isoNow()
  };

  if (!COLUMN_IDS.includes(data.status)) data.status = 'todo';

  setBtnLoading(submitBtn, true);

  let ok = false;

  if (isEdit && taskId) {
    const existing = state.tasks.find(item => item.id === taskId);
    if (existing && existing.status !== data.status) {
      data.orderIndex = nextOrderIndex(data.status);
    }

    ok = await persist(() => updateDoc(
      doc(db, 'users', state.user.uid, 'kanban_tasks', taskId),
      data
    ));

    if (ok) showToast('Card updated.', 'success');
  } else {
    data.orderIndex = nextOrderIndex(data.status);
    data.createdAt = isoNow();

    ok = await persist(() => addDoc(
      collection(db, 'users', state.user.uid, 'kanban_tasks'),
      data
    ));

    if (ok) showToast('Card created.', 'success');
  }

  setBtnLoading(submitBtn, false);

  if (ok) {
    closeEditorModal();
    renderKanbanBoard();
  }
}

async function handleEditorDelete(taskId) {
  if (!state.user || !taskId) return;
  if (!window.confirm('Delete this card permanently?')) return;

  const ok = await persist(() => deleteDoc(
    doc(db, 'users', state.user.uid, 'kanban_tasks', taskId)
  ));

  if (ok) {
    showToast('Card deleted.', 'info');
    closeEditorModal();
    renderKanbanBoard();
  }
}

// ==========================================================================
// START
// ==========================================================================
init();
