// Firebase initialization - v2.4 - Free tier without Storage support
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, setPersistence, browserLocalPersistence, browserSessionPersistence, onAuthStateChanged, signInWithEmailAndPassword, signInWithCustomToken, signOut } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { getFirestore, enableIndexedDbPersistence, serverTimestamp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { getStorage } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js';
import { getFunctions, httpsCallable } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js';
import { firebaseConfig as hardcodedConfig, isConfigHardcoded } from './firebase.config.js';
import { sameSiteAuthDomain } from './utils/browserEnv.js';

const placeholderConfig = {
  apiKey: "__FIREBASE_API_KEY__",
  authDomain: "__FIREBASE_AUTH_DOMAIN__",
  projectId: "__FIREBASE_PROJECT_ID__",
  storageBucket: "__FIREBASE_STORAGE_BUCKET__",
  messagingSenderId: "__FIREBASE_MESSAGING_SENDER_ID__",
  appId: "__FIREBASE_APP_ID__"
};

function checkConfigured(cfg) {
  if (!cfg) return false;
  const required = ['apiKey','authDomain','projectId','storageBucket','messagingSenderId','appId'];
  for (const k of required) {
    const v = cfg[k];
    if (!v || typeof v !== 'string' || v.trim() === '' || v.startsWith('__')) return false;
    if (k === 'apiKey' && !v.startsWith('AIza')) return false;
  }
  return true;
}

let finalConfig = placeholderConfig;
let configSource = 'placeholder';

try {
  if (window.__FIREBASE_CONFIG__ && checkConfigured(window.__FIREBASE_CONFIG__)) {
    finalConfig = window.__FIREBASE_CONFIG__;
    configSource = 'window';
  } else if (isConfigHardcoded && checkConfigured(hardcodedConfig)) {
    finalConfig = hardcodedConfig;
    configSource = 'hardcoded';
  } else {
    const saved = localStorage.getItem('fuji_firebase_config');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (checkConfigured(parsed)) {
          finalConfig = parsed;
          configSource = 'localStorage';
        }
      } catch {}
    }
  }
} catch (e) {
  console.warn('Config loading error:', e);
}

// Served from one of the project's own Firebase Hosting domains
// (<project>.web.app / <project>.firebaseapp.com)? Then sign in on that same
// site: /__/auth/handler is served there too, and same-site storage is the only
// setup that survives storage-partitioned browsers (Safari ITP, Chrome
// third-party storage partitioning). GitHub Pages + *.firebaseapp.com is
// cross-site, which is why the redirect flow fails there.
try {
  const sameSite = sameSiteAuthDomain(finalConfig, location.hostname);
  if (sameSite && sameSite !== finalConfig.authDomain) {
    console.log('[Firebase] Using same-site authDomain:', sameSite);
    finalConfig = { ...finalConfig, authDomain: sameSite };
  }
} catch { /* no location (tests / SSR) — keep the configured authDomain */ }

export const isFirebaseConfigured = checkConfigured(finalConfig);
// The config actually in use (window override → hardcoded → localStorage).
// Public values only — safe to read from other modules (Web Push needs the
// sender id / app id to register the messaging service worker).
export const resolvedFirebaseConfig = { ...finalConfig };
export const firebaseConfigStatus = {
  configured: isFirebaseConfigured,
  source: configSource,
  hasOverride: !!window.__FIREBASE_CONFIG__,
  isHardcoded: configSource === 'hardcoded',
  missing: (() => {
    const required = ['apiKey','authDomain','projectId','storageBucket','messagingSenderId','appId'];
    return required.filter(k => !finalConfig[k] || String(finalConfig[k]).startsWith('__') || !String(finalConfig[k]).trim());
  })()
};

if (typeof window !== 'undefined') {
  console.log('[Firebase] Configured:', isFirebaseConfigured, 'Source:', configSource);
  if (!isFirebaseConfigured) {
    console.warn('[Firebase] Not configured - will show config screen');
  }
}

let app = null, auth = null, db = null, storage = null, functions = null;
let storageAvailable = false;

if (isFirebaseConfigured) {
  try {
    app = initializeApp(finalConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    // Storage is optional - try to init but don't fail if not available (free tier)
    try {
      storage = getStorage(app);
      storageAvailable = true;
      console.log('[Firebase] Storage initialized - available');
    } catch (storageErr) {
      console.warn('[Firebase] Storage not available (free tier without Storage):', storageErr.message);
      storage = null;
      storageAvailable = false;
    }
    try {
      functions = getFunctions(app, 'asia-southeast1');
    } catch (fnErr) {
      console.warn('[Firebase] Functions not available:', fnErr.message);
      functions = null;
    }

    // Start IndexedDB persistence before the app issues its first Firestore
    // read. Deferring this to idle (up to 2 s) let the cold-start queries race
    // ahead of the cache and made repeat/offline visits depend on the network.
    // The call is non-blocking; unsupported browsers and another active tab are
    // expected fallbacks and keep working with Firestore's in-memory cache.
    try {
      enableIndexedDbPersistence(db).catch(err => {
        if (err.code !== 'failed-precondition' && err.code !== 'unimplemented') {
          console.warn('Persistence failed:', err.code);
        }
      });
    } catch (err) {
      if (err.code !== 'failed-precondition' && err.code !== 'unimplemented') {
        console.warn('Persistence failed:', err.code);
      }
    }
    console.log('[Firebase] Initialized OK from', configSource, 'Storage:', storageAvailable ? 'yes' : 'no (free tier fallback)');
  } catch (e) {
    console.error('Firebase init failed:', e.message, e.code);
    app = null; auth = null; db = null; storage = null; functions = null;
  }
}

export { app, auth, db, storage, functions, serverTimestamp };
export const isStorageAvailable = storageAvailable;
export { onAuthStateChanged, signInWithEmailAndPassword, signInWithCustomToken, signOut, setPersistence, browserLocalPersistence, browserSessionPersistence, httpsCallable };

export const syncState = {
  status: 'online',
  lastSync: null,
  listeners: new Set(),
  set(s) {
    this.status = s;
    if (s === 'online') this.lastSync = new Date();
    this.listeners.forEach(fn => fn(s));
  },
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
};

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => syncState.set('online'));
  window.addEventListener('offline', () => syncState.set('offline'));
}

export function getAuthErrorMessage(error) {
  const code = error?.code || '';
  const msg = error?.message || '';
  
  if (code.includes('network-request-failed') || msg.includes('network')) {
    return `เชื่อมต่อ Firebase ไม่ได้ — ตรวจอินเทอร์เน็ต และเพิ่ม ${location.hostname} ใน Authorized domains (${code})`;
  }
  if (code.includes('invalid-api-key')) return `API Key ไม่ถูกต้อง (${code})`;
  if (code.includes('user-not-found')) return 'ไม่พบผู้ใช้นี้';
  if (code.includes('wrong-password') || code.includes('invalid-credential')) return 'อีเมลหรือรหัสผ่านไม่ถูกต้อง';
  if (code.includes('too-many-requests')) return 'ลองบ่อยเกินไป รอสักครู่แล้วลองใหม่';
  if (code.includes('invalid-email')) return 'อีเมลไม่ถูกต้อง';
  if (code.includes('permission-denied') || code.includes('PERMISSION_DENIED')) {
    return `ไม่มีสิทธิ์เข้าถึง — ต้อง deploy Firestore Rules ใหม่ (${code})`;
  }
  if (code.includes('storage/unauthorized') || code.includes('storage/unknown') || code.includes('bucket-not-found')) {
    return `Storage ไม่พร้อมใช้งาน (แผนฟรี) — ระบบจะใช้สีธีมแทนภาพปก (${code})`;
  }
  if (code.includes('auth-domain-config-required') || code.includes('unauthorized-domain')) {
    return `Domain ไม่ได้รับอนุญาต — เพิ่ม ${location.hostname} ใน Auth > Authorized domains (${code})`;
  }
  return `${code ? code + ': ' : ''}${msg || 'Login failed'}`;
}
