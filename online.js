// Lootstead Online: Login (Firebase Auth), Spielstand (Firestore), Farm-Server (Realtime Database)
import * as CFG from './firebase-config.js';
const firebaseConfig = CFG.firebaseConfig, appCheckKey = CFG.appCheckKey || ''; // appCheckKey (reCAPTCHA-v3-Websitesschlüssel) ist optional, siehe Anleitung

const V = 'https://www.gstatic.com/firebasejs/13.4.0/';
const MAX_PLAYERS = 20, MAX_SERVERS = 50;
const SYNC_NORMAL = 15000, SYNC_URGENT = 800, BACKUP_EVERY = 300000;

// Besitzer des Spiels (sieht das Admin-Panel)
const OWNER = 'gbk0uMhBtYRsooLBgwfagWNSe0F2';
// Spieler mit Verifiziert-Abzeichen: weitere User-UIDs hier ergänzen (Firebase -> Authentication -> Users)
const VERIFIED = [OWNER];
const G = window.GAME || {}; // Spiel-Schnittstelle: gibt es nur einmal (siehe index.html), nicht über die Konsole abrufbar
let authUid = null; // Konto-ID nur im Modul, nicht über die Konsole änderbar
const NET = {
  ver: '1219c', user: null, name: '', ready: false, online: false, serverId: null, status: '',
  pending: null, lobbyOwner: null, seats: {}, lobbyInfo: null, invitedAt: {},
  isVerified: uid => VERIFIED.includes(uid),
  isOwner: () => authUid === OWNER,
  authState: 'connecting', // 'connecting' | 'out' | 'in' | 'unavailable' (Menü wartet darauf)
};
Object.defineProperty(window, 'NET', { value: NET, writable: false, configurable: false });

/* ---------- Oberfläche ---------- */
const css = document.createElement('style');
css.textContent = `
#auth{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(29,22,50,.8);z-index:10;overflow:auto;padding:12px}
#auth .card{background:#fff6e0;border:4px solid #2b1d2e;border-radius:20px;padding:18px;width:min(340px,100%);max-height:100%;overflow:auto;color:#2b1d2e;text-align:center}
#auth h1{font-size:30px;color:#ffc83d;-webkit-text-stroke:6px #2b1d2e;paint-order:stroke fill;margin-bottom:10px}
#auth input,#auth button{width:100%;font:bold 16px "Trebuchet MS",system-ui,sans-serif;border:3px solid #2b1d2e;border-radius:12px;padding:10px;margin-top:8px}
#auth input{background:#fff;-webkit-user-select:text;user-select:text;touch-action:auto}
#auth button{cursor:pointer;background:#8fe27a;color:#2b1d2e}
#auth button.alt{background:#bfe6ff}
#auth #google{background:#fff;display:flex;align-items:center;justify-content:center;position:relative}
#auth #google img{position:absolute;left:14px}
#auth button.link{background:none;border:0;text-decoration:underline;font-size:13px;padding:4px}
#auth p{font-size:13px;margin-top:8px;min-height:16px}
#auth .err{color:#c0262f;font-weight:bold}`;
document.head.appendChild(css);
const box = document.createElement('div'); box.id = 'auth'; document.body.appendChild(box);
const $ = s => box.querySelector(s);
function screen(html) { box.style.display = 'flex'; box.innerHTML = `<div class="card"><h1>LOOTSTEAD</h1>${html}<p class="err" id="err"></p></div>`; }
function hide() { box.style.display = 'none'; box.innerHTML = ''; }
const err = m => { const e = $('#err'); if (e) e.textContent = m; };
const on = (sel, fn) => { const el = $(sel); if (el) el.onclick = fn; };

const ERRORS = {
  'auth/invalid-credential': 'E-Mail oder Passwort ist falsch.',
  'auth/too-many-requests': 'Zu viele Versuche. Bitte warte einen Moment.',
  'auth/email-already-in-use': 'Diese E-Mail ist schon registriert.',
  'auth/weak-password': 'Das Passwort braucht mindestens 6 Zeichen.',
  'auth/invalid-email': 'Die E-Mail-Adresse ist ungültig.',
  'auth/popup-closed-by-user': 'Google-Anmeldung abgebrochen.',
  'auth/popup-blocked': 'Der Browser hat das Google-Fenster blockiert.',
  'auth/unauthorized-domain': 'Diese Domain ist in Firebase noch nicht freigegeben.',
  'auth/operation-not-allowed': 'Diese Anmeldeart ist in Firebase nicht aktiviert.',
  'auth/network-request-failed': 'Keine Internetverbindung.',
  'game/timeout': 'Die Verbindung ist zu langsam oder wird blockiert (Adblocker?). Bitte erneut versuchen.',
};
const nice = e => ERRORS[e.code] || ('Fehler: ' + (e.code || e.message));

// Online nicht möglich: Das Menü bleibt nutzbar, "Anmelden" erklärt dann den Grund
function unavailable(msg) {
  NET.authState = 'unavailable';
  NET.showLogin = () => {
    screen(`<p>${msg}</p><button id="back">Zurück zum Menü</button><p>Gast-Fortschritt bleibt nur in diesem Browser.</p>`);
    on('#back', hide);
  };
}

/* ---------- Start ---------- */
let A, S, R, auth, fs, db;
// Netzwerkaufrufe dürfen nie ewig hängen (schlechter Ping, Adblock, Funkloch): nach ms Fehler 'game/timeout'
const tmo = (p, ms) => { let t; return Promise.race([Promise.resolve(p), new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error('Zeitüberschreitung, Verbindung zu langsam'), { code: 'game/timeout' })), ms); })]).finally(() => clearTimeout(t)); };
// mehrmals versuchen, bei jedem Versuch mit Zeitlimit
async function retry(fn, tries = 3, ms = 10000) { let last; for (let i = 0; i < tries; i++) { try { return await tmo(fn(), ms); } catch (e) { last = e; if (e.code === 'permission-denied') throw e; await new Promise(r => setTimeout(r, 500)); } } throw last; }
async function boot() {
  if (firebaseConfig.apiKey.startsWith('HIER')) return unavailable('Online ist noch nicht eingerichtet (firebase-config.js).');
  hide();
  try {
    const [app, a, s, r] = await tmo(Promise.all(['app', 'auth', 'firestore', 'database'].map(n => import(`${V}firebase-${n}.js`))), 20000);
    A = a; S = s; R = r;
    const fb = app.initializeApp(firebaseConfig);
    // App Check: nur echte Aufrufe von dieser Webseite werden akzeptiert (schützt vor Bots und Konsolen-Skripten). Nur aktiv, wenn appCheckKey in firebase-config.js steht.
    if (appCheckKey) { try { const ac = await tmo(import(`${V}firebase-app-check.js`), 15000); ac.initializeAppCheck(fb, { provider: new ac.ReCaptchaV3Provider(appCheckKey), isTokenAutoRefreshEnabled: true }); } catch (e) { console.warn('App Check:', e); } }
    auth = A.getAuth(fb); fs = S.initializeFirestore(fb, { experimentalForceLongPolling: true }); try { S.setLogLevel('error'); } catch { /* egal */ } db = R.getDatabase(fb); // Long-Polling statt WebChannel-Streams: stabil in Safari/iPad, mit VPN und Adblock
  } catch (e) { console.error(e); return unavailable('Firebase ist gerade nicht erreichbar. Lade die Seite später neu.'); }
  A.onAuthStateChanged(auth, user => {
    // Unbestätigte Konten: loadAccount() prüft, ob schon ein Spielstand existiert (altes Konto -> rein, neues Konto -> E-Mail bestätigen)
    if (user && !NET.user) { clearInterval(verifyTimer); NET.user = user; if (user.uid === OWNER) setTimeout(() => grandfather().catch(e => console.warn('legacy:', e)), 6000); authUid = user.uid; NET.authState = 'in'; loadAccount().catch(loadFailed); }
    else if (!user && NET.user) location.reload();
    else if (!user) { NET.authState = 'out'; NET.showLogin = loginScreen; } // Anmeldefenster erst über den Menüknopf
  });
}

// E-Mail/Passwort-Konten müssen ihre Adresse bestätigen (Google-Konten sind schon bestätigt): so können Bots nicht massenhaft Konten anlegen
// Konten, die vor der E-Mail-Bestätigung existierten, brauchen sie nicht (nur neue Konten müssen bestätigen)
const LEGACY_BEFORE = Date.parse('2026-12-14T11:15:00Z');
const legacyAcc = u => { try { return Date.parse(u.metadata.creationTime) < LEGACY_BEFORE; } catch { return false; } };
// Besitzer: schaltet alle vorhandenen Spielstände einmalig für die Datenbank frei (legacy/<uid>)
async function grandfather() {
  if (localStorage.getItem('lootstead-legacy1')) return;
  const snap = await S.getDocs(S.collection(fs, 'users'));
  const upd = {}; snap.forEach(d => { upd['legacy/' + d.id] = true; });
  if (Object.keys(upd).length) await R.update(R.ref(db), upd);
  localStorage.setItem('lootstead-legacy1', String(Object.keys(upd).length));
}
let verifyTimer = null;
function verifyScreen(user, why) {
  screen(`${why ? `<p style="font-size:11px;opacity:.7">Info: ${why} · ${user.uid.slice(0, 8)} · v${NET.ver}</p>` : ''}<p>Bitte bestätige deine E-Mail-Adresse.<br>Wir haben eine Mail an <b>${(user.email || '').replace(/[<>&"]/g, '')}</b> geschickt. Schau auch im Spam-Ordner nach.</p>
    <button id="chk">Ich habe bestätigt</button><button id="again" class="alt">Mail erneut senden</button><button id="out" class="link">Abmelden</button>`);
  const check = async () => {
    try { await user.reload(); if (user.emailVerified) { await user.getIdToken(true); clearInterval(verifyTimer); location.reload(); } else err('Noch nicht bestätigt.'); } catch (e) { err(nice(e)); }
  };
  on('#chk', check);
  on('#again', () => A.sendEmailVerification(user).then(() => err('Mail wurde gesendet.')).catch(e => err(nice(e))));
  on('#out', () => A.signOut(auth).then(() => location.reload()));
  clearInterval(verifyTimer); verifyTimer = setInterval(async () => { try { await user.reload(); if (user.emailVerified) { await user.getIdToken(true); location.reload(); } } catch { /* später nochmal */ } }, 5000);
}

function loginScreen() {
  screen(`<button id="google"><img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" alt="" width="20" height="20" onerror="this.remove()">Mit Google anmelden</button>
    <input id="mail" type="email" placeholder="E-Mail" autocomplete="email">
    <input id="pw" type="password" placeholder="Passwort" autocomplete="current-password">
    <button id="login">Anmelden</button><button id="register" class="alt">Neues Konto erstellen</button>
    <button id="reset" class="link">Passwort vergessen?</button><button id="back" class="link">Zurück zum Menü</button>`);
  const mail = () => $('#mail').value.trim(), pw = () => $('#pw').value;
  const run = p => { err(''); p.catch(e => err(nice(e))); };
  on('#google', () => run(A.signInWithPopup(auth, new A.GoogleAuthProvider())));
  on('#login', () => run(A.signInWithEmailAndPassword(auth, mail(), pw())));
  on('#register', () => run(A.createUserWithEmailAndPassword(auth, mail(), pw()).then(c => A.sendEmailVerification(c.user).catch(() => {}))));
  on('#reset', () => run(A.sendPasswordResetEmail(auth, mail()).then(() => err('Falls das Konto existiert, kommt gleich eine E-Mail.'))));
  on('#back', hide);
}

function loadFailed(e) {
  console.error(e);
  // Unbestätigtes Konto ohne Spielstand in der Cloud = faktisch neues Konto: erst E-Mail bestätigen
  if (e && e.step === 'Lesen' && e.code === 'permission-denied' && NET.user && !NET.user.emailVerified) { const u = NET.user; NET.user = null; NET.authState = 'out'; const why = e.nodoc ? 'kein Spielstand in der Cloud' : 'Lesen verweigert (' + e.code + ')'; NET.showLogin = () => verifyScreen(u, why); verifyScreen(u, why); return; }
  // Wichtig: Bei Ladefehlern NIE mit leerem Stand starten, sonst würde er den echten überschreiben.
  screen(`<p>Dein Spielstand konnte nicht geladen werden. Es wurde nichts verändert.</p><button id="retry">Erneut versuchen</button><button id="out" class="link">Abmelden</button>`);
  err(nice(e) + (e && e.step ? ' [' + e.step + ']' : ''));
  on('#retry', () => location.reload());
  on('#out', () => A.signOut(auth));
}

function askName(suggestion) {
  return new Promise(resolve => {
    screen(`<p>Wie soll dein Held heißen?</p><input id="name" maxlength="16" placeholder="3 bis 16 Zeichen"><button id="ok">Los gehts</button>`);
    $('#name').value = suggestion;
    on('#ok', () => {
      const n = $('#name').value.trim().replace(/\s+/g, ' ');
      if (!/^[\p{L}\p{N} _-]{3,16}$/u.test(n)) return err('3 bis 16 Buchstaben, Zahlen, Leerzeichen, _ oder -');
      resolve(n);
    });
  });
}

/* ---------- Speichersystem ---------- */
const sessionId = Math.random().toString(36).slice(2) + Date.now().toString(36);
const stable = v => Array.isArray(v) ? '[' + v.map(stable).join(',') + ']'
  : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}'
  : JSON.stringify(v);
function checksum(data) { let h = 2166136261; for (const c of stable(data)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); }
// Werte vereinheitlichen (ganze Zahlen, keine undefined)
function clean(o) {
  const d = JSON.parse(JSON.stringify(o));
  for (const k of ['x', 'y', 'hp', 'max', 'lvl', 'xp', 'coins', 'pot', 'sword', 'arm', 'pt']) d[k] = Math.max(0, Math.round(d[k] || 0));
  return d;
}
const itemKey = d => stable([d.cls, d.owned, d.dup, d.stars, d.weapon, d.sword, d.lvl, d.arm, d.chestT, d.armor, d.gear, d.spells, d.slots, d.mounts, d.mount, d.dun, d.pets, d.petn, d.ps, d.pin, d.shp, d.pet, d.mkl, d.mkd, d.mkp, d.gfd, d.ccn]);
// Sicherheitsnetz: Gegenstände, Reittiere, Zauber usw. gehen beim Speichern nie verloren. Fehlendes wird aus dem bisherigen Stand (oder einer Sicherung) übernommen.
function keepBest(d, s) {
  if (!s || typeof s !== 'object') return d;
  const o = JSON.parse(JSON.stringify(d));
  for (const k of Object.keys(s)) if (!(k in o) && !['mkl', 'mkd', 'mkp', 'gfd'].includes(k)) o[k] = JSON.parse(JSON.stringify(s[k])); // Felder, die ein älterer Spielstand nicht kennt
  for (const k of ['owned', 'mounts', 'pets']) if (Array.isArray(s[k])) o[k] = [...new Set([...(Array.isArray(o[k]) ? o[k] : []), ...s[k]])];
  // Achtung: 'dup' (Doppelte) wird bewusst NICHT zusammengeführt. Doppelte werden beim Verschmelzen/Verkaufen verbraucht, ein Maximum würde sie zurückbringen.
  for (const k of ['armor', 'spells', 'stars', 'petn', 'ps', 'pin', 'shp']) if (s[k] && typeof s[k] === 'object') {
    o[k] = { ...(o[k] || {}) };
    for (const [id, v] of Object.entries(s[k])) if (typeof v === 'number') o[k][id] = Math.max(typeof o[k][id] === 'number' ? o[k][id] : 0, v);
  }
  for (const k of ['lvl', 'dun', 'sword', 'arm', 'pt', 'ccn']) if (typeof s[k] === 'number') o[k] = Math.max(o[k] || 0, s[k]);
  if (!o.mount && s.mount) o.mount = s.mount;
  if (!o.pet && s.pet) o.pet = s.pet;
  // Ausrüstung/Zauberplätze nur wiederherstellen, wenn der Stand praktisch leer ist (sonst würde bewusstes Ablegen rückgängig gemacht)
  if (o.gear && s.gear && !Object.values(o.gear).some(Boolean) && !Object.keys(d.armor || {}).length) o.gear = { ...s.gear };
  if (Array.isArray(o.slots) && Array.isArray(s.slots) && !o.slots.some(Boolean) && !Object.keys(d.spells || {}).length) o.slots = [...s.slots];
  return o;
}
NET._sum = d => checksum(d);
const progressKey = d => stable({ ...d, x: 0, y: 0, hp: 0, pt: 0 });

let userRef, localKey, baseRev = 0, current = null, syncedData = null, dirty = false, busy = false,
  timer = null, due = Infinity, fails = 0, locked = false, lastBackup = 0, lastFull = 0, lastDaily = -1;

function writeLocal() {
  if (G.staleTab?.()) return; // ein neuerer Tab besitzt die lokale Sicherung
  try { localStorage.setItem(localKey, JSON.stringify({ sid: sessionId, rev: baseRev, dirty, data: current, checksum: checksum(current) })); }
  catch (e) { console.warn('Lokale Sicherung fehlgeschlagen', e); }
}
function readLocal() {
  try { const l = JSON.parse(localStorage.getItem(localKey)); return l && l.data && checksum(l.data) === l.checksum ? l : null; }
  catch { return null; }
}
function schedule(ms) {
  const at = Date.now() + ms;
  if (timer && due <= at) return;
  clearTimeout(timer); due = at; timer = setTimeout(push, ms);
}

/* ---------- Bestenliste ---------- */
let lastBoard = 0;
function publishBoard(d) {
  if (!NET.user || !d.cls || Date.now() - lastBoard < 60000) return;
  lastBoard = Date.now();
  const lvl = Math.min(999, Math.max(1, d.lvl | 0));
  R.set(r('board/' + NET.user.uid), {
    n: NET.name, l: lvl, ls: lvl * 1e6 + Math.min(999999, d.xp | 0),
    c: Math.min(1e12, d.coins | 0), t: Math.min(1e9, Math.round(d.pt || 0)), u: R.serverTimestamp()
  }).catch(e => { lastBoard = Date.now() - 30000; console.warn('Bestenliste:', e?.code || e); });
}
// key: 'ls' (Level), 'c' (Münzen), 't' (Spielzeit); liefert die besten 10, beste zuerst
NET.board = async function (key) {
  if (!['ls', 'c', 't'].includes(key)) throw new Error('key');
  const snap = await R.get(R.query(r('board'), R.orderByChild(key), R.limitToLast(10)));
  const rows = [];
  snap.forEach?.(c => { const v = c.val(); if (v && typeof v.n === 'string') rows.push({ uid: c.key, n: v.n, l: v.l, c: v.c, t: v.t, ls: v.ls }); });
  if (!snap.forEach) for (const [k, v] of Object.entries(snap.val() || {})) rows.push({ uid: k, ...v });
  return rows.sort((a, b) => (b[key] - a[key]) || (a.n < b.n ? -1 : 1));
};

NET.save = function (raw) {
  if (!NET.ready || locked || !raw.cls) return;
  const data = clean(raw);
  current = data;
  publishBoard(data);
  const base = syncedData;
  const urgent = !base || itemKey(data) !== itemKey(base);
  const changed = !base || progressKey(data) !== progressKey(base) || Date.now() - lastFull > 60000;
  if (changed) dirty = true;
  writeLocal(); // 1. sofort lokal sichern
  if (dirty) schedule(urgent ? SYNC_URGENT : SYNC_NORMAL); // 2. dann in die Cloud
};

async function push() {
  clearTimeout(timer); timer = null; due = Infinity;
  if (busy || locked || !dirty || !current) { if (busy && dirty) schedule(1000); return; }
  busy = true; NET.status = 'Speichert...';
  let abandoned = false;
  const data = current, backupDue = Date.now() - lastBackup > BACKUP_EVERY;
  let merged = data, sum = checksum(data);
  try {
    const newRev = await tmo(S.runTransaction(fs, async tx => {
      if (abandoned) throw Object.assign(new Error('abgebrochen'), { code: 'game/timeout' });
      const snap = await tx.get(userRef), d = snap.data();
      if (d.sessionId !== sessionId) throw Object.assign(new Error('Sitzung'), { code: 'game/session' });
      // Nur die aktive Sitzung speichert. Eine höhere Revision ist hier ein eigener, unbestätigter Schreibvorgang.
      if (d.rev < baseRev) throw Object.assign(new Error('Konflikt'), { code: 'game/conflict' });
      merged = keepBest(data, d.data); sum = checksum(merged);
      if (d.rev > baseRev && d.checksum === sum) return d.rev;
      const rev = d.rev + 1;
      tx.set(userRef, { schema: 1, rev, name: NET.name, sessionId, updatedAt: S.serverTimestamp(), data: merged, checksum: sum });
      if (backupDue) tx.set(S.doc(userRef, 'backups', 'b' + (Math.floor(Date.now() / BACKUP_EVERY) % 12)), { rev, data: merged, checksum: sum, createdAt: S.serverTimestamp() });
      return rev;
    }), 25000).catch(e => { abandoned = true; throw e; });
    baseRev = newRev;
    // 3. Gegenprüfung: wirklich vom Server zurücklesen
    // Die Transaktion ist bereits fest gespeichert. Das Zurücklesen ist nur eine Zusatzprüfung: mehrere Versuche, bei Fehlschlag kein Dauer-Neuversuch (sonst hängt z. B. das Neuladen)
    let ok = false, why = '';
    for (let a = 0; a < 3 && !ok; a++) {
      try {
        const check = (await tmo(S.getDocFromServer(userRef), 8000)).data();
        if (check && (check.rev > newRev || (check.rev === newRev && checksum(check.data) === sum))) ok = true;
        else why = 'rev ' + (check && check.rev) + '/' + newRev + ', abweichende Felder: ' + (check && check.data ? Object.keys(merged).filter(k => stable(check.data[k]) !== stable(merged[k])).join(',') : '-');
      } catch (err) { why = String(err.code || err.message); }
      if (!ok) await new Promise(r => setTimeout(r, 700));
    }
    if (!ok) { console.warn('Gespeichert, aber Rücklesen nicht bestätigt:', why); NET.verifyInfo = why; }
    // Einmal pro Tag eine Tagessicherung (14 Tage rückwärts); nur ein Zusatz, ein Fehler hier stört das Speichern nicht
    const day = Math.floor(Date.now() / 864e5);
    if (lastDaily !== day) { lastDaily = day; S.setDoc(S.doc(userRef, 'backups', 'd' + (day % 14)), { rev: newRev, data: merged, checksum: sum, createdAt: S.serverTimestamp() }).catch(() => {}); }
    // Fehlendes wurde aus dem alten Stand ergänzt: auch im laufenden Spiel zurückgeben
    if (itemKey(merged) !== itemKey(data)) { G.restoreItems?.(merged); if (current === data) current = merged; }
    syncedData = merged; lastFull = Date.now(); fails = 0; if (backupDue) lastBackup = Date.now();
    dirty = current !== data && current !== merged && progressKey(current) !== progressKey(merged);
    writeLocal();
    NET.status = 'Gespeichert';
    if (dirty) schedule(SYNC_NORMAL);
  } catch (e) {
    console.warn('Speichern:', e);
    if (e.code === 'game/session') return lock('Du bist auf einem anderen Gerät oder Tab angemeldet.');
    if (e.code === 'game/conflict') return lock('Der Spielstand in der Cloud ist neuer. Bitte neu laden.');
    if (e.code === 'permission-denied') return lock('Speichern wurde abgelehnt. Bitte neu laden.');
    NET.status = 'Offline: lokal gesichert';
    schedule(Math.min(60000, 2000 * 2 ** fails++));
  } finally { busy = false; }
}

// Besitzer-Reparatur: Level/XP/Münzen dürfen hier ausnahmsweise sinken (Items bleiben geschützt); alle Sicherungen werden mit überschrieben
NET.repair = async function (raw) {
  if (!NET.isOwner?.() || !NET.ready || locked) throw new Error('nicht möglich');
  const data = clean(raw), sum = checksum(data);
  clearTimeout(timer); timer = null; due = Infinity;
  while (busy) await new Promise(r => setTimeout(r, 100));
  busy = true;
  try {
    const rev = await S.runTransaction(fs, async tx => {
      const d = (await tx.get(userRef)).data();
      if (d.sessionId !== sessionId) throw Object.assign(new Error('Sitzung'), { code: 'game/session' });
      const rev = d.rev + 1;
      tx.set(userRef, { schema: 1, rev, name: NET.name, sessionId, updatedAt: S.serverTimestamp(), data, checksum: sum });
      return rev;
    });
    baseRev = rev; current = data; syncedData = data; dirty = false; lastFull = Date.now(); writeLocal();
    const slots = [...Array(12).keys()].map(i => 'b' + i).concat([...Array(14).keys()].map(i => 'd' + i), ['conflict']);
    await Promise.all(slots.map(sl => S.setDoc(S.doc(userRef, 'backups', sl), { rev, data, checksum: sum, createdAt: S.serverTimestamp() })));
    NET.status = 'Gespeichert';
  } finally { busy = false; }
};

function lock(msg) {
  if (locked) return;
  locked = true; NET.ready = false; NET.status = 'Gestoppt';
  abandonServer();
  screen(`<p>${msg}</p><button id="reload">Hier weiterspielen</button>`);
  on('#reload', () => location.reload());
}

async function loadBackup() {
  const all = await S.getDocs(S.collection(userRef, 'backups'));
  return all.docs.map(d => d.data()).filter(b => checksum(b.data) === b.checksum).sort((a, b) => b.rev - a.rev)[0];
}

async function loadAccount() {
  screen('<p>Lade deinen Spielstand...</p>');
  const uid = NET.user.uid;
  // Gesperrte Konten (vom Besitzer gelöscht) kommen nicht ins Spiel
  const ban = await tmo(S.getDocFromServer(S.doc(fs, 'banned', uid)), 10000).catch(() => null);
  if (ban && ban.exists()) { NET.banned = true; return screen('<p class="err">Dieses Konto wurde gesperrt.</p>'); }
  userRef = S.doc(fs, 'users', uid);
  localKey = 'funkelhain-cloud-' + uid;
  let snap = await retry(() => S.getDocFromServer(userRef)).catch(e => { e.step = 'Lesen'; throw e; });
  const previousSession = snap.exists() ? snap.data().sessionId : null;
  if (!snap.exists() && !NET.user.emailVerified) { const e = new Error('permission-denied'); e.code = 'permission-denied'; e.step = 'Lesen'; e.nodoc = uid; throw e; } // neues, unbestätigtes Konto
  if (!snap.exists()) {
    const name = await askName((NET.user.displayName || '').split(' ')[0].slice(0, 16));
    await retry(() => S.setDoc(userRef, { schema: 1, rev: 0, name, sessionId, updatedAt: S.serverTimestamp() }), 3, 15000).catch(e => { e.step = 'Konto anlegen'; throw e; });
    snap = await retry(() => S.getDocFromServer(userRef));
  } else {
    // Sitzung übernehmen: das alte Gerät darf ab jetzt nicht mehr speichern
    await retry(() => S.updateDoc(userRef, { sessionId, updatedAt: S.serverTimestamp() }), 3, 15000).catch(e => { e.step = 'Sitzung'; throw e; });
  }
  const cloud = { ...snap.data(), sessionId }, local = readLocal(); // Sitzungs-ID kennen wir selbst: kein zweiter Server-Weg nötig
  NET.name = cloud.name; baseRev = cloud.rev;

  let data = cloud.data || null, repaired = false;
  if (data && checksum(data) !== cloud.checksum) {
    const b = await tmo(loadBackup(), 15000);
    if (!b) throw new Error('Spielstand beschädigt, keine Sicherung gefunden');
    data = b.data; repaired = true;
  }
  if (local && local.dirty) {
    // lokal ist neuer: gleiche Revision, oder die Cloud wurde zuletzt von genau diesem Browser geschrieben
    if (local.rev === cloud.rev || (local.rev < cloud.rev && local.sid === previousSession)) { data = local.data; repaired = true; }
    else if (local.rev < cloud.rev) { // Konflikt: Cloud gewinnt, lokale Kopie aufheben
      await tmo(S.setDoc(S.doc(userRef, 'backups', 'conflict'), { rev: local.rev, data: local.data, checksum: local.checksum, createdAt: S.serverTimestamp() }), 10000);
    }
  }
  if (!data) { // neues Konto: vorhandenen Gaststand übernehmen
    try { const g = JSON.parse(localStorage.getItem('funkelhain-v1')); if (g && g.cls) { data = clean(g); repaired = true; localStorage.removeItem('funkelhain-v1'); } } catch { /* kein Gaststand */ }
  }

  // Verlorene Gegenstände aus Sicherungen und lokaler Kopie zurückholen
  let healed = false;
  if (data) try {
    const bs = (await tmo(S.getDocs(S.collection(userRef, 'backups')), 8000)).docs.map(x => x.data()).filter(b => b.data && checksum(b.data) === b.checksum);
    let h = data;
    for (const src of [...bs.map(b => b.data), ...(local ? [local.data] : [])]) h = keepBest(h, src);
    if (itemKey(h) !== itemKey(data)) { data = h; repaired = healed = true; }
  } catch (e) { console.warn('Sicherungsabgleich:', e); }
  if (locked || G.staleTab?.()) return lock('Das Spiel läuft jetzt in einem anderen Tab.');
  G.applyData(data);
  if (healed) setTimeout(() => G.say('Verlorene Gegenstände wiederhergestellt'), 1500);
  current = data; syncedData = repaired ? null : data; dirty = repaired;
  lastFull = Date.now(); NET.ready = true; NET.status = 'Gespeichert';
  if (data) writeLocal();
  if (repaired) schedule(100);

  S.onSnapshot(userRef, s => { if (!s.metadata.hasPendingWrites && s.exists() && s.data().sessionId !== sessionId) lock('Du bist auf einem anderen Gerät oder Tab angemeldet.'); });
  hide();
  // Geschenke vom Besitzer: Liste live mitlesen
  R.onValue(r('gifts/' + uid), s => { const v = s.val() || {}; G.giftsIn?.(Object.entries(v).filter(([, g]) => g && (g.c > 0 || typeof g.it === 'string')).map(([id, g]) => ({ id, c: g.c | 0, it: typeof g.it === 'string' ? g.it : '', t: String(g.t || ''), at: g.at || 0 }))); });
  joinServer().catch(e => { console.error(e); NET.status = 'Server nicht erreichbar'; });
  listenSocial();
}

NET.lock = lock;
// Admin-Testmodus beenden: erst den echten Stand fertig speichern, dann neu laden
// Wartet, bis der aktuelle Stand sicher in der Cloud liegt (true) oder es nicht klappt (false)
NET.flush = async function () {
  const t0 = Date.now();
  for (let i = 0; i < 6 && dirty && !locked && Date.now() - t0 < 12000; i++) { await Promise.race([push(), new Promise(r => setTimeout(r, 4000))]); await new Promise(r => setTimeout(r, 150)); }
  return !dirty && !locked;
};
NET.reload = async function () {
  const t0 = Date.now(); // höchstens ~5 s warten; der Stand liegt zusätzlich lokal und wird nach dem Neuladen nachgereicht
  for (let i = 0; i < 3 && dirty && !locked && Date.now() - t0 < 5000; i++) { await Promise.race([push(), new Promise(r => setTimeout(r, 3500))]); await new Promise(r => setTimeout(r, 150)); }
  location.reload();
};

NET.logout = async function () {
  G.save();
  NET.status = 'Speichert...';
  for (let i = 0; i < 20 && dirty && !locked; i++) { await push(); await new Promise(r => setTimeout(r, 300)); }
  if (dirty && !locked) { G.say('Noch nicht in der Cloud. Prüfe dein Internet.'); return; }
  await leaveServer();
  await A.signOut(auth);
};

addEventListener('visibilitychange', () => { if (document.hidden && NET.ready) { G.save(); push(); } });
addEventListener('online', () => { if (dirty) schedule(100); });
addEventListener('beforeunload', e => { if (NET.ready) G.save(); if (dirty && !locked) { e.preventDefault(); e.returnValue = ''; } });

/* ---------- Farm-Server ---------- */
const players = new Map();
let slot = null, unsub = [], sendTimer = null, lastSent = {}, joining = false, atkCount = 0, wasAtk = false, noSp = false, noEm = false, noEmRun = false;
const r = p => R.ref(db, p);

function publicState() {
  const P = G.P_(), Q = G.packPos();
  const atk = P.atk > 0;
  if (atk && !wasAtk) atkCount = (atkCount + 1) % 10; // a = Angriffszähler + 10 * Rüstung + 80000 * Reittier (passt in die alten Regeln)
  wasAtk = atk;
  const sp = noSp ? 0 : G.castCode();
  const st = { s: slot, n: NET.name, l: Math.min(999, P.lvl), c: P.cls || 'warrior', w: P.weapon || 'w0',
    x: Math.round(Q.x) / 8, y: Math.round(Q.y) / 8, fx: Math.round(P.fx * 100) / 100, fy: Math.round(P.fy * 100) / 100, a: atkCount + 10 * G.packGear() + 80000 * G.packMount() }; // x/y geteilt durch 8, passt so in die Datenbank-Regeln
  const em = noEm ? 0 : G.emoCode?.();
  if (em) st.em = em; // letzte Chat-Blase: Zähler * 100 + Nummer
  if (sp) st.sp = sp; // letzte Fähigkeit: Zähler * 100 + Nummer (so sehen andere Spieler sie)
  return st;
}

// Voller Server zuerst: der mit den meisten Spielern, der noch Platz hat
async function claimSlot(want) {
  const all = (await R.get(r('slots'))).val() || {};
  const count = id => Object.keys(all[id] || {}).length;
  // Eigene Reste (anderes Gerät, abgestürzter Tab) zuerst freigeben
  for (const [id, slots] of Object.entries(all)) for (const [key, v] of Object.entries(slots)) {
    if (v !== NET.user.uid) continue;
    await R.remove(r(`players/${id}/${v}`)).catch(() => {});
    await R.remove(r(`slots/${id}/${key}`)).catch(() => {});
    delete slots[key];
  }
  const ids = Array.from({ length: MAX_SERVERS }, (_, i) => 'farm-' + (i + 1));
  const order = want ? [want] : ids.filter(id => count(id) < MAX_PLAYERS).sort((a, b) => count(b) - count(a));
  for (const id of order) {
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const key = 's' + i;
      if (all[id] && all[id][key]) continue;
      try {
        const res = await R.runTransaction(r(`slots/${id}/${key}`), v => (v === null || v === NET.user.uid) ? NET.user.uid : undefined, { applyLocally: false });
        if (res.committed) return { id, key };
      } catch { /* Platz war schneller weg */ }
    }
  }
  throw new Error('Alle Server sind voll');
}

async function joinServer(want) {
  if (joining || locked || NET.inDungeon) return;
  joining = true;
  try {
    await leaveServer();
    const found = await claimSlot(want);
    NET.serverId = found.id; slot = found.key;
    G.setWorld(found.id); // gleiche Karte für alle auf diesem Server
    const slotRef = r(`slots/${found.id}/${slot}`), meRef = r(`players/${found.id}/${NET.user.uid}`);
    // Falls die Verbindung abbricht, räumt Firebase selbst auf (Spieler vor Platz!)
    await R.onDisconnect(meRef).remove();
    await R.onDisconnect(slotRef).remove();
    lastSent = publicState();
    const init = { ...lastSent }; delete init.sp; // erst beim ersten Einsatz mitsenden
    await R.set(meRef, init); delete lastSent.sp;
    const list = r(`players/${found.id}`);
    const upsert = snap => {
      if (snap.key === NET.user.uid) return;
      const v = { ...snap.val() }; v.x *= 8; v.y *= 8;
      const old = players.get(snap.key);
      if (old && v.sp && v.sp !== old.sp) G.remoteCast?.({ ...old, ...v }, v.sp);
      if (old && v.em && v.em !== old.em) G.remoteEmote?.(snap.key, v.em);
      players.set(snap.key, { ...(old || { rx: v.x, ry: v.y, walk: 0, atk: 0, seen: v.a }), ...v, uid: snap.key });
    };
    unsub = [R.onChildAdded(list, upsert), R.onChildChanged(list, upsert), R.onChildRemoved(list, s => {
      players.delete(s.key);
      if (s.key === NET.user.uid && NET.online && !locked && !joining && !NET.inDungeon) setTimeout(() => joinServer().catch(e => console.warn(e)), 1000);
    })];
    NET.online = true;
    sendTimer = setInterval(() => {
      const now = publicState(), diff = {};
      for (const k in now) if (now[k] !== lastSent[k]) diff[k] = now[k];
      if (Object.keys(diff).length) {
        Object.assign(lastSent, diff);
        R.update(meRef, diff).catch(e => {
          console.warn(e);
          // Alte Datenbank-Regeln kennen die Felder "sp" (Fähigkeiten) bzw. "em" (Chat-Blasen) noch nicht: dann ohne sie weitersenden, Bewegung geht vor
          let retry = false;
          if ('sp' in diff && !noSp) { noSp = true; delete diff.sp; delete lastSent.sp; retry = true; }
          if ('em' in diff && !noEm) { noEm = true; delete diff.em; delete lastSent.em; retry = true; }
          if (retry && Object.keys(diff).length) R.update(meRef, diff).catch(() => {});
        });
      }
    }, 150);
  } finally { joining = false; }
}

// Anderes Gerät hat übernommen: nichts mehr anfassen, was jetzt ihm gehören könnte
function abandonServer() {
  clearInterval(sendTimer); unsub.forEach(u => u()); unsub = []; players.clear(); NET.online = false;
  if (!NET.serverId) return;
  Promise.all([`players/${NET.serverId}/${NET.user.uid}`, `slots/${NET.serverId}/${slot}`].map(p => R.onDisconnect(r(p)).cancel()))
    .finally(() => R.goOffline(db));
}

async function leaveServer() {
  NET.online = false;
  if (NET.user && !keepLobby) await leaveLobby().catch(() => {});
  clearInterval(sendTimer); unsub.forEach(u => u()); unsub = []; players.clear();
  if (NET.serverId && slot) {
    const me = r(`players/${NET.serverId}/${NET.user.uid}`), s = r(`slots/${NET.serverId}/${slot}`);
    try { await R.remove(me); await R.remove(s); } catch { /* onDisconnect räumt auf */ }
  }
  NET.online = false; NET.serverId = null; slot = null;
}

NET.others = () => [...players.values()];

// Nur Besitzer: alle Spieler auf allen Servern auflisten und zu ihnen wechseln
NET.listPlayers = async function () {
  if (!NET.isOwner?.() || !NET.user) throw new Error('owner');
  const ids = Array.from({ length: MAX_SERVERS }, (_, i) => 'farm-' + (i + 1));
  const res = await Promise.all(ids.map(id => R.get(r('players/' + id)).then(s => [id, s.val() || {}]).catch(() => [id, {}])));
  const out = [];
  for (const [id, v] of res) for (const [uid, p] of Object.entries(v)) if (uid !== NET.user.uid && p && p.n) out.push({ uid, n: p.n, l: p.l, sid: id, x: p.x * 8, y: p.y * 8 });
  return out;
};
NET.hop = async function (sid) {
  if (!NET.isOwner?.() || !NET.user || NET.inDungeon || joining || locked) throw new Error('busy');
  if (sid === NET.serverId) return;
  try { await joinServer(sid); } catch (e) { await joinServer().catch(() => {}); throw e; }
  if (NET.serverId !== sid) throw new Error('busy');
};

/* ---------- Einladungen & Lobby ---------- */
let lobbyUnsub = null;
function listenSocial() {
  const mine = r('invites/' + NET.user.uid);
  const show = s => { NET.pending = { from: s.key, ...s.val(), seenAt: Date.now() }; };
  R.onChildAdded(mine, show); R.onChildChanged(mine, show);
  R.onChildRemoved(mine, s => { if (NET.pending && NET.pending.from === s.key) NET.pending = null; });
  // Nach Verbindungsabbruch neu einem Server beitreten
  let wasOffline = false, wasConnected = false;
  R.onValue(r('.info/connected'), s => {
    if (!s.val()) { if (wasConnected) { wasOffline = true; NET.online = false; } return; }
    wasConnected = true;
    if (wasOffline && !NET.inDungeon) { wasOffline = false; joinServer().catch(e => console.error(e)); }
  });
  watchLobby(NET.user.uid);
  // Globale Nachrichten des Besitzers: kommen bei jedem an, egal auf welchem Server
  R.onChildAdded(r('global'), s => { const v = s.val(); if (v && v.t && Date.now() - (v.ts || 0) < 20000) G.globalMsg(v.n, v.t); });
}
NET.sendGlobal = async text => {
  if (!NET.isOwner()) throw new Error('nur Besitzer');
  text = String(text).trim().slice(0, 120); if (!text) return;
  const old = (await R.get(r('global'))).val() || {};
  for (const [k, v] of Object.entries(old)) if (Date.now() - (v.ts || 0) > 60000) R.remove(r('global/' + k)).catch(() => {});
  await R.set(r('global/' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)), { n: NET.name, t: text, ts: R.serverTimestamp() });
};

function watchLobby(owner) {
  if (lobbyUnsub) lobbyUnsub();
  let first = true; NET.run = {};
  lobbyUnsub = R.onValue(r('lobbies/' + owner), s => {
    const v = s.val() || {}, seats = {};
    for (const k of [1, 2, 3]) if (v.seats && v.seats[k] && typeof v.seats[k].u === 'string' && typeof v.seats[k].n === 'string') seats[k] = v.seats[k];
    NET.seats = seats; NET.lobbyInfo = v.info || null; NET.run = v.run || {};
    const me = NET.user.uid;
    // Gruppenstart: der Leiter schreibt "go", sobald alle bereit sind; alle starten gleichzeitig
    if (first) { first = false; NET.seenGo = v.go ? v.go.id : null; }
    else if (v.go && v.go.id !== NET.seenGo) {
      NET.seenGo = v.go.id;
      if (v.info && Date.now() - NET.goAt > 800) { NET.goAt = Date.now(); G.coopStart(v.go.i, v.go.id); }
    }
    if (v.mob && v.mob !== NET._mob && owner !== me) { NET._mob = v.mob; G.coopSnap(v.mob); }
    if (owner === me && v.hits) for (const [u, str] of Object.entries(v.hits)) if (NET._hits[u] !== str) { NET._hits[u] = str; G.coopHits(u, str); }
    if (owner !== me && v.ev && v.ev[me] && v.ev[me] !== NET._ev) { NET._ev = v.ev[me]; G.coopEvIn(v.ev[me]); }
    if (owner === me && v.info && Object.keys(seats).length && v.info.r && Object.values(seats).every(x => x.r) && !NET.goBusy) {
      NET.goBusy = true;
      const id = Date.now().toString(36);
      R.set(r(`lobbies/${me}/go`), { i: Number(v.info.s) || 0, id })
        .then(() => R.update(r(`lobbies/${me}/info`), { r: false })).catch(e => console.warn(e))
        .finally(() => setTimeout(() => { NET.goBusy = false; }, 1500));
    }
    if (owner !== me && NET.lobbyOwner === owner && (!v.info || !Object.values(seats).some(x => x.u === me))) {
      NET.lobbyOwner = null; G.say('Die Gruppe wurde aufgelöst'); watchLobby(me);
    }
  });
}

NET.invite = async function (uid) {
  if (NET.lobbyOwner) return G.say('Nur der Gruppenleiter kann einladen');
  if (Date.now() - (NET.invitedAt[uid] || 0) < 10000) return;
  NET.invitedAt[uid] = Date.now(); NET.noCoop = false; // Regeln-Check wird bei jeder Einladung neu gemacht
  const P = G.P_(), me = NET.user.uid;
  try {
    const info = r(`lobbies/${me}/info`);
    await R.onDisconnect(r(`lobbies/${me}`)).remove();
    try { await R.set(info, { d: G.dungeonIndex(), s: G.dungeonSel(), r: false, n: NET.name, l: P.lvl, c: P.cls }); }
    catch (e) { // alte Datenbank-Regeln kennen Bereit/Auswahl noch nicht: Einladen klappt trotzdem
      NET.noCoop = true; await R.set(info, { d: G.dungeonIndex(), n: NET.name, l: P.lvl, c: P.cls });
    }
    const inv = r(`invites/${uid}/${me}`);
    await R.onDisconnect(inv).remove();
    await R.set(inv, { n: NET.name, d: G.dungeonIndex(), t: R.serverTimestamp() });
    // Regeln-Check: fehlen die neuen Firebase-Regeln, wird der Gruppenmodus vorher abgeschaltet statt mitten im Dungeon zu scheitern
    R.set(r(`lobbies/${me}/mob`), 'p,0,0,0,0,' + G.BUILD).catch(() => { NET.noCoop = true; G.say('Firebase-Regeln veraltet: database.rules.json neu veröffentlichen'); });
    G.say('Einladung gesendet');
  } catch (e) { console.warn(e); G.say('Einladen fehlgeschlagen'); }
};

NET.goAt = 0; NET._hits = {};
// Auswahl des Leiters (alle sehen dasselbe Dungeon) und Bereit-Status
NET.setSel = async function (sel) {
  if (NET.lobbyOwner || !NET.lobbyInfo) return;
  const me = NET.user.uid;
  try {
    await R.update(r(`lobbies/${me}/info`), { s: sel, r: false });
    for (const k of Object.keys(NET.seats)) R.set(r(`lobbies/${me}/seats/${k}/r`), false).catch(() => {});
  } catch (e) { console.warn(e); NET.noCoop = true; }
};
NET.setReady = async function (v) {
  try {
    if (NET.lobbyOwner) await R.set(r(`lobbies/${NET.lobbyOwner}/seats/${NET.mySeat}/r`), !!v);
    else if (NET.lobbyInfo) await R.update(r(`lobbies/${NET.user.uid}/info`), { r: !!v });
  } catch (e) { console.warn(e); NET.noCoop = true; G.say('Bereit geht erst, wenn die neuen Firebase-Regeln veröffentlicht sind'); }
};
NET.clearReady = () => { if (NET.lobbyOwner) R.set(r(`lobbies/${NET.lobbyOwner}/seats/${NET.mySeat}/r`), false).catch(() => {}); else if (NET.lobbyInfo) R.update(r(`lobbies/${NET.user.uid}/info`), { r: false }).catch(() => {}); };
// Dungeon-Server: Gegner-Zustand (Host), Treffer (Gäste), Ereignisse (Host an Gast)
NET.coopSend = (kind, str, uid) => {
  const owner = NET.lobbyOwner || NET.user.uid;
  const path = kind === 'mob' ? `lobbies/${owner}/mob` : kind === 'hits' ? `lobbies/${owner}/hits/${NET.user.uid}` : `lobbies/${owner}/ev/${uid}`;
  return R.set(r(path), str);
};
NET.coopClear = host => {
  const owner = NET.lobbyOwner || NET.user.uid;
  if (host) { R.remove(r(`lobbies/${owner}/mob`)).catch(() => {}); R.remove(r(`lobbies/${owner}/ev`)).catch(() => {}); }
  else R.remove(r(`lobbies/${owner}/hits/${NET.user.uid}`)).catch(() => {});
  NET._mob = NET._ev = null; NET._hits = {};
};
// Beim Dungeon verlässt man den Farm-Server und kommt nach dem Dungeon zurück
let keepLobby = false;
NET.toDungeon = async () => { NET.inDungeon = true; keepLobby = true; try { await leaveServer(); } finally { keepLobby = false; } };
NET.toFarm = async () => { NET.inDungeon = false; keepLobby = true; try { await joinServer(); } catch (e) { console.warn(e); } finally { keepLobby = false; } };
// Mitspieler im Dungeon: eigene Position ca. 6x pro Sekunde
let ranIn = null;
setInterval(() => {
  if (!NET.user) return;
  const owner = NET.lobbyOwner || NET.user.uid, node = r(`lobbies/${owner}/run/${NET.user.uid}`);
  const inD = G.coopPos && G.coopPos() && (NET.lobbyOwner || Object.keys(NET.seats).length);
  if (inD) {
    const q = G.coopPos();
    if (ranIn !== owner) { ranIn = owner; R.onDisconnect(node).remove().catch(() => {}); }
    const e = noEmRun ? 0 : G.emoRun?.() || 0, rec = { x: Math.round(q.x), y: Math.round(q.y), fx: Math.round(q.fx * 100) / 100, fy: Math.round(q.fy * 100) / 100, w: q.w, hp: q.hp, mx: q.mx };
    if (e) rec.e = e;
    R.set(node, rec).catch(() => { if (e) noEmRun = true; });
  } else if (ranIn) { R.remove(r(`lobbies/${ranIn}/run/${NET.user.uid}`)).catch(() => {}); ranIn = null; }
}, 100);

NET.decline = async function () {
  const p = NET.pending; if (!p) return; NET.pending = null;
  await R.remove(r(`invites/${NET.user.uid}/${p.from}`)).catch(() => {});
};

NET.accept = async function () {
  const p = NET.pending; if (!p) return; NET.pending = null;
  const me = NET.user.uid, P = G.P_();
  try {
    await leaveLobby();
    for (const k of [1, 2, 3]) {
      const seat = r(`lobbies/${p.from}/seats/${k}`);
      if ((await R.get(seat)).exists()) continue;
      try { await R.set(seat, { u: me, n: NET.name, l: P.lvl, c: P.cls }); } catch { continue; }
      await R.onDisconnect(seat).remove();
      NET.lobbyOwner = p.from; NET.mySeat = k; NET.noCoop = false;
      R.set(r(`lobbies/${p.from}/hits/${me}`), 'p').catch(() => { NET.noCoop = true; G.say('Firebase-Regeln veraltet: Koop-Dungeon nicht möglich'); });
      watchLobby(p.from);
      await R.remove(r(`invites/${me}/${p.from}`));
      G.openDungeon();
      return;
    }
    G.say('Die Gruppe ist voll');
  } catch (e) { console.warn(e); G.say('Beitreten fehlgeschlagen'); }
};

async function leaveLobby() {
  const me = NET.user.uid;
  if (NET.lobbyOwner) {
    const seat = r(`lobbies/${NET.lobbyOwner}/seats/${NET.mySeat}`);
    NET.lobbyOwner = null;
    await R.remove(seat); watchLobby(me);
  } else await R.remove(r(`lobbies/${me}`));
}
NET.leaveLobby = () => leaveLobby().catch(e => console.warn(e));

// Besitzer: alle Konten auflisten
NET.listAccounts = async function () {
  if (!NET.isOwner?.() || !NET.user) throw new Error('owner');
  const qs = await S.getDocs(S.collection(fs, 'users'));
  return qs.docs.filter(d => d.id !== OWNER).map(d => { const v = d.data() || {}, g = v.data || {}; return { uid: d.id, n: String(v.name || '?'), l: g.lvl | 0, c: g.coins | 0 }; });
};
// Besitzer: Konto sperren und alle Daten löschen (Spielstand, Sicherungen, Bestenliste, Server-Plätze). Gibt einen Bericht zurück.
NET.deletePlayer = async function (uid) {
  if (!NET.isOwner?.() || !NET.user || typeof uid !== 'string' || !uid || uid === OWNER) throw new Error('nicht möglich');
  const rep = { steps: [], ok: false };
  // 1. Sperren zuerst: danach kann das Konto nichts mehr schreiben. Schlägt das fehl, wird nichts gelöscht.
  await S.setDoc(S.doc(fs, 'banned', uid), { at: S.serverTimestamp() });
  await R.set(r('banned/' + uid), true);
  rep.steps.push('gesperrt');
  const step = async (n, f) => { try { await f(); rep.steps.push(n); } catch (e) { rep.steps.push(n + ' FEHLER: ' + (e.code || e.message)); rep.fail = true; } };
  const ref = S.doc(fs, 'users', uid);
  const bk = [...Array(12).keys()].map(i => 'b' + i).concat([...Array(14).keys()].map(i => 'd' + i), ['conflict']);
  await step('Sicherungen', () => Promise.all(bk.map(b => S.deleteDoc(S.doc(ref, 'backups', b)))));
  await step('Spielstand', () => S.deleteDoc(ref));
  await step('Bestenliste', () => R.remove(r('board/' + uid)));
  await step('Server', () => Promise.all([...Array(50).keys()].map(async i => {
    const id = 'farm-' + (i + 1), sn = (await R.get(r('slots/' + id))).val() || {};
    await Promise.all(Object.entries(sn).filter(([, v]) => v === uid).map(([k]) => R.remove(r(`slots/${id}/${k}`))));
    await R.remove(r(`players/${id}/${uid}`));
  })));
  await step('Gruppe', () => R.remove(r('lobbies/' + uid)));
  // Gegenprüfung vom Server
  try {
    const gone = !(await S.getDocFromServer(ref)).exists() && !(await R.get(r('board/' + uid))).exists();
    rep.steps.push(gone ? 'geprüft: weg' : 'PRÜFUNG FEHLGESCHLAGEN');
    rep.ok = gone && !rep.fail;
  } catch (e) { rep.steps.push('Prüfung nicht möglich'); }
  return rep;
};
// Besitzer: Geschenk an Konten senden (landet bei jedem Empfänger, auch wenn er gerade offline ist)
NET.sendGifts = async function (uids, coins, text, items) {
  coins = Math.floor(coins) || 0; items = Array.isArray(items) ? items : [];
  if (!NET.isOwner?.() || !NET.user || !Array.isArray(uids) || !(coins >= 0 && coins <= 1e8) || items.length > 10 || !items.every(t => typeof t === 'string' && /^[wapms]:[A-Za-z0-9]{1,12}$/.test(t)) || !(coins >= 1 || items.length)) throw new Error('nicht möglich');
  text = String(text || '').slice(0, 120); const at = Date.now(), res = { ok: 0, fail: 0 };
  await Promise.all([...new Set(uids)].filter(u => typeof u === 'string' && u && u !== OWNER).map(async (u, i) => {
    try { await R.set(r(`gifts/${u}/${at.toString(36)}${i.toString(36)}`), { c: coins, t: text, at, ...(items.length ? { it: [...new Set(items)].join(',') } : {}) }); res.ok++; } catch (e) { console.warn('Geschenk', u, e); res.fail++; }
  }));
  return res;
};
// Empfänger: Geschenk öffnen. Erst wird es in der Cloud entfernt, erst danach gibt es die Münzen (so kann es nie doppelt eingelöst werden).

// ---------- Markt: Angebote liegen in der Realtime Database (für alle Server gleich) ----------
// market/{id} = { s: Verkäufer-UID, n: Name, k: 'w'|'a', i: Gegenstands-ID, p: Preis, t: Zeit, b?: Käufer-UID }
const mkOk = () => { if (!NET.user || !NET.ready || locked) throw new Error('offline'); };
NET.marketList = async function () {
  mkOk();
  const snap = await R.get(R.query(r('market'), R.orderByChild('t'), R.limitToLast(120)));
  const rows = [];
  const add = (id, v) => { if (v && typeof v.s === 'string' && typeof v.i === 'string' && (v.k === 'w' || v.k === 'a' || v.k === 'p') && v.p >= 1) rows.push({ id, s: v.s, n: String(v.n || '?'), k: v.k, i: v.i, p: Math.floor(v.p), t: v.t || 0, b: v.b || null }); };
  if (snap.forEach) snap.forEach(c => { add(c.key, c.val()) }); else for (const [k, v] of Object.entries(snap.val() || {})) add(k, v);
  return rows.sort((a, b) => b.t - a.t);
};
NET.marketMine = async function () {
  mkOk();
  const snap = await R.get(R.query(r('market'), R.orderByChild('s'), R.equalTo(NET.user.uid)));
  const rows = [];
  for (const [k, v] of Object.entries(snap.val() || {})) if (v && (v.k === 'w' || v.k === 'a' || v.k === 'p') && v.p >= 1) rows.push({ id: k, s: v.s, n: v.n, k: v.k, i: String(v.i), p: Math.floor(v.p), t: v.t || 0, b: v.b || null });
  return rows.sort((a, b) => b.t - a.t);
};
NET.marketKey = () => { mkOk(); return R.push(r('market')).key; };
NET.marketPut = async function (key, k, i, p) {
  mkOk();
  p = Math.floor(p);
  if (!(k === 'w' || k === 'a' || k === 'p') || typeof i !== 'string' || i.length > 12 || !(p >= 1 && p <= 1e9)) throw new Error('bad');
  await R.set(r('market/' + key), { s: NET.user.uid, n: NET.name, k, i, p, t: R.serverTimestamp() });
};
// Kauf: EIN gemeinsames Update. Das Angebot wird als verkauft markiert, der Käufer bekommt eine Quittung und der Verkäufer eine Auszahlung.
// Die Regeln erlauben das Markieren nur, wenn beides im selben Update mitgeschrieben wird, und nur einmal.
NET.marketBuy = async function (id) {
  mkOk();
  const me = NET.user.uid, v = (await R.get(r('market/' + id))).val();
  if (!v || v.b || v.s === me || !(v.p >= 1)) throw new Error('weg');
  const t = Date.now(), rec = { k: v.k, i: String(v.i), p: Math.floor(v.p), s: v.s, t }, pay = { k: v.k, i: String(v.i), p: Math.floor(v.p), b: me, t };
  try { await R.update(R.ref(db), { ['market/' + id + '/b']: me, ['receipts/' + me + '/' + id]: rec, ['payouts/' + v.s + '/' + id]: pay }); }
  catch (e) { console.warn('Kauf', e?.code || e); throw new Error('weg'); }
  return rec;
};
// Zurückholen: nur, solange noch nicht verkauft (Transaktion)
NET.marketTake = async function (id) {
  mkOk();
  let saw = null;
  const res = await R.runTransaction(r('market/' + id), cur => {
    saw = cur;
    if (!cur) return null;
    if (cur.s !== NET.user.uid || cur.b) return;
    return null;
  }, { applyLocally: false });
  if (!res.committed || !saw || saw.s !== NET.user.uid || saw.b) throw new Error('weg');
  return { k: saw.k, i: String(saw.i), p: Math.floor(saw.p) };
};
// Alles, was der Spieler für den Abgleich braucht: Quittungen (gekauft), Auszahlungen (verkauft), eigene Angebote
NET.marketSync = async function () {
  mkOk();
  const me = NET.user.uid, [rc, pa, mi] = await Promise.all([R.get(r('receipts/' + me)), R.get(r('payouts/' + me)), R.get(R.query(r('market'), R.orderByChild('s'), R.equalTo(me)))]);
  const ok = v => v && (v.k === 'w' || v.k === 'a' || v.k === 'p') && typeof v.i === 'string' && v.p >= 1;
  const out = { receipts: [], payouts: [], listings: {} };
  for (const [id, v] of Object.entries(rc.val() || {})) if (ok(v)) out.receipts.push({ id, k: v.k, i: v.i, p: Math.floor(v.p) });
  for (const [id, v] of Object.entries(pa.val() || {})) if (ok(v)) out.payouts.push({ id, k: v.k, i: v.i, p: Math.floor(v.p) });
  for (const [id, v] of Object.entries(mi.val() || {})) if (v) out.listings[id] = { b: v.b || null };
  return out;
};
// Erledigte Belege/Angebote entfernen (nur eigene)
NET.marketDel = async function (kind, id) {
  mkOk();
  if (!['receipts', 'payouts', 'market'].includes(kind) || !/^[-\w]{3,40}$/.test(id)) throw new Error('bad');
  await R.remove(r(kind === 'market' ? 'market/' + id : kind + '/' + NET.user.uid + '/' + id));
};
const claiming = new Set();
NET.claimGift = async function (id) {
  if (!NET.user || !NET.ready || claiming.has(id)) throw new Error('busy');
  claiming.add(id);
  try {
    const ref = r(`gifts/${NET.user.uid}/${id}`), g = (await R.get(ref)).val();
    if (!g || !(g.c >= 1)) throw new Error('weg');
    await R.remove(ref);
    return Math.min(1e9, Math.floor(g.c));
  } finally { claiming.delete(id); }
};
NET.dropGift = async function (id) { // nur das eigene Geschenk löschen (Verbuchung passiert vorher im Spielstand)
  if (!NET.user || !NET.ready || typeof id !== 'string') throw new Error('busy');
  await R.remove(r(`gifts/${NET.user.uid}/${id}`));
};
for (const k of ['dropGift', 'isOwner', 'repair', 'listPlayers', 'hop', 'isVerified', 'listAccounts', 'deletePlayer', 'sendGifts', 'claimGift', 'marketList', 'marketMine', 'marketSell', 'marketBuy', 'marketTake', 'marketKey', 'marketPut', 'marketSync', 'marketDel', 'flush']) if (k in NET) Object.defineProperty(NET, k, { writable: false, configurable: false });
boot();
