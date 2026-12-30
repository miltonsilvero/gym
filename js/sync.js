/**
 * Sincronización Zero-Config y Offline-First con Google Apps Script Web App (/exec).
 * - Cola secuencial (evita colisiones de POST concurrentes)
 * - Pull-before-push seguro (nunca pisa perfiles ni sesiones de otro dispositivo)
 * - Debounce inteligente + flush inmediato + reintento automático + refresh al volver a la pestaña
 * - Conserva el contrato exacto de 4 pestañas: Sesiones, PesoCorporal, PRs_Resumen y EstadoApp.
 */
import { APP_CONFIG } from './config.js';

export const STORAGE_KEY = 'rutina_hibrida_v2_state';
export const PROFILES_KEY = 'rutina_hibrida_v2_profiles';
export const ACTIVE_PROFILE_KEY = 'rutina_hibrida_v2_active_profile';
export const SHEETS_URL_KEY = 'rutina_hibrida_v2_sheets_url';
export const PENDING_SYNC_KEY = 'rutina_hibrida_v2_pending_sync';

export function normalizeProfileId(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
}

export function profileStateKey(profileId) {
  return `${STORAGE_KEY}__${profileId}`;
}

const memoryStorage = {};

export function safeGetItem(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return Object.prototype.hasOwnProperty.call(memoryStorage, key) ? memoryStorage[key] : null;
  }
}

export function safeSetItem(key, value) {
  memoryStorage[key] = value;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Fallback ya guardado en memoria
  }
}

export function safeRemoveItem(key) {
  delete memoryStorage[key];
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignorar en entornos restringidos
  }
}

export function isValidSheetUrl(url) {
  return typeof url === 'string' && url.trim().startsWith('https://script.google.com/');
}

/**
 * Orden de resolución de URL:
 * 1) URL guardada manualmente por el usuario en localStorage (Ajustes)
 * 2) APP_CONFIG.DEFAULT_SHEET_URL (si empieza con https://script.google.com/)
 */
export function resolveSheetUrl() {
  const override = (safeGetItem(SHEETS_URL_KEY) || '').trim();
  if (isValidSheetUrl(override)) return override;
  const fallback = (APP_CONFIG.DEFAULT_SHEET_URL || '').trim();
  if (isValidSheetUrl(fallback)) return fallback;
  return '';
}

export function getSheetUrlSource() {
  const override = (safeGetItem(SHEETS_URL_KEY) || '').trim();
  const fallback = (APP_CONFIG.DEFAULT_SHEET_URL || '').trim();
  if (isValidSheetUrl(override) && override !== fallback) return 'override';
  if (isValidSheetUrl(fallback)) return 'config';
  if (isValidSheetUrl(override)) return 'override';
  return 'none';
}

export function saveOverrideSheetUrl(url) {
  const clean = String(url || '').trim();
  const fallback = (APP_CONFIG.DEFAULT_SHEET_URL || '').trim();
  if (!clean || clean === fallback) {
    safeRemoveItem(SHEETS_URL_KEY);
    return;
  }
  safeSetItem(SHEETS_URL_KEY, clean);
}

export function hasPendingSync() {
  return safeGetItem(PENDING_SYNC_KEY) === '1';
}

export function setPendingSync(flag) {
  if (flag) safeSetItem(PENDING_SYNC_KEY, '1');
  else safeRemoveItem(PENDING_SYNC_KEY);
}

/**
 * Código exacto de Google Apps Script (4 pestañas: Sesiones, PesoCorporal, PRs_Resumen, EstadoApp).
 */
export const GAS_SCRIPT_CODE = `// Pegar en Google Sheets -> Extensiones -> Apps Script
// Luego: Implementar -> Administrar implementaciones -> Editar -> Nueva versión (mantiene la misma URL /exec)

function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) ? e.parameter.action : 'load';
  if (action === 'load') {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName('EstadoApp');
    if (!sheet || sheet.getLastRow() < 2) {
      return ContentService.createTextOutput(JSON.stringify({ ok: true, state: null }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    var lastRow = sheet.getLastRow();
    var values = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    var joined = values.map(function(r) { return r[0] ? String(r[0]) : ''; }).join('');
    return ContentService.createTextOutput(JSON.stringify({ ok: true, state: joined ? JSON.parse(joined) : null }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  return ContentService.createTextOutput(JSON.stringify({ ok: true })).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.tryLock(10000);
    var payload = JSON.parse(e.postData.contents);
    if (payload.action === 'sync_all') {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var state = payload.state || {};
      var prs = payload.prs || [];

      // 1. EstadoApp dividido en bloques de 45.000 chars por fila (sin límite de 50.000 por celda)
      var shState = getOrCreateSheet(ss, 'EstadoApp', ['JSON_Estado', 'Actualizado', 'Bloques']);
      var serialized = JSON.stringify(state);
      var chunkSize = 45000;
      var chunks = [];
      for (var i = 0; i < serialized.length; i += chunkSize) {
        chunks.push([serialized.slice(i, i + chunkSize)]);
      }
      if (chunks.length === 0) chunks.push(['{}']);
      var prevLast = shState.getLastRow();
      if (prevLast > 1) shState.getRange(2, 1, prevLast - 1, 3).clearContent();
      shState.getRange(2, 1, chunks.length, 1).setValues(chunks);
      shState.getRange('B2').setValue(new Date().toISOString());
      shState.getRange('C2').setValue(chunks.length);

      // Resolver lista de perfiles (multi-perfil o perfil único)
      var multi = (state._multiProfile && state._multiProfile.profiles) ? state._multiProfile.profiles : null;
      var profileEntries = multi ? Object.keys(multi).map(function(k) { return multi[k]; }) : [{ name: 'Principal', state: state }];

      // 2. Sesiones
      var shSess = getOrCreateSheet(ss, 'Sesiones', ['Perfil', 'Fecha', 'Dia', 'Entorno', 'Duracion_seg', 'Series', 'Volumen_kg', 'Detalle']);
      if (shSess.getLastRow() > 1) shSess.getRange(2, 1, shSess.getLastRow() - 1, 8).clearContent();
      var sessRows = [];
      profileEntries.forEach(function(prof) {
        var hist = (prof.state && prof.state.history) ? prof.state.history : [];
        hist.forEach(function(s) {
          var det = (s.exercises || []).map(function(ex) {
            return ex.name + ': ' + (ex.sets || []).map(function(st) { return (st.weight || 0) + 'x' + (st.reps || 0); }).join(', ');
          }).join(' | ');
          sessRows.push([prof.name || 'Principal', s.date, s.dayTitle, s.env, s.durationSec || 0, s.completedSets || 0, s.totalVolume || 0, det]);
        });
      });
      if (sessRows.length) shSess.getRange(2, 1, sessRows.length, 8).setValues(sessRows);

      // 3. PesoCorporal
      var shWeight = getOrCreateSheet(ss, 'PesoCorporal', ['Perfil', 'Fecha', 'Peso_kg', 'Nota']);
      if (shWeight.getLastRow() > 1) shWeight.getRange(2, 1, shWeight.getLastRow() - 1, 4).clearContent();
      var wRows = [];
      profileEntries.forEach(function(prof) {
        var ws = (prof.state && prof.state.weights) ? prof.state.weights : [];
        ws.forEach(function(w) { wRows.push([prof.name || 'Principal', w.date, w.kg, w.note || '']); });
      });
      if (wRows.length) shWeight.getRange(2, 1, wRows.length, 4).setValues(wRows);

      // 4. PRs_Resumen
      var shPr = getOrCreateSheet(ss, 'PRs_Resumen', ['Perfil', 'Ejercicio', 'Musculo', 'Mejor_Peso_kg', 'Reps', '1RM_Est_kg', 'Mejor_Vol_Serie', 'Fecha']);
      if (shPr.getLastRow() > 1) shPr.getRange(2, 1, shPr.getLastRow() - 1, 8).clearContent();
      var prRows = prs.map(function(p) {
        return [p.profileName || 'Principal', p.name, p.muscle, p.bestWeight, p.bestWeightReps, p.est1RM, p.bestSetVol, p.date];
      });
      if (prRows.length) shPr.getRange(2, 1, prRows.length, 8).setValues(prRows);

      return ContentService.createTextOutput(JSON.stringify({ ok: true, syncedAt: new Date().toISOString() }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'Acción desconocida' }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: err.message }))
      .setMimeType(ContentService.MimeType.JSON);
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

function getOrCreateSheet(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  return sheet;
}`;

async function fetchJsonSafe(url, options = {}, timeoutMs = 15000) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      ...options,
      ...(controller ? { signal: controller.signal } : {})
    });
    const rawText = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error(`Respuesta no JSON (HTTP ${res.status})`);
    }
    if (!res.ok) {
      throw new Error(parsed?.error || `HTTP ${res.status}`);
    }
    return parsed;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Controlador de sincronización secuencial, seguro ante carreras y offline-first.
 */
export class SyncManager {
  constructor({ onStatusChange, getState, getPRs, onRemoteState }) {
    this.onStatusChange = onStatusChange || (() => {});
    this.getState = getState;
    this.getPRs = getPRs;
    this.onRemoteState = onRemoteState || (() => {});

    this.status = 'local';
    this.inFlight = false;
    this.hasPulledOnce = false;
    this.lastSyncedAt = null;
    this.lastPullMs = 0;
    this.lastError = '';

    this._queue = Promise.resolve();
    this._debounceTimer = null;
    this._retryTimer = null;
    this._retryCount = 0;
    this._bindEvents();
  }

  _bindEvents() {
    if (typeof window === 'undefined') return;

    window.addEventListener('online', () => {
      if (!resolveSheetUrl()) return;
      this._retryCount = 0;
      if (hasPendingSync()) {
        this.push({ silent: true, pullFirst: true });
      } else {
        this.pull({ silent: true });
      }
    });

    window.addEventListener('offline', () => {
      if (resolveSheetUrl()) {
        this._setStatus('offline', hasPendingSync() ? 'Offline - pendiente' : 'Offline');
      }
    });

    // Al volver a la app (ej. cambiar entre PC y celular), refrescar automáticamente si pasaron >25s
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!resolveSheetUrl()) return;
        if (document.visibilityState === 'hidden') {
          // Si había un push debounced pendiente, dispararlo de inmediato antes de pasar a segundo plano
          if (this._debounceTimer) {
            clearTimeout(this._debounceTimer);
            this._debounceTimer = null;
            this.push({ silent: true, pullFirst: !this.hasPulledOnce });
          }
        } else if (document.visibilityState === 'visible') {
          if (hasPendingSync()) {
            this.push({ silent: true, pullFirst: true });
          } else if (Date.now() - this.lastPullMs > 25000) {
            this.pull({ silent: true });
          }
        }
      });
    }
  }

  _enqueue(taskFn) {
    const run = this._queue.then(taskFn, taskFn);
    this._queue = run.catch(() => {});
    return run;
  }

  _scheduleRetry() {
    if (typeof window === 'undefined') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (this._retryTimer || this._retryCount >= 3) return;
    const delayMs = this._retryCount === 0 ? 4000 : (this._retryCount === 1 ? 10000 : 25000);
    this._retryCount += 1;
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      if (resolveSheetUrl() && hasPendingSync()) {
        this.push({ silent: true, pullFirst: !this.hasPulledOnce });
      }
    }, delayMs);
  }

  _clearRetry() {
    if (this._retryTimer) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
    this._retryCount = 0;
  }

  _setStatus(status, label) {
    this.status = status;
    this.onStatusChange({
      status,
      label,
      url: resolveSheetUrl(),
      source: getSheetUrlSource(),
      pending: hasPendingSync(),
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError
    });
  }

  initStatus() {
    if (this.inFlight) return;
    const url = resolveSheetUrl();
    if (!url) {
      this._setStatus('local', 'Solo local');
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this._setStatus('offline', hasPendingSync() ? 'Offline - pendiente' : 'Offline');
      return;
    }
    if (hasPendingSync()) {
      this._setStatus('offline', 'Pendiente de sync');
      return;
    }
    this._setStatus('synced', 'Sincronizado');
  }

  /**
   * Al abrir la app:
   * 1) Siempre trae primero desde Drive y fusiona perfiles/sesiones (nunca pisa datos remotos)
   * 2) Si había cambios locales pendientes, empuja el resultado ya fusionado
   */
  async autoSyncOnLoad() {
    const url = resolveSheetUrl();
    if (!url || !APP_CONFIG.AUTO_SYNC_ON_LOAD) {
      this.initStatus();
      return { ok: false, reason: 'disabled' };
    }
    const hadPending = hasPendingSync();
    const pullRes = await this.pull({ silent: true });
    if (hadPending && pullRes.ok) {
      return this.push({ silent: true, pullFirst: false });
    }
    return pullRes;
  }

  /**
   * Guardado inmediato (sesión terminada, peso, nuevo perfil, amigos).
   * Garantiza pull previo si todavía no se había traído el estado remoto en esta sesión.
   */
  autoSyncOnSave() {
    const url = resolveSheetUrl();
    if (!url || !APP_CONFIG.AUTO_SYNC_ON_SAVE) return Promise.resolve({ ok: false, reason: 'disabled' });
    if (this._debounceTimer) {
      clearTimeout(this._debounceTimer);
      this._debounceTimer = null;
    }
    setPendingSync(true);
    return this.push({ silent: true, pullFirst: !this.hasPulledOnce });
  }

  /**
   * Guardado agrupado con debounce (para ediciones rápidas: checks, pesos de series, chips de rutina).
   */
  schedulePush(delayMs = 1500) {
    const url = resolveSheetUrl();
    if (!url || !APP_CONFIG.AUTO_SYNC_ON_SAVE) return;
    setPendingSync(true);
    if (this._debounceTimer) clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      this._debounceTimer = null;
      this.push({ silent: true, pullFirst: !this.hasPulledOnce });
    }, delayMs);
  }

  pull({ silent = false } = {}) {
    return this._enqueue(() => this._doPull({ silent }));
  }

  push({ silent = false, pullFirst = false } = {}) {
    return this._enqueue(async () => {
      if (pullFirst) {
        const pullRes = await this._doPull({ silent: true, keepPending: true });
        if (!pullRes.ok) {
          this._scheduleRetry();
          return pullRes;
        }
      }
      return this._doPush({ silent });
    });
  }

  async _doPull({ silent = false, keepPending = false } = {}) {
    const url = resolveSheetUrl();
    if (!url) {
      this._setStatus('local', 'Solo local');
      return { ok: false, reason: 'no_url' };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this._setStatus('offline', hasPendingSync() ? 'Offline - pendiente' : 'Offline');
      return { ok: false, reason: 'offline' };
    }

    this.inFlight = true;
    this.lastError = '';
    this._setStatus('syncing', 'Sincronizando');
    try {
      const sep = url.includes('?') ? '&' : '?';
      // Cache-busting por query param evita preflight CORS en redirects de Google Apps Script
      const reqUrl = `${url}${sep}action=load&_t=${Date.now()}`;
      const data = await fetchJsonSafe(reqUrl, { method: 'GET' });
      if (data && data.ok) {
        this.hasPulledOnce = true;
        this.lastPullMs = Date.now();
        this.lastSyncedAt = new Date().toISOString();
        if (data.state) {
          this.onRemoteState(data.state);
        }
        if (!keepPending && !hasPendingSync()) {
          this._clearRetry();
          this._setStatus('synced', 'Sincronizado');
        } else if (!keepPending) {
          this._setStatus('offline', 'Pendiente de sync');
        }
        return { ok: true, hasRemoteState: !!data.state, silent };
      }
      throw new Error(data?.error || 'Respuesta inválida de Google Sheets');
    } catch (err) {
      this.lastError = err?.message || 'Error de red';
      this._setStatus('offline', hasPendingSync() ? 'Offline - pendiente' : 'Sin conexión');
      return { ok: false, error: this.lastError, silent };
    } finally {
      this.inFlight = false;
    }
  }

  async _doPush({ silent = false } = {}) {
    const url = resolveSheetUrl();
    if (!url) {
      this._setStatus('local', 'Solo local');
      return { ok: false, reason: 'no_url' };
    }

    setPendingSync(true);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this._setStatus('offline', 'Offline - pendiente');
      return { ok: false, reason: 'offline' };
    }

    this.inFlight = true;
    this.lastError = '';
    this._setStatus('syncing', 'Sincronizando');
    try {
      const state = this.getState();
      const prs = this.getPRs();
      const data = await fetchJsonSafe(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'sync_all',
          state,
          prs
        })
      });
      if (data && data.ok) {
        setPendingSync(false);
        this._clearRetry();
        this.lastSyncedAt = data.syncedAt || new Date().toISOString();
        this._setStatus('synced', 'Sincronizado');
        return { ok: true, syncedAt: this.lastSyncedAt, silent };
      }
      throw new Error(data?.error || 'Error al guardar en Google Sheets');
    } catch (err) {
      this.lastError = err?.message || 'Error de red';
      this._setStatus('offline', 'Offline - pendiente');
      this._scheduleRetry();
      return { ok: false, error: this.lastError, silent };
    } finally {
      this.inFlight = false;
    }
  }
}
