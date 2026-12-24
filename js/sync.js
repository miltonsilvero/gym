/**
 * Sincronización Zero-Config y Offline-First con Google Apps Script Web App (/exec).
 * Conserva el contrato exacto de 4 pestañas: Sesiones, PesoCorporal, PRs_Resumen y EstadoApp.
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
  if (isValidSheetUrl(override)) return 'override';
  const fallback = (APP_CONFIG.DEFAULT_SHEET_URL || '').trim();
  if (isValidSheetUrl(fallback)) return 'config';
  return 'none';
}

export function saveOverrideSheetUrl(url) {
  const clean = String(url || '').trim();
  if (!clean) {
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
// Luego: Implementar -> Nueva implementación -> Aplicación web -> Ejecutar como: Yo -> Quién tiene acceso: Cualquier persona

function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) ? e.parameter.action : 'load';
  if (action === 'load') {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName('EstadoApp');
    if (!sheet) {
      return ContentService.createTextOutput(JSON.stringify({ ok: true, state: null }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    var raw = sheet.getRange('A2').getValue();
    return ContentService.createTextOutput(JSON.stringify({ ok: true, state: raw ? JSON.parse(raw) : null }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  return ContentService.createTextOutput(JSON.stringify({ ok: true })).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    var payload = JSON.parse(e.postData.contents);
    if (payload.action === 'sync_all') {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var state = payload.state || {};
      var prs = payload.prs || [];

      // 1. EstadoApp (JSON completo incluyendo perfiles, rutinas e historial de rotación)
      var shState = getOrCreateSheet(ss, 'EstadoApp', ['JSON_Estado', 'Actualizado']);
      shState.getRange('A2').setValue(JSON.stringify(state));
      shState.getRange('B2').setValue(new Date().toISOString());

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

/**
 * Controlador de sincronización con cola offline y reconexión automática.
 */
export class SyncManager {
  constructor({ onStatusChange, getState, getPRs, onRemoteState }) {
    this.onStatusChange = onStatusChange || (() => {});
    this.getState = getState;
    this.getPRs = getPRs;
    this.onRemoteState = onRemoteState || (() => {});
    this.status = 'local';
    this.inFlight = false;
    this.lastSyncedAt = null;
    this._bindOnlineEvents();
  }

  _bindOnlineEvents() {
    if (typeof window === 'undefined') return;
    window.addEventListener('online', () => {
      if (resolveSheetUrl() && hasPendingSync()) {
        this.push({ silent: true });
      }
    });
    window.addEventListener('offline', () => {
      if (resolveSheetUrl()) {
        this._setStatus('offline', hasPendingSync() ? 'Offline - pendiente' : 'Offline');
      }
    });
  }

  _setStatus(status, label) {
    this.status = status;
    this.onStatusChange({
      status,
      label,
      url: resolveSheetUrl(),
      source: getSheetUrlSource(),
      pending: hasPendingSync(),
      lastSyncedAt: this.lastSyncedAt
    });
  }

  initStatus() {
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
      this._setStatus('offline', 'Offline - pendiente');
      return;
    }
    this._setStatus('synced', 'Sincronizado');
  }

  async autoSyncOnLoad() {
    const url = resolveSheetUrl();
    if (!url || !APP_CONFIG.AUTO_SYNC_ON_LOAD) {
      this.initStatus();
      return false;
    }
    // Si hay cambios locales pendientes de subir, empujarlos primero antes de bajar
    if (hasPendingSync()) {
      const pushed = await this.push({ silent: true });
      if (pushed) return true;
      return false;
    }
    return this.pull({ silent: true });
  }

  async autoSyncOnSave() {
    const url = resolveSheetUrl();
    if (!url || !APP_CONFIG.AUTO_SYNC_ON_SAVE) return false;
    return this.push({ silent: true });
  }

  async pull({ silent = false } = {}) {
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
    this._setStatus('syncing', 'Sincronizando');
    try {
      const sep = url.includes('?') ? '&' : '?';
      const res = await fetch(`${url}${sep}action=load`, { method: 'GET', cache: 'no-store' });
      const data = await res.json();
      if (data && data.ok) {
        this.lastSyncedAt = new Date().toISOString();
        if (data.state) {
          this.onRemoteState(data.state);
        }
        setPendingSync(false);
        this._setStatus('synced', 'Sincronizado');
        return { ok: true, hasRemoteState: !!data.state, silent };
      }
      throw new Error(data?.error || 'Respuesta inválida de Google Sheets');
    } catch (err) {
      this._setStatus('offline', hasPendingSync() ? 'Offline - pendiente' : 'Sin conexión');
      return { ok: false, error: err.message, silent };
    } finally {
      this.inFlight = false;
    }
  }

  async push({ silent = false } = {}) {
    const url = resolveSheetUrl();
    if (!url) {
      this._setStatus('local', 'Solo local');
      return { ok: false, reason: 'no_url' };
    }

    // Marcar como pendiente hasta confirmar guardado remoto
    setPendingSync(true);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this._setStatus('offline', 'Offline - pendiente');
      return { ok: false, reason: 'offline' };
    }

    this.inFlight = true;
    this._setStatus('syncing', 'Sincronizando');
    try {
      const state = this.getState();
      const prs = this.getPRs();
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'sync_all',
          state,
          prs
        })
      });
      const data = await res.json();
      if (data && data.ok) {
        setPendingSync(false);
        this.lastSyncedAt = data.syncedAt || new Date().toISOString();
        this._setStatus('synced', 'Sincronizado');
        return { ok: true, syncedAt: this.lastSyncedAt, silent };
      }
      throw new Error(data?.error || 'Error al guardar en Google Sheets');
    } catch (err) {
      this._setStatus('offline', 'Offline - pendiente');
      return { ok: false, error: err.message, silent };
    } finally {
      this.inFlight = false;
    }
  }
}
