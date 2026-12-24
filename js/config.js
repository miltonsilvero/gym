/**
 * Configuración permanente de sincronización con Google Sheets (Apps Script Web App).
 *
 * Pegá tu URL de implementación (/exec) una sola vez en DEFAULT_SHEET_URL
 * antes de hacer git push a GitHub Pages.
 *
 * Prioridad de resolución:
 * 1) URL guardada manualmente en Ajustes (localStorage)
 * 2) APP_CONFIG.DEFAULT_SHEET_URL (si empieza con https://script.google.com/)
 */
export const APP_CONFIG = {
  DEFAULT_SHEET_URL: "https://script.google.com/macros/s/AKfycbz9gq0YYClTnxIwnduMm_ozTMBTIphyx3CNwqqyvOICK_0V8sUM6VDdOJyyWdYviFyM/exec",
  AUTO_SYNC_ON_LOAD: true,
  AUTO_SYNC_ON_SAVE: true
};
