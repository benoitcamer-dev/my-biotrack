// Hauteur réelle visible (hors clavier virtuel) — évite le bandeau noir sous les modales
// quand le clavier s'ouvre : position:fixed + inset:0 ne se redimensionne pas tout seul.
function _setAppHeight() {
  const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  document.documentElement.style.setProperty('--app-height', h + 'px');
}
_setAppHeight();
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', _setAppHeight);
  window.visualViewport.addEventListener('scroll', _setAppHeight);
  // Clavier numérique Android (inputmode="decimal"/"numeric") : la barre de suggestions
  // d'autofill (icônes clé/carte/localisation) au-dessus des touches peut s'afficher avec
  // un léger retard après l'événement resize principal du clavier, sans redéclencher
  // resize entre-temps — --app-height restait alors légèrement trop grand (mesuré avant
  // que la barre ne s'affiche), laissant une bande de la page réelle visible sous la
  // modale/son dernier bouton une fois le clavier numérique complètement affiché (bug
  // remonté le 10/09/2026, assistant IA). Recalcul différé pour rattraper ce cas — stable
  // dans le temps quand il se produit (vérifié en direct sur Pixel 8, pas de correction
  // spontanée), donc un nouveau calcul planifié après coup est nécessaire.
  window.visualViewport.addEventListener('resize', () => setTimeout(_setAppHeight, 350));
} else {
  window.addEventListener('resize', _setAppHeight);
}

// Icônes (Lucide) : la plupart du contenu est injecté via innerHTML, donc on observe
// le DOM et on rend les icônes dès qu'un élément [data-lucide] apparaît.
let _lucideTimer = null;
function _renderLucideIcons() { try { if (window.lucide) lucide.createIcons(); } catch(e) {} }
if (window.lucide) {
  _renderLucideIcons();
  new MutationObserver(() => { clearTimeout(_lucideTimer); _lucideTimer = setTimeout(_renderLucideIcons, 40); })
    .observe(document.body, { childList: true, subtree: true });
}

// Compteur animé (ease-out) pour les gros nombres qui changent peu souvent (ex: kcal restantes).
function animateNumber(el, to, duration = 500) {
  if (!el) return;
  const from = parseFloat((el.textContent || '0').replace(/[^\d.-]/g, '')) || 0;
  if (from === to) { el.textContent = fmtNum(to); return; }
  const start = performance.now();
  function step(now) {
    const p = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = fmtNum(Math.round(from + (to - from) * eased));
    if (p < 1) requestAnimationFrame(step); else el.textContent = fmtNum(to);
  }
  requestAnimationFrame(step);
}

const SUPABASE_URL = "https://zlbwoxsmmdytoucgyhmc.supabase.co";
const SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpsYndveHNtbWR5dG91Y2d5aG1jIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU2Nzk4MzUsImV4cCI6MjA5MTI1NTgzNX0.W1qBpzhCjOjVHRdeDCmfk6LjljlJc33AygVWG4CzWQE";
const ORS_KEY = "eyJvcmciOiI1YjNjZTM1OTc4NTExMTAwMDFjZjYyNDgiLCJpZCI6IjIwMzk5Yzc0MDY2YzQxNDNhOWU2YWM1OWI4YWI0MWFlIiwiaCI6Im11cm11cjY0In0=";
let GMAPS_API_KEY = localStorage.getItem('gmaps_api_key') || '';
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
let currentCat = "";
let userGoal = 2300, userWeight = 75, userHeight = 175, userAge = 30, userSexe = "H";
let currentBikeMode = 'speed', bikeMachineKcalPerHour = 0;
// Poids réellement utilisé pour les calculs caloriques : le dernier poids du Suivi du poids
// (mis à jour chaque semaine) prime sur le poids fixe des réglages, utilisé seulement en repli.
function getCurrentWeight() {
  return (typeof weightEntries !== 'undefined' && weightEntries.length) ? weightEntries[weightEntries.length - 1].weight : userWeight;
}
let userProtGoal = 0; // 0 = pas fixé
let editingId = null, currentEntries = [], currentPage = "journal";
let GCAL_CLIENT_ID = localStorage.getItem('gcal_client_id') || '';
let _gcalToken = null, _gcalTokenExpiry = 0;
function gcalIsConfigured() { return !!GCAL_CLIENT_ID; }

async function _loadGSI() {
  if (typeof google !== 'undefined' && google?.accounts?.oauth2) return;
  return new Promise((resolve, reject) => {
    if (document.querySelector('script[src*="accounts.google.com/gsi/client"]')) {
      const check = setInterval(() => { if (typeof google !== 'undefined' && google?.accounts?.oauth2) { clearInterval(check); resolve(); } }, 100);
      setTimeout(() => { clearInterval(check); reject('GSI timeout'); }, 10000);
    } else {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.onload = resolve; s.onerror = reject;
      document.head.appendChild(s);
    }
  });
}

// Jeton d'accès via le serveur (jeton de renouvellement stocké par gcal-connect) : aucune fenêtre.
// Retourne true si un jeton frais est obtenu, false sinon (jamais connecté / révoqué / réseau).
async function gcalServerToken(fn = 'gcal-token', extra = {}) {
  try {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return false;
    const r = await fetch(SUPABASE_URL + '/functions/v1/' + fn, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
      body: JSON.stringify({ client_id: GCAL_CLIENT_ID, ...extra })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) { gcalServerToken.lastError = j.error || ('http_' + r.status); return false; }
    _gcalToken = j.access_token;
    _gcalTokenExpiry = Date.now() + ((j.expires_in || 3600) - 60) * 1000;
    return true;
  } catch (e) { gcalServerToken.lastError = 'network'; return false; }
}
// Connexion UNIQUE depuis Réglages : code d'autorisation Google (fenêtre) → gcal-connect (stocke le jeton de renouvellement).
async function gcalConnectServer() {
  const typed = (document.getElementById('s-gcal-client-id')?.value || '').trim();
  if (typed && typed !== GCAL_CLIENT_ID) { GCAL_CLIENT_ID = typed; localStorage.setItem('gcal_client_id', typed); }
  if (!gcalIsConfigured()) { showToast('Renseigne d\'abord le Client ID Google.', 'error'); return; }
  try { await _loadGSI(); } catch { showToast('Google indisponible (réseau).', 'error'); return; }
  const st = document.getElementById('gcal-server-status');
  google.accounts.oauth2.initCodeClient({
    client_id: GCAL_CLIENT_ID,
    scope: 'https://www.googleapis.com/auth/calendar.events',
    ux_mode: 'popup',
    callback: async (r) => {
      if (r.error || !r.code) { showToast('Autorisation Google annulée.', 'error'); return; }
      const ok = await gcalServerToken('gcal-connect', { code: r.code });
      const err = gcalServerToken.lastError;
      if (st) st.textContent = ok ? '✓ Connecté : l\'agenda ne redemandera plus Google.' : '✗ Échec (' + err + ')';
      showToast(ok ? 'Google Agenda connecté.' : (err === 'no_refresh_token' ? 'Google n\'a pas renvoyé de jeton durable : retire l\'accès de l\'app sur myaccount.google.com/permissions puis recommence.' : 'Connexion Google Agenda échouée : ' + err), ok ? 'success' : 'error');
    },
    error_callback: () => showToast('Autorisation Google annulée.', 'error')
  }).requestCode();
}
async function gcalPreAuth(silent = false) {
  if (!gcalIsConfigured()) return;
  if (_gcalToken && Date.now() < _gcalTokenExpiry) return;
  if (await gcalServerToken()) return;
  await _loadGSI();
  if (_gcalToken && Date.now() < _gcalTokenExpiry) return;
  const request = (prompt) => new Promise((resolve, reject) => {
    google.accounts.oauth2.initTokenClient({
      client_id: GCAL_CLIENT_ID,
      scope: 'https://www.googleapis.com/auth/calendar.events',
      callback: (r) => {
        if (r.error) { reject(r.error); return; }
        _gcalToken = r.access_token;
        _gcalTokenExpiry = Date.now() + (r.expires_in - 60) * 1000;
        resolve();
      },
      error_callback: (e) => reject(e)
    }).requestAccessToken({ prompt });
  });
  // Renouvellement silencieux d'abord (pas de fenêtre si Google a déjà le consentement et la session) ;
  // la fenêtre de consentement n'apparaît qu'en cas d'échec, sauf en mode silent où l'échec est remonté.
  try { await request('none'); return; } catch (e) { if (silent) throw e; }
  await request('');
}

async function addBikeToGoogleCalendar(favName, durationMin, kcal, dateObj, entryId) {
  if (!gcalIsConfigured()) return;
  try {
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return;
    if (!_gcalToken || Date.now() >= _gcalTokenExpiry) await gcalPreAuth();
    if (!_gcalToken) return;
    const token = _gcalToken;
    const start = new Date(dateObj); start.setSeconds(0,0);
    const end = new Date(start.getTime() + durationMin * 60000);
    const gcalResp = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ summary: `🚴 ${favName}`, description: durationMin > 0 ? `${durationMin} min · ${kcal} kcal` : `${kcal} kcal`, start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() }, colorId: '4' })
    });
    if (gcalResp.ok) {
      const gcalEvent = await gcalResp.json();
      if (gcalEvent.id) {
        if (entryId) {
          // Reliable: update by primary key
          const { data: entry } = await sb.from('entries').select('desc').eq('id', entryId).eq('user_id', user.id).single();
          if (entry) await sb.from('entries').update({ desc: entry.desc + '|||gcal:' + gcalEvent.id }).eq('id', entryId).eq('user_id', user.id);
        } else if (_lastBikeEntryDesc) {
          const newDesc = _lastBikeEntryDesc + '|||gcal:' + gcalEvent.id;
          await sb.from('entries').update({ desc: newDesc }).eq('desc', _lastBikeEntryDesc).eq('type', 'burn').eq('user_id', user.id);
        }
      }
    }
  } catch(e) { console.warn('gcal add:', e); }
}
let _lastBikeEntryId = null;
let _lastBikeEntryDesc = '';
let _savedScrollY = 0;
let _currentFoodUnit = null; // { unit, unitG, label } when a custom-unit food is selected
let _currentDrinkUnit = 'ml'; // 'cl' for beers, 'ml' for others
let _drinkPortionQty = null;
let savedRecipes = [], recipeBuilder = [], editingRecipeId = null;
let recipePickerTargetCategory = null, bilanRange = "week", bilanCursor = new Date();
let customFoods = [], favoriteIds = [], editingCustomFoodId = null;
let currentAlimentsTab = 'base'; // kept for compat
let weightEntries = [];
let sleepEntries = [];
let currentWalkMode = 'simple';
let currentRouteData = null;
let walkFavorites = [];
let savedPlaces = []; // [{name, address}]
let _activeWalkStep = 1; // default to Arrivée

function renderSavedPlacesChips() {
  const section = document.getElementById('walk-saved-places-section');
  const chips = document.getElementById('walk-saved-places-chips');
  if (!section || !chips) return;
  if (!savedPlaces.length) { section.style.display = 'none'; return; }
  section.style.display = 'block';
// Au-delà de 4 favoris, repliés derrière un bouton (sinon ils repoussent le formulaire).
const nFavs = walkFavorites.length + bikeFavorites.length, collapse = nFavs > 4 && !_sportFavsOpen;
const tg = document.getElementById('sport-favs-toggle');
if (tg) { tg.style.display = nFavs > 4 ? 'block' : 'none'; tg.textContent = (_sportFavsOpen ? '▾ Masquer' : '▸ Afficher') + ' mes favoris (' + nFavs + ')'; }
document.getElementById('walk-favs-quick-list').style.display = document.getElementById('bike-favs-quick-list').style.display = collapse ? 'none' : '';
  // Respecte l'ordre choisi par l'utilisateur (réordonnable dans Lieux ⋯) au lieu d'un tri alphabétique forcé.
  chips.innerHTML = savedPlaces.map(p => `<button onclick="fillWalkStepFromPlace('${esc(p.name)}','${esc(p.address)}')"
    style="background:var(--surface2);border:1px solid var(--border2);border-radius:20px;padding:6px 12px;font-size:12px;font-weight:600;color:var(--text);cursor:pointer;white-space:nowrap;touch-action:manipulation;">
    <i data-lucide="map-pin" class="lc-icon-sm"></i> ${escHtml(p.name)}
  </button>`).join('');
}

function fillWalkStepFromPlace(name, address) {
  const inputs = document.querySelectorAll('.walk-step-input');
  const idx = Math.min(_activeWalkStep, inputs.length - 1);
  if (inputs[idx]) {
    inputs[idx].value = address;
    inputs[idx].dispatchEvent(new Event('input'));
  }
}
let bikeFavorites = [];
let searchDebounceTimer = null;
let recipeSearchDebounceTimer = null;
let journalDate = new Date(); journalDate.setHours(0, 0, 0, 0);
let calViewDate = new Date(), calOpen = false;
let routeBaseDistance = 0, routeBaseDuration = 0, currentWalkFavName = '';
let currentSportTab = 'walk';
let recipeDateMealDate = new Date();
let recipeDateMealCalOpen = false;
let sportFavDateDate = new Date();
let sportFavDateCalOpen = false;
let editingWeightId = null;
let pendingFoodToAdd = null;
const PRIORITY_VEGETABLES = [
"ail", "oignon", "oignons", "échalote", "piment", "céleri", "chou chinois", "pak choi", "pak choy", "bok choy", "champignon de paris", "shiitake", "pleurote", "champignon", "carotte", "courgette", "tomate", "salade", "épinard", "brocoli", "poivron", "aubergine", "concombre", "radis", "navet", "betterave", "poireau", "artichaut", "asperge", "chou-fleur", "chou rouge", "chou vert", "chou frisé", "chou kale", "kale", "haricot vert", "haricot beurre", "petit pois", "pois chiche", "pois cassé", "lentille", "maïs", "pomme de terre", "patate douce", "panais", "topinambour", "courge", "potiron", "butternut", "endive", "scarole", "frisée", "blette", "roquette", "cresson", "mâche", "persil", "ciboulette", "basilic", "thym", "romarin", "menthe", "coriandre", "gingembre", "curcuma", "citronnelle", "galangal", "wasabi", "daïkon", "daikon", "bambou", "pousse de bambou", "germe de soja", "soja", "edamame", "haricot mungo", "fenouil", "cèleri-rave", "rutabaga", "crosne", "salsifis", "chayote", "christophine", "gombo", "taro", "igname", "fruit de la passion", "papaye verte", "mangue verte"
];
// Base locale d'ingrédients bruts courants (priorité sur OpenFoodFacts)
const LOCAL_FOOD_DB = [
// Légumes courants
{ name: "Ail", k: 135, pr: 6.4, gl: 28, lp: 0.5, defaultQty: 10 },
{ name: "Oignon", k: 40, pr: 1.1, gl: 9.3, lp: 0.1 },
{ name: "Échalote", k: 72, pr: 2.5, gl: 16.8, lp: 0.2 },
{ name: "Carotte", k: 41, pr: 0.9, gl: 9.6, lp: 0.2 },
{ name: "Courgette", k: 17, pr: 1.2, gl: 3.1, lp: 0.3 },
{ name: "Tomate", k: 18, pr: 0.9, gl: 3.9, lp: 0.2 },
{ name: "Épinard", k: 23, pr: 2.9, gl: 3.6, lp: 0.4 },
{ name: "Brocoli", k: 34, pr: 2.8, gl: 7.0, lp: 0.4 },
{ name: "Chou-fleur", k: 25, pr: 1.9, gl: 5.0, lp: 0.3 },
{ name: "Poivron rouge", k: 31, pr: 1.0, gl: 7.2, lp: 0.3 },
{ name: "Poivron vert", k: 20, pr: 0.9, gl: 4.6, lp: 0.2 },
{ name: "Aubergine", k: 25, pr: 1.0, gl: 5.9, lp: 0.2 },
{ name: "Concombre", k: 15, pr: 0.7, gl: 3.6, lp: 0.1 },
{ name: "Radis", k: 16, pr: 0.7, gl: 3.4, lp: 0.1 },
{ name: "Betterave", k: 43, pr: 1.6, gl: 9.6, lp: 0.1 },
{ name: "Poireau", k: 31, pr: 1.5, gl: 7.3, lp: 0.3 },
{ name: "Céleri branche", k: 16, pr: 0.7, gl: 3.0, lp: 0.2 },
{ name: "Céleri-rave", k: 42, pr: 1.5, gl: 9.2, lp: 0.3 },
{ name: "Fenouil", k: 31, pr: 1.2, gl: 7.3, lp: 0.2 },
{ name: "Endive", k: 17, pr: 0.9, gl: 3.1, lp: 0.1 },
{ name: "Navet", k: 28, pr: 0.9, gl: 6.4, lp: 0.1 },
{ name: "Artichaut", k: 47, pr: 3.3, gl: 10.5, lp: 0.2 },
{ name: "Asperge", k: 20, pr: 2.2, gl: 3.9, lp: 0.1 },
{ name: "Haricot vert", k: 31, pr: 1.8, gl: 7.1, lp: 0.1 },
{ name: "Petit pois", k: 81, pr: 5.4, gl: 14.5, lp: 0.4 },
{ name: "Maïs", k: 86, pr: 3.2, gl: 19.0, lp: 1.2 },
{ name: "Pomme de terre", k: 77, pr: 2.1, gl: 17.5, lp: 0.1 },
{ name: "Patate douce", k: 86, pr: 1.6, gl: 20.1, lp: 0.1 },
{ name: "Butternut", k: 45, pr: 1.0, gl: 11.7, lp: 0.1 },
{ name: "Potiron", k: 26, pr: 1.0, gl: 6.5, lp: 0.1 },
{ name: "Roquette", k: 25, pr: 2.6, gl: 3.7, lp: 0.7 },
{ name: "Mâche", k: 21, pr: 2.0, gl: 3.6, lp: 0.4 },
{ name: "Laitue", k: 15, pr: 1.4, gl: 2.9, lp: 0.2 },
{ name: "Salade verte", k: 15, pr: 1.4, gl: 2.9, lp: 0.2 },
{ name: "Champignon de Paris", k: 22, pr: 3.1, gl: 4.0, lp: 0.3 },
{ name: "Shiitake", k: 34, pr: 2.2, gl: 6.8, lp: 0.5 },
{ name: "Pleurote", k: 33, pr: 3.3, gl: 6.1, lp: 0.4 },
// Légumes asiatiques
{ name: "Chou chinois", k: 16, pr: 1.2, gl: 3.2, lp: 0.2 },
{ name: "Pak choy", k: 13, pr: 1.5, gl: 2.2, lp: 0.2 },
{ name: "Bok choy", k: 13, pr: 1.5, gl: 2.2, lp: 0.2 },
{ name: "Gingembre frais", k: 80, pr: 1.8, gl: 18.0, lp: 0.8 },
{ name: "Daïkon", k: 18, pr: 0.6, gl: 4.1, lp: 0.1 },
{ name: "Germe de soja", k: 30, pr: 3.0, gl: 5.9, lp: 0.2 },
{ name: "Pousse de bambou", k: 27, pr: 2.6, gl: 5.2, lp: 0.3 },
{ name: "Citronnelle", k: 99, pr: 1.8, gl: 25.3, lp: 0.5 },
{ name: "Coriandre fraîche", k: 23, pr: 2.1, gl: 3.7, lp: 0.5 },
{ name: "Kale", k: 49, pr: 4.3, gl: 8.8, lp: 0.9 },
{ name: "Gombo", k: 33, pr: 1.9, gl: 7.5, lp: 0.2 },
// Légumineuses
{ name: "Lentilles crues", k: 353, pr: 25.0, gl: 60.1, lp: 1.1, defaultQty: 60 },
{ name: "Pois cassés crus", k: 342, pr: 24.6, gl: 62.0, lp: 1.0, defaultQty: 60 },
// Viandes & poissons bruts
{ name: "Blanc de poulet sans peau", k: 110, pr: 23.2, gl: 0, lp: 1.8 },
{ name: "Blanc de poulet avec peau", k: 152, pr: 21.5, gl: 0, lp: 7.2 },
{ name: "Escalope de poulet sans peau", k: 108, pr: 23.0, gl: 0, lp: 1.6 },
{ name: "Escalope de poulet avec peau", k: 148, pr: 21.0, gl: 0, lp: 7.0 },
{ name: "Haut de cuisse sans peau ni os", k: 130, pr: 22.0, gl: 0, lp: 4.5, defaultQty: 100 },
{ name: "Haut de cuisse avec peau sans os", k: 165, pr: 19.5, gl: 0, lp: 9.5, defaultQty: 120 },
{ name: "Haut de cuisse avec peau et os", k: 189, pr: 17.0, gl: 0, lp: 13.5, defaultQty: 180 },
{ name: "Haut de cuisse sans peau avec os", k: 148, pr: 20.0, gl: 0, lp: 7.5, defaultQty: 150 },
{ name: "Bœuf haché 5%", k: 121, pr: 21.5, gl: 0, lp: 4.3 },
{ name: "Bœuf haché 15%", k: 189, pr: 19.0, gl: 0, lp: 12.5 },
{ name: "Steak bœuf", k: 158, pr: 26.4, gl: 0, lp: 5.8 },
{ name: "Porc filet", k: 143, pr: 21.5, gl: 0, lp: 6.2 },
{ name: "Agneau côtelette", k: 235, pr: 20.0, gl: 0, lp: 16.8 },
{ name: "Saumon frais", k: 208, pr: 20.0, gl: 0, lp: 13.6 },
{ name: "Cabillaud", k: 82, pr: 18.0, gl: 0, lp: 0.7 },
{ name: "Thon frais", k: 144, pr: 23.3, gl: 0, lp: 5.1 },
{ name: "Crevettes", k: 99, pr: 21.0, gl: 0.9, lp: 1.1 },
{ name: "Coquille Saint-Jacques", k: 88, pr: 17.1, gl: 3.3, lp: 0.8 },
// Œufs & laitiers
{ name: "Œuf entier", k: 155, pr: 12.6, gl: 1.1, lp: 10.6 },
{ name: "Blanc d'œuf", k: 52, pr: 10.9, gl: 0.7, lp: 0.2 },
// Féculents & grains
{ name: "Riz cru", k: 360, pr: 6.7, gl: 79.3, lp: 0.6, defaultQty: 60 },
{ name: "Pâtes crues", k: 352, pr: 13.0, gl: 70.2, lp: 1.5, defaultQty: 60 },
{ name: "Quinoa cru", k: 368, pr: 14.1, gl: 64.2, lp: 6.1, defaultQty: 60 },
{ name: "Avoine flocons", k: 389, pr: 16.9, gl: 66.3, lp: 6.9, defaultQty: 60 },
{ name: "Boulgour cru", k: 342, pr: 12.3, gl: 75.9, lp: 1.3, defaultQty: 60 },
// Crèmes
{ name: "Crème fraîche 4%", k: 85, pr: 3.0, gl: 4.0, lp: 4.0 },
{ name: "Crème fraîche 15%", k: 161, pr: 2.8, gl: 3.4, lp: 15.0 },
{ name: "Crème fraîche 30%", k: 292, pr: 2.5, gl: 3.0, lp: 30.0 },
{ name: "Crème liquide 15%", k: 161, pr: 2.8, gl: 3.4, lp: 15.0 },
{ name: "Crème liquide 30%", k: 292, pr: 2.5, gl: 3.0, lp: 30.0 },
// Poulet
// Sauces et condiments asiatiques
{ name: "Sauce huître", k: 98, pr: 1.5, gl: 23.0, lp: 0.5, defaultQty: 20 },
{ name: "Sauce soja salée", k: 60, pr: 8.0, gl: 5.5, lp: 0.1, defaultQty: 20 },
{ name: "Sauce soja foncée", k: 65, pr: 5.5, gl: 8.0, lp: 0.2, defaultQty: 20 },
{ name: "Vin jaune chinois (Shaoxing)", k: 135, pr: 0.5, gl: 5.0, lp: 0, defaultQty: 20 },
{ name: "Pâte d'ail frit piquant Porwkan", k: 120, pr: 3.0, gl: 8.0, lp: 8.0, defaultQty: 20 },
{ name: "Gochujang", k: 182, pr: 4.7, gl: 33.0, lp: 1.9, defaultQty: 20 },
{ name: "Miso", k: 199, pr: 11.7, gl: 26.5, lp: 6.0, defaultQty: 20 },
{ name: "Toban djan (pâte de haricots pimentée)", k: 80, pr: 4.0, gl: 9.0, lp: 2.5, defaultQty: 20 },
{ name: "Épices saté", k: 350, pr: 10.0, gl: 20.0, lp: 25.0 },
{ name: "Sauce pad thaï Cock Brand", k: 150, pr: 3.0, gl: 35.0, lp: 0.5, defaultQty: 20 },
{ name: "Sauce haricots soja fermentés", k: 90, pr: 6.0, gl: 10.0, lp: 2.0, defaultQty: 20 },
{ name: "Por Kwan ground chilli fried garlic", k: 120, pr: 2.0, gl: 8.0, lp: 8.5, defaultQty: 20 },
{ name: "Sauce sriracha", k: 93, pr: 1.5, gl: 19.0, lp: 0.5, defaultQty: 20 },
{ name: "Graisse de canard", k: 900, pr: 0, gl: 0, lp: 99.8, defaultQty: 15 },
// Bouillons
{ name: "Bouillon poulet Ariaké brique", k: 8, pr: 1.0, gl: 0.5, lp: 0.2 },
{ name: "Fond poulet Ariaké", k: 12, pr: 1.5, gl: 0.8, lp: 0.3 },
{ name: "Fond veau Ariaké", k: 15, pr: 2.0, gl: 1.0, lp: 0.4 },
{ name: "Fumet de poisson Ariaké pâte", k: 10, pr: 1.2, gl: 0.5, lp: 0.2 },
{ name: "Bisque de crevette maison", k: 65, pr: 3.5, gl: 5.0, lp: 3.5 },
{ name: "Bouillon porc maison tonkotsu", k: 70, pr: 3.0, gl: 1.0, lp: 6.0 },
{ name: "Bouillon poulet maison dégraissé", k: 18, pr: 2.0, gl: 0.5, lp: 0.8 },
{ name: "Bouillon poulet maison gras", k: 60, pr: 2.0, gl: 0.5, lp: 5.5 },
{ name: "Bouillon boeuf maison dégraissé", k: 25, pr: 2.0, gl: 1.0, lp: 1.0 },
{ name: "Bouillon boeuf maison gras", k: 70, pr: 2.0, gl: 1.0, lp: 6.0 },
// Épices
{ name: "Graines de cumin", k: 375, pr: 17.8, gl: 44.2, lp: 22.3 },
{ name: "Piment kashmiri", k: 282, pr: 12.0, gl: 55.0, lp: 9.0 },
{ name: "Graines de fenugrec", k: 323, pr: 23.0, gl: 58.0, lp: 6.4 },
{ name: "Graines de coriandre", k: 298, pr: 12.4, gl: 54.9, lp: 17.8 },
{ name: "Piment légume frais", k: 40, pr: 1.9, gl: 8.8, lp: 0.4 },
{ name: "Huile de tournesol", k: 884, pr: 0, gl: 0, lp: 100.0, defaultQty: 15 },
{ name: "Brocolis crus", k: 34, pr: 2.8, gl: 7.0, lp: 0.4 },
{ name: "Concentré de tomates", k: 82, pr: 4.5, gl: 15.0, lp: 0.5 },
{ name: "Lardons fumés", k: 338, pr: 14.0, gl: 1.0, lp: 31.0 },
{ name: "Oeuf entier cru", k: 155, pr: 12.6, gl: 1.1, lp: 10.6, defaultQty: 55 },
{ name: "Chorizo", k: 455, pr: 19.3, gl: 2.0, lp: 41.0 },
{ name: "Roquefort", k: 369, pr: 21.5, gl: 2.0, lp: 31.0 },
{ name: "Fromage à raclette", k: 367, pr: 23.0, gl: 0.5, lp: 30.0 },
{ name: "Farine pizza Caputo", k: 364, pr: 11.5, gl: 72.0, lp: 1.5 },
{ name: "Côte de porc échine", k: 263, pr: 17.0, gl: 0, lp: 21.5 },
{ name: "Carottes", k: 41, pr: 0.9, gl: 9.6, lp: 0.2 },
{ name: "Sauce huître Panda", k: 98, pr: 1.5, gl: 23.0, lp: 0.5, defaultQty: 20 },
{ name: "Sauce huitre Panda", k: 98, pr: 1.5, gl: 23.0, lp: 0.5, defaultQty: 20 },
{ name: "Sauce huitre", k: 98, pr: 1.5, gl: 23.0, lp: 0.5, defaultQty: 20 },
{ name: "Haday Soybean Sauce", k: 60, pr: 8.0, gl: 5.5, lp: 0.1, defaultQty: 20 },
// Pâtes et riz
{ name: "Spaghetti crus", k: 352, pr: 12.5, gl: 70.2, lp: 1.6, defaultQty: 60 },
{ name: "Spaghettis crus", k: 352, pr: 12.5, gl: 70.2, lp: 1.6, defaultQty: 60 },
{ name: "Penne crues", k: 352, pr: 12.5, gl: 70.2, lp: 1.6, defaultQty: 60 },
{ name: "Tagliatelles crues", k: 352, pr: 12.5, gl: 70.2, lp: 1.6, defaultQty: 60 },
{ name: "Fusilli crus", k: 352, pr: 12.5, gl: 70.2, lp: 1.6, defaultQty: 60 },
{ name: "Rigatoni crus", k: 352, pr: 12.5, gl: 70.2, lp: 1.6, defaultQty: 60 },
{ name: "Farfalle crues", k: 352, pr: 12.5, gl: 70.2, lp: 1.6, defaultQty: 60 },
{ name: "Linguine crues", k: 352, pr: 12.5, gl: 70.2, lp: 1.6, defaultQty: 60 },
{ name: "Macaroni crus", k: 352, pr: 12.5, gl: 70.2, lp: 1.6, defaultQty: 60 },
{ name: "Coquillettes crues", k: 352, pr: 12.5, gl: 70.2, lp: 1.6, defaultQty: 60 },
{ name: "Vermicelles crus", k: 352, pr: 12.5, gl: 70.2, lp: 1.6, defaultQty: 60 },
{ name: "Pois chiches crus", k: 364, pr: 19.3, gl: 61.0, lp: 6.0, defaultQty: 60 },
{ name: "Haricots blancs crus", k: 333, pr: 22.3, gl: 60.3, lp: 1.6, defaultQty: 60 },
{ name: "PST Koro (sec)", k: 352, pr: 52.0, gl: 14.0, lp: 7.5, defaultQty: 50 },
{ name: "Graines de chia", k: 486, pr: 17.0, gl: 42.0, lp: 31.0, defaultQty: 20 },
{ name: "Amandes", k: 579, pr: 21.0, gl: 22.0, lp: 50.0, defaultQty: 30 },
{ name: "Petit-suisse 4%", k: 101, pr: 8.0, gl: 4.0, lp: 6.0, defaultQty: 60 },
{ name: "Petit-suisse 0%", k: 52, pr: 8.5, gl: 4.5, lp: 0.2, defaultQty: 60 },
{ name: "Fromage blanc 0% Auchan", k: 45, pr: 8.0, gl: 4.0, lp: 0.2, defaultQty: 100 },
{ name: "Baguette tradition", k: 270, pr: 9.5, gl: 54.0, lp: 1.2, defaultQty: 60 },
{ name: "Mayonnaise maison", k: 680, pr: 1.5, gl: 1.0, lp: 75.0, defaultQty: 20 },
{ name: "Ketchup", k: 112, pr: 1.5, gl: 26.0, lp: 0.1, defaultQty: 20 },
{ name: "Sauce algerienne", k: 280, pr: 1.5, gl: 8.0, lp: 27.0, defaultQty: 20 },
{ name: "Lait de riz", k: 47, pr: 0.3, gl: 9.8, lp: 1.0, defaultQty: 200 },
{ name: "Lait d avoine", k: 44, pr: 1.0, gl: 7.5, lp: 1.5, defaultQty: 200 },
{ name: "Lait d amande", k: 24, pr: 0.5, gl: 3.0, lp: 1.1, defaultQty: 200 },
{ name: "Vache qui rit", k: 191, pr: 8.5, gl: 4.5, lp: 15.5, defaultQty: 17 },
{ name: "Lait demi-ecrémé", k: 46, pr: 3.3, gl: 4.8, lp: 1.6, defaultQty: 200 },
{ name: "Lait entier", k: 64, pr: 3.2, gl: 4.8, lp: 3.6, defaultQty: 200 },
{ name: "Lait frais non traite", k: 64, pr: 3.3, gl: 4.7, lp: 3.8, defaultQty: 200 },
{ name: "Proteines de soja texturees Koro (sec)", k: 352, pr: 52.0, gl: 14.0, lp: 7.5, defaultQty: 50 },
{ name: "Gnocchi crus", k: 175, pr: 4.5, gl: 36.0, lp: 0.9, defaultQty: 60 },
{ name: "Couscous cru", k: 376, pr: 12.8, gl: 77.4, lp: 0.6, defaultQty: 60 },
// Légumes
{ name: "Chou blanc", k: 25, pr: 1.3, gl: 5.8, lp: 0.1 },
{ name: "Oignons", k: 40, pr: 1.1, gl: 9.3, lp: 0.1 },
// Charcuterie & viandes
{ name: "Merguez boeuf", k: 283, pr: 14.0, gl: 1.5, lp: 24.0 },
{ name: "Merguez porc", k: 290, pr: 13.5, gl: 1.5, lp: 25.5 },
{ name: "Chipolatas", k: 275, pr: 14.0, gl: 2.0, lp: 23.5 },
{ name: "Saucisse de Toulouse", k: 285, pr: 15.0, gl: 1.0, lp: 25.0 },
{ name: "Paleron de boeuf", k: 172, pr: 20.0, gl: 0, lp: 10.0 },
{ name: "Foie de volaille", k: 119, pr: 19.0, gl: 0.9, lp: 4.2 },
// Tofu & lait végétal
{ name: "Tofu ferme", k: 76, pr: 8.1, gl: 1.9, lp: 4.2 },
{ name: "Tofu soyeux", k: 55, pr: 5.3, gl: 2.4, lp: 2.7 },
{ name: "Lait de coco", k: 192, pr: 1.9, gl: 2.8, lp: 19.9 },
{ name: "Crème de coco", k: 330, pr: 3.2, gl: 6.0, lp: 34.0 },
// Fromages
{ name: "Gruyère râpé", k: 413, pr: 29.8, gl: 0.4, lp: 32.3 },
{ name: "Parmesan", k: 431, pr: 38.5, gl: 0, lp: 29.7 },
{ name: "Emmental râpé", k: 382, pr: 28.6, gl: 0.5, lp: 29.1, defaultQty: 45 },
{ name: "Emmental", k: 379, pr: 28.5, gl: 0.4, lp: 29.0, defaultQty: 45 },
// Matières grasses
{ name: "Beurre", k: 717, pr: 0.6, gl: 0.6, lp: 81.1, defaultQty: 15 },
{ name: "Huile d'olive", k: 884, pr: 0, gl: 0, lp: 100.0, defaultQty: 15 },
{ name: "Huile de sésame", k: 884, pr: 0, gl: 0, lp: 100.0, defaultQty: 15 },
];

function esc(s) { return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/`/g, '\\`'); }
// Échappement HTML (à la différence de esc() ci-dessus, qui n'échappe que pour un contexte
// chaîne JS dans un attribut onclick) — à utiliser pour tout texte libre utilisateur inséré
// via innerHTML en contenu (pas en attribut), afin d'éviter une injection HTML/JS stockée.
function escHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
function todayStr() { return dateToStr(new Date()); } // date locale (pas UTC)
function dateToStr(d) { return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
function strToDate(s) { const [y, m, d] = s.split('-'); return new Date(+y, +m - 1, +d, 0, 0, 0, 0); }
// Pas de restauration de la date au démarrage : le journal s'ouvre toujours sur aujourd'hui.
function formatDateFR(ds, opts = { weekday: 'short', day: 'numeric', month: 'short' }) { return new Date(ds + 'T12:00:00').toLocaleDateString('fr-FR', opts); }
function round1(n) { return Math.round(n * 10) / 10; }
function emptyStateHTML(icon, text, padding) {
  return `<div style="text-align:center;padding:${padding || '28px 20px'};color:var(--muted);">
    <i data-lucide="${icon}" style="width:30px;height:30px;stroke-width:1.5;opacity:0.35;margin-bottom:8px;"></i>
    <div style="font-size:13px;">${text}</div>
  </div>`;
}
function fmtNum(n) {
  const abs = Math.abs(Math.round(n));
  const sign = n < 0 ? '-' : '';
  if (abs < 1000) return sign + String(abs);
  return sign + abs.toLocaleString('fr-FR').replace(/[    ]/g, ' ');
}
function parseDesc(desc) {
// Les `$` de cette regex étaient des ancres fin-de-chaîne littérales au lieu de parenthèses
// échappées (`\(`/`\)`) : `\s*$(...)` ne peut jamais matcher (rien ne peut suivre une ancre `$`),
// donc cette fonction renvoyait TOUJOURS `qty: null` — bug confirmé en l'exécutant directement,
// pas seulement en la relisant. Conséquence dans son unique appelant (`cloneRecipeItem()`) :
// toute conversion d'une entrée du journal en ingrédient de recette (bouton "Créer nouvelle
// recette" depuis une catégorie) retombait sur une quantité par défaut de 100 sans rapport avec
// la vraie quantité, avec un nom d'ingrédient conservant le "(Xg)" brut. Ajout du support `cl`
// (converti en équivalent ml ×10, même convention que `_parseNoteIngredients`).
const m = String(desc).match(/^(.*?)\s*\((\d+(?:[.,]\d+)?)\s*(g|ml|cl|min)\b[^)]*\)$/i);
if (!m) return { label: desc, qty: null, unit: null };
const rawQty = parseFloat(m[2].replace(',', '.'));
const unit = m[3].toLowerCase();
return { label: m[1].trim(), qty: unit === 'cl' ? rawQty * 10 : rawQty, unit };
}
// Source: Compendium of Physical Activities (Ainsworth 2011), marche sur terrain plat —
// points [km/h, MET] des codes 17151-17230 (2.0 à 5.0 mph). Interpolation linéaire entre
// les points (avant le 12/10/2026 : paliers fixes, avec des sauts de +16 % pour 0,1 km/h et
// une marche rapide sous-estimée jusqu'à −29 % à 7,2 km/h). Bornée aux extrémités.
const WALK_MET_POINTS = [[2.4, 2.0], [3.2, 2.8], [4.0, 3.0], [4.8, 3.5], [5.6, 4.3], [6.4, 5.0], [7.2, 7.0], [8.0, 8.3]];
function getMETWalk(spd) {
const pts = WALK_MET_POINTS;
if (!(spd > pts[0][0])) return pts[0][1];
for (let i = 1; i < pts.length; i++) {
  const [x1, y1] = pts[i];
  if (spd <= x1) { const [x0, y0] = pts[i - 1]; return y0 + (y1 - y0) * (spd - x0) / (x1 - x0); }
}
return pts[pts.length - 1][1];
}
function getMETBike(spd) {
if (spd <= 0) return 0;
if (spd < 12) return 3.5;
if (spd < 16) return 4.5;
if (spd < 19) return 5.5;
if (spd < 22) return 6.5;
if (spd < 26) return 7.5;
if (spd < 30) return 8.5;
return 9.5;
}
// Marche : kcal NETTES = (MET − 1) × poids × heures — le repos (1 MET) est déjà compté dans le métabolisme,
// comme pour la « Marche auto » (hc-webhook). Avant le 12/10/2026 : MET brut, repos compté deux fois (~+25 %).
// Vitesse par défaut 5,5 km/h (6 avant le 12/10/2026 : l'allure mesurée par le téléphone est plus lente).
const WALK_DEFAULT_SPEED = 5.5;
function walkNetMET(spd) { return Math.max(0, getMETWalk(spd) - 1); }
function calcWalkKcal(spd, durMin) { return Math.round(walkNetMET(spd) * getCurrentWeight() * (durMin / 60)); }
function calcBikeKcal(spd, durMin) { return Math.round(getMETBike(spd) * getCurrentWeight() * (durMin / 60)); }
function calcWalkKcalH(spd) { return Math.round(walkNetMET(spd) * getCurrentWeight()); }
// Kcal d'un trajet favori recalculées à sa propre vitesse (comme à l'ajout rapide) : le f.kcal stocké
// date de l'enregistrement du favori (poids et formule de l'époque).
function walkFavKcal(f) { return f.duration > 0 && f.distance > 0 ? calcWalkKcal(round1(f.distance / (f.duration / 60)), f.duration) : (f.kcal || 0); }
function calcBikeKcalH(spd) { return Math.round(getMETBike(spd) * getCurrentWeight()); }
const ACCEPTABLE_PROCESSED = ['chipolata', 'saucisse de toulouse', 'saucisse', 'jambon blanc', 'jambon cru', 'jambon de bayonne', 'jambon sec', 'lardons', 'bacon', 'chorizo', 'merguez', 'andouillette', 'boudin noir', 'boudin blanc', 'rillettes', 'pâté', 'terrine', 'confit de canard', 'magret', 'foie gras', 'mousse de canard', 'fromage', 'beurre', 'crème fraîche', 'yaourt', 'yogourt', 'kéfir', 'skyr', 'fromage blanc', 'mozzarella', 'parmesan', 'gruyère', 'emmental', 'comté', 'roquefort', 'camembert', 'brie', 'feta', 'reblochon', 'cantal', 'beaufort', 'ossau', 'raclette', 'chèvre', 'pain de mie', 'pain complet', 'baguette', 'pain', 'farine', 'pâte brisée', 'pâte feuilletée', 'tofu', 'tempeh', 'seitan', 'edamame', 'sardine', 'thon', 'saumon fumé', 'maquereau', 'hareng', 'anchois', 'huile', 'vinaigre', 'miel', 'confiture', 'nutella', 'beurre de cacahuète'];
const DRINK_DB = [
{ name: "Aperol spritz", k: 120, pr: 0, gl: 11, lp: 0, defaultQty: 150, kind: 'cocktail', degres: 11 },
{ name: "Moscow mule", k: 105, pr: 0, gl: 10, lp: 0, defaultQty: 200, kind: 'cocktail', degres: 8 },
{ name: "London Mule", k: 110, pr: 0, gl: 10, lp: 0, defaultQty: 200, kind: 'cocktail', degres: 8 },
{ name: "Ti Punch", k: 233, pr: 0, gl: 8, lp: 0, defaultQty: 60, kind: 'cocktail', degres: 30 },
{ name: "Cuba Libre", k: 85, pr: 0, gl: 9, lp: 0, defaultQty: 200, kind: 'cocktail', degres: 7 },
{ name: "Espresso Martini", k: 200, pr: 0.5, gl: 12, lp: 0, defaultQty: 90, kind: 'cocktail', degres: 18 },
{ name: "Daiquiri", k: 200, pr: 0, gl: 10, lp: 0, defaultQty: 90, kind: 'cocktail', degres: 20 },
{ name: "Pina Colada", k: 165, pr: 0.5, gl: 14, lp: 5, defaultQty: 170, kind: 'cocktail', degres: 10 },
{ name: "Margarita", k: 220, pr: 0, gl: 11, lp: 0, defaultQty: 100, kind: 'cocktail', degres: 20 },
{ name: "Mojito", k: 109, pr: 0, gl: 10, lp: 0, defaultQty: 165, kind: 'cocktail', degres: 8 },
{ name: "Caipirinha", k: 250, pr: 0, gl: 12, lp: 0, defaultQty: 80, kind: 'cocktail', degres: 25 },
{ name: "Gin tonic", k: 85, pr: 0, gl: 6, lp: 0, defaultQty: 200, kind: 'cocktail', degres: 7 },
{ name: "Amaretto Sour", k: 240, pr: 1, gl: 14, lp: 0, defaultQty: 75, kind: 'cocktail', degres: 15 },
{ name: "Bière 4°", k: 34, pr: 0.4, gl: 3.0, lp: 0, defaultQty: 50, kind: 'beer', degres: 4 },
{ name: "Bière 5°", k: 40, pr: 0.4, gl: 3.2, lp: 0, defaultQty: 50, kind: 'beer', degres: 5 },
{ name: "Bière 6°", k: 52, pr: 0.5, gl: 4.0, lp: 0, defaultQty: 50, kind: 'beer', degres: 6 },
{ name: "Bière 7°", k: 55, pr: 0.5, gl: 4.0, lp: 0, defaultQty: 50, kind: 'beer', degres: 7 },
{ name: "Bière 8°", k: 62, pr: 0.5, gl: 4.5, lp: 0, defaultQty: 50, kind: 'beer', degres: 8 },
{ name: "Vin rouge", k: 85, pr: 0.1, gl: 2.6, lp: 0, defaultQty: 120, kind: 'wine', degres: 13 },
{ name: "Vin rosé", k: 83, pr: 0.1, gl: 2.1, lp: 0, defaultQty: 120, kind: 'wine', degres: 12 },
{ name: "Vin blanc", k: 82, pr: 0.1, gl: 1.6, lp: 0, defaultQty: 120, kind: 'wine', degres: 12 }
];
function scoreProduct(p) {
let s = 0;
const name = (p.product_name_fr || p.product_name || '').toLowerCase();
const ingr = (p.ingredients_text || p.ingredients_text_fr || '').toLowerCase();
const brands = (p.brands || '').toLowerCase();
if (name.length < 12) s += 35; else if (name.length < 20) s += 18;
const ic = ingr ? ingr.split(',').length : 0;
if (ic === 0) s += 40; else if (ic <= 2) s += 35; else if (ic <= 5) s += 15; else if (ic > 12) s -= 25;
if (!brands || brands.trim() === '') s += 20;
if (ACCEPTABLE_PROCESSED.some(k => name.includes(k))) s += 40;
['goût', 'saveur', 'recette', 'spécial', 'extra', 'original', 'classic', 'light', 'zéro', 'sans sucre', 'enrichi', 'artisan', 'sélection'].forEach(w => { if (name.includes(w)) s -= 20; });
if (PRIORITY_VEGETABLES.some(v => name.includes(v))) s += 50;
return s;
}
function calcBMR(w, h, a, s) { return Math.round((10 * w + 6.25 * h - 5 * a + (s === 'H' ? 5 : -161)) * 1.2); }
function loadSettingsLocal() {
userGoal = parseInt(localStorage.getItem('bt_goal') || '2300', 10);
userWeight = parseFloat(localStorage.getItem('bt_weight') || '75');
userHeight = parseInt(localStorage.getItem('bt_height') || '175', 10);
userAge = parseInt(localStorage.getItem('bt_age') || '30', 10);
userSexe = localStorage.getItem('bt_sexe') || 'H';
userProtGoal = parseInt(localStorage.getItem('bt_prot_goal') || '0', 10);
try { savedRecipes = JSON.parse(localStorage.getItem('bt_saved_recipes') || '[]') || []; } catch { savedRecipes = []; }
try { walkFavorites = JSON.parse(localStorage.getItem('bt_walk_favs') || '[]'); } catch { walkFavorites = []; }
try { bikeFavorites = JSON.parse(localStorage.getItem('bt_bike_favs') || '[]'); } catch { bikeFavorites = []; }
}
function saveSettingsLocal() {
localStorage.setItem('bt_goal', userGoal);
localStorage.setItem('bt_weight', userWeight);
localStorage.setItem('bt_height', userHeight);
localStorage.setItem('bt_age', userAge);
localStorage.setItem('bt_sexe', userSexe);
localStorage.setItem('bt_prot_goal', userProtGoal);
localStorage.setItem('bt_saved_recipes', JSON.stringify(savedRecipes));
localStorage.setItem('bt_walk_favs', JSON.stringify(walkFavorites));
localStorage.setItem('bt_bike_favs', JSON.stringify(bikeFavorites));
localStorage.setItem('bt_saved_places', JSON.stringify(savedPlaces));
}
async function loadSettingsRemote() {
try {
const { data: { user } } = await sb.auth.getUser();
if (!user) return;
const { data } = await sb.from('user_settings').select('*').eq('user_id', user.id).maybeSingle();
if (data) {
userGoal = data.goal || 2300;
userWeight = data.weight || 75;
userHeight = data.height || 175;
userAge = data.age || 30;
userSexe = data.sexe || 'H';
try { const p = typeof data.recipes === 'string' ? JSON.parse(data.recipes) : (data.recipes || []); savedRecipes = Array.isArray(p) ? p : []; } catch { savedRecipes = []; }
try { const wf = typeof data.walk_favorites === 'string' ? JSON.parse(data.walk_favorites) : (data.walk_favorites || []); walkFavorites = Array.isArray(wf) ? wf : []; } catch { walkFavorites = []; }
try { const bf = typeof data.bike_favorites === 'string' ? JSON.parse(data.bike_favorites) : (data.bike_favorites || []); bikeFavorites = Array.isArray(bf) ? bf : []; } catch { bikeFavorites = []; }
try { const sp = typeof data.saved_places === 'string' ? JSON.parse(data.saved_places) : (data.saved_places || []); savedPlaces = Array.isArray(sp) ? sp : []; } catch { savedPlaces = []; }
saveSettingsLocal();
} else { await pushSettingsRemote(); }
} catch (e) { console.error('loadSettingsRemote:', e); }
}
// Listes volontairement vidées par l'utilisateur (suppression du dernier élément) : sans ça,
// safeMerge ci-dessous prenait la liste vide pour une perte de données et remettait la
// version distante — impossible de supprimer son dernier favori/recette/lieu (23/09/2026).
const _intentionallyEmptied = new Set();
function markEmptied(key, list) { if (list.length === 0) _intentionallyEmptied.add(key); }
async function pushSettingsRemote() {
try {
const { data: { user } } = await sb.auth.getUser();
if (!user) return;
// Sécurité : lire les données existantes avant d'écraser
// pour ne jamais écraser un tableau non-vide avec un tableau vide
const { data: existing } = await sb.from('user_settings').select('recipes,walk_favorites,bike_favorites,saved_places').eq('user_id', user.id).maybeSingle();
const safeMerge = (local, remote, key) => {
  if (local && local.length > 0) return local;
  if (_intentionallyEmptied.has(key)) return local;
  if (remote) { const r = typeof remote === 'string' ? JSON.parse(remote) : remote; return Array.isArray(r) && r.length > 0 ? r : local; }
  return local;
};
const ts = new Date().toISOString();
_lastPushTs = ts;
await sb.from('user_settings').upsert({
user_id: user.id,
goal: userGoal,
weight: userWeight,
height: userHeight,
age: userAge,
sexe: userSexe,
recipes: safeMerge(savedRecipes, existing?.recipes, 'recipes'),
walk_favorites: safeMerge(walkFavorites, existing?.walk_favorites, 'walk_favorites'),
bike_favorites: safeMerge(bikeFavorites, existing?.bike_favorites, 'bike_favorites'),
saved_places: safeMerge(savedPlaces, existing?.saved_places, 'saved_places'),
updated_at: ts
}, { onConflict: 'user_id' });
} catch (e) { console.error('pushSettingsRemote:', e); }
}
function journalDateStr() { return dateToStr(journalDate); }
function updateJournalDateUI() {
const today = new Date(); today.setHours(0, 0, 0, 0);
const isToday = journalDate.getTime() === today.getTime();
document.getElementById('journal-date-label').textContent = isToday ? "Aujourd'hui" : formatDateFR(journalDateStr(), { weekday: 'long', day: 'numeric', month: 'long' });
document.getElementById('journal-date-sub').textContent = isToday ? formatDateFR(journalDateStr(), { day: 'numeric', month: 'long', year: 'numeric' }) : formatDateFR(journalDateStr(), { year: 'numeric' });
document.getElementById('today-btn').style.display = isToday ? 'none' : 'block';
}
function moveJournalDay(d) { closeCalendar(); journalDate.setDate(journalDate.getDate() + d); updateJournalDateUI(); loadData(); }
function goToToday() { closeCalendar(); journalDate = new Date(); journalDate.setHours(0, 0, 0, 0); localStorage.setItem('bt_journal_date', dateToStr(journalDate)); updateJournalDateUI(); loadData(); }
function toggleCalendar() {
calOpen = !calOpen;
if (calOpen) { calViewDate = new Date(journalDate); renderCalendar(); document.getElementById('cal-dropdown').classList.add('open'); setTimeout(() => document.addEventListener('click', closeCal, { once: true }), 10); }
else { closeCalendar(); }
}
function closeCal() { closeCalendar(); }
function closeCalendar() { calOpen = false; document.getElementById('cal-dropdown').classList.remove('open'); }
function calNav(d) { calViewDate.setMonth(calViewDate.getMonth() + d); renderCalendar(); }
function renderCalendar() {
const y = calViewDate.getFullYear(), m = calViewDate.getMonth();
document.getElementById('cal-month-label').textContent = new Date(y, m, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
const today = new Date(); today.setHours(0, 0, 0, 0);
const sel = journalDateStr();
let html = ['Lu', 'Ma', 'Me', 'Je', 'Ve', 'Sa', 'Di'].map(d => `<div class="cal-day-label">${d}</div>`).join('');
let dow = new Date(y, m, 1).getDay(); dow = dow === 0 ? 6 : dow - 1;
for (let i = 0; i < dow; i++) html += `<div class="cal-day empty"></div>`;
const dim = new Date(y, m + 1, 0).getDate();
for (let d = 1; d <= dim; d++) {
const ds = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const dt = new Date(y, m, d, 0, 0, 0, 0);
const isT = dt.getTime() === today.getTime(), isS = ds === sel;
html += `<div class="cal-day${isT ? ' today' : ''}${isS ? ' selected' : ''}" onclick="selectCalDate('${ds}')">${d}</div>`;
}
document.getElementById('cal-grid').innerHTML = html;
}
function selectCalDate(ds) { journalDate = strToDate(ds); localStorage.setItem('bt_journal_date', ds); updateJournalDateUI(); closeCalendar(); loadData(); }
function goToJournalDate(ds) { journalDate = strToDate(ds); localStorage.setItem('bt_journal_date', ds); updateJournalDateUI(); showPage('journal'); loadData(); }
async function loadCustomFoods() {
try { const { data: { user } } = await sb.auth.getUser(); if (!user) return; const { data } = await sb.from('custom_foods').select('*').eq('user_id', user.id).order('created_at', { ascending: false }); customFoods = data || []; } catch (e) { console.error(e); }
}
async function loadFavorites() {
try { const { data: { user } } = await sb.auth.getUser(); if (!user) return; const { data } = await sb.from('favorites').select('food_id').eq('user_id', user.id); favoriteIds = (data || []).map(r => r.food_id); } catch (e) { console.error(e); }
}
async function toggleFavoriteById(id) {
const { data: { user } } = await sb.auth.getUser(); if (!user) return;
if (favoriteIds.includes(id)) { await sb.from('favorites').delete().eq('user_id', user.id).eq('food_id', id); favoriteIds = favoriteIds.filter(x => x !== id); }
else { await sb.from('favorites').insert([{ user_id: user.id, food_id: id }]); favoriteIds.push(id); }
}
// ── UNITÉS custom food ────────────────────────────────────────────────────────
const UNIT_DEFAULTS = { g: { g: 1, hint: '' }, ml: { g: 1, hint: '1 ml = 1 g (eau)' }, cl: { g: 10, hint: '1 cl = 10 g (eau)' }, cac: { g: 5, hint: '1 c. à café ≈ 5 g (ajustable)' }, cas: { g: 15, hint: '1 c. à soupe ≈ 15 g (ajustable)' }, portion: { g: 100, hint: '1 portion = valeur à définir' } };
function onCFUnitChange() {
  const unit = document.getElementById('cf-unit').value;
  const wrap = document.getElementById('cf-unit-g-wrap');
  const hint = document.getElementById('cf-unit-hint');
  const inp = document.getElementById('cf-unit-g');
  const lbl = document.getElementById('cf-unit-g-label');
  const d = UNIT_DEFAULTS[unit];
  if (unit === 'g') {
    wrap.style.display = 'none'; hint.style.display = 'none';
  } else {
    wrap.style.display = 'block';
    inp.style.opacity = '1'; inp.style.pointerEvents = 'auto';
    lbl.textContent = 'g';
    inp.value = d.g;
    hint.style.display = d.hint ? 'block' : 'none';
    hint.textContent = d.hint;
  }
}
function openCustomFoodModal(prefill = '', editId = null, fromAlim = false) {
// fromAlim=true : ce modal s'ouvre PAR-DESSUS #modal-aliments (bouton "+ Créer", scan
// code-barres lancé depuis l'onglet Aliments...) — le fermer d'abord : sinon son overlay
// opaque+flouté (z84) recouvre #modal-custom-food (z83) et le clic semblait ne rien faire.
if (fromAlim && document.getElementById('modal-aliments').classList.contains('open')) closeAlimentsModal();
editingCustomFoodId = editId;
document.getElementById('custom-food-title').textContent = editId ? '✏️ Modifier' : '✨ Nouvel aliment';
if (editId) {
const f = customFoods.find(f => f.id === editId);
if (f) {
document.getElementById('cf-name').value = f.name;
document.getElementById('cf-kcal').value = f.kcal_100;
document.getElementById('cf-p').value = f.prot_100;
document.getElementById('cf-g').value = f.gluc_100;
document.getElementById('cf-l').value = f.lip_100;
document.getElementById('cf-fav').checked = favoriteIds.includes(editId);
const unit = f.unit_label || 'g';
const unitG = f.unit_g != null ? f.unit_g : 1;
const defQty = f.default_qty != null ? f.default_qty : 100;
document.getElementById('cf-unit').value = unit;
document.getElementById('cf-default-qty').value = defQty;
document.getElementById('cf-unit-g').value = unitG;
onCFUnitChange();
if (unit !== 'g') document.getElementById('cf-unit-g').value = unitG;
}
} else {
document.getElementById('cf-name').value = prefill;
document.getElementById('cf-kcal').value = '';
document.getElementById('cf-p').value = '';
document.getElementById('cf-g').value = '';
document.getElementById('cf-l').value = '';
document.getElementById('cf-fav').checked = false;
document.getElementById('cf-unit').value = 'g';
document.getElementById('cf-default-qty').value = '100';
document.getElementById('cf-unit-g').value = '1';
onCFUnitChange();
}
document.getElementById('modal-custom-food').classList.add('open');
document.body.classList.add('modal-open');
}
function closeCustomFoodModal() { document.getElementById('modal-custom-food').classList.remove('open'); document.body.classList.remove('modal-open'); editingCustomFoodId = null; }
let _isSavingCustomFood = false;
async function saveCustomFood() {
if (_isSavingCustomFood) return;
_isSavingCustomFood = true;
try {
const { data: { user } } = await sb.auth.getUser(); if (!user) return;
const name = document.getElementById('cf-name').value.trim(),
k = parseInt(document.getElementById('cf-kcal').value) || 0,
p = parseFloat(document.getElementById('cf-p').value) || 0,
g = parseFloat(document.getElementById('cf-g').value) || 0,
l = parseFloat(document.getElementById('cf-l').value) || 0,
wf = document.getElementById('cf-fav').checked,
unit = document.getElementById('cf-unit').value,
unitG = unit === 'g' ? 1 : (parseFloat(document.getElementById('cf-unit-g').value) || UNIT_DEFAULTS[unit].g),
defQty = parseFloat(document.getElementById('cf-default-qty').value) || 100;
if (!name) { document.getElementById('cf-name').focus(); return; }
const payload = { name, kcal_100: k, prot_100: p, gluc_100: g, lip_100: l, unit_label: unit, unit_g: unitG, default_qty: defQty };
let sid = editingCustomFoodId;
if (editingCustomFoodId) { await sb.from('custom_foods').update(payload).eq('id', editingCustomFoodId).eq('user_id', user.id); }
else { const { data } = await sb.from('custom_foods').insert([{ user_id: user.id, ...payload }]).select().single(); if (data) sid = data.id; }
if (sid) {
const isFav = favoriteIds.includes(sid);
if (wf && !isFav) { await sb.from('favorites').insert([{ user_id: user.id, food_id: sid }]); favoriteIds.push(sid); }
else if (!wf && isFav) { await sb.from('favorites').delete().eq('user_id', user.id).eq('food_id', sid); favoriteIds = favoriteIds.filter(x => x !== sid); }
}
await loadCustomFoods(); closeCustomFoodModal();
if (document.getElementById('modal-aliments').classList.contains('open')) renderAlimentsList();
else if (sid && !editingCustomFoodId) {
  const f = customFoods.find(f => f.id === sid);
  if (f) fillFoodWithUnit(f);
  // closeCustomFoodModal() vient de retirer 'modal-open' — on revient ici dans modal-add
  // (créé depuis sa recherche via "+ Créer '...'"), qui reste ouvert derrière : sans ce
  // rappel, le FAB "+" réapparaît par-dessus et le fond redevient scrollable.
  if (document.getElementById('modal-add').classList.contains('open')) document.body.classList.add('modal-open');
}
} finally { _isSavingCustomFood = false; }
}
function openAlimentsModal(tab = 'all') {
  currentAlimentsTab = tab;
  const inp = document.getElementById('aliments-search');
  if (inp) inp.value = '';
  switchAlimTab('base');
  document.getElementById('modal-aliments').classList.add('open');
  document.body.classList.add('modal-open');
}
function switchAlimTab(tab) {
  const baseList = document.getElementById('aliments-list');
  const ciqualList = document.getElementById('ciqual-list');
  const baseBtn = document.getElementById('alim-tab-base');
  const ciqualBtn = document.getElementById('alim-tab-ciqual');
  if (tab === 'base') {
    baseList.style.display = 'block';
    ciqualList.style.display = 'none';
    if (baseBtn) { baseBtn.style.background = 'var(--accent)'; baseBtn.style.color = '#fff'; }
    if (ciqualBtn) { ciqualBtn.style.background = 'var(--surface2)'; ciqualBtn.style.color = 'var(--muted)'; }
    renderAlimentsList();
  } else {
    baseList.style.display = 'none';
    ciqualList.style.display = 'block';
    if (ciqualBtn) { ciqualBtn.style.background = 'var(--accent)'; ciqualBtn.style.color = '#fff'; }
    if (baseBtn) { baseBtn.style.background = 'var(--surface2)'; baseBtn.style.color = 'var(--muted)'; }
    renderCiqualList();
  }
}
async function renderCiqualList() {
  const div = document.getElementById('ciqual-list');
  if (!div) return;
  const q = (document.getElementById('aliments-search')?.value || '').trim();
  div.innerHTML = '<div style="text-align:center;padding:20px;color:var(--muted);font-size:13px;">⏳ Chargement…</div>';
  const { data: { user } } = await sb.auth.getUser();
  let hiddenIds = new Set();
  if (user) {
    const { data: hidden } = await sb.from('ciqual_hidden').select('ciqual_id').eq('user_id', user.id);
    if (hidden) hidden.forEach(h => hiddenIds.add(h.ciqual_id));
  }
  let query = sb.from('ciqual_foods').select('id,name,kcal_100,prot_100,gluc_100,lip_100,is_average');
  if (q) query = query.ilike('name', `%${q}%`);
  else query = query.eq('is_average', true); // Par défaut, aliments moyens uniquement
  const { data: foods } = await query.order('is_average', { ascending: false }).order('name').limit(100);
  if (!foods?.length) { div.innerHTML = '<div style="text-align:center;padding:20px;color:var(--muted);">Aucun résultat</div>'; return; }
  div.innerHTML = (q ? '' : '<div style="font-size:11px;color:var(--muted);margin-bottom:8px;text-align:center;">Aliments moyens — recherchez pour voir toute la base</div>') +
    foods.filter(f => !hiddenIds.has(f.id)).map(f => {
      const k = Math.round(f.kcal_100);
      const badge = f.is_average ? '★ ' : '';
      return `<div class="food-item" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <div style="flex:1;cursor:pointer;min-width:0;" onclick="fillFood('${esc(f.name)}',${k},${f.prot_100||0},${f.gluc_100||0},${f.lip_100||0});closeAlimentsModal()">
          <div class="food-item-name">${badge}${escHtml(f.name)}</div>
          <div class="food-item-meta">${k} kcal/100g</div>
        </div>
        <button onclick="saveOPFToBase('${esc(f.name)}',${k},${f.prot_100||0},${f.gluc_100||0},${f.lip_100||0},this)" title="Ajouter à ma base" style="background:rgba(52,211,153,0.12);border:1px solid rgba(52,211,153,0.3);color:#34d399;border-radius:8px;padding:6px 10px;font-size:13px;cursor:pointer;flex-shrink:0;">📦</button>
        <button onclick="deleteCiqualFood(${f.id},'${esc(f.name)}',this)" title="Supprimer définitivement" style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);color:#f87171;border-radius:8px;padding:6px 10px;font-size:13px;cursor:pointer;flex-shrink:0;display:inline-flex;align-items:center;"><i data-lucide="trash-2" class="lc-icon-sm"></i></button>
      </div>`;
    }).join('');
}
function closeAlimentsModal() { document.getElementById('modal-aliments').classList.remove('open'); document.body.classList.remove('modal-open'); }
function switchAlimentsTab(t) {
  currentAlimentsTab = t;
  const inp = document.getElementById('aliments-search');
  if (inp) inp.value = '';
  renderAlimentsList();
}
function renderAlimentsTabBtns() { /* tabs removed */ }
function normalize(str) {
  return (str || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}
// Recherche multi-mots : chaque mot de la query doit être présent dans le nom
function matchWords(name, query) {
  const n = normalize(name);
  const words = normalize(query).split(/\s+/).filter(Boolean);
  return words.every(w => n.includes(w));
}
function renderAlimentsList() {
const el = document.getElementById('aliments-list');
const dropEl = document.getElementById('aliments-search-results');
const searchInp = document.getElementById('aliments-search');
const clearBtn = document.getElementById('aliments-search-clear');
const q = normalize(searchInp ? searchInp.value.trim() : '');
if (clearBtn) clearBtn.style.display = q ? 'block' : 'none';
let foods = [...customFoods];
if (q) foods = foods.filter(f => matchWords(f.name, q));
// Favoris en premier, puis alphabétique
foods.sort((a, b) => {
  const aF = favoriteIds.includes(a.id) ? 0 : 1;
  const bF = favoriteIds.includes(b.id) ? 0 : 1;
  if (aF !== bF) return aF - bF;
  return a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
});
if (!foods.length) {
  el.innerHTML = q ? `<div style="text-align:center;padding:28px;color:var(--muted);font-size:13px;">Aucun résultat.</div>` : emptyStateHTML('utensils', 'Aucun aliment.');
  return;
}
const favFoods = foods.filter(f => favoriteIds.includes(f.id));
const otherFoods = foods.filter(f => !favoriteIds.includes(f.id));
let html = '';
if (favFoods.length && otherFoods.length && !q) {
  html += `<div style="font-size:10px;font-weight:700;color:var(--accent);text-transform:uppercase;letter-spacing:1.5px;padding:4px 4px 8px;display:flex;align-items:center;gap:4px;"><i data-lucide="star" class="lc-icon-sm"></i>Favoris</div>`;
  html += favFoods.map(f => renderAlimentItem(f, true)).join('');
  html += `<div style="font-size:10px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:1.5px;padding:12px 4px 8px;">Tous les aliments</div>`;
  html += otherFoods.map(f => renderAlimentItem(f, false)).join('');
} else {
  html = foods.map(f => renderAlimentItem(f, favoriteIds.includes(f.id))).join('');
}
if (q && dropEl) {
  dropEl.style.display = 'block';
  dropEl.innerHTML = html;
  el.innerHTML = '';
} else {
  if (dropEl) dropEl.style.display = 'none';
  el.innerHTML = html;
}
}

function renderAlimentItem(f, isFav) {
const doseInfo = f.default_qty ? `· ${f.default_qty}${f.unit_label && f.unit_label !== 'g' ? ' ' + (f.unit_label === 'cac' ? 'c.café' : f.unit_label === 'cas' ? 'c.soupe' : f.unit_label) : 'g'}/dose` : '';
const nameEsc = f.name.replace(/'/g, "\\'").replace(/"/g, '&quot;');
return `<div class="food-item">
<div class="food-item-main" onclick="_alimentsFromAdd ? selectFoodFromAliments({name:'${nameEsc}',kcal_100:${f.kcal_100},prot_100:${f.prot_100},gluc_100:${f.gluc_100},lip_100:${f.lip_100},unit_label:'${f.unit_label||'g'}',unit_g:${f.unit_g||1},default_qty:${f.default_qty||100}}) : (closeAlimentsModal(), openCustomFoodModal('','${f.id}'))" style="cursor:pointer;flex:1;min-width:0;">
<div class="food-item-name">${escHtml(f.name)}</div>
<div class="food-item-meta">${f.kcal_100} kcal/100g ${doseInfo}</div>
</div>
<div class="food-item-actions">
<button class="food-btn" style="color:${isFav ? 'var(--accent)' : 'var(--muted)'};" aria-label="${isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}" onclick="event.stopPropagation();toggleFavFromAliments('${f.id}')"><i data-lucide="star" class="lc-icon-sm" style="${isFav ? 'fill:currentColor' : ''}"></i></button>
<button class="food-btn" onclick="event.stopPropagation();showCtxPopup(event,[{icon:'pencil',label:'Modifier',fn:'closeCtxPopup();closeAlimentsModal();openCustomFoodModal(\'\',\'${f.id}\')'},{icon:'trash-2',label:'Supprimer',fn:'closeCtxPopup();deleteCustomFood(\'${f.id}\')',danger:true}])">⋯</button>
</div>
</div>`;
}

// Import LOCAL_FOOD_DB into custom_foods Supabase if not already done
async function importLocalFoodDBIfNeeded() {
  try {
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return;
    const flagKey = 'local_db_imported_v4';
    if (localStorage.getItem(flagKey)) return;
    // Always check what's missing and insert
    const existing = new Set(customFoods.map(f => f.name.toLowerCase()));
    const toInsert = LOCAL_FOOD_DB
      .filter(a => !existing.has(a.name.toLowerCase()))
      .map(a => ({
        user_id: user.id,
        name: a.name,
        kcal_100: a.k,
        prot_100: a.pr,
        gluc_100: a.gl,
        lip_100: a.lp,
        unit_label: 'g',
        unit_g: 1,
        default_qty: a.defaultQty || 100
      }));
    console.log(`Local DB import: ${toInsert.length} to insert, ${existing.size} already exist`);
    if (toInsert.length > 0) {
      for (let i = 0; i < toInsert.length; i += 50) {
        const { error } = await sb.from('custom_foods').insert(toInsert.slice(i, i + 50));
        if (error) console.error('Insert batch error:', error);
      }
      await loadCustomFoods();
    }
    localStorage.setItem(flagKey, '1');
    // Refresh list if modal is open
    if (document.getElementById('modal-aliments').classList.contains('open')) renderAlimentsList();
    console.log(`Import done. Total custom foods: ${customFoods.length}`);
  } catch(e) { console.error('importLocalFoodDBIfNeeded:', e); }
}
function selectFoodFromAliments(f) {
  closeAlimentsModal();
  if (_alimentsFromAdd) {
    _alimentsFromAdd = false;
    // Fill the add modal with this food
    fillFoodWithUnit(f);
    // Reopen add modal if it was closed
    if (!document.getElementById('modal-add').classList.contains('open')) {
      document.getElementById('modal-add').classList.add('open');
    }
    // closeAlimentsModal() ci-dessus vient de retirer 'modal-open' du body — modal-add reste
    // pourtant ouvert derrière : sans ce rappel, le FAB "+" réapparaît par-dessus et le fond
    // redevient scrollable tant qu'on ne referme/rouvre pas une autre modale par-dessus.
    document.body.classList.add('modal-open');
  } else {
    fillFoodWithUnit(f);
  }
}

async function toggleFavFromAliments(id) { await toggleFavoriteById(id); renderAlimentsList(); }
function openAddFoodToMealModal(id) {
const f = customFoods.find(f => f.id === id);
if (!f) return;
pendingFoodToAdd = f;
recipeDateMealDate = new Date();
document.getElementById('recipe-date-meal-rid').value = '';
updateRecipeDateMealUI();
document.getElementById('modal-recipe-date-meal').classList.add('open');
}
async function deleteCustomFood(id) {
if (!(await showConfirm('Supprimer cet aliment ?', {danger:true}))) return;
const { data: { user } } = await sb.auth.getUser();
if (!user) return;
await sb.from('favorites').delete().eq('food_id', id).eq('user_id', user.id);
await sb.from('custom_foods').delete().eq('id', id).eq('user_id', user.id);
favoriteIds = favoriteIds.filter(x => x !== id);
await loadCustomFoods();
renderAlimentsList();
}
function openFavoritesQuickModal() {
const el = document.getElementById('favs-quick-list');
const fav = customFoods.filter(f => favoriteIds.includes(f.id));
if (!fav.length) { el.innerHTML = emptyStateHTML('star', 'Aucun favori.'); }
else { el.innerHTML = fav.map(f => `<div class="food-item" data-fav-id="${f.id}"><div class="food-item-main"><div class="food-item-name">${escHtml(f.name)}</div><div class="food-item-meta">${f.kcal_100} kcal/100g</div></div><div class="food-item-actions"><button class="food-btn primary">Utiliser</button></div></div>`).join('');
el.querySelectorAll('[data-fav-id]').forEach(item => { item.querySelector('button').addEventListener('click', function(e) { e.stopPropagation(); useFavFood(item.dataset.favId); }); }); }
document.getElementById('modal-favs-quick').classList.add('open');
}
function closeFavoritesQuickModal() { document.getElementById('modal-favs-quick').classList.remove('open'); }
async function useFavFood(id) {
const f = customFoods.find(f => f.id === id);
if (!f) return;
closeFavoritesQuickModal();
fillFood(f.name, f.kcal_100, f.prot_100, f.gluc_100, f.lip_100);
document.getElementById('in-qty').value = 100;
recalc();
await submitEntry();
}
function openSettings() {
document.getElementById('s-goal').value = userGoal;
document.getElementById('s-prot-goal').value = userProtGoal || '';
document.getElementById('s-weight').value = userWeight;
document.getElementById('s-height').value = userHeight;
document.getElementById('s-age').value = userAge;
document.getElementById('s-sexe').value = userSexe;
document.getElementById('s-gemini').value = localStorage.getItem('gemini_api_key') || '';
const gcalEl = document.getElementById('s-gcal-client-id');
if (gcalEl) gcalEl.value = GCAL_CLIENT_ID;
const gmapsEl = document.getElementById('s-gmaps-key');
if (gmapsEl) gmapsEl.value = GMAPS_API_KEY;
document.getElementById('theme-toggle-btn').textContent = localStorage.getItem('theme') === 'light' ? 'ON' : 'OFF';
updateBMRLive();
document.getElementById('modal-settings').classList.add('open');
document.body.classList.add('modal-open');
}
function closeSettings() { document.getElementById('modal-settings').classList.remove('open'); document.body.classList.remove('modal-open'); }
function onSettingChange() { updateBMRLive(); }
function updateBMRLive() {
const w = parseFloat(document.getElementById('s-weight').value) || userWeight,
h = parseInt(document.getElementById('s-height').value) || userHeight,
a = parseInt(document.getElementById('s-age').value) || userAge,
s = document.getElementById('s-sexe').value,
g = parseInt(document.getElementById('s-goal').value) || userGoal;
document.getElementById('bmr-live').textContent = calcBMR(w, h, a, s);
document.getElementById('goal-live').textContent = g;
}
async function saveAndCloseSettings() {
userGoal = parseInt(document.getElementById('s-goal').value) || 2300;
userProtGoal = parseInt(document.getElementById('s-prot-goal').value) || 0;
userWeight = parseFloat(document.getElementById('s-weight').value) || 75;
userHeight = parseInt(document.getElementById('s-height').value) || 175;
userAge = parseInt(document.getElementById('s-age').value) || 30;
userSexe = document.getElementById('s-sexe').value;
const gcalClientId = (document.getElementById('s-gcal-client-id')?.value || '').trim();
if (gcalClientId) { GCAL_CLIENT_ID = gcalClientId; localStorage.setItem('gcal_client_id', gcalClientId); }
else if (gcalClientId === '') { GCAL_CLIENT_ID = ''; localStorage.removeItem('gcal_client_id'); }
const gmapsKey = (document.getElementById('s-gmaps-key')?.value || '').trim();
if (gmapsKey) { GMAPS_API_KEY = gmapsKey; localStorage.setItem('gmaps_api_key', gmapsKey); initGooglePlaces(); }
else if (gmapsKey === '') { GMAPS_API_KEY = ''; localStorage.removeItem('gmaps_api_key'); }
const geminiKey = document.getElementById('s-gemini').value.trim();
if (geminiKey) localStorage.setItem('gemini_api_key', geminiKey);
else localStorage.removeItem('gemini_api_key');
saveSettingsLocal();
await pushSettingsRemote();
closeSettings();
loadData();
if (currentPage === 'bilan') loadBilan();
}
['modal-add', 'modal-settings', 'modal-recipe-link', 'modal-recipe-editor', 'modal-recipe-picker', 'modal-custom-food', 'modal-aliments', 'modal-favs-quick', 'modal-weight', 'modal-sport-favs', 'modal-recipe-date-meal', 'modal-sport-fav-date', 'modal-edit-weight', 'modal-recipes', 'modal-places', 'modal-copy-meal'].forEach(id => {
const el = document.getElementById(id); if (el) el.addEventListener('click', function (e) { if (e.target === this) { blurActiveAddressInput(); this.classList.remove('open'); } });
});
document.getElementById('modal-barcode').addEventListener('click', function(e) { if (e.target === this) closeBarcodeScanner(); });
function showPage(page) {
blurActiveAddressInput();
currentPage = page;
localStorage.setItem('bt_current_page', page);
const fabBtn = document.getElementById('fab-btn');
if (fabBtn) fabBtn.style.display = page === 'journal' ? 'flex' : 'none';
closeFab && closeFab();
['journal', 'bilan'].forEach(p => {
document.getElementById('page-' + p).classList.toggle('active', p === page);
document.getElementById('tab-' + p).classList.toggle('active', p === page);
});
const rp = document.getElementById('page-recipes');
if (rp) rp.classList.remove('active');
if (page === 'bilan') loadBilan();
}

// Masque le FAB dès qu'une modale ou un popup est affiché, quelle que soit la fonction qui l'ouvre :
// body.modal-open n'est pas posé partout (ex. modal-edit-weight) et est retiré à la fermeture d'une
// modale même si une autre reste ouverte — le FAB (z-index 201) repassait alors par-dessus.
function _syncFabHidden() {
  const dose = document.getElementById('modal-dose-fav');
  const anyOpen = !!document.querySelector('.modal-overlay.open, .entry-detail-popup, .ctx-popup, .app-confirm-overlay')
    || (!!dose && dose.style.display !== 'none');
  if (document.body.classList.contains('has-modal') !== anyOpen) document.body.classList.toggle('has-modal', anyOpen);
}
new MutationObserver(_syncFabHidden).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] });

let _editingPlaceIdx = -1;

function openPlacesModal() {
  renderPlacesList();
  document.getElementById('modal-places').classList.add('open');
  document.body.classList.add('modal-open');
  if (GMAPS_API_KEY && _googleMapsReady) setTimeout(() => _attachPlacesAutocomplete(), 100);
}
function closePlacesModal() { blurActiveAddressInput(); document.getElementById('modal-places').classList.remove('open'); document.body.classList.remove('modal-open'); }

function renderPlacesList() {
  const el = document.getElementById('places-list');
  if (!savedPlaces.length) {
    el.innerHTML = emptyStateHTML('map-pin', 'Aucun lieu enregistré.', '20px');
    return;
  }
  el.innerHTML = savedPlaces.map((p, i) => `<div class="food-item" data-idx="${i}" style="display:flex;align-items:center;gap:6px;touch-action:pan-y;">
<span class="place-drag-handle" style="cursor:grab;color:var(--muted);font-size:18px;padding:8px 6px 8px 0;touch-action:none;flex-shrink:0;">⠿</span>
<div class="food-item-main" style="flex:1;">
<div class="food-item-name" style="display:flex;align-items:center;gap:6px;"><i data-lucide="${p.home ? 'home' : 'map-pin'}" class="lc-icon-sm"></i> ${escHtml(p.name)}${p.home ? ' <span style="font-size:10px;font-weight:700;color:var(--accent);">· Domicile</span>' : ''}</div>
<div class="food-item-meta">${escHtml(p.address)}</div>
${p.resolvedLabel ? `<div class="food-item-meta" style="color:var(--green);font-size:10px;">✓ ${escHtml(p.resolvedLabel.split(',').slice(0,2).join(','))}</div>` : '<div class="food-item-meta" style="color:var(--muted);font-size:10px;">⚠️ Non géocodé</div>'}
</div>
<div class="food-item-actions" style="flex-shrink:0;">
<button class="food-btn" onclick="event.stopPropagation();showCtxPopup(event,[{icon:'pencil',label:'Modifier',fn:'closeCtxPopup();openEditPlaceForm(${i})'},{icon:'trash-2',label:'Supprimer',fn:'closeCtxPopup();deletePlace(${i})',danger:true}])">⋯</button>
</div>
</div>`).join('');
  initPlacesDragReorder(el);
}

// Réordonnancement tactile (Pointer Events) — le drag-and-drop HTML5 natif ne fonctionne
// qu'à la souris et pas au doigt sur mobile, donc le "⠿" restait sans effet sur téléphone.
// Réordonnancement tactile générique (Pointer Events) — remplace le drag-and-drop HTML5
// natif (mouse-only, ne marche pas au doigt, et l'attribut draggable="true" peut aussi
// interférer avec les taps sur les boutons voisins sur mobile).
function initTouchReorder(container, arr, onReordered) {
  const rows = Array.from(container.querySelectorAll('[data-idx]'));
  if (rows.length < 2) return;
  const rowH = (rows[1].offsetTop - rows[0].offsetTop) || (rows[0].offsetHeight + 8);
  rows.forEach(row => {
    const handle = row.querySelector('.drag-handle') || row;
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const dragIdx = parseInt(row.dataset.idx, 10);
      let curPos = dragIdx;
      const startY = e.clientY;
      row.style.position = 'relative';
      row.style.zIndex = '50';
      row.style.boxShadow = '0 6px 20px rgba(0,0,0,0.45)';
      row.style.borderRadius = '12px';
      row.style.background = 'var(--surface2)';
      try { handle.setPointerCapture(e.pointerId); } catch(err) {}

      const onMove = (ev) => {
        const dy = ev.clientY - startY;
        row.style.transform = `translateY(${dy}px)`;
        const newPos = Math.max(0, Math.min(rows.length - 1, Math.round(dragIdx + dy / rowH)));
        if (newPos !== curPos) {
          rows.forEach((r) => {
            if (r === row) return;
            const idx = parseInt(r.dataset.idx, 10);
            let shift = 0;
            if (newPos > curPos) { if (idx > curPos && idx <= newPos) shift = -1; }
            else { if (idx >= newPos && idx < curPos) shift = 1; }
            r.style.transition = 'transform 0.15s';
            r.style.transform = shift ? `translateY(${shift * rowH}px)` : '';
          });
          curPos = newPos;
        }
      };
      const onUp = (upEvent) => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onUp);
        try { handle.releasePointerCapture(e.pointerId); } catch(err) {}
        row.style.transition = '';
        row.style.transform = '';
        row.style.zIndex = '';
        row.style.boxShadow = '';
        row.style.position = '';
        row.style.background = '';
        rows.forEach(r => { if (r !== row) { r.style.transform = ''; r.style.transition = ''; } });
        // Un pointercancel (geste interrompu par le navigateur/l'OS) ne doit jamais valider un déplacement.
        if (upEvent && upEvent.type === 'pointercancel') return;
        if (curPos !== dragIdx) {
          const moved = arr.splice(dragIdx, 1)[0];
          arr.splice(curPos, 0, moved);
          haptic(8);
          onReordered();
        }
      };
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onUp);
    });
  });
}

function initPlacesDragReorder(el) {
  const rows = Array.from(el.querySelectorAll('.food-item[data-idx]'));
  if (rows.length < 2) return;
  const rowH = (rows[1].offsetTop - rows[0].offsetTop) || (rows[0].offsetHeight + 8);

  rows.forEach(row => {
    const handle = row.querySelector('.place-drag-handle');
    if (!handle) return;
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const dragIdx = parseInt(row.dataset.idx, 10);
      let curPos = dragIdx;
      const startY = e.clientY;
      row.style.position = 'relative';
      row.style.zIndex = '50';
      row.style.boxShadow = '0 6px 20px rgba(0,0,0,0.45)';
      row.style.borderRadius = '12px';
      row.style.background = 'var(--surface2)';
      try { handle.setPointerCapture(e.pointerId); } catch(err) {}

      const onMove = (ev) => {
        const dy = ev.clientY - startY;
        row.style.transform = `translateY(${dy}px)`;
        const newPos = Math.max(0, Math.min(rows.length - 1, Math.round(dragIdx + dy / rowH)));
        if (newPos !== curPos) {
          rows.forEach((r) => {
            if (r === row) return;
            const idx = parseInt(r.dataset.idx, 10);
            let shift = 0;
            if (newPos > curPos) { if (idx > curPos && idx <= newPos) shift = -1; }
            else { if (idx >= newPos && idx < curPos) shift = 1; }
            r.style.transition = 'transform 0.15s';
            r.style.transform = shift ? `translateY(${shift * rowH}px)` : '';
          });
          curPos = newPos;
        }
      };
      const onUp = (upEvent) => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onUp);
        try { handle.releasePointerCapture(e.pointerId); } catch(err) {}
        row.style.transition = '';
        row.style.transform = '';
        row.style.zIndex = '';
        row.style.boxShadow = '';
        row.style.position = '';
        row.style.background = '';
        rows.forEach(r => { if (r !== row) { r.style.transform = ''; r.style.transition = ''; } });
        if (curPos !== dragIdx && (!upEvent || upEvent.type !== 'pointercancel')) {
          const moved = savedPlaces.splice(dragIdx, 1)[0];
          savedPlaces.splice(curPos, 0, moved);
          saveSettingsLocal(); pushSettingsRemote();
          haptic(8);
        }
        renderPlacesList(); updateKnownPlaces(); renderSavedPlacesChips();
      };
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onUp);
    });
  });
}

function openAddPlaceForm() {
  _editingPlaceIdx = -1;
  document.getElementById('place-form-name').value = '';
  document.getElementById('place-form-addr').value = '';
  const homeEl = document.getElementById('place-form-home'); if (homeEl) homeEl.checked = false;
  document.getElementById('place-form').style.display = 'block';
  setTimeout(() => document.getElementById('place-form-name').focus(), 100);
}

function openEditPlaceForm(i) {
  _editingPlaceIdx = i;
  document.getElementById('place-form-name').value = savedPlaces[i].name;
  document.getElementById('place-form-addr').value = savedPlaces[i].address;
  const homeEl = document.getElementById('place-form-home'); if (homeEl) homeEl.checked = !!savedPlaces[i].home;
  document.getElementById('place-form').style.display = 'block';
  setTimeout(() => document.getElementById('place-form-name').focus(), 100);
}

function closePlaceForm() {
  _editingPlaceIdx = -1;
  document.getElementById('place-form').style.display = 'none';
  document.getElementById('place-form-name').value = '';
  document.getElementById('place-form-addr').value = '';
  const homeEl = document.getElementById('place-form-home'); if (homeEl) homeEl.checked = false;
  const btn = document.querySelector('#place-form .btn-primary');
  if (btn) { btn.textContent = '✓ Enregistrer'; btn.disabled = false; }
}

async function savePlace() {
  const name = document.getElementById('place-form-name').value.trim();
  const address = document.getElementById('place-form-addr').value.trim();
  // ?? plutôt qu'un simple || : si la checkbox est absente du DOM (HTML pas encore
  // synchronisé avec ce app.js après déploiement), on garde l'état "domicile" existant
  // du lieu édité au lieu de l'effacer silencieusement.
  const homeElSave = document.getElementById('place-form-home');
  const isHome = homeElSave ? homeElSave.checked : (_editingPlaceIdx >= 0 ? !!savedPlaces[_editingPlaceIdx].home : false);
  if (!name || !address) { showToast("Remplis le nom et l'adresse.", 'error'); return; }
  // Un seul lieu "domicile" à la fois : on désélectionne les autres avant d'enregistrer celui-ci.
  if (isHome) savedPlaces.forEach(p => { delete p.home; });
  const btn = document.querySelector('#place-form .btn-primary');
  if (btn) { btn.textContent = '⏳ Géocodage…'; btn.disabled = true; }
  // Geocode address to store coords (with timeout)
  // Plus de "Lyon" forcé ici (fix du 10/09/2026 sur geocodePlace()/geocodeAddress(), oublié
  // sur ce point d'entrée-ci — cassait l'enregistrement d'un lieu hors de Lyon, ex. en
  // voyage). geocodeAddress() applique déjà un biais géographique doux (region/bounds).
  let result = null;
  try {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('Timeout')), 8000));
    result = await Promise.race([geocodeAddress(address), timeout]);
  } catch(e) {
    if (btn) { btn.textContent = '✓ Enregistrer'; btn.disabled = false; }
    if (await showConfirm('Géocodage échoué. Enregistrer sans coordonnées GPS ?')) {
      const place = { name, address, coords: null, resolvedLabel: null, home: isHome };
      if (_editingPlaceIdx >= 0) { savedPlaces[_editingPlaceIdx] = place; } else { savedPlaces.push(place); }
      saveSettingsLocal(); pushSettingsRemote(); closePlaceForm(); renderPlacesList(); updateKnownPlaces();
    }
    return;
  }
  const place = { name, address, coords: result?.coords || null, resolvedLabel: result?.label || null, home: isHome };
  // Show resolved address for confirmation
  if (result) {
    const confirmed = await showConfirm(result.approx
      ? `⚠️ Numéro introuvable, position approximative (milieu de la rue) :\n${result.label}\n\nLes distances d'itinéraire peuvent être fausses. Précise l'adresse (code postal, ville) ou confirme quand même.`
      : `Lieu trouvé :\n${result.label}\n\nConfirmer ?`);
    if (!confirmed) {
      if (btn) { btn.textContent = '✓ Enregistrer'; btn.disabled = false; }
      return;
    }
  }
  if (_editingPlaceIdx >= 0) {
    savedPlaces[_editingPlaceIdx] = place;
  } else {
    savedPlaces.push(place);
  }
  saveSettingsLocal(); pushSettingsRemote();
  closePlaceForm();
  renderPlacesList();
  updateKnownPlaces();
}

async function deletePlace(i) {
  if (!(await showConfirm('Supprimer ce lieu ?', {danger:true}))) return;
  savedPlaces.splice(i, 1);
  markEmptied('saved_places', savedPlaces);
  saveSettingsLocal(); pushSettingsRemote();
  renderPlacesList();
  updateKnownPlaces();
}

function updateKnownPlaces() {
  savedPlaces.forEach(p => { KNOWN_PLACES[p.name.toLowerCase()] = p.address; });
  // Refresh datalist for walk step autocomplete
  const dl = document.getElementById('saved-places-list');
  if (dl) {
    dl.innerHTML = savedPlaces.map(p => `<option value="${escHtml(p.name)}">${escHtml(p.address)}</option>`).join('');
  }
}

// Save a single place from AI result or route form
async function saveQuickPlace(name, address) {
  // Geocode address to get coords — plus de "Lyon" forcé (même correctif que savePlace(),
  // audit du 11/09/2026 : ce point d'entrée avait le même biais dur oublié le 10/09).
  const result = await geocodeAddress(address).catch(() => null);
  const place = { name, address, coords: result?.coords || null, resolvedLabel: result?.label || null };
  const existing = savedPlaces.findIndex(p => p.name.toLowerCase() === name.toLowerCase());
  if (existing >= 0) {
    savedPlaces[existing] = { ...savedPlaces[existing], ...place };
  } else {
    savedPlaces.push(place);
  }
  saveSettingsLocal(); pushSettingsRemote();
  updateKnownPlaces();
}

function openRecipesModal() {
  renderRecipesPage();
  document.getElementById('modal-recipes').classList.add('open');
  document.body.classList.add('modal-open');
}
function closeRecipesModal() {
  document.getElementById('modal-recipes').classList.remove('open');
  document.body.classList.remove('modal-open');
}
function resetModalForm() {
editingId = null; _editingNote = null;
document.getElementById('submit-btn').textContent = 'Ajouter';
document.getElementById('in-desc').value = '';
document.getElementById('in-kcal').value = '';
document.getElementById('in-p').value = '0';
document.getElementById('in-g').value = '0';
document.getElementById('in-l').value = '0';
document.getElementById('search-results').style.display = 'none';
document.getElementById('search-results').innerHTML = '';
document.getElementById('speed-row').style.display = 'none';
document.getElementById('in-speed').value = String(WALK_DEFAULT_SPEED);
document.getElementById('in-distance').value = '—';
document.getElementById('walk-advanced').style.display = 'none';
document.getElementById('sport-favs-section').style.display = 'none';
resetWalkRouteForm();
currentWalkMode = 'simple';
currentRouteData = null;
routeBaseDistance = 0;
routeBaseDuration = 0;
currentWalkFavName = '';
_updateWalkNotCalcHint();
document.getElementById('walk-custom-dur-box').style.display = 'none';
document.getElementById('walk-route-result').style.display = 'none';
document.getElementById('save-route-btn').style.display = 'none';
document.getElementById('bike-mode-tabs').style.display = 'none';
document.getElementById('bike-machine-row').style.display = 'none';
document.getElementById('bike-machine-note').style.display = 'none';
document.getElementById('bike-live-box').style.display = 'none';
document.getElementById('bike-advanced').style.display = 'none';
document.getElementById('in-kcal-box').style.display = '';
document.getElementById('in-qty').placeholder = '';
currentBikeMode = 'speed';
bikeMachineKcalPerHour = 0;
}
function openModal(cat) {
currentCat = cat;
const isSport = cat === 'Sport', isDrink = cat === 'Boissons';
const pr2 = document.getElementById('drink-portions-row'); if (pr2 && !isDrink) pr2.style.display = 'none';
document.getElementById('macro-fields').style.display = (isSport || isDrink) ? 'none' : 'grid';
// Sport (marche/vélo) peut afficher un formulaire plus long que la hauteur visible
// (itinéraire multi-étapes, favoris...) — le footer collant recouvrirait alors des
// champs pas encore scrollés. Voir commentaire CSS de .static-footer.
document.querySelector('#modal-add .modal-sheet').classList.toggle('static-footer', isSport);
resetModalForm();
_setAddLayout(true);
const _modalTitleEl = document.getElementById('modal-title');
if (isSport) _modalTitleEl.innerHTML = '<i data-lucide="activity" class="lc-icon-sm"></i> Activité physique';
else _modalTitleEl.textContent = '+ ' + cat;
_currentDrinkUnit = 'ml';
document.getElementById('label-qty').textContent = isSport ? 'Durée (min)' : (isDrink ? 'Quantité (ml)' : 'Quantité (g)');
document.getElementById('label-kcal').textContent = isSport ? 'Kcal / heure' : 'Kcal / 100';
document.getElementById('in-qty').value = isSport ? '30' : '100';
document.getElementById('macro-fields').style.display = (isSport || isDrink) ? 'none' : 'grid';
document.getElementById('saved-meal-link').style.display = isSport ? 'none' : 'inline-block';
document.getElementById('fav-link-btn').style.display = isSport ? 'none' : 'inline-block';
document.getElementById('scanner-btn').style.display = isSport ? 'none' : 'inline-block';
document.getElementById('ai-btn').style.display = 'inline-block';
document.getElementById('in-desc').placeholder = isSport ? 'Rechercher une activité...' : 'Rechercher un aliment...';
document.getElementById('calc-sub').textContent = isSport ? 'pour 30 min' : (isDrink ? 'pour 100ml' : 'pour 100g');
if (isSport) showAllSports();
else if (isDrink) { _drinkListOpen = false; showDrinkSuggestions(); }
else showCustomFoodsSuggestions();
recalc();
_savedScrollY = window.scrollY;
document.getElementById('in-entry-date').value = journalDateStr();
document.getElementById('in-entry-date').style.color = 'var(--muted)';
document.getElementById('modal-add').classList.add('open');
document.body.classList.add('modal-open');
const _fab = document.getElementById('fab-btn'); if (_fab) _fab.style.display = 'none';
// Pas d'autofocus — évite l'ouverture automatique du clavier sur mobile
}
function closeModal() {
  if (typeof bikeLive !== 'undefined' && bikeLive.dev) bikeLiveEnd('manual'); // libère la connexion Bluetooth (une seule à la fois)
  blurActiveAddressInput();
  document.getElementById('modal-add').classList.remove('open');
  document.body.classList.remove('modal-open');
  const _fab = document.getElementById('fab-btn'); if (_fab) _fab.style.display = '';
  document.querySelector('#modal-add .modal-sheet')?.classList.remove('edit-fit');
  editingId = null; _currentFoodUnit = null; _currentDrinkUnit = 'ml'; _drinkPortionQty = null; const pr = document.getElementById('drink-portions-row'); if (pr) pr.style.display = 'none'; }
function onSearchInput() {
clearTimeout(searchDebounceTimer);
const v = document.getElementById('in-desc').value.trim();
if (!v) { _addBackToPicking(); if (currentCat === 'Sport') showAllSports(); else if (currentCat === 'Boissons') showDrinkSuggestions(); else showCustomFoodsSuggestions(); return; }
searchDebounceTimer = setTimeout(() => { startSearch(); }, 600);
}
function showCustomFoodsSuggestions() {
const div = document.getElementById('search-results');
div.style.display = 'none';
loadFrequentFoods(currentCat);
}
// ── Aliments fréquents (audit ajout 07/12/2026) ─────────────────────────────
// 70 % des ajouts sont des aliments déjà saisis : à l'ouverture (recherche vide), on propose les
// plus fréquents de ce repas sur 60 jours (repli : tous repas hors boissons). Le modèle de chaque
// ligne est la DERNIÈRE entrée de cet aliment : [+] la recopie telle quelle (même qté/unité, donc
// cuillères et portions comprises), un tap sur la ligne remplit le formulaire pour ajuster.
let _freqCache = {}, _freqToken = 0;
function _freqLabel(desc) {
  let s = String(desc).split('||')[0];
  s = s.split(' · ')[0];                 // boissons : « Bière · 1 pinte (50cl) »
  return s.replace(/\s*\([^)]*\)\s*$/, '').trim();
}
function _freqMeta(desc) {
  const m = String(desc).split('||')[0].match(/\(([^)]*)\)\s*$/);
  return m ? m[1] : '';
}
async function loadFrequentFoods(cat) {
  if (!cat || cat === 'Sport') return;
  const token = ++_freqToken;
  if (_freqCache[cat]) renderFrequentFoods(cat);
  try {
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return;
    const since = dateToStr(new Date(Date.now() - 60 * 864e5));
    const cols = 'id,desc,category,val,prot,gluc,lip,qty,kcal_100,date';
    const q = (onlyCat) => {
      let r = sb.from('entries').select(cols).eq('user_id', user.id).eq('type', 'food').gte('date', since);
      r = onlyCat ? r.eq('category', cat) : r.neq('category', 'Boissons');
      return r.order('date', { ascending: false }).order('id', { ascending: false }).limit(600);
    };
    const build = (rows) => {
      const map = new Map();
      for (const e of rows || []) {
        if (!e.desc || e.desc.startsWith('📚') || e.desc.includes('||')) continue;
        const label = _freqLabel(e.desc);
        if (!label) continue;
        const key = normalize(label);
        const g = map.get(key);
        if (g) g.n++; else map.set(key, { label, n: 1, tpl: e }); // 1re vue = la plus récente
      }
      return [...map.values()].sort((a, b) => b.n - a.n || (b.tpl.date > a.tpl.date ? 1 : -1));
    };
    let list = build((await q(true)).data);
    if (list.length < 4 && cat !== 'Boissons') {
      const seen = new Set(list.map(x => normalize(x.label)));
      list = list.concat(build((await q(false)).data).filter(x => !seen.has(normalize(x.label))));
    }
    if (token !== _freqToken) return;
    _freqCache[cat] = list.slice(0, 8);
    renderFrequentFoods(cat);
  } catch (e) { console.warn('loadFrequentFoods:', e); }
}
function renderFrequentFoods(cat) {
  // Ne rien écraser si l'utilisateur a commencé à chercher, choisi un aliment ou changé de repas
  // (pas de test « modale ouverte » : openModal() appelle ceci avant d'ajouter la classe open,
  // et le cache doit s'afficher sans attendre la requête)
  if (currentCat !== cat || editingId) return;
  if (document.getElementById('in-desc').value.trim()) return;
  const list = _freqCache[cat] || [];
  const div = document.getElementById('search-results');
  const old = div.querySelector('.freq-block'); if (old) old.remove();
  if (!list.length) return;
  const rows = list.map((f, i) => `<div class="result-item freq-item" onclick="event.stopPropagation();pickFrequentFood(${i})">
<div class="freq-info"><div class="result-name">${escHtml(f.label)}</div>
<div class="result-kcal">${escHtml(_freqMeta(f.tpl.desc))} · ${f.tpl.val} kcal</div></div>
<button class="freq-add" title="Ajouter ${escHtml(f.label)}" aria-label="Ajouter ${escHtml(f.label)}" onclick="event.stopPropagation();quickAddFrequent(${i},this)"><i data-lucide="plus" class="lc-icon"></i></button>
</div>`).join('');
  const block = `<div class="freq-block"><div class="freq-title">Fréquents · ${escHtml(cat)}</div>${rows}</div>`;
  if (cat === 'Boissons') div.insertAdjacentHTML('afterbegin', block);
  else div.innerHTML = block;
  div.style.display = 'block';
}
async function quickAddFrequent(i, btn) {
  const f = (_freqCache[currentCat] || [])[i];
  if (!f || btn.disabled) return;
  btn.disabled = true;
  try {
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return;
    const t = f.tpl;
    // Entrée modèle ancienne : qty/kcal_100 vides -> relus dans « Nom (15g) », comme pickFrequentFood()
    // (test Pixel 8 du 07/12 : « Ail (15g) » ajouté avec qty null).
    const pd = parseDesc(String(t.desc).split('||')[0]);
    const lastQ = t.qty != null ? t.qty : (pd.unit === 'g' || pd.unit === 'ml' ? pd.qty : null);
    const k100 = t.kcal_100 != null ? t.kcal_100 : (lastQ ? Math.round(t.val * 100 / lastQ) : null);
    const payload = { user_id: user.id, type: 'food', category: currentCat, desc: t.desc, val: t.val,
      prot: t.prot, gluc: t.gluc, lip: t.lip, qty: lastQ, kcal_100: k100,
      date: document.getElementById('in-entry-date').value || journalDateStr() };
    const { data, error } = await sb.from('entries').insert([payload]).select('id').single();
    if (error) { showToast('Erreur : ' + error.message, 'error'); return; }
    haptic(10);
    if (payload.date !== journalDateStr()) {
      journalDate = strToDate(payload.date);
      localStorage.setItem('bt_journal_date', payload.date);
      updateJournalDateUI();
    }
    loadData();
    if (currentPage === 'bilan') loadBilan();
    showAddedUndoToast(f.label, data.id);
  } finally { btn.disabled = false; }
}
function pickFrequentFood(i) {
  const f = (_freqCache[currentCat] || [])[i];
  if (!f) return;
  const t = f.tpl, name = f.label, n = normalize(name);
  // Colonne qty vide sur les entrées anciennes → la relire dans « Nom (50g) » (test live 07/12)
  const pd = parseDesc(String(t.desc).split('||')[0]);
  const lastQ = t.qty || (pd.unit === 'g' || pd.unit === 'ml' ? pd.qty : null);
  const cf = customFoods.find(x => normalize(x.name) === n);
  const drink = DRINK_DB.find(a => normalize(a.name) === n);
  if (cf) fillFoodWithUnit(cf);
  else if (drink) fillDrink(drink.name, drink.k, drink.pr, drink.gl, drink.lp, drink.defaultQty, drink.kind);
  else {
    const q = lastQ || 100, r = 100 / q;
    fillFood(name, t.kcal_100 != null ? t.kcal_100 : Math.round(t.val * r), round1(t.prot * r), round1(t.gluc * r), round1(t.lip * r));
  }
  // Reprendre la dernière quantité saisie (sauf boissons en portions, gérées par leur propre ligne)
  // Unité perso (cuillères, portions) : qty est stockée dans cette unité, le « (…) » du libellé ne se relit pas
  const q2 = _currentFoodUnit ? t.qty : lastQ;
  if (q2 && !_drinkPortionQty) { document.getElementById('in-qty').value = q2; recalc(); }
}
function _pickCustomFood(el) {
  fillFoodWithUnit({
    name: el.dataset.name,
    kcal_100: parseFloat(el.dataset.k),
    prot_100: parseFloat(el.dataset.pr),
    gluc_100: parseFloat(el.dataset.gl),
    lip_100: parseFloat(el.dataset.lp),
    unit_label: el.dataset.unit,
    unit_g: parseFloat(el.dataset.unitg),
    default_qty: parseFloat(el.dataset.dq)
  });
}
function buildCustomItem(f, isRecipe) {
const isFav = favoriteIds.includes(f.id);
let fn;
const unitBadge = (f.unit_label && f.unit_label !== 'g') ? ` · ${f.default_qty} ${unitLabelFull(f.unit_label)}` : '';
if (isRecipe) {
  return `<div class="result-item" onclick="event.stopPropagation();fillRecipeIngredient('${esc(f.name)}',${f.kcal_100},${f.prot_100},${f.gluc_100},${f.lip_100},${f.default_qty||100})">
<div><span class="result-tag custom">Perso</span>${isFav ? '<span class="result-tag fav">⭐</span>' : ''}</div>
<div class="result-name">${escHtml(f.name)}</div>
<div class="result-kcal">${f.kcal_100} kcal/100g${unitBadge}</div>
</div>`;
} else {
  const dataAttrs = `data-name="${escHtml(f.name)}" data-k="${f.kcal_100}" data-pr="${f.prot_100}" data-gl="${f.gluc_100}" data-lp="${f.lip_100}" data-unit="${f.unit_label||'g'}" data-unitg="${f.unit_g||1}" data-dq="${f.default_qty||100}"`;
  return `<div class="result-item" ${dataAttrs} onclick="event.stopPropagation();_pickCustomFood(this)">
<div><span class="result-tag custom">Perso</span>${isFav ? '<span class="result-tag fav">⭐</span>' : ''}</div>
<div class="result-name">${escHtml(f.name)}</div>
<div class="result-kcal">${f.kcal_100} kcal/100g${unitBadge}</div>
</div>`;
}
}
function showAllSports() {
  const div = document.getElementById('search-results');
  div.style.display = 'block';
  div.innerHTML = `
    <div style="padding:10px 8px 6px;">
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-bottom:4px;">
        <button onclick="selectBikeModeQuick()" style="padding:14px 6px;border-radius:14px;background:rgba(124,92,250,0.12);border:1px solid rgba(124,92,250,0.3);color:#a78bfa;font-size:13px;font-weight:700;cursor:pointer;touch-action:manipulation;display:inline-flex;align-items:center;justify-content:center;gap:5px;"><i data-lucide="bike" class="lc-icon-sm"></i>Vélo</button>
        <button onclick="selectWalkRouteQuick()" style="padding:14px 6px;border-radius:14px;background:rgba(52,211,153,0.12);border:1px solid rgba(52,211,153,0.3);color:#34d399;font-size:13px;font-weight:700;cursor:pointer;touch-action:manipulation;">🚶 Itinéraire</button>
        <button onclick="selectWalkSimpleQuick()" style="padding:14px 6px;border-radius:14px;background:rgba(52,211,153,0.12);border:1px solid rgba(52,211,153,0.3);color:#34d399;font-size:13px;font-weight:700;cursor:pointer;touch-action:manipulation;">🚶 Simple</button>
      </div>
      <button onclick="openWalkAutoModal()" style="width:100%;margin-top:4px;padding:11px 6px;border-radius:14px;background:rgba(52,211,153,0.06);border:1px dashed rgba(52,211,153,0.35);color:#34d399;font-size:13px;font-weight:700;cursor:pointer;touch-action:manipulation;">🚶 Marche auto (téléphone)</button>
      <button onclick="openSportFavsModal()" style="width:100%;background:none;border:none;color:var(--muted);font-size:11px;padding:4px 0 2px;cursor:pointer;text-align:center;">⚙️ Gérer mes favoris</button>
    </div>`;
  renderSportFavsQuick();
}

function selectBikeModeQuick() {
  selectBikeMode();
  document.getElementById('search-results').style.display = 'none';
  document.getElementById('search-results').innerHTML = '';
}
function selectWalkRouteQuick() {
  selectWalkMode();
  setWalkMode('route');
  document.getElementById('search-results').style.display = 'none';
  document.getElementById('search-results').innerHTML = '';
}
function selectWalkSimpleQuick() {
  selectWalkMode();
  setWalkMode('simple');
  document.getElementById('search-results').style.display = 'none';
  document.getElementById('search-results').innerHTML = '';
}
function backToSportPicker() {
  document.getElementById('walk-advanced').style.display = 'none';
  document.getElementById('bike-advanced').style.display = 'none';
  document.getElementById('bike-mode-tabs').style.display = 'none';
  showAllSports();
}
let _sportFavsOpen = false;
function toggleSportFavs() { _sportFavsOpen = !_sportFavsOpen; renderSportFavsQuick(); }
function renderSportFavsQuick() {
const section = document.getElementById('sport-favs-section');
const hasWalk = walkFavorites.length > 0, hasBike = bikeFavorites.length > 0;
if (!hasWalk && !hasBike) { section.style.display = 'none'; return; }
section.style.display = 'block';
document.getElementById('walk-favs-quick-list').innerHTML = hasWalk ? `<div class="sport-fav-section"><div class="sport-fav-title">🚶 Trajets marche favoris</div>${walkFavorites.map((f, i) => `<div class="sport-fav-item" onclick="loadWalkFavQuick(${i})"><div><div class="sport-fav-name"><i data-lucide="star" class="lc-icon-sm"></i> ${escHtml(f.name)}</div><div class="sport-fav-meta">${f.distance} km · ~${f.duration} min · ~${walkFavKcal(f)} kcal</div></div></div>`).join('')}</div>` : '';
document.getElementById('bike-favs-quick-list').innerHTML = hasBike ? `<div class="sport-fav-section"><div class="sport-fav-title"><i data-lucide="bike" class="lc-icon-sm"></i> Sorties vélo favorites</div>${bikeFavorites.map((f, i) => `<div class="sport-fav-item" onclick="loadBikeFavQuick(${i})"><div><div class="sport-fav-name"><i data-lucide="star" class="lc-icon-sm"></i> ${escHtml(f.name)}</div><div class="sport-fav-meta">${f.speed} km/h · ${f.duration} min · ~${f.kcal} kcal</div></div></div>`).join('')}</div>` : '';
}
function loadWalkFavQuick(i) {
sportFavDateDate = new Date(journalDate);
updateSportFavDateUI();
openSportFavDateModal(i, 'walk');
}
function loadBikeFavQuick(i) {
sportFavDateDate = new Date(journalDate);
updateSportFavDateUI();
openSportFavDateModal(i, 'bike');
}
function showDrinkSuggestions() {
const div = document.getElementById('search-results');
div.style.display = 'block';
const quickBtns = `<div style="display:flex;gap:6px;padding:8px 4px;border-bottom:1px solid var(--border);flex-wrap:wrap;">
  <div class="result-item" onclick="openAIModal()" style="flex:1;min-width:120px;background:rgba(124,92,250,0.08);">
    <div class="result-name" style="color:#a78bfa;display:flex;align-items:center;gap:6px;"><i data-lucide="bot" class="lc-icon-sm"></i> Assistant IA</div>
  </div>
  <div class="result-item" onclick="openRecipePickerToAdd()" style="flex:1;min-width:120px;background:rgba(124,111,255,0.08);">
    <div class="result-name" style="color:var(--accent);display:flex;align-items:center;gap:6px;"><i data-lucide="book-open" class="lc-icon-sm"></i> Recettes</div>
  </div>
  <div class="result-item" onclick="openAlimentsFromAdd()" style="flex:1;min-width:120px;background:rgba(255,193,7,0.08);">
    <div class="result-name" style="color:#fbbf24;display:flex;align-items:center;gap:6px;"><i data-lucide="star" class="lc-icon-sm"></i> Aliments</div>
  </div>
</div>`;
// Liste repliée par défaut : l'afficher d'office (260 px, sans bouton de fermeture) repoussait
// le reste du formulaire sous la ligne de flottaison sur PC.
const listHtml = _drinkListOpen ? DRINK_DB.map(a => `<div class="result-item" onclick="event.stopPropagation();fillDrink('${esc(a.name)}',${a.k},${a.pr},${a.gl},${a.lp},${a.defaultQty},'${a.kind}')">
<div><span class="result-tag">Base locale</span></div>
<div class="result-name">${escHtml(a.name)}</div>
<div class="result-kcal">${a.k} kcal/100ml</div>
</div>`).join('') : '';
div.innerHTML = quickBtns + `<div class="result-item" onclick="event.stopPropagation();toggleDrinkList()"><div class="result-name" style="color:var(--muted);">${_drinkListOpen ? '▾ Masquer' : '▸ Afficher'} les boissons courantes (${DRINK_DB.length})</div></div>` + listHtml;
if (_freqCache['Boissons']) renderFrequentFoods('Boissons'); // garder les fréquents après repli/dépli de la liste
if (!_drinkToggling) loadFrequentFoods('Boissons');
}
let _drinkToggling = false;
let _drinkListOpen = false;
function toggleDrinkList() { _drinkListOpen = !_drinkListOpen; _drinkToggling = true; showDrinkSuggestions(); _drinkToggling = false; }
function startSearch() {
const v = document.getElementById('in-desc').value.trim();
if (!v) { if (currentCat === 'Sport') showAllSports(); else if (currentCat === 'Boissons') showDrinkSuggestions(); else showCustomFoodsSuggestions(); return; }
if (currentCat === 'Sport') searchSport(v); else searchFood(v, 'main');
}
function searchSport(v) {
const q = v.toLowerCase(), div = document.getElementById('search-results');
div.style.display = 'block';
const items = [{ name: 'Marche', fn: 'selectWalkMode()', sub: 'Calcul précis' }, { name: 'Vélo', fn: 'selectBikeMode()', sub: 'Calcul avec profil' }].filter(s => s.name.toLowerCase().includes(q));
div.innerHTML = items.map(s => `<div class="result-item" onclick="${s.fn}"><div class="result-name">${escHtml(s.name)}</div><div class="result-kcal burn">${escHtml(s.sub)}</div></div>`).join('') || `<div class="result-item"><div class="result-name" style="color:var(--muted)">Saisie libre possible</div></div>`;
}
// Track current search query to avoid stale results
let _searchToken = 0;
let _searchAbortCtrl = null;
async function searchFood(v, target = 'main') {
const isR = target === 'recipe', div = isR ? document.getElementById('re-search-results') : document.getElementById('search-results');
div.style.display = 'block';
const token = ++_searchToken;
const lv = normalize(v);
// ── Résultats locaux immédiats ───────────────────────────────────────────────
const cH = customFoods.filter(f => matchWords(f.name, lv)).map(f => buildCustomItem(f, isR)).join('');
const lH = DRINK_DB.filter(a => matchWords(a.name, lv)).map(a => `<div class="result-item" onclick="event.stopPropagation();(${isR ? `()=>fillRecipeIngredient('${esc(a.name)}',${a.k},${a.pr},${a.gl},${a.lp})` : `()=>fillDrink('${esc(a.name)}',${a.k},${a.pr},${a.gl},${a.lp},${a.defaultQty},'${a.kind}')`})()">
<div><span class="result-tag">Base locale</span></div>
<div class="result-name">${escHtml(a.name)}</div>
<div class="result-kcal">${a.k} kcal/100ml</div>
</div>`).join('');
// La base locale a été importée dans « Ma base » : sans ce filtre, chaque aliment apparaissait
// deux fois (Perso + Brut, mêmes kcal) — audit ajout 07/12/2026.
const _customNames = new Set(customFoods.map(f => normalize(f.name)));
const localMatches = LOCAL_FOOD_DB.filter(a => matchWords(a.name, lv) && !_customNames.has(normalize(a.name)));
window._localDB = localMatches;
const localH = localMatches.map((a, idx) => {
const clickFn = isR ? `_pickLocalFood(${idx},true)` : `_pickLocalFood(${idx},false)`;
return `<div class="result-item" onclick="event.stopPropagation();${clickFn}">
<div><span class="result-tag" style="background:rgba(52,211,153,0.15);color:#34d399;">🥦 Brut</span></div>
<div class="result-name">${escHtml(a.name)}</div>
<div class="result-kcal">${a.k} kcal/100g</div>
</div>`;
}).join('');
const cb = !isR ? `<button class="create-food-btn" onclick="openCustomFoodModal('${esc(v)}')">+ Créer "${escHtml(v)}"</button>` : '';
const localCombined = cH + localH + lH;
// Afficher immédiatement les résultats locaux + indicateur Ciqual
const netLoader = `<div class="result-item" id="net-loader-${token}" style="opacity:0.5;"><div class="result-name" style="color:var(--muted);font-size:11px;">🔍 Recherche Ciqual…</div></div>`;
div.innerHTML = localCombined ? (localCombined + netLoader + cb) : (netLoader + cb);
// ── Recherche Ciqual via Supabase ────────────────────────────────────────────
if (token !== _searchToken) return;
try {
  // Récupérer les aliments cachés par l'utilisateur
  const { data: { user } } = await sb.auth.getUser();
  let hiddenIds = new Set();
  if (user) {
    const { data: hidden } = await sb.from('ciqual_hidden').select('ciqual_id').eq('user_id', user.id);
    if (hidden) hidden.forEach(h => hiddenIds.add(h.ciqual_id));
  }
  // Recherche Ciqual — chaque mot doit être présent (AND)
  const q = v.replace(/[%_]/g, '').trim();
  const words = q.split(/\s+/).filter(w => w.length > 1);
  let ciqualQuery = sb.from('ciqual_foods')
    .select('id, name, kcal_100, prot_100, gluc_100, lip_100, is_average');
  // Apply each word as an ilike filter (AND logic)
  for (const word of words) {
    ciqualQuery = ciqualQuery.ilike('name', `%${word}%`);
  }
  const { data: ciqualResults } = await ciqualQuery
    .order('is_average', { ascending: false })
    .order('name')
    .limit(30);
  if (token !== _searchToken) return;
  const localNames = new Set([
    ...customFoods.map(f => normalize(f.name)),
    ...localMatches.map(a => normalize(a.name))
  ]);
  const ciqH = (ciqualResults || [])
    .filter(f => !hiddenIds.has(f.id) && !localNames.has(normalize(f.name)))
    .map(f => {
      const n = f.name, k = Math.round(f.kcal_100), pr = f.prot_100 || 0, gl = f.gluc_100 || 0, lp = f.lip_100 || 0;
      const fillFn = isR ? `fillRecipeIngredient('${esc(n)}',${k},${pr},${gl},${lp})` : `fillFood('${esc(n)}',${k},${pr},${gl},${lp})`;
      const badge = f.is_average
        ? `<span class="result-tag" style="background:rgba(59,130,246,0.15);color:#60a5fa;">Ciqual ★</span>`
        : `<span class="result-tag" style="background:rgba(59,130,246,0.08);color:#93c5fd;">Ciqual</span>`;
      const hideBtn = !isR ? `<button onclick="event.stopPropagation();hideCiqualFood(${f.id},this)" title="Masquer" style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);color:#f87171;border-radius:8px;padding:6px 10px;font-size:13px;cursor:pointer;flex-shrink:0;min-height:44px;min-width:44px;display:inline-flex;align-items:center;justify-content:center;"><i data-lucide="trash-2" class="lc-icon-sm"></i></button>` : '';
      const saveBtn = !isR ? `<button onclick="event.stopPropagation();saveOPFToBase('${esc(n)}',${k},${pr},${gl},${lp},this)" title="Ajouter à ma base" style="background:rgba(52,211,153,0.12);border:1px solid rgba(52,211,153,0.3);color:#34d399;border-radius:8px;padding:6px 10px;font-size:13px;cursor:pointer;flex-shrink:0;min-height:44px;min-width:44px;">📦</button>` : '';
      return `<div class="result-item" style="display:flex;align-items:center;gap:6px;padding-right:6px;">
<div style="flex:1;cursor:pointer;min-width:0;" onclick="event.stopPropagation();${fillFn}">
<div>${badge}</div>
<div class="result-name">${escHtml(n)}</div>
<div class="result-kcal">${k} kcal/100g</div>
</div>${saveBtn}${hideBtn}</div>`;
    }).join('');
  const loader = document.getElementById(`net-loader-${token}`);
  if (loader) {
    if (ciqH) loader.outerHTML = ciqH;
    else loader.remove();
  }
  if (!localCombined && !ciqH) {
    div.innerHTML = `<div class="result-item"><div class="result-name" style="color:var(--muted)">Aucun résultat</div></div>${cb}`;
  }
  // ── Recherche OFF via Edge Function ─────────────────────────────────────────
  const currentDiv = isR ? document.getElementById('re-search-results') : document.getElementById('search-results');
  if (currentDiv && token === _searchToken) {
    const offLoaderId = `off-loader-${token}`;
    currentDiv.insertAdjacentHTML('beforeend', `<div class="result-item" id="${offLoaderId}" style="opacity:0.5;"><div class="result-name" style="color:var(--muted);font-size:11px;">🌐 Open Food Facts…</div></div>`);
    try {
      const { data: offData, error: offErr } = await (async () => {
        const r = await fetch('https://zlbwoxsmmdytoucgyhmc.supabase.co/functions/v1/hyper-action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ q: v })
        });
        if (!r.ok) return { data: null, error: true };
        return { data: await r.json(), error: null };
      })();
      if (token !== _searchToken) return;
      const offLoaderEl = document.getElementById(offLoaderId);
      if (!offErr && offData?.products?.length) {
        const usedNames = new Set([
          ...customFoods.map(f => normalize(f.name)),
          ...(ciqualResults || []).map(f => normalize(f.name)),
          ...localMatches.map(a => normalize(a.name))
        ]);
        const offH = offData.products.map(p => {
          const n = (p.product_name_fr || p.product_name || '').trim();
          if (!n || usedNames.has(normalize(n))) return '';
          const k = Math.round(p.nutriments?.['energy-kcal_100g'] || (p.nutriments?.['energy-kj_100g'] / 4.184) || 0);
          if (k <= 0) return '';
          const pr = p.nutriments?.proteins_100g || 0, gl = p.nutriments?.carbohydrates_100g || 0, lp = p.nutriments?.fat_100g || 0;
          const fillFn = isR ? `fillRecipeIngredient('${esc(n)}',${k},${pr},${gl},${lp})` : `fillFood('${esc(n)}',${k},${pr},${gl},${lp})`;
          const saveBtn = !isR ? `<button onclick="event.stopPropagation();saveOPFToBase('${esc(n)}',${k},${pr},${gl},${lp},this)" title="Ajouter à ma base" style="background:rgba(52,211,153,0.12);border:1px solid rgba(52,211,153,0.3);color:#34d399;border-radius:8px;padding:6px 10px;font-size:13px;cursor:pointer;flex-shrink:0;min-height:44px;min-width:44px;">📦</button>` : '';
          return `<div class="result-item" style="display:flex;align-items:center;gap:6px;padding-right:6px;">
<div style="flex:1;cursor:pointer;min-width:0;" onclick="event.stopPropagation();${fillFn}">
<div><span class="result-tag" style="background:rgba(251,146,60,0.15);color:#fb923c;">OFF</span></div>
<div class="result-name">${escHtml(n)}</div>
<div class="result-kcal">${k} kcal/100g</div>
</div>${saveBtn}</div>`;
        }).filter(Boolean).join('');
        if (offLoaderEl) { if (offH) offLoaderEl.outerHTML = offH; else offLoaderEl.remove(); }
      } else { if (offLoaderEl) offLoaderEl.remove(); }
    } catch(eOff) {
      const offLoaderEl = document.getElementById(offLoaderId);
      if (offLoaderEl) offLoaderEl.remove();
    }
  }
} catch(e) {
  const loader = document.getElementById(`net-loader-${token}`);
  if (loader) loader.remove();
  if (!localCombined) div.innerHTML = `<div class="result-item"><div class="result-name" style="color:var(--muted)">Aucun résultat</div></div>${cb}`;
}
}
function selectLocalFoodItem(idx, isRecipe) {
  _pickLocalFood(idx, isRecipe);
}
async function deleteCiqualFood(id, name, btn) {
  if (!(await showConfirm(`Supprimer définitivement "${name}" de la base Ciqual ?`, {danger:true}))) return;
  btn.textContent = '⏳'; btn.disabled = true;
  const { error } = await sb.from('ciqual_foods').delete().eq('id', id);
  if (error) { btn.innerHTML = '<i data-lucide="trash-2" class="lc-icon-sm"></i>'; btn.disabled = false; showToast('Erreur : ' + error.message, 'error'); return; }
  btn.closest('.food-item').remove();
}
async function hideCiqualFood(ciqualId, btn) {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  btn.textContent = '⏳';
  btn.disabled = true;
  await sb.from('ciqual_hidden').upsert({ user_id: user.id, ciqual_id: ciqualId });
  btn.closest('.result-item').remove();
}
async function saveOPFToBase(name, kcal_100, prot_100, gluc_100, lip_100, btn) {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  // Déclaration manquante depuis l'origine : le bouton 📦 levait une ReferenceError (audit ajout 07/12/2026)
  const existing = customFoods.find(f => normalize(f.name) === normalize(name));
  if (existing) {
    // Already in base → toggle remove
    if (!(await showConfirm(`Retirer "${name}" de la base ?`, {danger:true}))) return;
    btn.textContent = '⏳'; btn.disabled = true;
    await sb.from('favorites').delete().eq('food_id', existing.id).eq('user_id', user.id);
    await sb.from('custom_foods').delete().eq('id', existing.id).eq('user_id', user.id);
    favoriteIds = favoriteIds.filter(x => x !== existing.id);
    await loadCustomFoods();
    btn.textContent = '📦'; btn.style.color = '#34d399';
    btn.style.background = 'rgba(52,211,153,0.12)'; btn.style.borderColor = 'rgba(52,211,153,0.3)';
    btn.disabled = false;
    btn.title = 'Ajouter à ma base';
    return;
  }
  // Not in base → add
  btn.textContent = '⏳'; btn.disabled = true;
  const { data: inserted, error } = await sb.from('custom_foods').insert([{
    user_id: user.id, name,
    kcal_100: Math.round(kcal_100),
    prot_100: Math.round(prot_100 * 10) / 10,
    gluc_100: Math.round(gluc_100 * 10) / 10,
    lip_100: Math.round(lip_100 * 10) / 10,
    unit_label: 'g', unit_g: 1, default_qty: 100
  }]).select().single();
  if (error || !inserted) { btn.textContent = '📦'; btn.disabled = false; return; }
  await loadCustomFoods();
  btn.textContent = '✅'; btn.style.color = 'var(--green)'; btn.disabled = false;
  btn.title = 'Retirer de ma base';
  const toast = document.createElement('div');
  toast.textContent = `📦 "${name}" ajouté à la base`;
  toast.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:var(--surface);border:1px solid #34d399;color:#34d399;padding:10px 18px;border-radius:20px;font-size:12px;font-weight:700;z-index:999;box-shadow:0 4px 20px rgba(0,0,0,0.4);white-space:nowrap;';
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 2500);
}

function _pickLocalFood(idx, isRecipe) {
  const a = (window._localDB || [])[idx];
  if (!a) return;
  if (isRecipe) {
    fillRecipeIngredient(a.name, a.k, a.pr, a.gl, a.lp);
  } else if (a.defaultQty) {
    fillFoodWithUnit({ name: a.name, kcal_100: a.k, prot_100: a.pr, gluc_100: a.gl, lip_100: a.lp, unit_label: 'g', unit_g: 1, default_qty: a.defaultQty });
  } else {
    fillFood(a.name, a.k, a.pr, a.gl, a.lp);
  }
}
function fillFood(n, k, pr, gl, lp) {
document.getElementById('in-desc').value = n;
document.getElementById('in-kcal').value = k;
document.getElementById('in-p').value = pr;
document.getElementById('in-g').value = gl;
document.getElementById('in-l').value = lp;
document.getElementById('search-results').style.display = 'none';
recalc();
_addFormReady();
}

function fillFoodWithUnit(f) {
// f is a custom_foods object with optional unit_label, unit_g, default_qty
document.getElementById('in-desc').value = f.name;
document.getElementById('in-kcal').value = f.kcal_100;
document.getElementById('in-p').value = f.prot_100;
document.getElementById('in-g').value = f.gluc_100;
document.getElementById('in-l').value = f.lip_100;
document.getElementById('search-results').style.display = 'none';
const unit = f.unit_label || 'g';
const unitG = f.unit_g || 1;
const defQty = f.default_qty || 100;
const isMl = unit === 'ml' || unit === 'cl';
const isDrinkCat = currentCat === 'Boissons';
// Hide macros for drinks
document.getElementById('macro-fields').style.display = isDrinkCat ? 'none' : 'grid';
// Show portions row for drinks with ml/cl unit or drink category
const portionsRow = document.getElementById('drink-portions-row');
if (isDrinkCat) {
  const isClUnit = unit === 'cl';
  _currentDrinkUnit = isClUnit ? 'cl' : 'ml';
  _drinkPortionQty = defQty;
  document.getElementById('label-qty').textContent = isClUnit ? 'Total (cl)' : 'Total (ml)';
  document.getElementById('in-qty').value = defQty;
  document.getElementById('in-portions').value = 1;
  document.getElementById('in-portion-unit').value = defQty;
  document.getElementById('label-portion-unit').textContent = isClUnit ? 'Dose (cl)' : 'Dose (ml)';
  if (portionsRow) portionsRow.style.display = 'grid';
  _currentFoodUnit = null;
} else {
  if (portionsRow) portionsRow.style.display = 'none';
  if (unit !== 'g') {
    _currentFoodUnit = { unit, unitG, label: unitLabelFull(unit) };
    document.getElementById('label-qty').textContent = `Quantité (${unitLabelFull(unit)})`;
    document.getElementById('in-qty').value = defQty;
    document.getElementById('calc-sub').textContent = `pour ${defQty} ${unitLabelFull(unit)}`;
  } else {
    _currentFoodUnit = null;
    document.getElementById('label-qty').textContent = 'Quantité (g)';
    document.getElementById('in-qty').value = defQty;
  }
}
recalc();
_addFormReady();
}

function unitLabelFull(unit) {
  return { g: 'g', ml: 'ml', cl: 'cl', cac: 'c. à café', cas: 'c. à soupe', portion: 'portion' }[unit] || unit;
}
function fillDrink(n, k, pr, gl, lp, qty, kind) {
document.getElementById('in-desc').value = n;
document.getElementById('in-kcal').value = k;
document.getElementById('in-p').value = pr;
document.getElementById('in-g').value = gl;
document.getElementById('in-l').value = lp;
document.getElementById('search-results').style.display = 'none';
const portionsRow = document.getElementById('drink-portions-row');
if (kind === 'beer') {
  _currentDrinkUnit = 'cl';
  _drinkPortionQty = qty; // qty is in cl (e.g. 50)
  document.getElementById('label-qty').textContent = 'Total (cl)';
  document.getElementById('in-qty').value = qty;
  document.getElementById('in-portions').value = 1;
  document.getElementById('in-portion-unit').value = qty;
  document.getElementById('label-portion-unit').textContent = 'Dose (cl)';
  if (portionsRow) portionsRow.style.display = 'grid';
} else if (kind === 'cocktail' || kind === 'soft' || kind === 'wine' || kind === 'spirit') {
  _currentDrinkUnit = 'ml';
  _drinkPortionQty = qty;
  document.getElementById('label-qty').textContent = 'Total (ml)';
  document.getElementById('in-qty').value = qty;
  document.getElementById('in-portions').value = 1;
  document.getElementById('in-portion-unit').value = qty;
  document.getElementById('label-portion-unit').textContent = 'Dose (ml)';
  if (portionsRow) portionsRow.style.display = 'grid';
} else {
  _currentDrinkUnit = 'ml';
  _drinkPortionQty = null;
  document.getElementById('label-qty').textContent = 'Quantité (ml)';
  document.getElementById('in-qty').value = qty;
  if (portionsRow) portionsRow.style.display = 'none';
}
recalc();
}

function onPortionsChange() {
  const portions = parseFloat(document.getElementById('in-portions').value) || 1;
  const dose = parseFloat(document.getElementById('in-portion-unit').value) || (_drinkPortionQty || 50);
  document.getElementById('in-qty').value = Math.round(portions * dose);
  recalc();
}

function onPortionUnitChange() {
  const portions = parseFloat(document.getElementById('in-portions').value) || 1;
  const dose = parseFloat(document.getElementById('in-portion-unit').value) || 50;
  _drinkPortionQty = dose;
  document.getElementById('in-qty').value = Math.round(portions * dose);
  recalc();
}
function selectWalkMode() {
document.getElementById('in-desc').value = 'Marche';
document.getElementById('label-qty').textContent = 'Durée (min)';
document.getElementById('label-kcal').textContent = 'Kcal / heure';
document.getElementById('in-qty').value = '30';
document.getElementById('in-qty').placeholder = '';
document.getElementById('in-speed').value = String(WALK_DEFAULT_SPEED);
document.getElementById('speed-row').style.display = 'grid';
document.getElementById('search-results').style.display = 'none';
document.getElementById('sport-favs-section').style.display = 'none';
document.getElementById('walk-advanced').style.display = 'block';
// Repasser de Vélo à Marche dans la même session de modale : masquer ce que
// selectBikeMode() avait affiché (sinon les deux formulaires se superposent).
document.getElementById('bike-mode-tabs').style.display = 'none';
document.getElementById('bike-machine-row').style.display = 'none';
document.getElementById('bike-machine-note').style.display = 'none';
document.getElementById('bike-advanced').style.display = 'none';
setWalkMode('simple');
renderWalkFavsInModal();
recalc();
}
function setWalkMode(mode) {
currentWalkMode = mode;
document.getElementById('walk-tab-simple').classList.toggle('active', mode === 'simple');
document.getElementById('walk-tab-route').classList.toggle('active', mode === 'route');
document.getElementById('walk-simple-section').style.display = mode === 'simple' ? 'block' : 'none';
document.getElementById('walk-route-section').style.display = mode === 'route' ? 'block' : 'none';
document.getElementById('speed-row').style.display = 'grid'; // always visible
document.getElementById('sport-favs-section').style.display = 'none';
if (mode === 'route') {
  renderSavedPlacesChips();
  prefillHomeDeparture();
  if (GMAPS_API_KEY && _googleMapsReady) {
    setTimeout(() => _attachPlacesAutocomplete(), 50);
  }
}
_updateWalkNotCalcHint();
}
// Piège UX remonté le 11/09/2026 : le bloc kcal/distance générique (#in-qty/#in-speed/
// #in-distance, formule durée×vitesse) reste éditable et "a l'air prêt" même sans avoir
// cliqué "Calculer" — Valider directement enregistre alors une entrée avec une estimation
// générique et SANS le nom des lieux (submitEntry() ne construit le libellé nommé que si
// currentRouteData est non-null, voir plus bas). Ce hint rend visible l'état "pas encore
// calculé", au lieu de le laisser silencieux.
function _updateWalkNotCalcHint() {
  const hint = document.getElementById('walk-not-calculated-hint');
  if (!hint) return;
  hint.style.display = (currentWalkMode === 'route' && !currentRouteData) ? 'flex' : 'none';
}
// Invalide un calcul d'itinéraire déjà fait dès qu'un champ Départ/Arrivée/Étape est modifié
// après coup (frappe manuelle, chip "Lieux enregistrés" via fillWalkStepFromPlace, ou
// pré-remplissage Départ via prefillHomeDeparture — les trois dispatchent déjà un événement
// 'input') : sans ça, currentRouteData gardait le trajet précédemment calculé (nom de lieu et
// distance inclus) même après avoir changé l'adresse, et Valider aurait silencieusement
// enregistré l'ancien trajet au lieu du nouveau (audit du 11/09/2026).
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t && t.classList && t.classList.contains('walk-step-input') && currentRouteData) {
    currentRouteData = null;
    currentWalkFavName = '';
    const box = document.getElementById('walk-route-result');
    if (box) box.style.display = 'none';
    const saveBtn = document.getElementById('save-route-btn');
    if (saveBtn) saveBtn.style.display = 'none';
  }
  if (t && t.classList && t.classList.contains('walk-step-input')) _updateWalkNotCalcHint();
});
// Pré-remplit le champ Départ avec l'adresse marquée comme domicile dans "Mes lieux"
// (checkbox du formulaire d'ajout/édition), uniquement si le champ est encore vide —
// ne doit jamais écraser une saisie déjà en cours.
function prefillHomeDeparture() {
  const home = savedPlaces.find(p => p.home);
  const hint = document.getElementById('walk-home-hint');
  if (hint) hint.style.display = home ? 'none' : 'block';
  if (!home) return;
  const dep = document.querySelector('.walk-step-input[data-step="0"]');
  if (dep && !dep.value.trim()) {
    dep.value = home.address;
    dep.dispatchEvent(new Event('input'));
  }
}
function renderWalkFavsInModal() {
const el = document.getElementById('walk-favs-list');
if (!walkFavorites.length) { el.innerHTML = emptyStateHTML('route', 'Aucun trajet favori.', '4px 0'); return; }
el.innerHTML = walkFavorites.map((f, i) => `<div class="sport-fav-item" data-idx="${i}" style="display:flex;align-items:center;gap:6px;cursor:default;">
<span class="drag-handle" style="cursor:grab;color:var(--muted);font-size:18px;padding:0 4px;touch-action:none;">⠿</span>
<div style="flex:1;cursor:pointer;" onclick="loadWalkFav(${i})">
<div class="sport-fav-name"><i data-lucide="star" class="lc-icon-sm"></i> ${escHtml(f.name)}</div>
<div class="sport-fav-meta">${f.distance} km · ~${f.duration} min</div>
</div>
<button onclick="event.stopPropagation();deleteWalkFav(${i})" class="icon-x-btn" style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:16px;">✕</button>
</div>`).join('');
initTouchReorder(el, walkFavorites, () => { saveSettingsLocal(); pushSettingsRemote(); renderWalkFavsInModal(); renderSportFavsQuick(); });
}
function loadWalkFav(i) {
const f = walkFavorites[i];
if (!f) return;
setWalkMode('route');
const wSteps = document.querySelectorAll('.walk-step-input'); if(wSteps[0]) wSteps[0].value = f.from || '';
if(wSteps[wSteps.length-1]) wSteps[wSteps.length-1].value = f.to || '';
document.getElementById('walk-roundtrip').checked = f.roundtrip || false;
routeBaseDistance = f.distance;
routeBaseDuration = f.duration;
currentRouteData = { distance: f.distance, from: f.from, to: f.to, roundtrip: f.roundtrip };
currentWalkFavName = f.name;
document.getElementById('walk-route-result').style.display = 'block';
document.getElementById('walk-route-result').innerHTML = `<i data-lucide="star" class="lc-icon-sm"></i> <strong>${escHtml(f.name)}</strong> · ${f.distance} km · ~${f.duration} min`;
document.getElementById('walk-custom-dur-box').style.display = 'block';
document.getElementById('walk-custom-dur').value = f.duration;
document.getElementById('save-route-btn').style.display = 'none';
updateRouteCalc(f.distance, f.duration);
_updateWalkNotCalcHint();
}
function deleteWalkFav(i) { walkFavorites.splice(i, 1); markEmptied('walk_favorites', walkFavorites); saveSettingsLocal(); pushSettingsRemote(); renderWalkFavsInModal(); renderSportFavsQuick(); refreshSportFavsModal(); }
// Rafraîchit l'écran "Favoris sport" s'il est ouvert (suppression via son menu ⋯).
function refreshSportFavsModal() { if (document.getElementById('modal-sport-favs')?.classList.contains('open')) renderSportFavsContent(); }
function onCustomDurationChange() {
const dur = parseFloat(document.getElementById('walk-custom-dur').value) || 0;
if (routeBaseDistance > 0 && dur > 0) updateRouteCalc(routeBaseDistance, dur);
}
function updateRouteCalc(dist, durMin) {
const speed = parseFloat(document.getElementById('walk-route-speed')?.value) || round1(dist / (durMin / 60));
const kcal = calcWalkKcal(speed, durMin);
document.getElementById('in-qty').value = durMin;
document.getElementById('in-speed').value = speed;
document.getElementById('in-kcal').value = calcWalkKcalH(speed);
document.getElementById('walk-recalc-info').textContent = `→ ${speed} km/h · ${kcal} kcal · ${dist} km`;
recalc();
}
// Geocode a place name using ORS + Nominatim fallback, biased to Lyon
function promptSaveStepPlace(btn) {
  const row = btn.closest('.walk-addr-row');
  const inp = row.querySelector('.walk-step-input');
  const address = inp ? inp.value.trim() : '';
  if (!address) { showToast("Entre une adresse d'abord.", 'error'); return; }
  const name = prompt("Nom court pour ce lieu :", "");
  if (!name) return;
  saveQuickPlace(name, address);
  const toast = document.createElement('div');
  toast.textContent = `📍 "${name}" sauvegardé`;
  toast.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:var(--surface);border:1px solid var(--accent);color:var(--accent);padding:10px 18px;border-radius:20px;font-size:12px;font-weight:700;z-index:999;box-shadow:0 4px 20px rgba(0,0,0,0.4);';
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 2000);
}

function addWalkStep() {
  const container = document.getElementById('walk-steps-container');
  const steps = container.querySelectorAll('.walk-step-input');
  if (steps.length >= 6) return; // max 6 étapes
  const idx = steps.length;
  const row = document.createElement('div');
  row.className = 'walk-addr-row';
  row.style.position = 'relative';
  row.innerHTML = `<div class="walk-move-btns"><button onclick="moveWalkStep(this,-1)" class="walk-move-btn walk-move-up" title="Monter"><i data-lucide="chevron-up" class="lc-icon"></i></button><button onclick="moveWalkStep(this,1)" class="walk-move-btn walk-move-down" title="Descendre"><i data-lucide="chevron-down" class="lc-icon"></i></button></div>
    <button onclick="clearWalkStep(this)" title="Effacer" class="walk-clear-btn"><i data-lucide="x" class="lc-icon"></i></button>
    <input class="walk-addr-input walk-step-input" list="saved-places-list" type="text" placeholder="Étape ${idx}…" data-step="${idx}" style="padding-left:58px;padding-right:96px;" onfocus="_activeWalkStep=${idx}" autocomplete="off">
    <button onclick="removeWalkStep(this)" class="icon-btn icon-btn-danger" style="position:absolute;right:44px;top:50%;transform:translateY(-50%);"><i data-lucide="x" class="lc-icon"></i></button>
    <button onclick="promptSaveStepPlace(this)" title="Sauvegarder ce lieu" class="icon-btn" style="position:absolute;right:0;top:50%;transform:translateY(-50%);"><i data-lucide="save" class="lc-icon"></i></button>`;
  // Insert before last step
  const lastRow = steps[steps.length - 1].closest('.walk-addr-row');
  container.insertBefore(row, lastRow);
  // Re-index + show remove buttons
  updateWalkStepIndices();
  // Le nouveau champ n'avait jamais l'autocomplétion Google : _attachPlacesAutocomplete()
  // n'était appelé qu'à l'entrée en mode itinéraire, donc seuls Départ/Arrivée en
  // bénéficiaient (bug remonté le 29/09/2026 : "à 4 lieux, plus de suggestions Google").
  if (GMAPS_API_KEY && _googleMapsReady) _attachPlacesAutocomplete();
}

function removeWalkStep(btn) {
  const row = btn.closest('.walk-addr-row');
  _cleanupWalkStepRow(row);
  row.remove();
  updateWalkStepIndices();
}

// Retire le .pac-container Google associé à une ligne d'étape avant suppression
// du champ — Google ne fournit aucune API officielle pour détruire une instance
// Autocomplete, le dropdown (ajouté à <body>, hors du DOM de la ligne) resterait
// sinon orphelin indéfiniment. Voir _attachPlacesAutocomplete pour la capture
// de la référence.
function _cleanupWalkStepRow(row) {
  const inp = row.querySelector('.walk-step-input');
  if (inp && inp._pacContainer) { inp._pacContainer.remove(); inp._pacContainer = null; }
}

// Efface le texte d'un champ Départ/Arrivée/Étape sans retirer la ligne (contrairement à
// removeWalkStep, réservé aux étapes intermédiaires et qui supprime toute la ligne) —
// demandé le 11/09/2026 pour effacer facilement une adresse déjà saisie. Le dropdown Google
// (.pac-container) ne se ferme pas tout seul sur un simple .value = '' (pas d'événement
// 'input' natif déclenché) : on le force à disparaître comme le fait blurActiveAddressInput,
// sans blurer le champ pour laisser l'utilisateur retaper immédiatement.
function clearWalkStep(btn) {
  const row = btn.closest('.walk-addr-row');
  const inp = row && row.querySelector('.walk-step-input');
  if (!inp) return;
  inp.value = '';
  inp.dispatchEvent(new Event('input')); // invalide un calcul d'itinéraire déjà fait (voir plus bas)
  document.querySelectorAll('.pac-container').forEach(p => { p.style.display = 'none'; });
  inp.focus();
}

// Remet à zéro le sous-formulaire itinéraire (Départ/Arrivée, étapes ajoutées,
// aller-retour) — appelé par resetModalForm(). Avant ce correctif, ces champs
// n'étaient jamais vidés : une adresse (notamment l'Arrivée) restait affichée
// indéfiniment d'une ouverture du formulaire à l'autre, y compris après être
// passé par une autre modale entre-temps (bug remonté le 23/08/2026).
function resetWalkRouteForm() {
  const rtCheckbox = document.getElementById('walk-roundtrip');
  if (rtCheckbox) rtCheckbox.checked = false;
  const container = document.getElementById('walk-steps-container');
  if (container) {
    const rows = Array.from(container.querySelectorAll('.walk-addr-row'));
    rows.forEach((row, i) => {
      // Garder Départ (première ligne) et Arrivée (DERNIÈRE ligne) : l'ancien test
      // i >= 2 gardait la 1re étape intermédiaire et supprimait la vraie Arrivée
      // (4e champ affiché "Étape 1…" à la réouverture, constaté le 29/09/2026).
      if (i > 0 && i < rows.length - 1) { _cleanupWalkStepRow(row); row.remove(); }
    });
    updateWalkStepIndices();
  }
  document.querySelectorAll('.walk-step-input').forEach(inp => { inp.value = ''; });
}

function updateWalkStepIndices() {
  const container = document.getElementById('walk-steps-container');
  const rows = container.querySelectorAll('.walk-addr-row');
  rows.forEach((row, i) => {
    const inp = row.querySelector('.walk-step-input');
    if (inp) { inp.dataset.step = i; inp.setAttribute('onfocus', `_activeWalkStep=${i}`); if (i > 0 && i < rows.length - 1) inp.placeholder = `Étape ${i}…`; }
    const removeBtn = row.querySelector('.icon-btn-danger');
    // Jamais sur l'Arrivée (dernière ligne), comme le Départ : la supprimer laissait la
    // dernière étape jouer l'arrivée sous le libellé "Étape N…" (choix du 29/09/2026).
    if (removeBtn) removeBtn.style.display = (rows.length > 2 && i < rows.length - 1) ? 'block' : 'none';
    const upBtn = row.querySelector('.walk-move-up');
    if (upBtn) upBtn.disabled = (i === 0);
    const downBtn = row.querySelector('.walk-move-down');
    if (downBtn) downBtn.disabled = (i === rows.length - 1);
  });
}

// Échange le contenu (adresse + coords Google Places déjà résolues, le cas
// échéant) entre une étape et sa voisine — permet de réordonner Départ /
// Arrivée / étapes sans déplacer les nœuds DOM (autocomplete Google reste
// attaché à l'input d'origine).
function moveWalkStep(btn, dir) {
  const row = btn.closest('.walk-addr-row');
  const container = document.getElementById('walk-steps-container');
  const rows = Array.from(container.querySelectorAll('.walk-addr-row'));
  const idx = rows.indexOf(row);
  const targetIdx = idx + dir;
  if (targetIdx < 0 || targetIdx >= rows.length) return;
  const inpA = rows[idx].querySelector('.walk-step-input');
  const inpB = rows[targetIdx].querySelector('.walk-step-input');
  if (!inpA || !inpB) return;
  const tmp = { value: inpA.value, coords: inpA._gCoords, label: inpA._gLabel };
  inpA.value = inpB.value; inpA._gCoords = inpB._gCoords; inpA._gLabel = inpB._gLabel;
  inpB.value = tmp.value; inpB._gCoords = tmp.coords; inpB._gLabel = tmp.label;
  haptic(6);
}

function getWalkSteps() {
  return Array.from(document.querySelectorAll('.walk-step-input'))
    .map(inp => inp.value.trim())
    .filter(Boolean);
}

const KNOWN_PLACES = {}; // populated from savedPlaces at load time
// Adresse Google (formatted_address) → nom d'établissement (place.name), rempli quand
// l'utilisateur choisit une suggestion Google Places Autocomplete (voir _attachPlacesAutocomplete)
// — permet d'afficher "Laiterie de Lyon" plutôt que "13 rue de Montebello" dans le journal.
const _placeNameByAddress = {};

function normalizeForLookup(str) {
  return str.toLowerCase()
    .replace(/’/g, "'") // apostrophe typographique → droite
    .replace(/‘/g, "'")
    .replace(/l'/g, "l ")    // "l'affreux" → "l affreux"
    .replace(/d'/g, "d ")
    .trim();
}

async function geocodePlace(name) {
  const lyonBias = '&boundary.rect.min_lon=4.77&boundary.rect.min_lat=45.70&boundary.rect.max_lon=4.90&boundary.rect.max_lat=45.82';
  const normalized = normalizeForLookup(name);
  // 1. Check saved places by nom OU adresse — use stored coords if available.
  // Le champ d'itinéraire n'est quasiment jamais rempli avec le NOM du lieu : le
  // pré-remplissage Départ (prefillHomeDeparture) et les chips "Lieux enregistrés"
  // (fillWalkStepFromPlace) écrivent tous les deux l'ADRESSE brute dans le champ, pas
  // le nom — seule la comparaison par nom ci-dessous ne matchait donc quasiment jamais
  // en usage réel, et le journal affichait l'adresse brute ("74 Rue Pierre Corneille…")
  // au lieu du nom ("Domicile") même pour un lieu enregistré (bug remonté le 10/09/2026,
  // repro : Départ pré-rempli "Domicile" + Arrivée "Laiterie de Lyon" via chip → les deux
  // s'affichaient en adresse brute dans le journal une fois l'entrée validée).
  for (const p of savedPlaces) {
    if (normalizeForLookup(p.name) === normalized || normalized.includes(normalizeForLookup(p.name))
      || (p.address && normalizeForLookup(p.address) === normalized)) {
      if (p.coords) {
        return { coords: p.coords, label: p.name };
      }
      // Saved place but no coords yet — geocode and store
      const result = await geocodeAddress(p.address);
      if (result) {
        p.coords = result.coords;
        p.resolvedLabel = result.label;
        saveSettingsLocal(); pushSettingsRemote();
        return { coords: result.coords, label: p.name };
      }
    }
  }
  // 2. ORS geocoding
  // Ne plus forcer "Lyon" dans la requête (cassait la recherche en voyage, ex. une
  // adresse à Paris devenait "...Paris Lyon France") — la préférence géographique
  // (bounds/region côté Google, focus.point côté ORS, voir geocodeAddress()) suffit
  // à favoriser Lyon sans exclure/fausser un résultat ailleurs.
  const result = await geocodeAddress(name);
  if (result) return result;
  return null;
}

// ═══ GOOGLE PLACES AUTOCOMPLETE ════════════════════════════════════════════

let _placesService = null;
let _placesAutocomplete = {};

function initGooglePlaces() {
  if (!GMAPS_API_KEY) return;
  if (document.querySelector('script[src*="maps.googleapis.com"]')) {
    // Already loading/loaded
    if (typeof google !== 'undefined' && google.maps?.places) _attachPlacesAutocomplete();
    return;
  }
  const script = document.createElement('script');
  script.src = `https://maps.googleapis.com/maps/api/js?key=${GMAPS_API_KEY}&libraries=places&loading=async&callback=_onGoogleMapsLoaded`;
  script.async = true;
  script.defer = true;
  document.head.appendChild(script);
}

let _googleMapsReady = false;
function _onGoogleMapsLoaded() {
  _googleMapsReady = true;
  // Attach if already in route mode
  if (typeof currentWalkMode !== 'undefined' && currentWalkMode === 'route') {
    _attachPlacesAutocomplete();
  }
}
window._onGoogleMapsLoaded = _onGoogleMapsLoaded;

function _attachPlacesAutocomplete() {
  if (typeof google === 'undefined' || !google.maps?.places) return;
  document.querySelectorAll('.walk-step-input, .walk-places-input').forEach(input => {
    if (input._placesAttached) return;
    try {
      const _pacCountBefore = document.querySelectorAll('.pac-container').length;
      const ac = new google.maps.places.Autocomplete(input, {
        componentRestrictions: { country: 'fr' },
        fields: ['geometry', 'formatted_address', 'name'],
        bounds: new google.maps.LatLngBounds(
          new google.maps.LatLng(45.70, 4.77),
          new google.maps.LatLng(45.82, 4.90)
        ),
        strictBounds: false,
      });
      ac.addListener('place_changed', () => {
        const place = ac.getPlace();
        if (place.geometry) {
          input._gCoords = [place.geometry.location.lng(), place.geometry.location.lat()];
          input._gLabel = place.formatted_address || place.name;
          input.value = place.formatted_address || place.name;
          // Nom d'établissement distinct de l'adresse (ex: "Laiterie de Lyon" vs
          // "13 rue de Montebello") — mémorisé pour affichage dans le journal,
          // sans changer la valeur du champ (qui reste l'adresse, utilisée pour
          // le géocodage/re-géocodage de l'itinéraire).
          if (place.name && place.formatted_address && place.name.trim() !== place.formatted_address.trim()) {
            _placeNameByAddress[place.formatted_address] = place.name;
          }
        }
      });
      input._placesAttached = true;
      // Repère le .pac-container que Google vient de créer pour ce champ (Google
      // ne fournit aucune API officielle pour l'obtenir ni pour détruire l'
      // Autocomplete) — permet à removeWalkStep()/resetWalkRouteForm() de le
      // retirer du DOM quand le champ correspondant est supprimé, au lieu de le
      // laisser orphelin sur <body> indéfiniment.
      const _pacNodes = document.querySelectorAll('.pac-container');
      if (_pacNodes.length > _pacCountBefore) input._pacContainer = _pacNodes[_pacNodes.length - 1];
    } catch(e) { console.warn('Places error:', e); }
  });
}

// Le dropdown de suggestions Google (.pac-container) est positionné en absolute
// sur <body>, hors du DOM de la modale, et ne se referme jamais tout seul quand
// la modale disparaît : tant que le champ d'adresse (.walk-step-input/
// .walk-places-input) qui l'a ouvert garde le focus, il reste orphelin et
// flotte par-dessus l'écran suivant. Utilitaire centralisé : blur le champ actif
// s'il s'agit d'un champ d'adresse, ce qui referme le dropdown Google avec lui.
// Utilisé (1) sur le scroll d'un conteneur interne de modale (le dropdown ne suit
// que le scroll de window/visualViewport, jamais celui d'un ancêtre qui scrolle
// en interne) et (2) dans toutes les fonctions de fermeture de modale susceptibles
// de contenir un tel champ (closeModal, closePlacesModal, closeSportFavsModal),
// pour couvrir aussi la fermeture directe (bouton Valider/Fermer/×, swipe-to-close,
// clic sur l'overlay) sans passer par un scroll préalable.
function blurActiveAddressInput() {
  const active = document.activeElement;
  if (active && active.classList && (active.classList.contains('walk-step-input') || active.classList.contains('walk-places-input'))) {
    active.blur();
  }
  // Filet de sécurité : compter uniquement sur le blur ci-dessus pour que Google
  // referme son dropdown s'est révélé insuffisant sur mobile (timing du blur au
  // moment où le clavier virtuel se ferme, tap sur une suggestion qui overlape
  // un bouton de fermeture, retour Android...). Le dropdown reste alors visible,
  // et comme il est ajouté à <body> en position absolute — hors de la modale et
  // même hors de la page courante — il "flotte" au même endroit à l'écran quand
  // on change d'onglet/modale (bug remonté le 23/08/2026). On force donc sa
  // disparition dans tous les cas, sans dépendre du blur.
  document.querySelectorAll('.pac-container').forEach(p => { p.style.display = 'none'; });
}
// Garde anti-faux-positif : focuser un champ d'adresse peut lui-même déclencher un scroll
// natif du navigateur (scroll-into-view pour dégager la place du clavier virtuel qui va
// s'ouvrir). Sans distinction, ce scroll était intercepté par le listener ci-dessous et
// blurait aussitôt le champ qu'on vient de sélectionner — le clavier ne s'ouvrait alors
// jamais (bug remonté le 10/09/2026 : sur "Arrivée", plus bas dans le sheet que "Départ"
// donc plus souvent hors du viewport visible au moment du tap, "l'écran part en bas et le
// clavier ne s'ouvre pas" ; "Départ", déjà visible, n'a besoin d'aucun scroll et n'était
// jamais affecté). Fenêtre courte après le focus pendant laquelle ce scroll auto est
// ignoré ; un scroll manuel ultérieur (au-delà de cette fenêtre) reste traité normalement.
let _addrFocusGuardUntil = 0;
document.addEventListener('focusin', (e) => {
  const t = e.target;
  if (t && t.classList && (t.classList.contains('walk-step-input') || t.classList.contains('walk-places-input'))) {
    _addrFocusGuardUntil = Date.now() + 600;
  }
});
document.addEventListener('scroll', (e) => {
  const t = e.target;
  if (!t || !t.classList) return;
  if (!t.classList.contains('modal-sheet') && !t.classList.contains('settings-sheet')) return;
  if (Date.now() < _addrFocusGuardUntil) return;
  blurActiveAddressInput();
}, true);
// Filet de sécurité supplémentaire : plutôt que de ne fermer le dropdown Google
// qu'aux points de sortie explicites listés ci-dessus (fermeture de modale,
// scroll), n'importe quel clic ailleurs que sur le champ d'adresse ou le
// dropdown lui-même le referme aussi — couvre la nav du bas, les tabs
// Journal/Bilan, et tout autre bouton de l'appli (bug "adresse flottante
// partout" remonté le 23/08/2026). Exclut les clics sur le champ/le dropdown
// pour ne pas empêcher la saisie ou la sélection d'une suggestion.
document.addEventListener('click', (e) => {
  const t = e.target;
  if (t.closest && (t.closest('.walk-step-input') || t.closest('.walk-places-input') || t.closest('.pac-container'))) return;
  document.querySelectorAll('.pac-container').forEach(p => { p.style.display = 'none'; });
}, true);

// Override geocodeAddress to use Google if available
// Numéro de rue : ORS renvoie parfois le milieu de la rue au lieu du numéro demandé, sans le dire
// (bug du 15/10/2026 : "24 rue Vendôme" résolu en "Rue Vendôme, Lyon" à ~1 km du vrai n° 24,
// itinéraire Domicile → Psy sous-estimé ×4). Un résultat dont le libellé ne contient pas le
// numéro saisi est donc mis de côté et on essaie le service suivant ; si aucun ne le trouve,
// on garde le premier résultat, marqué approx: true (savePlace() avertit alors l'utilisateur).
function _houseNumberOf(query) { const m = (query || '').trim().match(/^(\d+)\s*(bis|ter)?\b/i); return m ? m[1] : null; }
function _labelHasNumber(label, num) { return new RegExp('(^|[^\d])' + num + '([^\d]|$)').test(label || ''); }
async function geocodeAddress(query) {
  const num = _houseNumberOf(query);
  let fallback = null;
  const accept = (res) => {
    if (!res) return null;
    if (!num || _labelHasNumber(res.label, num)) return res;
    if (!fallback) fallback = { ...res, approx: true };
    return null;
  };
  // Try Google Geocoding first if key available
  // Ni "Lyon"/"France" ni aucune ville ne sont injectés dans le texte de recherche :
  // ça cassait la recherche en voyage (une adresse hors de Lyon se voyait accoler
  // "Lyon France", donnant un résultat faux ou introuvable). `region`/`bounds`
  // suffisent : ils favorisent Lyon sans jamais exclure un résultat ailleurs.
  if (GMAPS_API_KEY) {
    try {
      const r = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(query)}&key=${GMAPS_API_KEY}&region=fr&bounds=45.70,4.77|45.82,4.90`);
      const d = await r.json();
      if (d.results?.[0]) {
        const loc = d.results[0].geometry.location;
        const ok = accept({ coords: [loc.lng, loc.lat], label: d.results[0].formatted_address });
        if (ok) return ok;
      }
    } catch(e) {}
  }
  // Fallback to ORS + Nominatim
  // focus.point (préférence douce) plutôt que boundary.rect (qui excluait purement
  // et simplement tout résultat hors de Lyon, même en voyage).
  const lyonBias = '&focus.point.lat=45.76&focus.point.lon=4.84';
  try {
    const r = await fetch(`https://api.openrouteservice.org/geocode/search?api_key=${ORS_KEY}&text=${encodeURIComponent(query)}&size=1${lyonBias}`);
    const d = await r.json();
    const f = d.features?.[0];
    if (f) { const ok = accept({ coords: f.geometry.coordinates, label: f.properties.label }); if (ok) return ok; }
  } catch(e) {}
  try {
    const nr = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=1&countrycodes=fr&addressdetails=1`, {
      headers: { 'User-Agent': 'LeGrosBarbu/1.0' }
    });
    const nd = await nr.json();
    if (nd[0]) {
      const a = nd[0].address || {};
      const city = a.city || a.town || a.village || '';
      const label = a.house_number && a.road ? `${a.house_number} ${a.road}${city ? ', ' + city : ''}` : nd[0].display_name.split(',').slice(0,2).join(',');
      const ok = accept({ coords: [parseFloat(nd[0].lon), parseFloat(nd[0].lat)], label });
      if (ok) return ok;
    }
  } catch(e) {}
  return fallback;
}

// Calculate multi-leg walking route through N waypoints
async function calcMultiLegRoute(places) {
  // Geocode all places
  const geocoded = [];
  for (const p of places) {
    const g = await geocodePlace(p);
    if (!g) throw new Error(`Lieu introuvable : "${p}"`);
    geocoded.push(g);
  }
  if (geocoded.length < 2) throw new Error('Il faut au moins 2 lieux.');
  // ORS multi-waypoint route
  const coordinates = geocoded.map(g => g.coords);
  const r = await fetch('https://api.openrouteservice.org/v2/directions/foot-walking', {
    method: 'POST',
    headers: { 'Authorization': ORS_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ coordinates, units: 'km' })
  });
  const d = await r.json();
  const route = d.routes?.[0];
  if (!route) throw new Error('Itinéraire introuvable.');
  return {
    distanceKm: round1(route.summary.distance),
    durationMin: Math.round(route.summary.duration / 60),
    waypoints: geocoded.map(g => _placeNameByAddress[g.label] || g.label)
  };
}

async function calcRoute() {
const steps = getWalkSteps();
if (steps.length < 2) { showToast('Renseigne au moins départ et arrivée.', 'error'); return; }
const box = document.getElementById('walk-route-result');
box.style.display = 'block';
box.innerHTML = '⏳ Calcul…';
document.getElementById('walk-custom-dur-box').style.display = 'none';
try {
const rtBox = document.getElementById('walk-roundtrip');
// Itinéraire déjà en boucle (dernière étape = première, ex. A → B → C → A) : le retour est déjà
// dans les étapes, cocher aussi "aller-retour" doublerait la boucle entière — on ignore la case.
const _norm = s => (s || '').trim().toLowerCase();
const isLoop = steps.length > 2 && _norm(steps[0]) === _norm(steps[steps.length-1]);
if (isLoop && rtBox.checked) { rtBox.checked = false; showToast('Boucle déjà fermée : aller-retour ignoré.', 'info'); }
const rt = rtBox.checked;
const userSpd = parseFloat(document.getElementById('walk-route-speed')?.value) || WALK_DEFAULT_SPEED;
const routeResult = await calcMultiLegRoute(steps);
const dist = round1(routeResult.distanceKm * (rt ? 2 : 1));
const durMin = Math.round(dist / userSpd * 60); // use user speed, not ORS speed
const kcal = calcWalkKcal(userSpd, durMin);
routeBaseDistance = dist;
routeBaseDuration = durMin;
currentRouteData = { distance: dist, from: steps[0], to: steps[steps.length-1], roundtrip: rt, steps: steps, waypoints: routeResult.waypoints };
currentWalkFavName = '';
const stepsHTML = routeResult.waypoints.map((w,i) => `<div style="font-size:12px;color:var(--muted);">${i+1}. ${w}</div>`).join('');
box.innerHTML = `<strong>${dist} km</strong> · ~${durMin} min · ~${userSpd} km/h · <strong>${kcal} kcal</strong>${stepsHTML}`;
document.getElementById('walk-custom-dur-box').style.display = 'block';
document.getElementById('walk-custom-dur').value = durMin;
document.getElementById('walk-recalc-info').textContent = `→ ${userSpd} km/h · ${kcal} kcal`;
document.getElementById('save-route-btn').style.display = 'inline-block';
document.getElementById('save-route-btn').dataset.dist = dist;
document.getElementById('save-route-btn').dataset.dur = durMin;
document.getElementById('save-route-btn').dataset.kcal = kcal;
updateRouteCalc(dist, durMin);
} catch (e) { box.innerHTML = `❌ ${e.message}`; }
_updateWalkNotCalcHint();
}
function saveCurrentRoute() {
if (!currentRouteData) return;
const name = prompt("Nom de ce trajet :", "Trajet favori");
if (!name) return;
const dur = parseInt(document.getElementById('walk-custom-dur').value) || routeBaseDuration;
const speed = round1(routeBaseDistance / (dur / 60));
const kcal = calcWalkKcal(speed, dur);
walkFavorites.unshift({ name, from: currentRouteData.from, to: currentRouteData.to, roundtrip: currentRouteData.roundtrip, distance: currentRouteData.distance, duration: dur, kcal });
saveSettingsLocal(); pushSettingsRemote();
renderWalkFavsInModal();
document.getElementById('save-route-btn').style.display = 'none';
}
function selectBikeMode() {
document.getElementById('in-desc').value = 'Vélo';
document.getElementById('label-qty').textContent = 'Durée (min)';
document.getElementById('label-kcal').textContent = 'Vitesse (km/h)';
// Durée vide : le vélo s'ouvre en mode "Kcal machine", où elle est optionnelle (les kcal viennent
// du compteur) — setBikeMode('speed') remet 40 min si on bascule en mode vitesse.
document.getElementById('in-qty').value = '';
document.getElementById('in-kcal').value = '18';
document.getElementById('speed-row').style.display = 'none';
document.getElementById('search-results').style.display = 'none';
document.getElementById('sport-favs-section').style.display = 'none';
document.getElementById('walk-advanced').style.display = 'none';
currentWalkFavName = '';
document.getElementById('bike-mode-tabs').style.display = 'grid';
document.getElementById('bike-advanced').style.display = 'none'; // remis par renderBikeFavsInModal() juste après
document.getElementById('in-bike-machine-kcal').value = '';
document.getElementById('in-bike-correction').value = localStorage.getItem('bt_bike_correction') || '25';
setBikeMode('machine');
renderBikeFavsInModal();
recalc();
bikeLiveInit();
}
function setBikeMode(mode) {
currentBikeMode = mode;
document.getElementById('bike-tab-speed').classList.toggle('active', mode === 'speed');
document.getElementById('bike-tab-machine').classList.toggle('active', mode === 'machine');
document.getElementById('in-kcal-box').style.display = mode === 'machine' ? 'none' : '';
document.getElementById('bike-machine-row').style.display = mode === 'machine' ? 'grid' : 'none';
document.getElementById('bike-machine-note').style.display = mode === 'machine' ? 'block' : 'none';
document.getElementById('bike-live-box').style.display = mode === 'machine' ? 'block' : 'none';
if (mode === 'speed') bikeMachineKcalPerHour = 0;
// En mode machine la durée est optionnelle (les kcal viennent du compteur) ; en mode vitesse elle
// est indispensable au calcul — on remet alors 40 min si le champ a été laissé vide.
const qtyEl = document.getElementById('in-qty');
document.getElementById('label-qty').textContent = mode === 'machine' ? 'Durée (min) · optionnel' : 'Durée (min)';
qtyEl.placeholder = mode === 'machine' ? 'Optionnel' : '';
if (mode === 'speed' && !qtyEl.value) qtyEl.value = '40';
onBikeMachineKcalInput();
}
// Kcal machine après correction — en mode "Kcal machine" c'est directement la dépense enregistrée,
// indépendamment de la durée (optionnelle, ne sert qu'à l'affichage kcal/h et au libellé).
function getBikeMachineAdjustedKcal() {
const machineKcal = parseFloat(document.getElementById('in-bike-machine-kcal').value) || 0;
const correction = parseFloat(document.getElementById('in-bike-correction').value) || 0;
return Math.round(machineKcal * (1 - correction / 100));
}
function onBikeMachineKcalInput() {
const noteEl = document.getElementById('bike-machine-note');
if (currentBikeMode !== 'machine') { recalc(); return; }
const machineKcal = parseFloat(document.getElementById('in-bike-machine-kcal').value) || 0;
const correction = parseFloat(document.getElementById('in-bike-correction').value) || 0;
localStorage.setItem('bt_bike_correction', correction);
const durMin = parseFloat(document.getElementById('in-qty').value) || 0;
if (machineKcal > 0) {
  const adjustedTotal = machineKcal * (1 - correction / 100);
  bikeMachineKcalPerHour = durMin > 0 ? Math.round(adjustedTotal / (durMin / 60)) : 0;
  noteEl.innerHTML = `${machineKcal} kcal affichées → <strong style="color:var(--text);">${Math.round(adjustedTotal)} kcal</strong> (−${correction}%). Sur un vélo assis, la dépense dépend surtout de la puissance (résistance × cadence), pas de ton poids — les compteurs d'entrée de gamme surestiment généralement de 20 à 30 %. Ajuste le % si besoin.`;
} else {
  bikeMachineKcalPerHour = 0;
  noteEl.innerHTML = `Indique les kcal affichées sur ton vélo : une correction (surestimation typique des compteurs d'entrée de gamme) sera appliquée.`;
}
recalc();
}
// ══ Séance vélo en direct (Bluetooth FTMS, Domyos EB 520 B) ══
// Détails et mesures : VELO_EB520B_SUIVI.md (16/11/2026). Le vélo émet ~4 paquets/s sur Indoor Bike Data
// (0x2AD2). Durée console `s` = temps de pédalage (elle se fige à l'arrêt) ; kcal/h console = 131,8 + 3,302 × W.
const BL_BASE = 131.8, BL_SLOPE = 3.302;
const BL_IDLE_MS = 30000;   // fin de séance : 30 s sans pédaler (watts et cadence à 0)
const BL_SILENT_MS = 10000; // plus aucun paquet depuis 10 s => vélo éteint / coupé
const BL_DRAFT_KEY = 'bt_bike_live_draft';
const BL_ACC_KEYS = ['started','startWall','lastActiveWall','sFirst','sLast','prevS','kcalLast','distLast','measuredS','wSum','wMax','rpmSum','hrSum','hrS','devName'];
const bikeLive = { dev: null, chr: null, tick: null, wake: null, ending: false, lastSaved: null };
function blResetAcc() {
  Object.assign(bikeLive, { started: false, startWall: 0, lastActiveWall: 0, idleSince: null, lastPktWall: 0, pkts: 0,
    sFirst: 0, sLast: 0, prevS: null, kcalLast: 0, distLast: 0, measuredS: 0, wSum: 0, wMax: 0, rpmSum: 0, hrSum: 0, hrS: 0,
    w: null, kmh: null, hr: null, devName: '', lastDraft: 0 });
}
blResetAcc();
const blEl = id => document.getElementById(id);
function blFmt(sec) { sec = Math.max(0, Math.floor(sec)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }
function blCorr() { const c = parseFloat(blEl('in-bike-correction').value); return isNaN(c) ? 25 : c; }
function blMsg(t) { blEl('bike-live-msg').textContent = t || ''; }
function blTargetMin() { return parseFloat(blEl('bike-live-target').value) || 0; }
function bikeLiveTargetChanged() { try { localStorage.setItem('bt_bike_target_min', blEl('bike-live-target').value); } catch {} blRender(); }
function blParse(dv) {
  const f = dv.getUint16(0, true); let o = 2; const r = {};
  if (!(f & 1)) { r.kmh = dv.getUint16(o, true) / 100; o += 2; }
  if (f & 2) o += 2;
  if (f & 4) { r.rpm = dv.getUint16(o, true) / 2; o += 2; }
  if (f & 8) o += 2;
  if (f & 16) { r.dist = dv.getUint8(o) | (dv.getUint8(o + 1) << 8) | (dv.getUint8(o + 2) << 16); o += 3; }
  if (f & 32) { // résistance : 1 ou 2 octets selon l'appareil → taille déduite de la longueur du paquet
    let rest = 0; if (f & 64) rest += 2; if (f & 128) rest += 2; if (f & 256) rest += 5; if (f & 512) rest += 1; if (f & 1024) rest += 1; if (f & 2048) rest += 2; if (f & 4096) rest += 2;
    o += (dv.byteLength - o - rest) >= 2 ? 2 : 1;
  }
  if (f & 64) { r.w = dv.getInt16(o, true); o += 2; }
  if (f & 128) o += 2;
  if (f & 256) { const t = dv.getUint16(o, true); if (t !== 0xFFFF) r.kcal = t; o += 5; }
  if (f & 512) { r.hr = dv.getUint8(o); o += 1; }
  if (f & 1024) o += 1;
  if (f & 2048) { r.s = dv.getUint16(o, true); o += 2; }
  return r;
}
function blRender() {
  const L = bikeLive, box = blEl('bike-live-box'); if (!box) return;
  const connected = !!L.dev, running = connected && L.started;
  box.classList.toggle('on', running); box.classList.toggle('wait', connected && !L.started);
  let st = 'Vélo non connecté';
  if (L.connecting) st = 'Connexion…';
  else if (running) st = L.idleSince ? `Arrêt de pédalage — fin dans ${Math.max(0, Math.ceil((BL_IDLE_MS - (Date.now() - L.idleSince)) / 1000))} s` : 'Séance en cours';
  else if (connected) st = 'Connecté — pédale pour démarrer';
  else if (L.lastSaved) st = 'Séance terminée';
  blEl('bike-live-status').textContent = st;
  const has = connected && L.pkts > 0, k = L.kcalLast || 0, D = L.sLast || 0, tgt = blTargetMin();
  blEl('bl-w').textContent = has && L.w != null ? L.w : '—';
  blEl('bl-kcal').textContent = has ? Math.round(k * (1 - blCorr() / 100)) : '—';
  blEl('bl-elapsed').textContent = has ? blFmt(D) : '—';
  blEl('bl-remain').textContent = has && tgt > 0 ? blFmt(tgt * 60 - D) : '—';
  blEl('bl-dist').textContent = has ? (L.distLast / 1000).toFixed(2) : '—';
  blEl('bl-kmh').textContent = has && L.kmh != null ? L.kmh.toFixed(1) : '—';
  blEl('bl-hr').textContent = has && L.hr > 0 ? L.hr : '—';
  blEl('bl-effort').textContent = has && D > 0 ? Math.max(0, Math.round(k - BL_BASE * D / 3600)) : '—';
  blEl('bike-live-connect').style.display = connected || L.connecting ? 'none' : '';
  blEl('bike-live-end').style.display = connected ? '' : 'none';
  blEl('bike-live-undo').style.display = !connected && L.lastSaved ? '' : 'none';
}
function bikeLiveInit() {
  const L = bikeLive;
  try { blEl('bike-live-target').value = localStorage.getItem('bt_bike_target_min') || ''; } catch {}
  if (!L.dev) { L.lastSaved = null; blMsg(''); }
  const ok = !!navigator.bluetooth;
  blEl('bike-live-connect').disabled = !ok;
  if (!ok) blMsg('Web Bluetooth indisponible dans ce navigateur (Chrome ou Brave Android requis).');
  if (ok && !L.dev && !L.connecting) blMsg('Pédale pour réveiller le vélo (il s\'éteint à l\'arrêt), puis appuie sur « Connecter le vélo ».');
  blRender();
  blCheckDraft();
}
async function blCheckDraft() {
  let d = null; try { d = JSON.parse(localStorage.getItem(BL_DRAFT_KEY) || 'null'); } catch {}
  if (!d || !d.started || bikeLive.dev) return;
  const ok = await showConfirm(`Une séance vélo non terminée a été retrouvée (${Math.round(d.sLast / 60)} min, ${d.kcalLast} kcal machine). L'enregistrer ?`, { confirmLabel: 'Enregistrer', cancelLabel: 'Ignorer' });
  try { localStorage.removeItem(BL_DRAFT_KEY); } catch {}
  if (ok) { await blFinalize(d, 'draft'); blRender(); }
}
// Ouvre la connexion GATT d'un vélo déjà choisi/autorisé et branche les notifications (manuel ET auto)
async function blOpen(dev) {
  const L = bikeLive; let chr = null;
  try {
    const server = await dev.gatt.connect();
    const svc = await server.getPrimaryService(0x1826);
    chr = await svc.getCharacteristic(0x2AD2);
    blResetAcc(); L.devName = dev.name || '';
    dev.addEventListener('gattserverdisconnected', blOnDisconnect);
    chr.addEventListener('characteristicvaluechanged', blOnPacket);
    await chr.startNotifications();
  } catch (e) {
    try { chr && chr.removeEventListener('characteristicvaluechanged', blOnPacket); } catch {}
    try { dev.removeEventListener('gattserverdisconnected', blOnDisconnect); } catch {}
    try { dev.gatt.disconnect(); } catch {}
    throw e;
  }
  L.dev = dev; L.chr = chr; L.ending = false; L.connecting = false; L.lastSaved = null;
  L.lastPktWall = Date.now();
  L.tick = setInterval(blTick, 1000);
  clearTimeout(L.connTimer);
  try { L.wake = await navigator.wakeLock?.request('screen'); } catch {}
  blMsg('Ferme Kinomap sur le téléphone : le vélo n\'accepte qu\'une connexion à la fois.');
}
async function bikeLiveConnect() {
  const L = bikeLive; if (L.dev || L.connecting) return;
  if (!navigator.bluetooth) { blMsg('Web Bluetooth indisponible dans ce navigateur.'); return; }
  L.connecting = true; L.lastSaved = null;
  blMsg('Pédale pour réveiller le vélo (il s\'éteint à l\'arrêt), puis choisis-le dans la fenêtre Bluetooth. « Annuler » dans cette fenêtre pour abandonner.');
  // Filet de sécurité : si la fenêtre reste ouverte sans résultat, on rend la main à l'interface après 90 s
  clearTimeout(L.connTimer);
  L.connTimer = setTimeout(() => { if (L.connecting && !L.dev) { L.connecting = false; blMsg('Recherche trop longue : vélo introuvable. Pédale, puis appuie à nouveau sur « Connecter le vélo ».'); blRender(); } }, 90000);
  blRender();
  try {
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [0x1826] }] });
    await blOpen(dev);
  } catch (e) {
    clearTimeout(L.connTimer);
    L.connecting = false; L.dev = null; L.chr = null;
    if (e && e.name === 'NotFoundError') blMsg('Aucun vélo choisi.');
    else if (/globally disabled/i.test(String(e && e.message))) blMsg('Bluetooth bloqué par Brave : brave://flags/#brave-web-bluetooth-api → Enabled, puis relancer.');
    else blMsg('Connexion impossible : ' + (e && e.message ? e.message : e) + ' (un autre appareil, ex. Kinomap, est peut-être déjà connecté au vélo).');
    console.warn('bike live connect:', e);
  }
  blRender();
}
function blOnDisconnect() { if (bikeLive.dev && !bikeLive.ending) bikeLiveEnd('disconnect'); }
function blOnPacket(ev) {
  const L = bikeLive; let r;
  try { r = blParse(ev.target.value); } catch { return; }
  if (r.s === undefined) return;
  const now = Date.now(); L.lastPktWall = now; L.pkts++;
  const w = Math.max(0, r.w || 0), rpm = r.rpm || 0, pedal = w > 0 || rpm > 0;
  if (!L.started && pedal) {
    L.started = true; L.sFirst = r.s; L.startWall = now - r.s * 1000; L.lastActiveWall = now; L.idleSince = null;
    if (r.s > 5) blMsg(`Connexion tardive : le vélo comptait déjà ${blFmt(r.s)} min — compteurs repris, watts moyens reconstruits pour la partie manquée.`);
    else blMsg('');
  }
  if (L.started) {
    const dt = L.prevS != null ? r.s - L.prevS : 0;
    if (dt > 0 && dt <= 5) { // paquets en double (dt = 0) ignorés
      L.measuredS += dt; L.wSum += w * dt; L.rpmSum += rpm * dt;
      if (r.hr > 0) { L.hrSum += r.hr * dt; L.hrS += dt; }
      if (w > L.wMax) L.wMax = w;
    }
    if (pedal) { L.lastActiveWall = now; L.idleSince = null; } else if (!L.idleSince) L.idleSince = now;
  }
  L.prevS = r.s; L.sLast = r.s;
  if (r.kcal !== undefined) L.kcalLast = r.kcal;
  if (r.dist !== undefined && L.pkts > 1) L.distLast = r.dist; // 1er paquet de chaque connexion : distance parasite
  L.w = w; L.kmh = r.kmh != null ? r.kmh : null; L.hr = r.hr || 0;
  blRender();
}
function blTick() {
  const L = bikeLive; if (!L.dev || L.ending) return;
  const now = Date.now();
  if (now - L.lastPktWall > BL_SILENT_MS) { bikeLiveEnd('disconnect'); return; }
  if (L.started && L.idleSince && now - L.idleSince >= BL_IDLE_MS) { bikeLiveEnd('idle'); return; }
  if (L.started && now - L.lastDraft >= 10000) {
    L.lastDraft = now;
    const d = {}; BL_ACC_KEYS.forEach(k => d[k] = L[k]);
    try { localStorage.setItem(BL_DRAFT_KEY, JSON.stringify(d)); } catch {}
  }
  blRender();
}
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && bikeLive.dev) { try { bikeLive.wake = await navigator.wakeLock?.request('screen'); } catch {} }
});
// Calcule les mesures de la séance à partir des cumuls (state = bikeLive ou un brouillon relu)
function blBuild(s, reason) {
  const D = s.sLast || 0, K = s.kcalLast || 0, corr = blCorr();
  const coverage = D > 0 ? Math.min(1, s.measuredS / D) : 0;
  const partial = coverage < 0.95;
  const avgMeasured = s.measuredS > 0 ? s.wSum / s.measuredS : null;
  // Formule console : kcal/h = BASE + SLOPE × W  =>  W moyen sur toute la séance à partir des cumuls console
  const avgFormula = D > 0 && K > 0 ? Math.max(0, (K * 3600 / D - BL_BASE) / BL_SLOPE) : null;
  const avgW = partial ? (avgFormula != null ? avgFormula : avgMeasured) : avgMeasured;
  const endWall = reason === 'manual' ? Date.now() : (s.lastActiveWall || Date.now());
  const r1 = x => x == null ? null : Math.round(x * 10) / 10;
  return {
    reason, D, K, corr, coverage, partial, avgMeasured, avgFormula,
    row: {
      date: dateToStr(new Date(s.startWall)), end_reason: reason, device_name: s.devName || null,
      duration_s: Math.round(D), wall_s: Math.max(Math.round(D), Math.round((endWall - s.startWall) / 1000)),
      measured_s: Math.round(s.measuredS), partial,
      avg_w: r1(avgW), max_w: Math.round(s.wMax) || null,
      mech_kj: avgW != null ? r1(avgW * D / 1000) : null,
      avg_rpm: s.measuredS > 0 ? r1(s.rpmSum / s.measuredS) : null,
      avg_kmh: D > 0 ? r1(s.distLast / 1000 / (D / 3600)) : null,
      distance_m: Math.round(s.distLast), avg_hr: s.hrS > 0 ? Math.round(s.hrSum / s.hrS) : null,
      console_kcal: Math.round(K), correction_pct: corr, kcal_saved: Math.round(K * (1 - corr / 100)),
      kcal_from_watts: avgW != null ? r1(BL_SLOPE * avgW * D / 3600) : null
    }
  };
}
async function blFinalize(s, reason) {
  if (!s.started || s.sLast < 30 || s.kcalLast <= 0) { showToast('Séance vélo trop courte (< 30 s) : non enregistrée.', 'info'); return false; }
  const b = blBuild(s, reason), row = b.row;
  const { data: { user } } = await sb.auth.getUser();
  if (!user) { showToast('Non connecté : séance vélo non enregistrée.', 'error'); return false; }
  const min = Math.round(row.duration_s / 60);
  const desc = `🚴 Vélo (${min}min · ${row.console_kcal}kcal machine → ${row.kcal_saved}kcal ajusté)`;
  const { data: ent, error } = await sb.from('entries').insert([{ user_id: user.id, type: 'burn', category: 'Sport', desc, val: row.kcal_saved,
    prot: 0, gluc: 0, lip: 0, qty: null, kcal_100: null, date: row.date }]).select('id').single();
  if (error) { console.error(error); showToast('Erreur enregistrement vélo : ' + error.message, 'error'); return false; }
  const { data: ses, error: e2 } = await sb.from('bike_sessions').insert([{ ...row, entry_id: ent.id }]).select('id').single();
  if (e2) { console.error(e2); showToast('Entrée enregistrée, mais pas la ligne détaillée : ' + e2.message, 'error'); }
  bikeLive.lastSaved = { entryId: ent.id, sessionId: ses ? ses.id : null };
  haptic(10);
  let note = '';
  if (b.partial && b.avgMeasured != null && b.avgFormula != null && Math.abs(b.avgMeasured - b.avgFormula) > 3)
    note = ` ⚠ watts mesurés ${Math.round(b.avgMeasured)} W vs reconstruits ${Math.round(b.avgFormula)} W (écart > 3 W)`;
  blMsg(`Séance enregistrée : ${row.kcal_saved} kcal (${row.console_kcal} console −${row.correction_pct} %), ${min} min, ${row.avg_w != null ? Math.round(row.avg_w) + ' W moy.' : ''} — couverture mesurée ${Math.round(b.coverage * 100)} %${b.partial ? ' (partielle)' : ''}.${note}`);
  showToast(`🚴 Séance enregistrée : ${row.kcal_saved} kcal`, 'success');
  loadData();
  const wallMin = Math.max(1, Math.round(row.wall_s / 60));
  addBikeToGoogleCalendar('Vélo', wallMin, row.kcal_saved, new Date(s.startWall), ent.id);
  return true;
}
async function bikeLiveEnd(reason) {
  const L = bikeLive; if (!L.dev || L.ending) return;
  L.ending = true;
  clearInterval(L.tick); L.tick = null;
  const dev = L.dev; L.dev = null;
  try { L.chr && L.chr.removeEventListener('characteristicvaluechanged', blOnPacket); } catch {}
  try { dev.removeEventListener('gattserverdisconnected', blOnDisconnect); } catch {}
  try { if (dev.gatt.connected) dev.gatt.disconnect(); } catch {}
  L.chr = null;
  try { L.wake && L.wake.release(); } catch {} L.wake = null;
  const snap = {}; BL_ACC_KEYS.forEach(k => snap[k] = L[k]);
  snap.lastActiveWall = L.lastActiveWall;
  try { localStorage.removeItem(BL_DRAFT_KEY); } catch {}
  L.lastSaved = null; blRender();
  const saved = snap.started ? await blFinalize(snap, reason) : false;
  if (!snap.started) blMsg('Vélo déconnecté (aucune séance démarrée).');
  else if (!saved) blMsg('Séance terminée, non enregistrée.');
  L.ending = false;
  blRender();
}
async function bikeLiveUndo() {
  const s = bikeLive.lastSaved; if (!s) return;
  try {
    const { data: { user } } = await sb.auth.getUser(); if (!user) return;
    const { data: ent } = await sb.from('entries').select('desc').eq('id', s.entryId).eq('user_id', user.id).maybeSingle();
    if (ent?.desc?.includes('|||gcal:') && gcalIsConfigured()) {
      const gid = ent.desc.split('|||gcal:')[1];
      try {
        if (!_gcalToken || Date.now() >= _gcalTokenExpiry) await gcalPreAuth();
        if (_gcalToken) await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${gid}`, { method: 'DELETE', headers: { Authorization: `Bearer ${_gcalToken}` } });
      } catch (e) { console.warn('gcal undo:', e); }
    }
    if (s.sessionId) await sb.from('bike_sessions').delete().eq('id', s.sessionId);
    await sb.from('entries').delete().eq('id', s.entryId).eq('user_id', user.id);
    bikeLive.lastSaved = null; blMsg('Enregistrement annulé : entrée et séance supprimées.');
    showToast('Séance vélo annulée', 'info'); loadData(); blRender();
  } catch (e) { console.error(e); showToast('Annulation impossible : ' + e.message, 'error'); }
}
function renderBikeFavsInModal() {
// #bike-advanced, jamais #walk-advanced : ce dernier contient le formulaire
// statique de la marche (itinéraire, durée custom...) — un innerHTML dessus
// le détruisait pour le reste de la session (bug du 23/08/2026).
const el = document.getElementById('bike-advanced');
el.style.display = 'block';
const listHTML = bikeFavorites.length ? bikeFavorites.map((f, i) => `<div class="sport-fav-item" data-idx="${i}" style="display:flex;align-items:center;gap:6px;cursor:default;">
<span class="drag-handle" style="cursor:grab;color:var(--muted);font-size:18px;padding:0 4px;touch-action:none;">⠿</span>
<div style="flex:1;cursor:pointer;" onclick="loadBikeFav(${i})">
<div class="sport-fav-name"><i data-lucide="star" class="lc-icon-sm"></i> ${escHtml(f.name)}</div>
<div class="sport-fav-meta">${f.speed} km/h · ${f.duration} min · ~${f.kcal} kcal</div>
</div>
<div class="food-item-actions">
<button class="food-btn" onclick="event.stopPropagation();editBikeFav(${i})"><i data-lucide="pencil" class="lc-icon-sm"></i></button>
<button class="food-btn danger icon-x-btn" onclick="event.stopPropagation();deleteBikeFav(${i})">✕</button>
</div>
</div>`).join('') : '';
el.innerHTML = `<button type="button" onclick="backToSportPicker()" style="background:none;border:none;color:var(--muted);font-size:12px;font-weight:600;cursor:pointer;padding:2px 4px 10px;display:inline-flex;align-items:center;gap:4px;touch-action:manipulation;">← Retour</button>
<div class="sport-fav-section" style="margin-bottom:10px;" id="bike-favs-drag-list">
<div class="sport-fav-title"><i data-lucide="star" class="lc-icon-sm"></i> Sorties favorites</div>
${listHTML}
</div>
<button class="walk-fav-btn" onclick="saveBikeFav()"><i data-lucide="star" class="lc-icon-sm"></i> Sauvegarder cette sortie</button>`;
initTouchReorder(el, bikeFavorites, () => { saveSettingsLocal(); pushSettingsRemote(); renderBikeFavsInModal(); });
}
function loadBikeFav(i) {
const f = bikeFavorites[i];
if (!f) return;
setBikeMode('speed');
currentWalkFavName = f.name;
document.getElementById('in-qty').value = f.duration;
document.getElementById('in-kcal').value = f.speed;
recalc();
}
function deleteBikeFav(i) { bikeFavorites.splice(i, 1); markEmptied('bike_favorites', bikeFavorites); saveSettingsLocal(); pushSettingsRemote(); renderBikeFavsInModal(); renderSportFavsQuick(); refreshSportFavsModal(); }
function saveBikeFav() {
// La structure des favoris vélo ({name, speed, duration, kcal}) ne sait représenter que le mode
// "Vitesse" — en mode "Kcal machine", #in-kcal (la vitesse) est masqué et jamais renseigné : sans
// ce garde-fou, le favori était silencieusement enregistré avec la valeur par défaut du champ
// caché (18 km/h), sans aucun rapport avec les kcal machine/correction réellement saisis.
if (currentBikeMode === 'machine') { showToast('Passe en mode "Vitesse" pour sauvegarder cette sortie en favori.', 'error'); return; }
const name = prompt("Nom de cette sortie :", "Sortie vélo");
if (!name) return;
const spd = parseFloat(document.getElementById('in-kcal').value) || 18;
const dur = parseInt(document.getElementById('in-qty').value) || 40;
const kcal = calcBikeKcal(spd, dur);
bikeFavorites.unshift({ name, speed: spd, duration: dur, kcal });
saveSettingsLocal(); pushSettingsRemote();
renderBikeFavsInModal();
}
function onWalkSpeedInput() {
  const distVal = document.getElementById('in-distance').value;
  const dist = parseFloat(distVal.replace(',', '.').replace(/[^\d.]/g, '')) || 0;
  if (dist > 0) {
    // Distance was manually set — recalc duration from distance + new speed
    onWalkDistInput(distVal);
  } else {
    // No distance set — recalc distance from duration + new speed
    recalc();
  }
}

function onWalkDistInput(val) {
  // Parse distance (accept "3.5", "3.5 km", "3,5")
  const dist = parseFloat(val.replace(',', '.').replace(/[^\d.]/g, '')) || 0;
  if (!dist) return;
  const spd = parseFloat(document.getElementById('in-speed').value) || WALK_DEFAULT_SPEED;
  // Recalculate duration from distance and speed
  const durMin = Math.round(dist / spd * 60);
  document.getElementById('in-qty').value = durMin;
  document.getElementById('in-kcal').value = calcWalkKcalH(spd);
  document.getElementById('calc-res').textContent = calcWalkKcal(spd, durMin) + ' kcal';
  document.getElementById('calc-sub').textContent = `${spd} km/h · ${calcWalkKcalH(spd)} kcal/h (${getCurrentWeight()}kg)`;
}

// ── Écran quantité de modal-add (lot A3, audit ajout d'aliment du 07/12/2026) ──
// Aliments seulement (Boissons et Sport gardent leur formulaire : hors périmètre de l'audit).
// .add-food : stepper −/+ autour de la qté, totaux P/G/L en direct, Kcal/100 et macros/100
// repliés dans « Détails ». .add-picking : rien de choisi -> seuls recherche + fréquents sont
// visibles (le formulaire à 0 kcal et le bouton Ajouter n'avaient pas de sens avant un choix).
function _isAddFood() { return currentCat !== 'Sport' && currentCat !== 'Boissons'; }
function _setAddLayout(picking) {
  const sheet = document.querySelector('#modal-add .modal-sheet');
  const food = _isAddFood();
  sheet.classList.toggle('add-food', food);
  sheet.classList.toggle('add-picking', food && picking);
  // Kcal/100 dans « Détails » pour un aliment ; à côté de la qté sinon (Kcal/heure, vitesse du vélo…).
  const kcalBox = document.getElementById('in-kcal-box');
  const target = document.getElementById(food ? 'add-details-body' : 'qty-grid');
  if (kcalBox.parentElement !== target) target.appendChild(kcalBox);
  // En modification (« Plus de champs »), on vient justement corriger ces valeurs : déplié.
  document.getElementById('add-details').open = food && !picking;
}
// Appelée par fillFood()/fillFoodWithUnit() : un aliment vient d'être choisi -> formulaire + focus qté.
function _addFormReady() {
  const sheet = document.querySelector('#modal-add .modal-sheet');
  if (!sheet.classList.contains('add-food') || !document.getElementById('modal-add').classList.contains('open')) return;
  sheet.classList.remove('add-picking');
  if (editingId) return;
  setTimeout(() => { const qi = document.getElementById('in-qty'); if (qi && qi.offsetParent) { qi.focus(); qi.select(); } }, 300);
}
// Recherche vidée -> retour à la liste (sans garder les kcal de l'aliment précédent).
function _addBackToPicking() {
  if (editingId || !_isAddFood()) return;
  const sheet = document.querySelector('#modal-add .modal-sheet');
  if (sheet.classList.contains('add-picking')) return;
  sheet.classList.add('add-picking');
  document.getElementById('in-kcal').value = '';
  ['in-p', 'in-g', 'in-l'].forEach(id => { document.getElementById(id).value = '0'; });
  _currentFoodUnit = null;
  document.getElementById('label-qty').textContent = 'Quantité (g)';
  document.getElementById('in-qty').value = '100';
  document.getElementById('add-details').open = false;
  recalc();
}
// Aliment absent des bases : saisie libre du nom, des kcal et macros pour 100 g.
function _addManual() {
  document.querySelector('#modal-add .modal-sheet').classList.remove('add-picking');
  document.getElementById('add-details').open = true;
  document.getElementById('search-results').style.display = 'none';
  const d = document.getElementById('in-desc');
  (d.value.trim() ? document.getElementById('in-kcal') : d).focus();
}
function _addStep(sign) {
  const inp = document.getElementById('in-qty');
  const step = _currentFoodUnit ? 1 : 10; // 10 g, ou 1 portion / cuillère
  const q = parseFloat((inp.value || '').replace(',', '.')) || 0;
  inp.value = Math.max(0, Math.round((q + sign * step) * 10) / 10);
  haptic(6);
  recalc();
}
// Totaux P/G/L de la qté saisie (mêmes arrondis que submitEntry) + rappel des kcal/100 dans « Détails ».
function _addRecalcTotals(effectiveG) {
  const el = document.getElementById('add-totals'); if (!el) return;
  const f = effectiveG / 100;
  const t = id => String(round1((parseFloat(document.getElementById(id).value) || 0) * f)).replace('.', ',');
  el.innerHTML = `<span class="prot">Prot. ${t('in-p')} g</span><span class="gluc">Gluc. ${t('in-g')} g</span><span class="lip">Lip. ${t('in-l')} g</span>`;
  const raw = document.getElementById('in-kcal').value.trim();
  document.getElementById('add-details-sum').textContent = raw === '' ? 'Détails (kcal et macros pour 100 g)' : `Détails · ${String(raw).replace('.', ',')} kcal / 100 g`;
}
function recalc() {
const q = parseFloat(document.getElementById('in-qty').value) || 0;
const raw = parseFloat(document.getElementById('in-kcal').value) || 0;
if (currentCat === 'Sport' && currentBikeMode === 'machine' && document.getElementById('in-desc').value.trim().toLowerCase() === 'vélo') {
  const machineKcal = parseFloat(document.getElementById('in-bike-machine-kcal').value) || 0;
  const correction = parseFloat(document.getElementById('in-bike-correction').value) || 0;
  bikeMachineKcalPerHour = (machineKcal > 0 && q > 0) ? Math.round(machineKcal * (1 - correction / 100) / (q / 60)) : 0;
}
const k = getEffectiveKcal();
const isSport = currentCat === 'Sport', isDrink = currentCat === 'Boissons';
const desc = document.getElementById('in-desc').value.trim().toLowerCase();
// For custom units, convert qty to grams for kcal calculation
const effectiveG = (_currentFoodUnit && !isSport) ? q * _currentFoodUnit.unitG : q;
// For beers in cl: convert to ml (×10) then to per-100ml factor
const effectiveMl = (isDrink && _currentDrinkUnit === 'cl') ? q * 10 : effectiveG;
const isBikeMachine = isSport && desc === 'vélo' && currentBikeMode === 'machine';
const total = isBikeMachine ? getBikeMachineAdjustedKcal() : (isSport ? Math.round(k * (q / 60)) : Math.round(k * (effectiveMl / 100)));
document.getElementById('calc-res').textContent = total + ' kcal';
if (!isSport && !isDrink) _addRecalcTotals(effectiveG);
if (isSport && desc === 'marche' && currentWalkMode === 'simple') {
const spd = parseFloat(document.getElementById('in-speed').value) || WALK_DEFAULT_SPEED, dist = round1(spd * (q / 60));
document.getElementById('in-distance').value = dist + ' km';
document.getElementById('calc-sub').textContent = `${spd} km/h · ${k} kcal/h (${getCurrentWeight()}kg)`;
} else if (isSport && desc === 'vélo') {
if (currentBikeMode === 'machine') {
  const correction = parseFloat(document.getElementById('in-bike-correction').value) || 0;
  document.getElementById('calc-sub').textContent = q > 0 ? `Correction −${correction}% · ${k} kcal/h` : `Correction −${correction}%`;
} else {
  document.getElementById('calc-sub').textContent = `${raw || 0} km/h · ${k} kcal/h (${getCurrentWeight()}kg)`;
}
} else if (isSport && desc === 'marche') {
const spd = parseFloat(document.getElementById('in-speed').value) || WALK_DEFAULT_SPEED;
document.getElementById('calc-sub').textContent = `${spd} km/h · ${k} kcal/h (${getCurrentWeight()}kg)`;
} else {
document.getElementById('in-distance').value = '—';
if (_currentFoodUnit) {
  document.getElementById('calc-sub').textContent = `pour ${q} ${_currentFoodUnit.label} (≈${Math.round(effectiveG)}g)`;
} else if (isDrink && _currentDrinkUnit === 'cl') {
  document.getElementById('calc-sub').textContent = `pour ${q}cl (${q*10}ml)`;
} else {
  document.getElementById('calc-sub').textContent = isSport ? `pour ${q} min` : (isDrink ? `pour ${q}ml` : `pour ${q}g`);
}
}
}
function getEffectiveKcal() {
const raw = parseFloat(document.getElementById('in-kcal').value) || 0;
const desc = document.getElementById('in-desc').value.trim().toLowerCase();
if (currentCat === 'Sport' && desc === 'marche') { const spd = parseFloat(document.getElementById('in-speed').value) || WALK_DEFAULT_SPEED; return calcWalkKcalH(spd); }
if (currentCat === 'Sport' && desc === 'vélo') { return currentBikeMode === 'machine' ? bikeMachineKcalPerHour : calcBikeKcalH(raw); }
return raw;
}
function editEntry(id) {
// _savedScrollY déjà sauvegardé dans showEntryDetail ou openModal
id = parseInt(id) || id; // Supabase retourne des numbers, dataset retourne des strings
const entry = currentEntries.find(e => e.id === id || String(e.id) === String(id));
if (!entry) return;
// Repartir d'un formulaire propre avant de le repeupler avec l'entrée à modifier : editEntry()
// avait sa propre logique de reset partielle, divergente de resetModalForm() (utilisée par le
// flux d'ajout "+"), et oubliait des champs spécifiques Sport (onglets vélo, itinéraire marche...).
// Un résidu de saisie précédente (ex. mode "Kcal machine" du vélo resté affiché/actif) pouvait
// alors apparaître sur une entrée sans rapport (bug remonté : une entrée Boisson/repas affichant
// des champs "calories vélo").
resetModalForm();
editingId = entry.id;
currentCat = entry.category;
_setAddLayout(false);
const isSport = entry.type === 'burn', isDrink = entry.category === 'Boissons';
// La note d'ingrédients IA ("nom (qté)||ingr → kcal | … | TOTAL") est mise de côté puis
// réattachée par submitEntry() (mise à l'échelle si qté/kcal changent) : avant, l'enregistrement
// réécrivait desc = "nom (qté)" et la note était perdue (audit du 07/12/2026, bug 1).
const _descParts = (entry.desc || '').split('||');
const rawD = _descParts[0];
_editingNote = _descParts[1] ? { note: _descParts[1], val: entry.val || 0 } : null;
const qtyMatch = rawD.match(/(\d+(?:[.,]\d+)?)\s*(min|g|ml)/i);
// Boisson : "Bière 6° · 2 pintes (100cl)" -> nom "Bière 6°", unité cl/ml, nombre de portions. Sans ça, le nom
// gardait "· 2 pintes" (dupliqué à l'enregistrement) et la quantité en cl était relue comme des ml (kcal/100 ×10).
const drinkM = isDrink ? rawD.match(/^(.*?)(?:\s*·\s*(\d+(?:[.,]\d+)?)\s+[^·(]+?)?\s*\((\d+(?:[.,]\d+)?)\s*(cl|ml)\)\s*$/i) : null;
const drinkIsCl = !!drinkM && drinkM[4].toLowerCase() === 'cl';
const cleanLabel = (drinkM ? drinkM[1] : rawD.replace(/\s*\(.*$/, '')).trim();
let qty;
// Priority: stored qty column > parsed from desc > default_qty from base > fallback
if (entry.qty != null) {
  qty = entry.qty;
} else if (qtyMatch) {
  qty = parseFloat(qtyMatch[1]);
} else if (isSport) {
  qty = 30;
} else {
  const matchedFood = customFoods.find(f => f.name.toLowerCase() === cleanLabel.toLowerCase());
  qty = matchedFood?.default_qty || 100;
}
if (_editingNote) _editingNote.qty = qty;
document.getElementById('modal-title').textContent = isSport ? 'Modifier activité' : 'Modifier entrée';
_currentDrinkUnit = drinkIsCl ? 'cl' : 'ml';
document.getElementById('label-qty').textContent = isSport ? 'Durée (min)' : (isDrink ? (drinkIsCl ? 'Total (cl)' : 'Quantité (ml)') : 'Quantité (g)');
document.getElementById('label-kcal').textContent = isSport ? 'Kcal / heure' : 'Kcal / 100';
document.getElementById('macro-fields').style.display = (isSport || isDrink) ? 'none' : 'grid';
document.getElementById('saved-meal-link').style.display = 'none';
document.getElementById('fav-link-btn').style.display = 'none';
document.getElementById('scanner-btn').style.display = 'none';
document.getElementById('ai-btn').style.display = 'none';
document.getElementById('speed-row').style.display = 'none';
document.getElementById('walk-advanced').style.display = 'none';
document.getElementById('bike-advanced').style.display = 'none';
document.getElementById('sport-favs-section').style.display = 'none';
document.getElementById('in-qty').value = qty;
document.getElementById('in-desc').value = cleanLabel;
if (isSport) {
const ll = cleanLabel.toLowerCase().replace('🚶', '').replace('🚴', '').trim();
const perHour = qty > 0 ? Math.round(entry.val / (qty / 60)) : 0;
if (ll.includes('marche') || ll.includes('trajet') || ll.includes('→') || ll.includes('⇄')) {
const spdMatch = rawD.match(/(\d+(?:[.,]\d+)?)\s*km\/h/);
const spd = spdMatch ? parseFloat(spdMatch[1]) : 5;
document.getElementById('in-desc').value = 'Marche';
document.getElementById('speed-row').style.display = 'grid';
document.getElementById('in-speed').value = spd;
document.getElementById('in-kcal').value = calcWalkKcalH(spd);
// Un trajet nommé (favori ou itinéraire multi-étapes, ex. "Domicile → Bureau") a un libellé
// ≠ "Marche" pur — le préserver via currentWalkFavName/currentWalkMode/currentRouteData, sinon
// submitEntry() (sa condition `currentWalkMode === 'route' && currentRouteData`, voir plus bas)
// retombe dans la branche générique et aplatit irréversiblement le trajet en
// "Marche (Qmin · Dkm · Skm/h)" dès qu'on enregistre, perdant le nom d'origine.
if (ll !== 'marche') {
const distMatch = rawD.match(/(\d+(?:[.,]\d+)?)\s*km(?!\/h)/);
const dist = distMatch ? parseFloat(distMatch[1].replace(',', '.')) : round1(spd * (qty / 60));
currentWalkFavName = cleanLabel.replace(/^🚶\s*/, '').trim();
currentWalkMode = 'route';
currentRouteData = { distance: dist };
} else {
currentWalkFavName = '';
currentWalkMode = 'simple';
currentRouteData = null;
}
} else if (ll.includes('vélo')) {
document.getElementById('in-desc').value = 'Vélo';
document.getElementById('bike-mode-tabs').style.display = 'grid';
renderBikeFavsInModal();
// Deux modes possibles à la création (voir selectBikeMode()/setBikeMode()) : "machine" (calories
// affichées par le vélo + correction) ou "vitesse". editEntry() doit rouvrir le bon onglet et
// préremplir ses champs, sinon on retombe toujours en mode vitesse même pour une entrée créée en
// mode "calories estimées" (bug remonté : impossible de revoir/corriger ces calories à l'édition).
const machineMatch = rawD.match(/(\d+(?:[.,]\d+)?)\s*kcal machine.*?(\d+(?:[.,]\d+)?)\s*kcal ajust/i);
if (machineMatch) {
const machineKcal = parseFloat(machineMatch[1].replace(',', '.'));
const adjustedKcal = parseFloat(machineMatch[2].replace(',', '.'));
const correction = machineKcal > 0 ? Math.round((1 - adjustedKcal / machineKcal) * 100) : (parseFloat(localStorage.getItem('bt_bike_correction')) || 25);
document.getElementById('in-bike-machine-kcal').value = machineKcal;
document.getElementById('in-bike-correction').value = correction;
// Durée optionnelle en mode machine : pas de "Xmin" dans le libellé -> champ laissé vide
// (sinon editEntry() y mettait la durée Sport par défaut de 30 min, inventée).
if (!/\d\s*min/i.test(rawD)) document.getElementById('in-qty').value = '';
setBikeMode('machine');
} else {
const spdMatch = rawD.match(/(\d+(?:[.,]\d+)?)\s*km\/h/);
const spd = spdMatch ? parseFloat(spdMatch[1]) : 18;
document.getElementById('label-kcal').textContent = 'Vitesse (km/h)';
document.getElementById('in-kcal').value = spd;
document.getElementById('in-bike-correction').value = localStorage.getItem('bt_bike_correction') || '25';
setBikeMode('speed');
}
} else { document.getElementById('in-kcal').value = perHour; }
document.getElementById('in-p').value = '0';
document.getElementById('in-g').value = '0';
document.getElementById('in-l').value = '0';
} else {
const qtyBase = drinkIsCl ? qty * 10 : qty; // quantité en ml (ou g) pour les valeurs /100
const per100 = qtyBase > 0 ? Math.round(entry.val / (qtyBase / 100)) : 0;
document.getElementById('in-kcal').value = per100;
document.getElementById('in-p').value = round1((entry.prot || 0) / (qtyBase / 100));
document.getElementById('in-g').value = round1((entry.gluc || 0) / (qtyBase / 100));
document.getElementById('in-l').value = round1((entry.lip || 0) / (qtyBase / 100));
if (drinkM) {
  const portions = parseFloat((drinkM[2] || '1').replace(',', '.')) || 1;
  const dose = Math.round(qty / portions * 10) / 10;
  _drinkPortionQty = dose;
  document.getElementById('in-portions').value = portions;
  document.getElementById('in-portion-unit').value = dose;
  document.getElementById('label-portion-unit').textContent = drinkIsCl ? 'Dose (cl)' : 'Dose (ml)';
  document.getElementById('drink-portions-row').style.display = 'grid';
}
}
document.getElementById('submit-btn').textContent = 'Enregistrer';
// Formulaire « Plus de champs » (audit du 07/12/2026, L3) : date de l'entrée pré-remplie (le
// champ restait vide « jj/mm/aaaa »), feuille à la hauteur de son contenu (.edit-fit, plus de
// grand vide), un seul moyen de fermer (×) et focus sur la quantité.
const _dateIn = document.getElementById('in-entry-date');
_dateIn.value = entry.date || journalDateStr();
_dateIn.style.color = 'var(--text)';
document.querySelector('#modal-add .modal-sheet').classList.add('edit-fit');
document.getElementById('search-results').style.display = 'none';
recalc();
document.getElementById('modal-add').classList.add('open');
setTimeout(() => { const qi = document.getElementById('in-qty'); if (qi && qi.offsetParent) { qi.focus(); qi.select(); } }, 300);
// openModal() pose ces deux états à l'ouverture (voir plus bas) — editEntry() rouvre le même
// modal-add par un autre chemin (souvent juste après _closeDetailPopup(), qui vient de RETIRER
// 'modal-open') et les oubliait : le FAB "+" restait visible/cliquable par-dessus le formulaire
// d'édition, et le scroll du fond (liste du journal) restait actif sous la modale.
document.body.classList.add('modal-open');
const _fabEdit = document.getElementById('fab-btn'); if (_fabEdit) _fabEdit.style.display = 'none';
}
let _editingNote = null; // { note, qty, val } de l'entrée en cours d'édition (voir editEntry)
// Recompose une note d'ingrédients au format lu par _parseNoteIngredients().
function _buildIngNote(ings) {
  const total = ings.reduce((s, i) => s + i.kcalTotal, 0);
  return ings.map(i => `${i.name} ${i.qty}${i.unit || 'g'} → ${i.kcalTotal}kcal · ${i.kcal100}kcal/100${i.unit || 'g'}`).join(' | ') + ` | TOTAL : ${total}kcal`;
}
// Met la note à l'échelle de la nouvelle qté / des nouvelles kcal ; inchangée si rien n'a bougé.
function _rescaleIngNote(orig, newQty, newVal) {
  const qtyR = orig.qty > 0 && newQty > 0 ? newQty / orig.qty : 1;
  const valR = orig.val > 0 ? newVal / orig.val : 1;
  if (Math.abs(qtyR - 1) < 1e-6 && Math.abs(valR - 1) < 1e-6) return orig.note;
  const ings = _parseNoteIngredients(orig.note);
  if (!ings.length) return orig.note;
  ings.forEach(i => {
    i.qty = Math.round(i.qty * qtyR);
    i.kcalTotal = Math.round(i.kcalTotal * valR);
    i.kcal100 = i.qty > 0 ? Math.round(i.kcalTotal / i.qty * 100) : i.kcal100;
  });
  // Arrondis : le dernier ingrédient absorbe l'écart pour que TOTAL = val enregistrée.
  const diff = newVal - ings.reduce((s, i) => s + i.kcalTotal, 0);
  if (diff) { const last = ings[ings.length - 1]; last.kcalTotal = Math.max(0, last.kcalTotal + diff); if (last.qty > 0) last.kcal100 = Math.round(last.kcalTotal / last.qty * 100); }
  return _buildIngNote(ings);
}
// Aligne la note IA (1 ingrédient) et la valeur enregistrée : val = round(kcal/100 × qté) pouvait
// différer d'1 kcal du TOTAL de la note (bug 4 de l'audit du 07/12/2026). Qté inchangée -> le total
// de la note fait foi ; qté modifiée -> la note est mise à l'échelle de la nouvelle valeur.
function _alignAINote(note, q, val) {
  const ings = note ? _parseNoteIngredients(note) : [];
  if (!ings.length) return { note, val };
  const sumQ = ings.reduce((s, i) => s + i.qty, 0), sumK = ings.reduce((s, i) => s + i.kcalTotal, 0);
  if (Math.abs(q - sumQ) < 0.5) return { note: _buildIngNote(ings), val: sumK };
  return { note: _rescaleIngNote({ note, qty: sumQ, val: sumK }, q, val), val };
}
let _isSubmitting = false;
async function submitEntry() {
if (_isSubmitting) return;
_isSubmitting = true;
const _submitBtn = document.getElementById('submit-btn');
const _submitBtnLabel = _submitBtn ? _submitBtn.textContent : '';
if (_submitBtn) { _submitBtn.disabled = true; _submitBtn.textContent = 'Ajout…'; }
try {
// Pré-autoriser Google Calendar depuis ce clic direct (avant tout await), sinon le popup est bloqué
const _isBikeClick = currentCat === 'Sport' && document.getElementById('in-desc').value.trim().toLowerCase() === 'vélo';
if (_isBikeClick && !editingId && gcalIsConfigured()) {
  try { await gcalPreAuth(); } catch(e) { console.warn('gcal pre-auth:', e); }
}
const { data: { user } } = await sb.auth.getUser();
if (!user) { _isSubmitting = false; return; }
const isSport = currentCat === 'Sport', isDrink = currentCat === 'Boissons';
const q = parseFloat(document.getElementById('in-qty').value) || 0;
const isBikeMachine = isSport && document.getElementById('in-desc').value.trim().toLowerCase() === 'vélo' && currentBikeMode === 'machine';
if (isBikeMachine && !(parseFloat(document.getElementById('in-bike-machine-kcal').value) > 0)) { showToast('Indique les kcal affichées sur le vélo.', 'error'); return; }
if (q <= 0 && !isBikeMachine) { showToast('Indique une quantité ou une durée.', 'error'); return; }
// Nom tapé sans choisir de résultat → kcal/100 vide → entrée à 0 kcal enregistrée sans le dire
// (audit ajout 07/12/2026). « 0 » saisi explicitement (eau, café…) reste accepté.
if (!isSport && !editingId && document.getElementById('in-kcal').value.trim() === '') {
  showToast('Choisis un aliment dans la liste, ou indique ses kcal / 100.', 'error');
  document.getElementById('add-details').open = true;
  document.getElementById('in-kcal').focus();
  return;
}
const rawKcal = parseFloat(document.getElementById('in-kcal').value) || 0;
// If a custom unit is active, convert qty to grams for macros/kcal calculation
const effectiveG = (_currentFoodUnit && !isSport) ? q * _currentFoodUnit.unitG : q;
const effectiveMlS = (isDrink && _currentDrinkUnit === 'cl') ? q * 10 : effectiveG;
const k = getEffectiveKcal();
const factor = isSport ? q / 60 : effectiveMlS / 100;
const val = isBikeMachine ? getBikeMachineAdjustedKcal() : Math.round(k * factor);
const p = parseFloat(document.getElementById('in-p').value) || 0;
const g = parseFloat(document.getElementById('in-g').value) || 0;
const l = parseFloat(document.getElementById('in-l').value) || 0;
// For description: show the user's unit if custom, otherwise default
const unitDisplay = isSport ? 'min' : (_currentFoodUnit ? _currentFoodUnit.label : (isDrink && _currentDrinkUnit === 'cl' ? 'cl' : (isDrink ? 'ml' : 'g')));
let descName = document.getElementById('in-desc').value.trim();
if (!descName) { document.getElementById('in-desc').focus(); return; }
let descFinal;
let bikeLabel = null;
if (isSport) {
const dl = descName.toLowerCase();
if (dl === 'marche' && currentWalkMode === 'route' && currentRouteData) {
const spd = parseFloat(document.getElementById('in-speed').value) || WALK_DEFAULT_SPEED;
const dist = currentRouteData.distance || round1(spd * (q / 60));
let label;
if (currentWalkFavName) {
  label = currentWalkFavName;
} else {
  let pts;
  if (currentRouteData.waypoints && currentRouteData.waypoints.length > 1) {
    // Use resolved addresses from geocoding
    pts = currentRouteData.waypoints;
  } else if (currentRouteData.steps && currentRouteData.steps.length > 0) {
    pts = currentRouteData.steps;
  } else {
    pts = [currentRouteData.from, currentRouteData.to];
  }
  // Aller-retour : la distance est déjà doublée (calcRoute()), mais le libellé n'affichait que
  // l'aller ("A → B") — on le marque par ⇄ ("A ⇄ B", ou "A → B → C ⇄" au-delà de 2 points).
  // Pas pour un favori nommé (branche au-dessus) : son nom dit déjà "Aller-retour …".
  if (currentRouteData.roundtrip) {
    label = pts.length === 2 ? pts.join(' ⇄ ') : `${pts.join(' → ')} ⇄`;
  } else {
    label = pts.join(' → ');
  }
}
descFinal = `🚶 ${label} (${q}min · ${dist}km · ${spd}km/h)`;
} else if (dl === 'marche') {
const spd = parseFloat(document.getElementById('in-speed').value) || WALK_DEFAULT_SPEED;
const dist = round1(spd * (q / 60));
descFinal = `🚶 Marche (${q}min · ${dist}km · ${spd}km/h)`;
} else if (dl === 'vélo') {
const label = currentWalkFavName ? `${currentWalkFavName}` : descName;
bikeLabel = label;
if (currentBikeMode === 'machine') {
  const machineKcal = parseFloat(document.getElementById('in-bike-machine-kcal').value) || 0;
  descFinal = `🚴 ${label} (${q > 0 ? `${q}min · ` : ''}${machineKcal}kcal machine → ${val}kcal ajusté)`;
} else {
  const spd = rawKcal;
  const dist = round1(spd * (q / 60));
  descFinal = `🚴 ${label} (${q}min · ${dist}km · ${spd}km/h)`;
}
} else { descFinal = `${descName} (${q}min)`; }
} else if (isDrink && _drinkPortionQty) {
// Drink with portions — build smart description
const portions = parseFloat(document.getElementById('in-portions').value) || 1;
const doseQty = _drinkPortionQty;
const unit = _currentDrinkUnit === 'cl' ? 'cl' : 'ml';
// Determine portion name from dose
function drinkPortionName(doseVal, unitName) {
  if (unitName === 'cl') {
    if (doseVal <= 4) return 'shot';
    if (doseVal <= 15) return 'verre';
    if (doseVal <= 20) return 'demi-verre';
    if (doseVal <= 27) return 'demi';
    if (doseVal <= 35) return 'canette';
    if (doseVal <= 55) return 'pinte';
    return 'verre';
  } else {
    if (doseVal <= 40) return 'shot';
    if (doseVal <= 120) return 'verre';
    if (doseVal <= 200) return 'grand verre';
    return 'verre';
  }
}
const portionName = drinkPortionName(doseQty, unit);
const portionsStr = portions === 1
  ? `1 ${portionName}`
  : `${portions} ${portionName}${portions > 1 ? 's' : ''}`;
descFinal = `${descName} · ${portionsStr} (${q}${unit})`;
} else {
// Include qty in description for display
const unitLbl = _currentFoodUnit ? `${q} ${_currentFoodUnit.label === 'cac' ? 'c.café' : _currentFoodUnit.label === 'cas' ? 'c.soupe' : _currentFoodUnit.label}` : `${q}${unitDisplay}`;
descFinal = `${descName} (${unitLbl})`;
}
if (editingId && _editingNote) descFinal += '||' + _rescaleIngNote(_editingNote, q, Math.round(val));
const payload = {
user_id: user.id,
type: isSport ? 'burn' : 'food',
category: currentCat,
desc: descFinal,
val: Math.round(val),
prot: Math.round(p * factor * 10) / 10,
gluc: Math.round(g * factor * 10) / 10,
lip: Math.round(l * factor * 10) / 10,
qty: isSport ? null : q,
kcal_100: isSport ? null : parseFloat(document.getElementById('in-kcal').value) || null,
date: document.getElementById('in-entry-date').value || journalDateStr()
};
let error = null, insertedEntryId = null;
if (editingId) { const res = await sb.from('entries').update(payload).eq('id', editingId).eq('user_id', user.id); error = res.error; }
else { const res = await sb.from('entries').insert([payload]).select('id').single(); error = res.error; insertedEntryId = res.data?.id || null; }
if (error) { console.error(error); showToast('Erreur : ' + error.message, 'error'); _isSubmitting = false; return; }
haptic(10);
// Ajout manuel d'une sortie vélo -> synchro Google Agenda (comme pour les favoris vélo)
if (!editingId && isSport && descName.trim().toLowerCase() === 'vélo') {
  const _bikeEntryDate = document.getElementById('in-entry-date').value || journalDateStr();
  await addBikeToGoogleCalendar(bikeLabel || descName, q, Math.round(val), strToDate(_bikeEntryDate), insertedEntryId);
}
// Naviguer vers la date de l'entrée si différente du jour affiché
const _entryDate = document.getElementById('in-entry-date').value;
if (_entryDate && _entryDate !== journalDateStr()) {
  journalDate = strToDate(_entryDate);
  localStorage.setItem('bt_journal_date', _entryDate);
  updateJournalDateUI();
}
// Ajout en série (audit ajout 07/12/2026) : un repas compte ~6 aliments — après un ajout
// d'aliment/boisson, on repart sur un formulaire vierge du même repas au lieu de fermer.
// Lu avant closeModal(), qui remet editingId à null (le toast disait toujours « Ajouté »).
const _wasEditing = !!editingId;
const _stayForNext = !_wasEditing && !isSport && insertedEntryId;
const _cat = currentCat;
closeModal();
if (_stayForNext) {
  openModal(_cat);
  const _sheet = document.querySelector('#modal-add .modal-sheet'); if (_sheet) _sheet.scrollTop = 0;
}
loadData();
if (currentPage === 'bilan') loadBilan();
if (_stayForNext) showAddedUndoToast(descName, insertedEntryId);
else showToast(_wasEditing ? 'Modification enregistrée.' : 'Ajouté au journal.', 'success');
} finally {
_isSubmitting = false;
if (_submitBtn) { _submitBtn.disabled = false; _submitBtn.textContent = _submitBtnLabel || 'Ajouter'; }
}
}
function getMealEntries(cat) { return currentEntries.filter(e => e.type === 'food' && e.category === cat); }
function cloneRecipeItem(entry) {
const p = parseDesc(entry.desc);
// parseDesc() (maintenant corrigée) couvre g/ml/cl ; pour une unité personnalisée qu'elle ne
// reconnaît pas (cuillères...), se rabattre sur la colonne `qty` stockée en base plutôt que sur
// un 100 par défaut sans rapport — même priorité que editEntry() (voir son commentaire "stored
// qty column > parsed from desc > default").
const qty = p.qty || entry.qty || 100;
return {
id: Date.now() + Math.random(),
desc: p.label,
qty,
kcal100: Math.round(entry.val / (qty / 100)),
prot100: round1((entry.prot || 0) / (qty / 100)),
gluc100: round1((entry.gluc || 0) / (qty / 100)),
lip100: round1((entry.lip || 0) / (qty / 100)),
val: entry.val,
prot: entry.prot || 0,
gluc: entry.gluc || 0,
lip: entry.lip || 0
};
}
function recipeTotals(items) {
return items.reduce((a, i) => ({
kcal: a.kcal + (i.val || 0),
prot: a.prot + (i.prot || 0),
gluc: a.gluc + (i.gluc || 0),
lip: a.lip + (i.lip || 0)
}), { kcal: 0, prot: 0, gluc: 0, lip: 0 });
}
function openLinkMealModal(cat) {
recipePickerTargetCategory = cat;
const items = getMealEntries(cat);
document.getElementById('recipe-link-title').textContent = `Ajouter ${cat} à une recette`;
const box = document.getElementById('recipe-link-content');
if (!items.length) {
box.innerHTML = `<div class="recipe-link-card">
<div class="recipe-name">${cat}</div>
<div class="recipe-meta">Aucun aliment.</div>
</div>`;
document.getElementById('modal-recipe-link').classList.add('open');
return;
}
const t = recipeTotals(items.map(cloneRecipeItem));
box.innerHTML = `<div class="recipe-link-card">
<div class="recipe-name">${cat}</div>
<div class="recipe-meta">${items.length} ingrédient(s) · ${Math.round(t.kcal)} kcal · ${round1(t.prot)}&nbsp;g P · ${round1(t.gluc)}&nbsp;g G · ${round1(t.lip)}&nbsp;g L</div>
<div class="recipe-items">${items.map(i => `• ${escHtml(i.desc)}`).join('<br>')}</div>
<div class="recipe-actions">
<button class="recipe-btn primary" onclick="openRecipePickerForCategory('${esc(cat)}')">Ajouter à une recette existante</button>
<button class="recipe-btn" onclick="createRecipeFromCategory('${esc(cat)}')">Créer nouvelle recette</button>
</div>
</div>`;
document.getElementById('modal-recipe-link').classList.add('open');
}
function closeRecipeLinkModal() { document.getElementById('modal-recipe-link').classList.remove('open'); }
function openRecipePickerForCategory(cat) { recipePickerTargetCategory = cat; closeRecipeLinkModal(); renderRecipePicker(); document.getElementById('modal-recipe-picker').classList.add('open'); }
function closeRecipePicker() { document.getElementById('modal-recipe-picker').classList.remove('open'); }
let _recipePickerFromAdd = false;
function openRecipePickerToAdd() {
  recipePickerTargetCategory = currentCat;
  _recipePickerFromAdd = true;
  const inp = document.getElementById('recipe-picker-search');
  if (inp) inp.value = '';
  const clr = document.getElementById('recipe-picker-search-clear');
  if (clr) clr.style.display = 'none';
  renderRecipePicker(true);
  document.getElementById('modal-recipe-picker').classList.add('open');
  // Pas d'auto-focus ici (retiré le 06/09/2026) : contrairement aux autres sheets, ce picker
  // n'était pas dans SHEETS_TO_LIFT (voir plus bas) — le clavier ouvert automatiquement
  // écrasait la quasi-totalité de l'écran sans que le sheet soit remonté au-dessus, ne
  // laissant qu'une bande minuscule pour voir la liste de recettes (bug remonté 06/09/2026).
  // Le champ reste utilisable au tap ; ajouté aussi à SHEETS_TO_LIFT par cohérence si
  // l'utilisateur tape volontairement dedans.
}
function clearRecipePickerSearch() {
  const inp = document.getElementById('recipe-picker-search');
  if (inp) { inp.value = ''; renderRecipePicker(_recipePickerFromAdd); inp.focus(); }
}
function renderRecipePicker(fromAdd = false) {
_recipePickerFromAdd = fromAdd;
const el = document.getElementById('recipe-picker-list');
const searchEl = document.getElementById('recipe-picker-search');
const clearBtn = document.getElementById('recipe-picker-search-clear');
const raw = searchEl ? searchEl.value.trim() : '';
const q = normalize(raw);
if (clearBtn) clearBtn.style.display = raw ? 'block' : 'none';
if (!savedRecipes.length) {
el.innerHTML = `<div class="recipe-card">
<div class="recipe-name">Aucune recette</div>
<div class="recipe-meta">Crée d'abord une recette dans Recettes.</div>
</div>`;
return;
}
const sorted = [...savedRecipes].sort((a,b)=>a.name.localeCompare(b.name,'fr',{sensitivity:'base'}));
const filtered = q ? sorted.filter(r => matchWords(r.name, q)) : sorted;
if (!filtered.length) {
  el.innerHTML = `<div class="recipe-card" style="text-align:center;padding:20px;">
<div style="font-size:24px;margin-bottom:8px;">🔍</div>
<div class="recipe-name" style="font-size:13px;">Aucune recette pour "${raw}"</div>
</div>`;
  return;
}
el.innerHTML = filtered.map(r => `<div class="recipe-card clickable" onclick="openRecipeEditorEdit('${r.id}')">
<div class="recipe-name">${hl(r.name, raw)} <i data-lucide="pencil" class="lc-icon-sm recipe-edit-hint"></i></div>
<div class="recipe-meta">${r.items.length} ing. · ${Math.round(r.totalKcal)} kcal · ${round1(r.totalProt)}&nbsp;g P · ${round1(r.totalGluc)}&nbsp;g G · ${round1(r.totalLip)}&nbsp;g L</div>
<div class="recipe-items">${[...r.items].sort((a,b)=>a.desc.localeCompare(b.desc,'fr')).slice(0, 4).map(i => { const cd = i.desc.replace(/\s*\(\d+(?:[.,]\d+)?\s*(g|ml|cl)\)/gi,'').trim(); return `• ${cd} <span style='color:var(--muted);font-size:10px;'>(${i.qty}g)</span>`; }).join('<br>')}${r.items.length > 4 ? `<br>• …+${r.items.length - 4}` : ''}</div>
<div class="recipe-actions">
<button class="recipe-btn primary" onclick="event.stopPropagation();${fromAdd ? `addRecipeToCurrentMeal('${r.id}')` : `appendCategoryToRecipe('${r.id}')`}">Choisir</button>
<button class="recipe-btn danger" onclick="event.stopPropagation();deleteRecipe('${r.id}')">Supprimer</button>
</div>
</div>`).join('');
}
async function addRecipeToCurrentMeal(rid) {
const r = savedRecipes.find(r => r.id === rid);
if (!r) return;
closeRecipePicker();
closeModal();
const { data: { user } } = await sb.auth.getUser();
if (!user) return;
// Insérer l'entrée titre de la recette
console.log('Inserting recipe title:', r.name, 'cat:', currentCat, 'date:', journalDateStr());
const titleRes = await sb.from('entries').insert([{
user_id: user.id,
type: 'food',
category: currentCat,
desc: `📚 ${r.name}`,
val: 0,
prot: 0, gluc: 0, lip: 0,
date: journalDateStr()
}]);
console.log('Title insert result:', JSON.stringify(titleRes));
// Insérer les ingrédients
for (const item of r.items) {
const qty = item.qty || 100, f = qty / 100;
// item.desc peut déjà contenir la quantité entre parenthèses (ex. "Chou chinois (100g)",
// héritée du nom de l'aliment source lors de la création de la recette — voir
// renderRecipeBuilder/renderRecipePicker qui la nettoient déjà à l'affichage avec ce même
// regex). Sans ce nettoyage ici, l'entrée journal affichait la quantité en double, ex.
// "Chou chinois (100g) (100g)" (bug remonté 06/09/2026).
const cleanDesc = item.desc.replace(/\s*\(\d+(?:[.,]\d+)?\s*(g|ml|cl)\)/gi, '').trim();
await sb.from('entries').insert([{
user_id: user.id,
type: 'food',
category: currentCat,
desc: `${cleanDesc} (${qty}${currentCat === 'Boissons' ? 'ml' : 'g'})`,
val: Math.round((item.kcal100 || 0) * f),
prot: round1((item.prot100 || 0) * f),
gluc: round1((item.gluc100 || 0) * f),
lip: round1((item.lip100 || 0) * f),
date: journalDateStr()
}]);
}
showPage(localStorage.getItem('bt_current_page') || 'journal');
await loadData();
// Enable native scroll on search-results for Android
const srEl = document.getElementById('search-results');
if (srEl) {
  let _srStartY = 0, _srScrollTop = 0;
  srEl.addEventListener('touchstart', e => { _srStartY = e.touches[0].clientY; _srScrollTop = srEl.scrollTop; }, { passive: true });
  srEl.addEventListener('touchmove', e => {
    const dy = _srStartY - e.touches[0].clientY;
    srEl.scrollTop = _srScrollTop + dy;
  }, { passive: true });
}
// Init Google Places if key available
if (GMAPS_API_KEY) initGooglePlaces();
}
function appendCategoryToRecipe(rid) {
const r = savedRecipes.find(r => r.id === rid), items = getMealEntries(recipePickerTargetCategory);
if (!r || !items.length) return;
r.items.push(...items.map(cloneRecipeItem));
recomputeRecipe(r);
saveAndSyncRecipes();
closeRecipePicker();
renderRecipesPage();
}
function createRecipeFromCategory(cat) {
const items = getMealEntries(cat).map(cloneRecipeItem);
closeRecipeLinkModal();
openRecipeEditorNew(cat + ' du jour', items);
}
function openRecipeEditorNew(name = '', seed = []) {
editingRecipeId = null;
recipeBuilder = seed.map(i => ({ ...i, id: Date.now() + Math.random() }));
document.getElementById('re-name').value = name || document.getElementById('recipe-new-name').value.trim();
document.getElementById('recipe-editor-title').textContent = 'Nouvelle recette';
resetRecipeDraft();
renderRecipeBuilder();
document.getElementById('modal-recipe-editor').classList.add('open');
document.body.classList.add('modal-open');
}
function openRecipeEditorEdit(rid) {
const r = savedRecipes.find(r => r.id === rid);
if (!r) return;
editingRecipeId = r.id;
recipeBuilder = r.items.map(i => ({ ...i, id: Date.now() + Math.random() }));
document.getElementById('re-name').value = r.name;
document.getElementById('recipe-editor-title').textContent = 'Modifier la recette';
resetRecipeDraft();
renderRecipeBuilder();
document.getElementById('modal-recipe-editor').classList.add('open');
document.body.classList.add('modal-open');
}
function closeRecipeEditor() {
  document.getElementById('modal-recipe-editor').classList.remove('open');
  // openRecipeEditorNew()/openRecipeEditorEdit() posent 'modal-open' sur le body (masque le FAB,
  // bloque le scroll du fond) — jamais retiré ici avant ce fix : après la moindre utilisation de
  // l'éditeur de recette, la page Journal restait scrollée-bloquée et le bouton "+" masqué en
  // permanence, jusqu'à l'ouverture/fermeture fortuite d'une autre modale qui gère bien la classe.
  document.body.classList.remove('modal-open');
  _editingBuilderItemId = null;
  editingRecipeId = null;
  recipeBuilder = [];
  document.getElementById('re-name').value = '';
  document.getElementById('re-desc').value = '';
  document.getElementById('re-search-results').style.display = 'none';
  document.getElementById('re-search-results').innerHTML = '';
  const btn = document.querySelector('[onclick="addIngredientToRecipeBuilder()"]');
  if (btn) { btn.textContent = 'Ajouter cet ingrédient'; btn.style.background = ''; btn.style.color = ''; btn.style.borderColor = ''; }
}
function resetRecipeDraft() {
['re-desc', 're-kcal'].forEach(id => document.getElementById(id).value = '');
['re-p', 're-g', 're-l'].forEach(id => document.getElementById(id).value = '0');
document.getElementById('re-qty').value = '100';
document.getElementById('re-search-results').style.display = 'none';
document.getElementById('re-search-results').innerHTML = '';
recalcRecipeDraft();
}
function searchRecipeFood() { const v = document.getElementById('re-desc').value.trim(); if (!v) return; searchFood(v, 'recipe'); }
function onRecipeSearchInput() {
clearTimeout(recipeSearchDebounceTimer);
const v = document.getElementById('re-desc').value.trim();
if (!v) { const el = document.getElementById('re-search-results'); el.style.display = 'none'; el.innerHTML = ''; return; }
recipeSearchDebounceTimer = setTimeout(() => { searchFood(v, 'recipe'); }, 600);
}
function fillRecipeIngredient(n, k, pr, gl, lp, defQty) {
document.getElementById('re-desc').value = n;
document.getElementById('re-kcal').value = k;
document.getElementById('re-p').value = pr;
document.getElementById('re-g').value = gl;
document.getElementById('re-l').value = lp;
if (defQty) document.getElementById('re-qty').value = defQty;
document.getElementById('re-search-results').style.display = 'none';
recalcRecipeDraft();
}
function recalcRecipeDraft() {
const q = parseFloat(document.getElementById('re-qty').value) || 0, k = parseFloat(document.getElementById('re-kcal').value) || 0;
document.getElementById('re-calc').textContent = Math.round(k * (q / 100)) + ' kcal';
document.getElementById('re-calc-sub').textContent = `pour ${q}g/ml`;
}
function addIngredientToRecipeBuilder() {
const desc = document.getElementById('re-desc').value.trim(),
qty = parseFloat(document.getElementById('re-qty').value) || 0,
k = parseFloat(document.getElementById('re-kcal').value) || 0,
p = parseFloat(document.getElementById('re-p').value) || 0,
g = parseFloat(document.getElementById('re-g').value) || 0,
l = parseFloat(document.getElementById('re-l').value) || 0;
if (!desc || qty <= 0) return;
const f = qty / 100;
if (_editingBuilderItemId !== null) {
  // Update existing item
  const idx = recipeBuilder.findIndex(i => i.id === _editingBuilderItemId);
  if (idx >= 0) {
    recipeBuilder[idx] = { id: _editingBuilderItemId, desc, qty, kcal100: k, prot100: p, gluc100: g, lip100: l, val: Math.round(k*f), prot: round1(p*f), gluc: round1(g*f), lip: round1(l*f) };
  }
  _editingBuilderItemId = null;
  const btn = document.querySelector('[onclick="addIngredientToRecipeBuilder()"]');
  if (btn) { btn.textContent = 'Ajouter cet ingrédient'; btn.style.background = ''; btn.style.color = ''; btn.style.borderColor = ''; }
} else {
  recipeBuilder.push({ id: Date.now() + Math.random(), desc, qty, kcal100: k, prot100: p, gluc100: g, lip100: l, val: Math.round(k*f), prot: round1(p*f), gluc: round1(g*f), lip: round1(l*f) });
}
resetRecipeDraft();
renderRecipeBuilder();
}
function removeBuilderItem(id) { recipeBuilder = recipeBuilder.filter(i => i.id !== id); renderRecipeBuilder(); }
function renderRecipeBuilder() {
const el = document.getElementById('recipe-builder-list');
if (!recipeBuilder.length) { el.innerHTML = `<div class="recipe-card">${emptyStateHTML('list', 'Aucun ingrédient.', '16px')}</div>`; return; }
const t = recipeTotals(recipeBuilder);
el.innerHTML = `${recipeBuilder.map(i => {
  // Strip qty from desc to avoid double display e.g. "Ail (15g)"
  const cleanDesc = i.desc.replace(/\s*\(\d+(?:[.,]\d+)?\s*(g|ml|cl|min)\)/gi, '').trim();
  return `<div class="builder-item" style="cursor:pointer;" onclick="showCtxPopup(event,[{icon:'pencil',label:'Modifier',fn:'closeCtxPopup();editRecipeIngredient(${i.id})'},{icon:'trash-2',label:'Supprimer',fn:'closeCtxPopup();removeBuilderItem(${i.id})',danger:true}])">
<div class="builder-main">
<div class="builder-title">${cleanDesc} <span style="color:var(--accent);font-size:12px;font-weight:600;">${i.qty}&nbsp;g</span></div>
<div class="builder-sub">${i.val} kcal · ${round1(i.prot)}&nbsp;g P · ${round1(i.gluc)}&nbsp;g G · ${round1(i.lip)}&nbsp;g L</div>
</div>
</div>`;
}).join('')}
<div class="recipe-card">
<div class="recipe-name">Total</div>
<div class="recipe-items">${Math.round(t.kcal)} kcal · ${round1(t.prot)}&nbsp;g P · ${round1(t.gluc)}&nbsp;g G · ${round1(t.lip)}&nbsp;g L</div>
</div>`;
}
let _editingBuilderItemId = null;
function editRecipeIngredient(id) {
const item = recipeBuilder.find(i => i.id === id);
if (!item) return;
_editingBuilderItemId = id;
document.getElementById('re-desc').value = item.desc;
document.getElementById('re-qty').value = item.qty;
document.getElementById('re-kcal').value = item.kcal100;
document.getElementById('re-p').value = item.prot100;
document.getElementById('re-g').value = item.gluc100;
document.getElementById('re-l').value = item.lip100;
// Update button to show "Modifier"
const btn = document.querySelector('[onclick="addIngredientToRecipeBuilder()"]');
if (btn) { btn.textContent = '✓ Modifier l\'ingrédient'; btn.style.background = 'rgba(245,200,66,0.2)'; btn.style.color = 'var(--gold)'; btn.style.borderColor = 'rgba(245,200,66,0.3)'; }
recalcRecipeDraft();
// Scroll to form
document.getElementById('re-desc').scrollIntoView({ behavior: 'smooth', block: 'center' });
document.getElementById('re-qty').focus();
}
function recomputeRecipe(r) {
const t = recipeTotals(r.items);
r.totalKcal = Math.round(t.kcal);
r.totalProt = round1(t.prot);
r.totalGluc = round1(t.gluc);
r.totalLip = round1(t.lip);
}
async function saveAndSyncRecipes() { saveSettingsLocal(); await pushSettingsRemote(); }
let _isSavingRecipe = false;
async function saveRecipeFromBuilder() {
if (_isSavingRecipe) return;
const name = document.getElementById('re-name').value.trim();
if (!name || !recipeBuilder.length) { showToast('Nom + ingrédients requis.', 'error'); return; }
_isSavingRecipe = true;
try {
const payload = { id: editingRecipeId || String(Date.now()), name, items: recipeBuilder.map(({ id, ...r }) => r) };
recomputeRecipe(payload);
if (editingRecipeId) { const i = savedRecipes.findIndex(r => r.id === editingRecipeId); if (i >= 0) savedRecipes[i] = payload; }
else { savedRecipes.unshift(payload); }
await saveAndSyncRecipes();
closeRecipeEditor();
document.getElementById('recipe-new-name').value = '';
renderRecipesPage();
showToast('Recette enregistrée.', 'success');
} finally { _isSavingRecipe = false; }
}
async function deleteRecipe(rid) {
  if (!(await showConfirm('Supprimer cette recette ?', {danger:true}))) return;
  savedRecipes = savedRecipes.filter(r => r.id !== rid);
  markEmptied('recipes', savedRecipes);
  await saveAndSyncRecipes();
  renderRecipesPage();
}
function addRecipeToToday(rid, cat = 'Déjeuner') { currentCat = cat; addRecipeToCurrentMeal(rid); }
// Normalise une chaîne : minuscules + suppression des accents
// Surligne les occurrences de q dans text (insensible casse + accents)
// Retourne du HTML (fragments <mark> autour des correspondances) : le texte source, lui, est
// systématiquement passé par escHtml() avant concaténation, car il peut être un nom d'aliment/
// recette libre entré par l'utilisateur (ou par une source externe comme Open Food Facts) —
// sans ça, le texte en surbrillance rouvrait la même faille XSS stockée que celle corrigée
// ailleurs (voir escHtml() ci-dessus et l'audit de sécurité du 23/08/2026).
function hl(text, q) {
  if (!q) return escHtml(text);
  const nq = normalize(q);
  const nt = normalize(text);
  let result = '', i = 0;
  while (i < text.length) {
    const idx = nt.indexOf(nq, i);
    if (idx === -1) { result += escHtml(text.slice(i)); break; }
    result += escHtml(text.slice(i, idx))
      + '<mark style="background:rgba(91,127,255,0.25);color:var(--accent);border-radius:3px;padding:0 2px;">'
      + escHtml(text.slice(idx, idx + nq.length))
      + '</mark>';
    i = idx + nq.length;
  }
  return result;
}
function clearRecipeSearch() {
  const inp = document.getElementById('recipe-search');
  if (inp) { inp.value = ''; renderRecipesPage(); inp.focus(); }
}
function renderRecipesPage() {
const el = document.getElementById('recipes-list');
const searchEl = document.getElementById('recipe-search');
const clearBtn = document.getElementById('recipe-search-clear');
const countEl = document.getElementById('recipe-search-count');
const raw = searchEl ? searchEl.value.trim() : '';
const q = normalize(raw);
if (clearBtn) clearBtn.style.display = raw ? 'block' : 'none';
if (!savedRecipes.length) {
el.innerHTML = `<div class="recipe-card">
<div class="recipe-name">Aucune recette</div>
<div class="recipe-meta">Crée ta première recette.</div>
</div>`;
if (countEl) countEl.style.display = 'none';
return;
}
const sorted = [...savedRecipes].sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
// Filtre uniquement sur le nom, insensible aux accents et à la casse
const filtered = q ? sorted.filter(r => matchWords(r.name, q)) : sorted;
if (countEl) {
  if (q) {
    countEl.style.display = 'block';
    countEl.textContent = filtered.length === 0 ? 'Aucune recette trouvée.' : `${filtered.length} recette${filtered.length > 1 ? 's' : ''} trouvée${filtered.length > 1 ? 's' : ''}`;
  } else {
    countEl.style.display = 'none';
  }
}
if (!filtered.length) {
  el.innerHTML = `<div class="recipe-card" style="text-align:center;padding:24px;">
<div style="font-size:28px;margin-bottom:8px;">🔍</div>
<div class="recipe-name" style="font-size:14px;">Aucune recette pour "${raw}"</div>
<div class="recipe-meta">Essaie un autre mot.</div>
</div>`;
  return;
}
el.innerHTML = filtered.map(r => {
const ingredientItems = [...r.items].sort((a,b)=>a.desc.localeCompare(b.desc,'fr'));
const displayItems = ingredientItems.slice(0, 4);
const moreCount = r.items.length - displayItems.length;
return `<div class="recipe-card clickable" onclick="openRecipeEditorEdit('${r.id}')">
<div class="recipe-name">${hl(r.name, raw)} <i data-lucide="pencil" class="lc-icon-sm recipe-edit-hint"></i></div>
<div class="recipe-meta">${r.items.length} ing. · ${Math.round(r.totalKcal)} kcal · ${round1(r.totalProt)}&nbsp;g P · ${round1(r.totalGluc)}&nbsp;g G · ${round1(r.totalLip)}&nbsp;g L</div>
<div class="recipe-items">${displayItems.map(i => { const cd = i.desc.replace(/\s*\(\d+(?:[.,]\d+)?\s*(g|ml|cl)\)/gi,'').trim(); return `• ${cd} <span style='color:var(--muted);font-size:10px;'>(${i.qty}g)</span>`; }).join('<br>')}${moreCount > 0 ? `<br>• …+${moreCount}` : ''}</div>
<div class="recipe-actions">
<button class="recipe-btn primary" onclick="event.stopPropagation();openRecipeDateMealModal('${r.id}')">Ajouter</button>
<button class="recipe-btn danger" onclick="event.stopPropagation();deleteRecipe('${r.id}')">Supprimer</button>
</div>
</div>`;
}).join('');
}
function openRecipeDateMealModal(rid) {
document.getElementById('recipe-date-meal-rid').value = rid;
updateRecipeDateMealUI();
document.getElementById('modal-recipe-date-meal').classList.add('open');
}
function closeRecipeDateMealModal() {
document.getElementById('modal-recipe-date-meal').classList.remove('open');
}
function updateRecipeDateMealUI() {
const today = new Date(); today.setHours(0, 0, 0, 0);
const isToday = recipeDateMealDate.getTime() === today.getTime();
document.getElementById('recipe-date-meal-label').textContent = isToday ? "Aujourd'hui" : formatDateFR(dateToStr(recipeDateMealDate), { weekday: 'long', day: 'numeric', month: 'long' });
document.getElementById('recipe-date-meal-sub').textContent = isToday ? formatDateFR(dateToStr(recipeDateMealDate), { day: 'numeric', month: 'long', year: 'numeric' }) : formatDateFR(dateToStr(recipeDateMealDate), { year: 'numeric' });
document.getElementById('recipe-date-meal-date').value = dateToStr(recipeDateMealDate);
}
function moveRecipeDateMeal(d) {
recipeDateMealDate.setDate(recipeDateMealDate.getDate() + d);
updateRecipeDateMealUI();
}
function toggleRecipeDateMealCalendar() {
recipeDateMealCalOpen = !recipeDateMealCalOpen;
if (recipeDateMealCalOpen) {
document.getElementById('recipe-date-meal-cal-dropdown').classList.add('open');
renderRecipeDateMealCalendar();
setTimeout(() => document.addEventListener('click', closeRecipeDateMealCal, { once: true }), 10);
} else {
closeRecipeDateMealCal();
}
}
function closeRecipeDateMealCal() {
recipeDateMealCalOpen = false;
document.getElementById('recipe-date-meal-cal-dropdown').classList.remove('open');
}
function calNavRecipeDateMeal(d) {
recipeDateMealDate.setMonth(recipeDateMealDate.getMonth() + d);
renderRecipeDateMealCalendar();
}
function renderRecipeDateMealCalendar() {
const y = recipeDateMealDate.getFullYear(), m = recipeDateMealDate.getMonth();
document.getElementById('recipe-date-meal-cal-month-label').textContent = new Date(y, m, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
const today = new Date(); today.setHours(0, 0, 0, 0);
const sel = dateToStr(recipeDateMealDate);
let html = ['Lu', 'Ma', 'Me', 'Je', 'Ve', 'Sa', 'Di'].map(d => `<div class="cal-day-label">${d}</div>`).join('');
let dow = new Date(y, m, 1).getDay(); dow = dow === 0 ? 6 : dow - 1;
for (let i = 0; i < dow; i++) html += `<div class="cal-day empty"></div>`;
const dim = new Date(y, m + 1, 0).getDate();
for (let d = 1; d <= dim; d++) {
const ds = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const dt = new Date(y, m, d, 0, 0, 0, 0);
const isT = dt.getTime() === today.getTime(), isS = ds === sel;
html += `<div class="cal-day${isT ? ' today' : ''}${isS ? ' selected' : ''}" onclick="selectRecipeDateMealCalDate('${ds}')">${d}</div>`;
}
document.getElementById('recipe-date-meal-cal-grid').innerHTML = html;
}
function selectRecipeDateMealCalDate(ds) {
recipeDateMealDate = strToDate(ds);
updateRecipeDateMealUI();
closeRecipeDateMealCal();
}
function selectRecipeMeal(category) {
document.getElementById('recipe-date-meal-category').value = category;
const rid = document.getElementById('recipe-date-meal-rid').value;
const date = document.getElementById('recipe-date-meal-date').value;
journalDate = strToDate(date); localStorage.setItem('bt_journal_date', date);
updateJournalDateUI();
if (pendingFoodToAdd) {
const f = pendingFoodToAdd;
pendingFoodToAdd = null;
closeRecipeDateMealModal();
closeAlimentsModal();
showPage('journal');
sb.auth.getUser().then(({ data: { user } }) => {
if (!user) return;
const qty = 100, factor = qty / 100;
sb.from('entries').insert([{ user_id: user.id, type: 'food', category, desc: f.name + ' (' + qty + 'g)', val: Math.round(f.kcal_100 * factor), prot: Math.round(f.prot_100 * factor * 10) / 10, gluc: Math.round(f.gluc_100 * factor * 10) / 10, lip: Math.round(f.lip_100 * factor * 10) / 10, date: dateToStr(journalDate) }]).then(() => loadData());
});
} else {
addRecipeToToday(rid, category);
closeRecipeDateMealModal();
closeModal();
showPage('journal');
}
}
function startOfWeek(d) {
const r = new Date(d), dow = r.getDay(), diff = dow === 0 ? -6 : 1 - dow;
r.setDate(r.getDate() + diff);
r.setHours(0, 0, 0, 0);
return r;
}
function endOfWeek(d) {
const r = startOfWeek(d);
r.setDate(r.getDate() + 6);
r.setHours(23, 59, 59, 999);
return r;
}
function startOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0); }
function endOfMonth(d) { return new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999); }
function startOfQuarter(d) { const q = Math.floor(d.getMonth() / 3) * 3; return new Date(d.getFullYear(), q, 1, 0, 0, 0, 0); }
function endOfQuarter(d) { const q = Math.floor(d.getMonth() / 3) * 3; return new Date(d.getFullYear(), q + 3, 0, 23, 59, 59, 999); }
function startOfYear(d) { return new Date(d.getFullYear(), 0, 1, 0, 0, 0, 0); }
function endOfYear(d) { return new Date(d.getFullYear(), 11, 31, 23, 59, 59, 999); }
function daysBetween(s, e) { return Math.round((e.getTime() - s.getTime()) / 86400000); }
function setBilanRange(r) { bilanRange = r; bilanCursor = new Date(); ['week', 'month', 'quarter', 'year'].forEach(x => document.getElementById('range-' + x).classList.toggle('active', x === r)); loadBilan(); }
function moveBilan(d) {
if (bilanRange === 'week') bilanCursor.setDate(bilanCursor.getDate() + (d * 7));
else if (bilanRange === 'month') bilanCursor.setMonth(bilanCursor.getMonth() + d);
else if (bilanRange === 'quarter') bilanCursor.setMonth(bilanCursor.getMonth() + (d * 3));
else bilanCursor.setFullYear(bilanCursor.getFullYear() + d);
loadBilan();
}
function resetBilanToToday() { bilanCursor = new Date(); loadBilan(); }
function renderBilanNav(s, e) {
document.getElementById('bilan-nav').innerHTML = `<div class="nav-card">
<div class="week-nav">
<button class="nav-btn" onclick="moveBilan(-1)">← Préc.</button>
<div class="nav-center">${formatDateFR(s, { day: 'numeric', month: 'short' })} → ${formatDateFR(e, { day: 'numeric', month: 'short' })}</div>
<button class="nav-btn" onclick="moveBilan(1)">Suiv. →</button>
</div>
<div class="recipe-actions" style="margin-top:8px;">
<button class="nav-btn primary" onclick="resetBilanToToday()">Aujourd'hui</button>
</div>
</div>`;
}
async function loadBilan() {
const { data: { user } } = await sb.auth.getUser();
if (!user) return;
const now = new Date(bilanCursor);
let start, end;
if (bilanRange === 'week') { start = startOfWeek(now); end = endOfWeek(now); }
else if (bilanRange === 'month') { start = startOfMonth(now); end = endOfMonth(now); }
else if (bilanRange === 'quarter') { start = startOfQuarter(now); end = endOfQuarter(now); }
else { start = startOfYear(now); end = endOfYear(now); }
const startStr = dateToStr(start), endStr = dateToStr(end);
renderBilanNav(startStr, endStr);

// Load current period
const { data: currData } = await sb.from('entries').select('*').eq('user_id', user.id).gte('date', startStr).lte('date', endStr).order('date', { ascending: true });
const rows = currData || [];

// No previous period comparison

const bmr = calcBMR(userWeight, userHeight, userAge, userSexe);
const totalDays = daysBetween(start, end);

// Build byDay for current period
const byDay = {};
for (let i = 0; i < totalDays; i++) {
  const d = new Date(start); d.setDate(start.getDate() + i);
  byDay[dateToStr(d)] = { food: 0, sport: 0, bikeKcal: 0, bikeSessions: 0, walkKcal: 0, prot: 0, gluc: 0, lip: 0 };
}
rows.forEach(e => {
  if (!byDay[e.date]) return;
  if (e.type === 'food') {
    byDay[e.date].food += e.val;
    byDay[e.date].prot += (e.prot||0);
    byDay[e.date].gluc += (e.gluc||0);
    byDay[e.date].lip += (e.lip||0);
    // Track which meal categories have entries
    if (!byDay[e.date].cats) byDay[e.date].cats = new Set();
    byDay[e.date].cats.add(e.category);
  }
  if (e.type === 'burn') {
    byDay[e.date].sport += e.val;
    const desc = (e.desc||'').toLowerCase();
    if (desc.includes('vélo') || desc.includes('velo') || desc.includes('🚴')) {
      byDay[e.date].bikeKcal += e.val;
      byDay[e.date].bikeSessions++;
    }
    if (desc.includes('🚶') || desc.includes('marche') || desc.includes('trajet')) {
      byDay[e.date].walkKcal += e.val;
    }
  }
});

// Calculate out (BMR + sport) for each day
Object.keys(byDay).forEach(d => { byDay[d].out = bmr + byDay[d].sport; byDay[d].bal = byDay[d].food - byDay[d].out; });
const values = Object.entries(byDay);
const isFullDay = ([,v]) => v.cats && v.cats.has('Déjeuner') && v.cats.has('Dîner');
const activeDays = values.filter(isFullDay).length || 1;
const activeValues = values.filter(isFullDay);
const sumIn = activeValues.reduce((s,[,v]) => s+v.food, 0);
const sumProt = activeValues.reduce((s,[,v]) => s+v.prot, 0);
const totalBikeKcal = values.reduce((s,[,v]) => s+v.bikeKcal, 0);
const totalBikeSessions = values.reduce((s,[,v]) => s+v.bikeSessions, 0);
const totalWalkKcal = values.reduce((s,[,v]) => s+v.walkKcal, 0);
const totalSportKcal = values.reduce((s,[,v]) => s+v.sport, 0);
const avgIn = Math.round(sumIn / activeDays);
const avgProt = Math.round(sumProt / activeDays);

// Objective tracking
const daysUnder = activeValues.filter(([,v]) => v.food > 0 && v.food <= userGoal).length;
const daysOver = activeValues.filter(([,v]) => v.food > userGoal).length;
const daysProtOk = userProtGoal > 0 ? activeValues.filter(([,v]) => v.prot >= userProtGoal).length : null;

// Period label
const periodLabel = { week: 'Semaine', month: 'Mois', quarter: 'Trimestre', year: 'Année' }[bilanRange];

const _netTotal = activeValues.reduce((s,[,v]) => s + v.food - v.out, 0);
const _netKg = Math.abs(Math.round(_netTotal/7700*100)/100);
const _isD = _netTotal < 0;
const _netCol = _isD ? 'var(--green)' : 'var(--danger)';
const _netBg  = _isD ? 'rgba(61,214,140,0.08)' : 'rgba(239,68,68,0.08)';
const _netBorder = _isD ? 'rgba(61,214,140,0.2)' : 'rgba(239,68,68,0.2)';

document.getElementById('bilan-summary').innerHTML = `
<div class="summary-card">
  <div class="summary-title">📅 ${periodLabel} · ${activeDays} jour${activeDays>1?'s':''} renseigné${activeDays>1?'s':''} / ${totalDays}</div>

  <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:7px;margin-top:10px;">
    <div class="mini-kpi in">
      <div class="label">Moy. kcal/j</div>
      <div class="val">${fmtNum(avgIn)}</div>
    </div>
    <div class="mini-kpi p">
      <div class="label">Moy. prot/j</div>
      <div class="val">${fmtNum(avgProt)}g</div>
    </div>
    <div class="mini-kpi" style="background:${_netBg};border-color:${_netBorder};">
      <div class="label" style="color:${_netCol};">Bilan net</div>
      <div class="val" style="color:${_netCol};font-size:14px;line-height:1.2;">${_isD ? '' : '+'}${fmtNum(_netTotal)}<br><span style="font-size:10px;font-weight:600;opacity:0.85;">≈ ${_netKg} kg ${_isD ? '▼' : '▲'}</span></div>
    </div>
  </div>

  <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;font-size:11px;">
    <div style="background:rgba(61,214,140,0.1);border:1px solid rgba(61,214,140,0.2);border-radius:8px;padding:5px 10px;">
      🟢 ${daysUnder} jour${daysUnder>1?'s':''} sous objectif
    </div>
    <div style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);border-radius:8px;padding:5px 10px;">
      🔴 ${daysOver} jour${daysOver>1?'s':''} au-dessus
    </div>
    ${daysProtOk !== null ? `<div style="background:rgba(124,92,250,0.1);border:1px solid rgba(124,92,250,0.2);border-radius:8px;padding:5px 10px;display:inline-flex;align-items:center;gap:4px;"><i data-lucide="dumbbell" class="lc-icon-sm"></i>${daysProtOk}j objectif prot. atteint</div>` : ''}
  </div>

  ${totalSportKcal > 0 ? `<div style="margin-top:8px;font-size:11px;border-top:1px solid var(--border);padding-top:8px;display:flex;flex-wrap:wrap;gap:8px;">
    ${totalBikeSessions > 0 ? `<div style="background:rgba(91,127,255,0.1);border:1px solid rgba(91,127,255,0.2);border-radius:8px;padding:5px 10px;display:inline-flex;align-items:center;gap:4px;"><i data-lucide="bike" class="lc-icon-sm"></i><strong>${totalBikeSessions}</strong> séance${totalBikeSessions>1?'s':''} · <strong>${fmtNum(totalBikeKcal)}</strong> kcal</div>` : ''}
    ${totalWalkKcal > 0 ? `<div style="background:rgba(52,211,153,0.1);border:1px solid rgba(52,211,153,0.2);border-radius:8px;padding:5px 10px;">🚶 <strong>${fmtNum(totalWalkKcal)}</strong> kcal</div>` : ''}
    <div style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);border-radius:8px;padding:5px 10px;display:inline-flex;align-items:center;gap:4px;"><i data-lucide="flame" class="lc-icon-sm"></i>Total : <strong>${fmtNum(totalSportKcal)}</strong> kcal</div>
  </div>` : ''}
</div>`;

// Render chart + detail
renderBilanChart(values, userGoal, bilanRange);
// Bilan net chart (week only) — 2nd chart
if (bilanRange === 'week') {
  renderBilanNetChart(values, bmr);
} else {
  const nw = document.getElementById('bilan-net-chart-wrap');
  if (nw) nw.style.display = 'none';
}
// Prot chart (week + month only, if objective set) — 3rd chart
if ((bilanRange === 'week' || bilanRange === 'month') && userProtGoal > 0) {
  renderProtChart(values, userProtGoal, bilanRange);
} else {
  const pw = document.getElementById('bilan-prot-chart-wrap');
  if (pw) pw.style.display = 'none';
}
if (bilanRange === 'week') {
  document.getElementById('bilan-detail').innerHTML = `<div class="summary-card"><div class="summary-title">Détail par jour</div></div>` +
  values.map(([date, v]) => {
    const bal = v.food - (bmr + v.sport);
    const balClass = bal > 0 ? 'neg' : bal < 0 ? 'pos' : '';
    const isEmpty = !(v.cats && v.cats.has('Déjeuner') && v.cats.has('Dîner'));
    return `<div class="day-line" style="${isEmpty ? 'opacity:0.35;filter:grayscale(0.5);' : ''}">
<div class="day-line-header">
<div class="day-line-name">${formatDateFR(date, { weekday: 'long', day: 'numeric', month: 'short' })}</div>
<div class="day-line-bal ${balClass}">${bal >= 0 ? '+' : ''}${bal} kcal</div>
</div>
<div class="day-line-details">
<div class="day-line-item"><i data-lucide="utensils" class="lc-icon-sm"></i> Ingéré : <span>${v.food} kcal</span></div>
<div class="day-line-item"><i data-lucide="flame" class="lc-icon-sm"></i> Dépensé : <span>${bmr + v.sport} kcal</span></div>
</div>
<div class="day-line-macros">
<div class="day-line-macro p">P : <span>${Math.round(v.prot)}&nbsp;g</span></div>
<div class="day-line-macro g">G : <span>${Math.round(v.gluc)}&nbsp;g</span></div>
<div class="day-line-macro l">L : <span>${Math.round(v.lip)}&nbsp;g</span></div>
</div>
</div>`;
  }).join('');
} else {
  document.getElementById('bilan-detail').innerHTML = '';
}
}


async function loadWeightEntries() {
try { const { data: { user } } = await sb.auth.getUser(); if (!user) return; const { data } = await sb.from('weight_entries').select('*').eq('user_id', user.id).order('date', { ascending: true }); weightEntries = data || []; } catch (e) { console.error(e); }
}
function openWeightModal() { weightResetView(); document.getElementById('w-date').value = todayStr(); document.getElementById('w-val').value = ''; document.getElementById('sleep-date').value = todayStr(); renderWeightModal(); loadSleepData(); document.getElementById('modal-weight').classList.add('open'); document.body.classList.add('modal-open'); }
function closeWeightModal() { document.getElementById('modal-weight').classList.remove('open'); document.body.classList.remove('modal-open'); }
function renderWeightModal() { renderIMC(); renderWeightChart(); renderWeightHistory(); }
async function addWeightEntry() {
const { data: { user } } = await sb.auth.getUser();
if (!user) return;
const v = parseFloat(document.getElementById('w-val').value), date = document.getElementById('w-date').value;
if (!v || !date) { showToast('Renseigne poids et date.', 'error'); return; }
const { error } = await sb.from('weight_entries').upsert({ user_id: user.id, weight: v, date }, { onConflict: 'user_id,date' });
if (error) { console.error(error); showToast('Erreur : ' + error.message, 'error'); return; }
const last = weightEntries.length ? weightEntries[weightEntries.length - 1].date : '';
if (!last || date >= last) {
userWeight = v;
saveSettingsLocal();
await pushSettingsRemote();
document.getElementById('stat-bmr').textContent = calcBMR(userWeight, userHeight, userAge, userSexe);
}
await loadWeightEntries(); weightOffset = weightOffsetFor(date); renderWeightModal(); document.getElementById('w-val').value = '';
haptic(10);
showToast('Poids enregistré ✓', 'success');
}
function openEditWeightModal(id) {
const entry = weightEntries.find(e => e.id === id);
if (!entry) return;
editingWeightId = id;
document.getElementById('edit-w-val').value = entry.weight;
document.getElementById('edit-w-date').value = entry.date;
document.getElementById('modal-edit-weight').classList.add('open');
}
function closeEditWeightModal() { document.getElementById('modal-edit-weight').classList.remove('open'); editingWeightId = null; }
async function saveEditedWeight() {
const { data: { user } } = await sb.auth.getUser();
if (!user) return;
const v = parseFloat(document.getElementById('edit-w-val').value), date = document.getElementById('edit-w-date').value;
if (!v || !date) { showToast('Renseigne poids et date.', 'error'); return; }
await sb.from('weight_entries').update({ weight: v }).eq('id', editingWeightId).eq('user_id', user.id);
await loadWeightEntries();
renderWeightModal();
const last = weightEntries.length ? weightEntries[weightEntries.length - 1].weight : 75;
userWeight = last;
saveSettingsLocal();
await pushSettingsRemote();
document.getElementById('stat-bmr').textContent = calcBMR(userWeight, userHeight, userAge, userSexe);
closeEditWeightModal();
}
async function deleteWeightEntry(id) {
const { data: { user } } = await sb.auth.getUser();
if (!user) return;
await sb.from('weight_entries').delete().eq('id', id).eq('user_id', user.id);
await loadWeightEntries();
renderWeightModal();
const last = weightEntries.length ? weightEntries[weightEntries.length - 1].weight : 75;
userWeight = last;
saveSettingsLocal();
await pushSettingsRemote();
document.getElementById('stat-bmr').textContent = calcBMR(userWeight, userHeight, userAge, userSexe);
}
function renderIMC() {
if (!weightEntries.length) return;
const lw = weightEntries[weightEntries.length - 1].weight, h = userHeight / 100, imc = round1(lw / (h * h));
document.getElementById('last-weight-val').textContent = lw;
document.getElementById('imc-val').textContent = imc;
let label, color;
if (imc < 16.5) { label = 'Dénutrition sévère'; color = '#3b82f6'; }
else if (imc < 18.5) { label = 'Maigreur'; color = '#60a5fa'; }
else if (imc < 25) { label = 'Corpulence normale ✓'; color = '#22c55e'; }
else if (imc < 30) { label = 'Surpoids'; color = '#f59e0b'; }
else if (imc < 35) { label = 'Obésité modérée'; color = '#ef4444'; }
else { label = 'Obésité sévère'; color = '#7c2d12'; }
document.getElementById('imc-label').textContent = label;
document.getElementById('imc-val').style.color = color;
document.getElementById('imc-cursor').style.left = Math.min(100, Math.max(0, ((imc - 16) / (40 - 16)) * 100)) + '%';
}
// ── Courbe de poids : périodes calendaires (mois / trimestre / semestre / année / tout),
// axe X proportionnel au temps, navigation ‹ › entre périodes, statistiques de la période.
let weightRange = (function() { try { const r = localStorage.getItem('bt_weight_range'); return ['month','quarter','semester','year','all'].includes(r) ? r : 'quarter'; } catch (e) { return 'quarter'; } })();
let weightOffset = 0; // 0 = période courante, -1 = précédente…
const WEIGHT_UNIT_MONTHS = { month: 1, quarter: 3, semester: 6, year: 12 };
const WEIGHT_MONTHS_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
function _wPad(n) { return n < 10 ? '0' + n : '' + n; }
function _wDs(y, m, d) { const dt = new Date(Date.UTC(y, m, d)); return dt.getUTCFullYear() + '-' + _wPad(dt.getUTCMonth() + 1) + '-' + _wPad(dt.getUTCDate()); }
function _wDay(ds) { const p = ds.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000; }
function _wMonthIdx(ds) { const p = ds.split('-'); return (+p[0]) * 12 + (+p[1] - 1); }
// Bornes { start, end, label } de la période affichée (dates 'YYYY-MM-DD').
function getWeightPeriod() {
  if (weightRange === 'all') {
    if (!weightEntries.length) return { start: todayStr(), end: todayStr(), label: 'Tout l’historique' };
    return { start: weightEntries[0].date, end: weightEntries[weightEntries.length - 1].date, label: 'Tout l’historique' };
  }
  const u = WEIGHT_UNIT_MONTHS[weightRange];
  const startIdx = Math.floor(_wMonthIdx(todayStr()) / u) * u + weightOffset * u;
  const y = Math.floor(startIdx / 12), m = startIdx % 12;
  const start = _wDs(y, m, 1), end = _wDs(y, m + u, 0);
  const m2 = (m + u - 1) % 12;
  let label;
  if (u === 1) label = WEIGHT_MONTHS_SHORT[m].replace('.', '') + ' ' + y;
  else if (u === 3) label = 'T' + (m / 3 + 1) + ' ' + y + ' · ' + WEIGHT_MONTHS_SHORT[m].replace('.', '') + '–' + WEIGHT_MONTHS_SHORT[m2].replace('.', '');
  else if (u === 6) label = 'S' + (m / 6 + 1) + ' ' + y + ' · ' + WEIGHT_MONTHS_SHORT[m].replace('.', '') + '–' + WEIGHT_MONTHS_SHORT[m2].replace('.', '');
  else label = '' + y;
  if (u === 1) label = new Date(Date.UTC(y, m, 1, 12)).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return { start, end, label };
}
function weightOffsetFor(ds) {
  if (weightRange === 'all') return 0;
  const u = WEIGHT_UNIT_MONTHS[weightRange];
  return Math.floor(_wMonthIdx(ds) / u) - Math.floor(_wMonthIdx(todayStr()) / u);
}
function setWeightRange(r) {
  weightRange = r; weightOffset = 0;
  try { localStorage.setItem('bt_weight_range', r); } catch (e) {}
  weightResetView(true);
  renderWeightChart(); renderWeightHistory();
}
function shiftWeightPeriod(dir) { weightOffset += dir; renderWeightChart(); renderWeightHistory(); }
// À l'ouverture (ou après ajout) : si la période courante est vide, se placer sur la dernière mesure.
function weightResetView(keepRange) {
  if (!keepRange) weightOffset = 0;
  if (weightRange === 'all' || !weightEntries.length) return;
  const p = getWeightPeriod();
  if (!weightEntries.some(e => e.date >= p.start && e.date <= p.end)) weightOffset = weightOffsetFor(weightEntries[weightEntries.length - 1].date);
}
function weightEntriesInPeriod() {
  const p = getWeightPeriod();
  return weightEntries.filter(e => e.date >= p.start && e.date <= p.end);
}
function renderWeightChart() {
  const svg = document.getElementById('weight-svg');
  const p = getWeightPeriod();
  const data = weightEntriesInPeriod();
  // Onglets + navigation
  ['month', 'quarter', 'semester', 'year', 'all'].forEach(r => { const b = document.getElementById('wrange-' + r); if (b) b.classList.toggle('active', r === weightRange); });
  const lblEl = document.getElementById('weight-period-label');
  if (lblEl) lblEl.textContent = p.label;
  const prevB = document.getElementById('weight-prev'), nextB = document.getElementById('weight-next');
  if (prevB && nextB) {
    const isAll = weightRange === 'all';
    prevB.disabled = isAll || !weightEntries.length || p.start <= weightEntries[0].date;
    nextB.disabled = isAll || weightOffset >= 0;
    prevB.style.visibility = nextB.style.visibility = isAll ? 'hidden' : 'visible';
  }
  const statsEl = document.getElementById('weight-stats');
  const readout = document.getElementById('weight-readout');
  const W = 360, H = 210, PL = 38, PR = 14, PT = 14, PB = 28;
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  svg._pts = null;
  if (data.length === 0) {
    svg.innerHTML = '<text x="' + (W / 2) + '" y="' + (H / 2) + '" text-anchor="middle" fill="var(--muted)" font-size="13" font-family="Inter">Aucune mesure sur cette période.</text>';
    if (statsEl) statsEl.innerHTML = '';
    if (readout) readout.textContent = '';
    return;
  }
  // Échelle X proportionnelle au temps
  const d0 = _wDay(p.start);
  let d1 = _wDay(p.end);
  if (d1 <= d0) d1 = d0 + 1;
  const xs = d => PL + ((_wDay(d) - d0) / (d1 - d0)) * (W - PL - PR);
  // Échelle Y dynamique, graduations « rondes »
  const ws = data.map(e => e.weight);
  const rawMin = Math.min.apply(null, ws), rawMax = Math.max.apply(null, ws);
  const span = Math.max(rawMax - rawMin, 1);
  const step = span <= 3 ? 0.5 : span <= 6 ? 1 : span <= 14 ? 2 : span <= 35 ? 5 : 10;
  const minY = Math.floor((rawMin - span * 0.12) / step) * step;
  const maxY = Math.ceil((rawMax + span * 0.12) / step) * step;
  const ys = v => PT + ((maxY - v) / (maxY - minY)) * (H - PT - PB);
  let grid = '';
  for (let w = minY; w <= maxY + 1e-9; w += step) {
    const y = ys(w);
    grid += '<line x1="' + PL + '" y1="' + y + '" x2="' + (W - PR) + '" y2="' + y + '" stroke="var(--border2)" stroke-width="0.6" stroke-dasharray="3,3" opacity="0.7"/>'
      + '<text x="' + (PL - 5) + '" y="' + (y + 3.5) + '" text-anchor="end" fill="var(--muted)" font-size="10.5" font-family="Inter">' + (step < 1 ? w.toFixed(1) : Math.round(w * 10) / 10) + '</text>';
  }
  // Graduations X : hebdomadaires si ≤ 45 jours, sinon par pas de mois « rond »
  let ticks = [];
  const spanDays = d1 - d0;
  if (spanDays <= 45) {
    const sp = p.start.split('-');
    for (let dd = 1; ; dd += 7) { const ds = _wDs(+sp[0], +sp[1] - 1, dd); if (ds > p.end) break; if (ds >= p.start) ticks.push({ ds, lbl: '' + (+ds.slice(8)) }); }
  } else {
    const spanMonths = spanDays / 30.44;
    const mStep = [1, 2, 3, 6, 12, 24].find(s => spanMonths / s <= 6.5) || 24;
    const sp = p.start.split('-');
    let idx = (+sp[0]) * 12 + (+sp[1] - 1) + ((+sp[2]) > 1 ? 1 : 0);
    if (mStep >= 12) idx = Math.ceil(idx / 12) * 12;
    let first = true;
    for (; ; idx += mStep) {
      const y = Math.floor(idx / 12), m = idx % 12, ds = _wDs(y, m, 1);
      if (ds > p.end) break;
      let lbl = mStep >= 12 ? '' + y : WEIGHT_MONTHS_SHORT[m].replace('.', '') + ((spanMonths > 12 && (first || m === 0)) ? ' ' + String(y).slice(2) : '');
      ticks.push({ ds, lbl }); first = false;
    }
  }
  let xLabels = '';
  ticks.forEach(t => {
    const x = xs(t.ds);
    const anchor = x < PL + 14 ? 'start' : x > W - PR - 14 ? 'end' : 'middle';
    xLabels += '<line x1="' + x + '" y1="' + (H - PB) + '" x2="' + x + '" y2="' + (H - PB + 4) + '" stroke="var(--muted)" stroke-width="0.8"/>'
      + '<text x="' + x + '" y="' + (H - 9) + '" text-anchor="' + anchor + '" fill="var(--muted)" font-size="10.5" font-family="Inter">' + t.lbl + '</text>';
  });
  const pts = data.map(e => ({ x: xs(e.date), y: ys(e.weight), e }));
  const many = pts.length >= 10;
  const poly = pts.map(q => q.x.toFixed(1) + ',' + q.y.toFixed(1)).join(' ');
  const area = pts.length > 1 ? '<path d="M' + pts[0].x.toFixed(1) + ',' + (H - PB) + ' L' + poly.replace(/ /g, ' L') + ' L' + pts[pts.length - 1].x.toFixed(1) + ',' + (H - PB) + ' Z" fill="url(#wg)"/>' : '';
  // Moyenne glissante sur 7 jours (lisse le bruit quotidien quand il y a beaucoup de mesures)
  let ma = '';
  if (many) {
    const maPts = data.map(e => { const dd = _wDay(e.date); const w = weightEntries.filter(x => { const t = _wDay(x.date); return t <= dd && t > dd - 7; }); const avg = w.reduce((s, x) => s + x.weight, 0) / w.length; return xs(e.date).toFixed(1) + ',' + ys(avg).toFixed(1); }).join(' ');
    ma = '<polyline points="' + maPts + '" fill="none" stroke="#5b7fff" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>';
  }
  // Tendance : régression linéaire sur le temps réel (et non l'index de la mesure)
  let trend = '', slopePerWeek = null;
  if (data.length >= 3 && _wDay(data[data.length - 1].date) > _wDay(data[0].date)) {
    const xa = data.map(e => _wDay(e.date)), n = data.length;
    const xm = xa.reduce((a, b) => a + b, 0) / n, ym = ws.reduce((a, b) => a + b, 0) / n;
    const num = xa.reduce((s, x, i) => s + (x - xm) * (ws[i] - ym), 0), den = xa.reduce((s, x) => s + (x - xm) ** 2, 0);
    const slope = den ? num / den : 0, icpt = ym - slope * xm;
    const xa0 = xa[0], xa1 = xa[n - 1];
    const tx0 = PL + ((xa0 - d0) / (d1 - d0)) * (W - PL - PR), tx1 = PL + ((xa1 - d0) / (d1 - d0)) * (W - PL - PR);
    const clampY = v => Math.max(PT, Math.min(H - PB, ys(v)));
    trend = '<line x1="' + tx0 + '" y1="' + clampY(slope * xa0 + icpt) + '" x2="' + tx1 + '" y2="' + clampY(slope * xa1 + icpt) + '" stroke="' + (slope <= 0 ? '#3dd68c' : '#ff6b6b') + '" stroke-width="1.5" stroke-dasharray="5,3" opacity="0.9"/>';
    slopePerWeek = slope * 7;
  }
  const dots = pts.map(q => '<circle cx="' + q.x.toFixed(1) + '" cy="' + q.y.toFixed(1) + '" r="' + (many ? 2.4 : 4) + '" fill="#5b7fff" stroke="var(--surface)" stroke-width="' + (many ? 0.8 : 1.5) + '" opacity="' + (many ? 0.55 : 1) + '"/>').join('');
  svg.innerHTML = '<defs><linearGradient id="wg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#5b7fff" stop-opacity="0.28"/><stop offset="100%" stop-color="#5b7fff" stop-opacity="0"/></linearGradient></defs>'
    + grid + xLabels + area
    + (pts.length > 1 ? '<polyline points="' + poly + '" fill="none" stroke="#5b7fff" stroke-width="' + (many ? 1.2 : 2.5) + '" stroke-linejoin="round" stroke-linecap="round" opacity="' + (many ? 0.5 : 1) + '"/>' : '')
    + ma + trend + dots
    + '<line id="wsel-line" x1="0" y1="' + PT + '" x2="0" y2="' + (H - PB) + '" stroke="var(--text)" stroke-width="0.8" opacity="0" pointer-events="none"/>'
    + '<circle id="wsel-dot" cx="0" cy="0" r="6" fill="#5b7fff" stroke="var(--text)" stroke-width="2" opacity="0" pointer-events="none"/>';
  svg._pts = pts; svg._W = W;
  bindWeightChartReadout(svg);
  selectWeightPoint(pts.length - 1);
  // Statistiques de la période
  if (statsEl) {
    const first = data[0], last = data[data.length - 1];
    const diff = round1(last.weight - first.weight);
    const avg = round1(ws.reduce((a, b) => a + b, 0) / ws.length);
    const col = diff < 0 ? 'var(--green)' : diff > 0 ? 'var(--danger)' : 'var(--text)';
    const arrow = diff < 0 ? '▼' : diff > 0 ? '▲' : '';
    const kpi = (lab, val, c) => '<div class="mini-kpi" style="text-align:center;padding:8px 4px;"><div style="font-size:9.5px;color:var(--muted);text-transform:uppercase;letter-spacing:0.8px;font-weight:700;">' + lab + '</div><div style="font-size:15px;font-weight:800;margin-top:3px;font-variant-numeric:tabular-nums;' + (c ? 'color:' + c + ';' : '') + '">' + val + '</div></div>';
    statsEl.innerHTML = '<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;">'
      + kpi('Variation', (data.length > 1 ? (diff > 0 ? '+' : '') + diff + ' ' + arrow : '—'), data.length > 1 ? col : '')
      + kpi('Moyenne', avg) + kpi('Min', rawMin) + kpi('Max', rawMax) + '</div>'
      + '<div style="font-size:11px;color:var(--muted);margin-top:8px;text-align:center;">' + data.length + ' mesure' + (data.length > 1 ? 's' : '')
      + (slopePerWeek !== null ? ' · tendance ' + (slopePerWeek > 0 ? '+' : '') + round1(slopePerWeek) + ' kg/sem.' : '') + '</div>';
  }
}
// Affiche le point sélectionné (repère + valeur/date au-dessus du graphique).
function selectWeightPoint(i) {
  const svg = document.getElementById('weight-svg');
  if (!svg || !svg._pts || !svg._pts[i]) return;
  const q = svg._pts[i];
  const ln = svg.querySelector('#wsel-line'), dt = svg.querySelector('#wsel-dot');
  if (ln) { ln.setAttribute('x1', q.x); ln.setAttribute('x2', q.x); ln.setAttribute('opacity', '0.35'); }
  if (dt) { dt.setAttribute('cx', q.x); dt.setAttribute('cy', q.y); dt.setAttribute('opacity', '1'); }
  const r = document.getElementById('weight-readout');
  if (r) r.innerHTML = '<b style="font-size:16px;color:var(--text);">' + q.e.weight + ' kg</b> <span style="color:var(--muted);">· ' + formatDateFR(q.e.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) + '</span>';
}
function bindWeightChartReadout(svg) {
  if (svg._readoutBound) return;
  svg._readoutBound = true;
  svg.style.touchAction = 'pan-y';
  const pick = ev => {
    if (!svg._pts || !svg._pts.length) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const x = (ev.clientX - rect.left) / rect.width * svg._W;
    let best = 0, bd = Infinity;
    svg._pts.forEach((q, i) => { const d = Math.abs(q.x - x); if (d < bd) { bd = d; best = i; } });
    selectWeightPoint(best);
  };
  svg.addEventListener('pointerdown', pick);
  svg.addEventListener('pointermove', pick);
}
// Lisse une courbe (Catmull-Rom → Bézier) au lieu de segments droits, pour un rendu plus doux.
function smoothLinePath(points) {
  if (points.length < 3) return 'M' + points.map(p => p.join(',')).join('L');
  let d = 'M' + points[0][0] + ',' + points[0][1];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ' C' + c1x + ',' + c1y + ' ' + c2x + ',' + c2y + ' ' + p2[0] + ',' + p2[1];
  }
  return d;
}
function smoothAreaPath(points, baseY, x0, x1) {
  return smoothLinePath(points) + ' L' + x1 + ',' + baseY + ' L' + x0 + ',' + baseY + ' Z';
}
function renderWeightHistory() {
  const el = document.getElementById('weight-history-list');
  if (!weightEntries.length) { el.innerHTML = emptyStateHTML('scale', 'Aucune entrée.', '12px 0'); return; }
  const list = weightEntriesInPeriod().reverse();
  if (!list.length) { el.innerHTML = emptyStateHTML('scale', 'Aucune entrée sur cette période.', '12px 0'); return; }
  const MAX = 60;
  el.innerHTML = list.slice(0, MAX).map(e => `<div class="weight-entry-item">
<div class="weight-entry-date">${formatDateFR(e.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</div>
<div class="weight-entry-val">${e.weight} kg</div>
<button class="weight-entry-edit" onclick="openEditWeightModal('${e.id}')"><i data-lucide="pencil" class="lc-icon-sm"></i></button>
<button class="weight-entry-del" onclick="deleteWeightEntry('${e.id}')">✕</button>
</div>`).join('') + (list.length > MAX ? '<div style="font-size:11px;color:var(--muted);text-align:center;padding:10px 0;">' + (list.length - MAX) + ' entrées plus anciennes — choisis une période plus courte.</div>' : '');
}


// ═══ SOMMEIL ═══════════════════════════════════════════════════════════════

function fmtSleepDur(min) {
  if (!min) return '—';
  const h = Math.floor(min / 60), m = min % 60;
  return m > 0 ? `${h}h${String(m).padStart(2,'0')}` : `${h}h`;
}

function calcSleepMinFromTimes(bedtime, waketime) {
  if (!bedtime || !waketime) return null;
  const [bh, bm] = bedtime.split(':').map(Number);
  const [wh, wm] = waketime.split(':').map(Number);
  let diff = (wh * 60 + wm) - (bh * 60 + bm);
  if (diff <= 0) diff += 24 * 60; // coucher avant minuit, réveil après
  return diff;
}

function onSleepTimeInput() {
  const bed = document.getElementById('sleep-bedtime').value;
  const wake = document.getElementById('sleep-waketime').value;
  const wakeMins = parseInt(document.getElementById('sleep-wake-min').value) || 0;
  const nap = parseInt(document.getElementById('sleep-nap').value) || 0;
  const raw = calcSleepMinFromTimes(bed, wake);
  if (raw !== null) {
    const net = Math.max(0, raw - wakeMins);
    const total = net + nap;
    document.getElementById('sleep-duration').value = Math.round(total / 60 * 4) / 4;
    updateSleepPreview(total, wakeMins, nap);
  }
}

function onSleepDurationInput() {
  const h = parseFloat(document.getElementById('sleep-duration').value) || 0;
  const nap = parseInt(document.getElementById('sleep-nap').value) || 0;
  const wakeMins = parseInt(document.getElementById('sleep-wake-min').value) || 0;
  updateSleepPreview(Math.round(h * 60), wakeMins, nap);
}

function onSleepWakeMinInput() {
  const bed = document.getElementById('sleep-bedtime').value;
  const wake = document.getElementById('sleep-waketime').value;
  if (bed && wake) { onSleepTimeInput(); return; }
  onSleepDurationInput();
}

function onSleepNapInput() {
  const bed = document.getElementById('sleep-bedtime').value;
  const wake = document.getElementById('sleep-waketime').value;
  if (bed && wake) { onSleepTimeInput(); return; }
  onSleepDurationInput();
}

function updateSleepPreview(totalMin, wakeMins, nap) {
  const el = document.getElementById('sleep-calc-preview');
  if (!el) return;
  const parts = [];
  if (totalMin > 0) parts.push(`Total : ${fmtSleepDur(totalMin)}`);
  if (wakeMins > 0) parts.push(`dont ${wakeMins} min de réveils`);
  if (nap > 0) parts.push(`+ sieste ${nap} min`);
  el.textContent = parts.join(' · ');
}

async function loadSleepData() {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  const thirtyDaysAgo = new Date(); thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  const { data } = await sb.from('sleep_entries').select('*').eq('user_id', user.id)
    .gte('date', thirtyDaysAgo.toISOString().split('T')[0]).order('date', { ascending: false });
  sleepEntries = data || [];
  renderSleepStats();
  renderSleepChart();
  renderSleepHistory();
}

function renderSleepStats() {
  const now = new Date();
  const d7 = new Date(); d7.setDate(d7.getDate() - 7);
  const d30 = new Date(); d30.setDate(d30.getDate() - 30);
  const entries7 = sleepEntries.filter(e => new Date(e.date) >= d7 && e.duration_min);
  const entries30 = sleepEntries.filter(e => new Date(e.date) >= d30 && e.duration_min);
  const avg7 = entries7.length ? Math.round(entries7.reduce((s, e) => s + e.duration_min, 0) / entries7.length) : null;
  const avg30 = entries30.length ? Math.round(entries30.reduce((s, e) => s + e.duration_min, 0) / entries30.length) : null;
  const last = sleepEntries.find(e => e.duration_min);
  document.getElementById('sleep-avg-7').textContent = avg7 ? fmtSleepDur(avg7) : '—';
  document.getElementById('sleep-avg-30').textContent = avg30 ? fmtSleepDur(avg30) : '—';
  document.getElementById('sleep-last').textContent = last ? fmtSleepDur(last.duration_min) : '—';
}

function renderSleepChart() {
  const svg = document.getElementById('sleep-chart-svg');
  if (!svg) return;
  const days = 7;
  const W = 350, H = 100, PL = 30, PR = 8, PT = 10, PB = 20;
  const chartW = W - PL - PR, chartH = H - PT - PB;
  const labels = [], data = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const ds = d.toISOString().split('T')[0];
    const entry = sleepEntries.find(e => e.date === ds);
    labels.push(['Lun','Mar','Mer','Jeu','Ven','Sam','Dim'][d.getDay() === 0 ? 6 : d.getDay() - 1]);
    data.push(entry?.duration_min || null);
  }
  const maxH = Math.max(9 * 60, ...data.filter(Boolean)) + 30;
  const minH = 0;
  const ys = v => PT + chartH - (v - minH) / (maxH - minH) * chartH;
  const xs = i => PL + (i + 0.5) * (chartW / days);
  const barW = chartW / days * 0.6;
  // Target line at 8h
  const targetY = ys(8 * 60);
  let html = `<line x1="${PL}" y1="${targetY}" x2="${W - PR}" y2="${targetY}" stroke="rgba(124,111,255,0.4)" stroke-width="1" stroke-dasharray="4,3"/>`;
  html += `<text x="${PL - 2}" y="${targetY + 3}" text-anchor="end" fill="var(--muted)" font-size="8">8h</text>`;
  data.forEach((v, i) => {
    const cx = xs(i);
    const col = !v ? 'var(--border2)' : v >= 7 * 60 ? '#3dd68c' : v >= 6 * 60 ? '#f59e0b' : '#ef4444';
    const bh = v ? Math.max(4, ys(0) - ys(v)) : 4;
    const by = v ? ys(v) : ys(0) - 4;
    html += `<rect x="${cx - barW/2}" y="${by}" width="${barW}" height="${bh}" fill="${col}" rx="3" opacity="0.85"/>`;
    if (v) {
      const lbl = fmtSleepDur(v);
      const lblY = by > 30 ? by - 4 : by + bh + 10;
      html += `<text x="${cx}" y="${lblY}" text-anchor="middle" fill="${col}" font-size="8" font-weight="700">${lbl}</text>`;
    }
    html += `<text x="${cx}" y="${H - 4}" text-anchor="middle" fill="var(--muted)" font-size="9">${labels[i]}</text>`;
  });
  svg.innerHTML = html;
}

function renderSleepHistory() {
  const el = document.getElementById('sleep-history-list');
  if (!el) return;
  if (!sleepEntries.length) { el.innerHTML = emptyStateHTML('moon', 'Aucune entrée.', '8px 0'); return; }
  el.innerHTML = sleepEntries.map(e => {
    const col = !e.duration_min ? 'var(--muted)' : e.duration_min >= 7*60 ? '#3dd68c' : e.duration_min >= 6*60 ? '#f59e0b' : '#ef4444';
    const meta = [];
    if (e.bedtime && e.waketime) meta.push(`${e.bedtime} → ${e.waketime}`);
    if (e.wake_count) meta.push(`${e.wake_count} réveil${e.wake_count > 1 ? 's' : ''}`);
    if (e.wake_min) meta.push(`${e.wake_min} min d'éveil`);
    if (e.nap_min) meta.push(`sieste ${e.nap_min} min`);
    return `<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 0;border-bottom:1px solid var(--border);">
      <div>
        <div style="font-size:13px;font-weight:600;color:var(--text);">${formatDateFR(e.date, {weekday:'short',day:'numeric',month:'short'})}</div>
        <div style="font-size:11px;color:var(--muted);margin-top:2px;">${meta.join(' · ') || '—'}</div>
      </div>
      <div class="flex-center-gap8">
        <div style="font-size:16px;font-weight:800;color:${col};">${fmtSleepDur(e.duration_min)}</div>
        <button onclick="editSleepEntry('${e.id}')" style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:14px;display:inline-flex;align-items:center;"><i data-lucide="pencil" class="lc-icon-sm"></i></button>
        <button onclick="deleteSleepEntry('${e.id}')" class="icon-x-btn" style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:14px;">✕</button>
      </div>
    </div>`;
  }).join('');
}

async function saveSleepEntry() {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  const date = document.getElementById('sleep-date').value;
  if (!date) { showToast('Sélectionne une date', 'error'); return; }
  const bedtime = document.getElementById('sleep-bedtime').value || null;
  const waketime = document.getElementById('sleep-waketime').value || null;
  const durH = parseFloat(document.getElementById('sleep-duration').value) || null;
  const wake_count = parseInt(document.getElementById('sleep-wake-count').value) || 0;
  const wake_min = parseInt(document.getElementById('sleep-wake-min').value) || 0;
  const nap_min = parseInt(document.getElementById('sleep-nap').value) || 0;
  // Calculate duration_min
  let duration_min = durH ? Math.round(durH * 60) : null;
  if (!duration_min && bedtime && waketime) {
    const raw = calcSleepMinFromTimes(bedtime, waketime);
    if (raw) duration_min = Math.max(0, raw - wake_min) + nap_min;
  }
  const payload = { user_id: user.id, date, bedtime, waketime, duration_min, wake_count, wake_min, nap_min };
  await sb.from('sleep_entries').upsert(payload, { onConflict: 'user_id,date' });
  // Reset form
  ['sleep-bedtime','sleep-waketime','sleep-duration','sleep-wake-count','sleep-wake-min','sleep-nap'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('sleep-date').value = todayStr();
  document.getElementById('sleep-calc-preview').textContent = '';
  loadSleepData();
}

function editSleepEntry(id) {
  const e = sleepEntries.find(s => String(s.id) === String(id));
  if (!e) return;
  document.getElementById('sleep-date').value = e.date;
  document.getElementById('sleep-bedtime').value = e.bedtime || '';
  document.getElementById('sleep-waketime').value = e.waketime || '';
  document.getElementById('sleep-duration').value = e.duration_min ? Math.round(e.duration_min / 60 * 4) / 4 : '';
  document.getElementById('sleep-wake-count').value = e.wake_count || '';
  document.getElementById('sleep-wake-min').value = e.wake_min || '';
  document.getElementById('sleep-nap').value = e.nap_min || '';
  document.getElementById('sleep-date').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function deleteSleepEntry(id) {
  if (!(await showConfirm('Supprimer cette entrée ?', {danger:true}))) return;
  const { data: { user } } = await sb.auth.getUser();
  await sb.from('sleep_entries').delete().eq('id', id).eq('user_id', user.id);
  loadSleepData();
}

async function loadData() {
const _scrollBefore = window.scrollY;
const _journal = document.getElementById('page-journal');
if (_journal) _journal.classList.add('data-loading');
const _dailyListEl = document.getElementById('daily-list');
if (_dailyListEl && !_dailyListEl.children.length) {
  _dailyListEl.innerHTML = '<div class="skeleton-item" style="height:120px;"></div><div class="skeleton-item" style="height:80px;"></div><div class="skeleton-item" style="height:80px;"></div>';
}
try {
const { data: { user } } = await sb.auth.getUser();
if (!user) return;
const { data } = await sb.from('entries').select('*').eq('user_id', user.id).eq('date', journalDateStr());
let tIn = 0, tSport = 0, tP = 0, tG = 0, tL = 0;
const entries = (data || []).sort((a, b) => a.id - b.id);
currentEntries = entries;
entries.forEach(e => {
if (e.type === 'food') { tIn += e.val; tP += e.prot || 0; tG += e.gluc || 0; tL += e.lip || 0; }
else { tSport += e.val; }
});
const bmr = calcBMR(userWeight, userHeight, userAge, userSexe), totalOut = bmr + tSport, remaining = userGoal - tIn, bilan = tIn - totalOut;
const kcalLabel = document.getElementById('kcal-label');
if (remaining < 0) {
  animateNumber(document.getElementById('kcal-left'), Math.abs(remaining));
  if (kcalLabel) kcalLabel.textContent = 'kcal en excès';
} else {
  animateNumber(document.getElementById('kcal-left'), remaining);
  if (kcalLabel) kcalLabel.textContent = 'kcal disponibles';
}
document.getElementById('stat-in').textContent = fmtNum(tIn);
document.getElementById('stat-out').textContent = fmtNum(totalOut);
document.getElementById('stat-bmr').textContent = fmtNum(bmr);
document.getElementById('stat-sport').textContent = fmtNum(tSport);
const bilanEl = document.getElementById('stat-bilan');
bilanEl.textContent = bilan >= 0 ? `+${fmtNum(bilan)}` : fmtNum(bilan);
bilanEl.style.color = bilan < 0 ? 'var(--green)' : bilan > 0 ? 'var(--danger)' : 'var(--text)';
document.getElementById('total-p').innerHTML = Math.round(tP) + ' <span class="unit-g">g</span>';
const protWrap = document.getElementById('prot-goal-bar-wrap');
const protPill = document.getElementById('prot-macro-pill');
if (userProtGoal > 0 && protWrap) {
  protWrap.style.display = 'block';
  if (protPill) protPill.style.display = 'none';
  const macroGrid = document.getElementById('macro-grid-main');
  if (macroGrid) macroGrid.style.gridTemplateColumns = 'repeat(2,1fr)';
  const protPct = Math.min(100, Math.round((tP / userProtGoal) * 100));
  document.getElementById('prot-goal-fill').style.width = protPct + '%';
  const protRounded = Math.round(tP);
  const protOver = protRounded > userProtGoal;
  document.getElementById('prot-goal-label').textContent = protRounded + ' / ' + userProtGoal + ' g' + (protOver ? ' (+' + (protRounded - userProtGoal) + ')' : '');
  // Couleur "Protéines" alignée sur --accent/--accent2 (au lieu du teal #00C896 en dur,
  // qui créait une 3e couleur pour la même macro en plus du violet du calculateur et du
  // bleu des badges journal — cf. audit UI/UX du 23/08/2026, "Macro-Color Rule" de DESIGN.md).
  const protAccent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  const protAccent2 = getComputedStyle(document.documentElement).getPropertyValue('--accent2').trim();
  document.getElementById('prot-goal-fill').style.background = `linear-gradient(90deg,${protAccent},${protAccent2})`;
  document.getElementById('prot-goal-fill').style.boxShadow = tP >= userProtGoal ? `0 0 12px ${protAccent}80` : `0 0 8px ${protAccent}4D`;
} else if (protWrap) {
  protWrap.style.display = 'none';
  if (protPill) protPill.style.display = '';
  const macroGrid = document.getElementById('macro-grid-main');
  if (macroGrid) macroGrid.style.gridTemplateColumns = 'repeat(3,1fr)';
}
document.getElementById('total-g').innerHTML = Math.round(tG) + ' <span class="unit-g">g</span>';
document.getElementById('total-l').innerHTML = Math.round(tL) + ' <span class="unit-g">g</span>';
document.getElementById('progress-fill').style.width = Math.min(100, Math.round((tIn / Math.max(userGoal, 1)) * 100)) + '%';
document.getElementById('progress-eaten').textContent = tIn + ' consommées';
document.getElementById('progress-goal').textContent = userGoal + ' objectif';
const bar = document.getElementById('progress-fill');
if (remaining < 0) bar.style.background = 'linear-gradient(90deg,#ef4444,#f97316)';
else if (remaining < 300) bar.style.background = 'linear-gradient(90deg,#fbbf24,#f97316)';
else bar.style.background = 'linear-gradient(90deg,var(--accent),var(--accent2))';
const ke = document.getElementById('kcal-left');
const _isLight = document.documentElement.getAttribute('data-theme') === 'light';
if (remaining < 0) {
  ke.style.background = _isLight ? 'linear-gradient(135deg,#dc2626,#ef4444)' : 'linear-gradient(135deg,#ff0000,#ef4444)';
  ke.style.textShadow = _isLight ? 'none' : '0 0 20px rgba(255,0,0,0.5)';
} else if (remaining < 200) {
  ke.style.background = _isLight ? 'linear-gradient(135deg,#ea580c,#f97316)' : 'linear-gradient(135deg,#f97316,#fbbf24)';
  ke.style.textShadow = _isLight ? 'none' : '0 0 20px rgba(249,115,22,0.4)';
}
else {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  ke.style.background = isLight ? 'linear-gradient(135deg,#16a34a,#4ade80)' : 'linear-gradient(135deg,#fff 30%,#7a8098)';
  ke.style.textShadow = isLight ? '0 0 20px rgba(22,163,74,0.25)' : 'none';
}
ke.style.webkitBackgroundClip = 'text';
ke.style.webkitTextFillColor = 'transparent';
const ORDER = ['Petit-déjeuner', 'Déjeuner', 'Dîner', 'Snack', 'Boissons', 'Sport'];
const ICONS = {
  'Petit-déjeuner': '<i data-lucide="coffee" class="lc-icon-lg"></i>',
  'Déjeuner': '<i data-lucide="utensils" class="lc-icon-lg"></i>',
  'Dîner': '<i data-lucide="moon" class="lc-icon-lg"></i>',
  'Snack': '<i data-lucide="apple" class="lc-icon-lg"></i>',
  'Boissons': '<i data-lucide="cup-soda" class="lc-icon-lg"></i>',
  'Sport': '<i data-lucide="activity" class="lc-icon-lg"></i>'
};
const groups = {};
ORDER.forEach(c => groups[c] = []);
entries.forEach(e => { if (groups[e.category] !== undefined) groups[e.category].push(e); });
let html = '';
ORDER.forEach(cat => {
const items = groups[cat], sub = items.reduce((s, e) => s + e.val, 0), isSport = cat === 'Sport';
const mP = items.filter(e => e.type==='food').reduce((s,e) => s+(e.prot||0), 0);
const mG = items.filter(e => e.type==='food').reduce((s,e) => s+(e.gluc||0), 0);
const mL = items.filter(e => e.type==='food').reduce((s,e) => s+(e.lip||0), 0);
const hasMacros = !isSport && items.filter(e=>e.type==='food').length > 0;
html += `<div class="entry-group" data-cat="${cat}">
<div class="entry-group-header">
<div class="entry-group-left">
  <span>${ICONS[cat]}</span>
  <span class="entry-group-title" onclick="event.stopPropagation();showMealCtxMenu(event,'${cat}',${items.length > 0},${!isSport})" style="cursor:pointer;">${cat} <span style="color:var(--muted);font-size:13px;">⋯</span></span>
</div>
<div class="entry-group-actions">
  <span class="entry-group-total ${isSport ? 'sport' : ''}" style="${sub === 0 ? 'opacity:0.25;' : ''}">${isSport ? '−' : '+'}${sub} kcal</span>
</div>
</div>
${hasMacros ? `<div class="meal-macros-row"><span class="meal-macro p">P&nbsp;${Math.round(mP)}g</span><span class="meal-macro g">G&nbsp;${Math.round(mG)}g</span><span class="meal-macro l">L&nbsp;${Math.round(mL)}g</span></div>` : ''}
<div class="entry-group-items">${items.length ? items.map(e => {
const raw = (e.desc || '').split('||')[0];
const parenMatch = raw.match(/^(.*?)\s*\(([^)]+)\)$/);
let main = raw, sub2 = '';
if (parenMatch && e.type === 'burn') { main = parenMatch[1].trim(); sub2 = parenMatch[2]; }
const mainSafe = escHtml(main), sub2Safe = escHtml(sub2);
return `<div class="entry-item" data-id="${e.id}" data-cat="${cat}" data-val="${e.val}" data-prot="${e.prot||0}" data-gluc="${e.gluc||0}" data-lip="${e.lip||0}" data-type="${e.type}" data-desc="${(e.desc||'').replace(/"/g,'&quot;')}" onclick="event.stopPropagation();_onEntryTap(this, event)">
<div class="entry-swipe-actions">
<button class="entry-swipe-copy" onclick="event.stopPropagation();_swipeCopy(${e.id})"><i data-lucide="copy" class="lc-icon-lg"></i></button>
<button class="entry-swipe-delete" onclick="event.stopPropagation();_swipeDelete(${e.id})"><i data-lucide="trash-2" class="lc-icon-lg"></i></button>
</div>
<div class="entry-item-inner">
<div class="entry-main">
<div class="entry-desc" style="${main.startsWith('📚') ? 'font-weight:800;font-size:14px;letter-spacing:-0.3px;cursor:pointer;' : ''}">${main.startsWith('📚') ? `<span style="border-bottom:2px solid var(--accent);padding-bottom:1px;">${mainSafe}</span>` : mainSafe}</div>
${sub2 ? `<div class="entry-sub">${sub2Safe}</div>` : ''}
</div>
<div class="entry-right">
${(e.desc || '').startsWith('📚') ? '' : `<span class="entry-kcal ${e.type}">${e.type === 'burn' ? '−' : '+'}${e.val}</span>`}

</div>
</div>
</div>`;
}).join('') : ''}</div>
<button class="entry-add-bottom" onclick="event.stopPropagation();openModal('${cat}')">＋ Ajouter à ${cat}</button>
</div>`;
});
document.getElementById('daily-list').innerHTML = html;
initEntrySwipe();
} catch (e) { console.error('loadData:', e); } finally {
if (_journal) _journal.classList.remove('data-loading');
if (currentPage === 'journal') requestAnimationFrame(() => { window.scrollTo(0, _savedScrollY || _scrollBefore); _savedScrollY = 0; });
}
}
// ── Menu contextuel repas ────────────────────────────────────────────────────
let _ctxMenu = null;
function closeMealCtxMenu() {
  if (_ctxMenu) { _ctxMenu.remove(); _ctxMenu = null; }
}
function showMealCtxMenu(e, cat, hasItems, isFood) {
  e.stopPropagation();
  if (_ctxMenu) { closeMealCtxMenu(); return; } // toggle
  closeMealCtxMenu();
  const menu = document.createElement('div');
  menu.className = 'meal-ctx-menu';
  const actions = [];
  if (isFood && hasItems) {
    actions.push({ icon: 'arrow-right', label: 'Lier à une recette', fn: `openLinkMealModal('${cat}');closeMealCtxMenu()` });
    actions.push({ icon: 'copy', label: 'Copier ce repas', fn: `openCopyMealModal('${cat}');closeMealCtxMenu()` });
  }
  if (hasItems) {
    actions.push({ icon: 'trash-2', label: 'Vider le repas', fn: `clearMealEntries('${cat}');closeMealCtxMenu()`, danger: true });
  }
  if (!actions.length) { return; }
  menu.innerHTML = actions.map(a =>
    `<button class="meal-ctx-item${a.danger ? ' danger' : ''}" onclick="${a.fn}"><i data-lucide="${a.icon}" class="lc-icon"></i> ${a.label}</button>`
  ).join('');
  // Positionner près du titre cliqué
  const rect = e.target.getBoundingClientRect();
  menu.style.cssText = `position:fixed;top:${rect.bottom + 6}px;left:${rect.left}px;`;
  document.body.appendChild(menu);
  _ctxMenu = menu;
  // Fermer au prochain tap
  setTimeout(() => document.addEventListener('click', closeMealCtxMenu, { once: true }), 10);
}

// Actions sur une entrée : popup de détail (tap) et balayage Copier/Supprimer (initEntrySwipe)

// ── Swipe gauche/droite sur le journal pour changer de jour ──────────────────
(function() {
  let _jStartX = 0, _jStartY = 0, _jSwiping = false;
  const THRESHOLD = 60;

  document.addEventListener('touchstart', e => {
    // Ignorer si on est dans un modal, une popup, ou une entrée du journal (qui a
    // son propre geste de swipe copier/supprimer, cf initEntrySwipe — sans cette
    // exclusion les deux systèmes captaient le même geste en même temps et un
    // swipe pour copier/supprimer changeait aussi le jour.
    if (e.target.closest('.modal-overlay, .modal-sheet, .entry-detail-popup, .ctx-popup, .entry-item, #fab-menu')) return;
    if (currentPage !== 'journal') return;
    _jStartX = e.touches[0].clientX;
    _jStartY = e.touches[0].clientY;
    _jSwiping = true;
  }, { passive: true });

  document.addEventListener('touchend', e => {
    if (!_jSwiping) return;
    _jSwiping = false;
    if (e.target.closest('.modal-overlay, .modal-sheet, .entry-detail-popup, .ctx-popup, .entry-item, #fab-menu')) return;
    if (currentPage !== 'journal') return;
    const dx = e.changedTouches[0].clientX - _jStartX;
    const dy = e.changedTouches[0].clientY - _jStartY;
    // Ignorer si geste plus vertical qu'horizontal
    if (Math.abs(dy) > Math.abs(dx)) return;
    if (Math.abs(dx) < THRESHOLD) return;
    if (dx < 0) moveJournalDay(1);  // swipe gauche → jour suivant
    else moveJournalDay(-1);         // swipe droit → jour précédent
  }, { passive: true });
})();

// ── Popup détail entrée ──────────────────────────────────────────────────────
function _onEntryTap(el, ev) {
  // Un swipe en cours ne doit pas déclencher l'ouverture du détail
  if (el._wasSwiping) return;
  // Si les actions sont révélées, un tap referme au lieu d'ouvrir le détail
  if (el.classList.contains('swiped-open')) { _closeEntrySwipe(el); return; }
  // Entrée recette titre (📚) : pas de détail kcal (val toujours 0), menu dédié à la place
  // (renommer / supprimer la recette entière — ajouté le 06/09/2026, absent jusque-là :
  // aucune action possible sur ce titre une fois ses ingrédients supprimés un par un).
  if ((el.dataset.desc || '').startsWith('📚')) { _onRecipeTitleTap(el, ev); return; }
  const id = el.dataset.id;
  const desc = el.dataset.desc;
  const val = parseFloat(el.dataset.val) || 0;
  const prot = parseFloat(el.dataset.prot) || 0;
  const gluc = parseFloat(el.dataset.gluc) || 0;
  const lip = parseFloat(el.dataset.lip) || 0;
  const type = el.dataset.type;
  showEntryDetail(id, desc, val, prot, gluc, lip, type);
}

// ── Titre de recette dans le journal : renommer ou supprimer le groupe entier ──
function _onRecipeTitleTap(el, ev) {
  const id = parseInt(el.dataset.id);
  const cat = el.dataset.cat;
  showCtxPopup(ev, [
    { icon: 'pencil', label: 'Renommer', fn: `closeCtxPopup();renameRecipeTitle(${id})` },
    { icon: 'trash-2', label: 'Supprimer la recette', fn: `closeCtxPopup();deleteRecipeGroup(${id},'${cat}')`, danger: true }
  ]);
}
async function renameRecipeTitle(id) {
  const entry = currentEntries.find(e => e.id === id);
  if (!entry) return;
  const currentName = (entry.desc || '').replace(/^📚\s*/, '');
  const newName = prompt('Renommer la recette :', currentName);
  if (newName === null) return;
  const trimmed = newName.trim();
  if (!trimmed || trimmed === currentName) return;
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  await sb.from('entries').update({ desc: `📚 ${trimmed}` }).eq('id', id).eq('user_id', user.id);
  await loadData();
}
// Le titre (desc commençant par 📚) n'a pas d'identifiant de groupe stocké en base — pas de
// colonne dédiée pour ça. Le groupe est donc déduit de l'ordre d'insertion (currentEntries
// est trié par id croissant, cf loadData) : le titre + tous les items qui le suivent
// immédiatement dans la même catégorie, jusqu'au prochain titre 📚 ou la fin du repas — soit
// exactement ce que l'utilisateur voit visuellement groupé sous ce titre dans le journal.
async function deleteRecipeGroup(titleId, cat) {
  const items = currentEntries.filter(e => e.category === cat);
  const idx = items.findIndex(e => e.id === titleId);
  if (idx === -1) return;
  const group = [items[idx]];
  for (let i = idx + 1; i < items.length; i++) {
    if ((items[i].desc || '').startsWith('📚')) break;
    group.push(items[i]);
  }
  const name = (items[idx].desc || '').replace(/^📚\s*/, '');
  const extra = group.length - 1;
  const msg = extra > 0
    ? `Supprimer "${name}" et ${extra === 1 ? 'son ingrédient' : `ses ${extra} ingrédients`} du journal ?`
    : `Supprimer "${name}" du journal ?`;
  const ok = await showConfirm(msg, { danger: true });
  if (!ok) return;
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  await sb.from('entries').delete().in('id', group.map(e => e.id)).eq('user_id', user.id);
  await loadData();
}

// ── Swipe pour révéler Copier / Supprimer sur une entrée du journal ──────────
const ENTRY_SWIPE_W = 112;
function _closeEntrySwipe(item) {
  item.classList.remove('swiped-open');
  const inner = item.querySelector('.entry-item-inner');
  if (inner) inner.style.transform = '';
}
function initEntrySwipe() {
  document.querySelectorAll('#daily-list .entry-item-inner').forEach(inner => {
    const item = inner.closest('.entry-item');
    if (!item) return;
    let startX = 0, startY = 0, dx = 0, dragging = false, decided = false, isHorizontal = false;
    inner.addEventListener('pointerdown', (e) => {
      document.querySelectorAll('#daily-list .entry-item.swiped-open').forEach(other => { if (other !== item) _closeEntrySwipe(other); });
      startX = e.clientX; startY = e.clientY; dx = 0; dragging = true; decided = false; isHorizontal = false;
      inner.style.transition = 'none';
      try { inner.setPointerCapture(e.pointerId); } catch(err) {}
    });
    inner.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const ddx = e.clientX - startX, ddy = e.clientY - startY;
      if (!decided) {
        if (Math.abs(ddx) > 6 || Math.abs(ddy) > 6) { decided = true; isHorizontal = Math.abs(ddx) > Math.abs(ddy); } else return;
      }
      if (!isHorizontal) return;
      e.preventDefault();
      const base = item.classList.contains('swiped-open') ? -ENTRY_SWIPE_W : 0;
      dx = Math.max(-ENTRY_SWIPE_W, Math.min(0, base + ddx));
      inner.style.transform = `translateX(${dx}px)`;
      item._wasSwiping = true;
    });
    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      inner.style.transition = '';
      try { inner.releasePointerCapture(e.pointerId); } catch(err) {}
      if (isHorizontal) {
        if (dx < -ENTRY_SWIPE_W / 2) { inner.style.transform = `translateX(${-ENTRY_SWIPE_W}px)`; item.classList.add('swiped-open'); haptic(6); }
        else { _closeEntrySwipe(item); }
        setTimeout(() => { item._wasSwiping = false; }, 60);
      } else {
        item._wasSwiping = false;
      }
    };
    inner.addEventListener('pointerup', endDrag);
    inner.addEventListener('pointercancel', endDrag);
  });
}
function _swipeCopy(id) {
  const item = document.querySelector(`.entry-item[data-id="${id}"]`);
  if (item) _closeEntrySwipe(item);
  _copyEntry(id);
}
function _swipeDelete(id) {
  const item = document.querySelector(`.entry-item[data-id="${id}"]`);
  if (item) _closeEntrySwipe(item);
  del(id);
}

// ── Popup détail d'une entrée = écran d'édition (refonte du 07/12/2026, audit L2) ──
// Une seule action principale (Enregistrer, grisé tant que rien n'a changé), ☆ favori et menu ⋯
// pour le reste (Plus de champs, Corriger via IA, Déplacer/Copier, Ajouter à ma base, Supprimer).
// Fermer : tap dehors ou glisser vers le bas. La quantité se modifie directement ici, avec
// recalcul des kcal/macros à chaque chiffre tapé (avant : tableau en onchange, figé pendant la
// saisie, et bouton d'enregistrement qui n'apparaissait qu'après avoir quitté le champ).
let _detail = null; // contexte du popup ouvert
const _DETAIL_QTY_RE = /\((\d+(?:[.,]\d+)?)\s*(g|ml|cl)\)\s*$/i;

function showEntryDetail(id, descRaw, val, prot, gluc, lip, type) {
  _savedScrollY = window.scrollY; // Sauvegarder avant modal-open
  document.querySelectorAll('.entry-detail-popup, .entry-detail-overlay').forEach(e => e.remove());
  closeCtxPopup();
  id = parseInt(id) || id;
  const entry = currentEntries.find(e => String(e.id) === String(id));
  const parts = descRaw.split('||');
  const mainDesc = parts[0];
  const note = parts[1] || '';
  const ings = note.indexOf('→') > -1 ? _parseNoteIngredients(note) : [];
  const multi = type !== 'burn' && ings.length >= 2;
  const qm = mainDesc.match(_DETAIL_QTY_RE);
  // Quantité éditable directement : aliment ou boisson "Nom (45g)". Pas pour le sport (libellés
  // composés durée/distance/vitesse) ni les boissons en portions ("· 2 pintes (100cl)").
  const simple = type !== 'burn' && !multi && !!qm && mainDesc.indexOf('·') === -1;
  const name = qm ? mainDesc.slice(0, qm.index).trim() : mainDesc;
  // Favori (customFoods)
  const rawName = mainDesc.replace(/\s*[·(].*$/, '').trim().toLowerCase();
  const matchedFood = customFoods.find(f => f.name.toLowerCase() === rawName)
    || customFoods.find(f => rawName.includes(f.name.toLowerCase()));
  const isFav = !!matchedFood && favoriteIds.includes(matchedFood.id);
  _detail = {
    id, entry, mainDesc, note, name, type, val, prot, gluc, lip, multi, simple, matchedFood,
    qty: qm ? parseFloat(qm[1].replace(',', '.')) : 0,
    unit: qm ? qm[2].toLowerCase() : 'g',
    ings: multi ? ings.map(i => ({ ...i })) : [],
    origIngs: multi ? JSON.stringify(ings) : ''
  };
  const editable = simple || multi;
  const step = _detail.unit === 'cl' ? 5 : 10;

  const overlay = document.createElement('div');
  overlay.className = 'entry-detail-overlay';
  overlay.onclick = () => _closeDetailPopup();

  const popup = document.createElement('div');
  popup.className = 'entry-detail-popup';
  popup.innerHTML = `
    <div class="detail-handle"></div>
    <div class="entry-detail-head">
      <div class="entry-detail-title" id="detail-title">${escHtml(simple ? name : mainDesc)}</div>
      ${matchedFood ? `<button type="button" class="detail-icon-btn${isFav ? ' is-on' : ''}" onclick="_toggleFavFromPopup('${matchedFood.id}',${id})" aria-label="${isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}" title="${isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}"><i data-lucide="star" class="lc-icon"${isFav ? ' style="fill:currentColor;"' : ''}></i></button>` : ''}
      <button type="button" class="detail-icon-btn" onclick="_detailMenu(event)" aria-label="Plus d'actions" title="Plus d'actions"><i data-lucide="more-horizontal" class="lc-icon"></i></button>
    </div>
    <div class="entry-detail-macros" id="detail-macros"></div>
    ${simple ? `
    <div class="detail-qty">
      <button type="button" class="detail-qty-btn" onclick="_detailStep(-${step})" aria-label="Moins ${step} ${_detail.unit}">−</button>
      <label class="detail-qty-field"><input id="detail-qty" type="number" inputmode="decimal" min="0" step="any" value="${_detail.qty}" oninput="_detailRecalc()" aria-label="Quantité"><span>${_detail.unit}</span></label>
      <button type="button" class="detail-qty-btn" onclick="_detailStep(${step})" aria-label="Plus ${step} ${_detail.unit}">+</button>
    </div>` : ''}
    ${multi ? `<div class="entry-detail-note detail-ing-list" id="detail-ings"></div>` : ''}
    ${note && !ings.length ? `<div class="entry-detail-note">${escHtml(note)}</div>` : ''}
    ${editable
      ? `<button type="button" class="btn-primary detail-save" id="detail-save" disabled onclick="_saveDetail()">Enregistrer</button>`
      : `<button type="button" class="btn-primary detail-save" onclick="_closeDetailPopup();editEntry(${id})">Modifier</button>`}
  `;

  document.body.appendChild(overlay);
  document.body.appendChild(popup);
  document.body.classList.add('modal-open');
  if (multi) _detailRenderIngs();
  _detailRecalc();

  // Swipe vers le bas pour fermer
  let _pStartY = 0, _pDragging = false, _pScrollLocked = false;
  popup.addEventListener('touchstart', e => {
    const tag = e.target.tagName.toLowerCase();
    if (tag === 'button' || tag === 'input') return;
    _pStartY = e.touches[0].clientY;
    _pDragging = true;
    _pScrollLocked = false;
    popup.style.transition = 'none';
  }, { passive: true });
  popup.addEventListener('touchmove', e => {
    if (!_pDragging) return;
    const dy = e.touches[0].clientY - _pStartY;
    if (popup.scrollTop > 0 || dy < 0) {
      _pScrollLocked = true;
      popup.style.transform = '';
      return;
    }
    if (_pScrollLocked) return;
    popup.style.transform = `translateY(${Math.max(0, dy)}px)`;
  }, { passive: true });
  popup.addEventListener('touchend', e => {
    if (!_pDragging) return;
    _pDragging = false;
    if (_pScrollLocked) { _pScrollLocked = false; popup.style.transform = ''; return; }
    const dy = e.changedTouches[0].clientY - _pStartY;
    popup.style.transition = 'transform 0.28s ease';
    if (dy > 80) {
      popup.style.transform = `translateY(${popup.offsetHeight + 60}px)`;
      setTimeout(() => _closeDetailPopup(), 260);
    } else {
      popup.style.transform = '';
    }
  });
}

// Valeurs courantes (qté, kcal, macros, note) d'après la saisie dans le popup.
function _detailCompute() {
  const d = _detail;
  if (d.simple) {
    const q = Math.max(0, parseFloat((document.getElementById('detail-qty')?.value || '').replace(',', '.')) || 0);
    const r = d.qty > 0 ? q / d.qty : 1;
    return { qty: round1(q), val: Math.round(d.val * r), prot: round1(d.prot * r), gluc: round1(d.gluc * r), lip: round1(d.lip * r),
      changed: Math.abs(q - d.qty) > 1e-9 && q > 0 };
  }
  if (d.multi) {
    if (JSON.stringify(d.ings) === d.origIngs) return { qty: round1(d.ings.reduce((s, i) => s + i.qty, 0)), val: d.val, prot: d.prot, gluc: d.gluc, lip: d.lip, changed: false };
    const val = d.ings.reduce((s, i) => s + i.kcalTotal, 0);
    const qty = round1(d.ings.reduce((s, i) => s + i.qty, 0));
    const r = d.val > 0 ? val / d.val : 1;
    return { qty, val, prot: round1(d.prot * r), gluc: round1(d.gluc * r), lip: round1(d.lip * r),
      changed: JSON.stringify(d.ings) !== d.origIngs && d.ings.length > 0 };
  }
  return { qty: d.qty, val: d.val, prot: d.prot, gluc: d.gluc, lip: d.lip, changed: false };
}

function _detailRecalc() {
  const d = _detail; if (!d) return;
  const c = _detailCompute();
  const sign = d.type === 'burn' ? '−' : '+';
  const m = document.getElementById('detail-macros');
  if (m) m.innerHTML = `
    <span class="result-tag" style="background:rgba(99,102,241,0.15);color:var(--accent);font-size:12px;">${sign}${fmtNum(c.val)} kcal</span>
    ${c.prot ? `<span class="result-tag" style="background:rgba(52,211,153,0.1);color:#3dd68c;font-size:12px;">P ${c.prot}g</span>` : ''}
    ${c.gluc ? `<span class="result-tag" style="background:rgba(251,191,36,0.1);color:#fbbf24;font-size:12px;">G ${c.gluc}g</span>` : ''}
    ${c.lip ? `<span class="result-tag" style="background:rgba(249,115,22,0.1);color:#f97316;font-size:12px;">L ${c.lip}g</span>` : ''}`;
  if (d.multi) {
    const t = document.getElementById('detail-title');
    if (t) t.textContent = d.mainDesc.replace(_DETAIL_QTY_RE, `(${c.qty}${d.unit})`);
    const tot = document.getElementById('detail-ing-total');
    if (tot) tot.textContent = `${fmtNum(c.val)} kcal`;
  }
  const btn = document.getElementById('detail-save');
  if (btn) btn.disabled = !c.changed;
}

function _detailStep(delta) {
  const inp = document.getElementById('detail-qty'); if (!inp) return;
  const q = parseFloat((inp.value || '').replace(',', '.')) || 0;
  inp.value = Math.max(0, Math.round((q + delta) * 10) / 10);
  haptic(6);
  _detailRecalc();
}

// Entrée IA à plusieurs ingrédients : une ligne "Nom … [qté] kcal ✕" par ingrédient.
function _detailRenderIngs() {
  const el = document.getElementById('detail-ings'); if (!el) return;
  const ings = _detail.ings;
  el.innerHTML = ings.map((ing, i) => `
    <div class="detail-ing-row">
      <span class="detail-ing-name">${escHtml(ing.name.replace(/\s*\(estimation\)\s*/i, '').trim())}</span>
      <label class="detail-ing-qty"><input type="number" inputmode="decimal" min="0" step="any" value="${ing.qty}" oninput="_detailIngQty(${i},this.value)" aria-label="Quantité ${escHtml(ing.name)}"><span>${ing.unit || 'g'}</span></label>
      <span class="detail-ing-kcal" id="detail-ing-k-${i}">${fmtNum(ing.kcalTotal)} kcal</span>
      ${ings.length > 1 ? `<button type="button" class="ing-del-btn detail-ing-del" onclick="_detailIngRemove(${i})" aria-label="Retirer ${escHtml(ing.name)}">✕</button>` : '<span class="detail-ing-del"></span>'}
    </div>`).join('') + `
    <div class="ai-ing-total-row">
      <span style="font-size:12px;font-weight:700;color:var(--text);">TOTAL</span>
      <span id="detail-ing-total" style="font-size:14px;font-weight:800;color:var(--accent);"></span>
    </div>`;
}

function _detailIngQty(idx, raw) {
  const ing = _detail.ings[idx]; if (!ing) return;
  ing.qty = Math.max(0, parseFloat(String(raw).replace(',', '.')) || 0);
  ing.kcalTotal = Math.round(ing.kcal100 * ing.qty / 100);
  const k = document.getElementById(`detail-ing-k-${idx}`);
  if (k) k.textContent = `${fmtNum(ing.kcalTotal)} kcal`;
  _detailRecalc();
}

function _detailIngRemove(idx) {
  if (_detail.ings.length <= 1) return;
  _detail.ings.splice(idx, 1);
  _detailRenderIngs();
  _detailRecalc();
}

async function _saveDetail() {
  const d = _detail;
  const btn = document.getElementById('detail-save');
  if (!d || !btn || btn.disabled) return;
  const c = _detailCompute();
  if (!c.changed) return;
  btn.disabled = true; btn.textContent = '⏳';
  try {
    const { data: { user } } = await sb.auth.getUser();
    if (!user) throw new Error('non connecté');
    const main = d.mainDesc.replace(_DETAIL_QTY_RE, `(${c.qty}${d.unit})`);
    let note = '';
    if (d.multi) note = _buildIngNote(d.ings);
    else if (d.note) note = d.note.indexOf('→') > -1 ? _rescaleIngNote({ note: d.note, qty: d.qty, val: d.val }, c.qty, c.val) : d.note;
    const payload = { desc: main + (note ? '||' + note : ''), val: c.val, prot: c.prot, gluc: c.gluc, lip: c.lip, qty: c.qty };
    const { error } = await sb.from('entries').update(payload).eq('id', d.id).eq('user_id', user.id);
    if (error) throw error;
    haptic(10);
    _closeDetailPopup();
    loadData();
    if (currentPage === 'bilan') loadBilan();
    showToast('Modification enregistrée.', 'success');
  } catch (err) {
    console.error(err);
    showToast('Erreur : ' + (err.message || err), 'error');
    btn.textContent = 'Enregistrer';
    _detailRecalc();
  }
}

// Menu ⋯ du popup : actions secondaires.
function _detailMenu(ev) {
  const d = _detail; if (!d) return;
  const actions = [];
  if (d.type !== 'burn' || d.simple || d.multi) actions.push({ icon: 'sliders-horizontal', label: 'Plus de champs…', fn: `_closeDetailPopup();editEntry(${d.id})` });
  if (d.type !== 'burn') actions.push({ icon: 'sparkles', label: 'Corriger via IA', fn: '_detailEditViaAI()' });
  else actions.push({ icon: 'pencil', label: 'Modifier', fn: `_closeDetailPopup();editEntry(${d.id})` });
  actions.push({ icon: 'move', label: 'Déplacer ou copier', fn: `_moveCopyEntry(${d.id})` });
  if (d.type === 'food' && !d.matchedFood) actions.push({ icon: 'package-plus', label: 'Ajouter à ma base', fn: '_detailSaveToBase()' });
  actions.push({ icon: 'trash-2', label: 'Supprimer', fn: `_closeDetailPopup();del(${d.id})`, danger: true });
  showCtxPopup(ev, actions);
}

function _detailEditViaAI() {
  const d = _detail; if (!d) return;
  _editViaAI(d.id, d.mainDesc, d.val, d.prot, d.gluc, d.lip, d.note);
}

function _detailSaveToBase() {
  const d = _detail; if (!d) return;
  const q = d.qty || d.entry?.qty || 0;
  const per100 = x => q > 0 ? Math.round(x / q * 100 * 10) / 10 : x;
  _saveToBase(d.name.replace(/\s*\(.*$/, '').trim(), q > 0 ? Math.round(d.val / q * 100) : 0, per100(d.prot), per100(d.gluc), per100(d.lip), q || 100);
}

function _parseNoteIngredients(note) {
  return note.replace(/~/g, '').split('|').map(l => l.trim()).filter(l => l && l.indexOf('→') > -1 && !l.toUpperCase().startsWith('TOTAL')).map((line) => {
    const arrowIdx = line.indexOf('→');
    const namePart = line.substring(0, arrowIdx).trim();
    const rest = line.substring(arrowIdx + 1).trim();
    const dotIdx = rest.indexOf('·');
    const kcalTotalStr = dotIdx > -1 ? rest.substring(0, dotIdx).trim() : rest;
    const kcal100Str = dotIdx > -1 ? rest.substring(dotIdx + 1).trim() : '';
    // Reconnaît g, ml ET cl (le prompt IA autorise les 3 unités) ; le cl est converti en équivalent ml (×10)
    // pour rester cohérent avec la base kcal/100(g|ml) utilisée partout ailleurs.
    // Extract first number only (ignore macro annotations like "(15P,35G,11L)/100g")
    const kcalTotal = parseInt((kcalTotalStr.match(/(\d+)/) || [])[1]) || 0;
    const kcal100Parsed = parseInt((kcal100Str.match(/(\d+)/) || [])[1]) || 0;
    const toQty = m => parseFloat(m[1].replace(',', '.')) * (m[2].toLowerCase() === 'cl' ? 10 : 1);
    let qtyMatch = namePart.match(/(\d+(?:[.,]\d+)?)\s*(g|ml|cl)\s*$/i);
    const name = qtyMatch ? namePart.substring(0, qtyMatch.index).trim() : namePart;
    if (!qtyMatch) {
      // Quantité pas en fin de nom (ex. "Travers avec os 500g (estimé 300g net)") : on retient,
      // parmi les quantités citées, celle cohérente avec total/kcal100 ; à défaut la dernière.
      const cands = [...namePart.matchAll(/(\d+(?:[.,]\d+)?)\s*(g|ml|cl)\b/gi)];
      if (cands.length) {
        const fits = m => kcal100Parsed > 0 && kcalTotal > 0 && Math.abs(kcal100Parsed * toQty(m) / 100 - kcalTotal) <= Math.max(2, kcalTotal * 0.05);
        qtyMatch = cands.find(fits) || cands[cands.length - 1];
      }
    }
    let qty = qtyMatch ? toQty(qtyMatch) : 100;
    // Dernier filet : si la quantité retenue contredit total et kcal/100, on la déduit des deux
    // (sinon l'écran affiche p.ex. 100g × 250kcal/100g = 750kcal).
    if (kcal100Parsed > 0 && kcalTotal > 0 && Math.abs(kcal100Parsed * qty / 100 - kcalTotal) > Math.max(2, kcalTotal * 0.05)) {
      qty = Math.round(kcalTotal / kcal100Parsed * 100);
    }
    const kcal100 = kcal100Parsed || (qty > 0 ? Math.round(kcalTotal / qty * 100) : 0);
    // `qty` est déjà converti en équivalent ml pour le cl (voir ci-dessus) — l'unité mémorisée
    // suit cette même convention (cl -> "ml") plutôt que l'unité brute d'origine, pour rester
    // cohérente avec la valeur numérique réellement stockée/affichée ensuite.
    const unit = qtyMatch ? (qtyMatch[2].toLowerCase() === 'cl' ? 'ml' : qtyMatch[2].toLowerCase()) : 'g';
    return { name, qty, kcal100, kcalTotal, unit };
  });
}

// ── Helper fermeture popup ───────────────────────────────────────────────────
let _isTogglingFav = false;
async function _toggleFavFromPopup(foodId, entryId) {
  if (_isTogglingFav) return;
  _isTogglingFav = true;
  try {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  if (favoriteIds.includes(foodId)) {
    await sb.from('favorites').delete().eq('user_id', user.id).eq('food_id', foodId);
    favoriteIds = favoriteIds.filter(x => x !== foodId);
  } else {
    await sb.from('favorites').insert([{ user_id: user.id, food_id: foodId }]);
    favoriteIds.push(foodId);
  }
  _closeDetailPopup();
  loadData();
  } finally { _isTogglingFav = false; }
}

function _saveToBase(name, kcal100, prot100, gluc100, lip100, defaultQty) {
  _closeDetailPopup();
  openCustomFoodModal('');
  setTimeout(() => {
    document.getElementById('cf-name').value = name.replace(/\s*\(.*$/, '').trim();
    document.getElementById('cf-kcal').value = kcal100;
    document.getElementById('cf-p').value = prot100;
    document.getElementById('cf-g').value = gluc100;
    document.getElementById('cf-l').value = lip100;
    if (defaultQty) document.getElementById('cf-default-qty').value = defaultQty;
  }, 50);
}

// ── Mini popup contextuel ──────────────────────────────────────────────────
let _ctxPopup = null;
function closeCtxPopup() {
  if (_ctxPopup) { _ctxPopup.remove(); _ctxPopup = null; }
}
function showCtxPopup(e, actions) {
  e.stopPropagation();
  closeCtxPopup();
  const popup = document.createElement('div');
  popup.className = 'ctx-popup';
  popup.innerHTML = actions.map(a =>
    `<button class="ctx-popup-item${a.danger ? ' danger' : ''}" onclick="${a.fn}"><i data-lucide="${a.icon}" class="lc-icon"></i> ${a.label}</button>`
  ).join('');
  // Positionner près du tap
  const x = Math.min(e.clientX || e.touches?.[0]?.clientX || 100, window.innerWidth - 200);
  const y = Math.min(e.clientY || e.touches?.[0]?.clientY || 100, window.innerHeight - actions.length * 50 - 20);
  popup.style.cssText = `left:${x}px;top:${y}px;`;
  document.body.appendChild(popup);
  _ctxPopup = popup;
  setTimeout(() => document.addEventListener('click', closeCtxPopup, { once: true }), 10);
}

function _closeDetailPopup() {
  _detail = null;
  closeCtxPopup();
  document.querySelectorAll('.entry-detail-popup,.entry-detail-overlay').forEach(e => e.remove());
  document.body.classList.remove('modal-open');
}

// ── Déplacer ou copier une entrée (popups fusionnés le 07/12/2026, audit L4) ─────
// Un seul popup catégorie + date, deux boutons [Déplacer] [Copier]. Ouvert depuis le menu ⋯
// du popup de détail, ou par le balayage « Copier » d'une entrée (_swipeCopy).
let _mcEntryId = null;
function _moveCopyEntry(id) {
  _closeDetailPopup();
  _mcEntryId = id;
  const entry = currentEntries.find(e => String(e.id) === String(id));
  if (!entry) return;
  // Un exercice reste en Sport : on ne propose que le jour (Sport n'est pas un choix de repas).
  const isSport = entry.category === 'Sport';

  const overlay = document.createElement('div');
  overlay.className = 'entry-detail-overlay';
  overlay.onclick = () => _closeDetailPopup();

  const popup = document.createElement('div');
  popup.className = 'entry-detail-popup';
  popup.innerHTML = `
    <div class="detail-handle"></div>
    <div class="entry-detail-title" style="margin-bottom:4px;">Déplacer ou copier</div>
    <div style="font-size:13px;color:var(--muted);margin-bottom:16px;overflow-wrap:anywhere;">${escHtml((entry.desc || '').split('||')[0])}</div>
    ${isSport ? '' : `
    <div style="margin-bottom:12px;">
      <div class="eyebrow-label-block">Moment</div>
      <input type="hidden" id="mc-cat">
      <div id="mc-moments" role="group" aria-label="Moment de la journée" style="display:grid;grid-template-columns:repeat(5,1fr);gap:6px;">
        ${[['Petit-déjeuner','P-déj'],['Déjeuner','Déj'],['Dîner','Dîner'],['Snack','Snack'],['Boissons','Boissons']].map(([v, l]) =>
          `<button type="button" data-cat="${v}" aria-pressed="false" onclick="_mcPickMoment('${v}')" style="min-height:44px;padding:0 2px;border-radius:12px;border:1px solid var(--border2);background:var(--surface2);color:var(--text);font-size:13px;font-weight:600;font-family:'Inter',sans-serif;cursor:pointer;">${l}</button>`).join('')}
      </div>
    </div>
    `}
    <div style="margin-bottom:16px;">
      <label class="eyebrow-label-block" for="mc-date" style="display:flex;align-items:center;gap:6px;">Date <span id="mc-date-badge" style="display:none;font-size:10px;font-weight:700;color:var(--accent);background:rgba(124,111,255,0.12);border-radius:999px;padding:2px 8px;">Aujourd'hui</span></label>
      <input type="date" id="mc-date" oninput="_updateTodayBadge('mc-date','mc-date-badge')" style="width:100%;background:var(--surface2);border:1px solid var(--border2);border-radius:12px;padding:10px 14px;font-size:14px;color:var(--text);font-family:'Inter',sans-serif;outline:none;box-sizing:border-box;">
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
      <button type="button" class="action-btn action-cyan" style="margin-bottom:0;" onclick="_confirmMoveCopy('move')"><i data-lucide="move" class="lc-icon"></i> Déplacer</button>
      <button type="button" class="action-btn action-purple" style="margin-bottom:0;" onclick="_confirmMoveCopy('copy')"><i data-lucide="copy" class="lc-icon"></i> Copier</button>
    </div>
  `;

  document.body.appendChild(overlay);
  document.body.appendChild(popup);
  document.body.classList.add('modal-open');

  // Pré-rempli avec la catégorie actuelle, mais la date du jour (pas celle de l'entrée
  // d'origine) — cas d'usage le plus fréquent : reporter un repas déjà saisi vers aujourd'hui.
  if (!isSport) _mcPickMoment(entry.category);
  document.getElementById('mc-date').value = todayStr();
  _updateTodayBadge('mc-date', 'mc-date-badge');
}
// Moment de la journée en boutons visibles (demande du 07/12/2026 : la liste déroulante
// « Catégorie » cachait le choix). La valeur retenue reste dans le champ caché #mc-cat.
function _mcPickMoment(cat) {
  const inp = document.getElementById('mc-cat');
  if (!inp) return;
  inp.value = cat;
  document.querySelectorAll('#mc-moments button').forEach(b => {
    const on = b.dataset.cat === cat;
    b.setAttribute('aria-pressed', on);
    b.style.background = on ? 'var(--accent)' : 'var(--surface2)';
    b.style.borderColor = on ? 'var(--accent)' : 'var(--border2)';
    b.style.color = on ? '#fff' : 'var(--text)';
  });
}
// Anciens points d'entrée (menu, balayage) : même popup.
function _moveEntry(id) { _moveCopyEntry(id); }
function _copyEntry(id) { _moveCopyEntry(id); }

// Signale visuellement (badge + bordure accentuée) quand le champ date du popup
// Déplacer/Copier est réglé sur aujourd'hui — à l'ouverture et après modification.
function _updateTodayBadge(inputId, badgeId) {
  const inp = document.getElementById(inputId);
  const badge = document.getElementById(badgeId);
  if (!inp || !badge) return;
  const isToday = inp.value === todayStr();
  badge.style.display = isToday ? 'inline-block' : 'none';
  inp.style.borderColor = isToday ? 'var(--accent)' : 'var(--border2)';
}

let _mcBusy = false;
async function _confirmMoveCopy(mode) {
  if (_mcBusy) return;
  const cat = document.getElementById('mc-cat')?.value || 'Sport';
  const date = document.getElementById('mc-date')?.value;
  const entry = currentEntries.find(e => String(e.id) === String(_mcEntryId));
  if (!entry || !cat || !date) return;
  _mcBusy = true;
  try {
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return;
    let error;
    if (mode === 'move') {
      ({ error } = await sb.from('entries').update({ category: cat, date }).eq('id', entry.id).eq('user_id', user.id));
    } else {
      ({ error } = await sb.from('entries').insert([{
        user_id: user.id, type: entry.type, category: cat, desc: entry.desc,
        val: entry.val, prot: entry.prot, gluc: entry.gluc, lip: entry.lip,
        qty: entry.qty ?? null, kcal_100: entry.kcal_100 ?? null, date
      }]));
    }
    _closeDetailPopup();
    if (error) { console.error(error); showToast('Erreur : ' + error.message, 'error'); return; }
    haptic(10);
    showToast(mode === 'move' ? 'Déplacé ✓' : 'Copié ✓', 'success');
    goToJournalDate(date); // affiche le jour de destination
  } finally { _mcBusy = false; }
}

// ── Modifier via IA ───────────────────────────────────────────────────────────
let _editingEntryId = null;
function _editViaAI(id, mainDesc, val, prot, gluc, lip, note) {
  _closeDetailPopup();
  _editingEntryId = id;

  // Ouvrir le modal IA en mode édition
  aiCurrentCat = ''; _aiGlobalMode = true; _aiLastFoodNote = '';
  const fab = document.getElementById('fab-btn');
  if (fab) fab.style.display = 'none';

  // Init modal
  aiChatHistory = []; _aiLastFoodNote = '';
  document.getElementById('ai-chat-log').innerHTML = '';
  clearAIInput();
  document.getElementById('ai-result').style.display = 'none';
  document.getElementById('ai-loading').style.display = 'none';
  document.getElementById('ai-error').style.display = 'none';
  const dEl = document.getElementById('ai-target-date');
  if (dEl) { const entry = currentEntries.find(e=>e.id===id); dEl.value = entry?.date || journalDateStr(); dEl.style.color='var(--text)'; }
  const catEl = document.getElementById('ai-target-cat');
  if (catEl) { const entry = currentEntries.find(e=>e.id===id); catEl.value = entry?.category || ''; }

  document.getElementById('modal-ai').classList.add('open');
  document.body.classList.add('modal-open');

  // Message système pour indiquer le mode édition
  const entryCtx = `Tu modifies une entrée existante. Détails actuels :
Nom : ${mainDesc}
Valeur : ${val} kcal | Prot : ${prot}g | Gluc : ${gluc}g | Lip : ${lip}g
${note ? 'Composition : ' + note.replace(/\|/g, ' | ') : ''}
L'utilisateur va te demander de modifier cette entrée. Recalcule tout et réponds avec le JSON mis à jour.`;

  // Injecter dans le chat comme contexte
  addChatMessage('ai', `Je vais modifier "${mainDesc}" (${val} kcal). Que veux-tu changer ?`);
  aiChatHistory.push({ role: 'user', parts: [{ text: entryCtx }] });
  aiChatHistory.push({ role: 'model', parts: [{ text: `Compris. Je vais modifier "${mainDesc}". Que souhaites-tu changer ?` }] });

  // Override du bouton Confirmer pour mettre à jour au lieu d'insérer
  document.getElementById('ai-add-btn').textContent = '✓ Mettre à jour';
  document.getElementById('ai-add-btn').onclick = () => _confirmAIEdit();

  setTimeout(() => document.getElementById('ai-input').focus(), 180);
}

async function _confirmAIEdit() {
  if (!_editingEntryId) { addAIEntry(); return; }
  const q = parseFloat(document.getElementById('ai-qty').value) || 100;
  const k = parseFloat(document.getElementById('ai-kcal').value) || 0;
  const p = parseFloat(document.getElementById('ai-p').value) || 0;
  const g = parseFloat(document.getElementById('ai-g').value) || 0;
  const l = parseFloat(document.getElementById('ai-l').value) || 0;
  const isSport = document.getElementById('ai-label-qty').textContent === 'Durée (min)';
  const factor = isSport ? q / 60 : q / 100;
  const val = Math.round(k * factor);
  const label = document.getElementById('ai-calc-sub').textContent || '';
  // Garde isSport alignée sur addAIEntry() : _aiLastFoodNote n'est mise à jour que par la
  // branche "food" de la réponse IA, jamais réinitialisée par une réponse "sport" — sans
  // cette garde, une note food périmée d'un échange précédent pouvait s'accrocher à une
  // entrée sport (audit du 11/09/2026).
  const _al = _alignAINote(isSport ? '' : (_aiLastFoodNote || ''), q, val);
  const aiNote = _al.note;
  const desc = aiNote ? `${label} (${q}${isSport?'min':'g'})||${aiNote}` : `${label} (${q}${isSport?'min':'g'})`;

  const { data: { user } } = await sb.auth.getUser();
  await sb.from('entries').update({
    desc,
    val: _al.val,
    qty: isSport ? null : q,
    kcal_100: isSport ? null : k,
    prot: isSport ? 0 : Math.round(p * factor * 10) / 10,
    gluc: isSport ? 0 : Math.round(g * factor * 10) / 10,
    lip: isSport ? 0 : Math.round(l * factor * 10) / 10,
  }).eq('id', _editingEntryId).eq('user_id', user.id);

    _editingEntryId = null;
  document.getElementById('ai-add-btn').textContent = '✓ Confirmer et ajouter';
  document.getElementById('ai-add-btn').onclick = () => addAIEntry();
  haptic(10);
  _closeDetailPopup();
closeAIModal();
  loadData();
}


let _copyMealSourceCat = null;
function openCopyMealModal(cat) {
  _copyMealSourceCat = cat;
  // Default: same cat, today
  document.getElementById('copy-meal-cat').value = cat;
  document.getElementById('copy-meal-date').value = journalDateStr();
  document.getElementById('modal-copy-meal').classList.add('open');
}
function closeCopyMealModal() { document.getElementById('modal-copy-meal').classList.remove('open'); }
async function confirmCopyMeal() {
  if (!_copyMealSourceCat) return;
  const destCat = document.getElementById('copy-meal-cat').value;
  const destDate = document.getElementById('copy-meal-date').value;
  if (!destDate) { showToast('Choisis une date.', 'error'); return; }
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  const sourceEntries = currentEntries.filter(e => e.category === _copyMealSourceCat && e.type === 'food');
  if (!sourceEntries.length) { closeCopyMealModal(); return; }
  const btn = document.querySelector('#modal-copy-meal .btn-primary');
  btn.textContent = '⏳'; btn.disabled = true;
  for (const e of sourceEntries) {
    await sb.from('entries').insert([{
      user_id: user.id,
      type: e.type,
      category: destCat,
      desc: e.desc,
      val: e.val,
      prot: e.prot,
      gluc: e.gluc,
      lip: e.lip,
      date: destDate
    }]);
  }
  btn.textContent = '📋 Copier'; btn.disabled = false;
  closeCopyMealModal();
  goToJournalDate(destDate); // affiche le jour de destination
  // Show toast
  const toast = document.createElement('div');
  toast.textContent = `📋 ${sourceEntries.length} entrée(s) copiée(s) vers ${destCat}`;
  toast.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:var(--surface);border:1px solid var(--accent);color:var(--accent);padding:10px 18px;border-radius:20px;font-size:12px;font-weight:700;z-index:999;';
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}

async function del(id) {
  id = parseInt(id) || id;
  const entry = currentEntries.find(e => e.id === id);
  // Supprimer l'événement Google Calendar si présent
  if (entry?.desc?.includes('|||gcal:')) {
    const gcalId = entry.desc.split('|||gcal:')[1];
    if (gcalId && gcalIsConfigured()) {
      try {
        if (!_gcalToken || Date.now() >= _gcalTokenExpiry) await gcalPreAuth();
        if (_gcalToken) {
          await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${gcalId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${_gcalToken}` }
          });
        }
      } catch(e) { console.warn('gcal delete:', e); }
    }
  }
  haptic(6);
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  await sb.from('entries').delete().eq('id', id).eq('user_id', user.id);
  loadData();
  if (currentPage === 'bilan') loadBilan();
  // Toast undo
  if (entry) {
    document.querySelectorAll('.undo-toast').forEach(t => t.remove());
    const toast = document.createElement('div');
    toast.className = 'undo-toast';
    toast.style.cssText = 'position:fixed;bottom:90px;left:50%;transform:translateX(-50%);background:var(--surface2);border:1px solid var(--border2);color:var(--text);padding:10px 16px;border-radius:20px;font-size:13px;font-weight:600;z-index:9999;display:flex;align-items:center;gap:10px;box-shadow:0 4px 20px rgba(0,0,0,0.3);white-space:nowrap;animation:fadeUp 0.2s ease;';
    const entryJson = JSON.stringify(entry).replace(/&/g,'&amp;').replace(/'/g,'&#39;').replace(/"/g,'&quot;');
    toast.innerHTML = `Supprimé <button class="undo-btn" style="background:var(--accent);color:#fff;border:none;border-radius:12px;padding:4px 10px;font-size:12px;font-weight:700;cursor:pointer;touch-action:manipulation;" onclick="undoDel(this)">Annuler</button>`;
    toast.querySelector('.undo-btn').dataset.entry = JSON.stringify(entry);
    document.body.appendChild(toast);
    setTimeout(() => { if (toast.parentNode) toast.remove(); }, 4000);
  }
}

// Toast « ✓ X ajouté · Annuler » de l'ajout en série : en haut de l'écran, pour ne pas
// couvrir le formulaire d'ajout resté ouvert ; Annuler supprime l'entrée tout juste créée.
function showAddedUndoToast(label, id) {
  document.querySelectorAll('.app-toast, .added-toast').forEach(t => t.remove());
  const toast = document.createElement('div');
  toast.className = 'added-toast';
  toast.innerHTML = `<span class="added-toast-text">✓ ${escHtml(label)} ajouté</span><button class="added-toast-undo" onclick="undoAdd(this)">Annuler</button>`;
  toast.querySelector('.added-toast-undo').dataset.id = id;
  document.body.appendChild(toast);
  haptic(6);
  // 7 s : à 4 s, le bandeau disparaissait avant qu'on ait le temps d'atteindre « Annuler » (test live 07/12)
  setTimeout(() => { if (toast.parentNode) toast.remove(); }, 7000);
}
async function undoAdd(btn) {
  const toast = btn.closest('.added-toast');
  if (toast) toast.remove();
  try {
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return;
    const { error } = await sb.from('entries').delete().eq('id', btn.dataset.id).eq('user_id', user.id);
    if (error) { showToast('Erreur : ' + error.message, 'error'); return; }
    loadData();
    if (currentPage === 'bilan') loadBilan();
    showToast('Ajout annulé.', 'info');
  } catch(e) { console.error('undoAdd:', e); }
}
async function undoDel(btn) {
  const toast = btn.closest('.undo-toast');
  if (toast) toast.remove();
  try {
    const entry = JSON.parse(btn.dataset.entry);
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return;
    const { id, ...rest } = entry;
    await sb.from('entries').insert([{ ...rest, user_id: user.id }]);
    haptic(10);
    loadData();
    if (currentPage === 'bilan') loadBilan();
  } catch(e) { console.error('undoDel:', e); }
}
async function clearMealEntries(cat) {
if (!(await showConfirm(`Supprimer tous les aliments de ${cat} ?`, {danger:true}))) return;
const { data: { user } } = await sb.auth.getUser();
if (!user) return;
const entriesToDelete = currentEntries.filter(e => e.category === cat && e.type === 'food');
for (const entry of entriesToDelete) {
await sb.from('entries').delete().eq('id', entry.id).eq('user_id', user.id);
}
loadData();
}
let authMode = 'login';
function toggleAuthMode() {
authMode = authMode === 'login' ? 'signup' : 'login';
document.getElementById('auth-submit-btn').textContent = authMode === 'login' ? 'Se connecter' : 'Créer mon compte';
document.getElementById('auth-toggle-btn').textContent = authMode === 'login' ? "Pas encore de compte ? S'inscrire" : 'Déjà un compte ? Se connecter';
document.getElementById('auth-error').style.display = 'none';
}
async function handleAuth() {
const email = document.getElementById('auth-email').value.trim(), pass = document.getElementById('auth-pass').value;
document.getElementById('auth-error').style.display = 'none';
try {
let error;
if (authMode === 'signup') {
const res = await sb.auth.signUp({ email, password: pass });
error = res.error;
if (!error) { document.getElementById('auth-error').style.display = 'block'; document.getElementById('auth-error').style.color = 'var(--green)'; document.getElementById('auth-error').textContent = 'Compte créé ! Vérifie ton email pour confirmer.'; return; }
} else {
const res = await sb.auth.signInWithPassword({ email, password: pass });
error = res.error;
}
if (error) { document.getElementById('auth-error').style.display = 'block'; document.getElementById('auth-error').textContent = error.message; }
} catch(e) { document.getElementById('auth-error').style.display = 'block'; document.getElementById('auth-error').textContent = e.message; }
}
let _fabOpen = false;
function toggleFab() {
  _fabOpen ? closeFab() : openFab();
}
function openFab() {
  _fabOpen = true;
  const menu = document.getElementById('fab-menu');
  const overlay = document.getElementById('fab-overlay');
  const btn = document.getElementById('fab-btn');
  menu.style.display = 'flex';
  overlay.style.display = 'block';
  btn.style.transform = 'rotate(45deg)';
  btn.style.boxShadow = '0 4px 28px rgba(0,200,150,0.6)';
  // Stagger items
  menu.querySelectorAll('.fab-item').forEach((el, i) => {
    el.style.animationDelay = i * 0.04 + 's';
  });
}
function closeFab() {
  _fabOpen = false;
  document.getElementById('fab-menu').style.display = 'none';
  document.getElementById('fab-overlay').style.display = 'none';
  const btn = document.getElementById('fab-btn');
  btn.style.transform = '';
  btn.style.boxShadow = '0 4px 20px rgba(0,200,150,0.4)';
}

init();

// Fix mobile cursor bug: blur+refocus input when returning to app
// + rechargement des données au retour au premier plan (12/10/2026) : Android suspend le
// WebSocket Realtime quand l'app est en arrière-plan, et les changements faits pendant ce temps
// (sync Health Connect via hc-webhook, saisie depuis un autre appareil) ne sont jamais rejoués —
// le journal restait figé jusqu'au bouton 🔄. Seuil de 30 s pour ignorer un simple aller-retour.
let _hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { _hiddenAt = Date.now(); return; }
  if (document.visibilityState === 'visible') {
    if (_hiddenAt && Date.now() - _hiddenAt > 30000) {
      loadData();
      if (currentPage === 'bilan') loadBilan();
    }
    _hiddenAt = 0;
    const aiModal = document.getElementById('modal-ai');
    if (aiModal && aiModal.classList.contains('open')) {
      const inp = document.getElementById('ai-input');
      if (inp) {
        inp.blur();
        setTimeout(() => inp.focus(), 150);
      }
    }
  }
});
function logout() { sb.auth.signOut().then(() => location.reload()); }
function openSportFavsModal() {
currentSportTab = 'walk';
renderSportFavsTabBtns();
renderSportFavsContent();
document.getElementById('modal-sport-favs').classList.add('open');
document.body.classList.add('modal-open');
}
function closeSportFavsModal() { blurActiveAddressInput(); document.getElementById('modal-sport-favs').classList.remove('open'); document.body.classList.remove('modal-open'); }
function switchSportTab(tab) { currentSportTab = tab; renderSportFavsTabBtns(); renderSportFavsContent(); }
function renderSportFavsTabBtns() {
document.getElementById('sport-tab-walk').classList.toggle('active', currentSportTab === 'walk');
document.getElementById('sport-tab-bike').classList.toggle('active', currentSportTab === 'bike');
}
function renderSportFavsContent(editIdx = -1, editType = null) {
const el = document.getElementById('sport-favs-content');
if (currentSportTab === 'walk') {
if (!walkFavorites.length) { el.innerHTML = emptyStateHTML('route', 'Aucun trajet favori.'); return; }
el.innerHTML = walkFavorites.map((f, i) => {
  if (editType === 'walk' && editIdx === i) {
    return `<div class="sport-fav-item" style="flex-direction:column;align-items:stretch;gap:8px;background:var(--surface3);">
<div style="font-size:10px;font-weight:700;color:var(--accent);text-transform:uppercase;letter-spacing:1px;display:flex;align-items:center;gap:4px;"><i data-lucide="pencil" class="lc-icon-sm"></i> Modifier le trajet</div>
<div class="setting-row" style="margin:0;"><label style="font-size:11px;">Nom</label><input id="sf-edit-name" class="text-input" type="text" value="${escHtml(f.name)}" style="font-size:12px;"></div>
<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;">
<div class="input-box" style="margin:0;"><label>Distance (km)</label><input id="sf-edit-dist" type="number" inputmode="decimal" value="${f.distance}" step="0.1" min="0"></div>
<div class="input-box" style="margin:0;"><label>Durée (min)</label><input id="sf-edit-dur" type="number" inputmode="decimal" value="${f.duration}" min="1"></div>
<div class="input-box" style="margin:0;"><label>Kcal</label><input id="sf-edit-kcal" type="number" inputmode="decimal" value="${f.kcal}" min="0"></div>
</div>
<div style="display:flex;gap:7px;">
<button class="btn-cancel" style="flex:1;font-size:12px;" onclick="renderSportFavsContent()">Annuler</button>
<button class="btn-primary" style="flex:2;font-size:12px;" onclick="saveWalkFavEdit(${i})">✓ Enregistrer</button>
</div>
</div>`;
  }
  return `<div class="sport-fav-item" data-idx="${i}" data-type="walk" style="display:flex;align-items:center;gap:6px;cursor:default;">
<span class="drag-handle" style="cursor:grab;color:var(--muted);font-size:18px;padding:0 4px;touch-action:none;">⠿</span>
<div class="builder-main" style="flex:1;cursor:pointer;" onclick="loadWalkFavQuick(${i})">
<div class="builder-title">${escHtml(f.name)}</div>
<div class="builder-sub">${f.distance} km · ~${f.duration} min · ~${walkFavKcal(f)} kcal</div>
</div>
<div class="food-item-actions">
<button class="food-btn" onclick="event.stopPropagation();showCtxPopup(event,[{icon:'pencil',label:'Modifier',fn:'closeCtxPopup();renderSportFavsContent(${i},\'walk\')'},{icon:'trash-2',label:'Supprimer',fn:'closeCtxPopup();deleteWalkFav(${i})',danger:true}])">⋯</button>
</div>
</div>`;
}).join('');
initSportFavsDrag(el, 'walk');
} else {
if (!bikeFavorites.length) { el.innerHTML = emptyStateHTML('bike', 'Aucune sortie vélo favorite.'); return; }
el.innerHTML = bikeFavorites.map((f, i) => {
  if (editType === 'bike' && editIdx === i) {
    return `<div class="sport-fav-item" style="flex-direction:column;align-items:stretch;gap:8px;background:var(--surface3);">
<div style="font-size:10px;font-weight:700;color:var(--accent);text-transform:uppercase;letter-spacing:1px;display:flex;align-items:center;gap:4px;"><i data-lucide="pencil" class="lc-icon-sm"></i> Modifier la sortie</div>
<div class="setting-row" style="margin:0;"><label style="font-size:11px;">Nom</label><input id="sf-edit-name" class="text-input" type="text" value="${escHtml(f.name)}" style="font-size:12px;"></div>
<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;">
<div class="input-box" style="margin:0;"><label>Vitesse (km/h)</label><input id="sf-edit-speed" type="number" inputmode="decimal" value="${f.speed}" step="0.5" min="0"></div>
<div class="input-box" style="margin:0;"><label>Durée (min)</label><input id="sf-edit-dur" type="number" inputmode="decimal" value="${f.duration}" min="1"></div>
<div class="input-box" style="margin:0;"><label>Kcal</label><input id="sf-edit-kcal" type="number" inputmode="decimal" value="${f.kcal}" min="0"></div>
</div>
<div style="display:flex;gap:7px;">
<button class="btn-cancel" style="flex:1;font-size:12px;" onclick="renderSportFavsContent()">Annuler</button>
<button class="btn-primary" style="flex:2;font-size:12px;" onclick="saveBikeFavEdit(${i})">✓ Enregistrer</button>
</div>
</div>`;
  }
  return `<div class="sport-fav-item" data-idx="${i}" data-type="bike" style="display:flex;align-items:center;gap:6px;cursor:default;">
<span class="drag-handle" style="cursor:grab;color:var(--muted);font-size:18px;padding:0 4px;touch-action:none;">⠿</span>
<div class="builder-main" style="flex:1;cursor:pointer;" onclick="loadBikeFavQuick(${i})">
<div class="builder-title">${escHtml(f.name)}</div>
<div class="builder-sub">${f.speed} km/h · ${f.duration} min · ~${f.kcal} kcal</div>
</div>
<div class="food-item-actions">
<button class="food-btn" onclick="event.stopPropagation();showCtxPopup(event,[{icon:'pencil',label:'Modifier',fn:'closeCtxPopup();renderSportFavsContent(${i},\'bike\')'},{icon:'trash-2',label:'Supprimer',fn:'closeCtxPopup();deleteBikeFav(${i})',danger:true}])">⋯</button>
</div>
</div>`;
}).join('');
initSportFavsDrag(el, 'bike');
}
}
function initSportFavsDrag(container, type) {
  const arr = type === 'walk' ? walkFavorites : bikeFavorites;
  initTouchReorder(container, arr, () => { saveSettingsLocal(); pushSettingsRemote(); renderSportFavsContent(); });
}

function saveWalkFavEdit(i) {
  const name = document.getElementById('sf-edit-name')?.value.trim();
  const dist = parseFloat(document.getElementById('sf-edit-dist')?.value) || 0;
  const dur  = parseFloat(document.getElementById('sf-edit-dur')?.value) || 0;
  const kcal = parseFloat(document.getElementById('sf-edit-kcal')?.value) || 0;
  if (!name) { document.getElementById('sf-edit-name')?.focus(); return; }
  walkFavorites[i] = { ...walkFavorites[i], name, distance: dist, duration: dur, kcal };
  saveSettingsLocal(); pushSettingsRemote();
  renderSportFavsContent();
}
function saveBikeFavEdit(i) {
  const name  = document.getElementById('sf-edit-name')?.value.trim();
  const speed = parseFloat(document.getElementById('sf-edit-speed')?.value) || 0;
  const dur   = parseFloat(document.getElementById('sf-edit-dur')?.value) || 0;
  const kcal  = parseFloat(document.getElementById('sf-edit-kcal')?.value) || 0;
  if (!name) { document.getElementById('sf-edit-name')?.focus(); return; }
  bikeFavorites[i] = { ...bikeFavorites[i], name, speed, duration: dur, kcal };
  saveSettingsLocal(); pushSettingsRemote();
  renderSportFavsContent();
}
function openWalkAdvanced() { closeSportFavsModal(); openModal('Sport'); selectWalkMode(); }
function openCreateWalkFav() {
  const el = document.getElementById('sport-favs-content');
  el.innerHTML = `<div class="sport-fav-item" style="flex-direction:column;align-items:stretch;gap:8px;background:var(--surface3);">
<div style="font-size:10px;font-weight:700;color:var(--green);text-transform:uppercase;letter-spacing:1px;">+ Nouveau trajet marche</div>
<div class="setting-row" style="margin:0;"><label style="font-size:11px;">Nom</label><input id="sf-new-name" class="text-input" type="text" placeholder="Ex : Chez moi → Bureau" style="font-size:12px;"></div>
<div class="setting-row" style="margin:0;"><label style="font-size:11px;">Départ</label><input id="sf-new-from" class="text-input walk-places-input" type="text" placeholder="Adresse de départ" style="font-size:12px;" autocomplete="off"></div>
<div class="setting-row" style="margin:0;"><label style="font-size:11px;">Arrivée</label><input id="sf-new-to" class="text-input walk-places-input" type="text" placeholder="Adresse d'arrivée" style="font-size:12px;" autocomplete="off"></div>
<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;">
<div class="input-box" style="margin:0;"><label>Distance (km)</label><input id="sf-new-dist" type="number" inputmode="decimal" placeholder="0" step="0.1" min="0"></div>
<div class="input-box" style="margin:0;"><label>Durée (min)</label><input id="sf-new-dur" type="number" inputmode="decimal" placeholder="0" min="1"></div>
<div class="input-box" style="margin:0;"><label>Kcal (auto)</label><input id="sf-new-kcal" type="number" inputmode="decimal" placeholder="auto" min="0"></div>
</div>
<div style="display:flex;gap:7px;">
<button class="btn-cancel" style="flex:1;font-size:12px;" onclick="renderSportFavsContent()">Annuler</button>
<button class="btn-primary" style="flex:2;font-size:12px;" onclick="confirmCreateWalkFav()">✓ Créer</button>
</div>
</div>` + el.innerHTML;
  setTimeout(() => {
    document.getElementById('sf-new-name')?.focus();
    if (GMAPS_API_KEY && _googleMapsReady) _attachPlacesAutocomplete();
  }, 80);
}
function confirmCreateWalkFav() {
  const name = document.getElementById('sf-new-name')?.value.trim();
  const from = document.getElementById('sf-new-from')?.value.trim() || '';
  const to   = document.getElementById('sf-new-to')?.value.trim() || '';
  const dist = parseFloat(document.getElementById('sf-new-dist')?.value) || 0;
  const dur  = parseFloat(document.getElementById('sf-new-dur')?.value) || 0;
  let kcal   = parseFloat(document.getElementById('sf-new-kcal')?.value) || 0;
  if (!name || !dur) { showToast('Nom et durée requis.', 'error'); return; }
  if (!kcal) { const spd = dist && dur ? round1(dist/(dur/60)) : 5; kcal = calcWalkKcal(spd, dur); }
  walkFavorites.unshift({ name, from, to, roundtrip: false, distance: dist, duration: dur, kcal });
  saveSettingsLocal(); pushSettingsRemote();
  renderSportFavsContent();
}
function openBikeAdvanced() { closeSportFavsModal(); openModal('Sport'); selectBikeMode(); }
function openCreateBikeFav() {
  const el = document.getElementById('sport-favs-content');
  el.innerHTML = `<div class="sport-fav-item" style="flex-direction:column;align-items:stretch;gap:8px;background:var(--surface3);">
<div style="font-size:10px;font-weight:700;color:var(--green);text-transform:uppercase;letter-spacing:1px;">+ Nouvelle sortie vélo</div>
<div class="setting-row" style="margin:0;"><label style="font-size:11px;">Nom</label><input id="sf-new-name" class="text-input" type="text" placeholder="Ex : Tour du parc" style="font-size:12px;"></div>
<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;">
<div class="input-box" style="margin:0;"><label>Vitesse (km/h)</label><input id="sf-new-speed" type="number" inputmode="decimal" placeholder="18" step="0.5" min="0"></div>
<div class="input-box" style="margin:0;"><label>Durée (min)</label><input id="sf-new-dur" type="number" inputmode="decimal" placeholder="0" min="1"></div>
<div class="input-box" style="margin:0;"><label>Kcal (auto)</label><input id="sf-new-kcal" type="number" inputmode="decimal" placeholder="auto" min="0"></div>
</div>
<div style="display:flex;gap:7px;">
<button class="btn-cancel" style="flex:1;font-size:12px;" onclick="renderSportFavsContent()">Annuler</button>
<button class="btn-primary" style="flex:2;font-size:12px;" onclick="confirmCreateBikeFav()">✓ Créer</button>
</div>
</div>` + el.innerHTML;
  setTimeout(() => document.getElementById('sf-new-name')?.focus(), 80);
}
function confirmCreateBikeFav() {
  const name  = document.getElementById('sf-new-name')?.value.trim();
  const speed = parseFloat(document.getElementById('sf-new-speed')?.value) || 18;
  const dur   = parseFloat(document.getElementById('sf-new-dur')?.value) || 0;
  let kcal    = parseFloat(document.getElementById('sf-new-kcal')?.value) || 0;
  if (!name || !dur) { showToast('Nom et durée requis.', 'error'); return; }
  if (!kcal) kcal = calcBikeKcal(speed, dur);
  bikeFavorites.unshift({ name, speed, duration: dur, kcal });
  saveSettingsLocal(); pushSettingsRemote();
  renderSportFavsContent();
}
function editWalkFav(i) {
const f = walkFavorites[i];
if (!f) return;
closeSportFavsModal();
openModal('Sport');
selectWalkMode();
setWalkMode('route');
const wSteps = document.querySelectorAll('.walk-step-input'); if(wSteps[0]) wSteps[0].value = f.from || '';
if(wSteps[wSteps.length-1]) wSteps[wSteps.length-1].value = f.to || '';
document.getElementById('walk-roundtrip').checked = f.roundtrip || false;
routeBaseDistance = f.distance;
routeBaseDuration = f.duration;
currentRouteData = { distance: f.distance, from: f.from, to: f.to, roundtrip: f.roundtrip };
currentWalkFavName = f.name;
document.getElementById('walk-route-result').style.display = 'block';
document.getElementById('walk-route-result').innerHTML = `<i data-lucide="star" class="lc-icon-sm"></i> <strong>${escHtml(f.name)}</strong> · ${f.distance} km · ~${f.duration} min`;
document.getElementById('walk-custom-dur-box').style.display = 'block';
document.getElementById('walk-custom-dur').value = f.duration;
document.getElementById('save-route-btn').style.display = 'inline-block';
document.getElementById('save-route-btn').dataset.dist = f.distance;
document.getElementById('save-route-btn').dataset.dur = f.duration;
document.getElementById('save-route-btn').dataset.kcal = f.kcal;
updateRouteCalc(f.distance, f.duration);
_updateWalkNotCalcHint();
}
function editBikeFav(i) {
const f = bikeFavorites[i];
if (!f) return;
closeSportFavsModal();
openModal('Sport');
selectBikeMode();
setBikeMode('speed');
document.getElementById('in-qty').value = f.duration;
document.getElementById('in-kcal').value = f.speed;
currentWalkFavName = f.name;
recalc();
}
function openSportFavDateModal(rid, type) {
document.getElementById('sport-fav-date-rid').value = rid;
document.getElementById('sport-fav-date-type').value = type;
updateSportFavDateUI();
document.getElementById('modal-sport-fav-date').classList.add('open');
}
function closeSportFavDateModal() {
document.getElementById('modal-sport-fav-date').classList.remove('open');
}
// ── Marche auto (pas Health Connect, à la demande) ─────────────────────────────
// Aucune entrée de marche n'est créée automatiquement par la synchro du téléphone (hc-webhook v9,
// choix de l'utilisateur) : ce modal demande à hc-webhook (v11, JWT de session) un aperçu des vraies
// marches détectées pour le jour choisi — chacune à sa vitesse mesurée (une marche lente reste lente),
// distance Fit corrigée du % choisi (Fit paraît sous-estimer la foulée) — puis crée/met à jour
// l'entrée « 🚶 Marche auto » (tag hc:auto-AAAA-MM-JJ) sur validation. Détail : SYNC_PAS_HEALTH_CONNECT.md.
// +8 % par défaut : l'app Fit affiche 7 à 9 % de plus que ce qu'elle écrit dans Health Connect les
// jours de marche (relevé le 12/10/2026, voir SYNC_PAS_HEALTH_CONNECT.md).
const WALK_AUTO_DEFAULT_CORRECTION = 8;
let _walkAutoTimer = null, _walkAutoReq = 0;
function openWalkAutoModal() {
  document.getElementById('walk-auto-date').value = document.getElementById('in-entry-date').value || journalDateStr();
  let corr = WALK_AUTO_DEFAULT_CORRECTION;
  try { const v = parseFloat(localStorage.getItem('walkAutoCorrection')); if (v >= -30 && v <= 60) corr = v; } catch (e) {}
  document.getElementById('walk-auto-corr').value = corr;
  document.getElementById('modal-walk-auto').classList.add('open');
  refreshWalkAuto();
}
function closeWalkAutoModal() {
  clearTimeout(_walkAutoTimer);
  _walkAutoReq++;
  document.getElementById('modal-walk-auto').classList.remove('open');
}
function onWalkAutoInput() { clearTimeout(_walkAutoTimer); _walkAutoTimer = setTimeout(refreshWalkAuto, 500); }
async function callWalkAuto(date, correction, commit) {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) throw new Error('Session expirée — reconnecte-toi');
  const r = await fetch(SUPABASE_URL + '/functions/v1/hc-webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
    body: JSON.stringify({ date, correction, commit })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('Erreur ' + r.status));
  return j;
}
function _walkAutoInputs() {
  const date = document.getElementById('walk-auto-date').value;
  const raw = String(document.getElementById('walk-auto-corr').value).replace(',', '.').trim();
  const correction = raw === '' ? 0 : parseFloat(raw);
  return { date, correction, ok: /^\d{4}-\d{2}-\d{2}$/.test(date) && correction >= -30 && correction <= 60 };
}
async function refreshWalkAuto() {
  const box = document.getElementById('walk-auto-result');
  const btn = document.getElementById('walk-auto-add');
  btn.disabled = true;
  const { date, correction, ok } = _walkAutoInputs();
  if (!ok) { box.innerHTML = 'Choisis un jour et une correction entre −30 et +60 %.'; return; }
  const req = ++_walkAutoReq;
  box.innerHTML = 'Calcul…';
  try {
    const d = await callWalkAuto(date, correction, false);
    if (req !== _walkAutoReq) return;
    const f = n => String(n).replace('.', ',');
    let sync = '';
    if (d.lastSync) {
      const mins = Math.round((Date.now() - Date.parse(d.lastSync)) / 60000);
      sync = mins < 60 ? `il y a ${mins} min` : new Date(d.lastSync).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      sync = `<div style="margin-top:8px;font-size:11px;opacity:0.75;">Dernière synchro du téléphone : ${sync}</div>`;
    }
    if (!d.walkMin) {
      box.innerHTML = `Aucune marche détectée ce jour-là (${d.totalSteps} pas au total).${sync}`;
      return;
    }
    const list = d.bouts.map(b => `<div style="display:flex;justify-content:space-between;gap:8px;"><span>${b.from}–${b.to}</span><span>${b.min} min · ${f(b.km)} km · ${f(b.speed)} km/h</span></div>`).join('');
    // Auto (avant déduction) et saisies à la main côte à côte : l'utilisateur compare les deux au quotidien.
    box.innerHTML = `<strong>${d.bouts.length} marche${d.bouts.length > 1 ? 's' : ''} détectée${d.bouts.length > 1 ? 's' : ''}</strong> · ${d.walkMin} min · ${f(d.km)} km · ${f(d.speed)} km/h en moyenne · <strong>${d.walkKcal} kcal</strong>`
      + `<div style="margin:6px 0;font-size:11px;opacity:0.8;max-height:140px;overflow-y:auto;">${list}</div>`
      + (d.manualKm > 0 ? `− ${f(d.manualKm)} km déjà saisis (${d.manualKcal} kcal)<br>` : '')
      + `= <strong>${f(d.finalKm)} km · ${d.kcal} kcal</strong>`
      + sync;
    if (d.kcal < 1) { box.innerHTML += '<div style="margin-top:6px;">Les marches saisies couvrent déjà tout.</div>'; return; }
    btn.textContent = d.existing ? "Mettre à jour l'entrée du jour" : 'Ajouter au journal';
    btn.disabled = false;
  } catch (e) {
    if (req !== _walkAutoReq) return;
    box.innerHTML = 'Erreur : ' + escHtml(e.message);
  }
}
async function saveWalkAuto() {
  const { date, correction, ok } = _walkAutoInputs();
  if (!ok) return;
  const btn = document.getElementById('walk-auto-add');
  btn.disabled = true;
  try {
    const d = await callWalkAuto(date, correction, true);
    try { localStorage.setItem('walkAutoCorrection', String(correction)); } catch (e) {}
    showToast(`🚶 Marche auto : ${d.kcal} kcal ${d.existing ? 'mises à jour' : 'ajoutées'}`, 'success');
    closeWalkAutoModal();
    closeModal();
    loadData();
  } catch (e) {
    showToast('Erreur : ' + e.message, 'error');
    btn.disabled = false;
  }
}
function updateSportFavDateUI() {
const today = new Date(); today.setHours(0, 0, 0, 0);
const isToday = sportFavDateDate.getTime() === today.getTime();
document.getElementById('sport-fav-date-label').textContent = isToday ? "Aujourd'hui" : formatDateFR(dateToStr(sportFavDateDate), { weekday: 'long', day: 'numeric', month: 'long' });
document.getElementById('sport-fav-date-sub').textContent = isToday ? formatDateFR(dateToStr(sportFavDateDate), { day: 'numeric', month: 'long', year: 'numeric' }) : formatDateFR(dateToStr(sportFavDateDate), { year: 'numeric' });
document.getElementById('sport-fav-date-date').value = dateToStr(sportFavDateDate);
}
function moveSportFavDate(d) {
sportFavDateDate.setDate(sportFavDateDate.getDate() + d);
updateSportFavDateUI();
}
function toggleSportFavDateCalendar() {
sportFavDateCalOpen = !sportFavDateCalOpen;
if (sportFavDateCalOpen) {
document.getElementById('sport-fav-date-cal-dropdown').classList.add('open');
renderSportFavDateCalendar();
setTimeout(() => document.addEventListener('click', closeSportFavDateCal, { once: true }), 10);
} else {
closeSportFavDateCal();
}
}
function closeSportFavDateCal() {
sportFavDateCalOpen = false;
document.getElementById('sport-fav-date-cal-dropdown').classList.remove('open');
}
function calNavSportFavDate(d) {
sportFavDateDate.setMonth(sportFavDateDate.getMonth() + d);
renderSportFavDateCalendar();
}
function renderSportFavDateCalendar() {
const y = sportFavDateDate.getFullYear(), m = sportFavDateDate.getMonth();
document.getElementById('sport-fav-date-cal-month-label').textContent = new Date(y, m, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
const today = new Date(); today.setHours(0, 0, 0, 0);
const sel = dateToStr(sportFavDateDate);
let html = ['Lu', 'Ma', 'Me', 'Je', 'Ve', 'Sa', 'Di'].map(d => `<div class="cal-day-label">${d}</div>`).join('');
let dow = new Date(y, m, 1).getDay(); dow = dow === 0 ? 6 : dow - 1;
for (let i = 0; i < dow; i++) html += `<div class="cal-day empty"></div>`;
const dim = new Date(y, m + 1, 0).getDate();
for (let d = 1; d <= dim; d++) {
const ds = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const dt = new Date(y, m, d, 0, 0, 0, 0);
const isT = dt.getTime() === today.getTime(), isS = ds === sel;
html += `<div class="cal-day${isT ? ' today' : ''}${isS ? ' selected' : ''}" onclick="selectSportFavDateCalDate('${ds}')">${d}</div>`;
}
document.getElementById('sport-fav-date-cal-grid').innerHTML = html;
}
function selectSportFavDateCalDate(ds) {
sportFavDateDate = strToDate(ds);
updateSportFavDateUI();
closeSportFavDateCal();
}
async function useSportFavOnDate() {
const rid = document.getElementById('sport-fav-date-rid').value;
const type = document.getElementById('sport-fav-date-type').value;
// Pré-autoriser Google Calendar depuis ce clic direct (avant tout await)
if (type === 'bike' && gcalIsConfigured()) {
  try { await gcalPreAuth(); } catch(e) { console.warn('gcal pre-auth:', e); }
}
const date = document.getElementById('sport-fav-date-date').value;
const selectedDate = strToDate(date);
journalDate = selectedDate;
updateJournalDateUI();
closeSportFavDateModal();
closeSportFavsModal();
closeModal();
if (type === 'walk') {
const fav = walkFavorites[rid];
if (!fav) return;
const dur = fav.duration;
const spd = round1(fav.distance / (dur / 60));
const kcal = calcWalkKcal(spd, dur);
const { data: { user } } = await sb.auth.getUser();
if (!user) return;
await sb.from('entries').insert([{
user_id: user.id,
type: 'burn',
category: 'Sport',
desc: `🚶 ${fav.name} (${dur}min · ${fav.distance}km · ${spd}km/h)`,
val: kcal,
prot: 0,
gluc: 0,
lip: 0,
date: dateToStr(selectedDate)
}]);
loadData();
} else if (type === 'bike') {
const fav = bikeFavorites[rid];
if (!fav) return;
const dur = fav.duration;
const spd = fav.speed;
const kcal = calcBikeKcal(spd, dur);
const { data: { user } } = await sb.auth.getUser();
if (!user) return;
const bikeDesc = `🚴 ${fav.name} (${dur}min · ${round1(spd * (dur / 60))}km · ${spd}km/h)`;
// Générer un ID côté client pour pouvoir stocker l'event Google après l'insert
const bikeClientId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
await sb.from('entries').insert([{
user_id: user.id,
type: 'burn',
category: 'Sport',
desc: bikeDesc,
val: kcal,
prot: 0,
gluc: 0,
lip: 0,
date: dateToStr(selectedDate)
}]);
_lastBikeEntryDesc = bikeDesc;
// Get the inserted entry id to store gcal event id reliably
const { data: inserted } = await sb.from('entries').select('id').eq('desc', bikeDesc).eq('user_id', user.id).order('created_at', { ascending: false }).limit(1).single();
const insertedId = inserted?.id;
await addBikeToGoogleCalendar(fav.name, dur, kcal, selectedDate, insertedId);
loadData();
}
}
async function migrateEntryQty() {
  const flag = 'bt_qty_migrated_v1';
  if (localStorage.getItem(flag)) return;
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  // Fetch entries without qty
  const { data: rows } = await sb.from('entries').select('id,desc,val,kcal_100,qty').eq('user_id', user.id).is('qty', null).limit(500);
  if (!rows || !rows.length) { localStorage.setItem(flag, '1'); return; }
  let updated = 0;
  for (const row of rows) {
    const m = (row.desc || '').match(/(\d+(?:[.,]\d+)?)\s*(min|g|ml|cl)/i);
    if (m) {
      const qty = parseFloat(m[1].replace(',', '.'));
      const unit = m[2].toLowerCase();
      const kcal_100 = (unit !== 'min' && qty > 0) ? Math.round(row.val / (qty / 100) * 10) / 10 : null;
      await sb.from('entries').update({ qty, kcal_100 }).eq('id', row.id).eq('user_id', user.id);
      updated++;
    }
  }
  console.log(`Migrated ${updated} entries with qty`);
  localStorage.setItem(flag, '1');
}

async function init() {
document.getElementById('header-date').textContent = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
loadSettingsLocal();
try {
const { data: { session } } = await sb.auth.getSession();
if (!session) { document.getElementById('loading-screen').classList.add('hidden'); document.getElementById('auth-screen').classList.remove('hidden'); }
else {
document.getElementById('auth-screen').classList.add('hidden');
await Promise.all([loadSettingsRemote(), loadCustomFoods(), loadFavorites(), loadWeightEntries()]);
    await importLocalFoodDBIfNeeded();
updateKnownPlaces();
migrateEntryQty().catch(e => console.warn('Migration:', e));
// Toujours aujourd'hui au démarrage (la date vue avant un rechargement n'est pas conservée)
journalDate = new Date(); journalDate.setHours(0,0,0,0);
// Restore saved page
const savedPage = localStorage.getItem('bt_current_page');
if (savedPage && (savedPage === 'journal' || savedPage === 'bilan')) showPage(savedPage);
updateJournalDateUI();
await loadData();
if (document.getElementById('modal-recipes').classList.contains('open')) renderRecipesPage();
document.getElementById('loading-screen').classList.add('hidden');
}
} catch (e) { console.error('Init:', e); document.getElementById('loading-screen').classList.add('hidden'); document.getElementById('auth-screen').classList.remove('hidden'); }
// ── Realtime sync cross-appareils (outside try/catch) ──────────────
try {
const { data: { user } } = await sb.auth.getUser();
if (user) {
if (!window._realtimeInitialized) {
window._realtimeInitialized = true;
sb.channel('realtime-sync')
  .on('postgres_changes', { event: '*', schema: 'public', table: 'entries', filter: `user_id=eq.${user.id}` }, () => {
    loadData();
    if (currentPage === 'bilan') loadBilan();
  })
  .on('postgres_changes', { event: '*', schema: 'public', table: 'user_settings', filter: `user_id=eq.${user.id}` }, async (payload) => {
    if (payload.new && payload.new.updated_at !== _lastPushTs) {
      await loadSettingsRemote();
      if (document.getElementById('modal-recipes').classList.contains('open')) renderRecipesPage();
      renderSportFavsQuick();
    }
  })
  .on('postgres_changes', { event: '*', schema: 'public', table: 'weight_entries', filter: `user_id=eq.${user.id}` }, () => {
    loadWeightEntries();
  })
  .on('postgres_changes', { event: '*', schema: 'public', table: 'custom_foods', filter: `user_id=eq.${user.id}` }, () => {
    loadCustomFoods();
  })
  .subscribe();
}
}
} catch(e) { console.warn('Realtime:', e); }
}
let _lastPushTs = null;
document.getElementById('in-desc').addEventListener('keydown', function (e) {
if (e.key === 'Enter') { e.preventDefault(); startSearch(); }
});
document.getElementById('in-qty').addEventListener('keydown', function (e) {
if (e.key === 'Enter') { e.preventDefault(); submitEntry(); }
});
document.getElementById('re-desc').addEventListener('keydown', function (e) {
if (e.key === 'Enter') { e.preventDefault(); searchRecipeFood(); }
});
document.getElementById('re-qty').addEventListener('keydown', function (e) {
if (e.key === 'Enter') { e.preventDefault(); addIngredientToRecipeBuilder(); }
});
document.getElementById('cf-name').addEventListener('keydown', function (e) {
if (e.key === 'Enter') { e.preventDefault(); saveCustomFood(); }
});
document.getElementById('w-val').addEventListener('keydown', function (e) {
if (e.key === 'Enter') { e.preventDefault(); addWeightEntry(); }
});
// ─── BARCODE SCANNER ───────────────────────────────────────────────────────
let barcodeTarget = 'main';
let barcodeStream = null;
let barcodeAnimFrame = null;
let barcodeDetector = null;
let barcodeScanning = false;
let barcodeLastCode = null;
function openBarcodeScanner(target) {
  barcodeTarget = target;
  barcodeLastCode = null;
  document.getElementById('barcode-result-form').style.display = 'none';
  document.getElementById('barcode-not-found').style.display = 'none';
  document.getElementById('barcode-camera-wrap').style.display = 'block';
  document.getElementById('barcode-status').textContent = 'Cadre le code-barres…';
  document.getElementById('modal-barcode').classList.add('open');
  startBarcodeCamera();
}
function closeBarcodeScanner() {
  stopBarcodeCamera();
  document.getElementById('modal-barcode').classList.remove('open');
}
async function startBarcodeCamera() {
  try {
    barcodeStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
    const video = document.getElementById('barcode-video');
    video.srcObject = barcodeStream;
    await video.play();
    if ('BarcodeDetector' in window) {
      barcodeDetector = new BarcodeDetector({ formats: ['ean_13','ean_8','upc_a','upc_e','code_128','code_39'] });
      barcodeScanning = true;
      scanBarcodeLoop();
    } else {
      document.getElementById('barcode-status').innerHTML = `<div style="padding:8px;"><input id="bc-manual-code" type="text" inputmode="numeric" placeholder="Saisir le code EAN..." style="background:rgba(255,255,255,0.1);border:1px solid rgba(255,255,255,0.2);border-radius:8px;padding:6px 10px;color:#fff;width:150px;font-size:13px;text-align:center;"><button onclick="document.getElementById('bc-manual-code').value&&lookupBarcode(document.getElementById('bc-manual-code').value)" style="background:#5b7fff;border:none;border-radius:8px;padding:6px 12px;color:#fff;font-size:12px;margin-left:6px;cursor:pointer;">OK</button></div>`;
    }
  } catch(e) {
    document.getElementById('barcode-status').textContent = '❌ Caméra non disponible. Vérifie les permissions.';
  }
}
function stopBarcodeCamera() {
  barcodeScanning = false;
  if (barcodeAnimFrame) { cancelAnimationFrame(barcodeAnimFrame); barcodeAnimFrame = null; }
  if (barcodeStream) { barcodeStream.getTracks().forEach(t => t.stop()); barcodeStream = null; }
}
async function scanBarcodeLoop() {
  if (!barcodeScanning) return;
  const video = document.getElementById('barcode-video');
  if (video.readyState === video.HAVE_ENOUGH_DATA) {
    try {
      const results = await barcodeDetector.detect(video);
      if (results.length > 0) {
        const code = results[0].rawValue;
        if (code !== barcodeLastCode) {
          barcodeLastCode = code;
          stopBarcodeCamera();
          await lookupBarcode(code);
          return;
        }
      }
    } catch(e) {}
  }
  barcodeAnimFrame = requestAnimationFrame(scanBarcodeLoop);
}
async function lookupBarcode(code) {
  document.getElementById('barcode-camera-wrap').style.display = 'block';
  document.getElementById('barcode-status').textContent = `🔍 Recherche du code ${code}…`;
  try {
    const res = await fetch(`https://world.openfoodfacts.org/api/v0/product/${code}.json`);
    const d = await res.json();
    if (d.status === 1 && d.product) {
      const p = d.product;
      const name = (p.product_name_fr || p.product_name || '').trim() || `Produit ${code}`;
      const kcal = Math.round(p.nutriments?.['energy-kcal_100g'] || ((p.nutriments?.['energy-kj_100g']||0) / 4.184) || 0);
      const prot = parseFloat((p.nutriments?.proteins_100g || 0).toFixed(1));
      const gluc = parseFloat((p.nutriments?.carbohydrates_100g || 0).toFixed(1));
      const lip = parseFloat((p.nutriments?.fat_100g || 0).toFixed(1));
      document.getElementById('bc-name').value = name;
      document.getElementById('bc-kcal').value = kcal;
      document.getElementById('bc-prot').value = prot;
      document.getElementById('bc-gluc').value = gluc;
      document.getElementById('bc-lip').value = lip;
      document.getElementById('barcode-camera-wrap').style.display = 'none';
      document.getElementById('barcode-result-form').style.display = 'block';
      document.getElementById('barcode-not-found').style.display = 'none';
    } else {
      document.getElementById('barcode-camera-wrap').style.display = 'none';
      document.getElementById('barcode-not-found').style.display = 'block';
    }
  } catch(e) {
    document.getElementById('barcode-status').textContent = '❌ Erreur réseau. Réessaie.';
    barcodeScanning = true;
    scanBarcodeLoop();
  }
}
function confirmBarcodeProduct() {
  const name = document.getElementById('bc-name').value.trim();
  const k = parseFloat(document.getElementById('bc-kcal').value) || 0;
  const pr = parseFloat(document.getElementById('bc-prot').value) || 0;
  const gl = parseFloat(document.getElementById('bc-gluc').value) || 0;
  const lp = parseFloat(document.getElementById('bc-lip').value) || 0;
  if (!name) { showToast('Nom requis', 'error'); return; }
  closeBarcodeScanner();
  if (barcodeTarget === 'main') { fillFood(name, k, pr, gl, lp); }
  else if (barcodeTarget === 'recipe') { fillRecipeIngredient(name, k, pr, gl, lp); }
  else if (barcodeTarget === 'aliments') {
    openCustomFoodModal(name, null, true);
    setTimeout(() => {
      document.getElementById('cf-name').value = name;
      document.getElementById('cf-kcal').value = k;
      document.getElementById('cf-p').value = pr;
      document.getElementById('cf-g').value = gl;
      document.getElementById('cf-l').value = lp;
    }, 150);
  }
}
function openCustomFoodFromBarcode() { closeBarcodeScanner(); openCustomFoodModal('', null, true); }
// ─── FIN BARCODE SCANNER ───────────────────────────────────────────────────

// ── GEMINI AI ────────────────────────────────────────────────────────────────
let GEMINI_KEY = localStorage.getItem("gemini_api_key") || "";

// Recours Groq supprimé le 24/09/2026 (estimations fausses) : on purge la clé éventuellement stockée.
localStorage.removeItem('groq_api_key');

// Enchaîne les modèles Gemini, puis un nouvel essai après 2s s'ils sont tous saturés.
// callModel(model) renvoie le texte, ou lève une erreur avec .isOverload (503/429/404/timeout).
// Versions fixes, pas d'alias "-latest" (qui glissent vers des modèles récents, lents et saturés).
// Réflexion ("thinking") coupée : sur le prompt de l'app (~6 200 tokens), 2.5-flash réfléchissait
// ~3 400 tokens → 16s, coupé par le timeout et affiché « saturé » ; sans réflexion : 2s, même
// qualité d'estimation (mesuré sur le téléphone le 24/09/2026). thinkingBudget est propre à la
// famille 2.5 — les 3.x utilisent thinkingLevel, ne pas y ajouter un modèle 3.x sans l'adapter.
const GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];
const GEMINI_GEN_CONFIG = { thinkingConfig: { thinkingBudget: 0 } };
async function aiWithFallback(callModel) {
  for (let pass = 0; pass < 2; pass++) {
    if (pass > 0) {
      console.warn('Tous les modèles saturés, nouvel essai Gemini dans 2s...');
      await new Promise(res => setTimeout(res, 2000));
    }
    for (const model of GEMINI_MODELS) {
      try { return await callModel(model); }
      catch(e) {
        if (!e.isOverload) throw e;
        console.warn(`${model} surchargé ou trop lent, bascule sur le suivant...`);
      }
    }
  }
  throw new Error('les serveurs Gemini de Google sont saturés en ce moment, réessaie dans une minute');
}

let aiCurrentCat = "";
let _aiLastSportData = null; // stores last sport AI result for favorite saving
let _aiTargetBase = false; // true when AI opened from base tab

function openAIModalGlobal() {
  aiCurrentCat = '';
  _aiGlobalMode = true;
  const fab = document.getElementById('fab-btn');
  if (fab) fab.style.display = 'none';
  _openAIModalCore();
}

function openAIModal() {
  aiCurrentCat = currentCat;
  _aiGlobalMode = false;
  aiChatHistory = [];
  _aiLastFoodNote = '';
  document.getElementById('ai-chat-log').innerHTML = '';
  clearAIInput();
  document.getElementById('ai-result').style.display = 'none';
  document.getElementById('ai-loading').style.display = 'none';
  document.getElementById('ai-error').style.display = 'none';
  const isSport = aiCurrentCat === 'Sport';
  document.getElementById('ai-label-qty').textContent = isSport ? 'Durée (min)' : 'Quantité (g)';
  document.getElementById('ai-label-kcal').textContent = isSport ? 'Kcal / heure' : 'Kcal / 100g';
  document.getElementById('ai-macro-fields').style.display = isSport ? 'none' : 'grid';
  // Pré-remplir date et catégorie
  const dEl = document.getElementById('ai-target-date');
  if (dEl) { dEl.value = journalDateStr(); dEl.style.color = 'var(--muted)'; }
  const catEl = document.getElementById('ai-target-cat');
  if (catEl) catEl.value = aiCurrentCat || '';
  document.getElementById('modal-ai').classList.add('open');
  document.body.classList.add('modal-open');
  setTimeout(() => document.getElementById('ai-input').focus(), 180);
}

let _aiGlobalMode = false;
let _aiVoiceResponse = false;
let _aiLastFoodNote = '';

function _openAIModalCore() {
  aiChatHistory = [];
  // Reset aligné sur openAIModal()/_editViaAI() : sans lui, une note food laissée par une
  // session IA précédente pouvait fuiter vers une nouvelle entrée sport (audit du 11/09/2026,
  // seul ce point d'entrée-ci — via openAIModalGlobal() — ne faisait pas ce reset).
  _aiLastFoodNote = '';
  document.getElementById('ai-chat-log').innerHTML = '';
  clearAIInput();
  document.getElementById('ai-result').style.display = 'none';
  document.getElementById('ai-loading').style.display = 'none';
  document.getElementById('ai-error').style.display = 'none';
  const dEl2 = document.getElementById('ai-target-date');
  if (dEl2) { dEl2.value = journalDateStr(); dEl2.style.color = 'var(--muted)'; }
  const catEl2 = document.getElementById('ai-target-cat');
  if (catEl2) catEl2.value = aiCurrentCat || '';
  const isSport = aiCurrentCat === 'Sport';
  document.getElementById('ai-label-qty').textContent = isSport ? 'Durée (min)' : 'Quantité (g)';
  document.getElementById('ai-label-kcal').textContent = isSport ? 'Kcal / heure' : 'Kcal / 100g';
  document.getElementById('ai-macro-fields').style.display = isSport ? 'none' : 'grid';
  document.getElementById('modal-ai').classList.add('open');
  document.body.classList.add('modal-open');
  setTimeout(() => document.getElementById('ai-input').focus(), 180);
}

function toggleAIVoiceResponse() {
  _aiVoiceResponse = !_aiVoiceResponse;
  const btn = document.getElementById('ai-voice-response-btn');
  btn.textContent = _aiVoiceResponse ? '🔊' : '🔇';
  btn.style.color = _aiVoiceResponse ? '#a78bfa' : 'var(--muted)';
  btn.style.borderColor = _aiVoiceResponse ? '#a78bfa' : 'var(--border)';
}

function speakIfEnabled(text) {
  if (!_aiVoiceResponse || !window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const utt = new SpeechSynthesisUtterance(text);
  utt.lang = 'fr-FR';
  utt.rate = 1.05;
  window.speechSynthesis.speak(utt);
}

function closeAIModal() {
  document.getElementById('modal-ai').classList.remove('open');
  document.body.classList.remove('modal-open');
  // Remettre le FAB si on est sur la page journal
  const fab = document.getElementById('fab-btn');
  if (fab && currentPage === 'journal') fab.style.display = 'flex';
}

// Parsed ingredient data for editing
let _aiIngredients = []; // [{name, qty, kcal100, kcalTotal}, ...]

function clearAIInput() {
  const el = document.getElementById('ai-input');
  el.value = '';
  el.style.height = '50px';
}

function renderAINoteIngredients(note) {
  const el = document.getElementById('ai-result-text');
  if (!el) return;
  if (!note) { el.innerHTML = ''; el.style.display = 'none'; _aiIngredients = []; return; }
  const parsed = _parseNoteIngredients(note);
  if (parsed.length === 0) { el.innerHTML = ''; el.style.display = 'none'; _aiIngredients = []; return; }
  _aiIngredients = parsed.map((ing, i) => ({ ...ing, idx: i }));
  _rebuildIngredientTable();
  el.style.display = 'block';
}

function _rebuildIngredientTable() {
  const el = document.getElementById('ai-result-text');
  if (!el) return;
  const rows = _aiIngredients.map((ing, i) => `
    <div class="ai-ing-row">
      <div class="ai-ing-row-top">
        <span class="ai-ing-name">${escHtml(ing.name.replace(/\s*\(estimation\)\s*/i,'').trim())}</span>
        <button type="button" class="ing-del-btn" onclick="_ingRemove(${i})" title="Supprimer cet ingrédient"
          style="flex-shrink:0;width:26px;height:26px;padding:0;border:none;border-radius:50%;background:rgba(255,77,106,0.12);color:var(--danger);font-size:13px;line-height:1;cursor:pointer;">✕</button>
      </div>
      <div class="ai-ing-row-fields">
        <label class="ai-ing-field"><span class="ai-ing-field-label">Qté (${ing.unit || 'g'})</span>
          <input type="number" inputmode="decimal" value="${ing.qty}" min="0" step="1" onchange="_ingChange(${i},'qty',this.value)"></label>
        <label class="ai-ing-field"><span class="ai-ing-field-label">Kcal/100${ing.unit || 'g'}</span>
          <input type="number" inputmode="decimal" value="${ing.kcal100}" min="0" step="1" onchange="_ingChange(${i},'kcal100',this.value)"></label>
        <label class="ai-ing-field"><span class="ai-ing-field-label">Total kcal</span>
          <input type="number" inputmode="decimal" value="${ing.kcalTotal}" min="0" step="1" onchange="_ingChange(${i},'kcalTotal',this.value)"></label>
      </div>
    </div>`).join('');
  const total = _aiIngredients.reduce((s, ing) => s + ing.kcalTotal, 0);
  el.innerHTML = rows + `
    <div class="ai-ing-total-row">
      <span style="font-size:12px;font-weight:700;color:var(--text);">TOTAL</span>
      <span id="ai-ing-total" style="font-size:14px;font-weight:800;color:var(--accent);">${total} kcal</span>
    </div>`;
}

function _ingChange(idx, field, rawVal) {
  const val = parseFloat(rawVal) || 0;
  const ing = _aiIngredients[idx];
  if (field === 'qty') {
    ing.qty = val;
    ing.kcalTotal = Math.round(ing.kcal100 * val / 100);
  } else if (field === 'kcal100') {
    ing.kcal100 = val;
    ing.kcalTotal = Math.round(val * ing.qty / 100);
  } else if (field === 'kcalTotal') {
    ing.kcalTotal = val;
    ing.kcal100 = ing.qty > 0 ? Math.round(val / ing.qty * 100) : 0;
  }
  _rebuildIngredientTable();
  _syncAIIngredientTotals();
}

// Retire un ingrédient de la répartition affichée après une réponse IA (recette/repas), sans
// fermer la fenêtre — avant ça, le seul moyen de corriger un ingrédient en trop était de reposer
// toute la question à l'IA.
function _ingRemove(idx) {
  _aiIngredients.splice(idx, 1);
  _rebuildIngredientTable();
  _syncAIIngredientTotals();
}

// Recalcule les champs agrégés (qty/kcal globaux) ET régénère `_aiLastFoodNote` depuis
// `_aiIngredients` après une correction manuelle (grammage/kcal/suppression). Sans ça, `addAIEntry()`
// et `_confirmAIEdit()` réutilisaient telle quelle la note brute d'origine de l'IA (`_aiLastFoodNote`,
// jamais régénérée) dans la description enregistrée : les champs kcal/qty affichés reflétaient bien
// la correction, mais le détail par ingrédient (rouvert plus tard via _parseNoteIngredients) restait
// celui d'AVANT correction — un total incohérent entre le badge de l'entrée et son détail.
function _syncAIIngredientTotals() {
  const totalQty = _aiIngredients.reduce((s, i) => s + i.qty, 0);
  const totalKcal = _aiIngredients.reduce((s, i) => s + i.kcalTotal, 0);
  const kcal100Global = totalQty > 0 ? Math.round(totalKcal / totalQty * 100) : 0;
  document.getElementById('ai-qty').value = totalQty;
  document.getElementById('ai-kcal').value = kcal100Global;
  _aiLastFoodNote = _aiIngredients.map(i => `${i.name} ${i.qty}${i.unit || 'g'} → ${i.kcalTotal}kcal · ${i.kcal100}kcal/100${i.unit || 'g'}`).join(' | ') + ` | TOTAL : ${totalKcal}kcal`;
  const noteEl = document.getElementById('ai-note-text'); if (noteEl) noteEl.textContent = _aiLastFoodNote;
  recalcAI();
}

let _aiPatienceTimer = null;
function showAILoading() {
  clearTimeout(_aiPatienceTimer);
  const l = document.getElementById('ai-loading');
  l.style.display = 'block';
  l.innerHTML = '<div style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--muted);"><div style="width:16px;height:16px;border:2px solid var(--border2);border-top-color:var(--accent);border-radius:50%;animation:spin 0.8s linear infinite;flex-shrink:0;"></div> <span id="ai-loading-text">Analyse en cours…</span></div>';
  _aiPatienceTimer = setTimeout(() => { const s = document.getElementById('ai-loading-text'); if (s) s.textContent = 'Toujours en cours…'; }, 3000);
}
function hideAILoading() {
  clearTimeout(_aiPatienceTimer);
  document.getElementById('ai-loading').style.display = 'none';
}
async function askAI() {
  GEMINI_KEY = localStorage.getItem('gemini_api_key') || '';
  if (!GEMINI_KEY) { showAIError('Clé API Gemini manquante — Réglages.'); return; }
  const query = document.getElementById('ai-input').value.trim();
  if (!query) return;
  clearAIInput();
  // Address resolution handled by savedPlaces in geocodePlace()
  const processedQuery = query;
  addChatMessage('user', query);
  // En mode global (catégorie auto), Gemini peut répondre sport OU nourriture
  const isSport = aiCurrentCat === 'Sport' || document.getElementById('ai-target-cat')?.value === 'Sport';
  showAILoading();
  document.getElementById('ai-result').style.display = 'none';
  document.getElementById('ai-error').style.display = 'none';
  const rtEl = document.getElementById('ai-result-text'); if (rtEl) { rtEl.innerHTML = ''; rtEl.style.display = 'none'; }
  _aiIngredients = [];
  const aiQMode = document.querySelector('input[name="ai-questions"]:checked')?.value || 'needed';
  const questionsAlways = aiQMode === 'always';
  const userProfile = `Profil : ${getCurrentWeight()}kg, ${userHeight}cm, ${userAge} ans, sexe: ${userSexe === 'H' ? 'homme' : 'femme'}.`;
  const recipesCtx = savedRecipes.length > 0
    ? 'Recettes enregistrees : ' + savedRecipes.map(r => `"${r.name}" (${Math.round(r.totalKcal)} kcal, ${Math.round(r.totalProt)}g prot, ${Math.round(r.totalGluc)}g gluc, ${Math.round(r.totalLip)}g lip pour ${r.items.reduce((s,i)=>s+i.qty,0)}g total)`).join(' | ')
    : '';
  const customCtx = customFoods.length > 0
    ? 'Aliments perso : ' + customFoods.map(f => `"${f.name}" (${f.kcal_100}kcal/100g)`).join(' | ')
    : '';
  const walkFavCtx = walkFavorites.length > 0
    ? 'Favoris marche : ' + walkFavorites.map(f => `"${f.name}" (${f.distance}km, ${f.duration}min, ${walkFavKcal(f)}kcal)`).join(' | ')
    : '';
  const bikeFavCtx = bikeFavorites.length > 0
    ? 'Favoris velo : ' + bikeFavorites.map(f => `"${f.name}" (${f.speed}km/h, ${f.duration}min, ${f.kcal}kcal)`).join(' | ')
    : '';
  const sportFavCtx = [walkFavCtx, bikeFavCtx].filter(Boolean).join(' | ');
  const targetCat = document.getElementById('ai-target-cat')?.value || aiCurrentCat || '';
  const targetDate = document.getElementById('ai-target-date')?.value || journalDateStr();
  const catHint = targetCat ? `Categorie cible : ${targetCat}.` : 'Deduis la categorie parmi : Petit-dejeuner, Dejeuner, Diner, Snack, Boissons, Sport.';
  // Inject saved places into prompt so AI can resolve shortcuts
  const placesContext = savedPlaces.length > 0
    ? 'Lieux enregistres par l utilisateur : ' + savedPlaces.map(p => `"${p.name}" = ${p.address}`).join(', ') + '. Utilise ces adresses exactes dans walk_steps.'
    : '';
  const qLine = questionsAlways
    ? "- Pose une question de clarification si la demande n est pas claire."
    : "- REGLE ESTIMATION : pour tout repas/aliment, TOUJOURS estimer avec des portions standard francaises, ne jamais poser de question sur les quantites. Ne pose une question QUE si une activite sportive n a aucune duree et qu il est impossible d estimer (jamais pour la nourriture).";
  const isGlobal = !aiCurrentCat && document.getElementById('ai-target-cat')?.value === '';
  const sysP = (!isGlobal && isSport)
    ? `Tu es un assistant sport et nutrition. ${userProfile} ${catHint}
${sportFavCtx ? 'Activites favorites enregistrees de l utilisateur : ' + sportFavCtx + '. Si l utilisateur dit utiliser un favori ou mentionne le nom d un favori, utilise exactement ses valeurs (duree, kcal).' : ''}
Utilise ce profil pour calculer des calories selon poids/taille/sexe.
Pour la MARCHE avec plusieurs etapes (A vers B, puis B vers C) : additionne les distances de chaque segment, estime la duree selon la vitesse indiquee ou 5.5km/h par defaut.
Tu connais la geographie de Lyon. Sauf mention contraire, tous les lieux sont a Lyon. Tu peux estimer les distances entre lieux lyonnais connus (quartiers, monuments, restaurants connus).
Vitesse de marche par defaut : 5.5 km/h sauf indication contraire de l utilisateur.
${placesContext}
REGLE ABSOLUE : reponds UNIQUEMENT en JSON valide, zero texte libre, zero explication.
Format marche SIMPLE (A vers B) : {"type":"sport","activity":"description","duration_min":0,"kcal_per_hour":0,"total_kcal":0,"is_walk":true,"walk_steps":["adresse A","adresse B"],"walk_distance_km":0,"walk_speed_kmh":5.5,"note":"detail"}
Format marche MULTI-ETAPES (A vers B vers C...) : {"type":"sport","activity":"description","duration_min":0,"kcal_per_hour":0,"total_kcal":0,"is_walk":true,"walk_steps":["adresse A","adresse B","adresse C"],"walk_distance_km":0,"walk_speed_kmh":5.5,"note":"detail"}
Toujours mettre les etapes dans "walk_steps" (tableau). Ne pas mettre walk_from/walk_to.
Format sport non-marche : {"type":"sport","activity":"description","duration_min":0,"kcal_per_hour":0,"total_kcal":0,"is_walk":false,"walk_steps":[],"walk_distance_km":0,"walk_speed_kmh":0,"note":"detail"}
Calcul kcal/heure selon poids de l utilisateur et intensite :
- Velo leger (< 16km/h) : poids * 4
- Velo modere (16-19km/h) : poids * 6
- Velo soutenu (20-25km/h) : poids * 8
- Velo intense (> 25km/h) : poids * 10
- Natation : poids * 7
- Course a pied leger : poids * 7
- Course a pied soutenu : poids * 10
- Musculation : poids * 4
- Yoga/stretching : poids * 2.5
- Football/basketball : poids * 7
- Tennis : poids * 6
Par defaut si activite inconnue : poids * 5
TOUJOURS calculer kcal_per_hour et total_kcal, ne jamais laisser a 0.
Si question indispensable : {"type":"question","message":"question courte"}
Si l utilisateur corrige juste la quantite ("c etait 200g", "plutot 150") : {"type":"correction","qty_g":200,"note":"Quantite corrigee"}
${qLine}`
    : `Tu es un assistant nutritionnel et sportif expert. ${userProfile} ${catHint}
${recipesCtx ? recipesCtx + '.' : ''}
${customCtx ? customCtx + '.' : ''}
Si l utilisateur mentionne une recette enregistree, reponds avec : {"type":"recipe","recipe_name":"nom exact","qty_g":POIDS_TOTAL,"note":"detail"}
${sportFavCtx ? 'Activites favorites : ' + sportFavCtx + '.' : ''}
Si activite sportive : calcul kcal/heure selon poids ${getCurrentWeight()}kg : velo leger=poids*4, modere=poids*6, soutenu=poids*8, intense=poids*10, course lente=poids*7, rapide=poids*10, natation=poids*7, muscu=poids*4, autre=poids*5.
Format sport : {"type":"sport","activity":"description","duration_min":DUREE,"kcal_per_hour":KCAL_H,"total_kcal":TOTAL,"is_walk":false,"walk_steps":[],"walk_distance_km":0,"walk_speed_kmh":0,"note":"detail"}
Pour la marche : {"type":"sport","activity":"marche","duration_min":DUREE,"kcal_per_hour":KCAL_H,"total_kcal":TOTAL,"is_walk":true,"walk_steps":["depart","arrivee"],"walk_distance_km":DIST,"walk_speed_kmh":5.5,"note":"detail"}
REGLE ABSOLUE : reponds UNIQUEMENT en JSON valide, zero texte libre.
REPAS SIMPLE : {"type":"food","food":"nom precis","qty_g":POIDS,"kcal_per_100g":KCAL_100G,"prot_per_100g":PROT,"gluc_per_100g":GLUC,"lip_per_100g":LIP,"note":"courte"}
REPAS COMPOSE ou PLUSIEURS BOISSONS : si l utilisateur mentionne plusieurs aliments OU plusieurs boissons, les lister TOUS dans la note. Ne jamais en oublier. Estime chaque item separement, calcule kcal_per_100g = SOMME_KCAL / qty_g * 100.
Portions realistes : une sauce d accompagnement = 30-50g par sauce. Une portion de frites = 150-200g. Une portion de viande kebab = 150-200g. Un verre de cocktail = 150-200ml. Un shot = 4cl. Une biere mentionnee SANS quantite/format precise (pas de "canette", "bouteille", "demi", "33cl"...) = 1 pinte = 50cl par defaut.
Densites de reference boissons (a respecter, ne pas sous-estimer) : biere blonde/lager 5% = 43kcal/100ml. Stout type Guinness 4% = 38kcal/100ml. IPA, NEIPA, biere artisanale 6-7% = 60kcal/100ml. Biere forte/triple/abbaye 8-10% (Leffe, Chimay, Delirium...) = 75kcal/100ml. Biere sans alcool = 20kcal/100ml. Cidre = 45kcal/100ml. Kriek, biere fruitee = 50kcal/100ml. Vin = 80kcal/100ml. Champagne = 75kcal/100ml. Soda, ice tea sucre = 20-40kcal/100ml. Jus de fruits = 45kcal/100ml. Cocktail classique (espresso martini, mojito, margarita, pina colada...) = 180-300kcal le verre. Si le degre d alcool est connu : kcal/100ml ≈ degre x 5.5 + sucres.
Plats complets (compter TOUS les composants, pain compris) : kebab/durum = sandwich complet (pain + viande + crudites) 600-750kcal, hors frites et sauce. Burger complet (pain + steak + fromage + sauce) = 550-750kcal, hors frites. Une part de pizza = 1/6 de pizza = 120-150g. Une salade cesar = 350-450kcal.
FORMAT NOTE STRICT — chaque ingredient/boisson sur une ligne, separees par |, UNIQUEMENT ce format : "NomItem Xg/ml → YYkcal · ZZZkcal/100g". Pas de macros dans la note. La quantite Xg/ml est TOUJOURS juste avant la fleche et c est la quantite reellement mangee (poids net, sans os/peau/dechets) — pas de parentheses ni de 2e poids apres elle. Pas de repetition. TOTAL a la fin.
Exemple note boissons : "Aperol Spritz 180ml → 150kcal · 83kcal/100g | Mai Thai 150ml → 210kcal · 140kcal/100g | Chartreuse 4cl → 52kcal · 130kcal/100ml | Kombucha 250ml → 45kcal · 18kcal/100g | TOTAL : 457kcal"
Exemple note repas : "Viande kebab 180g → 396kcal · 220kcal/100g | Naan fromage 200g → 580kcal · 290kcal/100g | TOTAL : 976kcal"
{"type":"food","food":"description courte","qty_g":POIDS_TOTAL,"kcal_per_100g":CALCULE,"prot_per_100g":CALCULE,"gluc_per_100g":CALCULE,"lip_per_100g":CALCULE,"note":"Item1 Xg → YYkcal · ZZZkcal/100g | Item2 Xg → YYkcal · ZZZkcal/100g | ... | TOTAL : XXXkcal"}
${qLine}
Volumes : 1 pinte=500ml, 1 demi (biere)=25cl, 1 verre de biere=25cl, 1 verre de vin=12.5cl, 1 coupe de champagne=12cl, 1 canette=33cl, 1 shot=4cl.`;
  const contents = [
    { role: 'user', parts: [{ text: sysP }] },
    { role: 'model', parts: [{ text: 'OK.' }] },
    ...aiChatHistory.map(m => ({ parts: [{ text: m.parts?.[0]?.text || m.content || '' }], role: m.role === 'user' ? 'user' : 'model' })).filter(m => m.parts[0].text),
    { role: 'user', parts: [{ text: processedQuery }] }
  ];
  async function callGemini(modelName, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    let r;
    try {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-goog-api-key': GEMINI_KEY },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
    } catch(e) {
      if (e.name === 'AbortError') { const err = new Error(`${modelName} trop lent (>12s)`); err.isOverload = true; throw err; }
      throw e;
    } finally {
      clearTimeout(timer);
    }
    const d = await r.json();
    if (!r.ok) {
      const msg = d?.error?.message || d?.error?.status || r.status;
      const isOverload = [503, 529, 429, 404].includes(r.status) || (msg && (msg.toLowerCase().includes('high demand') || msg.toLowerCase().includes('overload') || msg.toLowerCase().includes('unavailable')));
      const err = new Error('API : ' + msg);
      err.isOverload = isOverload;
      throw err;
    }
    return d;
  }
  try {
    const text = await aiWithFallback(
      model => callGemini(model, { contents, generationConfig: GEMINI_GEN_CONFIG }).then(d => d.candidates?.[0]?.content?.parts?.[0]?.text || ''));
    if (!text) throw new Error('Pas de reponse');
    // Extract first valid JSON object from response
    let p = null;
    const matches = text.match(/{[\s\S]*?}/g) || [];
    for (const m of matches) {
      try { p = JSON.parse(m); if (p && p.type) break; } catch(e) { p = null; }
    }
    if (!p) {
      // Try greedy match as fallback
      const jm = text.match(/{[\s\S]*}/);
      if (jm) { try { p = JSON.parse(jm[0]); } catch(e) {} }
    }
    if (!p) throw new Error('Format invalide');
    aiChatHistory.push({ role: 'user', content: query }, { role: 'model', content: text });
    hideAILoading();
    if (p.type === 'question') {
      addChatMessage('ai', p.message); speakIfEnabled(p.message);
    } else if (p.type === 'recipe') {
      const rName = normalize(p.recipe_name || '');
      const found = savedRecipes.find(r => normalize(r.name).includes(rName) || rName.includes(normalize(r.name)));
      if (!found) {
        const msg = `Recette "${p.recipe_name}" introuvable. Essaie de la nommer exactement comme dans tes recettes.`;
        addChatMessage('ai', msg); speakIfEnabled(msg);
      } else {
        const totalIngG = found.items.reduce((s,i) => s+i.qty, 0);
        const totalG = p.qty_g || totalIngG;
        const factor = totalIngG > 0 ? totalG / totalIngG : 1;
        const kcal100 = totalIngG > 0 ? Math.round(found.totalKcal / totalIngG * 100) : 0;
        document.getElementById('ai-label-qty').textContent = 'Quantité (g)';
        document.getElementById('ai-label-kcal').textContent = 'Kcal / 100g';
        document.getElementById('ai-macro-fields').style.display = 'grid';
        document.getElementById('ai-qty').value = totalG;
        document.getElementById('ai-kcal').value = kcal100;
        document.getElementById('ai-p').value = Math.round(found.totalProt * factor * 10) / 10;
        document.getElementById('ai-g').value = Math.round(found.totalGluc * factor * 10) / 10;
        document.getElementById('ai-l').value = Math.round(found.totalLip * factor * 10) / 10;
        document.getElementById('ai-calc-sub').textContent = found.name;
        if (!targetCat && document.getElementById('ai-target-cat')) document.getElementById('ai-target-cat').value = 'Déjeuner';
        document.getElementById('ai-save-fav-btn').style.display = 'none';
        document.getElementById('ai-save-base-btn').style.display = 'none';
        document.getElementById('ai-result').style.display = 'block';
        document.getElementById('ai-add-btn').textContent = `✓ Ajouter "${found.name}"`;
        const msg = `"${found.name}" : ${Math.round(found.totalKcal * factor)} kcal pour ${totalG}g. Confirme ?`;
        addChatMessage('ai', msg); speakIfEnabled(msg);
        recalcAI();
      }
    } else if (p.type === 'sport') {
      // Basculer en mode sport quelle que soit la catégorie initiale
      aiCurrentCat = 'Sport';
      document.getElementById('ai-label-qty').textContent = 'Durée (min)';
      document.getElementById('ai-label-kcal').textContent = 'Kcal / heure';
      document.getElementById('ai-macro-fields').style.display = 'none';
      _aiLastSportData = p;
      const catSel = document.getElementById('ai-target-cat');
      if (catSel) catSel.value = 'Sport';
      if (p.is_walk && p.walk_steps && p.walk_steps.length >= 2) {
        // Geocode + real route calculation
        addChatMessage('ai', '📍 Calcul de l\'itinéraire…');
        document.getElementById('ai-loading').style.display = 'block';
        try {
          const routeResult = await calcMultiLegRoute(p.walk_steps);
          const walkSpd = p.walk_speed_kmh || WALK_DEFAULT_SPEED;
          p.walk_speed_kmh = walkSpd;
          p.walk_distance_km = routeResult.distanceKm;
          p.walk_from = p.walk_steps[0];
          p.walk_to = p.walk_steps[p.walk_steps.length - 1];
          const durMin = Math.round(routeResult.distanceKm / walkSpd * 60);
          p.duration_min = durMin;
          const realKcalH = calcWalkKcalH(walkSpd);
          p.kcal_per_hour = realKcalH;
          document.getElementById('ai-loading').style.display = 'none';
          // Show resolved addresses for verification
          addChatMessage('ai', `📍 ${routeResult.distanceKm} km · ${durMin} min`);
          routeResult.waypoints.forEach((w, i) => {
            const addr = w.split(',').slice(0, 2).map(s => s.trim()).join(', ');
            addChatMessage('ai', `${i+1}. ${p.walk_steps[i]} → ${addr}`);
          });
          document.getElementById('ai-qty').value = durMin;
          document.getElementById('ai-kcal').value = realKcalH;
        } catch(geoErr) {
          document.getElementById('ai-loading').style.display = 'none';
          addChatMessage('ai', '⚠️ ' + geoErr.message + ' — durée estimée par l\'IA utilisée.');
          const walkSpd = p.walk_speed_kmh || WALK_DEFAULT_SPEED;
          p.walk_speed_kmh = walkSpd;
          const realKcalH = calcWalkKcalH(walkSpd);
          p.kcal_per_hour = realKcalH;
          document.getElementById('ai-qty').value = p.duration_min || 30;
          document.getElementById('ai-kcal').value = realKcalH;
        }
      } else if (p.is_walk) {
        const walkSpd = p.walk_speed_kmh || WALK_DEFAULT_SPEED;
        p.walk_speed_kmh = walkSpd;
        const realKcalH = calcWalkKcalH(walkSpd);
        p.kcal_per_hour = realKcalH;
        document.getElementById('ai-qty').value = p.duration_min || 30;
        document.getElementById('ai-kcal').value = realKcalH;
      } else {
        document.getElementById('ai-qty').value = p.duration_min || 30;
        document.getElementById('ai-kcal').value = p.kcal_per_hour || 0;
      }
      const noteEl = document.getElementById('ai-note-text'); if (noteEl) noteEl.textContent = p.note || '';
      const _noteS = p.note || 'Voici :'; addChatMessage('ai', _noteS); speakIfEnabled(_noteS);
      document.getElementById('ai-calc-sub').textContent = p.activity || query;
      document.getElementById('ai-result').style.display = 'block';
      document.getElementById('ai-add-btn').textContent = '✓ Ajouter l\'activité';
      document.getElementById('ai-save-fav-btn').style.display = 'block';
      document.getElementById('ai-save-fav-btn').innerHTML = p.is_walk ? '<i data-lucide="star" class="lc-icon-sm"></i> Sauvegarder trajet marche' : '<i data-lucide="star" class="lc-icon-sm"></i> Sauvegarder en favori';
      // Show save-place button for walk routes
      const spBtn = document.getElementById('ai-save-place-btn');
      if (spBtn) spBtn.style.display = p.is_walk && p.walk_steps && p.walk_steps.length ? 'block' : 'none';
      recalcAI();
    } else {
      const _noteF = p.note || 'Voici :'; addChatMessage('ai', _noteF); speakIfEnabled(_noteF);
      _aiLastFoodNote = p.note || '';
      const noteEl2 = document.getElementById('ai-note-text'); if (noteEl2) noteEl2.textContent = p.note || '';
      // Render ingredient breakdown in result-text
      renderAINoteIngredients(p.note || '');
      document.getElementById('ai-label-qty').textContent = 'Quantité (g)';
      document.getElementById('ai-label-kcal').textContent = 'Kcal / 100g';
      document.getElementById('ai-macro-fields').style.display = 'grid';
      const aiQtyG = p.qty_g || 100;
      // Recalculate kcal_per_100g from parsed ingredients (handles all Gemini format variations)
      let aiKcal100 = p.kcal_per_100g || 0;
      if (p.note && aiQtyG > 0) {
        const parsed = _parseNoteIngredients(p.note);
        if (parsed.length > 0) {
          const sumKcal = parsed.reduce((s, ing) => s + ing.kcalTotal, 0);
          if (sumKcal > 0) aiKcal100 = Math.round(sumKcal / aiQtyG * 100);
        }
      }
      let aiP = p.prot_per_100g || 0, aiG = p.gluc_per_100g || 0, aiL = p.lip_per_100g || 0;
      document.getElementById('ai-qty').value = aiQtyG;
      document.getElementById('ai-kcal').value = aiKcal100;
      document.getElementById('ai-p').value = aiP;
      document.getElementById('ai-g').value = aiG;
      document.getElementById('ai-l').value = aiL;
      document.getElementById('ai-calc-sub').textContent = p.food || query;
      document.getElementById('ai-result').style.display = 'block';
      document.getElementById('ai-add-btn').textContent = '✓ Ajouter au journal'; document.getElementById('ai-save-fav-btn').style.display = 'block'; recalcAI();
    }
  } catch(e) { hideAILoading(); showAIError('Erreur : ' + e.message); }
}

let _voiceRecognition = null;
let _voiceActive = false;

function toggleVoiceInput() {
  const btn = document.getElementById('ai-voice-btn');
  const inp = document.getElementById('ai-input');
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { showToast('Reconnaissance vocale non supportée sur ce navigateur.', 'error'); return; }
  if (_voiceActive && _voiceRecognition) {
    _voiceRecognition.stop();
    return;
  }
  _voiceRecognition = new SR();
  _voiceRecognition.lang = 'fr-FR';
  _voiceRecognition.continuous = true;
  _voiceRecognition.interimResults = true;
  _voiceActive = true;
  btn.textContent = '🔴';
  btn.style.borderColor = 'var(--danger)';
  _voiceRecognition.onresult = (e) => {
    const transcript = Array.from(e.results).map(r => r[0].transcript).join('');
    inp.value = transcript;
  };
  _voiceRecognition.onend = () => {
    if (_voiceActive) {
      // Restarted automatically (Android stops after silence)
      try { _voiceRecognition.start(); return; } catch(e) {}
    }
    _voiceActive = false;
    btn.textContent = '🎤';
    btn.style.borderColor = '';
    if (inp.value.trim()) askAI();
  };
  _voiceRecognition.onerror = () => {
    _voiceActive = false;
    btn.textContent = '🎤';
    btn.style.borderColor = '';
  };
  _voiceRecognition.start();
}

async function askAIWithPhoto(input) {
  GEMINI_KEY = localStorage.getItem('gemini_api_key') || '';
  if (!GEMINI_KEY) { showAIError('Clé API Gemini manquante — Réglages.'); return; }
  const file = input.files[0];
  if (!file) return;
  input.value = '';
  // Read file as base64
  const b64 = await new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result.split(',')[1]);
    r.onerror = rej;
    r.readAsDataURL(file);
  });
  const mime = file.type || 'image/jpeg';
  const userNote = document.getElementById('ai-input').value.trim();
  clearAIInput();
  addChatMessage('user', userNote ? `📷 Photo envoyée — ${userNote}` : '📷 Photo envoyée');
  showAILoading();
  document.getElementById('ai-result').style.display = 'none';
  document.getElementById('ai-error').style.display = 'none';
  const isSport = aiCurrentCat === 'Sport';
  const userProfile = `Profil : ${getCurrentWeight()}kg, ${userHeight}cm, ${userAge} ans, sexe: ${userSexe === 'H' ? 'homme' : 'femme'}.`;
  const sysText = `Tu es un assistant nutritionnel expert. ${userProfile}
Analyse cette photo de repas et estime les valeurs nutritionnelles.
Reponds TOUJOURS en JSON pur, sans texte autour.
REPAS SIMPLE : {"type":"food","food":"description courte","qty_g":0,"kcal_per_100g":0,"prot_per_100g":0,"gluc_per_100g":0,"lip_per_100g":0,"note":"detail nutritionnel : source des valeurs et composition si pertinent"}
REPAS COMPOSE : calcule le total en un seul JSON avec qty_g = poids total.
Si tu ne peux pas estimer : {"type":"question","message":"ta question"}.`;
  const userText = userNote
    ? `Analyse cette photo et estime les calories. Precision de l'utilisateur : ${userNote}`
    : 'Analyse cette photo et estime les calories.';
  const contents = [{
    role: 'user',
    parts: [
      { text: sysText },
      { inline_data: { mime_type: mime, data: b64 } },
      { text: userText }
    ]
  }];
  try {
    const text = await aiWithFallback(async model => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-goog-api-key': GEMINI_KEY },
          body: JSON.stringify({ contents, generationConfig: GEMINI_GEN_CONFIG }),
          signal: ctrl.signal
        });
        const d = await res.json();
        if (!res.ok) {
          const msg = d?.error?.message || res.status;
          const err = new Error('API : ' + msg);
          err.isOverload = [503, 529, 429, 404].includes(res.status)||(msg+'').toLowerCase().includes('high demand')||(msg+'').toLowerCase().includes('overload');
          throw err;
        }
        return d.candidates?.[0]?.content?.parts?.[0]?.text || '';
      } catch(e) {
        if (e.name === 'AbortError') { const err = new Error(`${model} trop lent (>12s)`); err.isOverload = true; throw err; }
        throw e;
      } finally {
        clearTimeout(timer);
      }
    });
    if (!text) throw new Error('Pas de reponse');
    let p = null;
    const matches = text.match(/{[\s\S]*?}/g) || [];
    for (const m of matches) { try { p = JSON.parse(m); if (p && p.type) break; } catch(e) { p = null; } }
    if (!p) { const jm = text.match(/{[\s\S]*}/); if (jm) { try { p = JSON.parse(jm[0]); } catch(e) {} } }
    if (!p) throw new Error('Format invalide');
    hideAILoading();
    aiChatHistory.push({ role: 'user', content: '[Photo]' }, { role: 'model', content: text });
    if (p.type === 'question') {
      addChatMessage('ai', p.message);
    } else if (p.type === 'correction') {
      // Quick correction — just update qty field
      const newQty = p.qty_g || p.duration_min;
      if (newQty) {
        document.getElementById('ai-qty').value = newQty;
        recalcAI();
        addChatMessage('ai', p.note || `Mis à jour : ${newQty}${isSport ? 'min' : 'g'}`);
      }
    } else {
      addChatMessage('ai', p.note || 'Estimation depuis la photo :');
      const aiQtyG = p.qty_g || 100;
      let aiKcal100 = p.kcal_per_100g || 0;
      if (p.total_kcal && aiQtyG > 0) { const r = Math.round(p.total_kcal/aiQtyG*100); if(Math.abs(r-aiKcal100)>5) aiKcal100=r; }
      document.getElementById('ai-label-qty').textContent = 'Quantité (g)';
      document.getElementById('ai-label-kcal').textContent = 'Kcal / 100g';
      document.getElementById('ai-macro-fields').style.display = 'grid';
      document.getElementById('ai-qty').value = aiQtyG;
      document.getElementById('ai-kcal').value = aiKcal100;
      document.getElementById('ai-p').value = p.prot_per_100g || 0;
      document.getElementById('ai-g').value = p.gluc_per_100g || 0;
      document.getElementById('ai-l').value = p.lip_per_100g || 0;
      document.getElementById('ai-calc-sub').textContent = p.food || 'Photo';
      _aiLastSportData = null;
      document.getElementById('ai-result').style.display = 'block';
      document.getElementById('ai-add-btn').textContent = '✓ Ajouter au journal';
      document.getElementById('ai-save-fav-btn').style.display = 'block';
      document.getElementById('ai-save-base-btn').style.display = 'block';
      recalcAI();
    }
  } catch(e) { hideAILoading(); showAIError('Erreur : ' + e.message); }
}

function addChatMessage(role, text) {
  const log = document.getElementById('ai-chat-log');
  const isUser = role === 'user';
  const div = document.createElement('div');
  div.style.cssText = 'display:flex;justify-content:' + (isUser ? 'flex-end' : 'flex-start') + ';margin-bottom:2px;';
  const inner = document.createElement('div');
  inner.style.cssText = 'max-width:85%;padding:8px 12px;border-radius:' + (isUser ? '14px 14px 4px 14px' : '14px 14px 14px 4px') + ';background:' + (isUser ? 'var(--accent)' : 'var(--surface2)') + ';color:' + (isUser ? '#fff' : 'var(--text)') + ';font-size:12px;line-height:1.4;';
  inner.textContent = text;
  div.appendChild(inner); log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

function showAIError(msg) {
  document.getElementById('ai-loading').style.display = 'none';
  document.getElementById('ai-error').style.display = 'block';
  document.getElementById('ai-error').textContent = msg;
}


function recalcAI() {
  const q = parseFloat(document.getElementById('ai-qty').value) || 0;
  const k = parseFloat(document.getElementById('ai-kcal').value) || 0;
  const isSport = aiCurrentCat === 'Sport';
  const total = isSport ? Math.round(k * (q / 60)) : Math.round(k * (q / 100));
  document.getElementById('ai-calc-res').textContent = total + ' kcal';
}

async function addAIEntry() {
  const selectedCat = document.getElementById('ai-target-cat')?.value || aiCurrentCat || 'Déjeuner';
  const selectedDate = document.getElementById('ai-target-date')?.value || journalDateStr();
  if (aiCurrentCat === '__recipe__') {
    const f = {
      name: document.getElementById('ai-calc-sub').textContent,
      kcal_100: parseFloat(document.getElementById('ai-kcal').value) || 0,
      prot_100: parseFloat(document.getElementById('ai-p').value) || 0,
      gluc_100: parseFloat(document.getElementById('ai-g').value) || 0,
      lip_100: parseFloat(document.getElementById('ai-l').value) || 0
    };
    fillRecipeIngredient(f.name, f.kcal_100, f.prot_100, f.gluc_100, f.lip_100);
    closeAIModal();
    return;
  }
  const isSport = selectedCat === 'Sport';
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  const q = parseFloat(document.getElementById('ai-qty').value) || 0;
  const k = parseFloat(document.getElementById('ai-kcal').value) || 0;
  const p = parseFloat(document.getElementById('ai-p').value) || 0;
  const g = parseFloat(document.getElementById('ai-g').value) || 0;
  const l = parseFloat(document.getElementById('ai-l').value) || 0;
  const factor = isSport ? q / 60 : q / 100;
  const val = Math.round(k * factor);
  const unit = isSport ? 'min' : 'g';
  // Build description — for walk with steps, show the route
  let label = document.getElementById('ai-calc-sub').textContent || document.getElementById('ai-input').value;
  const aiNote = !isSport ? (_aiLastFoodNote || '') : '';
  // Repas composé (plusieurs ingrédients dans la note IA) : une ligne journal par ingrédient
  // groupées sous un titre 📚, plutôt qu'une seule ligne agrégée — même schéma que l'ajout
  // d'une recette existante (addRecipeToCurrentMeal), ce qui permet ensuite de les regrouper
  // en recette via "Lier à une recette" avec le détail par ingrédient conservé.
  const parsedIngs = aiNote ? _parseNoteIngredients(aiNote) : [];
  if (parsedIngs.length >= 2) {
    // Le poids total (originalQty, somme des ingrédients de la note) peut différer de q si
    // l'utilisateur a modifié la quantité dans le champ avant de valider — ratio permet de
    // conserver la même mise à l'échelle proportionnelle que le comportement en ligne unique
    // (qui applique q/100 à une densité kcal/100g fixe).
    const originalQty = parsedIngs.reduce((s, i) => s + i.qty, 0) || q;
    const ratio = originalQty > 0 ? q / originalQty : 1;
    const sumKcalTotal = parsedIngs.reduce((s, i) => s + i.kcalTotal, 0);
    const totalP = round1(p * factor), totalG = round1(g * factor), totalL = round1(l * factor);
    await sb.from('entries').insert([{
      user_id: user.id, type: 'food', category: selectedCat,
      desc: `📚 ${label}`, val: 0, prot: 0, gluc: 0, lip: 0, date: selectedDate
    }]);
    // La note IA ne donne les macros (P/G/L) qu'au total du repas, pas par ingrédient ("FORMAT
    // NOTE STRICT" du prompt IA précise "Pas de macros dans la note") : on répartit
    // prot/gluc/lip proportionnellement à la part de kcal de chaque ingrédient, seule clé de
    // répartition disponible.
    for (const ing of parsedIngs) {
      const share = sumKcalTotal > 0 ? ing.kcalTotal / sumKcalTotal : 1 / parsedIngs.length;
      const iQty = Math.round(ing.qty * ratio);
      const iVal = Math.round(ing.kcalTotal * ratio);
      await sb.from('entries').insert([{
        user_id: user.id, type: 'food', category: selectedCat,
        desc: `${ing.name} (${iQty}${ing.unit || 'g'})`,
        val: iVal,
        prot: round1(totalP * share), gluc: round1(totalG * share), lip: round1(totalL * share),
        date: selectedDate
      }]);
    }
  } else {
    let desc, valIns = val;
    if (isSport && _aiLastSportData?.is_walk && _aiLastSportData?.walk_steps?.length >= 2) {
      const p2 = _aiLastSportData;
      const spd = p2.walk_speed_kmh || WALK_DEFAULT_SPEED;
      const dist = p2.walk_distance_km || round1(spd * (q / 60));
      // Use saved place names if matching, else use raw steps
      const stepsLabel = p2.walk_steps.map(s => {
        const match = savedPlaces.find(sp => sp.address && sp.address.toLowerCase() === s.toLowerCase());
        return match ? match.name : s;
      }).join(' → ');
      desc = `🚶 ${stepsLabel} (${q}min · ${dist}km · ${spd}km/h)`;
    } else if (isSport) {
      desc = `${label} (${q}${unit})`;
    } else {
      const _al = _alignAINote(aiNote, q, val);
      valIns = _al.val;
      desc = _al.note ? `${label} (${q}${unit})||${_al.note}` : `${label} (${q}${unit})`;
    }
    await sb.from('entries').insert([{
      user_id: user.id,
      type: isSport ? 'burn' : 'food',
      category: selectedCat,
      desc,
      val: valIns,
      qty: isSport ? null : q,
      kcal_100: isSport ? null : k,
      prot: isSport ? 0 : round1(p * factor),
      gluc: isSport ? 0 : round1(g * factor),
      lip: isSport ? 0 : round1(l * factor),
      date: selectedDate
    }]);
  }
  // Naviguer vers la date IA si différente
  if (selectedDate && selectedDate !== journalDateStr()) {
    journalDate = strToDate(selectedDate);
    localStorage.setItem('bt_journal_date', selectedDate);
    updateJournalDateUI();
  }
  _closeDetailPopup();
  closeAIModal();
  closeModal();
  loadData();
}

async function saveAIEntryAsFavorite() {
  const btn = document.getElementById('ai-save-fav-btn');
  // ── SPORT / MARCHE ──────────────────────────────────────────────────────────
  if (aiCurrentCat === 'Sport' && _aiLastSportData) {
    const p = _aiLastSportData;
    if (p.is_walk) {
      // Walk favorite — show mini form
      openAIWalkFavForm(p);
    } else {
      // Generic sport favorite
      const dur = parseFloat(document.getElementById('ai-qty').value) || p.duration_min || 30;
      const kcalH = parseFloat(document.getElementById('ai-kcal').value) || p.kcal_per_hour || 0;
      const kcal = Math.round(kcalH * (dur / 60));
      const defaultName = p.activity || 'Activité';
      const name = prompt('Nom de cette activité :', defaultName);
      if (!name) return;
      walkFavorites.unshift({ name, distance: 0, duration: dur, kcal, type: 'generic', speed: 0 });
      saveSettingsLocal(); pushSettingsRemote();
      btn.textContent = '✅ Favori enregistré !';
      btn.style.background = 'rgba(61,214,140,0.15)'; btn.style.color = 'var(--green)'; btn.style.borderColor = 'rgba(61,214,140,0.3)';
      setTimeout(() => { btn.innerHTML = '<i data-lucide="star" class="lc-icon-sm"></i> Sauvegarder en favori'; btn.style.background = 'rgba(245,200,66,0.15)'; btn.style.color = 'var(--gold)'; btn.style.borderColor = 'rgba(245,200,66,0.3)'; btn.disabled = false; }, 2500);
    }
    return;
  }
  // ── ALIMENT ─────────────────────────────────────────────────────────────────
  if (aiCurrentCat === '__recipe__') return;
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  const name = document.getElementById('ai-calc-sub').textContent.trim();
  const kcal_100 = parseFloat(document.getElementById('ai-kcal').value) || 0;
  const prot_100 = parseFloat(document.getElementById('ai-p').value) || 0;
  const gluc_100 = parseFloat(document.getElementById('ai-g').value) || 0;
  const lip_100  = parseFloat(document.getElementById('ai-l').value) || 0;
  if (!name || kcal_100 <= 0) { showToast('Aucun aliment à sauvegarder.', 'error'); return; }
  btn.textContent = '⏳ Sauvegarde...'; btn.disabled = true;
  let existing = customFoods.find(f => f.name.toLowerCase() === name.toLowerCase());
  let foodId = existing ? existing.id : null;
  if (!foodId) {
    const { data: inserted, error } = await sb.from('custom_foods').insert([{ user_id: user.id, name, kcal_100, prot_100, gluc_100, lip_100 }]).select().single();
    if (error || !inserted) { btn.innerHTML = '<i data-lucide="star" class="lc-icon-sm"></i> Sauvegarder en favori'; btn.disabled = false; showToast('Erreur : ' + (error?.message || 'inconnue'), 'error'); return; }
    foodId = inserted.id;
    await loadCustomFoods();
  }
  if (!favoriteIds.includes(foodId)) {
    await sb.from('favorites').insert([{ user_id: user.id, food_id: foodId }]);
    favoriteIds.push(foodId);
  }
  btn.textContent = '✅ Favori enregistré !';
  btn.style.background = 'rgba(61,214,140,0.15)'; btn.style.color = 'var(--green)'; btn.style.borderColor = 'rgba(61,214,140,0.3)';
  setTimeout(() => { btn.innerHTML = '<i data-lucide="star" class="lc-icon-sm"></i> Sauvegarder en favori'; btn.style.background = 'rgba(245,200,66,0.15)'; btn.style.color = 'var(--gold)'; btn.style.borderColor = 'rgba(245,200,66,0.3)'; btn.disabled = false; }, 2500);
  if (!existing) openDoseForm(foodId, name);
}

// Mini form to save a walk favorite from AI result
function openAIWalkFavForm(p) {
  const dur = parseFloat(document.getElementById('ai-qty').value) || p.duration_min || 30;
  const spd = p.walk_speed_kmh || (p.walk_distance_km && dur ? round1(p.walk_distance_km / (dur/60)) : 5);
  const dist = p.walk_distance_km || round1(spd * (dur / 60));
  const kcal = Math.round((p.kcal_per_hour || calcWalkKcalH(spd)) * (dur / 60));
  const from = (p.walk_from || '').replace('74 rue Pierre Corneille Lyon 69003', 'Chez moi').replace('18 rue Juiverie Lyon 69005', 'Travail');
  const to = (p.walk_to || '').replace('74 rue Pierre Corneille Lyon 69003', 'Chez moi').replace('18 rue Juiverie Lyon 69005', 'Travail');
  const defaultName = from && to ? `${from} → ${to}` : (p.activity || 'Marche');

  // Build inline form inside ai-result area
  const formId = 'ai-walk-fav-form';
  let existing = document.getElementById(formId);
  if (existing) existing.remove();
  const form = document.createElement('div');
  form.id = formId;
  form.style.cssText = 'background:var(--surface2);border:1px solid var(--border2);border-radius:12px;padding:12px;margin-top:10px;';
  form.innerHTML = `
    <div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;display:flex;align-items:center;gap:4px;"><i data-lucide="star" class="lc-icon-sm"></i>Sauvegarder comme trajet favori</div>
    <div class="setting-row" style="margin-bottom:8px;">
      <label style="font-size:11px;">Nom du trajet</label>
      <input id="ai-wf-name" class="text-input" type="text" value="${defaultName}" style="font-size:12px;">
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin-bottom:10px;">
      <div class="input-box" style="margin:0;"><label>Distance (km)</label><input id="ai-wf-dist" type="number" inputmode="decimal" value="${dist}" step="0.1" min="0"></div>
      <div class="input-box" style="margin:0;"><label>Durée (min)</label><input id="ai-wf-dur" type="number" inputmode="decimal" value="${dur}" min="1"></div>
      <div class="input-box" style="margin:0;"><label>Kcal</label><input id="ai-wf-kcal" type="number" inputmode="decimal" value="${kcal}" min="0"></div>
    </div>
    <div style="display:flex;gap:7px;">
      <button class="btn-cancel" style="flex:1;font-size:12px;" onclick="document.getElementById('${formId}').remove()">Annuler</button>
      <button class="btn-primary" style="flex:2;font-size:12px;" onclick="confirmAIWalkFav()">✓ Enregistrer le trajet</button>
    </div>`;
  document.getElementById('ai-result').appendChild(form);
  setTimeout(() => document.getElementById('ai-wf-name')?.focus(), 100);
}

function confirmAIWalkFav() {
  const name = document.getElementById('ai-wf-name')?.value.trim();
  const dist = parseFloat(document.getElementById('ai-wf-dist')?.value) || 0;
  const dur  = parseFloat(document.getElementById('ai-wf-dur')?.value) || 30;
  const kcal = parseFloat(document.getElementById('ai-wf-kcal')?.value) || 0;
  if (!name) { document.getElementById('ai-wf-name')?.focus(); return; }
  walkFavorites.unshift({ name, from: '', to: '', roundtrip: false, distance: dist, duration: dur, kcal });
  saveSettingsLocal(); pushSettingsRemote();
  document.getElementById('ai-walk-fav-form')?.remove();
  const btn = document.getElementById('ai-save-fav-btn');
  btn.textContent = '✅ Trajet enregistré !';
  btn.style.background = 'rgba(61,214,140,0.15)'; btn.style.color = 'var(--green)'; btn.style.borderColor = 'rgba(61,214,140,0.3)';
  setTimeout(() => { btn.innerHTML = '<i data-lucide="star" class="lc-icon-sm"></i> Sauvegarder trajet marche'; btn.style.background = 'rgba(245,200,66,0.15)'; btn.style.color = 'var(--gold)'; btn.style.borderColor = 'rgba(245,200,66,0.3)'; }, 2500);
}

document.getElementById('ai-btn').addEventListener('touchend', function(e) {
  e.preventDefault();
  openAIModal();
}, { passive: false });
document.getElementById('ai-btn').addEventListener('click', function(e) {
  if (e.detail === 0) return; // triggered by touch already
  openAIModal();
});

document.getElementById('modal-ai').addEventListener('click', function(e) {
  if (e.target === this) closeAIModal();
});

// ── EXPORT CSV ───────────────────────────────────────────────────────────────
async function exportCSV() {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  const now = new Date(bilanCursor);
  let start, end;
  if (bilanRange === 'week') { start = startOfWeek(now); end = endOfWeek(now); }
  else if (bilanRange === 'month') { start = startOfMonth(now); end = endOfMonth(now); }
  else if (bilanRange === 'quarter') { start = startOfQuarter(now); end = endOfQuarter(now); }
  else { start = startOfYear(now); end = endOfYear(now); }
  const startStr = dateToStr(start), endStr = dateToStr(end);
  const { data } = await sb.from('entries').select('*').eq('user_id', user.id).gte('date', startStr).lte('date', endStr).order('date', { ascending: true });
  if (!data || !data.length) { showToast('Aucune donnée sur cette période.', 'info'); return; }
  const BOM = '\uFEFF';
  const header = 'Date;Repas;Type;Description;Valeur (kcal);Protéines (g);Glucides (g);Lipides (g)\n';
  const rows = data.map(e => `${e.date};${e.category};${e.type === 'burn' ? 'Sport' : 'Aliment'};${e.desc || ''};${e.val || 0};${e.prot || 0};${e.gluc || 0};${e.lip || 0}`).join('\n');
  const csv = BOM + header + rows;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `LeGrosBarbu_${startStr}_${endStr}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}


async function listGeminiModels() {
  const key = document.getElementById('s-gemini').value.trim() || localStorage.getItem('gemini_api_key') || '';
  const el = document.getElementById('gemini-models-list');
  if (!key) { el.textContent = "Saisis ta clé API d'abord."; return; }
  el.textContent = '⏳ Chargement...';
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${key}`);
    const data = await res.json();
    if (data.error) { el.textContent = 'Erreur : ' + data.error.message; return; }
    const models = (data.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => m.name.replace('models/', ''));
    el.innerHTML = models.length
      ? '<strong>Modèles disponibles :</strong><br>' + models.join('<br>')
      : 'Aucun modèle disponible.';
  } catch(e) { el.textContent = 'Erreur : ' + e.message; }
}

function applyTheme(l) {
  document.documentElement.setAttribute('data-theme', l ? 'light' : '');
  localStorage.setItem('theme', l ? 'light' : 'dark');
  const b = document.getElementById('theme-toggle-btn');
  if (b) b.textContent = l ? 'ON' : 'OFF';
  // Icône du bouton thème dans le header : soleil en clair, lune en sombre.
  // On remplace le nœud <i> (pas juste l'attribut data-lucide) pour que le
  // MutationObserver qui rend les icônes Lucide détecte le changement.
  const icon = document.getElementById('theme-btn-icon');
  if (icon) icon.outerHTML = `<i data-lucide="${l ? 'sun' : 'moon'}" class="lc-icon-sm" id="theme-btn-icon"></i>`;
}
function toggleTheme() {
  applyTheme(document.documentElement.getAttribute('data-theme') !== 'light');
}
applyTheme(localStorage.getItem('theme') === 'light');

// Le swipe-to-close est géré par le système consolidé plus bas (voir "Swipe to dismiss — bottom sheets").
// L'ancienne version ici faisait doublon (deux listeners concurrents sur les mêmes sheets)
// et ne fonctionnait que si le geste démarrait dans les 60px du haut — d'où le besoin de
// remonter en haut du contenu pour fermer un modal. Voir plus bas pour la version corrigée.


// ── Zoom / pan tactile sur les graphiques SVG (pincer pour zoomer, glisser pour naviguer
// une fois zoomé, double-tap pour réinitialiser). Zoom horizontal uniquement : c'est l'axe
// temps/catégories qui intéresse, l'échelle verticale reste stable et lisible.
function enableChartZoom(svg) {
  if (!svg || svg._zoomBound) return;
  svg._zoomBound = true;
  svg.style.touchAction = 'pan-y';
  const vbParts = (svg.getAttribute('viewBox') || '0 0 400 160').split(' ').map(Number);
  const base = { x: vbParts[0], y: vbParts[1], w: vbParts[2], h: vbParts[3] };
  const MIN_W = base.w * 0.2; // zoom max ≈ x5
  let pinchStartDist = null, pinchStartVB = null, panStart = null, lastTap = 0;

  function curVB() {
    const p = svg.getAttribute('viewBox').split(' ').map(Number);
    return { x: p[0], y: p[1], w: p[2], h: p[3] };
  }
  function setVB(x, w) {
    const clampedW = Math.max(MIN_W, Math.min(base.w, w));
    const clampedX = Math.max(base.x, Math.min(x, base.x + base.w - clampedW));
    svg.setAttribute('viewBox', clampedX + ' ' + base.y + ' ' + clampedW + ' ' + base.h);
  }

  svg.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      pinchStartDist = Math.abs(e.touches[0].clientX - e.touches[1].clientX) || 1;
      pinchStartVB = curVB();
    } else if (e.touches.length === 1) {
      const vb = curVB();
      panStart = (vb.w < base.w - 0.5) ? { x: e.touches[0].clientX, vb } : null;
    }
  }, { passive: true });

  svg.addEventListener('touchmove', e => {
    if (e.touches.length === 2 && pinchStartVB) {
      const dist = Math.abs(e.touches[0].clientX - e.touches[1].clientX) || 1;
      const scale = pinchStartDist / dist;
      const newW = Math.max(MIN_W, Math.min(base.w, pinchStartVB.w * scale));
      const rect = svg.getBoundingClientRect();
      const midClientX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const focalX = pinchStartVB.x + (midClientX - rect.left) / rect.width * pinchStartVB.w;
      const newX = focalX - (focalX - pinchStartVB.x) * (newW / pinchStartVB.w);
      setVB(newX, newW);
    } else if (e.touches.length === 1 && panStart) {
      const vb = panStart.vb;
      const rect = svg.getBoundingClientRect();
      const dxClient = e.touches[0].clientX - panStart.x;
      const dx = -dxClient / rect.width * vb.w;
      setVB(vb.x + dx, vb.w);
    }
  }, { passive: true });

  svg.addEventListener('touchend', e => {
    if (e.touches.length < 2) pinchStartVB = null;
    if (e.touches.length === 0) {
      panStart = null;
      const now = Date.now();
      if (now - lastTap < 300) setVB(base.x, base.w); // double-tap : réinitialiser
      lastTap = now;
    }
  });
}

function niceScale(maxVal, steps = 4) {
  // Returns array of nice round tick values from 0 to above maxVal
  const raw = maxVal / steps;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = nice * mag;
  const ticks = [];
  for (let v = 0; v <= maxVal * 1.05; v += step) ticks.push(Math.round(v));
  return ticks;
}
// Valeurs des barres sans chevauchement. Barre assez large : valeur complète au-dessus.
// Barre étroite : valeur complète écrite à la verticale DANS la barre (si elle est assez haute) ;
// sinon version compacte (2,3k) au-dessus, masquée si elle recouvrirait une voisine.
// Retourne [{t, v}] (v = vertical) ou null par barre.
function pickBarValueLabels(vals, xOf, slotW, fontPx, hOf, barW) {
  const out = new Array(vals.length).fill(null);
  const placed = [];
  const cw = fontPx * 0.62;
  const order = vals.map((v, i) => [v, i]).filter(p => p[0] !== null && p[0] !== undefined).sort((a, b) => b[0] - a[0]);
  order.forEach(([v, i]) => {
    const full = fmtNum(v), compact = v >= 1000 ? (v / 1000).toFixed(1).replace('.0', '').replace('.', ',') + 'k' : '' + v;
    const x = xOf(i);
    const tryAbove = txt => {
      const w = txt.length * cw;
      if (placed.every(p => Math.abs(p.x - x) >= (p.w + w) / 2 + 3)) { placed.push({ x, w }); out[i] = { t: txt, v: false }; return true; }
      return false;
    };
    if (full.length * cw <= slotW - 2) { tryAbove(full); return; }
    const vf = Math.min(fontPx, Math.max(8, barW - 4));
    if (barW >= 9 && hOf(i) >= full.length * vf * 0.62 + 10) { out[i] = { t: full, v: true, f: vf }; return; }
    tryAbove(compact);
  });
  return out;
}
function barValueSvg(lb, cx, topY, col, fontPx) {
  if (!lb) return '';
  if (lb.v) {
    const len = lb.t.length * lb.f * 0.62, x = cx + lb.f * 0.35, y = topY + 5 + len;
    return `<text x="${x}" y="${y}" transform="rotate(-90 ${x} ${y})" text-anchor="start" fill="#ffffff" font-size="${lb.f}" font-family="Inter" font-weight="700" pointer-events="none">${lb.t}</text>`;
  }
  return `<text x="${cx}" y="${topY - 3}" text-anchor="middle" fill="${col}" font-size="${fontPx}" font-family="Inter" font-weight="700" stroke="var(--bg)" stroke-width="3" paint-order="stroke" pointer-events="none">${lb.t}</text>`;
}
function renderBilanChart(values, goal, range) {
  const wrap = document.getElementById('bilan-chart-wrap');
  wrap.style.display = 'block';
  const W = 360, H = 170, PL = 42, PR = 12, PT = 16, PB = 32;

  // For month/quarter/year: group by appropriate unit
  let chartData = []; // [{label, food, isEmpty, navDate}]
  if (range === 'week') {
    chartData = values.map(([date, v]) => ({
      label: new Date(date + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'short' }),
      food: v.food, isEmpty: !(v.cats && v.cats.has('Déjeuner') && v.cats.has('Dîner')),
      navDate: date
    }));
  } else if (range === 'month') {
    chartData = values.map(([date, v]) => ({
      label: new Date(date + 'T12:00:00').getDate().toString(),
      food: v.food, isEmpty: !(v.cats && v.cats.has('Déjeuner') && v.cats.has('Dîner')),
      navDate: date
    }));
  } else if (range === 'quarter') {
    // Group par semaine ISO (lundi→dimanche) — reste cohérent même à cheval sur 2 mois,
    // et donne une vraie date de départ pour l'étiquette + la navigation.
    const weeks = {};
    const weekOrder = [];
    values.forEach(([date, v]) => {
      const d = new Date(date + 'T12:00:00');
      const wkStart = startOfWeek(d);
      const key = dateToStr(wkStart);
      if (!weeks[key]) { weeks[key] = { food: 0, days: 0, start: key }; weekOrder.push(key); }
      const full = v.cats && v.cats.has('Déjeuner') && v.cats.has('Dîner');
      if (full) { weeks[key].food += v.food; weeks[key].days++; }
    });
    chartData = weekOrder.map(key => {
      const w = weeks[key];
      return {
        label: formatDateFR(w.start, { day: 'numeric', month: 'short' }),
        food: w.days > 0 ? Math.round(w.food / w.days) : 0, isEmpty: w.days === 0,
        navDate: w.start
      };
    });
  } else {
    // Year: group by month
    const months = {};
    const monthOrder = [];
    values.forEach(([date, v]) => {
      const d = new Date(date + 'T12:00:00');
      const key = `${d.getFullYear()}-${d.getMonth()}`;
      if (!months[key]) { months[key] = { food: 0, days: 0, label: d.toLocaleDateString('fr-FR', { month: 'short' }), navDate: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01` }; monthOrder.push(key); }
      const full = v.cats && v.cats.has('Déjeuner') && v.cats.has('Dîner');
      if (full) { months[key].food += v.food; months[key].days++; }
    });
    chartData = monthOrder.map(key => {
      const m = months[key];
      return { label: m.label, food: m.days > 0 ? Math.round(m.food / m.days) : 0, isEmpty: m.days === 0, navDate: m.navDate };
    });
  }

  const foods = chartData.map(d => d.food);
  const maxVal = Math.max(...foods, goal, 100);
  const n = chartData.length;
  const slotW = (W - PL - PR) / n;
  const barW = Math.max(4, Math.floor(slotW - 2));
  const xs = (i) => PL + (i + 0.5) * slotW;
  const ys = (v) => PT + (1 - v / maxVal) * (H - PT - PB);
  const goalY = ys(goal);

  // Étiquettes de l'axe X : n'en afficher qu'autant que la largeur permet, pour éviter
  // qu'elles se chevauchent (ex: "S1S2S3..." ou "123456789101112...").
  const maxLabelChars = Math.max(1, ...chartData.map(d => d.label.length));
  const estLabelW = Math.max(16, maxLabelChars * 6);
  const labelSkip = n <= 31 ? Math.max(1, Math.ceil(estLabelW / slotW)) : Infinity;

  const valFont = slotW >= 40 ? 13 : 11;
  const valLbl = pickBarValueLabels(chartData.map(d => d.isEmpty ? null : d.food), xs, slotW, valFont, i => ys(0) - ys(chartData[i].food), barW);

  // Bars — chacune est cliquable et amène au journal du jour/semaine/mois concerné
  const bars = chartData.map((d, i) => {
    const cx = xs(i), showLabel = n <= 31 && i % labelSkip === 0;
    const x = cx - barW/2, bh = Math.max(2, ys(0) - ys(d.food));
    const col = d.isEmpty ? 'var(--border2)' : d.food > goal ? '#ef4444' : '#3dd68c';
    const hitX = cx - slotW/2, barRx = Math.min(4, barW / 2).toFixed(1);
    return `<g onclick="goToJournalDate('${d.navDate}')" style="cursor:pointer;">
<rect x="${hitX}" y="${PT}" width="${slotW}" height="${H-PT-PB}" fill="transparent"/>
<rect class="bilan-bar-rect" style="animation-delay:${(i*0.02).toFixed(2)}s" x="${x}" y="${ys(d.food)}" width="${barW}" height="${bh}" fill="${col}" opacity="${d.isEmpty ? 0.3 : 0.85}" rx="${barRx}"/>
${showLabel ? `<text x="${cx}" y="${H - 6}" text-anchor="middle" fill="var(--muted)" font-size="${n > 20 ? 11 : (n > 10 ? 12 : 14)}" font-family="Inter" pointer-events="none">${d.label}</text>` : ''}
${barValueSvg(valLbl[i], cx, ys(d.food), col, valFont)}
</g>`;
  }).join('');

  // Y axis — nice round ticks
  const yTicks = niceScale(maxVal, 4);
  const yLabels = yTicks.map(v => {
    const y = ys(v);
    return `<text x="${PL-4}" y="${y+3}" text-anchor="end" fill="var(--muted)" font-size="13" font-family="Inter">${v >= 1000 ? (v/1000).toFixed(v%1000===0?0:1)+'k' : v}</text>
<line x1="${PL}" y1="${y}" x2="${W-PR}" y2="${y}" stroke="var(--border)" stroke-width="0.5" stroke-dasharray="3,3"/>`;
  }).join('');

  const subtitle = range === 'quarter' || range === 'year' ? ' (moy. / jour actif)' : '';
  wrap.innerHTML = `
    <div style="font-family:'Inter',sans-serif;font-size:13px;font-weight:700;margin-bottom:10px;display:flex;align-items:center;gap:6px;"><i data-lucide="bar-chart-3" class="lc-icon-sm"></i>Calories ingérées / jour${subtitle}</div>
    <svg id="bilan-svg" viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;">
      ${yLabels}
      <line x1="${PL}" y1="${goalY}" x2="${W-PR}" y2="${goalY}" stroke="#ef4444" stroke-width="1" stroke-dasharray="6,3" opacity="0.6"/>
      ${bars}
    </svg>
    <div style="font-size:10px;color:var(--muted);margin-top:2px;">Pince pour zoomer · touche une barre pour ouvrir le journal du jour concerné.</div>
    <div style="display:flex;gap:12px;margin-top:6px;font-size:12px;color:var(--muted);flex-wrap:wrap;">
      <span>🟢 Sous objectif</span><span>🔴 Au-dessus</span><span style="color:#ef4444;margin-left:auto;">— objectif : ${goal} kcal</span>
    </div>`;
  enableChartZoom(document.getElementById('bilan-svg'));
}


function renderBilanNetChart(values, bmr) {
  const wrap = document.getElementById('bilan-net-chart-wrap');
  if (!wrap) return;
  wrap.style.display = 'block';
  // PT/PB larges pour que les étiquettes ne débordent jamais
  const W = 360, H = 260, PL = 52, PR = 12, PT = 22, PB = 22;
  const LABEL_H = 16; // hauteur réservée pour l'étiquette de valeur
  const DAY_H  = 18; // hauteur réservée pour le label du jour en bas
  const chartTop = PT + LABEL_H;
  const chartBot = H - PB - DAY_H - LABEL_H;
  const chartH = chartBot - chartTop;

  const fullDays = values.filter(([,v]) => v.cats && v.cats.has('Déjeuner') && v.cats.has('Dîner'));
  const chartData = values.map(([date, v]) => {
    const full = v.cats && v.cats.has('Déjeuner') && v.cats.has('Dîner');
    const bal = full ? v.food - v.out : 0;
    return { label: new Date(date + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'short' }), bal, isEmpty: !full };
  });
  const n = chartData.length;
  const rawMaxAbs = Math.max(...chartData.map(d => Math.abs(d.bal)), 100);
  const netTicks = niceScale(rawMaxAbs, 4);
  // maxAbs doit toujours couvrir la valeur réelle, sinon les barres dépassent
  const maxAbs = Math.max(netTicks[netTicks.length - 1], rawMaxAbs);
  const barW = Math.max(6, Math.floor((W - PL - PR) / n - 3));
  const xs = (i) => PL + (i + 0.5) * ((W - PL - PR) / n);
  const midY = chartTop + chartH / 2;
  const ys = (v) => midY - (v / maxAbs) * (chartH / 2);

  // Bars
  const bars = chartData.map((d, i) => {
    const cx = xs(i), x = cx - barW/2;
    const col = d.isEmpty ? 'var(--border2)' : d.bal >= 0 ? '#ef4444' : '#3dd68c';
    const bh = d.isEmpty ? 2 : Math.max(2, Math.abs(ys(d.bal) - midY));
    const barY = d.isEmpty ? midY - 1 : (d.bal >= 0 ? ys(d.bal) : midY);
    const dayY = H - PB - 4;
    const insideBar = bh > 24;
    const lblFill = insideBar ? '#ffffff' : (d.bal >= 0 ? '#ef4444' : '#3dd68c');
    const lblStroke = insideBar ? 'none' : 'var(--bg)';
    const lblY = d.bal >= 0
      ? Math.max(chartTop + 12, barY - 4)
      : Math.min(chartBot + LABEL_H - 2, barY + bh + 13);
    const insideLblY = barY + bh / 2 + 4;
    const finalLblY = insideBar ? insideLblY : lblY;
    return `<rect x="${x}" y="${barY}" width="${barW}" height="${bh}" fill="${col}" opacity="${d.isEmpty ? 0.2 : 0.85}" rx="2"/>
<text x="${cx}" y="${dayY}" text-anchor="middle" fill="var(--muted)" font-size="12" font-family="Inter">${d.label}</text>
${!d.isEmpty ? `<text x="${cx}" y="${finalLblY}" text-anchor="middle" fill="${lblFill}" font-size="11" font-family="Inter" font-weight="700" ${lblStroke !== 'none' ? `stroke="${lblStroke}" stroke-width="3" paint-order="stroke"` : ''}>${d.bal > 0 ? '+' : ''}${fmtNum(d.bal)}</text>` : ''}`;
  }).join('');

  // Compute total net for title
  const finalCumul = chartData.filter(d=>!d.isEmpty).reduce((s,d)=>s+d.bal,0);
  const lineCol = finalCumul <= 0 ? '#3dd68c' : '#ef4444';
  const cumulLine = '';

  // Y axis — step calculé pour avoir ~5-6 graduations de -maxAbs à +maxAbs
  const _rawStep = maxAbs / 3; // 3 niveaux de chaque côté
  const _mag = Math.pow(10, Math.floor(Math.log10(_rawStep)));
  const _norm = _rawStep / _mag;
  const _nice = _norm <= 1 ? 1 : _norm <= 2 ? 2 : _norm <= 2.5 ? 2.5 : _norm <= 5 ? 5 : 10;
  const netTickStep = Math.max(50, _nice * _mag);
  const netTickValues = [];
  for (let v = -Math.ceil(maxAbs / netTickStep) * netTickStep;
           v <= Math.ceil(maxAbs / netTickStep) * netTickStep + 1;
           v += netTickStep) {
    netTickValues.push(Math.round(v));
  }
  if (!netTickValues.includes(0)) netTickValues.push(0);
  netTickValues.sort((a,b) => a - b);
  const yLabels = netTickValues.map(v => {
    const y = ys(v);
    const isZero = v === 0;
    // Bug corrigé le 11/09/2026 : Math.abs(v) passé à fmtNum() effaçait le signe, et le
    // "+"/'' conditionnel ne le restituait que pour les valeurs positives — l'axe affichait
    // "250" au lieu de "-250" sous zéro (audit live du 11/09/2026).
    const lbl = v === 0 ? '0' : (v > 0 ? '+' : '-') + fmtNum(Math.abs(v));
    return `<text x="${PL-4}" y="${y+3}" text-anchor="end" fill="${isZero ? 'var(--text)' : 'var(--muted)'}" font-size="11" font-family="Inter" font-weight="${isZero ? 700 : 400}">${lbl}</text>
<line x1="${PL}" y1="${y}" x2="${W-PR}" y2="${y}" stroke="${isZero ? 'rgba(255,255,255,0.25)' : 'var(--border)'}" stroke-width="${isZero ? 1 : 0.5}" stroke-dasharray="${isZero ? '' : '3,3'}" opacity="1"/>`;
  }).join('');

  wrap.innerHTML = `
    <div style="margin-bottom:6px;">
      <div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:1px;">⚖️ Bilan net / jour</div>
    </div>
    <svg id="bilan-net-svg" viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;overflow:visible;">
      ${yLabels}
      ${bars}
      ${cumulLine}
    </svg>
    <div style="display:flex;gap:12px;margin-top:6px;font-size:12px;color:var(--muted);">
      <span style="color:#3dd68c;">🟢 Déficit jour</span>
      <span style="color:#ef4444;">🔴 Excédent jour</span>
    </div>`;
  enableChartZoom(document.getElementById('bilan-net-svg'));
}



function renderProtChart(values, protGoal, range) {
  const wrap = document.getElementById('bilan-prot-chart-wrap');
  if (!wrap) return;
  wrap.style.display = 'block';
  const W = 360, H = 160, PL = 38, PR = 12, PT = 16, PB = 28;

  let chartData = [];
  if (range === 'week') {
    chartData = values.map(([date, v]) => {
      const full = v.cats && v.cats.has('Déjeuner') && v.cats.has('Dîner');
      return {
        label: new Date(date + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'short' }),
        prot: Math.round(v.prot), isEmpty: !full, navDate: date
      };
    });
  } else {
    chartData = values.map(([date, v]) => {
      const full = v.cats && v.cats.has('Déjeuner') && v.cats.has('Dîner');
      return {
        label: new Date(date + 'T12:00:00').getDate().toString(),
        prot: Math.round(v.prot), isEmpty: !full, navDate: date
      };
    });
  }

  const prots = chartData.map(d => d.prot);
  const maxVal = Math.max(...prots, protGoal, 10);
  const n = chartData.length;
  const slotW = (W - PL - PR) / n;
  const barW = Math.max(4, Math.floor(slotW - 2));
  const xs = (i) => PL + (i + 0.5) * slotW;
  const ys = (v) => PT + (1 - v / maxVal) * (H - PT - PB);
  const goalY = ys(protGoal);

  // Même anti-chevauchement que le graphique calories : n'affiche que ce qui tient sans se recouvrir.
  const maxLabelChars = Math.max(1, ...chartData.map(d => d.label.length));
  const estLabelW = Math.max(16, maxLabelChars * 6);
  const labelSkip = Math.max(1, Math.ceil(estLabelW / slotW));
  const pValFont = slotW >= 40 ? 13 : 11;
  const pValLbl = pickBarValueLabels(chartData.map(d => d.isEmpty ? null : d.prot), xs, slotW, pValFont, i => ys(0) - ys(chartData[i].prot), barW);

  const bars = chartData.map((d, i) => {
    const cx = xs(i), x = cx - barW / 2, showLabel = i % labelSkip === 0;
    const bh = Math.max(2, ys(0) - ys(d.prot));
    const col = d.isEmpty ? 'var(--border2)' : d.prot >= protGoal ? '#3dd68c' : '#ef4444';
    const hitX = cx - slotW / 2, barRx = Math.min(4, barW / 2).toFixed(1);
    return `<g onclick="goToJournalDate('${d.navDate}')" style="cursor:pointer;">
<rect x="${hitX}" y="${PT}" width="${slotW}" height="${H-PT-PB}" fill="transparent"/>
<rect class="bilan-bar-rect" style="animation-delay:${(i*0.02).toFixed(2)}s" x="${x}" y="${ys(d.prot)}" width="${barW}" height="${bh}" fill="${col}" opacity="${d.isEmpty ? 0.3 : 0.85}" rx="${barRx}"/>
${showLabel ? `<text x="${cx}" y="${H-6}" text-anchor="middle" fill="var(--muted)" font-size="${n > 20 ? 11 : (n > 10 ? 12 : 14)}" font-family="Inter" pointer-events="none">${d.label}</text>` : ''}
${barValueSvg(pValLbl[i], cx, ys(d.prot), col, pValFont)}
</g>`;
  }).join('');

  const yLabels = [0, Math.round(maxVal / 2), maxVal].map(v => {
    const y = ys(v);
    return `<text x="${PL-4}" y="${y+3}" text-anchor="end" fill="var(--muted)" font-size="13" font-family="Inter">${v}</text>
<line x1="${PL}" y1="${y}" x2="${W-PR}" y2="${y}" stroke="var(--border)" stroke-width="0.5" stroke-dasharray="3,3"/>`;
  }).join('');

  wrap.innerHTML = `
    <div style="font-family:'Inter',sans-serif;font-size:13px;font-weight:700;margin-bottom:10px;display:flex;align-items:center;gap:6px;"><i data-lucide="dumbbell" class="lc-icon"></i> Protéines / jour</div>
    <svg id="bilan-prot-svg" viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;">
      ${yLabels}
      <line x1="${PL}" y1="${goalY}" x2="${W-PR}" y2="${goalY}" stroke="#a78bfa" stroke-width="1" stroke-dasharray="6,3" opacity="0.7"/>
      <text x="${W-PR-2}" y="${goalY-4}" text-anchor="end" fill="#a78bfa" font-size="13" font-family="Inter" opacity="0.8">objectif ${protGoal}g</text>
      ${bars}
    </svg>
    <div style="font-size:10px;color:var(--muted);margin-top:2px;">Pince pour zoomer · touche une barre pour ouvrir le journal du jour concerné.</div>
    <div style="display:flex;gap:12px;margin-top:6px;font-size:12px;color:var(--muted);">
      <span style="color:#3dd68c;">🟢 Objectif atteint</span>
      <span style="color:#ef4444;">🔴 Sous objectif</span>
    </div>`;
  enableChartZoom(document.getElementById('bilan-prot-svg'));
}

async function changePassword() {
  const pwd1 = document.getElementById('s-pwd1').value;
  const pwd2 = document.getElementById('s-pwd2').value;
  const errEl = document.getElementById('s-pwd-error');
  const okEl = document.getElementById('s-pwd-success');
  errEl.style.display = 'none';
  okEl.style.display = 'none';
  if (!pwd1) { errEl.textContent = 'Saisis un nouveau mot de passe.'; errEl.style.display = 'block'; return; }
  if (pwd1.length < 6) { errEl.textContent = 'Le mot de passe doit faire au moins 6 caractères.'; errEl.style.display = 'block'; return; }
  if (pwd1 !== pwd2) { errEl.textContent = 'Les deux mots de passe ne correspondent pas.'; errEl.style.display = 'block'; return; }
  const { error } = await sb.auth.updateUser({ password: pwd1 });
  if (error) { errEl.textContent = 'Erreur : ' + error.message; errEl.style.display = 'block'; return; }
  okEl.style.display = 'block';
  document.getElementById('s-pwd1').value = '';
  document.getElementById('s-pwd2').value = '';
}


function openAIFromBase() {
  // Close aliments modal, open AI modal in food mode targeting base
  closeAlimentsModal();
  // Set a flag so AI save goes to base
  _aiTargetBase = true;
  aiCurrentCat = 'Déjeuner'; // food context
  aiChatHistory = [];
  document.getElementById('ai-chat-log').innerHTML = '';
  clearAIInput();
  document.getElementById('ai-result').style.display = 'none';
  document.getElementById('ai-loading').style.display = 'none';
  document.getElementById('ai-error').style.display = 'none';
  document.getElementById('ai-label-qty').textContent = 'Quantité (g)';
  document.getElementById('ai-label-kcal').textContent = 'Kcal / 100g';
  document.getElementById('ai-macro-fields').style.display = 'grid';
  // Update button labels for base context
  document.getElementById('ai-add-btn').textContent = '✓ Ajouter au journal';
  document.getElementById('ai-save-fav-btn').style.display = 'none';
  document.getElementById('ai-save-base-btn').style.display = 'block';
  document.getElementById('ai-save-base-btn').textContent = '📦 Ajouter à la base';
  document.getElementById('modal-ai').classList.add('open');
  setTimeout(() => document.getElementById('ai-input').focus(), 180);
}

function openAlimentsFromAdd() {
  // Open aliments modal — clicking on a food item will fill the add form
  // We temporarily mark that we came from add modal
  _alimentsFromAdd = true;
  openAlimentsModal('favs');
}
let _alimentsFromAdd = false;

function openAddFavFromAliments() {
  // If already on "all" tab with custom foods, just show hint to use stars
  if (customFoods.length > 0) {
    switchAlimentsTab('all');
    const hint = document.createElement('div');
    hint.style.cssText = 'font-size:11px;color:var(--gold);text-align:center;padding:6px;margin-bottom:8px;background:rgba(245,200,66,0.08);border-radius:8px;';
    hint.innerHTML = '<i data-lucide="star" class="lc-icon-sm"></i> Clique sur l\'étoile d\'un aliment pour l\'ajouter aux favoris';
    hint.id = 'fav-hint';
    const list = document.getElementById('aliments-list');
    if (!document.getElementById('fav-hint') && list) {
      list.parentNode.insertBefore(hint, list);
      setTimeout(() => { const h = document.getElementById('fav-hint'); if (h) h.remove(); }, 4000);
    }
  } else {
    openCustomFoodModal('', null, true);
  }
}

// Toggle favori depuis le journal (icône étoile pleine/contour)
async function toggleEntryFavorite(entryId, btn) {
  const entry = currentEntries.find(e => e.id === entryId);
  if (!entry || entry.type !== 'food') return;
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;

  const raw = entry.desc || '';
  const nameMatch = raw.match(/^(.*?)\s*\(/);
  const name = nameMatch ? nameMatch[1].trim() : raw.trim();
  if (!name) return;

  // Check if already in custom foods
  let existing = customFoods.find(f => f.name.toLowerCase() === name.toLowerCase());
  let foodId = existing ? existing.id : null;

  const isCurrentlyFav = foodId && favoriteIds.includes(foodId);

  if (isCurrentlyFav) {
    // Remove from favorites (keep the custom food)
    await sb.from('favorites').delete().eq('user_id', user.id).eq('food_id', foodId);
    favoriteIds = favoriteIds.filter(x => x !== foodId);
    btn.innerHTML = '<i data-lucide="star" class="lc-icon-sm"></i>'; // contour (non rempli) = pas favori
    btn.title = 'Ajouter aux favoris';
    btn.setAttribute('aria-label', 'Ajouter aux favoris');
  } else {
    // Add to custom foods if needed, then favorite
    btn.textContent = '⏳';
    btn.disabled = true;
    if (!foodId) {
      const qtyMatch = raw.match(/(\d+(?:[.,]\d+)?)\s*(g|ml|cl)\b/i);
      const qty = qtyMatch ? parseFloat(qtyMatch[1]) * (qtyMatch[2].toLowerCase() === 'cl' ? 10 : 1) : 100;
      const factor = qty / 100;
      const kcal_100 = factor > 0 ? Math.round(entry.val / factor) : entry.val;
      const prot_100 = factor > 0 ? Math.round((entry.prot||0)/factor*10)/10 : 0;
      const gluc_100 = factor > 0 ? Math.round((entry.gluc||0)/factor*10)/10 : 0;
      const lip_100  = factor > 0 ? Math.round((entry.lip ||0)/factor*10)/10 : 0;
      const { data: inserted, error } = await sb.from('custom_foods').insert([{
        user_id: user.id, name, kcal_100, prot_100, gluc_100, lip_100
      }]).select().single();
      if (error || !inserted) { btn.innerHTML = '<i data-lucide="star" class="lc-icon-sm"></i>'; btn.disabled = false; return; }
      foodId = inserted.id;
      await loadCustomFoods();
    }
    await sb.from('favorites').insert([{ user_id: user.id, food_id: foodId }]);
    favoriteIds.push(foodId);
    btn.innerHTML = '<i data-lucide="star" class="lc-icon-sm" style="fill:currentColor"></i>'; // rempli = favori
    btn.title = 'Retirer des favoris';
    btn.setAttribute('aria-label', 'Retirer des favoris');
    btn.disabled = false;
    // Open dose form if it's a new food
    if (!existing) openDoseForm(foodId, name);
    else {
      const toast = document.createElement('div');
      toast.textContent = `⭐ "${name}" ajouté aux favoris`;
      toast.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:var(--surface);border:1px solid var(--gold);color:var(--gold);padding:10px 18px;border-radius:20px;font-size:12px;font-weight:700;z-index:999;box-shadow:0 4px 20px rgba(0,0,0,0.4);white-space:nowrap;';
      document.body.appendChild(toast);
      setTimeout(() => toast.remove(), 2500);
    }
  }
}

// ── DOSE FORM after saving favorite ──────────────────────────────────────────
let _doseFavFoodId = null;
function openDoseForm(foodId, name) {
  _doseFavFoodId = foodId;
  document.getElementById('dose-fav-name').textContent = name;
  document.getElementById('dose-fav-qty').value = 100;
  document.getElementById('dose-fav-unit').value = 'g';
  document.getElementById('dose-fav-unit-g').value = 1;
  document.getElementById('dose-fav-unit-g').style.opacity = '0.5';
  document.getElementById('dose-fav-unit-g').style.pointerEvents = 'none';
  document.getElementById('dose-fav-g-wrap').style.display = 'none';
  document.getElementById('dose-fav-hint').style.display = 'none';
  const modal = document.getElementById('modal-dose-fav');
  modal.style.display = 'flex';
}
function closeDoseFavModal() {
  document.getElementById('modal-dose-fav').style.display = 'none';
  _doseFavFoodId = null;
}
function onDoseFavUnitChange() {
  const unit = document.getElementById('dose-fav-unit').value;
  const wrap = document.getElementById('dose-fav-g-wrap');
  const hint = document.getElementById('dose-fav-hint');
  const inp  = document.getElementById('dose-fav-unit-g');
  const d = UNIT_DEFAULTS[unit];
  if (unit === 'g') {
    wrap.style.display = 'none'; hint.style.display = 'none';
  } else {
    wrap.style.display = 'block';
    inp.style.opacity = '1'; inp.style.pointerEvents = 'auto';
    inp.value = d.g;
    hint.style.display = d.hint ? 'block' : 'none';
    hint.textContent = d.hint;
  }
}
async function saveDoseFav() {
  if (!_doseFavFoodId) { closeDoseFavModal(); return; }
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  const unit   = document.getElementById('dose-fav-unit').value;
  const qty    = parseFloat(document.getElementById('dose-fav-qty').value) || 100;
  const unitG  = unit === 'g' ? 1 : (parseFloat(document.getElementById('dose-fav-unit-g').value) || UNIT_DEFAULTS[unit].g);
  await sb.from('custom_foods').update({ unit_label: unit, unit_g: unitG, default_qty: qty }).eq('id', _doseFavFoodId).eq('user_id', user.id);
  await loadCustomFoods();
  closeDoseFavModal();
}

function openSavePlaceFromAI() {
  const p = _aiLastSportData;
  if (!p || !p.walk_steps || !p.walk_steps.length) return;
  // Build options from walk_steps
  const steps = p.walk_steps;
  let options = steps.map((s, i) => `${i+1}. ${s}`).join('\n');
  const choice = prompt(`Quel lieu sauvegarder ?\n${options}\n\nEntre le numéro :`);
  const idx = parseInt(choice) - 1;
  if (isNaN(idx) || idx < 0 || idx >= steps.length) return;
  const address = steps[idx];
  const name = prompt(`Nom court pour "${address}" :`, '');
  if (!name) return;
  saveQuickPlace(name, address);
  const toast = document.createElement('div');
  toast.textContent = `📍 "${name}" sauvegardé`;
  toast.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:var(--surface);border:1px solid var(--accent);color:var(--accent);padding:10px 18px;border-radius:20px;font-size:12px;font-weight:700;z-index:999;';
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 2000);
}

async function saveAIEntryToBase() {
  if (aiCurrentCat === '__recipe__') return;
  if (aiCurrentCat === 'Sport') { saveAIEntryAsFavorite(); return; }
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  const name = document.getElementById('ai-calc-sub').textContent.trim();
  const kcal_100 = parseFloat(document.getElementById('ai-kcal').value) || 0;
  const prot_100 = parseFloat(document.getElementById('ai-p').value) || 0;
  const gluc_100 = parseFloat(document.getElementById('ai-g').value) || 0;
  const lip_100  = parseFloat(document.getElementById('ai-l').value) || 0;
  if (!name || kcal_100 <= 0) { showToast('Aucun aliment à sauvegarder.', 'error'); return; }
  const btn = document.getElementById('ai-save-base-btn');
  btn.textContent = '⏳'; btn.disabled = true;
  // Check if already exists
  let existing = customFoods.find(f => f.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    btn.textContent = '✅ Déjà dans la base';
    setTimeout(() => { btn.textContent = '📦 Base'; btn.disabled = false; }, 2000);
    return;
  }
  const { data: inserted, error } = await sb.from('custom_foods').insert([{
    user_id: user.id, name, kcal_100, prot_100, gluc_100, lip_100,
    unit_label: 'g', unit_g: 1, default_qty: parseFloat(document.getElementById('ai-qty').value) || 100
  }]).select().single();
  if (error || !inserted) { btn.textContent = '📦 Base'; btn.disabled = false; showToast('Erreur.', 'error'); return; }
  await loadCustomFoods();
  btn.textContent = '✅ Ajouté !';
  btn.style.background = 'rgba(61,214,140,0.15)'; btn.style.color = 'var(--green)';
  setTimeout(() => { btn.textContent = '📦 Base'; btn.style.background = 'rgba(52,211,153,0.12)'; btn.style.color = '#34d399'; btn.disabled = false; }, 2000);
  // Open dose form then reopen base
  openDoseForm(inserted.id, name);
  if (_aiTargetBase) {
    _aiTargetBase = false;
    setTimeout(() => { closeAIModal(); openAlimentsModal('base'); }, 300);
  }
}

// Legacy — kept for AI modal usage
async function saveEntryAsFavorite(entryId) {
  const btn = document.querySelector(`[data-fav-entry="${entryId}"]`);
  if (btn) toggleEntryFavorite(entryId, btn);
}


function openBaseOnRecipePicker() {
  if (!savedRecipes.length) { showToast('Aucune recette existante.', 'info'); return; }
  _recipePickerFromAdd = false;
  const inp = document.getElementById('recipe-picker-search');
  if (inp) inp.value = '';
  const clr = document.getElementById('recipe-picker-search-clear');
  if (clr) clr.style.display = 'none';
  const el = document.getElementById('recipe-picker-list');
  el.innerHTML = savedRecipes.map(r => `<div class="recipe-card clickable" onclick="baseEditorOnRecipe('${r.id}')">
<div class="recipe-name">${escHtml(r.name)}</div>
<div class="recipe-meta">${r.items.length} ing. · ${Math.round(r.totalKcal)} kcal</div>
</div>`).join('');
  document.getElementById('modal-recipe-picker').classList.add('open');
  setTimeout(() => { if (inp) inp.focus(); }, 200);
}

function baseEditorOnRecipe(rid) {
  const r = savedRecipes.find(r => r.id === rid);
  if (!r) return;
  closeRecipePicker();
  recipeBuilder = r.items.map(i => ({ ...i, id: Date.now() + Math.random() }));
  if (!document.getElementById('re-name').value) document.getElementById('re-name').value = r.name + ' (copie)';
  renderRecipeBuilder();
}


function openRecipeAIModal() {
  aiCurrentCat = '__recipe__';
  aiChatHistory = [];
  document.getElementById('ai-chat-log').innerHTML = '';
  clearAIInput();
  document.getElementById('ai-result').style.display = 'none';
  document.getElementById('ai-loading').style.display = 'none';
  document.getElementById('ai-error').style.display = 'none';
  document.getElementById('modal-ai').classList.add('open');
  setTimeout(() => document.getElementById('ai-input').focus(), 180);
}


// Retour haptique léger (Android uniquement)
function haptic(ms) { if (navigator.vibrate) navigator.vibrate(ms || 8); }

// ── Toast unifié (remplace alert()) ──────────────────────────────────────────
function showToast(message, type = 'info') {
  const colors = { success: 'var(--green)', error: 'var(--danger)', info: 'var(--accent)' };
  const color = colors[type] || colors.info;
  document.querySelectorAll('.app-toast').forEach(t => t.remove());
  const toast = document.createElement('div');
  toast.className = 'app-toast';
  toast.textContent = message;
  toast.style.cssText = `position:fixed;bottom:calc(84px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%) translateY(8px);background:var(--surface);border:1px solid ${color};color:${color};padding:11px 20px;border-radius:20px;font-size:13px;font-weight:700;z-index:500;box-shadow:0 4px 20px rgba(0,0,0,0.4);max-width:88vw;text-align:center;white-space:pre-line;opacity:0;transition:opacity 0.25s ease,transform 0.25s cubic-bezier(0.34,1.56,0.64,1);`;
  document.body.appendChild(toast);
  requestAnimationFrame(() => { toast.style.opacity = '1'; toast.style.transform = 'translateX(-50%) translateY(0)'; });
  setTimeout(() => { toast.style.opacity = '0'; toast.style.transform = 'translateX(-50%) translateY(8px)'; setTimeout(() => toast.remove(), 250); }, type === 'error' ? 3200 : 2400);
}

// ── Confirmation stylée (remplace confirm()) — retourne une Promise<boolean> ──
function showConfirm(message, opts = {}) {
  return new Promise(resolve => {
    document.querySelectorAll('.app-confirm-overlay').forEach(o => o.remove());
    const danger = !!opts.danger;
    const okLabel = opts.confirmLabel || (danger ? '<i data-lucide="trash-2" class="lc-icon-sm"></i> Supprimer' : 'Confirmer');
    const cancelLabel = opts.cancelLabel || 'Annuler';
    const overlay = document.createElement('div');
    overlay.className = 'app-confirm-overlay';
    overlay.innerHTML = `<div class="app-confirm-sheet">
      <div class="app-confirm-msg">${String(message).replace(/\n/g,'<br>')}</div>
      <button class="${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok">${okLabel}</button>
      <button class="btn-cancel" data-act="cancel">${cancelLabel}</button>
    </div>`;
    document.body.appendChild(overlay);
    document.body.classList.add('modal-open');
    requestAnimationFrame(() => overlay.classList.add('open'));
    function close(result) {
      overlay.classList.remove('open');
      document.body.classList.remove('modal-open');
      setTimeout(() => overlay.remove(), 200);
      resolve(result);
    }
    overlay.addEventListener('click', e => {
      if (e.target === overlay) return close(false);
      const act = e.target.closest('[data-act]');
      if (act) close(act.dataset.act === 'ok');
    });
  });
}

// ── Gestion offline ──────────────────────────────────────────────────────────
(function() {
  let _offlineToast = null;
  function showOfflineToast() {
    if (_offlineToast) return;
    _offlineToast = document.createElement('div');
    _offlineToast.textContent = '📡 Hors ligne — les modifications seront perdues';
    _offlineToast.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:#1a1020;border:1px solid var(--danger);color:var(--danger);padding:10px 18px;border-radius:20px;font-size:12px;font-weight:700;z-index:9999;white-space:nowrap;box-shadow:0 4px 20px rgba(255,77,106,0.3);';
    document.body.appendChild(_offlineToast);
  }
  function hideOfflineToast() {
    if (_offlineToast) { _offlineToast.remove(); _offlineToast = null; }
    const t = document.createElement('div');
    t.textContent = '✅ Connexion rétablie';
    t.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:var(--surface);border:1px solid var(--green);color:var(--green);padding:10px 18px;border-radius:20px;font-size:12px;font-weight:700;z-index:9999;white-space:nowrap;';
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2500);
  }
  window.addEventListener('offline', showOfflineToast);
  window.addEventListener('online', hideOfflineToast);
  if (!navigator.onLine) showOfflineToast();
})();

// ── Bannière "nouvelle version dispo" ────────────────────────────────────────
// Le service worker (network-first, voir sw.js) récupère automatiquement le
// nouveau code au prochain rechargement, mais un onglet resté ouvert continue
// d'exécuter l'ancien app.js déjà chargé en mémoire tant qu'on ne recharge pas.
// 'controllerchange' se déclenche quand un nouveau SW prend le contrôle
// (skipWaiting côté sw.js) — on propose alors explicitement de recharger.
function showUpdateBanner() {
  if (document.getElementById('update-banner')) return;
  const bar = document.createElement('div');
  bar.id = 'update-banner';
  bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9999;background:var(--accent);color:#fff;padding:10px 16px;padding-top:calc(10px + env(safe-area-inset-top));font-size:13px;font-weight:700;display:flex;align-items:center;justify-content:center;gap:12px;box-shadow:0 2px 12px rgba(0,0,0,0.3);';
  bar.innerHTML = `<span>Nouvelle version disponible</span><button style="background:#fff;color:var(--accent);border:none;border-radius:20px;padding:6px 14px;font-size:12px;font-weight:800;cursor:pointer;">Actualiser</button>`;
  bar.querySelector('button').onclick = () => location.reload();
  document.body.appendChild(bar);
}
if ('serviceWorker' in navigator) {
  // Capturé avant tout événement : si un SW contrôlait déjà cette page au chargement,
  // un futur 'controllerchange' est une vraie mise à jour. Sinon (premier
  // enregistrement, ou cache/SW tout juste réinitialisés) ce serait un faux positif.
  const hadControllerAtLoad = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadControllerAtLoad) showUpdateBanner();
  });
}

// ── Clavier mobile : remonte le modal-add au-dessus du clavier ──
(function() {
  if (!window.visualViewport) return;
  // modal-ai (textarea de question, sollicité à chaque frappe) et modal-settings (dont les champs
  // mot de passe tout en bas d'un formulaire déjà long) contiennent aussi des champs texte proches
  // du même risque que les 4 sheets ci-dessus (bottom-sheet ancrée en bas, sans remontage le champ
  // actif/son contenu peut se retrouver sous le clavier virtuel) — ajoutées par prudence.
  // modal-recipe-picker ajouté le 06/09/2026 : oublié à l'origine, son champ de recherche
  // pouvait laisser le clavier recouvrir la liste de recettes sans remontage (voir
  // openRecipePickerToAdd, dont l'auto-focus a aussi été retiré par prudence ce même jour).
  // modal-places (place-form-addr) et modal-sport-favs (sf-new-from/sf-new-to) ajoutés le
  // 11/09/2026 : mêmes champs .walk-places-input que ceux touchés par les correctifs
  // adresse/clavier du 10/09/2026, oubliés de cette liste alors que le même risque de
  // débordement sous le clavier s'applique (audit du 11/09/2026).
  const SHEETS_TO_LIFT = ['modal-add', 'modal-recipe-editor', 'modal-aliments', 'modal-custom-food', 'modal-ai', 'modal-settings', 'modal-recipe-picker', 'modal-places', 'modal-sport-favs'];

  function getActiveSheet() {
    for (const id of SHEETS_TO_LIFT) {
      const el = document.getElementById(id);
      if (el && el.classList.contains('open')) return el.querySelector('.modal-sheet, .settings-sheet');
    }
    return null;
  }

  window.visualViewport.addEventListener('resize', () => {
    const sheet = getActiveSheet();
    if (!sheet) return;
    const keyboardHeight = window.innerHeight - window.visualViewport.height;
    // .modal-sticky-footer (résumé kcal + boutons Enregistrer/Annuler/Fermer) reste sticky en
    // bas du sheet en temps normal (voir son commentaire CSS) — mais un sheet COURT (ex. un
    // simple aliment édité via editEntry(), pas de long formulaire Sport) n'a normalement pas
    // besoin de le neutraliser via .static-footer (réservé jusqu'ici à Sport, voir openModal()).
    // Une fois le clavier ouvert, l'espace visible restant (--app-height) peut devenir plus
    // petit que la hauteur propre du footer sticky (résumé + 3 boutons, ~340px sur Pixel 8) :
    // le footer, toujours sticky et donc rendu par-dessus le flux normal, recouvre alors
    // entièrement le nom/la quantité/le kcal en cours d'édition — qui restent bien dans le DOM
    // (confirmé par getBoundingClientRect) mais deviennent inatteignables au toucher ET invisibles
    // à l'écran, seul le résumé kcal du footer reste visible par-dessus (bug remonté le
    // 11/09/2026 : édition d'un aliment ou d'une entrée vélo, clavier numérique ouvert sur le
    // champ quantité/kcal — confirmé via elementFromPoint() en debug distant, `calc-res` du
    // footer répondait au point du champ nom censé être visible). Repasser le footer en flux
    // normal (classe dédiée, additive à .static-footer pour ne pas interférer avec la logique
    // Sport permanente ci-dessus) tant que le clavier réduit l'espace visible : le contenu
    // devient alors scrollable de bout en bout, footer inclus, comme pour Sport.
    sheet.classList.toggle('kb-static-footer', keyboardHeight > 80);
    if (keyboardHeight > 80) {
      // Remonter seulement si le sheet déborde sous le clavier
      const sheetRect = sheet.getBoundingClientRect();
      const sheetBottom = sheetRect.bottom;
      const visibleBottom = window.innerHeight - keyboardHeight;
      const overflow = sheetBottom - visibleBottom;
      // Ne remonter que de l'overflow + 8px de marge, max 60% du clavier, et jamais plus que
      // sheetRect.top - 8px : un champ proche du haut du sheet (ex. la recherche d'aliment,
      // juste sous le titre) suivi de son dropdown de suggestions ne doit jamais être poussé
      // au-dessus du haut de l'écran par ce remontage — contrairement au scroll interne du
      // sheet, un translateY qui dépasse sheetRect.top rend ce contenu invisible sans recours
      // (bug remonté : le haut des suggestions d'aliment disparaît en tapant dans un repas).
      // N'appliquer un lift QUE si le sheet déborde réellement (overflow > 0) : depuis que
      // .modal-sheet est lui-même plafonné par --app-height (voir styles.css), sheetBottom
      // colle exactement à visibleBottom dans le cas courant (overflow ≈ 0), et l'ancienne
      // formule (overflow + 8, sans condition) appliquait quand même un lift fantôme de 8px
      // à chaque ouverture de clavier. Un transform actif sur ce même élément scrollable
      // (overflow-y:auto) pendant qu'on y injecte du contenu dynamique (résultats de
      // recherche ajoutés après coup, sans nouveau resize donc sans recalcul du lift) a été
      // observé provoquer un rendu figé sur appareil réel : les résultats restent générés
      // dans le DOM mais s'affichent visuellement sous la carte kcal/les boutons Valider-
      // Fermer (bug remonté 04/09/2026, capture à l'appui) — supprimer ce lift inutile dans
      // le cas sans débordement réel évite de transformer ce conteneur sans raison.
      const maxLift = Math.max(0, sheetRect.top - 8);
      const lift = overflow > 0 ? Math.max(0, Math.min(overflow + 8, keyboardHeight * 0.6, maxLift)) : 0;
      sheet.dataset.kbLift = lift > 0 ? Math.round(lift) : 0;
      sheet.style.transform = lift > 0 ? `translateY(-${Math.round(lift)}px)` : '';
      sheet.style.transition = 'transform 0.15s ease';
    } else {
      sheet.dataset.kbLift = 0;
      sheet.style.transform = '';
      // Le clavier vient de se fermer (retour Android, "OK"...). Sur un formulaire
      // long (ex: Sport/Vélo, footer en flux normal via .static-footer — voir son
      // commentaire CSS), le scroll laissé par l'auto-scroll-vers-le-champ du
      // navigateur peut laisser le bouton Valider hors écran : l'utilisateur doit
      // deviner qu'il faut scroller pour le retrouver (retour mobile Android du
      // 23/08/2026). On le ramène en vue seulement s'il est réellement hors champ.
      const submitBtn = document.getElementById('submit-btn');
      if (submitBtn && sheet.contains(submitBtn)) {
        setTimeout(() => {
          const r = submitBtn.getBoundingClientRect();
          if (r.bottom > window.innerHeight || r.top < 0) {
            submitBtn.scrollIntoView({ block: 'end', behavior: 'smooth' });
          }
        }, 50);
      }
    }
  });

  // Remet à zéro quand le modal se ferme via overlay ou bouton close
  document.addEventListener('click', (e) => {
    if (e.target.classList.contains('modal-overlay') || e.target.classList.contains('modal-close')) {
      document.querySelectorAll('.modal-sheet, .settings-sheet').forEach(s => s.style.transform = '');
      document.body.classList.remove('modal-open');
    }
  });
})();

// ── Footer sticky (Valider/kcal) de modal-add vs résultats de recherche ─────
// .modal-sticky-footer (styles.css) reste volontairement sticky en temps normal, pour
// rester visible pendant qu'on scrolle un long formulaire déjà rempli. Mais tant que
// #search-results affiche des résultats, l'utilisateur n'a encore rien à valider — et
// depuis que .modal-sheet est correctement borné par --app-height (clavier ouvert), le
// sheet déborde presque toujours de sa petite zone visible dès l'ouverture : le footer
// sticky se plaque alors immédiatement en bas de cette zone, AVANT tout scroll manuel, et
// recouvre les résultats qui viennent d'apparaître juste sous le champ de recherche (bug
// remonté 04/09/2026 : résultats bien générés dans le DOM mais invisibles à l'écran,
// cachés sous la carte kcal et les boutons Valider/Fermer). Bascule le footer en flux
// normal (classe .search-active-footer, voir styles.css) tant que des résultats sont
// affichés, indépendamment de .static-footer (Sport) qui garde sa propre logique.
(function() {
  const searchResults = document.getElementById('search-results');
  const sheet = document.querySelector('#modal-add .modal-sheet');
  if (!searchResults || !sheet) return;
  const syncFooter = () => {
    const visible = searchResults.style.display !== 'none';
    sheet.classList.toggle('search-active-footer', visible);
  };
  new MutationObserver(syncFooter).observe(searchResults, { attributes: true, attributeFilter: ['style'], childList: true });
})();

// ── Bloquer le scroll du fond sous les modals (iOS fix) ─────────────────────
document.addEventListener('touchmove', (e) => {
  // Si un modal est ouvert, bloquer le touchmove sauf à l'intérieur d'un scroll autorisé
  if (!document.body.classList.contains('modal-open')) return;
  // `.recipes-list`/`#aliments-list`/`#recipe-builder-list`/`#sport-favs-content`/`#places-list`
  // (+ `.modal-scroll`/`.settings-body`, jamais utilisés dans le HTML) ont été retirés de cette
  // liste : ce sont de simples conteneurs flex SANS overflow propre, imbriqués dans le vrai
  // conteneur scrollable `.settings-sheet`. `closest()` remontait jusqu'à eux en premier (plus
  // proches dans le DOM que `.settings-sheet`), leur `scrollHeight` == `clientHeight` déclenchait
  // alors systématiquement le `preventDefault()` ci-dessous — le scroll tactile de ces listes
  // (recettes, aliments, lieux, favoris sport...) restait bloqué. En les retirant, `closest()`
  // remonte directement jusqu'à `.settings-sheet`, le vrai conteneur qui scrolle (bug remonté :
  // affichage "bizarre" en scrollant la liste de recettes enregistrées).
  const scrollable = e.target.closest('.modal-sheet, .settings-sheet, #ai-chat-log, #ai-input, #search-results, #re-search-results, #daily-list, .entry-detail-popup, .entry-detail-note');
  if (!scrollable) {
    e.preventDefault();
    return;
  }
  // Laisser scroller uniquement si le contenu est scrollable
  if (scrollable.scrollHeight <= scrollable.clientHeight) {
    e.preventDefault();
  }
}, { passive: false });

// ── Swipe to dismiss — bottom sheets ────────────────────────────────────────
(function() {
  const CLOSE_THRESHOLD = 0.35; // 35% de la hauteur du sheet
  const VELOCITY_THRESHOLD = 0.5; // px/ms

  // Map modal-id → fonction de fermeture
  const CLOSE_FNS = {
    'modal-add': () => closeModal(),
    'modal-recipe-editor': () => closeRecipeEditor(),
    'modal-aliments': () => closeAlimentsModal(),
    'modal-custom-food': () => closeCustomFoodModal(),
    'modal-settings': () => closeSettings(),
    'modal-recipes': () => closeRecipesModal(),
    'modal-places': () => closePlacesModal(),
    'modal-weight': () => closeWeightModal(),
    'modal-sport-favs': () => closeSportFavsModal(),
    'modal-sport-fav-date': () => closeSportFavDateModal(),
    'modal-copy-meal': () => closeCopyMealModal(),
    'modal-recipe-link': () => closeRecipeLinkModal(),
    'modal-favs-quick': () => closeFavoritesQuickModal(),
    'modal-recipe-picker': () => closeRecipePicker(),
    'modal-recipe-date-meal': () => closeRecipeDateMealModal(),
    'modal-edit-weight': () => closeEditWeightModal(),
    'modal-barcode': () => closeBarcodeScanner(),
  };

  function initSwipe(sheet, closeFn) {
    let startY = 0, currentY = 0, startTime = 0, dragging = false;
    const DRAG_DEADZONE = 6; // px : petite marge pour absorber un frémissement au moment d'attraper la poignée

    sheet.addEventListener('touchstart', e => {
      const tag = e.target.tagName.toLowerCase();
      if (['input','select','textarea','button'].includes(tag)) return;
      // Le geste ne démarre que depuis la poignée / la barre de titre, jamais depuis le corps
      // scrollable : impossible de distinguer fiablement "je scrolle vers le haut de la liste"
      // de "je veux fermer" quand les deux commencent par un glissement vers le bas au même endroit.
      if (!e.target.closest('.modal-handle, .modal-title-row, .modal-sticky-header')) { dragging = false; return; }
      startY = e.touches[0].clientY;
      currentY = startY;
      startTime = Date.now();
      dragging = true;
      sheet.style.transition = 'none';
    }, { passive: true });

    sheet.addEventListener('touchmove', e => {
      if (!dragging) return;
      currentY = e.touches[0].clientY;
      const dy = currentY - startY;
      const kbLift = parseFloat(sheet.dataset.kbLift) || 0;
      if (dy < 0) { dragging = false; sheet.style.transform = kbLift ? `translateY(-${kbLift}px)` : ''; sheet.style.transition = ''; return; } // remonte : on annule
      if (dy < DRAG_DEADZONE) { sheet.style.transform = kbLift ? `translateY(-${kbLift}px)` : ''; return; }
      sheet.style.transform = `translateY(${dy - DRAG_DEADZONE - kbLift}px)`;
    }, { passive: true });

    sheet.addEventListener('touchend', () => {
      if (!dragging) return;
      dragging = false;
      const dy = currentY - startY; // peut être négatif (swipe vers le haut)
      const elapsed = Date.now() - startTime;
      const velocity = dy / elapsed; // px/ms
      const sheetH = sheet.offsetHeight;
      const kbLift = parseFloat(sheet.dataset.kbLift) || 0;

      sheet.style.transition = 'transform 0.3s cubic-bezier(0.4,0,0.2,1)';

      const shouldClose = dy > sheetH * CLOSE_THRESHOLD || velocity > VELOCITY_THRESHOLD;

      if (shouldClose) {
        // Snap vers le bas → fermer
        sheet.style.transform = `translateY(${sheetH + 60}px)`;
        setTimeout(() => {
          sheet.style.transform = '';
          sheet.style.transition = '';
          closeFn();
        }, 280);
      } else {
        // Snap vers le haut → revenir à la position d'avant le geste (tient compte du clavier)
        sheet.style.transform = kbLift ? `translateY(-${kbLift}px)` : '';
        setTimeout(() => { sheet.style.transition = ''; }, 320);
      }
    });
  }

  // Swipe to close sur le fab-menu (overlay plein écran)
  function initFabSwipe(overlay) {
    let startY = 0, active = false;
    overlay.addEventListener('touchstart', e => {
      // Ignorer si on touche un bouton
      if (e.target.closest('button')) return;
      startY = e.touches[0].clientY;
      active = true;
    }, { passive: true });
    overlay.addEventListener('touchend', e => {
      if (!active) return;
      active = false;
      const dy = e.changedTouches[0].clientY - startY;
      if (dy > 60) closeFab(); // swipe vers le bas de plus de 60px
    }, { passive: true });
  }

  // Initialiser après chargement du DOM
  window.addEventListener('DOMContentLoaded', () => {
    // En-tête sticky (poignée + titre + croix) sur toutes les feuilles modales,
    // pour que le bouton de fermeture reste toujours accessible sans remonter en haut.
    document.querySelectorAll('.modal-sheet, .settings-sheet').forEach(sheet => {
      const handle = sheet.querySelector(':scope > .modal-handle');
      const titleRow = sheet.querySelector(':scope > .modal-title-row');
      if (handle && titleRow && handle.nextElementSibling === titleRow) {
        const wrap = document.createElement('div');
        wrap.className = 'modal-sticky-header';
        handle.parentNode.insertBefore(wrap, handle);
        wrap.appendChild(handle);
        wrap.appendChild(titleRow);
      }
    });

    Object.entries(CLOSE_FNS).forEach(([modalId, closeFn]) => {
      const modal = document.getElementById(modalId);
      if (!modal) return;
      const sheet = modal.querySelector('.modal-sheet, .settings-sheet');
      if (sheet) initSwipe(sheet, closeFn);
    });
    const fabMenu = document.getElementById('fab-menu');
    if (fabMenu) initFabSwipe(fabMenu);
    const aiModal = document.getElementById('modal-ai');
    if (aiModal) { const aiSheet = aiModal.querySelector('.modal-sheet'); if (aiSheet) initSwipe(aiSheet, () => closeAIModal()); }
  });
})();


