/**
 * Controlador principal de Rutina Híbrida Tracker v2.
 * Coordina perfiles sin contraseña, rutinas libres y aleatorias, catálogo de 300 ejercicios,
 * analíticas con mapa de calor, comparativa entre amigos por link y sync con Google Sheets.
 */
import {
  EQUIPMENT_LABELS,
  EXERCISES,
  EXERCISES_BY_ID,
  MODALITY_META,
  MUSCLE_GROUPS,
  MUSCLE_LABELS,
  SUB_REGION_LABELS,
  SUB_REGION_SHORT,
  formatEquipmentList,
  getExerciseById,
  resolveExerciseId
} from '../data/exercises.js';
import { svgIcon } from './icons.js';
import { renderAnatomySVG } from './svg.js';
import {
  ACTIVE_PROFILE_KEY,
  PROFILES_KEY,
  STORAGE_KEY,
  SyncManager,
  THEME_KEY,
  normalizeProfileId,
  profileStateKey,
  safeGetItem,
  safeRemoveItem,
  safeSetItem
} from './sync.js';
import {
  DEFAULT_HOME_EQUIPMENT,
  DURATION_TO_COUNT,
  ROUTINE_STYLES,
  WEEKDAY_LABELS,
  createBlankDay,
  createBlankRoutine,
  createDefaultHybridRoutine,
  extractIsoSeconds,
  generateFullRoutine,
  rotateDaySlots
} from './builder.js';
import {
  calcEpley1RM,
  computeAllPRs,
  computeConsistency,
  computeExerciseProgression,
  computeFriendComparison,
  computeFriendsFeed,
  computeMuscleMetrics,
  computeProfileSummary,
  computeProfileTraits,
  computeWeeklyVolume,
  computeWeightSeries,
  getTrackedExercises,
  renderFriendRadarSVG,
  renderFriendWeeklyCompareSVG,
  renderHeatmapPanelHTML,
  renderMuscleDistributionHTML,
  renderStrengthChartSVG,
  renderWeekdayChartSVG,
  renderWeeklyVolumeChartSVG,
  renderWeightChartSVG
} from './analytics.js';

const PENDING_FRIEND_KEY = 'rutina_hibrida_v2_pending_friend';

/* ============================================================================
   1. ESTADO GLOBAL (USUARIOS NUEVOS INICIAN SIN RUTINA) Y MIGRACIÓN SEGURA
   ============================================================================ */
function buildActiveSetsForRoutine(routine) {
  const map = {};
  (routine?.days || []).forEach(day => {
    map[day.id] = {};
    (day.slots || []).forEach(slot => {
      map[day.id][slot.slotId] = Array.from({ length: slot.setsCount || 3 }, () => ({
        weight: '',
        reps: '',
        done: false,
        isPR: false
      }));
    });
  });
  return map;
}

function buildInitialState() {
  return {
    version: 4,
    activeRoutineId: null,
    routines: [],
    currentDayId: null,
    activeSetsByRoutine: {},
    friends: [],
    rotationHistory: [],
    lastPerformance: {},
    history: [],
    weights: [],
    settings: { autoRest: true, sound: true }
  };
}

function normalizeSlot(raw) {
  const resolvedId = resolveExerciseId(raw?.libId) || 'press_inclinado_mancuernas';
  const ex = EXERCISES_BY_ID[resolvedId];
  const resolvedToday = raw?.todayLibId ? resolveExerciseId(raw.todayLibId) : null;
  const setsCount = Math.max(1, Math.min(12, parseInt(raw?.setsCount, 10) || ex.defaultSets || 3));
  const target = raw?.target || ex.defaultTarget || '10-12 reps';
  const restSec = Math.max(15, parseInt(raw?.restSec, 10) || ex.defaultRest || 90);
  const altIds = Array.isArray(raw?.altIds)
    ? raw.altIds.map(resolveExerciseId).filter(id => id && id !== resolvedId)
    : [];
  const customName = typeof raw?.customName === 'string' ? raw.customName.trim().slice(0, 60) : '';

  return {
    slotId: raw?.slotId || `slot_${Math.random().toString(36).slice(2, 8)}`,
    libId: resolvedId,
    todayLibId: resolvedToday && resolvedToday !== resolvedId ? resolvedToday : null,
    customName,
    setsCount,
    target,
    restSec,
    altIds,
    isoDefaultSec: parseInt(raw?.isoDefaultSec, 10) || extractIsoSeconds(target),
    locked: !!raw?.locked
  };
}

function getSlotDisplayName(slot, baseEx) {
  const custom = (slot?.customName || '').trim();
  if (custom && !slot?.todayLibId) return custom;
  return baseEx?.name || 'Ejercicio';
}

function getSlotPerfKey(slot) {
  const custom = (slot?.customName || '').trim();
  if (custom && !slot?.todayLibId) {
    const slug = normalizeProfileId(custom);
    if (slug) return `custom_${slug}`;
  }
  return slot.todayLibId || slot.libId;
}

function normalizeRoutine(rawRoutine) {
  if (!rawRoutine || !Array.isArray(rawRoutine.days) || rawRoutine.days.length === 0) {
    return createBlankRoutine({ name: rawRoutine?.name || 'Mi Rutina' });
  }
  return {
    id: rawRoutine.id || `rut_${Math.random().toString(36).slice(2, 8)}`,
    name: rawRoutine.name || 'Rutina sin título',
    isPreset: !!rawRoutine.isPreset,
    createdAt: rawRoutine.createdAt || new Date().toISOString().slice(0, 10),
    days: rawRoutine.days.map((d, idx) => ({
      id: d.id || `d${idx + 1}`,
      shortDay: d.shortDay || WEEKDAY_LABELS[idx % WEEKDAY_LABELS.length] || `D${idx + 1}`,
      env: d.env === 'casa' ? 'casa' : 'gym',
      title: d.title || `Día ${idx + 1}`,
      muscles: Array.isArray(d.muscles) && d.muscles.length ? d.muscles : ['pecho', 'espalda'],
      durationMin: d.durationMin || 60,
      exerciseCount: d.exerciseCount || (Array.isArray(d.slots) && d.slots.length ? d.slots.length : 8),
      style: d.style || 'clasico',
      homeEquipment: Array.isArray(d.homeEquipment) && d.homeEquipment.length
        ? d.homeEquipment
        : [...DEFAULT_HOME_EQUIPMENT],
      slots: Array.isArray(d.slots) ? d.slots.map(normalizeSlot) : []
    }))
  };
}

function mergeStateSafely(parsed) {
  const base = buildInitialState();
  if (!parsed || typeof parsed !== 'object') return base;

  let routines = [];
  if (Array.isArray(parsed.routines)) {
    routines = parsed.routines.map(normalizeRoutine);
  } else if (parsed.routine && typeof parsed.routine === 'object') {
    // Migración transparente desde estado v1 (5 días fijos)
    const preset = createDefaultHybridRoutine();
    preset.days.forEach(day => {
      if (Array.isArray(parsed.routine[day.id])) {
        day.slots = parsed.routine[day.id].map(normalizeSlot);
      }
    });
    routines = [preset];
  }

  let activeRoutineId = null;
  let currentDayId = null;
  if (routines.length > 0) {
    activeRoutineId = routines.some(r => r.id === parsed.activeRoutineId)
      ? parsed.activeRoutineId
      : routines[0].id;
    const activeRoutine = routines.find(r => r.id === activeRoutineId) || routines[0];
    currentDayId = activeRoutine.days.some(d => d.id === parsed.currentDayId)
      ? parsed.currentDayId
      : (activeRoutine.days[0]?.id || null);
  }

  const activeSetsByRoutine = {};
  routines.forEach(rut => {
    const savedRutSets = parsed.activeSetsByRoutine?.[rut.id]
      || (rut.isPreset && parsed.activeSets ? parsed.activeSets : null);
    activeSetsByRoutine[rut.id] = {};
    rut.days.forEach(day => {
      activeSetsByRoutine[rut.id][day.id] = {};
      day.slots.forEach(slot => {
        const savedArr = savedRutSets?.[day.id]?.[slot.slotId];
        if (Array.isArray(savedArr) && savedArr.length) {
          activeSetsByRoutine[rut.id][day.id][slot.slotId] = savedArr.map(st => ({
            weight: st.weight ?? '',
            reps: st.reps ?? '',
            done: !!st.done,
            isPR: !!st.isPR
          }));
        } else {
          activeSetsByRoutine[rut.id][day.id][slot.slotId] = Array.from({ length: slot.setsCount }, () => ({
            weight: '',
            reps: '',
            done: false,
            isPR: false
          }));
        }
      });
    });
  });

  const lastPerformance = {};
  Object.entries(parsed.lastPerformance || {}).forEach(([k, val]) => {
    const resolved = resolveExerciseId(k) || k;
    lastPerformance[resolved] = val;
  });

  const history = Array.isArray(parsed.history)
    ? parsed.history.map(sess => ({
        ...sess,
        exercises: (sess.exercises || []).map(ex => {
          const isCustom = String(ex.libId || '').startsWith('custom_');
          const rid = isCustom ? ex.libId : (resolveExerciseId(ex.libId) || ex.libId);
          const baseRid = resolveExerciseId(ex.baseLibId || (!isCustom ? rid : null));
          const lib = baseRid ? EXERCISES_BY_ID[baseRid] : null;
          const primary = ex.primary || lib?.primary;
          return {
            ...ex,
            libId: rid,
            ...(baseRid ? { baseLibId: baseRid } : {}),
            name: ex.name || lib?.name || 'Ejercicio',
            primary,
            region: ex.region || lib?.region || null,
            muscle: primary ? (MUSCLE_LABELS[primary] || ex.muscle) : ex.muscle,
            isTimed: ex.isTimed ?? (!isCustom && lib?.modality === 'isometric')
          };
        })
      }))
    : [];

  const friends = Array.isArray(parsed.friends)
    ? [...new Set(parsed.friends.map(normalizeProfileId).filter(Boolean))]
    : [];

  return {
    version: 4,
    activeRoutineId,
    routines,
    currentDayId,
    activeSetsByRoutine,
    friends,
    rotationHistory: Array.isArray(parsed.rotationHistory) ? parsed.rotationHistory.slice(-120) : [],
    lastPerformance,
    history,
    weights: Array.isArray(parsed.weights) ? parsed.weights : [],
    settings: { ...base.settings, ...(parsed.settings || {}) }
  };
}

/* ============================================================================
   2. PERFILES (SOLO NOMBRE DE USUARIO) Y AMISTADES POR LINK
   ============================================================================ */
function loadProfilesRegistry() {
  const raw = safeGetItem(PROFILES_KEY);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter(p => p && p.id && p.name);
  } catch {
    return [];
  }
}

function saveProfilesRegistry(list) {
  safeSetItem(PROFILES_KEY, JSON.stringify(list));
}

function loadProfileState(profileId) {
  if (!profileId) return buildInitialState();
  const raw = safeGetItem(profileStateKey(profileId));
  if (!raw) return buildInitialState();
  try {
    return mergeStateSafely(JSON.parse(raw));
  } catch {
    return buildInitialState();
  }
}

function saveProfileState(profileId, profileState) {
  if (!profileId) return;
  safeSetItem(profileStateKey(profileId), JSON.stringify(profileState));
}

let profiles = loadProfilesRegistry();
let activeProfileId = safeGetItem(ACTIVE_PROFILE_KEY) || '';
if (activeProfileId && !profiles.some(p => p.id === activeProfileId)) {
  activeProfileId = '';
  safeRemoveItem(ACTIVE_PROFILE_KEY);
}

let state = activeProfileId ? loadProfileState(activeProfileId) : buildInitialState();
let currentView = 'train';
let builderDayId = null;
const openGuides = new Set();

const progressUI = {
  subTab: 'analytics', // 'analytics' | 'prs' | 'history'
  range: '30',
  heatmapMetric: 'sets',
  selectedMuscle: null,
  volumeMode: 'kg',
  selectedExerciseId: null
};

const friendsUI = {
  range: '30', // '30' | 'all'
  selectedFriendId: null
};

let prFilterMuscle = 'Todos';
let prSearchQuery = '';

function getActiveProfile() {
  return profiles.find(p => p.id === activeProfileId) || null;
}

function getActiveRoutine() {
  if (!state.routines || state.routines.length === 0) return null;
  return state.routines.find(r => r.id === state.activeRoutineId) || state.routines[0];
}

function getCurrentDay() {
  const rut = getActiveRoutine();
  if (!rut || !rut.days || rut.days.length === 0) return null;
  return rut.days.find(d => d.id === state.currentDayId) || rut.days[0];
}

function saveState() {
  if (!activeProfileId) return;
  const nowIso = new Date().toISOString();
  const prof = getActiveProfile();
  if (prof) {
    prof.updatedAt = nowIso;
    saveProfilesRegistry(profiles);
  }
  saveProfileState(activeProfileId, state);
}

function ensureActiveSets(routineId, dayId, slotId, setsCount = 3) {
  if (!state.activeSetsByRoutine[routineId]) state.activeSetsByRoutine[routineId] = {};
  if (!state.activeSetsByRoutine[routineId][dayId]) state.activeSetsByRoutine[routineId][dayId] = {};
  if (!Array.isArray(state.activeSetsByRoutine[routineId][dayId][slotId])) {
    state.activeSetsByRoutine[routineId][dayId][slotId] = Array.from({ length: setsCount }, () => ({
      weight: '',
      reps: '',
      done: false,
      isPR: false
    }));
  }
  return state.activeSetsByRoutine[routineId][dayId][slotId];
}

function recordRotationIds(ids = []) {
  if (!ids.length) return;
  state.rotationHistory = [...(state.rotationHistory || []), ...ids].slice(-120);
}

function captureFriendInviteFromURL() {
  try {
    const params = new URLSearchParams(window.location.search);
    const inviter = normalizeProfileId(params.get('addFriend') || '');
    if (inviter) {
      safeSetItem(PENDING_FRIEND_KEY, inviter);
      params.delete('addFriend');
      const nextSearch = params.toString();
      const cleanUrl = `${window.location.pathname}${nextSearch ? '?' + nextSearch : ''}${window.location.hash}`;
      window.history.replaceState({}, '', cleanUrl);
    }
  } catch {
    // Entornos sin history API
  }
}

function getMyFriendInviteUrl() {
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}?addFriend=${encodeURIComponent(activeProfileId)}`;
}

function connectFriendsBidirectional(myId, otherId, { silent = false } = {}) {
  const cleanOther = normalizeProfileId(otherId);
  if (!myId || !cleanOther || myId === cleanOther) return false;

  let changed = false;
  if (!Array.isArray(state.friends)) state.friends = [];
  if (!state.friends.includes(cleanOther)) {
    state.friends.push(cleanOther);
    changed = true;
  }

  // Vincular también en el perfil local del amigo si está en el mismo dispositivo/Sheet
  const otherProf = profiles.find(p => p.id === cleanOther);
  if (otherProf) {
    const otherState = loadProfileState(cleanOther);
    if (!Array.isArray(otherState.friends)) otherState.friends = [];
    if (!otherState.friends.includes(myId)) {
      otherState.friends.push(myId);
      otherProf.updatedAt = new Date().toISOString();
      saveProfileState(cleanOther, otherState);
      saveProfilesRegistry(profiles);
      changed = true;
    }
  }

  if (changed) {
    saveState();
    syncManager.autoSyncOnSave();
  }

  if (!silent) {
    const displayName = otherProf ? otherProf.name : cleanOther;
    showToast(`Ahora sos amigo de ${displayName}`);
  }
  return changed;
}

function removeFriendBidirectional(friendId) {
  if (!activeProfileId || !friendId) return;
  state.friends = (state.friends || []).filter(id => id !== friendId);
  const otherProf = profiles.find(p => p.id === friendId);
  if (otherProf) {
    const otherState = loadProfileState(friendId);
    otherState.friends = (otherState.friends || []).filter(id => id !== activeProfileId);
    otherProf.updatedAt = new Date().toISOString();
    saveProfileState(friendId, otherState);
    saveProfilesRegistry(profiles);
  }
  if (friendsUI.selectedFriendId === friendId) {
    friendsUI.selectedFriendId = null;
  }
  saveState();
  renderFriendsView();
  showToast('Amigo quitado de tu lista');
  syncManager.autoSyncOnSave();
}

function processPendingFriendInvite() {
  if (!activeProfileId) return;
  const pendingId = normalizeProfileId(safeGetItem(PENDING_FRIEND_KEY) || '');
  if (!pendingId) return;
  safeRemoveItem(PENDING_FRIEND_KEY);
  if (pendingId === activeProfileId) {
    showToast('Ese es tu propio link de amigo');
    return;
  }
  connectFriendsBidirectional(activeProfileId, pendingId, { silent: false });
  friendsUI.selectedFriendId = pendingId;
  if (currentView === 'friends') renderFriendsView();
}

function stopAllIsoTimers() {
  Object.keys(isoTimers).forEach(k => {
    clearInterval(isoTimers[k]?.interval);
    delete isoTimers[k];
  });
}

function updateProfileHeaderUI() {
  const prof = getActiveProfile();
  const initialEl = document.getElementById('headerProfileInitial');
  const nameEl = document.getElementById('headerProfileName');
  if (initialEl && nameEl) {
    if (prof) {
      initialEl.textContent = prof.name.trim().charAt(0).toUpperCase() || '?';
      nameEl.textContent = prof.name;
    } else {
      initialEl.textContent = '?';
      nameEl.textContent = 'Perfil';
    }
  }

  const sAvatar = document.getElementById('settingsProfileAvatar');
  const sName = document.getElementById('settingsProfileName');
  const sCount = document.getElementById('settingsProfileCount');
  if (sAvatar && sName && sCount) {
    sAvatar.textContent = prof ? (prof.name.trim().charAt(0).toUpperCase() || '?') : '?';
    sName.textContent = prof ? prof.name : 'Sin perfil activo';
    sCount.textContent = `${profiles.length} ${profiles.length === 1 ? 'perfil' : 'perfiles'}`;
  }
}

function selectProfile(profileId, { silent = false } = {}) {
  const prof = profiles.find(p => p.id === profileId);
  if (!prof) return false;

  resetSessionTimer();
  stopRestTimer();
  stopAllIsoTimers();
  openGuides.clear();
  builderDayId = null;
  progressUI.selectedMuscle = null;
  progressUI.selectedExerciseId = null;
  friendsUI.selectedFriendId = null;

  activeProfileId = prof.id;
  safeSetItem(ACTIVE_PROFILE_KEY, activeProfileId);
  state = loadProfileState(activeProfileId);

  updateProfileHeaderUI();
  closeProfileModal(true);
  processPendingFriendInvite();
  renderAllActiveViews();
  if (!silent) showToast(`Sesión iniciada como ${prof.name}`);
  return true;
}

function createOrLoginProfile(rawName) {
  const cleanName = String(rawName || '').trim().replace(/\s+/g, ' ');
  const id = normalizeProfileId(cleanName);
  if (!cleanName || !id) {
    showToast('Escribí un nombre de usuario válido');
    return;
  }

  const existing = profiles.find(p => p.id === id);
  if (existing) {
    selectProfile(existing.id);
    return;
  }

  // Nuevo usuario entra SIEMPRE sin rutina (salvo migración única de estado legado con historial real)
  let initialState = buildInitialState();
  if (profiles.length === 0) {
    const legacyRaw = safeGetItem(STORAGE_KEY);
    if (legacyRaw) {
      try {
        const parsedLegacy = JSON.parse(legacyRaw);
        if (Array.isArray(parsedLegacy.history) && parsedLegacy.history.length > 0) {
          initialState = mergeStateSafely(parsedLegacy);
        }
        safeRemoveItem(STORAGE_KEY);
      } catch {
        initialState = buildInitialState();
      }
    }
  }

  const nowIso = new Date().toISOString();
  const newProfile = {
    id,
    name: cleanName,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  profiles.push(newProfile);
  saveProfilesRegistry(profiles);
  saveProfileState(id, initialState);

  selectProfile(id, { silent: true });
  showToast(`Perfil "${cleanName}" creado`);
  syncManager.autoSyncOnSave();
}

function logoutProfile() {
  resetSessionTimer();
  stopRestTimer();
  stopAllIsoTimers();
  activeProfileId = '';
  safeRemoveItem(ACTIVE_PROFILE_KEY);
  updateProfileHeaderUI();
  openProfileModal({ required: true });
}

function deleteProfileById(profileId) {
  const target = profiles.find(p => p.id === profileId);
  if (!target) return;

  openModal({
    title: 'Eliminar perfil',
    desc: `¿Seguro que querés eliminar el perfil "${target.name}" y todos sus datos locales?`,
    actions: [
      { label: 'Cancelar', cls: 'btn-outline', onClick: closeModal },
      {
        label: 'Eliminar',
        cls: 'btn-danger',
        onClick: () => {
          profiles = profiles.filter(p => p.id !== profileId);
          saveProfilesRegistry(profiles);
          safeRemoveItem(profileStateKey(profileId));
          closeModal();

          if (activeProfileId === profileId) {
            if (profiles.length > 0) {
              selectProfile(profiles[0].id, { silent: true });
            } else {
              activeProfileId = '';
              safeRemoveItem(ACTIVE_PROFILE_KEY);
              state = buildInitialState();
              updateProfileHeaderUI();
              renderAllActiveViews();
              openProfileModal({ required: true });
            }
          } else {
            updateProfileHeaderUI();
            renderProfileModalList();
          }
          showToast(`Perfil "${target.name}" eliminado`);
          if (profiles.length > 0) syncManager.autoSyncOnSave();
        }
      }
    ]
  });
}

function openProfileModal({ required = false } = {}) {
  const backdrop = document.getElementById('profileBackdrop');
  const closeBtn = document.getElementById('profileModalCloseBtn');
  const titleEl = document.getElementById('profileModalTitle');
  const descEl = document.getElementById('profileModalDesc');
  const input = document.getElementById('profileNameInput');

  const pendingInv = normalizeProfileId(safeGetItem(PENDING_FRIEND_KEY) || '');
  const inviterProf = profiles.find(p => p.id === pendingInv);

  backdrop.dataset.required = required ? '1' : '0';
  closeBtn.style.display = required ? 'none' : 'inline-flex';
  titleEl.textContent = required ? '¿Quién entrena hoy?' : 'Cambiar o crear perfil';
  descEl.textContent = pendingInv
    ? `Te invitaron como amigo (${inviterProf ? inviterProf.name : pendingInv}). Elegí o creá tu perfil para conectarse automáticamente.`
    : 'Elegí tu perfil o escribí tu nombre de usuario para crear uno nuevo. Sin contraseña.';

  input.value = '';
  renderProfileModalList();
  backdrop.hidden = false;
  setTimeout(() => input.focus(), 40);
}

function closeProfileModal(force = false) {
  const backdrop = document.getElementById('profileBackdrop');
  if (!force && backdrop.dataset.required === '1' && !activeProfileId) return;
  backdrop.hidden = true;
}

function renderProfileModalList() {
  const section = document.getElementById('profileListSection');
  const listEl = document.getElementById('profileCardsList');
  if (!section || !listEl) return;

  if (profiles.length === 0) {
    section.style.display = 'none';
    listEl.innerHTML = '';
    return;
  }

  section.style.display = 'block';
  listEl.innerHTML = profiles.map(p => {
    const pState = p.id === activeProfileId ? state : loadProfileState(p.id);
    const sessionsCount = (pState.history || []).length;
    const isActive = p.id === activeProfileId;
    const initial = p.name.trim().charAt(0).toUpperCase() || '?';
    return `
      <div class="profile-card-row ${isActive ? 'active' : ''}">
        <button type="button" class="profile-select-btn" data-pick-profile="${escapeAttr(p.id)}">
          <span class="profile-avatar-lg" style="width:36px; height:36px; font-size:15px;" aria-hidden="true">${escapeHTML(initial)}</span>
          <span class="profile-row-info">
            <div class="profile-row-name">${escapeHTML(p.name)}${isActive ? ' (Activo)' : ''}</div>
            <div class="profile-row-meta">${sessionsCount} ${sessionsCount === 1 ? 'sesión' : 'sesiones'} · ${pState.routines.length} ${pState.routines.length === 1 ? 'rutina' : 'rutinas'}</div>
          </span>
        </button>
        <button type="button" class="mini-action-btn danger-btn" data-del-profile="${escapeAttr(p.id)}" aria-label="Eliminar perfil ${escapeAttr(p.name)}">${svgIcon('x', 14)}</button>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('[data-pick-profile]').forEach(btn => {
    btn.addEventListener('click', () => selectProfile(btn.dataset.pickProfile));
  });

  listEl.querySelectorAll('[data-del-profile]').forEach(btn => {
    btn.addEventListener('click', () => deleteProfileById(btn.dataset.delProfile));
  });
}

function compactStateForSync(rawState) {
  const s = mergeStateSafely(rawState);

  // 1) Compactar rutinas quitando defaults/nulos reconstruibles
  const routines = (s.routines || []).map(rut => ({
    id: rut.id,
    name: rut.name,
    ...(rut.isPreset ? { isPreset: true } : {}),
    createdAt: rut.createdAt,
    days: (rut.days || []).map(d => ({
      id: d.id,
      shortDay: d.shortDay,
      env: d.env,
      title: d.title,
      muscles: d.muscles,
      durationMin: d.durationMin,
      exerciseCount: d.exerciseCount,
      style: d.style,
      ...(d.env === 'casa' ? { homeEquipment: d.homeEquipment } : {}),
      slots: (d.slots || []).map(sl => ({
        slotId: sl.slotId,
        libId: sl.libId,
        ...(sl.todayLibId ? { todayLibId: sl.todayLibId } : {}),
        ...(sl.customName ? { customName: sl.customName } : {}),
        setsCount: sl.setsCount,
        target: sl.target,
        restSec: sl.restSec,
        ...(sl.altIds && sl.altIds.length ? { altIds: sl.altIds } : {}),
        ...(sl.isoDefaultSec && sl.isoDefaultSec !== 45 ? { isoDefaultSec: sl.isoDefaultSec } : {}),
        ...(sl.locked ? { locked: true } : {})
      }))
    }))
  }));

  // 2) Guardar solo series en curso que tengan algún dato real (no guardar casillas vacías)
  const activeSetsByRoutine = {};
  Object.entries(s.activeSetsByRoutine || {}).forEach(([rutId, daysMap]) => {
    const cleanDays = {};
    Object.entries(daysMap || {}).forEach(([dayId, slotsMap]) => {
      const cleanSlots = {};
      Object.entries(slotsMap || {}).forEach(([slotId, setsArr]) => {
        if (!Array.isArray(setsArr)) return;
        const hasAnyData = setsArr.some(st => (st.weight !== '' && st.weight != null) || (st.reps !== '' && st.reps != null) || st.done);
        if (hasAnyData) {
          cleanSlots[slotId] = setsArr.map(st => ({
            weight: st.weight ?? '',
            reps: st.reps ?? '',
            ...(st.done ? { done: true } : {}),
            ...(st.isPR ? { isPR: true } : {})
          }));
        }
      });
      if (Object.keys(cleanSlots).length > 0) cleanDays[dayId] = cleanSlots;
    });
    if (Object.keys(cleanDays).length > 0) activeSetsByRoutine[rutId] = cleanDays;
  });

  // 3) Compactar historial eliminando metadatos derivables del catálogo
  const history = (s.history || []).map(sess => ({
    id: sess.id,
    date: sess.date,
    ...(sess.routineId ? { routineId: sess.routineId } : {}),
    dayId: sess.dayId,
    dayTitle: sess.dayTitle,
    env: sess.env,
    durationSec: sess.durationSec || 0,
    completedSets: sess.completedSets || 0,
    totalVolume: sess.totalVolume || 0,
    exercises: (sess.exercises || []).map(ex => {
      const isCustom = String(ex.libId || '').startsWith('custom_');
      const inCatalog = !isCustom && !!(ex.libId && EXERCISES_BY_ID[ex.libId]);
      return {
        ...(ex.libId ? { libId: ex.libId } : {}),
        ...(ex.baseLibId && isCustom ? { baseLibId: ex.baseLibId } : {}),
        name: ex.name,
        ...((!inCatalog || isCustom) && ex.primary ? { primary: ex.primary } : {}),
        ...((!inCatalog || isCustom) && ex.region ? { region: ex.region } : {}),
        ...(!inCatalog && ex.isTimed ? { isTimed: true } : {}),
        sets: (ex.sets || []).map(st => {
          const item = { weight: st.weight ?? 0, reps: st.reps ?? 0 };
          if (st.rawWeight && String(st.rawWeight) !== String(item.weight)) item.rawWeight = st.rawWeight;
          if (st.rawReps && String(st.rawReps) !== String(item.reps)) item.rawReps = st.rawReps;
          return item;
        })
      };
    })
  }));

  // 4) Compactar lastPerformance solo con entradas no vacías
  const lastPerformance = {};
  Object.entries(s.lastPerformance || {}).forEach(([k, arr]) => {
    if (!Array.isArray(arr)) return;
    const hasVal = arr.some(st => (st.weight !== '' && st.weight != null) || (st.reps !== '' && st.reps != null));
    if (hasVal) lastPerformance[k] = arr.map(st => ({ weight: st.weight ?? '', reps: st.reps ?? '' }));
  });

  return {
    version: 4,
    activeRoutineId: s.activeRoutineId,
    routines,
    currentDayId: s.currentDayId,
    activeSetsByRoutine,
    friends: s.friends || [],
    rotationHistory: (s.rotationHistory || []).slice(-60),
    lastPerformance,
    history,
    weights: s.weights || [],
    settings: s.settings
  };
}

function buildSyncEnvelope() {
  const profilesMap = {};
  profiles.forEach(p => {
    const pState = p.id === activeProfileId ? state : loadProfileState(p.id);
    profilesMap[p.id] = {
      id: p.id,
      name: p.name,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt || p.createdAt,
      state: compactStateForSync(pState)
    };
  });

  // Sin duplicar el estado en la raíz: reduce el tamaño >80% y evita superar los 50.000 caracteres por celda en Sheets
  return {
    _multiProfile: {
      version: 2,
      activeProfileId,
      profiles: profilesMap
    }
  };
}

function buildAllProfilesPRs() {
  if (profiles.length === 0) return computeAllPRs(state.history);
  const all = [];
  profiles.forEach(p => {
    const pState = p.id === activeProfileId ? state : loadProfileState(p.id);
    const pPrs = computeAllPRs(pState.history).map(pr => ({
      ...pr,
      profileName: p.name
    }));
    all.push(...pPrs);
  });
  return all;
}

function mergeTwoProfileStates(localSt, remoteSt, preferRemote) {
  const primary = preferRemote ? remoteSt : localSt;
  const secondary = preferRemote ? localSt : remoteSt;

  // Unir historial por ID sin perder sesiones de ningún dispositivo
  const histMap = new Map();
  (secondary.history || []).forEach(s => { if (s?.id) histMap.set(s.id, s); });
  (primary.history || []).forEach(s => { if (s?.id) histMap.set(s.id, s); });
  const mergedHistory = [...histMap.values()].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  // Unir peso corporal por fecha
  const wMap = new Map();
  (secondary.weights || []).forEach(w => { if (w?.date) wMap.set(w.date, w); });
  (primary.weights || []).forEach(w => { if (w?.date) wMap.set(w.date, w); });
  const mergedWeights = [...wMap.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));

  // Unir lastPerformance conservando registros de ambos lados
  const mergedLastPerf = { ...(secondary.lastPerformance || {}), ...(primary.lastPerformance || {}) };

  // Si el primario no tiene rutinas pero el secundario sí (ej. dispositivo nuevo), conservar rutinas
  const useSecondaryRoutines = (!primary.routines || primary.routines.length === 0) && (secondary.routines && secondary.routines.length > 0);
  const routines = useSecondaryRoutines ? secondary.routines : primary.routines;
  const activeRoutineId = useSecondaryRoutines ? secondary.activeRoutineId : primary.activeRoutineId;
  const currentDayId = useSecondaryRoutines ? secondary.currentDayId : primary.currentDayId;
  const activeSetsByRoutine = useSecondaryRoutines ? secondary.activeSetsByRoutine : primary.activeSetsByRoutine;

  return mergeStateSafely({
    ...primary,
    routines,
    activeRoutineId,
    currentDayId,
    activeSetsByRoutine,
    history: mergedHistory,
    weights: mergedWeights,
    lastPerformance: mergedLastPerf,
    friends: primary.friends || []
  });
}

function mergeRemoteEnvelope(remoteState) {
  if (!remoteState || typeof remoteState !== 'object') return;

  if (remoteState._multiProfile && remoteState._multiProfile.profiles) {
    const remoteProfiles = remoteState._multiProfile.profiles;
    let activeUpdated = false;

    Object.values(remoteProfiles).forEach(rp => {
      if (!rp || !rp.id || !rp.name) return;
      const localIdx = profiles.findIndex(p => p.id === rp.id);
      const remoteClean = mergeStateSafely(rp.state);

      if (localIdx === -1) {
        profiles.push({
          id: rp.id,
          name: rp.name,
          createdAt: rp.createdAt || new Date().toISOString(),
          updatedAt: rp.updatedAt || new Date().toISOString()
        });
        saveProfileState(rp.id, remoteClean);
      } else {
        const localUpdated = profiles[localIdx].updatedAt || '';
        const remoteUpdated = rp.updatedAt || '';
        const preferRemote = !localUpdated || remoteUpdated >= localUpdated;
        const localClean = rp.id === activeProfileId ? state : loadProfileState(rp.id);
        const merged = mergeTwoProfileStates(localClean, remoteClean, preferRemote);

        profiles[localIdx].name = preferRemote ? rp.name : profiles[localIdx].name;
        profiles[localIdx].updatedAt = preferRemote ? (remoteUpdated || localUpdated) : localUpdated;
        saveProfileState(rp.id, merged);
        if (rp.id === activeProfileId) {
          state = merged;
          activeUpdated = true;
        }
      }
    });

    // Sincronizar reciprocidad de amigos si otro perfil nos agregó desde otro dispositivo
    if (activeProfileId) {
      const myFriends = new Set(state.friends || []);
      let addedReciprocal = false;
      Object.values(remoteProfiles).forEach(rp => {
        if (rp && rp.id && rp.id !== activeProfileId && Array.isArray(rp.state?.friends) && rp.state.friends.includes(activeProfileId)) {
          if (!myFriends.has(rp.id)) {
            myFriends.add(rp.id);
            addedReciprocal = true;
          }
        }
      });
      if (addedReciprocal) {
        state.friends = [...myFriends];
        saveProfileState(activeProfileId, state);
        activeUpdated = true;
      }
    }

    saveProfilesRegistry(profiles);
    updateProfileHeaderUI();
    if (!document.getElementById('profileBackdrop').hidden) {
      renderProfileModalList();
    }
    if (activeUpdated || currentView === 'friends') {
      renderAllActiveViews();
    }
    return;
  }

  // Compatibilidad con respaldo remoto v1 (sin _multiProfile)
  if (activeProfileId && Array.isArray(remoteState.history) && remoteState.history.length > 0) {
    state = mergeTwoProfileStates(state, mergeStateSafely(remoteState), state.history.length === 0);
    saveState();
    renderAllActiveViews();
  } else if (profiles.length === 0 && Array.isArray(remoteState.history) && remoteState.history.length > 0) {
    safeSetItem(STORAGE_KEY, JSON.stringify(mergeStateSafely(remoteState)));
  }
}

/* ============================================================================
   3. SYNC MANAGER
   ============================================================================ */
const syncManager = new SyncManager({
  getState: () => buildSyncEnvelope(),
  getPRs: () => buildAllProfilesPRs(),
  onRemoteState: remoteState => {
    mergeRemoteEnvelope(remoteState);
  },
  onStatusChange: info => {
    updateSyncUI(info);
  }
});

function applyTheme(theme) {
  const mode = theme === 'light' ? 'light' : 'dark';
  document.body.dataset.theme = mode;
  safeSetItem(THEME_KEY, mode);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', mode === 'light' ? '#F3F5F8' : '#0A0C10');
  const btn = document.getElementById('headerThemeBtn');
  if (btn) {
    btn.innerHTML = svgIcon(mode === 'light' ? 'moon' : 'sun', 16);
    btn.setAttribute('aria-label', mode === 'light' ? 'Activar modo oscuro' : 'Activar modo claro');
    btn.setAttribute('title', mode === 'light' ? 'Modo oscuro' : 'Modo claro');
  }
  const toggle = document.getElementById('toggleLightTheme');
  if (toggle) toggle.checked = mode === 'light';
}

function toggleTheme() {
  const curr = document.body.dataset.theme === 'light' ? 'light' : 'dark';
  applyTheme(curr === 'light' ? 'dark' : 'light');
}

function updateSyncUI({ status, label }) {
  const pill = document.getElementById('syncStatusPill');
  const textEl = document.getElementById('syncLabel');
  if (!pill) return;
  pill.classList.remove('synced', 'syncing', 'offline');
  if (status === 'synced') pill.classList.add('synced');
  else if (status === 'syncing') pill.classList.add('syncing');
  else if (status === 'offline') pill.classList.add('offline');
  const cleanLabel = label || 'Sincronizado';
  pill.setAttribute('title', cleanLabel);
  if (textEl) textEl.textContent = cleanLabel;
}

/* ============================================================================
   4. AUDIO, HAPTICS Y CRONÓMETROS
   ============================================================================ */
let audioCtx = null;
function playBeep(freq = 680, duration = 0.14, count = 2) {
  if (!state.settings.sound) return;
  try {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) audioCtx = new Ctx();
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    if (audioCtx) {
      for (let i = 0; i < count; i++) {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const start = audioCtx.currentTime + i * (duration + 0.08);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.14, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(start);
        osc.stop(start + duration + 0.02);
      }
    }
    if (navigator.vibrate) navigator.vibrate(count > 2 ? [100, 60, 100, 60, 160] : [110, 60, 110]);
  } catch {
    // Audio bloqueado sin gesto previo
  }
}

function formatMMSS(totalSec) {
  const s = Math.max(0, Math.floor(totalSec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

let sessionSeconds = 0;
let sessionRunning = false;
let sessionInterval = null;

function startSessionTimer() {
  if (sessionRunning) return;
  sessionRunning = true;
  document.getElementById('sessionTimerBtn')?.classList.add('active-timer');
  sessionInterval = setInterval(() => {
    sessionSeconds += 1;
    const el = document.getElementById('sessionTimerText');
    if (el) el.textContent = formatMMSS(sessionSeconds);
  }, 1000);
}

function toggleSessionTimer() {
  if (sessionRunning) {
    sessionRunning = false;
    clearInterval(sessionInterval);
    document.getElementById('sessionTimerBtn')?.classList.remove('active-timer');
  } else {
    startSessionTimer();
  }
}

function resetSessionTimer() {
  sessionRunning = false;
  clearInterval(sessionInterval);
  sessionSeconds = 0;
  document.getElementById('sessionTimerBtn')?.classList.remove('active-timer');
  const el = document.getElementById('sessionTimerText');
  if (el) el.textContent = '00:00';
}

let restRemaining = 0;
let restRunning = false;
let restInterval = null;

function startRestTimer(seconds, label = 'Descanso') {
  clearInterval(restInterval);
  restRemaining = Math.max(5, parseInt(seconds, 10) || 90);
  restRunning = true;
  const bar = document.getElementById('restBar');
  document.getElementById('restExerciseLabel').textContent = label;
  document.getElementById('restTimeDisplay').textContent = formatMMSS(restRemaining);
  document.getElementById('restToggleBtn').textContent = 'Pausa';
  bar.classList.add('visible');
  bar.setAttribute('aria-hidden', 'false');

  restInterval = setInterval(() => {
    if (!restRunning) return;
    restRemaining -= 1;
    document.getElementById('restTimeDisplay').textContent = formatMMSS(restRemaining);
    if (restRemaining <= 0) {
      clearInterval(restInterval);
      restRunning = false;
      playBeep(760, 0.16, 2);
      showToast('Descanso terminado. Vamos con la siguiente serie.');
      stopRestTimer();
    }
  }, 1000);
}

function stopRestTimer() {
  clearInterval(restInterval);
  restRunning = false;
  const bar = document.getElementById('restBar');
  bar.classList.remove('visible');
  bar.setAttribute('aria-hidden', 'true');
}

const isoTimers = {};
function toggleIsoTimer(slotId, defaultSec) {
  if (!isoTimers[slotId]) {
    isoTimers[slotId] = { remaining: defaultSec, target: defaultSec, running: false, interval: null };
  }
  const t = isoTimers[slotId];
  if (t.running) {
    t.running = false;
    clearInterval(t.interval);
  } else {
    if (t.remaining <= 0) t.remaining = t.target;
    t.running = true;
    t.interval = setInterval(() => {
      t.remaining -= 1;
      const readout = document.getElementById(`iso-readout-${slotId}`);
      if (readout) readout.textContent = formatMMSS(t.remaining);
      if (t.remaining <= 0) {
        clearInterval(t.interval);
        t.running = false;
        t.remaining = t.target;
        playBeep(840, 0.16, 3);
        showToast('Tiempo isométrico completado');
        const btn = document.getElementById(`iso-btn-${slotId}`);
        if (btn) btn.textContent = `Iniciar ${t.target}s`;
        if (readout) readout.textContent = formatMMSS(t.target);
      }
    }, 1000);
  }
  const btn = document.getElementById(`iso-btn-${slotId}`);
  if (btn) btn.textContent = t.running ? 'Pausar' : `Seguir (${t.remaining}s)`;
}

function resetIsoTimer(slotId, defaultSec) {
  if (isoTimers[slotId]) {
    clearInterval(isoTimers[slotId].interval);
    isoTimers[slotId] = { remaining: defaultSec, target: defaultSec, running: false, interval: null };
  }
  const readout = document.getElementById(`iso-readout-${slotId}`);
  const btn = document.getElementById(`iso-btn-${slotId}`);
  if (readout) readout.textContent = formatMMSS(defaultSec);
  if (btn) btn.textContent = `Iniciar ${defaultSec}s`;
}

/* ============================================================================
   5. RENDER: ENTRENAR (CON ESTADO VACÍO PARA USUARIOS NUEVOS SIN RUTINA)
   ============================================================================ */
function checkLivePR(libId, weightStr, repsStr) {
  const w = parseFloat(String(weightStr).replace(',', '.')) || 0;
  const r = parseFloat(String(repsStr).replace(',', '.')) || 0;
  if (w <= 0 || r <= 0) return false;
  const allPrs = computeAllPRs(state.history);
  const prev = allPrs.find(p => p.libId === libId);
  if (!prev) return false;
  const current1RM = calcEpley1RM(w, r);
  return w > prev.bestWeight || current1RM > prev.est1RM;
}

function renderDayTabs() {
  const rut = getActiveRoutine();
  const wrap = document.getElementById('dayTabs');
  if (!rut || currentView !== 'train') {
    wrap.style.display = 'none';
    wrap.innerHTML = '';
    return;
  }
  wrap.style.display = 'flex';
  wrap.innerHTML = rut.days.map(d => {
    const active = d.id === state.currentDayId;
    return `
      <button type="button" class="day-tab ${active ? 'active' : ''}" data-day="${d.id}" data-env="${d.env}" role="tab" aria-selected="${active}">
        <span class="day-tab-name">${escapeHTML(d.shortDay)}</span>
        <span class="day-tab-env">${d.env === 'casa' ? 'CASA' : 'GYM'}</span>
      </button>
    `;
  }).join('');

  wrap.querySelectorAll('.day-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      state.currentDayId = btn.dataset.day;
      saveState();
      renderDayTabs();
      renderTrainView();
    });
  });
}

function updateProgressBar() {
  const rut = getActiveRoutine();
  const day = getCurrentDay();
  if (!rut || !day) {
    document.getElementById('progressBadge').textContent = '0/0';
    document.getElementById('progressFill').style.width = '0%';
    return;
  }
  let total = 0;
  let done = 0;
  day.slots.forEach(slot => {
    const sets = ensureActiveSets(rut.id, day.id, slot.slotId, slot.setsCount);
    total += sets.length;
    done += sets.filter(s => s.done).length;
  });
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  document.getElementById('progressBadge').textContent = `${done}/${total}`;
  document.getElementById('progressFill').style.width = `${pct}%`;
}

function loadHybridPresetRoutine() {
  const preset = createDefaultHybridRoutine();
  preset.id = `rut_hibrida_${Date.now().toString(36)}`;
  preset.isPreset = false;
  state.routines.push(preset);
  state.activeRoutineId = preset.id;
  state.currentDayId = preset.days[0].id;
  builderDayId = preset.days[0].id;
  state.activeSetsByRoutine[preset.id] = buildActiveSetsForRoutine(preset);
  saveState();
  renderAllActiveViews();
  showToast('Plantilla Híbrida 5 días cargada y activada');
  syncManager.autoSyncOnSave();
}

function renderTrainView() {
  const rut = getActiveRoutine();
  const day = getCurrentDay();
  const emptyWrap = document.getElementById('emptyRoutineView');
  const activeWrap = document.getElementById('activeRoutineView');

  if (!rut || !day) {
    document.body.dataset.env = 'gym';
    document.getElementById('envBadge').textContent = 'INICIO';
    document.getElementById('sessionTitle').textContent = 'Sin rutina activa';
    document.getElementById('workoutMetrics').style.display = 'none';
    document.getElementById('progressTrack').style.display = 'none';
    document.getElementById('dayTabs').style.display = 'none';
    activeWrap.hidden = true;
    emptyWrap.hidden = false;

    const prof = getActiveProfile();
    emptyWrap.innerHTML = `
      <div class="empty-routine-card">
        <div class="empty-routine-icon">${svgIcon('dumbbell', 26)}</div>
        <h2 class="empty-routine-title">${prof ? `Hola ${escapeHTML(prof.name)}, armá tu rutina` : 'Armá tu primera rutina'}</h2>
        <p class="empty-routine-desc">
          Empezá diseñando tu semana desde cero con total libertad, generá una rutina aleatoria según tus días y músculos, o cargá la plantilla híbrida de 5 días.
        </p>
        <div class="empty-routine-actions">
          <button type="button" class="btn-solid full-btn" id="emptyCreateBlankBtn">
            ${svgIcon('plus', 16)}
            <span>Armar semana desde cero</span>
          </button>
          <button type="button" class="btn-outline full-btn" id="emptyGenerateRandomBtn">
            ${svgIcon('shuffle', 16)}
            <span>Generar rutina aleatoria por parámetros</span>
          </button>
          <button type="button" class="btn-outline full-btn" id="emptyLoadPresetBtn">
            ${svgIcon('calendar', 16)}
            <span>Cargar plantilla Híbrida 5 días</span>
          </button>
        </div>
      </div>
    `;

    document.getElementById('emptyCreateBlankBtn')?.addEventListener('click', openBlankRoutineModal);
    document.getElementById('emptyGenerateRandomBtn')?.addEventListener('click', openNewRoutineModal);
    document.getElementById('emptyLoadPresetBtn')?.addEventListener('click', loadHybridPresetRoutine);
    return;
  }

  emptyWrap.hidden = true;
  activeWrap.hidden = false;
  document.getElementById('workoutMetrics').style.display = 'flex';
  document.getElementById('progressTrack').style.display = 'block';
  renderDayTabs();

  document.body.dataset.env = day.env;
  document.getElementById('envBadge').textContent = day.env === 'casa' ? 'CASA' : 'GYM';
  document.getElementById('sessionTitle').textContent = day.title;

  const lockedCount = day.slots.filter(s => s.locked).length;
  document.getElementById('daySummaryBanner').innerHTML = `
    <div class="day-summary-info">
      <strong>${escapeHTML(rut.name)}</strong>
      <span>${escapeHTML(day.shortDay)} · ${day.slots.length} ejercicios${lockedCount ? ` · ${lockedCount} anclados` : ''}</span>
    </div>
    <button type="button" class="mini-action-btn accent-btn" id="quickRotateDayBtn">
      ${svgIcon('shuffle', 14)}
      <span>Rotar</span>
    </button>
  `;

  document.getElementById('quickRotateDayBtn')?.addEventListener('click', () => {
    rotateCurrentRoutineDay(day.id);
  });

  const listEl = document.getElementById('exerciseList');
  if (day.slots.length === 0) {
    listEl.innerHTML = `<div class="panel-card" style="text-align:center; color:var(--text-secondary);">Este día todavía está vacío. Tocá "Agregar ejercicio a este día" o usá "Rotar" para llenarlo automáticamente.</div>`;
    updateProgressBar();
    return;
  }

  listEl.innerHTML = day.slots.map(slot => {
    const effLibId = slot.todayLibId || slot.libId;
    const ex = getExerciseById(effLibId) || EXERCISES[0];
    const displayName = getSlotDisplayName(slot, ex);
    const perfKey = getSlotPerfKey(slot);
    const sets = ensureActiveSets(rut.id, day.id, slot.slotId, slot.setsCount);
    const allDone = sets.length > 0 && sets.every(s => s.done);
    const isGuideOpen = openGuides.has(slot.slotId);
    const isTempChanged = !!slot.todayLibId && slot.todayLibId !== slot.libId;
    const prevSets = state.lastPerformance[perfKey] || [];
    const isTimed = ex.modality === 'isometric';
    const modMeta = MODALITY_META[ex.modality] || MODALITY_META.standard;
    const isoSec = slot.isoDefaultSec || extractIsoSeconds(slot.target) || 45;
    const isoState = isoTimers[slot.slotId] || { remaining: isoSec, target: isoSec, running: false };

    const primaryName = MUSCLE_LABELS[ex.primary] || ex.primary;
    const regionShort = ex.region ? SUB_REGION_SHORT[ex.region] : null;
    const regionFull = ex.region ? SUB_REGION_LABELS[ex.region] : primaryName;
    const muscleBadgeText = regionShort ? `${primaryName} · ${regionShort}` : primaryName;
    const secNames = (ex.secondary || []).map(k => MUSCLE_LABELS[k]).filter(Boolean).join(', ') || 'Ninguno';

    const setsHTML = sets.map((s, idx) => {
      const prev = prevSets[idx];
      const prevText = prev
        ? (isTimed ? `Ant: ${prev.reps || '-'}s` : `Ant: ${prev.weight || '0'}x${prev.reps || '0'}`)
        : '-';

      let repsPlaceholder = isTimed ? 'seg' : 'reps';
      if (ex.modality === 'dropset' && idx === sets.length - 1) repsPlaceholder = 'drop';
      if (ex.modality === 'descending_failure') repsPlaceholder = 'fallo';
      if (ex.modality === 'rest_pause' && idx === sets.length - 1) repsPlaceholder = 'RP';
      if (ex.modality === 'amrap') repsPlaceholder = 'máx';

      return `
        <div class="set-row ${s.done ? 'done' : ''} ${s.done && s.isPR ? 'pr-hit' : ''}">
          <div class="set-num tabular">${idx + 1}</div>
          <div class="set-prev-wrap">
            <div class="set-prev tabular">${prevText}</div>
            ${s.done && s.isPR ? `<span class="live-pr-badge">${svgIcon('trophy', 10)} NUEVO PR</span>` : ''}
          </div>
          <input type="text" inputmode="decimal" class="set-input tabular weight-input"
            aria-label="Peso serie ${idx + 1} de ${escapeAttr(ex.name)}"
            placeholder="${isTimed ? 'BW' : 'kg'}" value="${escapeAttr(s.weight)}"
            data-slot="${slot.slotId}" data-idx="${idx}" />
          <input type="text" inputmode="numeric" class="set-input tabular reps-input"
            aria-label="${isTimed ? 'Segundos' : 'Repeticiones'} serie ${idx + 1} de ${escapeAttr(ex.name)}"
            placeholder="${repsPlaceholder}" value="${escapeAttr(s.reps)}"
            data-slot="${slot.slotId}" data-idx="${idx}" />
          <button type="button" class="check-btn" data-slot="${slot.slotId}" data-idx="${idx}" aria-label="Marcar serie ${idx + 1} como completada" aria-pressed="${s.done}">
            ${svgIcon('check', 18)}
          </button>
        </div>
      `;
    }).join('');

    const alts = (slot.altIds || []).map(id => getExerciseById(id)).filter(Boolean);
    const altsHTML = alts.map(alt => {
      const selected = effLibId === alt.id;
      return `
        <div class="alt-item ${selected ? 'selected' : ''}">
          <div style="flex:1; min-width:0;">
            <div class="alt-name">${escapeHTML(alt.name)}</div>
            <div class="alt-note">${escapeHTML(formatEquipmentList(alt.equipment))} · ${escapeHTML(alt.cue)}</div>
          </div>
          <button type="button" class="alt-use-btn" data-slot="${slot.slotId}" data-altid="${alt.id}">
            ${selected ? 'Activo' : 'Usar'}
          </button>
        </div>
      `;
    }).join('');

    const showModalityBanner = ex.modality !== 'standard' && ex.modality !== 'isometric';

    return `
      <article class="exercise-card ${allDone ? 'all-done' : ''}">
        <div class="exercise-header">
          <div class="exercise-title-col">
            <div class="exercise-meta-row">
              <span class="muscle-tag">${escapeHTML(muscleBadgeText)}</span>
              <span class="equip-tag">${escapeHTML(formatEquipmentList(ex.equipment))}</span>
              ${ex.modality !== 'standard' ? `<span class="modality-badge mod-${ex.modality}">${escapeHTML(modMeta.short)}</span>` : ''}
              ${isTempChanged ? `<span class="alt-active-badge">Solo hoy</span>` : ''}
            </div>
            <h3 class="exercise-name">${escapeHTML(displayName)}</h3>
            <div class="exercise-target tabular">
              ${sets.length} series x ${escapeHTML(slot.target)} · Descanso ${formatMMSS(slot.restSec)}
            </div>
          </div>
          <div class="card-header-actions">
            <button type="button" class="lock-btn ${slot.locked ? 'locked' : ''}" data-lock-slot="${slot.slotId}"
              aria-label="${slot.locked ? 'Desanclar ejercicio' : 'Anclar ejercicio para que no rote'}"
              aria-pressed="${!!slot.locked}" title="${slot.locked ? 'Anclado (no rota)' : 'Anclar ejercicio'}">
              ${svgIcon(slot.locked ? 'lock' : 'unlock', 16)}
            </button>
            <button type="button" class="edit-pill-btn open-picker-btn" data-slot="${slot.slotId}">
              ${svgIcon('edit', 14)}
              <span>Editar</span>
            </button>
          </div>
        </div>

        ${showModalityBanner ? `
          <div class="modality-hint-bar">
            <strong>${escapeHTML(modMeta.label)}:</strong> ${escapeHTML(modMeta.hint)}
          </div>
        ` : ''}

        <button type="button" class="guide-toggle-btn ${isGuideOpen ? 'open' : ''}" data-slot="${slot.slotId}" aria-expanded="${isGuideOpen}">
          <span>Guía técnica y ${alts.length} alternativas</span>
          ${svgIcon('chevron-down', 16, 'chevron')}
        </button>

        <div class="guide-panel ${isGuideOpen ? 'open' : ''}">
          <div class="anatomy-card">
            ${renderAnatomySVG(ex.primary, ex.secondary, slot.slotId, ex.region)}
            <div class="anatomy-legend">
              <span class="legend-item"><span class="legend-dot primary"></span><span><strong>Principal:</strong> ${escapeHTML(regionFull)}</span></span>
              <span class="legend-item"><span class="legend-dot secondary"></span><span><strong>Secundario:</strong> ${escapeHTML(secNames)}</span></span>
            </div>
          </div>

          <div class="guide-tip-box">
            <strong>Ejecución</strong>
            ${escapeHTML(ex.cue)}
          </div>

          <div class="guide-tip-box">
            <strong>Tempo y ajuste práctico</strong>
            ${escapeHTML(ex.tip)}
          </div>

          ${alts.length ? `
            <div class="alts-header">
              <span>Alternativas rápidas</span>
              ${isTempChanged ? `<button type="button" class="revert-btn" data-slot="${slot.slotId}">Volver al original</button>` : ''}
            </div>
            ${altsHTML}
          ` : (isTempChanged ? `<button type="button" class="revert-btn" data-slot="${slot.slotId}">Volver al original</button>` : '')}
        </div>

        ${isTimed ? `
          <div class="iso-timer-bar">
            <div>
              <div style="font-size:10.5px; font-weight:700; text-transform:uppercase; color:var(--text-secondary);">Cronómetro isométrico</div>
              <div class="iso-readout tabular" id="iso-readout-${slot.slotId}">${formatMMSS(isoState.remaining)}</div>
            </div>
            <div class="iso-controls">
              <button type="button" class="iso-btn" id="iso-btn-${slot.slotId}" data-iso-toggle="${slot.slotId}" data-iso-sec="${isoSec}">
                ${isoState.running ? 'Pausar' : `Iniciar ${isoSec}s`}
              </button>
              <button type="button" class="iso-btn secondary" data-iso-reset="${slot.slotId}" data-iso-sec="${isoSec}" aria-label="Reiniciar cronómetro">
                ${svgIcon('rotate-ccw', 15)}
              </button>
            </div>
          </div>
        ` : ''}

        <div class="sets-container">
          <div class="sets-header-row">
            <span>#</span>
            <span>Anterior</span>
            <span>Peso</span>
            <span>${isTimed ? 'Seg' : 'Reps'}</span>
            <span>OK</span>
          </div>
          ${setsHTML}
          <div class="sets-footer">
            <button type="button" class="mini-action-btn add-set-btn" data-slot="${slot.slotId}">${svgIcon('plus', 13)} <span>Serie</span></button>
            ${sets.length > 1 ? `<button type="button" class="mini-action-btn remove-set-btn" data-slot="${slot.slotId}">${svgIcon('minus', 13)} <span>Quitar serie</span></button>` : ''}
          </div>
        </div>
      </article>
    `;
  }).join('');

  attachTrainListeners(rut.id, day);
  updateProgressBar();
}

function attachTrainListeners(routineId, day) {
  const listEl = document.getElementById('exerciseList');

  listEl.querySelectorAll('.guide-toggle-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.slot;
      if (openGuides.has(id)) openGuides.delete(id);
      else openGuides.add(id);
      renderTrainView();
    });
  });

  listEl.querySelectorAll('[data-lock-slot]').forEach(btn => {
    btn.addEventListener('click', () => {
      const slot = day.slots.find(s => s.slotId === btn.dataset.lockSlot);
      if (!slot) return;
      slot.locked = !slot.locked;
      saveState();
      renderTrainView();
      showToast(slot.locked ? 'Ejercicio anclado (no cambiará al rotar)' : 'Ejercicio desbloqueado para rotación');
      syncManager.autoSyncOnSave();
    });
  });

  listEl.querySelectorAll('.open-picker-btn').forEach(btn => {
    btn.addEventListener('click', () => openExercisePicker(day.id, btn.dataset.slot));
  });

  listEl.querySelectorAll('.alt-use-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const slot = day.slots.find(s => s.slotId === btn.dataset.slot);
      if (!slot) return;
      const altId = btn.dataset.altid;
      slot.todayLibId = slot.todayLibId === altId ? null : altId;
      saveState();
      renderTrainView();
      showToast(slot.todayLibId ? 'Alternativa activada solo por hoy' : 'Volviste al ejercicio original');
    });
  });

  listEl.querySelectorAll('.revert-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const slot = day.slots.find(s => s.slotId === btn.dataset.slot);
      if (slot) {
        slot.todayLibId = null;
        saveState();
        renderTrainView();
        showToast('Volviste al ejercicio original');
      }
    });
  });

  listEl.querySelectorAll('.weight-input').forEach(inp => {
    inp.addEventListener('input', () => {
      const sets = ensureActiveSets(routineId, day.id, inp.dataset.slot);
      sets[parseInt(inp.dataset.idx, 10)].weight = inp.value;
      saveState();
      syncManager.schedulePush(2200);
    });
  });

  listEl.querySelectorAll('.reps-input').forEach(inp => {
    inp.addEventListener('input', () => {
      const sets = ensureActiveSets(routineId, day.id, inp.dataset.slot);
      sets[parseInt(inp.dataset.idx, 10)].reps = inp.value;
      saveState();
      syncManager.schedulePush(2200);
    });
  });

  listEl.querySelectorAll('.check-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const slotId = btn.dataset.slot;
      const idx = parseInt(btn.dataset.idx, 10);
      const slot = day.slots.find(s => s.slotId === slotId);
      const sets = ensureActiveSets(routineId, day.id, slotId, slot.setsCount);
      const setObj = sets[idx];
      const effLibId = slot.todayLibId || slot.libId;
      const ex = getExerciseById(effLibId) || EXERCISES[0];
      const displayName = getSlotDisplayName(slot, ex);
      const perfKey = getSlotPerfKey(slot);

      setObj.done = !setObj.done;
      if (setObj.done) {
        startSessionTimer();
        const hitPR = ex.modality !== 'isometric' && checkLivePR(perfKey, setObj.weight, setObj.reps);
        setObj.isPR = hitPR;
        if (hitPR) {
          playBeep(880, 0.14, 3);
          showToast(`Nuevo PR en ${displayName}`, true);
        }
        if (state.settings.autoRest) {
          startRestTimer(slot.restSec, displayName);
        }
      } else {
        setObj.isPR = false;
      }
      saveState();
      renderTrainView();
      syncManager.schedulePush(1500);
    });
  });

  listEl.querySelectorAll('.add-set-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const sets = ensureActiveSets(routineId, day.id, btn.dataset.slot);
      const last = sets[sets.length - 1] || { weight: '', reps: '' };
      sets.push({ weight: last.weight, reps: last.reps, done: false, isPR: false });
      saveState();
      renderTrainView();
    });
  });

  listEl.querySelectorAll('.remove-set-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const sets = ensureActiveSets(routineId, day.id, btn.dataset.slot);
      if (sets.length > 1) {
        sets.pop();
        saveState();
        renderTrainView();
      }
    });
  });

  listEl.querySelectorAll('[data-iso-toggle]').forEach(btn => {
    btn.addEventListener('click', () => toggleIsoTimer(btn.dataset.isoToggle, parseInt(btn.dataset.isoSec, 10)));
  });
  listEl.querySelectorAll('[data-iso-reset]').forEach(btn => {
    btn.addEventListener('click', () => resetIsoTimer(btn.dataset.isoReset, parseInt(btn.dataset.isoSec, 10)));
  });
}

function finishWorkout() {
  const rut = getActiveRoutine();
  const day = getCurrentDay();
  if (!rut || !day) return;

  let completedSets = 0;
  let totalVolume = 0;
  const recordedExercises = [];
  const usedIds = [];

  day.slots.forEach(slot => {
    const effLibId = slot.todayLibId || slot.libId;
    const ex = getExerciseById(effLibId) || EXERCISES[0];
    const displayName = getSlotDisplayName(slot, ex);
    const perfKey = getSlotPerfKey(slot);
    const sets = ensureActiveSets(rut.id, day.id, slot.slotId, slot.setsCount);
    const doneSets = sets.filter(s => s.done);
    if (doneSets.length > 0) {
      completedSets += doneSets.length;
      usedIds.push(effLibId);
      state.lastPerformance[perfKey] = sets.map(s => ({ weight: s.weight, reps: s.reps }));

      const isTimed = ex.modality === 'isometric';
      const setsSummary = doneSets.map(s => {
        const w = parseFloat(String(s.weight).replace(',', '.')) || 0;
        const r = parseFloat(String(s.reps).replace(',', '.')) || 0;
        if (!isTimed) totalVolume += w * r;
        return { weight: w, reps: r, rawWeight: s.weight, rawReps: s.reps };
      });

      recordedExercises.push({
        libId: perfKey,
        baseLibId: effLibId,
        name: displayName,
        primary: ex.primary,
        region: ex.region || null,
        muscle: MUSCLE_LABELS[ex.primary] || ex.primary,
        modality: ex.modality,
        isTimed,
        sets: setsSummary
      });
    }
  });

  if (completedSets === 0) {
    showToast('Marcá al menos una serie completada para guardar la sesión');
    return;
  }

  const entry = {
    id: 'sess_' + Date.now(),
    date: new Date().toISOString(),
    routineId: rut.id,
    dayId: day.id,
    dayTitle: `${day.shortDay} · ${day.title}`,
    env: day.env,
    durationSec: sessionSeconds,
    completedSets,
    totalVolume: Math.round(totalVolume),
    exercises: recordedExercises
  };

  state.history.unshift(entry);
  recordRotationIds(usedIds);

  day.slots.forEach(slot => {
    slot.todayLibId = null;
    ensureActiveSets(rut.id, day.id, slot.slotId, slot.setsCount).forEach(s => {
      s.done = false;
      s.isPR = false;
    });
  });

  saveState();
  stopRestTimer();
  const durText = formatMMSS(sessionSeconds);
  resetSessionTimer();
  renderTrainView();
  syncManager.autoSyncOnSave();

  openModal({
    title: 'Sesión guardada',
    desc: entry.dayTitle,
    bodyHTML: `
      <div class="stats-grid-3" style="margin-bottom:0;">
        <div class="stat-tile"><div class="stat-tile-label">Series</div><div class="stat-tile-val tabular" style="color:var(--accent);">${entry.completedSets}</div></div>
        <div class="stat-tile"><div class="stat-tile-label">Volumen</div><div class="stat-tile-val tabular">${entry.totalVolume} kg</div></div>
        <div class="stat-tile"><div class="stat-tile-label">Duración</div><div class="stat-tile-val tabular">${durText}</div></div>
      </div>
    `,
    actions: [
      { label: 'Ver progreso', cls: 'btn-outline', onClick: () => { closeModal(); switchView('progress'); } },
      { label: 'Listo', cls: 'btn-solid', onClick: closeModal }
    ]
  });
}

/* ============================================================================
   6. RENDER: RUTINAS LIBRES (MANUAL + ALEATORIA + REORDENAR + AGREGAR DÍAS)
   ============================================================================ */
function rotateCurrentRoutineDay(dayId, resetAll = false) {
  const rut = getActiveRoutine();
  if (!rut) return;
  const day = rut.days.find(d => d.id === dayId);
  if (!day) return;

  const baseSlots = resetAll ? [] : day.slots;
  const { slots, newlySelected } = rotateDaySlots(baseSlots, day, state.rotationHistory);
  day.slots = slots;

  const existingDaySets = state.activeSetsByRoutine[rut.id]?.[day.id] || {};
  const nextDaySets = {};
  slots.forEach(s => {
    if (s.locked && Array.isArray(existingDaySets[s.slotId])) {
      nextDaySets[s.slotId] = existingDaySets[s.slotId];
    } else {
      nextDaySets[s.slotId] = Array.from({ length: s.setsCount }, () => ({
        weight: '',
        reps: '',
        done: false,
        isPR: false
      }));
    }
  });
  if (!state.activeSetsByRoutine[rut.id]) state.activeSetsByRoutine[rut.id] = {};
  state.activeSetsByRoutine[rut.id][day.id] = nextDaySets;

  recordRotationIds(newlySelected);
  saveState();
  if (currentView === 'train') renderTrainView();
  if (currentView === 'routines') renderRoutinesView();
  showToast(resetAll ? 'Día randomizado con orden fisiológico' : 'Ejercicios rotados (anclados preservados)');
  syncManager.autoSyncOnSave();
}

function renderRoutinesView() {
  const activeRut = getActiveRoutine();
  document.getElementById('routinesCountBadge').textContent = `${state.routines.length} ${state.routines.length === 1 ? 'rutina' : 'rutinas'}`;

  const listWrap = document.getElementById('routinesList');
  if (state.routines.length === 0) {
    listWrap.innerHTML = `<div class="hm-detail-empty">Todavía no creaste ninguna rutina. Podés armar una semana desde cero, generar una aleatoria o cargar la plantilla de 5 días.</div>`;
    document.getElementById('routineEditorCard').hidden = true;
    return;
  }

  document.getElementById('routineEditorCard').hidden = false;
  if (!builderDayId || !activeRut.days.some(d => d.id === builderDayId)) {
    builderDayId = activeRut.days[0]?.id;
  }

  listWrap.innerHTML = state.routines.map(r => {
    const isActive = r.id === activeRut.id;
    const gymCount = r.days.filter(d => d.env === 'gym').length;
    const casaCount = r.days.filter(d => d.env === 'casa').length;
    return `
      <div class="routine-list-item ${isActive ? 'active' : ''}">
        <div class="routine-item-info">
          <div class="routine-item-name">${escapeHTML(r.name)}</div>
          <div class="routine-item-meta">${r.days.length} ${r.days.length === 1 ? 'día' : 'días'} · ${gymCount} Gym / ${casaCount} Casa</div>
        </div>
        <div class="routine-item-actions">
          ${isActive
            ? `<span class="env-badge">ACTIVA</span>`
            : `<button type="button" class="mini-action-btn accent-btn" data-activate-rut="${r.id}">Usar</button>`}
          <button type="button" class="mini-action-btn danger-btn" data-delete-rut="${r.id}" aria-label="Eliminar rutina ${escapeAttr(r.name)}">${svgIcon('trash', 14)}</button>
        </div>
      </div>
    `;
  }).join('');

  listWrap.querySelectorAll('[data-activate-rut]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = state.routines.find(r => r.id === btn.dataset.activateRut);
      if (!target) return;
      state.activeRoutineId = target.id;
      state.currentDayId = target.days[0]?.id || null;
      builderDayId = target.days[0]?.id || null;
      saveState();
      renderRoutinesView();
      showToast(`Rutina "${target.name}" activada`);
      syncManager.autoSyncOnSave();
    });
  });

  listWrap.querySelectorAll('[data-delete-rut]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.deleteRut;
      const target = state.routines.find(r => r.id === id);
      if (!target) return;
      openModal({
        title: 'Eliminar rutina',
        desc: `¿Querés borrar "${target.name}"? Tu historial de sesiones no se verá afectado.`,
        actions: [
          { label: 'Cancelar', cls: 'btn-outline', onClick: closeModal },
          {
            label: 'Eliminar',
            cls: 'btn-danger',
            onClick: () => {
              state.routines = state.routines.filter(r => r.id !== id);
              delete state.activeSetsByRoutine[id];
              if (state.activeRoutineId === id) {
                state.activeRoutineId = state.routines[0]?.id || null;
                state.currentDayId = state.routines[0]?.days[0]?.id || null;
              }
              builderDayId = getActiveRoutine()?.days[0]?.id || null;
              saveState();
              closeModal();
              renderRoutinesView();
              showToast('Rutina eliminada');
              syncManager.autoSyncOnSave();
            }
          }
        ]
      });
    });
  });

  // Editor de rutina activa
  document.getElementById('routineEditorTitle').textContent = 'Editor libre de la semana';
  const rutNameInp = document.getElementById('activeRoutineNameInput');
  rutNameInp.value = activeRut.name;

  const addDayBtn = document.getElementById('builderAddDayBtn');
  addDayBtn.disabled = activeRut.days.length >= 7;

  const dayTabsWrap = document.getElementById('builderDayTabs');
  dayTabsWrap.innerHTML = activeRut.days.map(d => `
    <button type="button" class="day-tab ${d.id === builderDayId ? 'active' : ''}" data-bday="${d.id}" data-env="${d.env}">
      <span class="day-tab-name">${escapeHTML(d.shortDay)}</span>
      <span class="day-tab-env">${d.env === 'casa' ? 'CASA' : 'GYM'}</span>
    </button>
  `).join('');

  dayTabsWrap.querySelectorAll('[data-bday]').forEach(btn => {
    btn.addEventListener('click', () => {
      builderDayId = btn.dataset.bday;
      renderRoutinesView();
    });
  });

  const day = activeRut.days.find(d => d.id === builderDayId) || activeRut.days[0];
  const cfgWrap = document.getElementById('builderDayConfig');

  const homeEqKeys = ['peso_corporal', 'mancuernas', 'banco', 'banda', 'barra_fija', 'disco'];
  const activeHomeEq = new Set(day.homeEquipment || DEFAULT_HOME_EQUIPMENT);

  cfgWrap.innerHTML = `
    <div class="builder-block builder-grid-2">
      <div>
        <label for="builderShortDayInput" class="input-label">Etiqueta (ej: Lun)</label>
        <input type="text" id="builderShortDayInput" class="text-input" maxlength="8" value="${escapeAttr(day.shortDay)}" />
      </div>
      <div>
        <span class="input-label">Entorno</span>
        <div class="btn-row-2">
          <button type="button" class="scope-btn ${day.env === 'gym' ? 'active' : ''}" data-set-env="gym">Gym</button>
          <button type="button" class="scope-btn ${day.env === 'casa' ? 'active' : ''}" data-set-env="casa">Casa</button>
        </div>
      </div>
    </div>

    <div class="builder-block">
      <div style="display:flex; align-items:flex-end; gap:8px;">
        <div style="flex:1;">
          <label for="builderDayTitleInput" class="input-label">Nombre del día</label>
          <input type="text" id="builderDayTitleInput" class="text-input" value="${escapeAttr(day.title)}" />
        </div>
        ${activeRut.days.length > 1 ? `
          <button type="button" class="mini-action-btn danger-btn" id="builderRemoveDayBtn" aria-label="Eliminar este día">
            ${svgIcon('trash', 15)}
          </button>
        ` : ''}
      </div>
    </div>

    <div class="builder-block" style="margin-bottom:0;">
      <div class="section-heading" style="margin-bottom:8px;">
        <h2>Ejercicios (${day.slots.length})</h2>
        <button type="button" class="mini-action-btn accent-btn" id="builderAddExerciseBtn">
          ${svgIcon('plus', 14)}
          <span>Agregar</span>
        </button>
      </div>
      <div id="builderSlotsList">
        ${day.slots.length === 0
          ? `<div class="hm-detail-empty">Sin ejercicios aún. Tocá "Agregar" para elegir de los 300 ejercicios o abrí el generador automático abajo.</div>`
          : day.slots.map((slot, idx) => {
              const ex = getExerciseById(slot.libId) || EXERCISES[0];
              const mod = MODALITY_META[ex.modality] || MODALITY_META.standard;
              return `
                <div class="builder-slot-row ${slot.locked ? 'locked' : ''}">
                  <div class="builder-slot-info">
                    <div class="builder-slot-name">${idx + 1}. ${escapeHTML(getSlotDisplayName(slot, ex))}</div>
                    <div class="builder-slot-meta">
                      <span>${escapeHTML(MUSCLE_LABELS[ex.primary])}</span>
                      <span>· ${slot.setsCount}x ${escapeHTML(slot.target)}</span>
                      ${ex.modality !== 'standard' ? `<span class="modality-badge mod-${ex.modality}">${escapeHTML(mod.short)}</span>` : ''}
                    </div>
                  </div>
                  <div class="slot-controls-group">
                    <button type="button" class="icon-sq-btn" data-move-up="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="Subir ejercicio">${svgIcon('chevron-up', 14)}</button>
                    <button type="button" class="icon-sq-btn" data-move-down="${idx}" ${idx === day.slots.length - 1 ? 'disabled' : ''} aria-label="Bajar ejercicio">${svgIcon('chevron-down', 14)}</button>
                    <button type="button" class="icon-sq-btn ${slot.locked ? 'locked' : ''}" data-block-slot="${slot.slotId}" aria-label="${slot.locked ? 'Desanclar' : 'Anclar'} ejercicio">${svgIcon(slot.locked ? 'lock' : 'unlock', 14)}</button>
                    <button type="button" class="icon-sq-btn" data-edit-slot="${slot.slotId}" aria-label="Editar ejercicio">${svgIcon('edit', 14)}</button>
                    <button type="button" class="icon-sq-btn danger" data-del-slot="${slot.slotId}" aria-label="Quitar ejercicio">${svgIcon('trash', 14)}</button>
                  </div>
                </div>
              `;
            }).join('')}
      </div>
    </div>

    <div class="builder-generator-box">
      <div class="builder-generator-head">
        <span>Grupos musculares y generador automático</span>
        ${svgIcon('shuffle', 15)}
      </div>

      <div class="builder-block">
        <span class="input-label">Grupos musculares del día</span>
        <div class="chips-wrap">
          ${MUSCLE_GROUPS.map(m => `
            <button type="button" class="filter-chip ${(day.muscles || []).includes(m.id) ? 'active' : ''}" data-bmuscle="${m.id}">${m.label}</button>
          `).join('')}
        </div>
      </div>

      <div class="builder-block">
        <label for="builderDurationSelect" class="input-label">Duración estimada / Cantidad de ejercicios</label>
        <select id="builderDurationSelect" class="select-input compact-select">
          ${[30, 45, 60, 75].map(min => `
            <option value="${min}" ${(day.durationMin || 60) === min ? 'selected' : ''}>${min} min (${DURATION_TO_COUNT[min]} ej.)</option>
          `).join('')}
        </select>
      </div>

      ${day.env === 'casa' ? `
        <div class="builder-block">
          <span class="input-label">Equipamiento disponible en casa</span>
          <div class="chips-wrap">
            ${homeEqKeys.map(eq => `
              <button type="button" class="filter-chip ${activeHomeEq.has(eq) ? 'active' : ''}" data-home-eq="${eq}">${EQUIPMENT_LABELS[eq]}</button>
            `).join('')}
          </div>
        </div>
      ` : ''}

      <div class="builder-block">
        <span class="input-label">Estilo</span>
        <div class="chips-wrap">
          ${ROUTINE_STYLES.map(st => `
            <button type="button" class="filter-chip ${(day.style || 'clasico') === st.id ? 'active' : ''}" data-bstyle="${st.id}">${st.label}</button>
          `).join('')}
        </div>
      </div>

      <div class="btn-row-2">
        <button type="button" class="btn-solid" id="builderRotateBtn">Rotar desbloqueados</button>
        <button type="button" class="btn-outline" id="builderRegenAllBtn">Randomizar todo</button>
      </div>
    </div>
  `;

  document.getElementById('builderShortDayInput').addEventListener('change', e => {
    day.shortDay = e.target.value.trim() || day.shortDay;
    saveState();
    renderRoutinesView();
    syncManager.autoSyncOnSave();
  });

  document.getElementById('builderDayTitleInput').addEventListener('change', e => {
    day.title = e.target.value.trim() || day.title;
    saveState();
    syncManager.autoSyncOnSave();
  });

  document.getElementById('builderRemoveDayBtn')?.addEventListener('click', () => {
    if (activeRut.days.length <= 1) return;
    activeRut.days = activeRut.days.filter(d => d.id !== day.id);
    if (state.activeSetsByRoutine[activeRut.id]) delete state.activeSetsByRoutine[activeRut.id][day.id];
    if (state.currentDayId === day.id) state.currentDayId = activeRut.days[0].id;
    builderDayId = activeRut.days[0].id;
    saveState();
    renderRoutinesView();
    showToast('Día eliminado de la rutina');
    syncManager.autoSyncOnSave();
  });

  document.getElementById('builderAddExerciseBtn').addEventListener('click', () => {
    openExercisePicker(day.id, null);
  });

  cfgWrap.querySelectorAll('[data-move-up]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.dataset.moveUp, 10);
      if (idx > 0) {
        [day.slots[idx - 1], day.slots[idx]] = [day.slots[idx], day.slots[idx - 1]];
        saveState();
        renderRoutinesView();
        syncManager.autoSyncOnSave();
      }
    });
  });

  cfgWrap.querySelectorAll('[data-move-down]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.dataset.moveDown, 10);
      if (idx < day.slots.length - 1) {
        [day.slots[idx + 1], day.slots[idx]] = [day.slots[idx], day.slots[idx + 1]];
        saveState();
        renderRoutinesView();
        syncManager.autoSyncOnSave();
      }
    });
  });

  cfgWrap.querySelectorAll('[data-edit-slot]').forEach(btn => {
    btn.addEventListener('click', () => openExercisePicker(day.id, btn.dataset.editSlot, 'fixed'));
  });

  cfgWrap.querySelectorAll('[data-del-slot]').forEach(btn => {
    btn.addEventListener('click', () => {
      const sid = btn.dataset.delSlot;
      day.slots = day.slots.filter(s => s.slotId !== sid);
      if (state.activeSetsByRoutine[activeRut.id]?.[day.id]) {
        delete state.activeSetsByRoutine[activeRut.id][day.id][sid];
      }
      saveState();
      renderRoutinesView();
      syncManager.autoSyncOnSave();
    });
  });

  cfgWrap.querySelectorAll('[data-set-env]').forEach(btn => {
    btn.addEventListener('click', () => {
      day.env = btn.dataset.setEnv;
      saveState();
      renderRoutinesView();
      syncManager.autoSyncOnSave();
    });
  });

  document.getElementById('builderDurationSelect').addEventListener('change', e => {
    const mins = parseInt(e.target.value, 10) || 60;
    day.durationMin = mins;
    day.exerciseCount = DURATION_TO_COUNT[mins] || 8;
    saveState();
    syncManager.autoSyncOnSave();
  });

  cfgWrap.querySelectorAll('[data-home-eq]').forEach(btn => {
    btn.addEventListener('click', () => {
      const eq = btn.dataset.homeEq;
      const set = new Set(day.homeEquipment || DEFAULT_HOME_EQUIPMENT);
      if (set.has(eq) && set.size > 1) set.delete(eq);
      else set.add(eq);
      day.homeEquipment = [...set];
      btn.classList.toggle('active', set.has(eq));
      saveState();
      syncManager.schedulePush(1200);
    });
  });

  cfgWrap.querySelectorAll('[data-bmuscle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = btn.dataset.bmuscle;
      const set = new Set(day.muscles || []);
      if (set.has(m) && set.size > 1) set.delete(m);
      else set.add(m);
      day.muscles = [...set];
      btn.classList.toggle('active', set.has(m));
      saveState();
      syncManager.schedulePush(1200);
    });
  });

  cfgWrap.querySelectorAll('[data-bstyle]').forEach(btn => {
    btn.addEventListener('click', () => {
      day.style = btn.dataset.bstyle;
      cfgWrap.querySelectorAll('[data-bstyle]').forEach(b => b.classList.toggle('active', b === btn));
      saveState();
      syncManager.schedulePush(1200);
    });
  });

  document.getElementById('builderRotateBtn').addEventListener('click', () => rotateCurrentRoutineDay(day.id, false));
  document.getElementById('builderRegenAllBtn').addEventListener('click', () => rotateCurrentRoutineDay(day.id, true));

  cfgWrap.querySelectorAll('[data-block-slot]').forEach(btn => {
    btn.addEventListener('click', () => {
      const slot = day.slots.find(s => s.slotId === btn.dataset.blockSlot);
      if (!slot) return;
      slot.locked = !slot.locked;
      saveState();
      renderRoutinesView();
      syncManager.autoSyncOnSave();
    });
  });
}

/* ============================================================================
   7. MODALES DE CREACIÓN: SEMANA DESDE CERO + GENERADOR ALEATORIO
   ============================================================================ */
let blankRoutineDraft = null;

function openBlankRoutineModal() {
  blankRoutineDraft = {
    name: 'Mi Semana Personalizada',
    selectedIndices: [0, 2, 4], // Lun, Mié, Vie por defecto
    dayMeta: WEEKDAY_LABELS.map((lbl, idx) => ({
      shortDay: lbl,
      title: `Día ${idx + 1}`,
      env: 'gym',
      muscles: idx % 2 === 0 ? ['pecho', 'espalda'] : ['cuadriceps', 'isquios', 'gluteos']
    }))
  };
  document.getElementById('blankRoutineNameInput').value = blankRoutineDraft.name;
  renderBlankRoutineModalBody();
  document.getElementById('blankRoutineBackdrop').hidden = false;
}

function closeBlankRoutineModal() {
  document.getElementById('blankRoutineBackdrop').hidden = true;
}

function renderBlankRoutineModalBody() {
  const picker = document.getElementById('blankWeekDaysPicker');
  picker.innerHTML = WEEKDAY_LABELS.map((lbl, idx) => {
    const active = blankRoutineDraft.selectedIndices.includes(idx);
    return `<button type="button" class="day-count-btn ${active ? 'active' : ''}" data-widx="${idx}">${lbl}</button>`;
  }).join('');

  picker.querySelectorAll('[data-widx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.dataset.widx, 10);
      const set = new Set(blankRoutineDraft.selectedIndices);
      if (set.has(idx) && set.size > 1) set.delete(idx);
      else set.add(idx);
      blankRoutineDraft.selectedIndices = [...set].sort((a, b) => a - b);
      renderBlankRoutineModalBody();
    });
  });

  const list = document.getElementById('blankSelectedDaysConfig');
  list.innerHTML = blankRoutineDraft.selectedIndices.map(idx => {
    const meta = blankRoutineDraft.dayMeta[idx];
    return `
      <div class="new-day-card">
        <div class="new-day-card-head">
          <span>${meta.shortDay}</span>
          <div class="segmented-toggle">
            <button type="button" class="seg-btn ${meta.env === 'gym' ? 'active' : ''}" data-bd-env="${idx}:gym">Gym</button>
            <button type="button" class="seg-btn ${meta.env === 'casa' ? 'active' : ''}" data-bd-env="${idx}:casa">Casa</button>
          </div>
        </div>
        <input type="text" class="text-input" data-bd-title="${idx}" value="${escapeAttr(meta.title)}" placeholder="Ej: Pecho y Tríceps" />
        <div class="chips-wrap mt-8">
          ${MUSCLE_GROUPS.map(m => `
            <button type="button" class="filter-chip ${meta.muscles.includes(m.id) ? 'active' : ''}" data-bd-muscle="${idx}:${m.id}" style="min-height:36px; padding:0 9px; font-size:11.5px;">${m.short}</button>
          `).join('')}
        </div>
      </div>
    `;
  }).join('');

  list.querySelectorAll('[data-bd-env]').forEach(btn => {
    btn.addEventListener('click', () => {
      const [iStr, env] = btn.dataset.bdEnv.split(':');
      const dayIdx = parseInt(iStr, 10);
      blankRoutineDraft.dayMeta[dayIdx].env = env;
      list.querySelectorAll(`[data-bd-env^="${dayIdx}:"]`).forEach(b => b.classList.toggle('active', b === btn));
    });
  });

  list.querySelectorAll('[data-bd-title]').forEach(inp => {
    inp.addEventListener('input', e => {
      blankRoutineDraft.dayMeta[parseInt(inp.dataset.bdTitle, 10)].title = e.target.value;
    });
  });

  list.querySelectorAll('[data-bd-muscle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const [iStr, muscle] = btn.dataset.bdMuscle.split(':');
      const meta = blankRoutineDraft.dayMeta[parseInt(iStr, 10)];
      const set = new Set(meta.muscles);
      if (set.has(muscle) && set.size > 1) set.delete(muscle);
      else set.add(muscle);
      meta.muscles = [...set];
      btn.classList.toggle('active', set.has(muscle));
    });
  });
}

let newRoutineDraft = null;

function createDraftDay(idx) {
  const presets = [
    { shortDay: 'Lun', title: 'Torso Empuje y Tracción', env: 'gym', muscles: ['pecho', 'espalda', 'hombros'], durationMin: 60, style: 'clasico' },
    { shortDay: 'Mar', title: 'Piernas Completo', env: 'gym', muscles: ['cuadriceps', 'isquios', 'gluteos', 'gemelos'], durationMin: 60, style: 'clasico' },
    { shortDay: 'Mié', title: 'Core y Brazos', env: 'casa', muscles: ['biceps', 'triceps', 'core'], durationMin: 45, style: 'variado' },
    { shortDay: 'Jue', title: 'Torso Hipertrofia', env: 'gym', muscles: ['pecho', 'espalda', 'biceps', 'triceps'], durationMin: 60, style: 'variado' },
    { shortDay: 'Vie', title: 'Posterior y Hombros', env: 'gym', muscles: ['isquios', 'gluteos', 'hombros', 'core'], durationMin: 60, style: 'clasico' },
    { shortDay: 'Sáb', title: 'Metabólico', env: 'casa', muscles: ['pecho', 'core', 'fullbody'], durationMin: 30, style: 'metabolico' },
    { shortDay: 'Dom', title: 'Brazos y Antebrazos', env: 'casa', muscles: ['biceps', 'triceps', 'antebrazos', 'core'], durationMin: 45, style: 'variado' }
  ];
  const base = presets[idx % presets.length];
  return {
    id: `d${idx + 1}`,
    shortDay: base.shortDay,
    title: base.title,
    env: base.env,
    muscles: [...base.muscles],
    durationMin: base.durationMin,
    exerciseCount: DURATION_TO_COUNT[base.durationMin] || 8,
    style: base.style,
    homeEquipment: [...DEFAULT_HOME_EQUIPMENT]
  };
}

function openNewRoutineModal() {
  newRoutineDraft = {
    name: 'Rutina Aleatoria',
    daysCount: 4,
    days: [0, 1, 2, 3].map(createDraftDay)
  };
  document.getElementById('newRoutineNameInput').value = newRoutineDraft.name;
  renderNewRoutineModalBody();
  document.getElementById('newRoutineBackdrop').hidden = false;
}

function closeNewRoutineModal() {
  document.getElementById('newRoutineBackdrop').hidden = true;
}

function renderNewRoutineModalBody() {
  const countRow = document.getElementById('newRoutineDaysCountRow');
  countRow.innerHTML = [1, 2, 3, 4, 5, 6, 7].map(n => `
    <button type="button" class="day-count-btn ${newRoutineDraft.daysCount === n ? 'active' : ''}" data-rcount="${n}">${n}</button>
  `).join('');

  countRow.querySelectorAll('[data-rcount]').forEach(btn => {
    btn.addEventListener('click', () => {
      const n = parseInt(btn.dataset.rcount, 10);
      newRoutineDraft.daysCount = n;
      while (newRoutineDraft.days.length < n) {
        newRoutineDraft.days.push(createDraftDay(newRoutineDraft.days.length));
      }
      newRoutineDraft.days.length = n;
      renderNewRoutineModalBody();
    });
  });

  const editor = document.getElementById('newRoutineDaysEditor');
  editor.innerHTML = newRoutineDraft.days.map((d, idx) => `
    <div class="new-day-card">
      <div class="new-day-card-head">
        <span>Día ${idx + 1} (${d.shortDay})</span>
        <div class="segmented-toggle">
          <button type="button" class="seg-btn ${d.env === 'gym' ? 'active' : ''}" data-nd-env="${idx}:gym">Gym</button>
          <button type="button" class="seg-btn ${d.env === 'casa' ? 'active' : ''}" data-nd-env="${idx}:casa">Casa</button>
        </div>
      </div>
      <input type="text" class="text-input" data-nd-title="${idx}" value="${escapeAttr(d.title)}" placeholder="Nombre del día" />
      <div class="picker-filters-row">
        <select class="select-input compact-select" data-nd-dur="${idx}">
          ${[30, 45, 60, 75].map(m => `<option value="${m}" ${d.durationMin === m ? 'selected' : ''}>${m} min (${DURATION_TO_COUNT[m]} ej.)</option>`).join('')}
        </select>
        <select class="select-input compact-select" data-nd-style="${idx}">
          ${ROUTINE_STYLES.map(s => `<option value="${s.id}" ${d.style === s.id ? 'selected' : ''}>${s.label}</option>`).join('')}
        </select>
      </div>
      <div class="chips-wrap mt-8">
        ${MUSCLE_GROUPS.map(m => `
          <button type="button" class="filter-chip ${d.muscles.includes(m.id) ? 'active' : ''}" data-nd-muscle="${idx}:${m.id}" style="min-height:36px; padding:0 9px; font-size:11.5px;">${m.short}</button>
        `).join('')}
      </div>
    </div>
  `).join('');

  editor.querySelectorAll('[data-nd-title]').forEach(inp => {
    inp.addEventListener('input', e => {
      newRoutineDraft.days[parseInt(inp.dataset.ndTitle, 10)].title = e.target.value;
    });
  });

  editor.querySelectorAll('[data-nd-env]').forEach(btn => {
    btn.addEventListener('click', () => {
      const [idxStr, env] = btn.dataset.ndEnv.split(':');
      const idx = parseInt(idxStr, 10);
      newRoutineDraft.days[idx].env = env;
      editor.querySelectorAll(`[data-nd-env^="${idx}:"]`).forEach(b => b.classList.toggle('active', b === btn));
    });
  });

  editor.querySelectorAll('[data-nd-dur]').forEach(sel => {
    sel.addEventListener('change', e => {
      const idx = parseInt(sel.dataset.ndDur, 10);
      const mins = parseInt(e.target.value, 10);
      newRoutineDraft.days[idx].durationMin = mins;
      newRoutineDraft.days[idx].exerciseCount = DURATION_TO_COUNT[mins] || 8;
    });
  });

  editor.querySelectorAll('[data-nd-style]').forEach(sel => {
    sel.addEventListener('change', e => {
      newRoutineDraft.days[parseInt(sel.dataset.ndStyle, 10)].style = e.target.value;
    });
  });

  editor.querySelectorAll('[data-nd-muscle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const [idxStr, muscle] = btn.dataset.ndMuscle.split(':');
      const dayObj = newRoutineDraft.days[parseInt(idxStr, 10)];
      const set = new Set(dayObj.muscles);
      if (set.has(muscle) && set.size > 1) set.delete(muscle);
      else set.add(muscle);
      dayObj.muscles = [...set];
      btn.classList.toggle('active', set.has(muscle));
    });
  });
}

/* ============================================================================
   8. RENDER: PROGRESO (ANALÍTICAS + PRs + HISTORIAL)
   ============================================================================ */
function renderProgressView() {
  document.getElementById('historyTabCount').textContent = String(state.history.length);

  const isAnalytics = progressUI.subTab === 'analytics';
  const isPrs = progressUI.subTab === 'prs';
  const isHistory = progressUI.subTab === 'history';

  document.getElementById('progressAnalyticsPane').hidden = !isAnalytics;
  document.getElementById('progressPrsPane').hidden = !isPrs;
  document.getElementById('progressHistoryPane').hidden = !isHistory;

  document.querySelectorAll('[data-progress-tab]').forEach(btn => {
    const active = btn.dataset.progressTab === progressUI.subTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  if (isPrs) {
    renderPRsPane();
    return;
  }
  if (isHistory) {
    renderHistoryPane();
    return;
  }

  document.querySelectorAll('#analyticsRangeRow .filter-chip').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.range === progressUI.range);
  });

  const { stats, regionStats, staleMuscles } = computeMuscleMetrics(state.history, progressUI.range);
  const hmWrap = document.getElementById('heatmapContainer');
  hmWrap.innerHTML = renderHeatmapPanelHTML({
    stats,
    regionStats,
    staleMuscles,
    metric: progressUI.heatmapMetric,
    selectedMuscle: progressUI.selectedMuscle
  });

  hmWrap.querySelectorAll('.hm-region').forEach(region => {
    const selectRegion = () => {
      const m = region.dataset.muscle;
      progressUI.selectedMuscle = progressUI.selectedMuscle === m ? null : m;
      renderProgressView();
    };
    region.addEventListener('click', selectRegion);
    region.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectRegion();
      }
    });
  });

  const cons = computeConsistency(state.history);
  document.getElementById('consistencyBadge').textContent = `${cons.totalSessions} totales`;
  document.getElementById('consistencyStats').innerHTML = `
    <div class="stat-tile">
      <div class="stat-tile-label">Racha sem.</div>
      <div class="stat-tile-val tabular" style="color:var(--accent);">${cons.weekStreak} sem</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Esta semana</div>
      <div class="stat-tile-val tabular">${cons.thisWeekCount}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Prom. / sem</div>
      <div class="stat-tile-val tabular">${cons.avgPerWeek}</div>
    </div>
  `;

  document.getElementById('consistencyGrid').innerHTML = cons.cells.map(c => `
    <div class="cal-cell env-${c.envType} ${c.isToday ? 'is-today' : ''} ${c.isFuture ? 'is-future' : ''}"
      title="${c.date}: ${c.count ? `${c.count} ses. (${c.sets} series)` : 'Descanso'}">
      <span class="tabular">${c.dayNum}</span>
    </div>
  `).join('');

  const weeks = computeWeeklyVolume(state.history, progressUI.range);
  document.getElementById('weeklyVolumeChart').innerHTML = renderWeeklyVolumeChartSVG(weeks, progressUI.volumeMode);

  const tracked = getTrackedExercises(state.history);
  const sel = document.getElementById('strengthExerciseSelect');
  if (tracked.length === 0) {
    sel.innerHTML = `<option value="">Sin ejercicios con peso registrados aún</option>`;
    sel.disabled = true;
    document.getElementById('strengthChart').innerHTML = renderStrengthChartSVG([]);
  } else {
    sel.disabled = false;
    if (!progressUI.selectedExerciseId || !tracked.some(t => t.id === progressUI.selectedExerciseId)) {
      progressUI.selectedExerciseId = tracked[0].id;
    }
    sel.innerHTML = tracked.map(t => `
      <option value="${escapeAttr(t.id)}" ${t.id === progressUI.selectedExerciseId ? 'selected' : ''}>
        ${escapeHTML(t.name)} (${t.sessions} ses.)
      </option>
    `).join('');
    const pts = computeExerciseProgression(state.history, progressUI.selectedExerciseId, progressUI.range);
    document.getElementById('strengthChart').innerHTML = renderStrengthChartSVG(pts);
  }

  renderWeightSection();
  document.getElementById('progressWeekdayChart').innerHTML = renderWeekdayChartSVG(state.history);
  document.getElementById('muscleDistContainer').innerHTML = renderMuscleDistributionHTML(stats);
}

function renderWeightSection() {
  const { all, ranged } = computeWeightSeries(state.weights, progressUI.range);
  const hasWeight = all.length > 0;
  const first = hasWeight ? all[0].kg : null;
  const latest = hasWeight ? all[all.length - 1].kg : null;
  const avg7 = hasWeight ? all[all.length - 1].movingAvg : null;
  const diff = hasWeight ? Math.round((latest - first) * 10) / 10 : 0;
  const diffSign = diff > 0 ? `+${diff}` : `${diff}`;
  const diffColor = diff < 0 ? '#6EE7B7' : (diff > 0 ? '#FCD34D' : 'var(--text-secondary)');

  document.getElementById('weightStats').innerHTML = `
    <div class="stat-tile">
      <div class="stat-tile-label">Actual</div>
      <div class="stat-tile-val tabular">${hasWeight ? `${latest.toFixed(1)} kg` : '-'}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Prom. 7d</div>
      <div class="stat-tile-val tabular" style="color:#6EE7B7;">${hasWeight ? `${avg7.toFixed(1)} kg` : '-'}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Cambio</div>
      <div class="stat-tile-val tabular" style="color:${diffColor};">${hasWeight ? `${diffSign} kg` : '-'}</div>
    </div>
  `;

  document.getElementById('weightChartWrap').innerHTML = renderWeightChartSVG(hasWeight ? ranged : []);

  const listEl = document.getElementById('weightList');
  if (!hasWeight) {
    listEl.innerHTML = `<div class="muted-text" style="padding:8px 0;">Aún no registraste peso corporal.</div>`;
    return;
  }

  listEl.innerHTML = [...all].reverse().map((item, revIdx) => {
    const origIdx = all.length - 1 - revIdx;
    return `
      <div class="setting-row">
        <div>
          <strong class="tabular">${item.kg.toFixed(1)} kg</strong>
          <span style="font-size:12px; color:var(--text-secondary); margin-left:8px;">${escapeHTML(item.date)}</span>
          ${item.note ? `<div style="font-size:11.5px; color:var(--text-muted); margin-top:2px;">${escapeHTML(item.note)}</div>` : ''}
        </div>
        <button type="button" class="mini-action-btn del-weight-btn" data-widx="${origIdx}">Eliminar</button>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('.del-weight-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.dataset.widx, 10);
      const sortedCopy = [...state.weights].sort((a, b) => String(a.date).localeCompare(String(b.date)));
      sortedCopy.splice(idx, 1);
      state.weights = sortedCopy;
      saveState();
      renderWeightSection();
      showToast('Registro de peso eliminado');
      syncManager.autoSyncOnSave();
    });
  });
}

const FEATURED_BASICS = [
  { label: 'Press Inclinado', ids: ['press_inclinado_mancuernas', 'press_inclinado_maquina', 'press_inclinado_barra'] },
  { label: 'Sentadilla', ids: ['sentadilla_barra', 'prensa_piernas_45', 'sentadilla_hack_maquina'] },
  { label: 'Peso Muerto Rumano', ids: ['peso_muerto_rumano_barra', 'peso_muerto_rumano_mancuernas'] },
  { label: 'Jalón al Pecho', ids: ['jalon_pecho_ancho', 'jalon_agarre_neutro', 'dominadas_pronas'] },
  { label: 'Press Militar', ids: ['press_militar_mancuernas', 'press_militar_barra_pie', 'press_hombros_maquina'] },
  { label: 'Curl Bíceps', ids: ['curl_alterno_mancuernas', 'curl_barra_z', 'curl_polea_baja_barra'] }
];

function renderPRsPane() {
  const allPRs = computeAllPRs(state.history);

  document.getElementById('featuredPrGrid').innerHTML = FEATURED_BASICS.map(f => {
    const best = allPRs.filter(p => f.ids.includes(p.libId)).sort((a, b) => b.est1RM - a.est1RM)[0];
    return `
      <div class="featured-pr-box ${best ? 'has-data' : ''}">
        <div class="featured-pr-name">${escapeHTML(f.label)}</div>
        <div class="featured-pr-main tabular">${best ? `${best.bestWeight} kg x ${best.bestWeightReps}` : '-'}</div>
        <div class="featured-pr-sub tabular">${best ? `1RM est: ${best.est1RM} kg` : 'Sin registro'}</div>
      </div>
    `;
  }).join('');

  const filterNames = ['Todos', ...MUSCLE_GROUPS.map(m => m.label)];
  const chipsWrap = document.getElementById('prFilterChips');
  chipsWrap.innerHTML = filterNames.map(m => `
    <button type="button" class="filter-chip gold ${prFilterMuscle === m ? 'active' : ''}" data-m="${escapeAttr(m)}">${escapeHTML(m)}</button>
  `).join('');
  chipsWrap.querySelectorAll('.filter-chip').forEach(b => {
    b.addEventListener('click', () => {
      prFilterMuscle = b.dataset.m;
      renderPRsPane();
    });
  });

  const q = normalizeStr(prSearchQuery);
  const filtered = allPRs.filter(p => {
    if (prFilterMuscle !== 'Todos' && p.muscle !== prFilterMuscle) return false;
    if (q && !normalizeStr(`${p.name} ${p.muscle}`).includes(q)) return false;
    return true;
  });

  const container = document.getElementById('prListContainer');
  if (filtered.length === 0) {
    container.innerHTML = `<div class="panel-card" style="text-align:center; color:var(--text-secondary); font-size:13px;">${allPRs.length === 0 ? 'Completá y guardá tu primera sesión con cargas para ver tus récords personales acá.' : 'No hay PRs que coincidan con el filtro.'}</div>`;
    return;
  }

  container.innerHTML = filtered.map(p => `
    <div class="pr-detail-card">
      <div class="pr-detail-top">
        <div>
          <div style="font-size:14.5px; font-weight:700; color:var(--text-primary);">${escapeHTML(p.name)}</div>
          <div style="font-size:11.5px; color:var(--text-secondary); margin-top:2px;">${escapeHTML(p.muscle)} · Récord: ${escapeHTML(p.date)}</div>
        </div>
        <span class="muscle-tag" style="color:#FCD34D; background:var(--gold-soft); display:inline-flex; align-items:center; gap:4px;">${svgIcon('trophy', 12)} PR</span>
      </div>
      <div class="pr-detail-stats">
        <div class="pr-mini-stat">
          <div class="pr-mini-label">Mejor Peso</div>
          <div class="pr-mini-val gold tabular">${p.bestWeight}x${p.bestWeightReps}</div>
        </div>
        <div class="pr-mini-stat">
          <div class="pr-mini-label">1RM Est.</div>
          <div class="pr-mini-val tabular">${p.est1RM} kg</div>
        </div>
        <div class="pr-mini-stat">
          <div class="pr-mini-label">Vol. Serie</div>
          <div class="pr-mini-val tabular">${p.bestSetVol} kg</div>
        </div>
      </div>
    </div>
  `).join('');
}

function renderHistoryPane() {
  document.getElementById('historyCountBadge').textContent = `${state.history.length} sesiones`;
  const list = document.getElementById('historyList');
  if (state.history.length === 0) {
    list.innerHTML = `<div class="panel-card" style="text-align:center; color:var(--text-secondary); font-size:13px;">Todavía no hay sesiones guardadas.</div>`;
    return;
  }

  list.innerHTML = state.history.map((sess, i) => {
    const d = new Date(sess.date);
    const dateStr = Number.isNaN(d.getTime())
      ? String(sess.date).slice(0, 10)
      : d.toLocaleDateString('es-AR', { day: '2-digit', month: 'short', year: 'numeric' });
    const badgeColor = sess.env === 'casa' ? '#6EE7B7' : '#93C5FD';
    const detailsHTML = (sess.exercises || []).map(ex => {
      const setChips = (ex.sets || []).map(s => ex.isTimed ? `${s.rawReps || s.reps}s` : `${s.weight}kgx${s.reps}`).join(' · ');
      return `<div style="margin-top:8px;"><strong style="color:var(--text-primary);">${escapeHTML(ex.name)}</strong><div class="tabular" style="color:var(--text-secondary); font-size:12px;">${setChips}</div></div>`;
    }).join('');

    return `
      <div class="history-item">
        <button type="button" class="history-head" data-hist-idx="${i}" aria-expanded="false">
          <div>
            <div style="font-weight:700; font-size:14px; color:var(--text-primary);">${escapeHTML(sess.dayTitle)}</div>
            <div class="tabular" style="font-size:12px; color:var(--text-secondary); margin-top:2px;">
              ${dateStr} · ${sess.completedSets} series · ${sess.totalVolume} kg · ${formatMMSS(sess.durationSec)}
            </div>
          </div>
          <span style="font-size:11px; font-weight:800; color:${badgeColor}; text-transform:uppercase;">${escapeHTML(sess.env || 'gym')}</span>
        </button>
        <div class="history-body" id="hist-body-${i}">
          ${detailsHTML}
          <div style="margin-top:12px; padding-top:10px; border-top:1px dashed var(--border); text-align:right;">
            <button type="button" class="mini-action-btn danger-btn del-sess-btn" data-sess-id="${sess.id}">Eliminar sesión</button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  list.querySelectorAll('.history-head').forEach(btn => {
    btn.addEventListener('click', () => {
      const body = document.getElementById(`hist-body-${btn.dataset.histIdx}`);
      if (!body) return;
      const open = body.classList.toggle('open');
      btn.setAttribute('aria-expanded', String(open));
    });
  });

  list.querySelectorAll('.del-sess-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.sessId;
      openModal({
        title: 'Eliminar sesión',
        desc: '¿Seguro que querés borrar esta sesión del historial?',
        actions: [
          { label: 'Cancelar', cls: 'btn-outline', onClick: closeModal },
          {
            label: 'Eliminar',
            cls: 'btn-danger',
            onClick: () => {
              state.history = state.history.filter(s => s.id !== id);
              saveState();
              closeModal();
              renderProgressView();
              showToast('Sesión eliminada');
              syncManager.autoSyncOnSave();
            }
          }
        ]
      });
    });
  });
}

/* ============================================================================
   9. RENDER: AMIGOS Y COMPARACIÓN CARA A CARA
   ============================================================================ */
function renderFriendsView() {
  const meMeta = getActiveProfile();
  if (!meMeta) return;

  const friendIds = (state.friends || []).filter(id => id !== meMeta.id);
  const friendProfiles = friendIds
    .map(id => profiles.find(p => p.id === id))
    .filter(Boolean);

  document.getElementById('friendsCountBadge').textContent = `${friendProfiles.length} ${friendProfiles.length === 1 ? 'amigo' : 'amigos'}`;

  // Otros perfiles ya sincronizados en la planilla para agregar en 1 toque
  const discoverable = profiles.filter(p => p.id !== meMeta.id && !friendIds.includes(p.id));
  const discWrap = document.getElementById('discoverProfilesWrap');
  const discList = document.getElementById('discoverProfilesList');
  if (discoverable.length > 0) {
    discWrap.hidden = false;
    discList.innerHTML = discoverable.map(p => `
      <button type="button" class="filter-chip" data-quick-add-friend="${escapeAttr(p.id)}">
        ${svgIcon('user-plus', 13)} <span style="margin-left:5px;">${escapeHTML(p.name)}</span>
      </button>
    `).join('');
    discList.querySelectorAll('[data-quick-add-friend]').forEach(btn => {
      btn.addEventListener('click', () => {
        connectFriendsBidirectional(meMeta.id, btn.dataset.quickAddFriend);
        friendsUI.selectedFriendId = btn.dataset.quickAddFriend;
        renderFriendsView();
      });
    });
  } else {
    discWrap.hidden = true;
  }

  // Ranking del grupo (Vos + tus amigos)
  const groupSummaries = [
    { meta: meMeta, pState: state, summary: computeProfileSummary(meMeta, state, friendsUI.range), traits: computeProfileTraits(state), isMe: true },
    ...friendProfiles.map(fp => {
      const fState = loadProfileState(fp.id);
      return {
        meta: fp,
        pState: fState,
        summary: computeProfileSummary(fp, fState, friendsUI.range),
        traits: computeProfileTraits(fState),
        isMe: false
      };
    })
  ].sort((a, b) => {
    if (b.summary.gymDays !== a.summary.gymDays) return b.summary.gymDays - a.summary.gymDays;
    if (b.summary.totalSets !== a.summary.totalSets) return b.summary.totalSets - a.summary.totalSets;
    return b.summary.totalVolume - a.summary.totalVolume;
  });

  // Radar del Grupo (chicanas amigables y novedades reales)
  const feedData = computeFriendsFeed(groupSummaries, friendsUI.range);
  const periodLabelEl = document.getElementById('rankingPeriodLabel');
  if (periodLabelEl) periodLabelEl.textContent = friendsUI.range === '30' ? 'Últimos 30 días' : 'Histórico completo';

  const feedWrap = document.getElementById('friendsFeedList');
  if (feedWrap) {
    feedWrap.innerHTML = feedData.items.length
      ? feedData.items.map(it => `
          <div class="feed-item type-${escapeAttr(it.type)}">
            <span class="feed-tag">${escapeHTML(it.tag)}</span>
            <span>${escapeHTML(it.text)}</span>
          </div>
        `).join('')
      : `<div class="hm-detail-empty">Cuando vos y tus amigos registren entrenamientos, acá aparecerán las novedades, rachas y músculos olvidados del grupo.</div>`;
  }

  const copySummaryBtn = document.getElementById('copyGroupSummaryBtn');
  if (copySummaryBtn) {
    copySummaryBtn.onclick = () => {
      if (!feedData.shareText) {
        showToast('Todavía no hay datos suficientes para resumir');
        return;
      }
      copyText(feedData.shareText, 'Resumen del grupo copiado para WhatsApp');
    };
  }

  const lbWrap = document.getElementById('friendsLeaderboard');
  lbWrap.innerHTML = groupSummaries.map((item, idx) => {
    const s = item.summary;
    const mostText = s.mostTrained ? `${s.mostTrained.label} (${s.mostTrained.effectiveSets}s)` : 'Sin datos';
    const leastText = s.leastTrained ? `${s.leastTrained.label} (${s.leastTrained.effectiveSets}s)` : 'Sin datos';
    return `
      <div class="friend-rank-row ${item.isMe ? 'is-me' : ''}">
        <div class="friend-rank-top">
          <div class="friend-rank-left">
            <span class="rank-num ${idx === 0 && s.gymDays > 0 ? 'top-1' : ''}">#${idx + 1}</span>
            <span class="friend-rank-name">${escapeHTML(s.name)}${item.isMe ? ' (Vos)' : ''}</span>
          </div>
          ${!item.isMe
            ? `<button type="button" class="mini-action-btn" data-select-compare="${escapeAttr(s.id)}">Comparar</button>`
            : `<span class="heading-sub tabular">${s.prs.length} PRs</span>`}
        </div>
        <div class="friend-rank-stats">
          <div class="friend-mini-box">
            <div class="friend-mini-label">Días</div>
            <div class="friend-mini-val tabular">${s.gymDays}</div>
          </div>
          <div class="friend-mini-box">
            <div class="friend-mini-label">Racha</div>
            <div class="friend-mini-val tabular">${s.weekStreak}s</div>
          </div>
          <div class="friend-mini-box">
            <div class="friend-mini-label">Series</div>
            <div class="friend-mini-val tabular">${s.totalSets}</div>
          </div>
          <div class="friend-mini-box">
            <div class="friend-mini-label">Volumen</div>
            <div class="friend-mini-val tabular">${s.totalVolume >= 1000 ? `${(s.totalVolume / 1000).toFixed(1)}t` : `${s.totalVolume}kg`}</div>
          </div>
        </div>
        <div class="friend-focus-tags">
          <span class="focus-pill strong">Más entrena: ${escapeHTML(mostText)}</span>
          <span class="focus-pill weak">Menos entrena: ${escapeHTML(leastText)}</span>
        </div>
        ${item.traits && item.traits.length ? `
          <div class="friend-traits-list">
            ${item.traits.slice(0, 3).map(t => `<div class="friend-trait-line">${escapeHTML(t)}</div>`).join('')}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');

  lbWrap.querySelectorAll('[data-select-compare]').forEach(btn => {
    btn.addEventListener('click', () => {
      friendsUI.selectedFriendId = btn.dataset.selectCompare;
      renderFriendsView();
      document.getElementById('friendsCompareCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  // Cara a Cara
  const chipsWrap = document.getElementById('friendsCompareChips');
  const bodyWrap = document.getElementById('friendsCompareBody');
  const subEl = document.getElementById('compareSubtitle');

  if (friendProfiles.length === 0) {
    subEl.textContent = 'Sin amigos conectados';
    chipsWrap.innerHTML = '';
    bodyWrap.innerHTML = `
      <div class="hm-detail-empty">
        Todavía no tenés amigos agregados. Compartí tu link de invitación arriba o agregá a otro usuario de tu planilla para comparar PRs, días de gym y balance muscular.
      </div>
    `;
    return;
  }

  if (!friendsUI.selectedFriendId || !friendProfiles.some(p => p.id === friendsUI.selectedFriendId)) {
    friendsUI.selectedFriendId = friendProfiles[0].id;
  }

  chipsWrap.innerHTML = friendProfiles.map(fp => `
    <button type="button" class="filter-chip ${fp.id === friendsUI.selectedFriendId ? 'active' : ''}" data-cmp-friend="${escapeAttr(fp.id)}">
      ${escapeHTML(fp.name)}
    </button>
  `).join('');

  chipsWrap.querySelectorAll('[data-cmp-friend]').forEach(btn => {
    btn.addEventListener('click', () => {
      friendsUI.selectedFriendId = btn.dataset.cmpFriend;
      renderFriendsView();
    });
  });

  const targetFriend = friendProfiles.find(p => p.id === friendsUI.selectedFriendId);
  const friendState = loadProfileState(targetFriend.id);
  subEl.textContent = `${meMeta.name} vs ${targetFriend.name}`;
  const cmp = computeFriendComparison(meMeta, state, targetFriend, friendState, friendsUI.range);
  const myTraits = computeProfileTraits(state);
  const friendTraits = computeProfileTraits(friendState);

  const renderDualRow = (label, vMe, vFr, suffix = '') => {
    const maxV = Math.max(1, vMe, vFr);
    const pMe = Math.round((vMe / maxV) * 100);
    const pFr = Math.round((vFr / maxV) * 100);
    return `
      <div class="h2h-metric-row">
        <div class="h2h-metric-head">
          <span class="h2h-val-me tabular">${vMe}${suffix}</span>
          <span class="h2h-metric-label">${escapeHTML(label)}</span>
          <span class="h2h-val-fr tabular">${vFr}${suffix}</span>
        </div>
        <div class="h2h-dual-bar">
          <div class="h2h-bar-half left"><div class="h2h-fill-me" style="width:${vMe > 0 ? Math.max(6, pMe) : 0}%;"></div></div>
          <div class="h2h-bar-half"><div class="h2h-fill-fr" style="width:${vFr > 0 ? Math.max(6, pFr) : 0}%;"></div></div>
        </div>
      </div>
    `;
  };

  const duelsHTML = cmp.prDuels.length === 0
    ? `<div class="hm-detail-empty">Cuando alguno registre PRs con cargas, aparecerá el duelo de 1RM acá.</div>`
    : cmp.prDuels.map(d => `
      <div class="pr-duel-row">
        <div class="pr-duel-title">
          <span>${escapeHTML(d.name)}</span>
          ${d.shared && d.diffKg > 0 ? `<span class="heading-sub tabular">Dif: ${d.diffKg} kg</span>` : ''}
        </div>
        <div class="pr-duel-cols">
          <div class="pr-duel-cell ${d.winner === 'me' ? 'winner' : ''}">
            <span class="tabular"><strong>${d.my1RM ? `${d.my1RM} kg` : '-'}</strong> <span style="color:var(--text-muted); font-size:11px;">(${d.myBest})</span></span>
            ${d.winner === 'me' ? `<span class="winner-icon">${svgIcon('trophy', 13)}</span>` : ''}
          </div>
          <div class="pr-duel-cell ${d.winner === 'friend' ? 'winner' : ''}">
            <span class="tabular"><strong>${d.friend1RM ? `${d.friend1RM} kg` : '-'}</strong> <span style="color:var(--text-muted); font-size:11px;">(${d.friendBest})</span></span>
            ${d.winner === 'friend' ? `<span class="winner-icon">${svgIcon('trophy', 13)}</span>` : ''}
          </div>
        </div>
      </div>
    `).join('');

  const topMusclesHTML = cmp.muscleCompare.slice(0, 8).map(m =>
    renderDualRow(m.label, m.mySets, m.friendSets, 's')
  ).join('');

  const sectionsHTML = cmp.sectionCompare.length > 0
    ? `
      <div class="section-heading mt-10" style="margin-bottom:8px;">
        <h2>Por secciones (Pecho / Espalda / Abs)</h2>
      </div>
      ${cmp.sectionCompare.map(sc => renderDualRow(sc.label, sc.mySets, sc.friendSets, 's')).join('')}
    `
    : '';

  bodyWrap.innerHTML = `
    <div class="h2h-banner">
      <div>
        <div class="h2h-user-name" style="color:var(--tone-blue);">${escapeHTML(cmp.me.name)}</div>
        <div class="h2h-user-sub">${cmp.me.prs.length} PRs registrados</div>
      </div>
      <span class="h2h-vs">VS</span>
      <div>
        <div class="h2h-user-name" style="color:var(--tone-green);">${escapeHTML(cmp.friend.name)}</div>
        <div class="h2h-user-sub">${cmp.friend.prs.length} PRs registrados</div>
      </div>
    </div>

    ${renderDualRow('Días entrenados', cmp.me.gymDays, cmp.friend.gymDays)}
    ${renderDualRow('Sesiones totales', cmp.me.sessions, cmp.friend.sessions)}
    ${renderDualRow('Series completadas', cmp.me.totalSets, cmp.friend.totalSets)}
    ${renderDualRow('Volumen total', cmp.me.totalVolume, cmp.friend.totalVolume, ' kg')}
    ${renderDualRow('Racha semanal', cmp.me.weekStreak, cmp.friend.weekStreak, ' sem')}

    <div class="h2h-focus-grid">
      <div class="h2h-focus-card">
        <strong>Cómo entrena ${escapeHTML(cmp.me.name)}</strong>
        ${myTraits.map(t => `<div class="h2h-focus-line">${escapeHTML(t)}</div>`).join('')}
      </div>
      <div class="h2h-focus-card">
        <strong>Cómo entrena ${escapeHTML(cmp.friend.name)}</strong>
        ${friendTraits.map(t => `<div class="h2h-focus-line">${escapeHTML(t)}</div>`).join('')}
      </div>
    </div>

    <div class="h2h-chart-section">
      <div class="h2h-chart-title">
        <span>Radar muscular comparativo</span>
        <span class="heading-sub">6 grupos clave</span>
      </div>
      <div class="chart-box">${renderFriendRadarSVG(cmp.me, cmp.friend)}</div>
      <div class="chart-legend-row">
        <span class="chart-legend-item"><span class="dot gym"></span>${escapeHTML(cmp.me.name)}</span>
        <span class="chart-legend-item"><span class="dot casa"></span>${escapeHTML(cmp.friend.name)}</span>
      </div>
    </div>

    <div class="h2h-chart-section">
      <div class="h2h-chart-title">
        <span>Volumen semanal (kg)</span>
        <span class="heading-sub">Últimas 6 semanas</span>
      </div>
      <div class="chart-box">${renderFriendWeeklyCompareSVG(state.history, friendState.history, friendsUI.range)}</div>
      <div class="chart-legend-row">
        <span class="chart-legend-item"><span class="dot gym"></span>${escapeHTML(cmp.me.name)}</span>
        <span class="chart-legend-item"><span class="dot casa"></span>${escapeHTML(cmp.friend.name)}</span>
      </div>
    </div>

    <div class="h2h-chart-section">
      <div class="h2h-chart-title">
        <span>Días de la semana preferidos</span>
        <span class="heading-sub">Lun a Dom</span>
      </div>
      <div class="chart-box">${renderWeekdayChartSVG(state.history, friendState.history)}</div>
      <div class="chart-legend-row">
        <span class="chart-legend-item"><span class="dot gym"></span>${escapeHTML(cmp.me.name)}</span>
        <span class="chart-legend-item"><span class="dot casa"></span>${escapeHTML(cmp.friend.name)}</span>
      </div>
    </div>

    <div class="section-heading mt-10" style="margin-bottom:8px;">
      <h2>Duelo de PRs (1RM Epley)</h2>
      <span class="heading-sub">Azul: vos · Verde: amigo</span>
    </div>
    ${duelsHTML}

    <div class="section-heading mt-10" style="margin-bottom:8px;">
      <h2>Series efectivas por músculo</h2>
    </div>
    ${topMusclesHTML}
    ${sectionsHTML}

    <div style="margin-top:12px; text-align:right;">
      <button type="button" class="mini-action-btn danger-btn" id="removeCurrentFriendBtn">Quitar amigo</button>
    </div>
  `;

  document.getElementById('removeCurrentFriendBtn')?.addEventListener('click', () => {
    removeFriendBidirectional(targetFriend.id);
  });
}

/* ============================================================================
   10. EXERCISE PICKER MODAL (300 EJERCICIOS CON BÚSQUEDA + FILTROS)
   ============================================================================ */
const pickerState = {
  dayId: null,
  slotId: null,
  selectedLibId: null,
  scope: 'today',
  muscleFilter: 'all',
  locationFilter: 'all',
  modalityFilter: 'all',
  query: ''
};

function openExercisePicker(dayId, slotId = null, forceScope = null) {
  const rut = getActiveRoutine();
  if (!rut) return;
  const day = rut.days.find(d => d.id === dayId);
  if (!day) return;

  pickerState.dayId = dayId;
  pickerState.slotId = slotId;
  pickerState.muscleFilter = 'all';
  pickerState.locationFilter = 'all';
  pickerState.modalityFilter = 'all';
  pickerState.query = '';
  pickerState.scope = forceScope || (slotId ? 'today' : 'fixed');

  const isNew = !slotId;
  document.getElementById('pickerTitle').textContent = isNew ? 'Agregar ejercicio al día' : 'Editar ejercicio';
  document.getElementById('pickerScopeRow').style.display = (isNew || forceScope === 'fixed') ? 'none' : 'grid';
  document.getElementById('pickerDeleteBtn').style.display = isNew ? 'none' : 'inline-flex';
  document.getElementById('pickerSearchInput').value = '';
  document.getElementById('pickerLocationFilter').value = 'all';
  document.getElementById('pickerModalityFilter').value = 'all';

  if (slotId) {
    const slot = day.slots.find(s => s.slotId === slotId);
    pickerState.selectedLibId = slot.todayLibId || slot.libId;
    const sets = ensureActiveSets(rut.id, day.id, slotId, slot.setsCount);
    document.getElementById('pickerSetsInput').value = sets.length || slot.setsCount;
    document.getElementById('pickerTargetInput').value = slot.target;
    document.getElementById('pickerRestInput').value = slot.restSec;
    document.getElementById('pickerCustomNameInput').value = slot.customName || '';
  } else {
    pickerState.selectedLibId = EXERCISES[0].id;
    document.getElementById('pickerSetsInput').value = 3;
    document.getElementById('pickerTargetInput').value = '10-12 reps';
    document.getElementById('pickerRestInput').value = 90;
    document.getElementById('pickerCustomNameInput').value = '';
  }

  document.querySelectorAll('#pickerScopeRow .scope-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.scope === pickerState.scope);
  });

  renderPickerChips();
  renderPickerList();
  document.getElementById('pickerBackdrop').hidden = false;
}

function closeExercisePicker() {
  document.getElementById('pickerBackdrop').hidden = true;
}

function renderPickerChips() {
  const wrap = document.getElementById('pickerMuscleChips');
  const chips = [{ id: 'all', label: 'Todos' }, ...MUSCLE_GROUPS];
  wrap.innerHTML = chips.map(m => `
    <button type="button" class="filter-chip ${pickerState.muscleFilter === m.id ? 'active' : ''}" data-pmuscle="${m.id}">${m.label}</button>
  `).join('');

  wrap.querySelectorAll('.filter-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      pickerState.muscleFilter = btn.dataset.pmuscle;
      renderPickerChips();
      renderPickerList();
    });
  });
}

function renderPickerList() {
  const q = normalizeStr(pickerState.query);
  const filtered = EXERCISES.filter(ex => {
    if (pickerState.muscleFilter !== 'all' && ex.primary !== pickerState.muscleFilter) return false;
    if (pickerState.locationFilter === 'gym' && ex.location === 'casa') return false;
    if (pickerState.locationFilter === 'casa' && ex.location === 'gym') return false;
    if (pickerState.modalityFilter !== 'all' && ex.modality !== pickerState.modalityFilter) return false;
    if (!q) return true;
    const regTxt = ex.region ? (SUB_REGION_LABELS[ex.region] || '') : '';
    const hay = normalizeStr(`${ex.name} ${MUSCLE_LABELS[ex.primary]} ${regTxt} ${formatEquipmentList(ex.equipment)} ${ex.cue} ${MODALITY_META[ex.modality]?.label || ''}`);
    return hay.includes(q);
  });

  document.getElementById('pickerCountLine').textContent = `${filtered.length} de ${EXERCISES.length} ejercicios`;
  const listEl = document.getElementById('pickerLibraryList');
  if (filtered.length === 0) {
    const rawQ = pickerState.query.trim();
    listEl.innerHTML = `
      <div style="padding:14px; text-align:center; font-size:12.5px; color:var(--text-secondary);">
        <div>No está en el catálogo.</div>
        ${rawQ ? `<button type="button" class="btn-solid mt-8" id="useSearchAsCustomBtn">Usar "${escapeHTML(rawQ)}" como ejercicio personalizado</button>` : ''}
      </div>
    `;
    document.getElementById('useSearchAsCustomBtn')?.addEventListener('click', () => {
      document.getElementById('pickerCustomNameInput').value = rawQ.slice(0, 60);
      if (pickerState.muscleFilter !== 'all') {
        const base = EXERCISES.find(e => e.primary === pickerState.muscleFilter);
        if (base) pickerState.selectedLibId = base.id;
      }
      showToast('Nombre personalizado listo. Tocá Aplicar para guardarlo.');
    });
    return;
  }

  listEl.innerHTML = filtered.map(ex => {
    const sel = ex.id === pickerState.selectedLibId;
    const mod = MODALITY_META[ex.modality] || MODALITY_META.standard;
    const regionTag = ex.region ? ` · ${SUB_REGION_SHORT[ex.region]}` : '';
    return `
      <button type="button" class="lib-item ${sel ? 'selected' : ''}" data-libid="${ex.id}">
        <div class="lib-item-top">
          <span class="lib-item-name">${escapeHTML(ex.name)}</span>
          <span class="equip-tag">${escapeHTML(ex.location === 'ambos' ? 'Gym/Casa' : ex.location.toUpperCase())}</span>
        </div>
        <div class="lib-item-meta">
          <span>${escapeHTML(MUSCLE_LABELS[ex.primary])}${escapeHTML(regionTag)}</span>
          <span>· ${escapeHTML(formatEquipmentList(ex.equipment))}</span>
          ${ex.modality !== 'standard' ? `<span class="modality-badge mod-${ex.modality}">${escapeHTML(mod.short)}</span>` : ''}
        </div>
        <div class="lib-item-desc">${escapeHTML(ex.cue)}</div>
      </button>
    `;
  }).join('');

  listEl.querySelectorAll('.lib-item').forEach(btn => {
    btn.addEventListener('click', () => {
      pickerState.selectedLibId = btn.dataset.libid;
      const chosen = EXERCISES_BY_ID[btn.dataset.libid];
      if (!pickerState.slotId && chosen) {
        document.getElementById('pickerSetsInput').value = chosen.defaultSets;
        document.getElementById('pickerTargetInput').value = chosen.defaultTarget;
        document.getElementById('pickerRestInput').value = chosen.defaultRest;
      }
      renderPickerList();
    });
  });
}

function applyPickerChanges() {
  const rut = getActiveRoutine();
  if (!rut) return;
  const day = rut.days.find(d => d.id === pickerState.dayId);
  if (!day) return;

  const { slotId, selectedLibId, scope } = pickerState;
  const ex = getExerciseById(selectedLibId);
  if (!ex) {
    showToast('Seleccioná un ejercicio de la lista');
    return;
  }

  const setsCount = Math.max(1, Math.min(12, parseInt(document.getElementById('pickerSetsInput').value, 10) || ex.defaultSets));
  const target = document.getElementById('pickerTargetInput').value.trim() || ex.defaultTarget;
  const restSec = Math.max(15, parseInt(document.getElementById('pickerRestInput').value, 10) || ex.defaultRest);
  const customName = (document.getElementById('pickerCustomNameInput')?.value || '').trim().slice(0, 60);

  if (slotId) {
    const slot = day.slots.find(s => s.slotId === slotId);
    if (!slot) return;
    if (scope === 'fixed') {
      slot.libId = ex.id;
      slot.todayLibId = null;
      slot.customName = customName;
    } else {
      slot.todayLibId = ex.id === slot.libId ? null : ex.id;
      if (customName !== (slot.customName || '')) {
        slot.customName = customName;
        slot.todayLibId = null;
      }
    }
    slot.setsCount = setsCount;
    slot.target = target;
    slot.restSec = restSec;
    slot.isoDefaultSec = extractIsoSeconds(target);

    const currSets = ensureActiveSets(rut.id, day.id, slotId, setsCount);
    while (currSets.length < setsCount) currSets.push({ weight: '', reps: '', done: false, isPR: false });
    if (currSets.length > setsCount) currSets.length = setsCount;
  } else {
    const newSlotId = `cust_${Date.now().toString(36)}`;
    day.slots.push({
      slotId: newSlotId,
      libId: ex.id,
      todayLibId: null,
      customName,
      setsCount,
      target,
      restSec,
      altIds: [],
      isoDefaultSec: extractIsoSeconds(target),
      locked: false
    });
    ensureActiveSets(rut.id, day.id, newSlotId, setsCount);
  }

  state.currentDayId = day.id;
  saveState();
  closeExercisePicker();
  renderAllActiveViews();
  showToast(slotId ? 'Ejercicio actualizado' : 'Ejercicio agregado al día');
  syncManager.autoSyncOnSave();
}

/* ============================================================================
   11. RENDER: AJUSTES Y NAVEGACIÓN
   ============================================================================ */
function renderSettingsView() {
  updateProfileHeaderUI();
  document.getElementById('toggleLightTheme').checked = document.body.dataset.theme === 'light';
  document.getElementById('toggleAutoRest').checked = !!state.settings.autoRest;
  document.getElementById('toggleSound').checked = !!state.settings.sound;
}

function switchView(viewName) {
  if (viewName === 'prs') {
    progressUI.subTab = 'prs';
    viewName = 'progress';
  }
  currentView = viewName;
  document.querySelectorAll('.view-section').forEach(v => v.classList.remove('active'));
  document.getElementById(`view-${viewName}`)?.classList.add('active');

  document.querySelectorAll('.nav-item').forEach(n => {
    const active = n.dataset.view === viewName;
    n.classList.toggle('active', active);
    if (active) n.setAttribute('aria-current', 'page');
    else n.removeAttribute('aria-current');
  });

  const isTrain = viewName === 'train';
  if (isTrain) {
    renderTrainView();
  } else {
    document.getElementById('dayTabs').style.display = 'none';
    document.getElementById('workoutMetrics').style.display = 'none';
    document.getElementById('progressTrack').style.display = 'none';

    const titles = {
      routines: 'Armador de Rutinas',
      progress: 'Progreso, PRs e Historial',
      friends: 'Amigos y Comparativa',
      settings: 'Ajustes'
    };
    const badges = {
      routines: 'RUTINAS',
      progress: 'STATS',
      friends: 'AMIGOS',
      settings: 'APP'
    };
    document.getElementById('sessionTitle').textContent = titles[viewName] || 'Rutina Híbrida';
    document.getElementById('envBadge').textContent = badges[viewName] || 'APP';
    if (viewName === 'routines') renderRoutinesView();
    if (viewName === 'progress') renderProgressView();
    if (viewName === 'friends') renderFriendsView();
    if (viewName === 'settings') renderSettingsView();
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function renderAllActiveViews() {
  if (currentView === 'train') renderTrainView();
  else if (currentView === 'routines') renderRoutinesView();
  else if (currentView === 'progress') renderProgressView();
  else if (currentView === 'friends') renderFriendsView();
  else if (currentView === 'settings') renderSettingsView();
}

/* ============================================================================
   12. MODALES, TOAST Y UTILIDADES
   ============================================================================ */
function openModal({ title, desc = '', bodyHTML = '', actions = [] }) {
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalDesc').textContent = desc;
  document.getElementById('modalBody').innerHTML = bodyHTML;
  const actWrap = document.getElementById('modalActions');
  actWrap.innerHTML = '';
  actions.forEach(a => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = a.cls || 'btn-outline';
    btn.textContent = a.label;
    btn.addEventListener('click', a.onClick);
    actWrap.appendChild(btn);
  });
  document.getElementById('modalBackdrop').hidden = false;
}

function closeModal() {
  document.getElementById('modalBackdrop').hidden = true;
}

let toastTimer = null;
function showToast(msg, isGold = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.toggle('gold', isGold);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function normalizeStr(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function escapeHTML(str) {
  return String(str ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}
function escapeAttr(str) { return escapeHTML(str); }

async function copyText(text, okMsg = 'Copiado al portapapeles') {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      showToast(okMsg);
      return;
    }
  } catch {
    // Fallback textarea
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    showToast(okMsg);
  } catch {
    showToast('No se pudo copiar automáticamente');
  }
  document.body.removeChild(ta);
}

/* ============================================================================
   13. EVENT LISTENERS GLOBALES E INICIALIZACIÓN
   ============================================================================ */
function bindEvents() {
  document.getElementById('headerThemeBtn').addEventListener('click', toggleTheme);
  document.getElementById('toggleLightTheme').addEventListener('change', e => {
    applyTheme(e.target.checked ? 'light' : 'dark');
  });
  document.getElementById('profilePillBtn').addEventListener('click', () => openProfileModal({ required: !activeProfileId }));
  document.getElementById('settingsSwitchProfileBtn').addEventListener('click', () => openProfileModal({ required: false }));
  document.getElementById('settingsLogoutBtn').addEventListener('click', logoutProfile);
  document.getElementById('profileModalCloseBtn').addEventListener('click', () => closeProfileModal(false));
  document.getElementById('profileCreateForm').addEventListener('submit', e => {
    e.preventDefault();
    createOrLoginProfile(document.getElementById('profileNameInput').value);
  });

  document.getElementById('sessionTimerBtn').addEventListener('click', toggleSessionTimer);
  document.getElementById('finishWorkoutBtn').addEventListener('click', finishWorkout);
  document.getElementById('addExerciseToDayBtn').addEventListener('click', () => {
    const day = getCurrentDay();
    if (day) openExercisePicker(day.id, null);
  });

  // Bottom Nav
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  // Floating Rest Timer
  document.getElementById('restMinusBtn').addEventListener('click', () => {
    restRemaining = Math.max(0, restRemaining - 15);
    document.getElementById('restTimeDisplay').textContent = formatMMSS(restRemaining);
  });
  document.getElementById('restPlusBtn').addEventListener('click', () => {
    restRemaining += 15;
    document.getElementById('restTimeDisplay').textContent = formatMMSS(restRemaining);
  });
  document.getElementById('restToggleBtn').addEventListener('click', () => {
    restRunning = !restRunning;
    document.getElementById('restToggleBtn').textContent = restRunning ? 'Pausa' : 'Seguir';
  });
  document.getElementById('restCloseBtn').addEventListener('click', stopRestTimer);

  // Routines: blank week, randomizer, hybrid preset, inline name, add day
  document.getElementById('openBlankRoutineBtn').addEventListener('click', openBlankRoutineModal);
  document.getElementById('openNewRoutineBtn').addEventListener('click', openNewRoutineModal);
  document.getElementById('loadHybridPresetBtn').addEventListener('click', loadHybridPresetRoutine);

  document.getElementById('activeRoutineNameInput').addEventListener('change', e => {
    const rut = getActiveRoutine();
    if (!rut) return;
    rut.name = e.target.value.trim() || rut.name;
    saveState();
    renderRoutinesView();
    syncManager.autoSyncOnSave();
  });

  document.getElementById('builderAddDayBtn').addEventListener('click', () => {
    const rut = getActiveRoutine();
    if (!rut || rut.days.length >= 7) return;
    const nextDay = createBlankDay(rut.days.length);
    rut.days.push(nextDay);
    if (!state.activeSetsByRoutine[rut.id]) state.activeSetsByRoutine[rut.id] = {};
    state.activeSetsByRoutine[rut.id][nextDay.id] = {};
    builderDayId = nextDay.id;
    saveState();
    renderRoutinesView();
    showToast(`Día ${nextDay.shortDay} agregado`);
    syncManager.autoSyncOnSave();
  });

  // Blank Routine Modal
  document.getElementById('blankRoutineCloseBtn').addEventListener('click', closeBlankRoutineModal);
  document.getElementById('blankRoutineCancelBtn').addEventListener('click', closeBlankRoutineModal);
  document.getElementById('blankRoutineCreateBtn').addEventListener('click', () => {
    if (!blankRoutineDraft) return;
    const name = document.getElementById('blankRoutineNameInput').value.trim() || 'Mi Semana Personalizada';
    const days = blankRoutineDraft.selectedIndices.map(idx => blankRoutineDraft.dayMeta[idx]);
    const created = createBlankRoutine({ name, days });
    state.routines.push(created);
    state.activeRoutineId = created.id;
    state.currentDayId = created.days[0].id;
    builderDayId = created.days[0].id;
    state.activeSetsByRoutine[created.id] = buildActiveSetsForRoutine(created);
    saveState();
    closeBlankRoutineModal();
    switchView('routines');
    showToast(`Semana "${created.name}" creada. Agregá tus ejercicios.`);
    syncManager.autoSyncOnSave();
  });

  // Randomized Routine Modal
  document.getElementById('newRoutineCloseBtn').addEventListener('click', closeNewRoutineModal);
  document.getElementById('newRoutineCancelBtn').addEventListener('click', closeNewRoutineModal);
  document.getElementById('newRoutineCreateBtn').addEventListener('click', () => {
    if (!newRoutineDraft) return;
    newRoutineDraft.name = document.getElementById('newRoutineNameInput').value.trim() || 'Rutina Aleatoria';
    const created = generateFullRoutine(newRoutineDraft, state.rotationHistory);
    state.routines.push(created);
    state.activeRoutineId = created.id;
    state.currentDayId = created.days[0].id;
    builderDayId = created.days[0].id;
    state.activeSetsByRoutine[created.id] = buildActiveSetsForRoutine(created);
    recordRotationIds(created.days.flatMap(d => d.slots.map(s => s.libId)));
    saveState();
    closeNewRoutineModal();
    renderAllActiveViews();
    showToast(`Rutina "${created.name}" generada y activada`);
    syncManager.autoSyncOnSave();
  });

  // Progress controls
  document.querySelectorAll('[data-progress-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      progressUI.subTab = btn.dataset.progressTab;
      renderProgressView();
    });
  });

  document.querySelectorAll('#analyticsRangeRow .filter-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      progressUI.range = btn.dataset.range;
      renderProgressView();
    });
  });

  document.querySelectorAll('[data-hm-metric]').forEach(btn => {
    btn.addEventListener('click', () => {
      progressUI.heatmapMetric = btn.dataset.hmMetric;
      document.querySelectorAll('[data-hm-metric]').forEach(b => b.classList.toggle('active', b === btn));
      renderProgressView();
    });
  });

  document.querySelectorAll('[data-vol-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      progressUI.volumeMode = btn.dataset.volMode;
      document.querySelectorAll('[data-vol-mode]').forEach(b => b.classList.toggle('active', b === btn));
      renderProgressView();
    });
  });

  document.getElementById('strengthExerciseSelect').addEventListener('change', e => {
    progressUI.selectedExerciseId = e.target.value;
    renderProgressView();
  });

  document.getElementById('addWeightBtn').addEventListener('click', () => {
    const inp = document.getElementById('newWeightInput');
    const noteInp = document.getElementById('newWeightNote');
    const val = parseFloat(inp.value.replace(',', '.'));
    if (Number.isNaN(val) || val < 30 || val > 250) {
      showToast('Ingresá un peso válido (ej: 86.4)');
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    const note = noteInp.value.trim();
    const existing = state.weights.find(w => w.date === today);
    if (existing) {
      existing.kg = val;
      existing.note = note;
    } else {
      state.weights.push({ date: today, kg: val, note });
    }
    saveState();
    inp.value = '';
    noteInp.value = '';
    renderWeightSection();
    showToast('Peso corporal registrado');
    syncManager.autoSyncOnSave();
  });

  document.getElementById('prSearchInput').addEventListener('input', e => {
    prSearchQuery = e.target.value;
    renderPRsPane();
  });

  // Friends actions
  document.getElementById('shareFriendLinkBtn').addEventListener('click', async () => {
    const prof = getActiveProfile();
    if (!prof) return;
    const link = getMyFriendInviteUrl();
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Sumate como amigo en Rutina Tracker',
          text: `Entrá a este link para agregarte como amigo de ${prof.name} y comparar PRs y días de gym:`,
          url: link
        });
        return;
      } catch {
        // Fallback a copiar
      }
    }
    copyText(link, 'Link de amigo copiado. Enviaselo por WhatsApp.');
  });

  document.getElementById('copyFriendLinkBtn').addEventListener('click', () => {
    if (!activeProfileId) return;
    copyText(getMyFriendInviteUrl(), 'Link de amigo copiado');
  });

  document.getElementById('addFriendForm').addEventListener('submit', e => {
    e.preventDefault();
    const inp = document.getElementById('addFriendInput');
    const raw = inp.value.trim();
    const targetId = normalizeProfileId(raw);
    if (!targetId) {
      showToast('Escribí el nombre de usuario de tu amigo');
      return;
    }
    if (targetId === activeProfileId) {
      showToast('No podés agregarte a vos mismo');
      return;
    }
    const exists = profiles.find(p => p.id === targetId);
    if (!exists) {
      showToast('Ese usuario todavía no sincronizó en la planilla. Compartile tu link de amigo.');
      return;
    }
    connectFriendsBidirectional(activeProfileId, targetId);
    friendsUI.selectedFriendId = targetId;
    inp.value = '';
    renderFriendsView();
  });

  document.querySelectorAll('[data-friends-range]').forEach(btn => {
    btn.addEventListener('click', () => {
      friendsUI.range = btn.dataset.friendsRange;
      document.querySelectorAll('[data-friends-range]').forEach(b => b.classList.toggle('active', b === btn));
      renderFriendsView();
    });
  });

  // Exercise Picker Modal
  document.getElementById('pickerCloseBtn').addEventListener('click', closeExercisePicker);
  document.getElementById('pickerCancelBtn').addEventListener('click', closeExercisePicker);
  document.getElementById('pickerConfirmBtn').addEventListener('click', applyPickerChanges);
  document.getElementById('pickerSearchInput').addEventListener('input', e => {
    pickerState.query = e.target.value;
    renderPickerList();
  });
  document.getElementById('pickerLocationFilter').addEventListener('change', e => {
    pickerState.locationFilter = e.target.value;
    renderPickerList();
  });
  document.getElementById('pickerModalityFilter').addEventListener('change', e => {
    pickerState.modalityFilter = e.target.value;
    renderPickerList();
  });
  document.querySelectorAll('#pickerScopeRow .scope-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      pickerState.scope = btn.dataset.scope;
      document.querySelectorAll('#pickerScopeRow .scope-btn').forEach(b => b.classList.toggle('active', b === btn));
    });
  });
  document.getElementById('pickerDeleteBtn').addEventListener('click', () => {
    const rut = getActiveRoutine();
    const day = rut?.days.find(d => d.id === pickerState.dayId);
    if (!day || !pickerState.slotId) return;
    day.slots = day.slots.filter(s => s.slotId !== pickerState.slotId);
    if (state.activeSetsByRoutine[rut.id]?.[day.id]) {
      delete state.activeSetsByRoutine[rut.id][day.id][pickerState.slotId];
    }
    saveState();
    closeExercisePicker();
    renderAllActiveViews();
    showToast('Ejercicio eliminado del día');
    syncManager.autoSyncOnSave();
  });

  // Preferences
  document.getElementById('toggleAutoRest').addEventListener('change', e => {
    state.settings.autoRest = e.target.checked;
    saveState();
    syncManager.schedulePush(1200);
  });
  document.getElementById('toggleSound').addEventListener('change', e => {
    state.settings.sound = e.target.checked;
    saveState();
    syncManager.schedulePush(1200);
  });

  // JSON Backup
  document.getElementById('exportFileBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rutina_hibrida_${activeProfileId || 'perfil'}_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Backup JSON descargado');
  });

  document.getElementById('copyJsonBtn').addEventListener('click', () => {
    copyText(JSON.stringify(state), 'JSON copiado al portapapeles');
  });

  document.getElementById('importFileInput').addEventListener('change', e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      try {
        const parsed = JSON.parse(ev.target.result);
        state = mergeStateSafely(parsed);
        saveState();
        renderAllActiveViews();
        showToast('Datos restaurados desde archivo');
        syncManager.autoSyncOnSave();
      } catch {
        showToast('Archivo JSON inválido');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  document.getElementById('openPasteImportBtn').addEventListener('click', () => {
    openModal({
      title: 'Importar JSON',
      desc: 'Pegá acá tu respaldo en formato JSON.',
      bodyHTML: `<textarea id="pasteJsonArea" class="text-input" style="height:120px; padding:10px; font-size:12px;"></textarea>`,
      actions: [
        { label: 'Cancelar', cls: 'btn-outline', onClick: closeModal },
        {
          label: 'Importar',
          cls: 'btn-solid',
          onClick: () => {
            try {
              const parsed = JSON.parse(document.getElementById('pasteJsonArea').value.trim());
              state = mergeStateSafely(parsed);
              saveState();
              renderAllActiveViews();
              closeModal();
              showToast('Datos restaurados');
              syncManager.autoSyncOnSave();
            } catch {
              showToast('JSON inválido');
            }
          }
        }
      ]
    });
  });

  document.getElementById('resetAllBtn').addEventListener('click', () => {
    openModal({
      title: 'Reiniciar datos de este perfil',
      desc: 'Se borrarán las rutinas, historial, PRs y peso corporal de este perfil.',
      actions: [
        { label: 'Cancelar', cls: 'btn-outline', onClick: closeModal },
        {
          label: 'Sí, reiniciar',
          cls: 'btn-danger',
          onClick: () => {
            state = buildInitialState();
            saveState();
            resetSessionTimer();
            stopRestTimer();
            closeModal();
            switchView('train');
            showToast('Datos del perfil reiniciados');
            syncManager.autoSyncOnSave();
          }
        }
      ]
    });
  });

  // Backdrop click & Escape key (evitar cierre accidental al tocar adentro de .modal-box)
  ['modalBackdrop', 'pickerBackdrop', 'newRoutineBackdrop', 'blankRoutineBackdrop', 'profileBackdrop'].forEach(id => {
    const backdropEl = document.getElementById(id);
    backdropEl.querySelector('.modal-box')?.addEventListener('click', e => e.stopPropagation());
    backdropEl.addEventListener('click', e => {
      if (e.target === backdropEl) {
        if (id === 'modalBackdrop') closeModal();
        if (id === 'pickerBackdrop') closeExercisePicker();
        if (id === 'newRoutineBackdrop') closeNewRoutineModal();
        if (id === 'blankRoutineBackdrop') closeBlankRoutineModal();
        if (id === 'profileBackdrop') closeProfileModal(false);
      }
    });
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      closeModal();
      closeExercisePicker();
      closeNewRoutineModal();
      closeBlankRoutineModal();
      closeProfileModal(false);
    }
  });
}

function init() {
  applyTheme(safeGetItem(THEME_KEY) || 'dark');
  captureFriendInviteFromURL();
  bindEvents();
  updateProfileHeaderUI();
  renderTrainView();
  syncManager.initStatus();
  if (!activeProfileId) {
    openProfileModal({ required: true });
  } else {
    processPendingFriendInvite();
  }
  syncManager.autoSyncOnLoad();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
