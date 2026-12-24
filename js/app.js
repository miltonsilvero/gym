/**
 * Controlador principal de Rutina Híbrida Tracker v2.
 * Coordina estado global, navegación fija, vistas, timers, armador de rutinas,
 * analíticas con mapa de calor y sincronización automática con Google Sheets.
 */
import {
  EQUIPMENT_LABELS,
  EXERCISES,
  EXERCISES_BY_ID,
  MODALITY_META,
  MUSCLE_GROUPS,
  MUSCLE_LABELS,
  formatEquipmentList,
  getExerciseById,
  resolveExerciseId
} from '../data/exercises.js';
import { renderAnatomySVG } from './svg.js';
import {
  ACTIVE_PROFILE_KEY,
  GAS_SCRIPT_CODE,
  PROFILES_KEY,
  STORAGE_KEY,
  SyncManager,
  getSheetUrlSource,
  isValidSheetUrl,
  normalizeProfileId,
  profileStateKey,
  resolveSheetUrl,
  safeGetItem,
  safeRemoveItem,
  safeSetItem,
  saveOverrideSheetUrl
} from './sync.js';
import {
  DEFAULT_HOME_EQUIPMENT,
  DURATION_TO_COUNT,
  ROUTINE_STYLES,
  createDefaultHybridRoutine,
  extractIsoSeconds,
  generateDaySlots,
  generateFullRoutine,
  rotateDaySlots
} from './builder.js';
import {
  calcEpley1RM,
  computeAllPRs,
  computeConsistency,
  computeExerciseProgression,
  computeMuscleMetrics,
  computeWeeklyVolume,
  computeWeightSeries,
  getTrackedExercises,
  renderHeatmapPanelHTML,
  renderMuscleDistributionHTML,
  renderStrengthChartSVG,
  renderWeeklyVolumeChartSVG,
  renderWeightChartSVG
} from './analytics.js';

/* ============================================================================
   1. ESTADO GLOBAL Y MIGRACIÓN SEGURA (COMPATIBLE CON v1)
   ============================================================================ */
function buildActiveSetsForRoutine(routine) {
  const map = {};
  (routine.days || []).forEach(day => {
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
  const preset = createDefaultHybridRoutine();
  return {
    version: 3,
    activeRoutineId: preset.id,
    routines: [preset],
    currentDayId: preset.days[0].id,
    activeSetsByRoutine: {
      [preset.id]: buildActiveSetsForRoutine(preset)
    },
    rotationHistory: [], // últimos ejercicios usados para memoria de rotación
    lastPerformance: {},
    history: [],
    weights: [{ date: new Date().toISOString().slice(0, 10), kg: 87.0, note: 'Peso inicial' }],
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

  return {
    slotId: raw?.slotId || `slot_${Math.random().toString(36).slice(2, 8)}`,
    libId: resolvedId,
    todayLibId: resolvedToday && resolvedToday !== resolvedId ? resolvedToday : null,
    setsCount,
    target,
    restSec,
    altIds,
    isoDefaultSec: parseInt(raw?.isoDefaultSec, 10) || extractIsoSeconds(target),
    locked: !!raw?.locked
  };
}

function normalizeRoutine(rawRoutine) {
  const fallback = createDefaultHybridRoutine();
  if (!rawRoutine || !Array.isArray(rawRoutine.days) || rawRoutine.days.length === 0) {
    return fallback;
  }
  return {
    id: rawRoutine.id || `rut_${Math.random().toString(36).slice(2, 8)}`,
    name: rawRoutine.name || 'Rutina sin título',
    isPreset: !!rawRoutine.isPreset,
    createdAt: rawRoutine.createdAt || new Date().toISOString().slice(0, 10),
    days: rawRoutine.days.map((d, idx) => ({
      id: d.id || `d${idx + 1}`,
      shortDay: d.shortDay || `D${idx + 1}`,
      env: d.env === 'casa' ? 'casa' : 'gym',
      title: d.title || `Día ${idx + 1}`,
      muscles: Array.isArray(d.muscles) && d.muscles.length ? d.muscles : ['pecho', 'espalda'],
      durationMin: d.durationMin || 60,
      exerciseCount: d.exerciseCount || (Array.isArray(d.slots) ? d.slots.length : 8),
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
  if (Array.isArray(parsed.routines) && parsed.routines.length > 0) {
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
  } else {
    routines = base.routines;
  }

  const activeRoutineId = routines.some(r => r.id === parsed.activeRoutineId)
    ? parsed.activeRoutineId
    : routines[0].id;
  const activeRoutine = routines.find(r => r.id === activeRoutineId) || routines[0];
  const currentDayId = activeRoutine.days.some(d => d.id === parsed.currentDayId)
    ? parsed.currentDayId
    : activeRoutine.days[0].id;

  // Hidratar activeSetsByRoutine (soportando v1 activeSets y v2 activeSetsByRoutine)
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

  // Migrar keys de lastPerformance con IDs v1
  const lastPerformance = {};
  Object.entries(parsed.lastPerformance || {}).forEach(([k, val]) => {
    const resolved = resolveExerciseId(k) || k;
    lastPerformance[resolved] = val;
  });

  // Migrar historial (normalizando libId si venía de v1)
  const history = Array.isArray(parsed.history)
    ? parsed.history.map(sess => ({
        ...sess,
        exercises: (sess.exercises || []).map(ex => {
          const rid = resolveExerciseId(ex.libId) || ex.libId;
          const lib = rid ? EXERCISES_BY_ID[rid] : null;
          return {
            ...ex,
            libId: rid,
            name: ex.name || lib?.name || 'Ejercicio',
            primary: lib?.primary || ex.primary,
            muscle: lib ? MUSCLE_LABELS[lib.primary] : ex.muscle,
            isTimed: ex.isTimed ?? (lib?.modality === 'isometric')
          };
        })
      }))
    : [];

  return {
    version: 3,
    activeRoutineId,
    routines,
    currentDayId,
    activeSetsByRoutine,
    rotationHistory: Array.isArray(parsed.rotationHistory) ? parsed.rotationHistory.slice(-120) : [],
    lastPerformance,
    history,
    weights: Array.isArray(parsed.weights) && parsed.weights.length ? parsed.weights : base.weights,
    settings: { ...base.settings, ...(parsed.settings || {}) }
  };
}

/* ============================================================================
   1B. GESTIÓN DE PERFILES (SIN CONTRASEÑA, SOLO NOMBRE DE USUARIO)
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

// Estado UI de Progreso / Analíticas
const progressUI = {
  subTab: 'analytics', // 'analytics' | 'history'
  range: '30', // '7' | '30' | '90' | 'all'
  heatmapMetric: 'sets', // 'sets' | 'freq'
  selectedMuscle: null,
  volumeMode: 'kg', // 'kg' | 'sets'
  selectedExerciseId: null
};

// Estado UI de PRs
let prFilterMuscle = 'Todos';
let prSearchQuery = '';

function getActiveProfile() {
  return profiles.find(p => p.id === activeProfileId) || null;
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

  activeProfileId = prof.id;
  safeSetItem(ACTIVE_PROFILE_KEY, activeProfileId);
  state = loadProfileState(activeProfileId);

  updateProfileHeaderUI();
  closeProfileModal(true);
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

  // Si es el primer perfil en el dispositivo y existía estado previo sin perfil, migrarlo sin perder datos
  let initialState = buildInitialState();
  if (profiles.length === 0) {
    const legacyRaw = safeGetItem(STORAGE_KEY);
    if (legacyRaw) {
      try {
        initialState = mergeStateSafely(JSON.parse(legacyRaw));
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
  const input = document.getElementById('profileNameInput');

  backdrop.dataset.required = required ? '1' : '0';
  closeBtn.style.display = required ? 'none' : 'inline-flex';
  titleEl.textContent = required ? '¿Quién entrena hoy?' : 'Cambiar o crear perfil';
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
        <button type="button" class="mini-action-btn danger-btn" data-del-profile="${escapeAttr(p.id)}" aria-label="Eliminar perfil ${escapeAttr(p.name)}">✕</button>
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

function buildSyncEnvelope() {
  const profilesMap = {};
  profiles.forEach(p => {
    const pState = p.id === activeProfileId ? state : loadProfileState(p.id);
    profilesMap[p.id] = {
      id: p.id,
      name: p.name,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt || p.createdAt,
      state: pState
    };
  });

  return {
    ...state,
    _multiProfile: {
      version: 1,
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

function mergeRemoteEnvelope(remoteState) {
  if (!remoteState || typeof remoteState !== 'object') return;

  if (remoteState._multiProfile && remoteState._multiProfile.profiles) {
    const remoteProfiles = remoteState._multiProfile.profiles;
    let activeUpdated = false;

    Object.values(remoteProfiles).forEach(rp => {
      if (!rp || !rp.id || !rp.name) return;
      const localIdx = profiles.findIndex(p => p.id === rp.id);
      const mergedProfileState = mergeStateSafely(rp.state);

      if (localIdx === -1) {
        profiles.push({
          id: rp.id,
          name: rp.name,
          createdAt: rp.createdAt || new Date().toISOString(),
          updatedAt: rp.updatedAt || new Date().toISOString()
        });
        saveProfileState(rp.id, mergedProfileState);
      } else {
        const localUpdated = profiles[localIdx].updatedAt || '';
        const remoteUpdated = rp.updatedAt || '';
        if (!localUpdated || remoteUpdated >= localUpdated) {
          profiles[localIdx].name = rp.name;
          profiles[localIdx].updatedAt = remoteUpdated || localUpdated;
          saveProfileState(rp.id, mergedProfileState);
          if (rp.id === activeProfileId) {
            state = mergedProfileState;
            activeUpdated = true;
          }
        }
      }
    });

    saveProfilesRegistry(profiles);
    updateProfileHeaderUI();
    if (!document.getElementById('profileBackdrop').hidden) {
      renderProfileModalList();
    }
    if (activeUpdated) {
      renderAllActiveViews();
    }
    return;
  }

  // Compatibilidad con respaldo remoto v1 (sin _multiProfile)
  if (activeProfileId) {
    state = mergeStateSafely(remoteState);
    saveState();
    renderAllActiveViews();
  } else if (profiles.length === 0) {
    // Guardar temporalmente para migrarlo automáticamente al primer perfil que cree el usuario
    safeSetItem(STORAGE_KEY, JSON.stringify(mergeStateSafely(remoteState)));
  }
}

function getActiveRoutine() {
  return state.routines.find(r => r.id === state.activeRoutineId) || state.routines[0];
}

function getCurrentDay() {
  const rut = getActiveRoutine();
  return rut.days.find(d => d.id === state.currentDayId) || rut.days[0];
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

/* ============================================================================
   2. SYNC MANAGER (ZERO-CONFIG + OFFLINE QUEUE)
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

function updateSyncUI({ status, label, source, pending }) {
  const pill = document.getElementById('syncStatusPill');
  const textEl = document.getElementById('syncLabel');
  const badge = document.getElementById('sheetsBadgeText');
  const sourceEl = document.getElementById('sheetsSourceInfo');
  if (!pill || !textEl) return;

  pill.classList.remove('synced', 'syncing', 'offline');
  if (status === 'synced') pill.classList.add('synced');
  else if (status === 'syncing') pill.classList.add('syncing');
  else if (status === 'offline') pill.classList.add('offline');
  textEl.textContent = label || 'Solo local';

  if (badge) {
    badge.textContent = label || (source === 'none' ? 'Sin configurar' : 'Conectado');
    badge.style.color = status === 'synced'
      ? '#6EE7B7'
      : (status === 'syncing' ? '#FCD34D' : 'var(--text-secondary)');
  }

  if (sourceEl) {
    if (source === 'config') {
      sourceEl.innerHTML = 'Conectado automáticamente con la URL fija de <code>js/config.js</code>. ' + (pending ? 'Hay cambios pendientes de sincronizar.' : 'Auto-sincronización activa.');
    } else if (source === 'override') {
      sourceEl.innerHTML = 'Usando una URL personalizada guardada en este navegador (sobreescribe <code>js/config.js</code>).';
    } else {
      sourceEl.innerHTML = 'Pegá tu URL <code>/exec</code> en <code>js/config.js</code> para sincronización permanente en GitHub Pages, o ingresala acá para probarla.';
    }
  }
}

/* ============================================================================
   3. AUDIO, HAPTICS Y CRONÓMETROS (SESIÓN, DESCANSO, ISOMÉTRICOS)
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
    // Audio bloqueado en entorno sin gesto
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

// Floating rest timer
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

// Isometric timers per slot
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
   4. LIVE PR CHECK & RENDER: ENTRENAR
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

function renderTrainView() {
  const rut = getActiveRoutine();
  const day = getCurrentDay();
  document.body.dataset.env = day.env;
  document.getElementById('envBadge').textContent = day.env === 'casa' ? 'CASA' : 'GYM';
  document.getElementById('sessionTitle').textContent = day.title;

  const lockedCount = day.slots.filter(s => s.locked).length;
  document.getElementById('daySummaryBanner').innerHTML = `
    <div class="day-summary-info">
      <strong>${escapeHTML(rut.name)}</strong>
      <span>${escapeHTML(day.shortDay)} · ${day.slots.length} ejercicios${lockedCount ? ` · ${lockedCount} anclados` : ''}</span>
    </div>
    <button type="button" class="mini-action-btn accent-btn" id="quickRotateDayBtn">Rotar</button>
  `;

  document.getElementById('quickRotateDayBtn')?.addEventListener('click', () => {
    rotateCurrentRoutineDay(day.id);
  });

  const listEl = document.getElementById('exerciseList');
  if (day.slots.length === 0) {
    listEl.innerHTML = `<div class="panel-card" style="text-align:center; color:var(--text-secondary);">Este día todavía no tiene ejercicios. Agregá uno o generá el día desde Rutinas.</div>`;
    updateProgressBar();
    return;
  }

  listEl.innerHTML = day.slots.map(slot => {
    const effLibId = slot.todayLibId || slot.libId;
    const ex = getExerciseById(effLibId) || EXERCISES[0];
    const sets = ensureActiveSets(rut.id, day.id, slot.slotId, slot.setsCount);
    const allDone = sets.length > 0 && sets.every(s => s.done);
    const isGuideOpen = openGuides.has(slot.slotId);
    const isTempChanged = !!slot.todayLibId && slot.todayLibId !== slot.libId;
    const prevSets = state.lastPerformance[effLibId] || [];
    const isTimed = ex.modality === 'isometric';
    const modMeta = MODALITY_META[ex.modality] || MODALITY_META.standard;
    const isoSec = slot.isoDefaultSec || extractIsoSeconds(slot.target) || 45;
    const isoState = isoTimers[slot.slotId] || { remaining: isoSec, target: isoSec, running: false };

    const primaryName = MUSCLE_LABELS[ex.primary] || ex.primary;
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
            ${s.done && s.isPR ? `<span class="live-pr-badge">NUEVO PR</span>` : ''}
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
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>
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
              <span class="muscle-tag">${escapeHTML(primaryName)}</span>
              <span class="equip-tag">${escapeHTML(formatEquipmentList(ex.equipment))}</span>
              ${ex.modality !== 'standard' ? `<span class="modality-badge mod-${ex.modality}">${escapeHTML(modMeta.short)}</span>` : ''}
              ${isTempChanged ? `<span class="alt-active-badge">Solo hoy</span>` : ''}
            </div>
            <h3 class="exercise-name">${escapeHTML(ex.name)}</h3>
            <div class="exercise-target tabular">
              ${sets.length} series x ${escapeHTML(slot.target)} · Descanso ${formatMMSS(slot.restSec)}
            </div>
          </div>
          <div class="card-header-actions">
            <button type="button" class="lock-btn ${slot.locked ? 'locked' : ''}" data-lock-slot="${slot.slotId}"
              aria-label="${slot.locked ? 'Desanclar ejercicio' : 'Anclar ejercicio para que no rote'}"
              aria-pressed="${!!slot.locked}" title="${slot.locked ? 'Anclado (no rota)' : 'Anclar ejercicio'}">
              ${slot.locked ? '🔒' : '🔓'}
            </button>
            <button type="button" class="edit-pill-btn open-picker-btn" data-slot="${slot.slotId}">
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
          <svg class="chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
        </button>

        <div class="guide-panel ${isGuideOpen ? 'open' : ''}">
          <div class="anatomy-card">
            ${renderAnatomySVG(ex.primary, ex.secondary, slot.slotId)}
            <div class="anatomy-legend">
              <span class="legend-item"><span class="legend-dot primary"></span><span><strong>Principal:</strong> ${escapeHTML(primaryName)}</span></span>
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
              <button type="button" class="iso-btn secondary" data-iso-reset="${slot.slotId}" data-iso-sec="${isoSec}" aria-label="Reiniciar cronómetro">↺</button>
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
            <button type="button" class="mini-action-btn add-set-btn" data-slot="${slot.slotId}">+ Serie</button>
            ${sets.length > 1 ? `<button type="button" class="mini-action-btn remove-set-btn" data-slot="${slot.slotId}">- Quitar serie</button>` : ''}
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
    });
  });

  listEl.querySelectorAll('.reps-input').forEach(inp => {
    inp.addEventListener('input', () => {
      const sets = ensureActiveSets(routineId, day.id, inp.dataset.slot);
      sets[parseInt(inp.dataset.idx, 10)].reps = inp.value;
      saveState();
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

      setObj.done = !setObj.done;
      if (setObj.done) {
        startSessionTimer();
        const hitPR = ex.modality !== 'isometric' && checkLivePR(effLibId, setObj.weight, setObj.reps);
        setObj.isPR = hitPR;
        if (hitPR) {
          playBeep(880, 0.14, 3);
          showToast(`Nuevo PR en ${ex.name}`, true);
        }
        if (state.settings.autoRest) {
          startRestTimer(slot.restSec, ex.name);
        }
      } else {
        setObj.isPR = false;
      }
      saveState();
      renderTrainView();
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
  let completedSets = 0;
  let totalVolume = 0;
  const recordedExercises = [];
  const usedIds = [];

  day.slots.forEach(slot => {
    const effLibId = slot.todayLibId || slot.libId;
    const ex = getExerciseById(effLibId) || EXERCISES[0];
    const sets = ensureActiveSets(rut.id, day.id, slot.slotId, slot.setsCount);
    const doneSets = sets.filter(s => s.done);
    if (doneSets.length > 0) {
      completedSets += doneSets.length;
      usedIds.push(effLibId);
      state.lastPerformance[effLibId] = sets.map(s => ({ weight: s.weight, reps: s.reps }));

      const isTimed = ex.modality === 'isometric';
      const setsSummary = doneSets.map(s => {
        const w = parseFloat(String(s.weight).replace(',', '.')) || 0;
        const r = parseFloat(String(s.reps).replace(',', '.')) || 0;
        if (!isTimed) totalVolume += w * r;
        return { weight: w, reps: r, rawWeight: s.weight, rawReps: s.reps };
      });

      recordedExercises.push({
        libId: effLibId,
        name: ex.name,
        primary: ex.primary,
        muscle: MUSCLE_LABELS[ex.primary] || ex.primary,
        modality: ex.modality,
        isTimed,
        sets: setsSummary
      });
    }
  });

  if (completedSets === 0) {
    showToast('Marcá al menos una serie (✓) para guardar la sesión');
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
   5. RENDER: RUTINAS Y ROTACIÓN INTELIGENTE
   ============================================================================ */
function rotateCurrentRoutineDay(dayId, resetAll = false) {
  const rut = getActiveRoutine();
  const day = rut.days.find(d => d.id === dayId);
  if (!day) return;

  const baseSlots = resetAll ? [] : day.slots;
  const { slots, newlySelected } = rotateDaySlots(baseSlots, day, state.rotationHistory);
  day.slots = slots;

  // Reconstruir sets activos preservando los de ejercicios anclados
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
  showToast(resetAll ? 'Día regenerado con orden fisiológico' : 'Ejercicios rotados (anclados preservados)');
  syncManager.autoSyncOnSave();
}

function renderRoutinesView() {
  const activeRut = getActiveRoutine();
  if (!builderDayId || !activeRut.days.some(d => d.id === builderDayId)) {
    builderDayId = activeRut.days[0]?.id;
  }

  // Lista de rutinas guardadas
  const listWrap = document.getElementById('routinesList');
  listWrap.innerHTML = state.routines.map(r => {
    const isActive = r.id === activeRut.id;
    const gymCount = r.days.filter(d => d.env === 'gym').length;
    const casaCount = r.days.filter(d => d.env === 'casa').length;
    return `
      <div class="routine-list-item ${isActive ? 'active' : ''}">
        <div class="routine-item-info">
          <div class="routine-item-name">${escapeHTML(r.name)}</div>
          <div class="routine-item-meta">${r.days.length} días · ${gymCount} Gym / ${casaCount} Casa${r.isPreset ? ' · Preset inicial' : ''}</div>
        </div>
        <div class="routine-item-actions">
          ${isActive
            ? `<span class="env-badge">ACTIVA</span>`
            : `<button type="button" class="mini-action-btn accent-btn" data-activate-rut="${r.id}">Usar</button>`}
          ${!r.isPreset
            ? `<button type="button" class="mini-action-btn danger-btn" data-delete-rut="${r.id}" aria-label="Eliminar rutina">✕</button>`
            : ''}
        </div>
      </div>
    `;
  }).join('');

  listWrap.querySelectorAll('[data-activate-rut]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = state.routines.find(r => r.id === btn.dataset.activateRut);
      if (!target) return;
      state.activeRoutineId = target.id;
      state.currentDayId = target.days[0].id;
      builderDayId = target.days[0].id;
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
      if (!target || target.isPreset) return;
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
                state.activeRoutineId = state.routines[0].id;
                state.currentDayId = state.routines[0].days[0].id;
              }
              builderDayId = getActiveRoutine().days[0].id;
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

  // Editor de días de la rutina activa
  document.getElementById('routineEditorTitle').textContent = `Editar: ${activeRut.name}`;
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
    <div class="builder-block">
      <label for="builderDayTitleInput" class="input-label">Nombre del día</label>
      <input type="text" id="builderDayTitleInput" class="text-input" value="${escapeAttr(day.title)}" />
    </div>

    <div class="builder-block builder-grid-2">
      <div>
        <span class="input-label">Lugar</span>
        <div class="btn-row-2">
          <button type="button" class="scope-btn ${day.env === 'gym' ? 'active' : ''}" data-set-env="gym">Gimnasio</button>
          <button type="button" class="scope-btn ${day.env === 'casa' ? 'active' : ''}" data-set-env="casa">Casa</button>
        </div>
      </div>
      <div>
        <label for="builderDurationSelect" class="input-label">Duración / Ejercicios</label>
        <select id="builderDurationSelect" class="select-input compact-select">
          ${[30, 45, 60, 75].map(min => `
            <option value="${min}" ${(day.durationMin || 60) === min ? 'selected' : ''}>${min} min (${DURATION_TO_COUNT[min]} ej.)</option>
          `).join('')}
        </select>
      </div>
    </div>

    ${day.env === 'casa' ? `
      <div class="builder-block">
        <span class="input-label">Equipamiento disponible en casa</span>
        <div class="chips-wrap" id="builderHomeEqChips">
          ${homeEqKeys.map(eq => `
            <button type="button" class="filter-chip ${activeHomeEq.has(eq) ? 'active' : ''}" data-home-eq="${eq}">${EQUIPMENT_LABELS[eq]}</button>
          `).join('')}
        </div>
      </div>
    ` : ''}

    <div class="builder-block">
      <span class="input-label">Grupos musculares del día</span>
      <div class="chips-wrap" id="builderMuscleChips">
        ${MUSCLE_GROUPS.map(m => `
          <button type="button" class="filter-chip ${(day.muscles || []).includes(m.id) ? 'active' : ''}" data-bmuscle="${m.id}">${m.label}</button>
        `).join('')}
      </div>
    </div>

    <div class="builder-block">
      <span class="input-label">Estilo de programación</span>
      <div class="chips-wrap" id="builderStyleChips">
        ${ROUTINE_STYLES.map(st => `
          <button type="button" class="filter-chip ${(day.style || 'clasico') === st.id ? 'active' : ''}" data-bstyle="${st.id}">${st.label}</button>
        `).join('')}
      </div>
    </div>

    <div class="btn-row-2 builder-block">
      <button type="button" class="btn-solid" id="builderRotateBtn">Rotar ejercicios</button>
      <button type="button" class="btn-outline" id="builderRegenAllBtn">Regenerar todo</button>
    </div>

    <div class="builder-block" style="margin-bottom:0;">
      <div class="section-heading" style="margin-bottom:8px;">
        <h2>Ejercicios del día (${day.slots.length})</h2>
        <span class="heading-sub">🔒 Anclar básicos</span>
      </div>
      <div id="builderSlotsList">
        ${day.slots.map((slot, idx) => {
          const ex = getExerciseById(slot.libId) || EXERCISES[0];
          const mod = MODALITY_META[ex.modality] || MODALITY_META.standard;
          return `
            <div class="builder-slot-row ${slot.locked ? 'locked' : ''}">
              <div class="builder-slot-info">
                <div class="builder-slot-name">${idx + 1}. ${escapeHTML(ex.name)}</div>
                <div class="builder-slot-meta">
                  <span>${escapeHTML(MUSCLE_LABELS[ex.primary])}</span>
                  <span>· ${escapeHTML(ex.tier)}</span>
                  ${ex.modality !== 'standard' ? `<span class="modality-badge mod-${ex.modality}">${escapeHTML(mod.short)}</span>` : ''}
                </div>
              </div>
              <button type="button" class="lock-btn ${slot.locked ? 'locked' : ''}" data-block-slot="${slot.slotId}"
                aria-label="${slot.locked ? 'Desanclar' : 'Anclar'} ${escapeAttr(ex.name)}" aria-pressed="${!!slot.locked}">
                ${slot.locked ? '🔒' : '🔓'}
              </button>
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `;

  // Listeners del editor de día
  document.getElementById('builderDayTitleInput').addEventListener('change', e => {
    day.title = e.target.value.trim() || day.title;
    saveState();
    syncManager.autoSyncOnSave();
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
      saveState();
      renderRoutinesView();
    });
  });

  cfgWrap.querySelectorAll('[data-bmuscle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = btn.dataset.bmuscle;
      const set = new Set(day.muscles || []);
      if (set.has(m) && set.size > 1) set.delete(m);
      else set.add(m);
      day.muscles = [...set];
      saveState();
      renderRoutinesView();
    });
  });

  cfgWrap.querySelectorAll('[data-bstyle]').forEach(btn => {
    btn.addEventListener('click', () => {
      day.style = btn.dataset.bstyle;
      saveState();
      renderRoutinesView();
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
   6. MODAL CREAR NUEVA RUTINA A MEDIDA (1 A 7 DÍAS)
   ============================================================================ */
let newRoutineDraft = null;

function createDraftDay(idx) {
  const presets = [
    { shortDay: 'D1', title: 'Torso Empuje y Tracción', env: 'gym', muscles: ['pecho', 'espalda', 'hombros'], durationMin: 60, style: 'clasico' },
    { shortDay: 'D2', title: 'Piernas Completo', env: 'gym', muscles: ['cuadriceps', 'isquios', 'gluteos', 'gemelos'], durationMin: 60, style: 'clasico' },
    { shortDay: 'D3', title: 'Core y Brazos en Casa', env: 'casa', muscles: ['biceps', 'triceps', 'core'], durationMin: 45, style: 'variado' },
    { shortDay: 'D4', title: 'Torso Hipertrofia', env: 'gym', muscles: ['pecho', 'espalda', 'biceps', 'triceps'], durationMin: 60, style: 'variado' },
    { shortDay: 'D5', title: 'Posterior y Hombros', env: 'gym', muscles: ['isquios', 'gluteos', 'hombros', 'core'], durationMin: 60, style: 'clasico' },
    { shortDay: 'D6', title: 'Metabólico en Casa', env: 'casa', muscles: ['pecho', 'core', 'fullbody'], durationMin: 30, style: 'metabolico' },
    { shortDay: 'D7', title: 'Brazos y Antebrazos', env: 'casa', muscles: ['biceps', 'triceps', 'antebrazos', 'core'], durationMin: 45, style: 'variado' }
  ];
  const base = presets[idx % presets.length];
  return {
    id: `d${idx + 1}`,
    shortDay: `D${idx + 1}`,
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
    name: 'Mi Rutina Personalizada',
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
        <span>Día ${idx + 1}</span>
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
      newRoutineDraft.days[parseInt(idxStr, 10)].env = env;
      renderNewRoutineModalBody();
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
      renderNewRoutineModalBody();
    });
  });
}

/* ============================================================================
   7. RENDER: PROGRESO, ANALÍTICAS, HEATMAP, PESO E HISTORIAL
   ============================================================================ */
function renderProgressView() {
  document.getElementById('historyTabCount').textContent = String(state.history.length);

  const isAnalytics = progressUI.subTab === 'analytics';
  document.getElementById('progressAnalyticsPane').hidden = !isAnalytics;
  document.getElementById('progressHistoryPane').hidden = isAnalytics;

  document.querySelectorAll('[data-progress-tab]').forEach(btn => {
    const active = btn.dataset.progressTab === progressUI.subTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  if (!isAnalytics) {
    renderHistoryPane();
    return;
  }

  // Range chips state
  document.querySelectorAll('#analyticsRangeRow .filter-chip').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.range === progressUI.range);
  });

  // 1. Body Heatmap + Muscle Metrics
  const { stats, staleMuscles } = computeMuscleMetrics(state.history, progressUI.range);
  const hmWrap = document.getElementById('heatmapContainer');
  hmWrap.innerHTML = renderHeatmapPanelHTML({
    stats,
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

  // 2. Consistencia / Calendario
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

  // 3. Volumen semanal
  const weeks = computeWeeklyVolume(state.history, progressUI.range);
  document.getElementById('weeklyVolumeChart').innerHTML = renderWeeklyVolumeChartSVG(weeks, progressUI.volumeMode);

  // 4. Evolución de fuerza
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

  // 5. Tendencia de Peso Corporal
  renderWeightSection();

  // 6. Distribución por grupo muscular
  document.getElementById('muscleDistContainer').innerHTML = renderMuscleDistributionHTML(stats);
}

function renderWeightSection() {
  const { all, ranged } = computeWeightSeries(state.weights, progressUI.range);
  const first = all[0]?.kg ?? 87.0;
  const latest = all[all.length - 1]?.kg ?? 87.0;
  const avg7 = all[all.length - 1]?.movingAvg ?? latest;
  const diff = Math.round((latest - first) * 10) / 10;
  const diffSign = diff > 0 ? `+${diff}` : `${diff}`;
  const diffColor = diff < 0 ? '#6EE7B7' : (diff > 0 ? '#FCD34D' : 'var(--text-secondary)');

  document.getElementById('weightStats').innerHTML = `
    <div class="stat-tile">
      <div class="stat-tile-label">Actual</div>
      <div class="stat-tile-val tabular">${latest.toFixed(1)} kg</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Prom. 7d</div>
      <div class="stat-tile-val tabular" style="color:#6EE7B7;">${avg7.toFixed(1)} kg</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Cambio</div>
      <div class="stat-tile-val tabular" style="color:${diffColor};">${diffSign} kg</div>
    </div>
  `;

  document.getElementById('weightChartWrap').innerHTML = renderWeightChartSVG(ranged);

  const listEl = document.getElementById('weightList');
  listEl.innerHTML = [...all].reverse().map((item, revIdx) => {
    const origIdx = all.length - 1 - revIdx;
    return `
      <div class="setting-row">
        <div>
          <strong class="tabular">${item.kg.toFixed(1)} kg</strong>
          <span style="font-size:12px; color:var(--text-secondary); margin-left:8px;">${escapeHTML(item.date)}</span>
          ${item.note ? `<div style="font-size:11.5px; color:var(--text-muted); margin-top:2px;">${escapeHTML(item.note)}</div>` : ''}
        </div>
        ${all.length > 1 ? `<button type="button" class="mini-action-btn del-weight-btn" data-widx="${origIdx}">Eliminar</button>` : ''}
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
   8. RENDER: PRs VIEW
   ============================================================================ */
const FEATURED_BASICS = [
  { label: 'Press Inclinado', ids: ['press_inclinado_mancuernas', 'press_inclinado_maquina', 'press_inclinado_barra'] },
  { label: 'Sentadilla', ids: ['sentadilla_barra', 'prensa_piernas_45', 'sentadilla_hack_maquina'] },
  { label: 'Peso Muerto Rumano', ids: ['peso_muerto_rumano_barra', 'peso_muerto_rumano_mancuernas'] },
  { label: 'Jalón al Pecho', ids: ['jalon_pecho_ancho', 'jalon_agarre_neutro', 'dominadas_pronas'] },
  { label: 'Press Militar', ids: ['press_militar_mancuernas', 'press_militar_barra_pie', 'press_hombros_maquina'] },
  { label: 'Curl Bíceps', ids: ['curl_alterno_mancuernas', 'curl_barra_z', 'curl_polea_baja_barra'] }
];

function renderPRsView() {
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
      renderPRsView();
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
        <span class="muscle-tag" style="color:#FCD34D; background:var(--gold-soft);">PR</span>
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

/* ============================================================================
   9. EXERCISE PICKER MODAL (250 EJERCICIOS CON BÚSQUEDA + FILTROS)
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

function openExercisePicker(dayId, slotId = null) {
  const rut = getActiveRoutine();
  const day = rut.days.find(d => d.id === dayId);
  if (!day) return;

  pickerState.dayId = dayId;
  pickerState.slotId = slotId;
  pickerState.muscleFilter = 'all';
  pickerState.locationFilter = 'all';
  pickerState.modalityFilter = 'all';
  pickerState.query = '';
  pickerState.scope = slotId ? 'today' : 'fixed';

  const isNew = !slotId;
  document.getElementById('pickerTitle').textContent = isNew ? 'Agregar ejercicio al día' : 'Editar ejercicio';
  document.getElementById('pickerScopeRow').style.display = isNew ? 'none' : 'grid';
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
  } else {
    pickerState.selectedLibId = EXERCISES[0].id;
    document.getElementById('pickerSetsInput').value = 3;
    document.getElementById('pickerTargetInput').value = '10-12 reps';
    document.getElementById('pickerRestInput').value = 90;
  }

  document.querySelectorAll('.scope-btn').forEach(b => {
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
    const hay = normalizeStr(`${ex.name} ${MUSCLE_LABELS[ex.primary]} ${formatEquipmentList(ex.equipment)} ${ex.cue} ${MODALITY_META[ex.modality]?.label || ''}`);
    return hay.includes(q);
  });

  document.getElementById('pickerCountLine').textContent = `${filtered.length} de ${EXERCISES.length} ejercicios`;
  const listEl = document.getElementById('pickerLibraryList');
  if (filtered.length === 0) {
    listEl.innerHTML = `<div style="padding:16px; text-align:center; font-size:12.5px; color:var(--text-secondary);">No se encontraron ejercicios con esos filtros.</div>`;
    return;
  }

  listEl.innerHTML = filtered.map(ex => {
    const sel = ex.id === pickerState.selectedLibId;
    const mod = MODALITY_META[ex.modality] || MODALITY_META.standard;
    return `
      <button type="button" class="lib-item ${sel ? 'selected' : ''}" data-libid="${ex.id}">
        <div class="lib-item-top">
          <span class="lib-item-name">${escapeHTML(ex.name)}</span>
          <span class="equip-tag">${escapeHTML(ex.location === 'ambos' ? 'Gym/Casa' : ex.location.toUpperCase())}</span>
        </div>
        <div class="lib-item-meta">
          <span>${escapeHTML(MUSCLE_LABELS[ex.primary])}</span>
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

  if (slotId) {
    const slot = day.slots.find(s => s.slotId === slotId);
    if (!slot) return;
    if (scope === 'fixed') {
      slot.libId = ex.id;
      slot.todayLibId = null;
    } else {
      slot.todayLibId = ex.id === slot.libId ? null : ex.id;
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
      setsCount,
      target,
      restSec,
      altIds: [],
      isoDefaultSec: extractIsoSeconds(target),
      locked: false
    });
    ensureActiveSets(rut.id, day.id, newSlotId, setsCount);
  }

  saveState();
  closeExercisePicker();
  renderTrainView();
  showToast(slotId ? 'Ejercicio actualizado' : 'Ejercicio agregado al día');
  syncManager.autoSyncOnSave();
}

/* ============================================================================
   10. RENDER: SETTINGS & NAVIGATION
   ============================================================================ */
function renderSettingsView() {
  updateProfileHeaderUI();
  document.getElementById('sheetsUrlInput').value = resolveSheetUrl();
  document.getElementById('toggleAutoRest').checked = !!state.settings.autoRest;
  document.getElementById('toggleSound').checked = !!state.settings.sound;
  document.getElementById('gasCodePre').textContent = GAS_SCRIPT_CODE;
  syncManager.initStatus();
}

function switchView(viewName) {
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
  document.getElementById('dayTabs').style.display = isTrain ? 'flex' : 'none';
  document.getElementById('workoutMetrics').style.display = isTrain ? 'flex' : 'none';
  document.getElementById('progressTrack').style.display = isTrain ? 'block' : 'none';

  if (isTrain) {
    renderDayTabs();
    renderTrainView();
  } else {
    const titles = {
      routines: 'Armador de Rutinas',
      progress: 'Progreso y Analíticas',
      prs: 'Récords Personales (PRs)',
      settings: 'Ajustes y Google Sheets'
    };
    const badges = {
      routines: 'RUTINAS',
      progress: 'STATS',
      prs: 'PRs',
      settings: 'APP'
    };
    document.getElementById('sessionTitle').textContent = titles[viewName] || 'Rutina Híbrida';
    document.getElementById('envBadge').textContent = badges[viewName] || 'APP';
    if (viewName === 'routines') renderRoutinesView();
    if (viewName === 'progress') renderProgressView();
    if (viewName === 'prs') renderPRsView();
    if (viewName === 'settings') renderSettingsView();
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function renderAllActiveViews() {
  if (currentView === 'train') {
    renderDayTabs();
    renderTrainView();
  } else if (currentView === 'routines') renderRoutinesView();
  else if (currentView === 'progress') renderProgressView();
  else if (currentView === 'prs') renderPRsView();
  else if (currentView === 'settings') renderSettingsView();
}

/* ============================================================================
   11. MODALS, TOAST Y UTILIDADES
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
  toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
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
   12. EVENT LISTENERS GLOBALES E INICIALIZACIÓN
   ============================================================================ */
function bindEvents() {
  document.getElementById('syncStatusPill').addEventListener('click', () => switchView('settings'));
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
  document.getElementById('addExerciseToDayBtn').addEventListener('click', () => openExercisePicker(getCurrentDay().id, null));

  // Bottom Navigation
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

  // Routines modal
  document.getElementById('openNewRoutineBtn').addEventListener('click', openNewRoutineModal);
  document.getElementById('newRoutineCloseBtn').addEventListener('click', closeNewRoutineModal);
  document.getElementById('newRoutineCancelBtn').addEventListener('click', closeNewRoutineModal);
  document.getElementById('newRoutineCreateBtn').addEventListener('click', () => {
    if (!newRoutineDraft) return;
    newRoutineDraft.name = document.getElementById('newRoutineNameInput').value.trim() || 'Mi Rutina Personalizada';
    const created = generateFullRoutine(newRoutineDraft, state.rotationHistory);
    state.routines.push(created);
    state.activeRoutineId = created.id;
    state.currentDayId = created.days[0].id;
    builderDayId = created.days[0].id;
    state.activeSetsByRoutine[created.id] = buildActiveSetsForRoutine(created);
    recordRotationIds(created.days.flatMap(d => d.slots.map(s => s.libId)));
    saveState();
    closeNewRoutineModal();
    renderRoutinesView();
    showToast(`Rutina "${created.name}" creada y activada`);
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

  // Body Weight logger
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

  // PRs search
  document.getElementById('prSearchInput').addEventListener('input', e => {
    prSearchQuery = e.target.value;
    renderPRsView();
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
    const day = rut.days.find(d => d.id === pickerState.dayId);
    if (!day || !pickerState.slotId) return;
    day.slots = day.slots.filter(s => s.slotId !== pickerState.slotId);
    if (state.activeSetsByRoutine[rut.id]?.[day.id]) {
      delete state.activeSetsByRoutine[rut.id][day.id][pickerState.slotId];
    }
    saveState();
    closeExercisePicker();
    renderTrainView();
    showToast('Ejercicio eliminado del día');
    syncManager.autoSyncOnSave();
  });

  // Google Sheets Settings
  document.getElementById('saveAndSyncSheetsBtn').addEventListener('click', async () => {
    const url = document.getElementById('sheetsUrlInput').value.trim();
    if (url && !isValidSheetUrl(url)) {
      showToast('La URL debe empezar con https://script.google.com/');
      return;
    }
    saveOverrideSheetUrl(url);
    syncManager.initStatus();
    if (!resolveSheetUrl()) {
      showToast('Modo solo local activo');
      return;
    }
    const res = await syncManager.push();
    showToast(res.ok ? 'Sincronizado con Google Sheets' : 'Guardado pendiente (sin conexión)');
  });

  document.getElementById('clearOverrideUrlBtn').addEventListener('click', () => {
    saveOverrideSheetUrl('');
    document.getElementById('sheetsUrlInput').value = resolveSheetUrl();
    syncManager.initStatus();
    const src = getSheetUrlSource();
    showToast(src === 'config' ? 'Usando URL fija de js/config.js' : 'URL personalizada borrada');
  });

  document.getElementById('pullSheetsBtn').addEventListener('click', async () => {
    if (!resolveSheetUrl()) {
      showToast('Configurá tu URL /exec primero');
      return;
    }
    const res = await syncManager.pull();
    showToast(res.ok ? 'Datos actualizados desde Drive' : 'No se pudo traer datos de Drive');
  });

  document.getElementById('pushSheetsBtn').addEventListener('click', async () => {
    if (!resolveSheetUrl()) {
      showToast('Configurá tu URL /exec primero');
      return;
    }
    const res = await syncManager.push();
    showToast(res.ok ? 'Datos subidos a Drive' : 'Sin conexión: quedó pendiente para auto-sync');
  });

  document.getElementById('toggleGasCodeBtn').addEventListener('click', () => {
    document.getElementById('gasCodeBox').classList.toggle('open');
  });
  document.getElementById('copyGasCodeBtn').addEventListener('click', () => {
    copyText(GAS_SCRIPT_CODE, 'Código de Apps Script copiado');
  });

  // Preferences
  document.getElementById('toggleAutoRest').addEventListener('change', e => {
    state.settings.autoRest = e.target.checked;
    saveState();
  });
  document.getElementById('toggleSound').addEventListener('change', e => {
    state.settings.sound = e.target.checked;
    saveState();
  });

  // JSON Backup
  document.getElementById('exportFileBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rutina_hibrida_${new Date().toISOString().slice(0, 10)}.json`;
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
      title: 'Reiniciar datos de fábrica',
      desc: 'Se borrará tu historial, PRs, rutinas personalizadas y peso corporal local.',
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
            showToast('Datos reiniciados');
          }
        }
      ]
    });
  });

  // Backdrop click & Escape key for all modals
  ['modalBackdrop', 'pickerBackdrop', 'newRoutineBackdrop', 'profileBackdrop'].forEach(id => {
    document.getElementById(id).addEventListener('click', e => {
      if (e.target.id === id) {
        if (id === 'modalBackdrop') closeModal();
        if (id === 'pickerBackdrop') closeExercisePicker();
        if (id === 'newRoutineBackdrop') closeNewRoutineModal();
        if (id === 'profileBackdrop') closeProfileModal(false);
      }
    });
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      closeModal();
      closeExercisePicker();
      closeNewRoutineModal();
      closeProfileModal(false);
    }
  });
}

// Arranque instantáneo desde localStorage + auto-sync silencioso en paralelo
function init() {
  bindEvents();
  updateProfileHeaderUI();
  renderDayTabs();
  renderTrainView();
  syncManager.initStatus();
  if (!activeProfileId) {
    openProfileModal({ required: true });
  }
  syncManager.autoSyncOnLoad();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
