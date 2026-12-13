// Recettes : carnet de recettes partagé, application web installable (PWA) avec synchronisation Firebase.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInAnonymously, GoogleAuthProvider,
  linkWithPopup, signInWithPopup, signInWithCredential, signOut, connectAuthEmulator
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, getDoc, setDoc, updateDoc, deleteDoc, onSnapshot,
  query, where, writeBatch, connectFirestoreEmulator
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

/* ============================================================
   Modèle de données (voir aussi firestore.rules)
   profiles/{uid}                 name, color, updatedAt
   recipes/{id}                   ownerId, public, title, servings, prep, cook, tags[],
                                  ingredients[], steps[], notes, source, thumb, photoId,
                                  copiedFrom{ownerId, recipeId, title}|null, createdAt, updatedAt
   photos/{id}                    ownerId, data (image JPEG en data URL), createdAt
   users/{uid}/plan/{id}          date, recipeId, title, servings, at       (privé)
   users/{uid}/shop/{id}          text, from, done, at                      (privé)
   users/{uid}/meta/favs          ids[]                                     (privé)
   ============================================================ */

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const COLORS = ["#cf3328", "#e07a12", "#2f7d4f", "#2563a8", "#7a4bb3", "#c2417e", "#1f8a8a", "#6b5d3f"];

// ---------- Écran d'erreur au démarrage ----------
function showStartupError(title, message, retry = true) {
  const l = $("#loading");
  if (!l) return;
  l.dataset.error = "1";
  const t = $("#loading-title");
  t.textContent = title;
  t.classList.remove("hide");
  $("#loading-msg").textContent = message;
  $("#loading-retry").classList.toggle("hide", !retry);
}

if (Object.values(firebaseConfig).some((v) => String(v).includes("A_REMPLACER"))) {
  showStartupError("Firebase n'est pas configuré",
    "Renseigne les identifiants du projet Firebase dans le fichier js/firebase-config.js (voir le README).", false);
  throw new Error("firebase-config.js non renseigné");
}

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
auth.languageCode = "fr";
const db = initializeFirestore(fbApp, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});

// Mode test en local uniquement : http://localhost:xxxx/?emulateurs utilise les émulateurs Firebase.
if (["localhost", "127.0.0.1"].includes(location.hostname) && new URLSearchParams(location.search).has("emulateurs")) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
}

// ---------- État ----------
const S = {
  user: null, uid: null, started: false, loaded: false, profileChecked: false,
  people: new Map(), pub: new Map(), mine: new Map(), recipes: new Map(),
  favs: [], favsOk: false, plan: [], shop: [],
  q: "", scope: "all", tag: "", onlyFav: false, sort: "recent", week: 0,
  sel: null, open: null, mode: null, edit: null, cfm: null
};
const unsubs = [];
const photoCache = new Map();
let migrating = false;

// Préférences d'affichage (préfixe « rec. » : Courses est publiée sur le même domaine).
try { Object.assign(S, JSON.parse(localStorage.getItem("rec.prefs") || "{}")); } catch { /* stockage indisponible */ }
const savePrefs = () => { try { localStorage.setItem("rec.prefs", JSON.stringify({ scope: S.scope, sort: S.sort, onlyFav: S.onlyFav })); } catch { /* rien */ } };

// ---------- Utilitaires ----------
const P = (uid) => S.people.get(uid) || {};
const nameOf = (uid) => P(uid).name || "Quelqu’un";
const colorOf = (uid) => (/^#[0-9a-f]{6}$/i.test(P(uid).color || "") ? P(uid).color : "#8a8172");
const av = (uid, cls = "") => `<span class="av ${cls}" style="background:${colorOf(uid)}">${esc((nameOf(uid)[0] || "?").toUpperCase())}</span>`;
// Image acceptée : photo stockée dans l'appli (data URL) ou, pour un import Bergamot, photo hébergée par Bergamot.
const safeImg = (s) => (typeof s === "string" && (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s) || /^https:\/\/[a-z0-9]+\.cloudfront\.net\/[\w.\-/?=&]+$/.test(s)) ? s : "");
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parseYmd = (s) => { const [a, b, c] = s.split("-").map(Number); return new Date(a, b - 1, c); };
const mins = (m) => { m = +m || 0; if (!m) return "–"; const h = Math.floor(m / 60), r = m % 60; return h ? `${h} h${r ? " " + String(r).padStart(2, "0") : ""}` : `${r} min`; };
const isSec = (l) => /^#/.test(l.trim()) || (/:\s*$/.test(l.trim()) && l.trim().length < 40);
const secText = (l) => l.trim().replace(/^#+\s*/, "").replace(/:\s*$/, "");
function imgOf(r, cls = "") {
  const t = safeImg(r.thumb);
  return `<div class="ph ${cls}" style="--c:${colorOf(r.ownerId)}">${esc((r.title || "?")[0].toUpperCase())}${t ? `<img alt="" loading="lazy" src="${esc(t)}">` : ""}`;
}

function toast(m) {
  const t = $("#toast");
  t.textContent = m;
  t.classList.remove("hide");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add("hide"), 2800);
}
function fail(e, msg = "Une erreur est survenue") {
  console.error(e);
  if (e?.code === "unavailable") toast("Hors ligne : la modification sera envoyée plus tard");
  else if (e?.code === "permission-denied") toast("Action refusée par le serveur");
  else if (e?.code === "resource-exhausted") toast("Quota Firebase atteint pour aujourd’hui");
  else toast(msg);
}
// Écriture Firestore : appliquée tout de suite en local, envoyée au serveur dès que possible.
const W = (p) => p.catch((e) => fail(e, "Enregistrement impossible"));

// ---------- Quantités ----------
const FR = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3, "⅛": 0.125 };
function parseQ(s) {
  let t = 0;
  for (const p of s.trim().split(/\s+/)) {
    if (FR[p]) t += FR[p];
    else if (p.includes("/")) { const [a, b] = p.split("/"); t += (+a) / (+b || 1); }
    else { const m = p.match(/^(\d+(?:[.,]\d+)?)([½¼¾⅓⅔])?$/); if (m) t += parseFloat(m[1].replace(",", ".")) + (m[2] ? FR[m[2]] : 0); }
  }
  return t;
}
function fmtQ(n) {
  if (n >= 10) return String(Math.round(n));
  let i = Math.floor(n + 1e-9), r = n - i;
  if (r > 0.94) { i++; r = 0; }
  if (r < 0.06) return String(i || Math.round(n * 100) / 100).replace(".", ",");
  for (const [v, s] of [[0.25, "¼"], [0.5, "½"], [0.75, "¾"], [1 / 3, "⅓"], [2 / 3, "⅔"]]) if (Math.abs(r - v) < 0.05) return (i || "") + s;
  return String(Math.round(n * 10) / 10).replace(".", ",");
}
function scaleLine(l, f) {
  if (Math.abs(f - 1) < 1e-6) return l;
  const m = l.match(/^\s*(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?\s*[½¼¾⅓⅔]?|[½¼¾⅓⅔⅛])/);
  if (!m) return l;
  const n = parseQ(m[1]);
  if (!n) return l;
  return fmtQ(n * f) + (/\s$/.test(m[1]) ? " " : "") + l.slice(m[0].length);
}

// ---------- Authentification ----------
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    stopListeners();
    try {
      await signInAnonymously(auth);
    } catch (e) {
      console.error(e);
      const notAnon = "La connexion anonyme n'est pas activée dans Firebase (Authentication > Méthode de connexion > Anonyme).";
      const messages = {
        "auth/network-request-failed": "Le serveur est injoignable. Vérifie ta connexion Internet, puis réessaie.",
        "auth/admin-restricted-operation": notAnon,
        "auth/operation-not-allowed": notAnon,
        "auth/invalid-api-key": "La clé apiKey de js/firebase-config.js est invalide.",
        "auth/api-key-not-valid.-please-pass-a-valid-api-key.": "La clé apiKey de js/firebase-config.js est invalide.",
        "auth/unauthorized-domain": `Le domaine ${location.hostname} n'est pas autorisé dans Firebase (Authentication > Paramètres > Domaines autorisés).`
      };
      showStartupError("Connexion impossible", messages[e.code] || `Erreur : ${e.code || e.message}`);
    }
    return;
  }
  const changed = S.uid !== user.uid;
  S.user = user;
  if (changed || !S.started) startApp(user.uid);
  else render();
});

async function googleSignIn() {
  const provider = new GoogleAuthProvider();
  const cur = auth.currentUser;
  try {
    if (cur?.isAnonymous) {
      // On rattache le compte anonyme au compte Google : les recettes sont conservées.
      await linkWithPopup(cur, provider);
      await auth.currentUser.reload();
      S.user = auth.currentUser;
      toast("Connecté avec Google");
      closeDlg();
      if (!S.people.has(S.uid)) welcome();
      render();
    } else {
      await signInWithPopup(auth, provider);
      closeDlg();
    }
  } catch (e) {
    if (e.code === "auth/credential-already-in-use") {
      // Ce compte Google existe déjà : on s'y connecte et on y rapatrie les données du compte anonyme.
      const credential = GoogleAuthProvider.credentialFromError(e);
      await moveToAccount(credential);
      closeDlg();
    } else if (e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") {
      fail(e, "Connexion Google impossible");
    }
  }
}

// Recopie les recettes, le planning, les courses et les favoris du compte anonyme vers le compte Google.
async function moveToAccount(credential) {
  const old = {
    recipes: [...S.mine.values()], plan: [...S.plan], shop: [...S.shop], favs: [...S.favs], profile: S.people.get(S.uid)
  };
  migrating = true;
  try {
    // Les anciennes recettes publiques deviennent privées, pour ne pas apparaître en double.
    const pubs = old.recipes.filter((r) => r.public);
    if (pubs.length) await commitOps(pubs.map((r) => (b) => b.update(doc(db, "recipes", r.id), { public: false })));
    const result = await signInWithCredential(auth, credential);
    const nu = result.user.uid;
    const idMap = new Map();
    const ops = [];
    for (const r of old.recipes) {
      const ref = doc(collection(db, "recipes"));
      idMap.set(r.id, ref.id);
      const { id, ...d } = r;
      ops.push((b) => b.set(ref, { ...d, ownerId: nu, updatedAt: Date.now() }));
    }
    for (const p of old.plan) {
      const { id, ...d } = p;
      ops.push((b) => b.set(doc(collection(db, "users", nu, "plan")), { ...d, recipeId: idMap.get(d.recipeId) || d.recipeId }));
    }
    for (const i of old.shop) {
      const { id, ...d } = i;
      ops.push((b) => b.set(doc(collection(db, "users", nu, "shop")), d));
    }
    const favSnap = await getDoc(doc(db, "users", nu, "meta", "favs")).catch(() => null);
    const favs = new Set(favSnap?.exists() ? favSnap.data().ids || [] : []);
    for (const f of old.favs) favs.add(idMap.get(f) || f);
    ops.push((b) => b.set(doc(db, "users", nu, "meta", "favs"), { ids: [...favs] }));
    const prof = await getDoc(doc(db, "profiles", nu)).catch(() => null);
    if (!prof?.exists() && old.profile) ops.push((b) => b.set(doc(db, "profiles", nu), { name: old.profile.name, color: old.profile.color, updatedAt: Date.now() }));
    await commitOps(ops);
    toast("Connecté avec Google");
  } catch (e) {
    fail(e, "Connexion Google impossible");
  } finally {
    migrating = false;
  }
}

async function commitOps(ops) {
  for (let i = 0; i < ops.length; i += 400) {
    const b = writeBatch(db);
    ops.slice(i, i + 400).forEach((op) => op(b));
    await b.commit();
  }
}

// ---------- Écoute temps réel ----------
function stopListeners() {
  while (unsubs.length) unsubs.pop()();
  S.people.clear(); S.pub.clear(); S.mine.clear(); S.recipes.clear();
  S.plan = []; S.shop = []; S.favs = []; S.favsOk = false;
  S.started = false; S.loaded = false; S.profileChecked = false;
}

function mergeRecipes() {
  S.recipes = new Map([...S.pub, ...S.mine]);
}

function startApp(uid) {
  stopListeners();
  S.uid = uid;
  S.started = true;
  const onErr = (e) => fail(e, "Lecture impossible");
  unsubs.push(onSnapshot(collection(db, "profiles"), (snap) => {
    S.people = new Map(snap.docs.map((d) => [d.id, d.data()]));
    if (!snap.metadata.fromCache && !S.profileChecked) {
      S.profileChecked = true;
      if (!S.people.has(S.uid) && !migrating) welcome();
    }
    render();
  }, onErr));
  unsubs.push(onSnapshot(query(collection(db, "recipes"), where("public", "==", true)), (snap) => {
    S.pub = new Map(snap.docs.map((d) => [d.id, { ...d.data(), id: d.id }]));
    if (!snap.metadata.fromCache) S.loaded = true;
    mergeRecipes(); render();
  }, onErr));
  unsubs.push(onSnapshot(query(collection(db, "recipes"), where("ownerId", "==", uid)), (snap) => {
    S.mine = new Map(snap.docs.map((d) => [d.id, { ...d.data(), id: d.id }]));
    mergeRecipes(); render();
  }, onErr));
  unsubs.push(onSnapshot(doc(db, "users", uid, "meta", "favs"), (s) => {
    if (!s.metadata.fromCache) S.favsOk = true;
    S.favs = s.exists() ? [...(s.data().ids || [])] : [];
    render();
  }, onErr));
  unsubs.push(onSnapshot(collection(db, "users", uid, "plan"), (s) => { S.plan = s.docs.map((d) => ({ ...d.data(), id: d.id })); render(); }, onErr));
  unsubs.push(onSnapshot(collection(db, "users", uid, "shop"), (s) => { S.shop = s.docs.map((d) => ({ ...d.data(), id: d.id })); render(); }, onErr));
  render();
}

const planCol = () => collection(db, "users", S.uid, "plan");
const shopCol = () => collection(db, "users", S.uid, "shop");

// ---------- Rendu ----------
const view = () => (["planning", "courses"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "recettes");
let rq = 0;
function render() { if (rq) return; rq = requestAnimationFrame(() => { rq = 0; draw(); }); }
function draw() {
  if (!S.started) return;
  const v = view();
  for (const a of document.querySelectorAll("#tabs a,#bnav a")) {
    if (a.getAttribute("href") === "#" + v) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
  const mb = $("#meBtn");
  if (S.people.has(S.uid)) { mb.classList.remove("hide"); mb.innerHTML = av(S.uid) + `<span>${esc(nameOf(S.uid))}</span>`; }
  const m = $("#main");
  const active = document.activeElement;
  const keep = active && active.id && m.contains(active) ? [active.id, active.selectionStart] : null;
  m.innerHTML = v === "planning" ? drawPlan() : v === "courses" ? drawShop() : drawList();
  if (keep) {
    const el = document.getElementById(keep[0]);
    if (el) { el.focus(); try { el.setSelectionRange(keep[1], keep[1]); } catch { /* champ sans sélection */ } }
  }
  if (S.mode === "detail") drawDetail();
}

function filtered() {
  const q = S.q.trim().toLowerCase();
  let rs = [...S.recipes.values()];
  if (S.scope === "all") rs = rs.filter((r) => r.public);
  else if (S.scope === "me") rs = rs.filter((r) => r.ownerId === S.uid);
  else rs = rs.filter((r) => r.ownerId === S.scope && r.public);
  if (S.onlyFav) rs = rs.filter((r) => S.favs.includes(r.id));
  if (S.tag) rs = rs.filter((r) => (r.tags || []).includes(S.tag));
  if (q) rs = rs.filter((r) => [r.title, (r.tags || []).join(" "), (r.ingredients || []).join(" "), nameOf(r.ownerId)].join(" ").toLowerCase().includes(q));
  const tt = (r) => (+r.prep || 0) + (+r.cook || 0) || 1e9;
  rs.sort(S.sort === "az" ? (a, b) => (a.title || "").localeCompare(b.title || "", "fr")
    : S.sort === "time" ? (a, b) => tt(a) - tt(b)
    : (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return rs;
}

function installBanner() {
  let hidden = false;
  try { hidden = !!localStorage.getItem("rec.hideInstall"); } catch { /* rien */ }
  if (hidden || isStandalone) return "";
  if (deferredInstall) return `<div class="banner"><span>Installe l’appli sur ton téléphone pour l’ouvrir en un geste.</span><button class="bt" data-a="install">Installer</button></div>`;
  if (isIos) return `<div class="banner"><span>Pour installer l’appli : dans Safari, touche Partager, puis « Sur l’écran d’accueil ». Ouvre-la ensuite depuis son icône.</span><button class="ic" data-a="hideinstall" aria-label="Masquer">✕</button></div>`;
  return "";
}

function drawList() {
  const all = [...S.recipes.values()];
  const pubCount = (uid) => all.filter((r) => r.ownerId === uid && r.public).length;
  const authors = [...new Set(all.filter((r) => r.public && r.ownerId !== S.uid).map((r) => r.ownerId))]
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b), "fr"));
  const scope = [
    `<button class="chip t" data-a="scope" data-v="all" aria-pressed="${S.scope === "all"}">Tout le monde · ${all.filter((r) => r.public).length}</button>`,
    `<button class="chip" data-a="scope" data-v="me" aria-pressed="${S.scope === "me"}">${av(S.uid, "s")}Mes recettes · ${S.mine.size}</button>`,
    ...authors.map((u) => `<button class="chip" data-a="scope" data-v="${esc(u)}" aria-pressed="${S.scope === u}">${av(u, "s")}${esc(nameOf(u))} · ${pubCount(u)}</button>`)
  ].join("");
  const tags = [...new Set(all.flatMap((r) => r.tags || []))].sort((a, b) => a.localeCompare(b, "fr"));
  const rs = filtered();
  let body;
  if (!S.loaded && !all.length) body = `<div class="empty"><p class="mut">Chargement des recettes…</p></div>`;
  else if (!rs.length && S.scope === "me" && !S.mine.size) body = `<div class="empty"><h2>Ton carnet est vide</h2><p class="mut">Tes recettes restent privées. Tu choisis ensuite celles que tu publies pour tout le monde.</p><div class="row" style="justify-content:center"><button class="bt" data-a="new">Nouvelle recette</button><button class="b2" data-a="import">Importer (Bergamot…)</button></div></div>`;
  else if (!rs.length && S.scope === "all" && !S.q && !S.tag && !S.onlyFav) body = `<div class="empty"><h2>Aucune recette publique</h2><p class="mut">Personne n’a encore publié de recette. Ajoute les tiennes dans « Mes recettes », puis publie celles que tu veux partager.</p><button class="bt" data-a="new">Nouvelle recette</button></div>`;
  else if (!rs.length) body = `<div class="empty"><p class="mut">Aucune recette ne correspond.</p><button class="b2" data-a="clear">Effacer les filtres</button></div>`;
  else body = `<div class="grid">${rs.map(card).join("")}</div>`;
  const selbar = S.sel ? `<div class="selbar"><span>${S.sel.size} sélectionnée${S.sel.size > 1 ? "s" : ""}</span><button class="bt" data-a="selpub"${S.sel.size ? "" : " disabled"}>Publier</button><button class="b2" data-a="selpriv"${S.sel.size ? "" : " disabled"}>Rendre privées</button><button class="ic" data-a="selend" aria-label="Terminer la sélection" style="color:inherit">✕</button></div>` : "";
  return `<div class="wrap">${installBanner()}
  <div class="tools"><input id="q" type="search" placeholder="Rechercher une recette, un ingrédient…" value="${esc(S.q)}" autocomplete="off">
   <div class="row"><button class="bt" data-a="new" aria-label="Nouvelle recette">+<span class="lg"> Nouvelle</span></button><button class="b2 ic" data-a="import" title="Importer (Bergamot ou texte)" aria-label="Importer des recettes">⇩</button></div></div>
  <div class="chips">${scope}</div>
  <div class="chips">${S.scope === "me" && S.mine.size && !S.sel ? `<button class="chip t" data-a="selstart">Sélectionner pour publier</button>` : ""}
   <button class="chip t" data-a="fav" aria-pressed="${S.onlyFav}">♥ Favoris</button>
   <select id="sort" style="width:auto;min-height:40px;border-radius:999px;padding:0 12px" aria-label="Trier">
    <option value="recent"${S.sort === "recent" ? " selected" : ""}>Récentes</option><option value="az"${S.sort === "az" ? " selected" : ""}>A → Z</option><option value="time"${S.sort === "time" ? " selected" : ""}>Plus rapides</option></select>
   ${tags.map((t) => `<button class="chip t" data-a="tag" data-v="${esc(t)}" aria-pressed="${S.tag === t}">${esc(t)}</button>`).join("")}</div>
  ${body}${selbar}</div>`;
}

function card(r) {
  const t = (+r.prep || 0) + (+r.cook || 0), mine = r.ownerId === S.uid, sel = S.sel && S.sel.has(r.id);
  const badge = mine && S.scope === "me" ? `<span class="badge${r.public ? " pub" : ""}">${r.public ? "Publique" : "Privée"}</span>` : "";
  return `<button class="card${sel ? " sel" : ""}" data-a="${S.sel ? "selone" : "open"}" data-k="${esc(r.id)}">${imgOf(r)}${badge}${S.favs.includes(r.id) ? '<span class="fav">♥</span>' : ""}${sel ? '<span class="tick">✓</span>' : ""}</div>
  <div class="tx"><h3>${esc(r.title || "Sans titre")}</h3><div class="by">${av(r.ownerId, "s")}<span>${esc(mine ? "Moi" : nameOf(r.ownerId))}${t ? " · " + mins(t) : ""}</span></div></div></button>`;
}

// ---------- Fiche recette ----------
function openDetail(id) {
  const r = S.recipes.get(id);
  if (!r) return;
  S.mode = "detail";
  S.open = { id, srv: +r.servings || 0, ing: new Set(), st: new Set() };
  showSheet();
  drawDetail();
  $("#sheet").scrollTop = 0;
  loadPhoto(r);
}
async function loadPhoto(r) {
  if (!r.photoId || photoCache.has(r.photoId)) return;
  try {
    const s = await getDoc(doc(db, "photos", r.photoId));
    const d = s.exists() ? safeImg(s.data().data) : "";
    photoCache.set(r.photoId, d);
    if (d && S.mode === "detail" && S.open?.id === r.id) drawDetail();
  } catch { /* on garde la vignette */ }
}
function showSheet() { $("#sheet").classList.remove("hide", "cook"); document.body.style.overflow = "hidden"; }
function closeSheet() {
  S.mode = null; S.open = null; S.edit = null;
  const s = $("#sheet");
  s.classList.add("hide"); s.innerHTML = "";
  document.body.style.overflow = "";
  releaseWake();
}
function drawDetail() {
  const o = S.open, r = o && S.recipes.get(o.id), sh = $("#sheet");
  if (!r) { sh.innerHTML = `<div class="sbar"><button class="ic" data-a="close" aria-label="Fermer">←</button></div><div class="wrap empty"><p class="mut">Cette recette n’est plus disponible.</p></div>`; return; }
  const mine = r.ownerId === S.uid, base = +r.servings || 0, f = base && o.srv ? o.srv / base : 1, fav = S.favs.includes(o.id);
  const ing = (r.ingredients || []).map((l, i) => isSec(l) ? `<li class="sec">${esc(secText(l))}</li>`
    : `<li><label><input type="checkbox" data-a="ing" data-i="${i}"${o.ing.has(i) ? " checked" : ""}><span>${esc(scaleLine(l, f))}</span></label></li>`).join("");
  const st = (r.steps || []).map((l, i) => isSec(l) && l.trim().startsWith("#") ? `<li class="sec">${esc(secText(l))}</li>`
    : `<li data-a="step" data-i="${i}" class="${o.st.has(i) ? "done" : ""}"><span>${esc(l)}</span></li>`).join("");
  const src = /^https:\/\//.test(r.source || "") ? `<p><a href="${esc(r.source)}" target="_blank" rel="noopener">Voir la source</a></p>` : r.source ? `<p class="mut">Source : ${esc(r.source)}</p>` : "";
  const cf = r.copiedFrom ? `<p class="mut" style="margin:0">Copiée de la recette de ${esc(nameOf(r.copiedFrom.ownerId))}</p>` : "";
  const full = r.photoId && photoCache.get(r.photoId);
  const hero = full ? `<div class="ph" style="--c:${colorOf(r.ownerId)}"><img alt="" src="${full}">` : imgOf(r);
  const vis = mine ? `<div class="row" style="margin-top:10px"><span class="vis${r.public ? " pub" : ""}">${r.public ? "Dans mon carnet public" : "Privée"}</span><button class="ghost" data-a="togglepub">${r.public ? "Rendre privée" : "Publier pour tout le monde"}</button></div>` : "";
  sh.innerHTML = `<div class="sbar"><button class="ic" data-a="close" aria-label="Fermer">←</button><span class="sp"></span>
   <button class="ic" data-a="favone" aria-label="Favori" aria-pressed="${fav}" style="color:${fav ? "var(--tom)" : "inherit"}">${fav ? "♥" : "♡"}</button>
   ${mine ? `<button class="ghost" data-a="edit">Modifier</button>` : `<button class="bt" data-a="copy">Copier chez moi</button>`}</div>
  <div class="hero">${hero}</div>
   <div><div class="row">${av(r.ownerId, "s")}<span class="mut">${mine ? "Ma recette" : "Recette de " + esc(nameOf(r.ownerId))}</span></div>
    <h2>${esc(r.title || "Sans titre")}</h2>${cf}
    ${(r.tags || []).length ? `<div class="tags">${r.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>` : ""}
    ${vis}
    <div class="meta">${base ? `<div><small>Portions</small><span class="srv"><button class="ic" data-a="srv" data-v="-1" aria-label="Moins">−</button><b>${o.srv}</b><button class="ic" data-a="srv" data-v="1" aria-label="Plus">+</button></span></div>` : ""}
     <div><small>Préparation</small><b>${mins(r.prep)}</b></div><div><small>Cuisson</small><b>${mins(r.cook)}</b></div></div>
    <div class="acts"><button class="b" data-a="cook">Cuisiner</button><button class="b2" data-a="toshop">Ajouter aux courses</button><button class="b2" data-a="plan1">Planifier</button>${mine ? `<button class="ghost" data-a="del" style="color:var(--tom)">Supprimer</button>` : ""}</div>
   </div></div>
  <div class="body"><section><h3>Ingrédients</h3>${ing ? `<ul class="ing">${ing}</ul>` : '<p class="mut">Aucun ingrédient.</p>'}</section>
   <section><h3>Étapes</h3>${st ? `<ol class="steps">${st}</ol>` : '<p class="mut">Aucune étape.</p>'}
   ${r.notes ? `<h3 style="margin-top:24px">Notes</h3><p style="white-space:pre-wrap">${esc(r.notes)}</p>` : ""}${src}</section></div>`;
}

// ---------- Mode cuisine ----------
let wake = null;
async function holdWake() { try { wake = await navigator.wakeLock?.request("screen"); } catch { wake = null; } }
function releaseWake() { try { wake && wake.release(); } catch { /* rien */ } wake = null; }
document.addEventListener("visibilitychange", () => { if (S.mode === "cook" && document.visibilityState === "visible") holdWake(); });
const TRX = /(\d+(?:[.,]\d+)?)\s*(?:(?:à|-)\s*\d+\s*)?(heures?|h|minutes?|min|mn|secondes?|sec|s)\b/gi;
function timersIn(t) {
  const out = [];
  for (const m of t.matchAll(TRX)) {
    const n = parseFloat(m[1].replace(",", ".")), u = m[2].toLowerCase();
    const s = u.startsWith("h") ? n * 3600 : u.startsWith("s") ? n : n * 60;
    if (s > 0 && s <= 86400 && !out.some((o) => o.s === s)) out.push({ s, l: m[0].trim() });
  }
  return out;
}
function cookSteps(r) { return (r.steps || []).filter((l) => !(isSec(l) && l.trim().startsWith("#"))); }
function openCook() { S.mode = "cook"; S.open.c = 0; $("#sheet").classList.add("cook"); holdWake(); drawCook(); $("#sheet").scrollTop = 0; }
function drawCook() {
  const o = S.open, r = S.recipes.get(o.id);
  if (!r) return closeSheet();
  const st = cookSteps(r), i = Math.min(o.c, Math.max(st.length - 1, 0)), t = st[i] || "Aucune étape.";
  const f = (+r.servings && o.srv) ? o.srv / r.servings : 1;
  $("#sheet").innerHTML = `<div class="sbar"><button class="ic" data-a="uncook" aria-label="Quitter le mode cuisine">✕</button><span class="sp"></span><b>${esc(r.title)}</b><span class="sp"></span></div>
  <div class="cbody"><div class="cnum">Étape ${i + 1} sur ${st.length || 1}</div><p class="ctext">${esc(t)}</p>
   <div class="row">${timersIn(t).map((x) => `<button class="tbtn" data-a="timer" data-s="${x.s}" data-l="${esc(x.l)}">⏱ Minuteur ${esc(x.l)}</button>`).join("")}</div>
   <details class="ci"><summary>Ingrédients${o.srv ? ` pour ${o.srv}` : ""}</summary><ul class="ing">${(r.ingredients || []).map((l, j) => isSec(l) ? `<li class="sec">${esc(secText(l))}</li>` : `<li><label><input type="checkbox" data-a="ing" data-i="${j}"${o.ing.has(j) ? " checked" : ""}><span>${esc(scaleLine(l, f))}</span></label></li>`).join("")}</ul></details></div>
  <div class="cnav"><button class="b2" data-a="cprev"${i === 0 ? " disabled" : ""}>← Précédente</button>${i < st.length - 1 ? `<button class="tbtn" data-a="cnext">Suivante →</button>` : `<button class="bt" data-a="uncook">Terminé</button>`}</div>`;
}

// ---------- Minuteurs ----------
const T = [];
let actx = null, tick = null;
function beep() {
  try {
    if (!actx) return;
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.001, actx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.4, actx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + 0.5);
    o.connect(g).connect(actx.destination);
    o.start(); o.stop(actx.currentTime + 0.55);
  } catch { /* son indisponible */ }
}
function addTimer(s, l) {
  // Sur iPhone, le son doit être débloqué par un geste : on crée le contexte audio ici.
  try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); } catch { /* rien */ }
  T.push({ id: Math.random().toString(36).slice(2), l, end: Date.now() + s * 1000, rang: false });
  drawTimers();
  if (!tick) tick = setInterval(drawTimers, 1000);
}
function drawTimers() {
  const now = Date.now();
  $("#timers").innerHTML = T.map((t) => {
    const left = Math.max(0, Math.round((t.end - now) / 1000));
    if (!left && !t.rang) { t.rang = true; toast("Minuteur " + t.l + " terminé"); try { navigator.vibrate && navigator.vibrate([300, 150, 300]); } catch { /* rien */ } }
    if (!left && (now / 1000 | 0) % 2) beep();
    const h = Math.floor(left / 3600), m = Math.floor(left % 3600 / 60), s = left % 60;
    return `<div class="timer${left ? "" : " ring"}"><span>${left ? (h ? h + ":" : "") + String(m).padStart(h ? 2 : 1, "0") + ":" + String(s).padStart(2, "0") : "Terminé"} · ${esc(t.l)}</span><button data-a="untimer" data-v="${t.id}" aria-label="Arrêter">✕</button></div>`;
  }).join("");
  if (!T.length) { clearInterval(tick); tick = null; }
}

// ---------- Édition ----------
function openEditor(r, pre) {
  S.mode = "edit";
  const d = { ...(r || {}), ...(pre || {}) };
  S.edit = { id: r ? r.id : null, thumb: safeImg(d.thumb), full: "", photoId: d.photoId || "", removed: false, busy: false };
  showSheet();
  const lines = (a) => esc((a || []).join("\n"));
  $("#sheet").innerHTML = `<div class="sbar"><button class="ic" data-a="${r ? "back" : "close"}" aria-label="Annuler">✕</button><b class="sp">${r ? "Modifier la recette" : "Nouvelle recette"}</b><button class="bt" data-a="save">Enregistrer</button></div>
  <form class="form" id="ef" novalidate>
   <label>Titre<input id="e-title" maxlength="150" value="${esc(d.title)}" placeholder="Gratin dauphinois"></label>
   <div class="pick" id="e-pick"></div>
   <div class="three"><label>Portions<input id="e-srv" type="number" inputmode="numeric" min="0" value="${esc(d.servings || "")}"></label>
    <label>Préparation <small>min</small><input id="e-prep" type="number" inputmode="numeric" min="0" value="${esc(d.prep || "")}"></label>
    <label>Cuisson <small>min</small><input id="e-cook" type="number" inputmode="numeric" min="0" value="${esc(d.cook || "")}"></label></div>
   <label>Étiquettes <small>séparées par des virgules : dessert, rapide, végétarien</small><input id="e-tags" value="${esc((d.tags || []).join(", "))}" autocapitalize="none"></label>
   <label>Ingrédients <small>un par ligne, la quantité en premier. Une ligne qui commence par # crée une partie (# Pâte).</small><textarea id="e-ing" rows="8" placeholder="1 kg de pommes de terre&#10;50 cl de crème">${lines(d.ingredients)}</textarea></label>
   <label>Étapes <small>une par ligne</small><textarea id="e-steps" rows="8" placeholder="Préchauffer le four à 180 °C.&#10;Éplucher les pommes de terre.">${lines(d.steps)}</textarea></label>
   <label>Notes<textarea id="e-notes" rows="3">${esc(d.notes)}</textarea></label>
   <label>Source <small>lien ou livre</small><input id="e-src" value="${esc(d.source)}" autocapitalize="none"></label>
   ${r ? "" : `<p class="mut" style="margin:0">La recette sera privée. Tu pourras la publier pour tout le monde ensuite.</p>`}
   <button class="bt" data-a="save" type="button">Enregistrer</button>
  </form>`;
  drawPick();
  $("#sheet").scrollTop = 0;
}
function drawPick() {
  const e = S.edit, p = $("#e-pick");
  if (!p) return;
  const img = e.full || e.thumb;
  p.innerHTML = `<div class="ph" style="--c:${colorOf(S.uid)}">${e.busy ? "…" : ""}${img ? `<img alt="" src="${esc(img)}">` : ""}</div>
  <div class="row"><label class="b2" style="display:inline-flex;align-items:center;min-height:44px;padding:0 14px;border-radius:12px;font-size:16px;cursor:pointer;font-weight:600">${e.busy ? "Préparation…" : img ? "Changer la photo" : "Ajouter une photo"}<input type="file" accept="image/*" id="e-file" class="hide"></label>${img ? '<button class="ghost" data-a="noimg" type="button">Retirer</button>' : ""}</div>`;
}
// Réduit une photo (y compris celles de l'appareil photo de l'iPhone) en JPEG d'une taille donnée.
async function toJpeg(file, max, quality, limit) {
  const bm = await createImageBitmap(file);
  let size = max, q = quality, out = "";
  for (let k = 0; k < 6; k++) {
    const r = Math.min(1, size / Math.max(bm.width, bm.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bm.width * r); c.height = Math.round(bm.height * r);
    c.getContext("2d").drawImage(bm, 0, 0, c.width, c.height);
    out = c.toDataURL("image/jpeg", q);
    if (out.length <= limit) break;
    q = Math.max(0.5, q - 0.1); size = Math.round(size * 0.85);
  }
  return out;
}
async function pickPhoto(file) {
  const e = S.edit;
  e.busy = true; drawPick();
  try {
    e.full = await toJpeg(file, 1400, 0.8, 600000);
    e.thumb = await toJpeg(file, 480, 0.7, 60000);
    e.removed = false;
  } catch (err) {
    console.error(err);
    toast("Cette image n’a pas pu être lue");
  }
  e.busy = false; drawPick();
}
function saveEdit() {
  const g = (id) => $("#" + id).value;
  const title = g("e-title").trim();
  if (!title) { toast("Donne un titre à la recette."); $("#e-title").focus(); return; }
  const e = S.edit;
  if (e.busy) { toast("Attends la fin de la préparation de la photo."); return; }
  const L = (s) => s.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 200).map((x) => x.slice(0, 500));
  const N = (s) => Math.min(10000, Math.max(0, Math.round(+s || 0)));
  const old = e.id ? S.recipes.get(e.id) : null;
  let photoId = e.removed ? "" : (old?.photoId || e.photoId || "");
  const oldPhoto = old?.ownerId === S.uid ? old.photoId : "";
  if (e.full) {
    const pref = doc(collection(db, "photos"));
    W(setDoc(pref, { ownerId: S.uid, data: e.full, createdAt: Date.now() }));
    photoCache.set(pref.id, e.full);
    photoId = pref.id;
  }
  if (oldPhoto && oldPhoto !== photoId) dropPhoto(oldPhoto, e.id);
  const data = {
    ownerId: S.uid, public: old ? !!old.public : false, title: title.slice(0, 150),
    servings: N(g("e-srv")), prep: N(g("e-prep")), cook: N(g("e-cook")),
    tags: [...new Set(g("e-tags").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 20).map((t) => t.slice(0, 40)),
    ingredients: L(g("e-ing")), steps: L(g("e-steps")),
    notes: g("e-notes").trim().slice(0, 5000), source: g("e-src").trim().slice(0, 500),
    thumb: e.removed ? "" : (e.thumb || ""), photoId,
    copiedFrom: old?.copiedFrom || e.copiedFrom || null,
    ...(old?.bergamotId ? { bergamotId: old.bergamotId } : {}),
    createdAt: old?.createdAt || Date.now(), updatedAt: Date.now()
  };
  const ref = old ? doc(db, "recipes", old.id) : doc(collection(db, "recipes"));
  W(setDoc(ref, data));
  S.mine.set(ref.id, { ...data, id: ref.id });
  mergeRecipes();
  toast("Recette enregistrée");
  openDetail(ref.id);
}
// Supprime une photo si plus aucune recette connue ne l'utilise (les copies peuvent la partager).
function dropPhoto(photoId, exceptId) {
  const used = [...S.recipes.values()].some((r) => r.id !== exceptId && r.photoId === photoId);
  if (!used) deleteDoc(doc(db, "photos", photoId)).catch(() => { /* photo d'un autre ou déjà supprimée */ });
}

// ---------- Copier, publier, favoris ----------
function copyRecipe() {
  const r = S.recipes.get(S.open.id);
  if (!r) return;
  const { id, bergamotId, ...rest } = r;
  const data = { ...rest, ownerId: S.uid, public: false, copiedFrom: { ownerId: r.ownerId, recipeId: r.id, title: r.title || "" }, createdAt: Date.now(), updatedAt: Date.now() };
  const ref = doc(collection(db, "recipes"));
  W(setDoc(ref, data));
  S.mine.set(ref.id, { ...data, id: ref.id });
  mergeRecipes();
  toast("Copiée dans tes recettes (privée)");
  openDetail(ref.id);
}
function setPublic(ids, pub) {
  const ops = ids.filter((id) => S.mine.has(id) && !!S.mine.get(id).public !== pub)
    .map((id) => (b) => b.update(doc(db, "recipes", id), { public: pub, updatedAt: Date.now() }));
  if (!ops.length) return 0;
  W(commitOps(ops));
  return ops.length;
}
function toggleFav(id) {
  if (!S.favsOk) { toast("Un instant, chargement…"); return; }
  const s = new Set(S.favs);
  s.has(id) ? s.delete(id) : s.add(id);
  S.favs = [...s];
  render();
  W(setDoc(doc(db, "users", S.uid, "meta", "favs"), { ids: S.favs }));
}

// ---------- Courses ----------
function addToShop(r, f) {
  const items = (r.ingredients || []).filter((l) => !isSec(l)).map((l) => scaleLine(l, f));
  if (!items.length) { toast("Pas d’ingrédient à ajouter."); return 0; }
  const now = Date.now();
  W(commitOps(items.map((t, i) => (b) => b.set(doc(shopCol()), { text: t.slice(0, 300), from: (r.title || "").slice(0, 150), done: false, at: now + i }))));
  return items.length;
}
function drawShop() {
  const open = S.shop.filter((i) => !i.done), done = S.shop.filter((i) => i.done);
  const groups = new Map();
  for (const i of open.sort((a, b) => (a.at || 0) - (b.at || 0))) {
    const g = i.from || "Divers";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(i);
  }
  const li = (i) => `<li><label><input type="checkbox" data-a="shopck" data-v="${esc(i.id)}"${i.done ? " checked" : ""}><span>${esc(i.text)}</span></label></li>`;
  return `<div class="wrap shop"><form class="add" id="addf"><input id="addi" placeholder="Ajouter un article" autocomplete="off" enterkeyhint="done" maxlength="300"><button class="bt" type="submit">Ajouter</button></form>
  ${S.shop.length ? `<div class="row"><button class="b2" data-a="shopcopy"${open.length ? "" : " disabled"}>Copier la liste</button><button class="ghost" data-a="shopclean"${done.length ? "" : " disabled"}>Retirer les cochés</button><button class="ghost" data-a="shopall">Tout vider</button></div>` : ""}
  ${!S.shop.length ? `<div class="empty"><h2>Liste vide</h2><p class="mut">Depuis une recette, touche « Ajouter aux courses » : ses ingrédients arrivent ici, aux bonnes quantités. « Copier la liste » permet de la coller ensuite dans Courses.</p></div>` : ""}
  ${[...groups].map(([g, its]) => `<div class="grp"><h3>${esc(g)}</h3><ul class="ing">${its.map(li).join("")}</ul></div>`).join("")}
  ${done.length ? `<div class="grp"><h3>Dans le panier · ${done.length}</h3><ul class="ing">${done.map(li).join("")}</ul></div>` : ""}</div>`;
}

// ---------- Planning ----------
function weekDays(off) {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + off * 7);
  return [...Array(7)].map((_, i) => { const x = new Date(d); x.setDate(d.getDate() + i); return x; });
}
const DN = ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."];
function drawPlan() {
  const ds = weekDays(S.week), today = ymd(new Date());
  const fmt = (d) => d.toLocaleDateString("fr-FR", { day: "numeric", month: "long" });
  const inWeek = S.plan.filter((p) => p.date >= ymd(ds[0]) && p.date <= ymd(ds[6]));
  return `<div class="wrap"><div class="wk"><button class="ic ghost" data-a="wk" data-v="-1" aria-label="Semaine précédente">‹</button><h2>${S.week === 0 ? "Cette semaine" : "Semaine du " + fmt(ds[0])}</h2><button class="ic ghost" data-a="wk" data-v="1" aria-label="Semaine suivante">›</button></div>
  <div class="row" style="padding-bottom:12px">${S.week ? '<button class="b2" data-a="wk0">Aujourd’hui</button>' : ""}<button class="b2" data-a="weekshop"${inWeek.length ? "" : " disabled"}>Ajouter la semaine aux courses</button></div>
  <div class="days">${ds.map((d, i) => {
    const id = ymd(d), its = S.plan.filter((p) => p.date === id).sort((a, b) => (a.at || 0) - (b.at || 0));
    return `<div class="day${id === today ? " today" : ""}"><h3><span>${DN[i]} ${d.getDate()}</span><button class="ic" data-a="planadd" data-v="${id}" aria-label="Ajouter un repas le ${DN[i]} ${d.getDate()}" style="width:36px;min-height:36px">+</button></h3>
    ${its.map((p) => { const r = S.recipes.get(p.recipeId); return `<div class="pi"><button class="t" data-a="${r ? "open" : "none"}" data-k="${esc(p.recipeId)}">${esc(r?.title || p.title || "Recette supprimée")}${p.servings ? ` <span class="mut">· ${esc(p.servings)} p.</span>` : ""}</button><button class="x" data-a="planrm" data-v="${esc(p.id)}" aria-label="Retirer">✕</button></div>`; }).join("") || '<span class="mut" style="font-size:14px">Rien de prévu</span>'}</div>`;
  }).join("")}</div></div>`;
}
function pickRecipe(date) {
  const list = (q) => [...S.recipes.values()]
    .filter((r) => (r.public || r.ownerId === S.uid) && (!q || (r.title || "").toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => (a.ownerId === S.uid ? 0 : 1) - (b.ownerId === S.uid ? 0 : 1) || (a.title || "").localeCompare(b.title || "", "fr")).slice(0, 60)
    .map((r) => `<button data-a="planpick" data-k="${esc(r.id)}" data-v="${date}">${av(r.ownerId, "s")}<span>${esc(r.title || "Sans titre")}</span></button>`).join("") || '<p class="mut">Aucune recette.</p>';
  dialog(`<h2>${esc(parseYmd(date).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }))}</h2><input id="pq" type="search" placeholder="Chercher une recette" autocomplete="off"><div class="list" id="pl">${list("")}</div><button class="b2" data-a="close-dlg">Fermer</button>`);
  $("#pq").addEventListener("input", (e) => { $("#pl").innerHTML = list(e.target.value); });
}
function planAdd(id, date, srv) {
  const r = S.recipes.get(id);
  if (!r) return;
  W(setDoc(doc(planCol()), { date, recipeId: id, title: (r.title || "").slice(0, 150), servings: srv || +r.servings || 0, at: Date.now() }));
  toast("Ajouté au planning");
}
function planDlg() {
  const r = S.recipes.get(S.open.id);
  dialog(`<h2>Planifier « ${esc(r.title)} »</h2><label style="display:grid;gap:6px;font-weight:600">Jour<input id="pd" type="date" value="${ymd(new Date())}"></label><div class="row"><button class="bt" data-a="plango">Ajouter au planning</button><button class="b2" data-a="close-dlg">Annuler</button></div>`);
}

// ---------- Import d'un texte collé ----------
function parseRecipeText(txt) {
  const lines = txt.split(/\r?\n/).map((l) => l.replace(/^[\s•\-*–·]+/, "").trim()).filter(Boolean);
  const out = { title: "", servings: "", prep: "", cook: "", ingredients: [], steps: [], notes: "" };
  let mode = "head";
  const num = (l, re) => { const m = l.match(re); return m ? +m[1] : ""; };
  for (const l of lines) {
    if (/^ingr[ée]dients?\b/i.test(l)) { mode = "ing"; continue; }
    if (/^(pr[ée]paration|[ée]tapes?|instructions?|r[ée]alisation|m[ée]thode|recette)\s*:?\s*$/i.test(l)) { mode = "steps"; continue; }
    if (/^(notes?|astuces?|conseils?)\s*:?\s*$/i.test(l)) { mode = "notes"; continue; }
    if (!out.servings && /(pour|portions?|personnes?|parts?)/i.test(l)) out.servings = out.servings || num(l, /(\d+)\s*(?:personnes?|parts?|portions?|pers\.)/i) || num(l, /pour\s+(\d+)/i);
    if (!out.prep && /pr[ée]paration\s*:?\s*\d/i.test(l)) { out.prep = toMin(l.split(/pr[ée]paration/i)[1]); if (mode === "head") continue; }
    if (!out.cook && /cuisson\s*:?\s*\d/i.test(l)) { out.cook = toMin(l.split(/cuisson/i)[1]); if (mode === "head") continue; }
    if (mode === "head") { if (!out.title) out.title = l; }
    else if (mode === "ing") out.ingredients.push(l);
    else if (mode === "steps") out.steps.push(l.replace(/^(\d+|étape\s*\d+)\s*[.):-]?\s*/i, ""));
    else out.notes += (out.notes ? "\n" : "") + l;
  }
  return out;
}
function toMin(s) {
  if (!s) return "";
  const h = s.match(/(\d+)\s*h/i), m = s.match(/(\d+)\s*(?:min|mn)/i) || s.match(/h\s*(\d+)/i);
  return (h ? +h[1] * 60 : 0) + (m ? +m[1] : 0) || "";
}
function importDlg() {
  dialog(`<h2>Importer</h2><button class="b" data-a="berg">Depuis Bergamot (liens de partage)</button>
  <h2 style="font-size:20px;margin-top:8px">Ou coller une recette</h2><p class="mut" style="margin:0">Colle le texte d’une recette (page web, message, livre). L’appli repère le titre, les ingrédients et les étapes, puis tu vérifies avant d’enregistrer.</p>
  <textarea id="it" rows="9" placeholder="Colle ici le texte de la recette…"></textarea>
  <div class="row"><button class="bt" data-a="doimport">Continuer</button><button class="b2" data-a="close-dlg">Annuler</button></div>`);
}

// ---------- Import depuis Bergamot ----------
// Chaque recette est récupérée à partir de son lien de partage (dashboard.bergamot.app/shared/XXXX),
// via l'API publique de Bergamot, qui autorise les appels depuis d'autres sites.
// Les étiquettes (« catégories ») n'y figurent que sous forme de numéros : la personne leur donne un nom
// une fois, et l'appli retient sa réponse (users/{uid}/meta/bergamot).
const BERG_API = "https://api.bergamot.app/recipes/shared?r=";
const B = { items: [], cats: {}, busy: false };
function bergIds(text) {
  const ids = new Set();
  for (const m of text.matchAll(/shared\/([A-Za-z0-9_-]{6,40})/g)) ids.add(m[1]);
  for (const w of text.split(/[\s,;]+/)) if (/^[A-Za-z0-9]{10,24}$/.test(w)) ids.add(w);
  return [...ids];
}
function bergDlg() {
  dialog(`<h2>Importer depuis Bergamot</h2>
  <p class="mut" style="margin:0">Sur le site de Bergamot (dashboard.bergamot.app), ouvre chaque recette et copie son lien de partage. Colle ici tous les liens, un par ligne : tes recettes arrivent dans « Mes recettes », en privé, avec leurs photos.</p>
  <textarea id="bl" rows="8" placeholder="https://dashboard.bergamot.app/shared/…&#10;https://dashboard.bergamot.app/shared/…" autocapitalize="none" spellcheck="false"></textarea>
  <p id="bmsg" class="mut" style="margin:0" role="status"></p>
  <div class="row"><button class="bt" data-a="bergfetch" id="bgo">Récupérer</button><button class="b2" data-a="close-dlg">Annuler</button></div>`);
}
const bmsg = (t) => { const m = $("#bmsg"); if (m) m.textContent = t; };
async function bergFetch() {
  if (B.busy) return;
  const ids = bergIds($("#bl").value);
  if (!ids.length) { toast("Colle au moins un lien de partage Bergamot."); return; }
  B.busy = true;
  $("#bgo").disabled = true;
  const got = [], bad = [];
  let done = 0;
  const one = async (id) => {
    try {
      const r = await fetch(BERG_API + encodeURIComponent(id), { headers: { Accept: "application/json" } });
      if (!r.ok) throw new Error(r.status);
      const d = await r.json();
      if (!d || !d.title) throw new Error("vide");
      got.push(d);
    } catch { bad.push(id); }
    bmsg(`Récupération : ${++done} sur ${ids.length}…`);
  };
  for (let i = 0; i < ids.length; i += 4) await Promise.all(ids.slice(i, i + 4).map(one));
  B.busy = false;
  const known = new Set([...S.mine.values()].map((r) => r.bergamotId).filter(Boolean));
  B.items = got.filter((d) => !known.has(String(d.id)));
  const skipped = got.length - B.items.length;
  if (!B.items.length) {
    $("#bgo").disabled = false;
    bmsg(`${bad.length ? bad.length + " lien(s) illisible(s). " : ""}${skipped ? skipped + " recette(s) déjà importée(s). " : ""}Rien de nouveau à importer.`);
    return;
  }
  B.note = `${bad.length ? bad.length + " lien(s) n’ont pas pu être lus. " : ""}${skipped ? skipped + " recette(s) déjà importée(s), ignorée(s). " : ""}`;
  try {
    const s = await getDoc(doc(db, "users", S.uid, "meta", "bergamot"));
    B.cats = s.exists() ? { ...(s.data().tags || {}) } : {};
  } catch { B.cats = {}; }
  bergTagsDlg();
}
function bergTagsDlg() {
  const ex = new Map();
  for (const d of B.items) for (const c of d.categories || []) {
    if (!ex.has(c)) ex.set(c, []);
    ex.get(c).push(d.title);
  }
  const rows = [...ex].map(([c, t]) => `<label style="display:grid;gap:4px;font-weight:600">${esc(t.slice(0, 3).join(" · "))}${t.length > 3 ? ` <small>et ${t.length - 3} autre(s)</small>` : ""}
    <input data-cat="${esc(c)}" value="${esc(B.cats[c] || "")}" placeholder="Nom de l’étiquette (vide : ignorer)" maxlength="40"></label>`).join("");
  dialog(`<h2>${B.items.length} recette${B.items.length > 1 ? "s" : ""} à importer</h2>
  ${B.note ? `<p class="mut" style="margin:0">${esc(B.note)}</p>` : ""}
  ${rows ? `<p class="mut" style="margin:0">Bergamot ne donne pas le nom des étiquettes, seulement des numéros. Pour chacune, voici des recettes qui la portent : donne-lui un nom (par exemple « plat », « dessert »). L’appli retiendra tes réponses pour les prochains imports.</p>${rows}` : ""}
  <p id="bmsg" class="mut" style="margin:0" role="status"></p>
  <div class="row"><button class="bt" data-a="bergsave" id="bgo">Importer</button><button class="b2" data-a="close-dlg">Annuler</button></div>`);
}
function bergLines(groups, sep) {
  const out = [];
  for (const g of groups || []) {
    const title = g.title || g.name || g.label;
    if (title) out.push((sep ? "# " : "# ") + String(title));
    for (const l of g.data || []) if (l != null && String(l).trim()) out.push(String(l).trim());
  }
  return out.slice(0, 200).map((x) => x.slice(0, 500));
}
async function bergPhoto(d) {
  const p = (d.photos || []).filter((x) => !x.deletedAt).sort((a, b) => (a.order || 0) - (b.order || 0))[0];
  if (!p || !/^https:\/\//.test(p.photoUrl || "")) return {};
  try {
    const r = await fetch(p.photoUrl, { mode: "cors" });
    if (!r.ok) throw new Error(r.status);
    const blob = await r.blob();
    return { full: await toJpeg(blob, 1400, 0.8, 600000), thumb: await toJpeg(blob, 480, 0.7, 60000) };
  } catch {
    // Photo non téléchargeable : on garde un lien vers celle hébergée par Bergamot.
    return { thumb: safeImg(p.photoThumbUrl) || safeImg(p.photoUrl) };
  }
}
async function bergSave() {
  if (B.busy) return;
  B.busy = true;
  $("#bgo").disabled = true;
  for (const i of document.querySelectorAll("[data-cat]")) {
    const v = i.value.trim().toLowerCase();
    if (v) B.cats[i.dataset.cat] = v; else delete B.cats[i.dataset.cat];
  }
  W(setDoc(doc(db, "users", S.uid, "meta", "bergamot"), { tags: B.cats }));
  const favs = new Set(S.favs);
  let n = 0;
  for (const d of B.items) {
    bmsg(`Import : ${n + 1} sur ${B.items.length}…`);
    const ph = await bergPhoto(d);
    let photoId = "";
    if (ph.full) {
      const pref = doc(collection(db, "photos"));
      W(setDoc(pref, { ownerId: S.uid, data: ph.full, createdAt: Date.now() }));
      photoCache.set(pref.id, ph.full);
      photoId = pref.id;
    }
    const t = d.time || {};
    const ms = Date.parse(d.createdAt);
    const ref = doc(collection(db, "recipes"));
    const N = (v) => Math.min(10000, Math.max(0, Math.round(+v || 0)));
    const data = {
      ownerId: S.uid, public: false, title: String(d.title).slice(0, 150),
      servings: N(d.servings), prep: N(t.prepTime), cook: N(t.cookTime),
      tags: [...new Set((d.categories || []).map((c) => B.cats[c]).filter(Boolean))].slice(0, 20),
      ingredients: bergLines(d.ingredients), steps: bergLines(d.instructions),
      notes: String(d.userNote || "").slice(0, 5000),
      source: /^https?:\/\//.test(d.sourceUrl || "") ? String(d.sourceUrl).slice(0, 500) : "",
      thumb: ph.thumb || "", photoId, copiedFrom: null, bergamotId: String(d.id).slice(0, 40),
      createdAt: Number.isFinite(ms) ? ms : Date.now(), updatedAt: Date.now()
    };
    W(setDoc(ref, data));
    S.mine.set(ref.id, { ...data, id: ref.id });
    if (d.userFavorite) favs.add(ref.id);
    n++;
  }
  mergeRecipes();
  if (favs.size !== S.favs.length) { S.favs = [...favs]; W(setDoc(doc(db, "users", S.uid, "meta", "favs"), { ids: S.favs })); }
  B.busy = false; B.items = [];
  closeDlg();
  S.scope = "me"; S.sel = null; savePrefs(); render();
  toast(`${n} recette${n > 1 ? "s" : ""} importée${n > 1 ? "s" : ""} (privée${n > 1 ? "s" : ""})`);
}

// ---------- Boîtes de dialogue ----------
function dialog(html) {
  const d = $("#dlg");
  d.innerHTML = `<div class="box" role="dialog" aria-modal="true">${html}</div>`;
  d.classList.remove("hide");
  const f = d.querySelector("input,textarea,button");
  if (f) setTimeout(() => f.focus(), 30);
}
function closeDlg() { const d = $("#dlg"); d.classList.add("hide"); d.innerHTML = ""; delete d.dataset.locked; }
function confirmDlg(msg, label, fn) {
  S.cfm = fn;
  dialog(`<h2>${esc(msg)}</h2><div class="row"><button class="bt" data-a="cfm">${esc(label)}</button><button class="b2" data-a="close-dlg">Annuler</button></div>`);
}
let pickColor = COLORS[0];
function welcome() {
  const g = S.user?.displayName ? S.user.displayName.split(" ")[0] : "";
  pickColor = COLORS[Math.floor(Math.random() * COLORS.length)];
  dialog(`<h2>Bienvenue dans Recettes</h2>
  <p class="mut" style="margin:0">Tes recettes restent privées. Celles que tu publies sont visibles par tout le monde, sous ton prénom.</p>
  <label style="display:grid;gap:6px;font-weight:600">Ton prénom<input id="pn" value="${esc(g)}" maxlength="40" autocomplete="given-name"></label>
  <div class="sw">${COLORS.map((c) => `<button data-a="col" data-v="${c}" style="background:${c}" aria-label="Couleur" aria-pressed="${c === pickColor}"></button>`).join("")}</div>
  <button class="bt" data-a="saveprof">Commencer</button>
  ${S.user?.isAnonymous ? `<p class="mut" style="margin:0;text-align:center">ou</p><button class="b2" data-a="google">Se connecter avec Google</button>` : ""}`);
  $("#dlg").dataset.locked = "1";
}
function accountDlg() {
  const u = S.user;
  pickColor = colorOf(S.uid);
  const status = u.isAnonymous
    ? "Tu n’es pas connecté avec Google : si tu effaces les données du navigateur ou changes de téléphone, tu perdras tes recettes privées, ton planning et ta liste."
    : `Connecté avec Google (${esc(u.email || "")}).`;
  dialog(`<h2>Mon profil</h2>
  <label style="display:grid;gap:6px;font-weight:600">Prénom<input id="pn" value="${esc(nameOf(S.uid))}" maxlength="40"></label>
  <div class="sw">${COLORS.map((c) => `<button data-a="col" data-v="${c}" style="background:${c}" aria-label="Couleur" aria-pressed="${c === pickColor}"></button>`).join("")}</div>
  <button class="bt" data-a="saveprof">Enregistrer</button>
  <p class="mut" style="margin:0">${status}</p>
  ${u.isAnonymous ? '<button class="b" data-a="google">Se connecter avec Google</button>' : '<button class="ghost" data-a="signout">Se déconnecter</button>'}
  <button class="b2" data-a="close-dlg">Fermer</button>`);
}
function saveProfile() {
  const n = $("#pn").value.trim();
  if (!n) { toast("Choisis un prénom."); return; }
  const data = { name: n.slice(0, 40), color: pickColor, updatedAt: Date.now() };
  W(setDoc(doc(db, "profiles", S.uid), data));
  S.people.set(S.uid, data);
  closeDlg();
  render();
}

// ---------- Événements ----------
document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-a]");
  if (!el) { if (e.target.id === "dlg" && !$("#dlg").dataset.locked) closeDlg(); return; }
  if (el.tagName === "INPUT") return;
  const a = el.dataset.a, v = el.dataset.v, k = el.dataset.k;
  switch (a) {
    case "scope": S.scope = v; S.sel = null; savePrefs(); render(); break;
    case "tag": S.tag = S.tag === v ? "" : v; render(); break;
    case "fav": S.onlyFav = !S.onlyFav; savePrefs(); render(); break;
    case "clear": S.q = ""; S.tag = ""; S.onlyFav = false; savePrefs(); render(); break;
    case "open": openDetail(k); break;
    case "close": closeSheet(); render(); break;
    case "back": S.open ? openDetail(S.open.id) : closeSheet(); break;
    case "favone": toggleFav(S.open.id); break;
    case "srv": S.open.srv = Math.max(1, S.open.srv + (+v)); drawDetail(); break;
    case "step": { const i = +el.dataset.i; S.open.st.has(i) ? S.open.st.delete(i) : S.open.st.add(i); el.classList.toggle("done"); break; }
    case "edit": openEditor(S.recipes.get(S.open.id)); break;
    case "new": S.open = null; openEditor(null); break;
    case "save": saveEdit(); break;
    case "noimg": Object.assign(S.edit, { thumb: "", full: "", removed: true }); drawPick(); break;
    case "copy": copyRecipe(); break;
    case "togglepub": { const r = S.recipes.get(S.open.id); setPublic([r.id], !r.public); toast(r.public ? "Recette rendue privée" : "Recette publiée pour tout le monde"); break; }
    case "del": confirmDlg("Supprimer cette recette ?", "Supprimer", () => {
      const r = S.recipes.get(S.open.id);
      if (!r) return;
      if (r.photoId) dropPhoto(r.photoId, r.id);
      W(deleteDoc(doc(db, "recipes", r.id)));
      S.mine.delete(r.id); mergeRecipes();
      closeSheet(); render(); toast("Recette supprimée");
    }); break;
    case "cfm": { const f = S.cfm; S.cfm = null; closeDlg(); f && f(); break; }
    case "toshop": { const r = S.recipes.get(S.open.id), f = (+r.servings && S.open.srv) ? S.open.srv / r.servings : 1; const n = addToShop(r, f); if (n) toast(n + " ingrédients ajoutés aux courses"); break; }
    case "plan1": planDlg(); break;
    case "plango": { const d = $("#pd").value; if (!d) return; closeDlg(); planAdd(S.open.id, d, S.open.srv); break; }
    case "cook": openCook(); break;
    case "uncook": S.mode = "detail"; $("#sheet").classList.remove("cook"); releaseWake(); drawDetail(); break;
    case "cnext": S.open.c++; drawCook(); $("#sheet").scrollTop = 0; break;
    case "cprev": S.open.c = Math.max(0, S.open.c - 1); drawCook(); $("#sheet").scrollTop = 0; break;
    case "timer": addTimer(+el.dataset.s, el.dataset.l); break;
    case "untimer": { const i = T.findIndex((t) => t.id === v); if (i > -1) T.splice(i, 1); drawTimers(); break; }
    case "wk": S.week += +v; render(); break;
    case "wk0": S.week = 0; render(); break;
    case "planadd": pickRecipe(v); break;
    case "planpick": closeDlg(); planAdd(k, v); break;
    case "planrm": W(deleteDoc(doc(planCol(), v))); break;
    case "weekshop": {
      const ds = weekDays(S.week).map(ymd);
      let n = 0;
      for (const p of S.plan.filter((p) => ds.includes(p.date))) {
        const r = S.recipes.get(p.recipeId);
        if (r) n += addToShop(r, (+r.servings && +p.servings) ? p.servings / r.servings : 1);
      }
      if (n) toast(n + " ingrédients ajoutés aux courses");
      break;
    }
    case "shopcopy": {
      const t = S.shop.filter((i) => !i.done).sort((a, b) => (a.at || 0) - (b.at || 0)).map((i) => i.text).join("\n");
      try { await navigator.clipboard.writeText(t); toast("Liste copiée"); }
      catch { dialog(`<h2>Ta liste</h2><textarea rows="10" readonly>${esc(t)}</textarea><button class="b2" data-a="close-dlg">Fermer</button>`); }
      break;
    }
    case "shopclean": W(commitOps(S.shop.filter((i) => i.done).map((i) => (b) => b.delete(doc(shopCol(), i.id))))); break;
    case "shopall": confirmDlg("Vider toute la liste de courses ?", "Tout vider", () => W(commitOps(S.shop.map((i) => (b) => b.delete(doc(shopCol(), i.id)))))); break;
    case "selstart": S.sel = new Set(); render(); break;
    case "selone": S.sel.has(k) ? S.sel.delete(k) : S.sel.add(k); render(); break;
    case "selend": S.sel = null; render(); break;
    case "selpub": case "selpriv": {
      const n = setPublic([...S.sel], a === "selpub");
      toast(n ? `${n} recette${n > 1 ? "s" : ""} ${a === "selpub" ? "publiée" : "rendue privée"}${n > 1 ? "s" : ""}` : "Rien à changer");
      S.sel = null; render(); break;
    }
    case "account": accountDlg(); break;
    case "col": pickColor = v; for (const b of document.querySelectorAll("[data-a=col]")) b.setAttribute("aria-pressed", b.dataset.v === v); break;
    case "saveprof": saveProfile(); break;
    case "google": googleSignIn(); break;
    case "signout": confirmDlg("Se déconnecter ?", "Se déconnecter", async () => { await signOut(auth); }); break;
    case "import": importDlg(); break;
    case "berg": bergDlg(); break;
    case "bergfetch": bergFetch(); break;
    case "bergsave": bergSave(); break;
    case "doimport": {
      const t = $("#it").value.trim();
      if (!t) { toast("Colle d’abord le texte d’une recette."); return; }
      closeDlg();
      openEditor(null, parseRecipeText(t));
      toast("Vérifie puis enregistre");
      break;
    }
    case "install": if (deferredInstall) { const p = deferredInstall; deferredInstall = null; render(); await p.prompt(); } break;
    case "hideinstall": try { localStorage.setItem("rec.hideInstall", "1"); } catch { /* rien */ } render(); break;
    case "close-dlg": closeDlg(); break;
  }
});
document.addEventListener("change", (e) => {
  const t = e.target;
  if (t.dataset.a === "ing" && S.open) { const i = +t.dataset.i; t.checked ? S.open.ing.add(i) : S.open.ing.delete(i); }
  else if (t.dataset.a === "shopck") W(updateDoc(doc(shopCol(), t.dataset.v), { done: t.checked }));
  else if (t.id === "sort") { S.sort = t.value; savePrefs(); render(); }
  else if (t.id === "e-file" && t.files[0]) pickPhoto(t.files[0]);
});
document.addEventListener("input", (e) => { if (e.target.id === "q") { S.q = e.target.value; render(); } });
document.addEventListener("submit", (e) => {
  e.preventDefault();
  if (e.target.id === "addf") {
    const i = $("#addi"), t = i.value.trim();
    if (!t) return;
    i.value = "";
    W(setDoc(doc(shopCol()), { text: t.slice(0, 300), from: "", done: false, at: Date.now() }));
    i.focus();
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!$("#dlg").classList.contains("hide")) { if (!$("#dlg").dataset.locked) closeDlg(); }
    else if (S.mode === "cook") $("[data-a=uncook]")?.click();
    else if (S.mode) { closeSheet(); render(); }
  }
  if (S.mode === "cook" && $("#dlg").classList.contains("hide")) {
    if (e.key === "ArrowRight") $("[data-a=cnext]")?.click();
    if (e.key === "ArrowLeft") $("[data-a=cprev]")?.click();
  }
});
addEventListener("hashchange", () => { if (S.mode) closeSheet(); render(); scrollTo(0, 0); });

// ---------- Installation (PWA) ----------
const isStandalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let deferredInstall = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredInstall = e; render(); });
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch((e) => console.warn("Service worker non enregistré", e));
}
