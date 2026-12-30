// Pegar en Google Sheets -> Extensiones -> Apps Script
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
}
