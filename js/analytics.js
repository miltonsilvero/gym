/**
 * Motor de analíticas, PRs (1RM Epley), Mapa de Calor Muscular y gráficas SVG mobile-first.
 * Sin dependencias externas para funcionar 100% offline y sin desbordes horizontales en 390px.
 */
import { EXERCISES_BY_ID, MUSCLE_GROUPS, MUSCLE_LABELS, resolveExerciseId } from '../data/exercises.js';
import { HEATMAP_LEGEND, renderHeatmapSVG } from './svg.js';

const HEATMAP_MUSCLES = MUSCLE_GROUPS.map(m => m.id).filter(id => id !== 'fullbody');

export function calcEpley1RM(weight, reps) {
  const w = Number(weight) || 0;
  const r = Number(reps) || 0;
  if (w <= 0 || r <= 0) return 0;
  if (r === 1) return Math.round(w * 10) / 10;
  return Math.round(w * (1 + r / 30) * 10) / 10;
}

/**
 * Calcula todos los PRs históricos por ejercicio.
 */
export function computeAllPRs(history = []) {
  const map = {};
  (history || []).forEach(sess => {
    const dateShort = String(sess.date || '').slice(0, 10);
    (sess.exercises || []).forEach(ex => {
      const resolvedId = resolveExerciseId(ex.libId);
      const lib = resolvedId ? EXERCISES_BY_ID[resolvedId] : null;
      const isTimed = ex.isTimed || lib?.modality === 'isometric';
      if (isTimed) return;

      const key = resolvedId || ex.name;
      if (!map[key]) {
        map[key] = {
          key,
          libId: resolvedId || null,
          name: lib ? lib.name : ex.name,
          primary: lib ? lib.primary : (ex.primary || 'pecho'),
          muscle: lib ? (MUSCLE_LABELS[lib.primary] || 'General') : (ex.muscle || 'General'),
          bestWeight: 0,
          bestWeightReps: 0,
          est1RM: 0,
          bestSetVol: 0,
          date: dateShort
        };
      }

      (ex.sets || []).forEach(s => {
        const w = parseFloat(String(s.weight ?? '').replace(',', '.')) || 0;
        const r = parseFloat(String(s.reps ?? '').replace(',', '.')) || 0;
        if (w <= 0 || r <= 0) return;
        const rm = calcEpley1RM(w, r);
        const vol = Math.round(w * r);
        if (w > map[key].bestWeight || (w === map[key].bestWeight && r > map[key].bestWeightReps)) {
          map[key].bestWeight = w;
          map[key].bestWeightReps = r;
          map[key].date = dateShort;
        }
        if (rm > map[key].est1RM) {
          map[key].est1RM = rm;
          map[key].date = dateShort;
        }
        if (vol > map[key].bestSetVol) {
          map[key].bestSetVol = vol;
        }
      });
    });
  });

  return Object.values(map)
    .filter(p => p.bestWeight > 0)
    .sort((a, b) => b.est1RM - a.est1RM);
}

/**
 * Filtra sesiones por rango temporal ('7', '30', '90', 'all').
 */
export function filterByRange(items, rangeKey, dateGetter = item => item.date) {
  if (!rangeKey || rangeKey === 'all') return [...(items || [])];
  const days = parseInt(rangeKey, 10);
  if (!days || Number.isNaN(days)) return [...(items || [])];
  const cutoff = new Date();
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - (days - 1));
  const cutoffMs = cutoff.getTime();
  return (items || []).filter(item => {
    const raw = dateGetter(item);
    if (!raw) return false;
    const d = new Date(raw);
    return !Number.isNaN(d.getTime()) && d.getTime() >= cutoffMs;
  });
}

function daysBetweenDates(dateStr) {
  if (!dateStr) return null;
  const d = new Date(String(dateStr).slice(0, 10) + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  now.setHours(12, 0, 0, 0);
  return Math.max(0, Math.round((now.getTime() - d.getTime()) / 86400000));
}

export function formatDaysAgo(days) {
  if (days === null || days === undefined) return 'Sin registros';
  if (days === 0) return 'Hoy';
  if (days === 1) return 'Hace 1 día';
  return `Hace ${days} días`;
}

/**
 * Calcula métricas musculares para el Mapa de Calor y la Distribución de Volumen:
 * - Series efectivas: 1.0 al músculo principal y 0.5 a cada músculo secundario
 * - Frecuencia: sesiones distintas entrenadas
 * - Última vez entrenado (evaluado sobre todo el historial)
 * - Ejercicios más realizados por músculo en el período
 */
export function computeMuscleMetrics(allHistory = [], rangeKey = '30') {
  const ranged = filterByRange(allHistory, rangeKey);
  const stats = {};

  HEATMAP_MUSCLES.forEach(m => {
    stats[m] = {
      id: m,
      label: MUSCLE_LABELS[m] || m,
      effectiveSets: 0,
      frequency: 0,
      lastDate: null,
      daysSince: null,
      exerciseCounts: {}
    };
  });

  // 1) Última vez entrenado (en todo el historial)
  (allHistory || []).forEach(sess => {
    const dStr = String(sess.date || '').slice(0, 10);
    (sess.exercises || []).forEach(ex => {
      const lib = EXERCISES_BY_ID[resolveExerciseId(ex.libId)];
      if (!lib) return;
      const setsLen = (ex.sets || []).length;
      if (setsLen === 0) return;

      const touch = m => {
        if (!stats[m]) return;
        if (!stats[m].lastDate || dStr > stats[m].lastDate) {
          stats[m].lastDate = dStr;
        }
      };
      if (lib.primary !== 'fullbody') touch(lib.primary);
      (lib.secondary || []).forEach(touch);
    });
  });

  // 2) Series efectivas, frecuencia y top ejercicios dentro del rango
  ranged.forEach(sess => {
    const touchedInSession = new Set();
    (sess.exercises || []).forEach(ex => {
      const lib = EXERCISES_BY_ID[resolveExerciseId(ex.libId)];
      if (!lib) return;
      const setsCount = (ex.sets || []).length;
      if (setsCount === 0) return;

      if (lib.primary !== 'fullbody' && stats[lib.primary]) {
        stats[lib.primary].effectiveSets += setsCount * 1.0;
        touchedInSession.add(lib.primary);
        stats[lib.primary].exerciseCounts[lib.name] = (stats[lib.primary].exerciseCounts[lib.name] || 0) + setsCount;
      }

      (lib.secondary || []).forEach(sec => {
        if (!stats[sec]) return;
        stats[sec].effectiveSets += setsCount * 0.5;
        touchedInSession.add(sec);
        if (lib.primary === 'fullbody') {
          stats[sec].exerciseCounts[lib.name] = (stats[sec].exerciseCounts[lib.name] || 0) + setsCount;
        }
      });
    });

    touchedInSession.forEach(m => {
      stats[m].frequency += 1;
    });
  });

  const staleMuscles = [];
  const hasAnyHistory = (allHistory || []).length > 0;

  HEATMAP_MUSCLES.forEach(m => {
    const st = stats[m];
    st.effectiveSets = Math.round(st.effectiveSets * 10) / 10;
    st.daysSince = daysBetweenDates(st.lastDate);
    st.topExercises = Object.entries(st.exerciseCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, sets]) => ({ name, sets }));

    if (hasAnyHistory && (st.daysSince === null || st.daysSince >= 10)) {
      staleMuscles.push({
        id: m,
        label: st.label,
        daysSince: st.daysSince,
        urgent: st.daysSince === null || st.daysSince >= 14
      });
    }
  });

  return { stats, staleMuscles };
}

/**
 * Calcula consistencia, racha y cuadrícula tipo contribution heatmap (últimas 5 semanas = 35 días).
 */
export function computeConsistency(history = []) {
  const byDate = {};
  (history || []).forEach(s => {
    const key = String(s.date || '').slice(0, 10);
    if (!key) return;
    if (!byDate[key]) byDate[key] = { count: 0, envs: new Set(), sets: 0 };
    byDate[key].count += 1;
    byDate[key].envs.add(s.env === 'casa' ? 'casa' : 'gym');
    byDate[key].sets += s.completedSets || 0;
  });

  // Calcular racha actual por días con tolerancia de descanso (semanas consecutivas con >=1 sesión)
  // y también racha de días consecutivos si entrenó hoy/ayer
  const today = new Date();
  today.setHours(12, 0, 0, 0);

  // Cuadrícula de 35 días terminando hoy (alineada a lunes-domingo en 5 filas de 7)
  const dayOfWeek = (today.getDay() + 6) % 7; // 0=Lun .. 6=Dom
  const gridEnd = new Date(today);
  gridEnd.setDate(today.getDate() + (6 - dayOfWeek));
  const cells = [];
  for (let i = 34; i >= 0; i--) {
    const d = new Date(gridEnd);
    d.setDate(gridEnd.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const isFuture = d.getTime() > today.getTime();
    const entry = byDate[key];
    let envType = 'empty';
    if (entry) {
      if (entry.envs.has('gym') && entry.envs.has('casa')) envType = 'both';
      else if (entry.envs.has('casa')) envType = 'casa';
      else envType = 'gym';
    }
    cells.push({
      date: key,
      dayNum: d.getDate(),
      isToday: key === today.toISOString().slice(0, 10),
      isFuture,
      count: entry?.count || 0,
      sets: entry?.sets || 0,
      envType
    });
  }

  // Sesiones en la semana actual (Lun a Hoy)
  const startOfWeek = new Date(today);
  startOfWeek.setDate(today.getDate() - dayOfWeek);
  const startWeekKey = startOfWeek.toISOString().slice(0, 10);
  const thisWeekCount = (history || []).filter(s => String(s.date || '').slice(0, 10) >= startWeekKey).length;

  // Racha semanal consecutiva (cuántas semanas seguidas entrenó al menos 1 vez)
  let weekStreak = 0;
  for (let w = 0; w < 52; w++) {
    const wStart = new Date(startOfWeek);
    wStart.setDate(startOfWeek.getDate() - w * 7);
    const wEnd = new Date(wStart);
    wEnd.setDate(wStart.getDate() + 6);
    const sKey = wStart.toISOString().slice(0, 10);
    const eKey = wEnd.toISOString().slice(0, 10);
    const hasSess = (history || []).some(s => {
      const k = String(s.date || '').slice(0, 10);
      return k >= sKey && k <= eKey;
    });
    if (hasSess) {
      weekStreak += 1;
    } else if (w === 0) {
      // Si todavía no entrenó esta semana, no cortar la racha hasta revisar la semana anterior
      continue;
    } else {
      break;
    }
  }

  // Promedio sesiones/semana en últimas 4 semanas
  const cutoff28 = new Date(today);
  cutoff28.setDate(today.getDate() - 27);
  const c28Key = cutoff28.toISOString().slice(0, 10);
  const last28Count = (history || []).filter(s => String(s.date || '').slice(0, 10) >= c28Key).length;
  const avgPerWeek = Math.round((last28Count / 4) * 10) / 10;

  return {
    cells,
    thisWeekCount,
    weekStreak,
    avgPerWeek,
    totalSessions: (history || []).length
  };
}

/**
 * Agrupa volumen semanal (kg y series) separando Gym vs Casa.
 */
export function computeWeeklyVolume(history = [], rangeKey = '30') {
  const numWeeks = rangeKey === '7' ? 4 : (rangeKey === '30' ? 6 : (rangeKey === '90' ? 10 : 12));
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const dow = (today.getDay() + 6) % 7;
  const thisMonday = new Date(today);
  thisMonday.setDate(today.getDate() - dow);

  const weeks = [];
  for (let i = numWeeks - 1; i >= 0; i--) {
    const start = new Date(thisMonday);
    start.setDate(thisMonday.getDate() - i * 7);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    const startKey = start.toISOString().slice(0, 10);
    const endKey = end.toISOString().slice(0, 10);
    const label = `${start.getDate()}/${start.getMonth() + 1}`;
    weeks.push({
      startKey,
      endKey,
      label,
      gymKg: 0,
      casaKg: 0,
      gymSets: 0,
      casaSets: 0
    });
  }

  (history || []).forEach(s => {
    const dKey = String(s.date || '').slice(0, 10);
    const bucket = weeks.find(w => dKey >= w.startKey && dKey <= w.endKey);
    if (!bucket) return;
    const isCasa = s.env === 'casa';
    if (isCasa) {
      bucket.casaKg += Number(s.totalVolume) || 0;
      bucket.casaSets += Number(s.completedSets) || 0;
    } else {
      bucket.gymKg += Number(s.totalVolume) || 0;
      bucket.gymSets += Number(s.completedSets) || 0;
    }
  });

  return weeks;
}

/**
 * Obtiene lista de ejercicios con registros numéricos de peso ordenados por cantidad de sesiones.
 */
export function getTrackedExercises(history = []) {
  const counts = {};
  (history || []).forEach(sess => {
    (sess.exercises || []).forEach(ex => {
      const id = resolveExerciseId(ex.libId) || ex.name;
      const lib = EXERCISES_BY_ID[id];
      if (ex.isTimed || lib?.modality === 'isometric') return;
      const hasWeight = (ex.sets || []).some(s => (parseFloat(s.weight) || 0) > 0 && (parseFloat(s.reps) || 0) > 0);
      if (!hasWeight) return;
      if (!counts[id]) {
        counts[id] = { id, name: lib ? lib.name : ex.name, sessions: 0 };
      }
      counts[id].sessions += 1;
    });
  });

  return Object.values(counts).sort((a, b) => b.sessions - a.sessions);
}

/**
 * Evolución de fuerza (1RM Epley y Peso Máximo) para un ejercicio específico.
 */
export function computeExerciseProgression(history = [], exerciseId, rangeKey = 'all') {
  const ranged = filterByRange(history, rangeKey);
  const points = [];

  [...ranged].reverse().forEach(sess => {
    const dateKey = String(sess.date || '').slice(0, 10);
    let maxW = 0;
    let max1RM = 0;
    (sess.exercises || []).forEach(ex => {
      const id = resolveExerciseId(ex.libId) || ex.name;
      if (id !== exerciseId) return;
      (ex.sets || []).forEach(s => {
        const w = parseFloat(String(s.weight ?? '').replace(',', '.')) || 0;
        const r = parseFloat(String(s.reps ?? '').replace(',', '.')) || 0;
        if (w <= 0 || r <= 0) return;
        if (w > maxW) maxW = w;
        const rm = calcEpley1RM(w, r);
        if (rm > max1RM) max1RM = rm;
      });
    });
    if (maxW > 0) {
      points.push({ date: dateKey, maxWeight: maxW, est1RM: max1RM });
    }
  });

  return points;
}

/**
 * Calcula serie de peso corporal + promedio móvil semanal (7 días).
 */
export function computeWeightSeries(weights = [], rangeKey = 'all') {
  const sortedAll = [...(weights || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  // Calcular promedio móvil de 7 días sobre todo el historial para no cortar el inicio del rango
  const withAvg = sortedAll.map((entry, idx) => {
    const curMs = new Date(entry.date + 'T12:00:00').getTime();
    const windowVals = [];
    for (let j = idx; j >= 0; j--) {
      const prevMs = new Date(sortedAll[j].date + 'T12:00:00').getTime();
      if (curMs - prevMs <= 6 * 86400000) {
        windowVals.push(Number(sortedAll[j].kg));
      } else {
        break;
      }
    }
    const avg = windowVals.reduce((acc, v) => acc + v, 0) / Math.max(1, windowVals.length);
    return {
      ...entry,
      kg: Number(entry.kg),
      movingAvg: Math.round(avg * 10) / 10
    };
  });

  const ranged = filterByRange(withAvg, rangeKey, w => w.date);
  return {
    all: withAvg,
    ranged: ranged.length ? ranged : withAvg.slice(-1)
  };
}

/* ============================================================================
   RENDERIZADORES SVG MOBILE-FIRST (viewBox responsivo, 0 desborde en 390px)
   ============================================================================ */

export function renderHeatmapPanelHTML({
  stats,
  staleMuscles,
  metric = 'sets',
  selectedMuscle = null
}) {
  const valuesByMuscle = {};
  let maxValue = 0;
  Object.values(stats).forEach(st => {
    const v = metric === 'freq' ? st.frequency : st.effectiveSets;
    valuesByMuscle[st.id] = v;
    if (v > maxValue) maxValue = v;
  });

  const staleSet = new Set(staleMuscles.map(s => s.id));
  const svgHTML = renderHeatmapSVG({
    valuesByMuscle,
    maxValue,
    selectedMuscle,
    staleSet,
    metricLabel: metric === 'freq' ? 'sesiones' : 'series efectivas'
  });

  const legendHTML = HEATMAP_LEGEND.map(l => `
    <span class="hm-legend-item">
      <span class="hm-legend-swatch" style="background:${l.color};"></span>
      <span>${l.label}</span>
    </span>
  `).join('');

  let detailHTML = `
    <div class="hm-detail-empty">
      Tocá cualquier grupo muscular en el esquema para ver series efectivas, frecuencia y ejercicios más hechos.
    </div>
  `;

  if (selectedMuscle && stats[selectedMuscle]) {
    const st = stats[selectedMuscle];
    const topHTML = st.topExercises.length
      ? st.topExercises.map(t => `<span class="hm-top-chip">${escapeHTML(t.name)} <strong class="tabular">(${t.sets}s)</strong></span>`).join('')
      : '<span class="muted-text">Sin ejercicios registrados en este período.</span>';

    detailHTML = `
      <div class="hm-detail-card">
        <div class="hm-detail-head">
          <strong>${escapeHTML(st.label)}</strong>
          <span class="hm-last-tag ${st.daysSince !== null && st.daysSince >= 10 ? 'warn' : ''}">
            ${formatDaysAgo(st.daysSince)}
          </span>
        </div>
        <div class="hm-detail-stats">
          <div class="stat-tile">
            <div class="stat-tile-label">Series ef.</div>
            <div class="stat-tile-val tabular">${st.effectiveSets}</div>
          </div>
          <div class="stat-tile">
            <div class="stat-tile-label">Sesiones</div>
            <div class="stat-tile-val tabular">${st.frequency}</div>
          </div>
          <div class="stat-tile">
            <div class="stat-tile-label">Última vez</div>
            <div class="stat-tile-val" style="font-size:12.5px;">${st.lastDate ? st.lastDate.slice(5) : '-'}</div>
          </div>
        </div>
        <div class="hm-top-wrap">
          <div class="hm-top-title">Más realizados en el período</div>
          <div class="hm-top-list">${topHTML}</div>
        </div>
      </div>
    `;
  }

  const staleHTML = staleMuscles.length
    ? `
      <div class="stale-alert" role="status">
        <span class="stale-dot" aria-hidden="true"></span>
        <span>
          <strong>Sin estímulo reciente (+10 días):</strong>
          ${staleMuscles.slice(0, 4).map(s => `${escapeHTML(s.label)} (${s.daysSince === null ? 'sin datos' : s.daysSince + 'd'})`).join(', ')}${staleMuscles.length > 4 ? ` y ${staleMuscles.length - 4} más` : ''}.
        </span>
      </div>
    `
    : '';

  return `
    <div class="hm-svg-box">${svgHTML}</div>
    <div class="hm-legend-row">${legendHTML}</div>
    ${detailHTML}
    ${staleHTML}
  `;
}

export function renderWeeklyVolumeChartSVG(weeks, mode = 'kg') {
  const w = 340;
  const h = 165;
  const padL = 36;
  const padR = 10;
  const padT = 16;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const totals = weeks.map(wk => mode === 'sets' ? (wk.gymSets + wk.casaSets) : (wk.gymKg + wk.casaKg));
  const maxVal = Math.max(mode === 'sets' ? 10 : 500, ...totals);

  if (totals.every(v => v === 0)) {
    return `<div class="chart-empty">Guardá sesiones para comparar tu volumen semanal entre Gym y Casa.</div>`;
  }

  const step = plotW / Math.max(1, weeks.length);
  const barW = Math.min(28, Math.max(10, step * 0.56));

  const gridLines = [0, 0.5, 1].map(frac => {
    const y = padT + plotH - frac * plotH;
    const rawVal = Math.round(maxVal * frac);
    const label = mode === 'kg' && rawVal >= 1000 ? `${(rawVal / 1000).toFixed(1)}k` : String(rawVal);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="#242933" stroke-dasharray="3 3"/>
      <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="#8B95A5" font-size="9">${label}</text>
    `;
  }).join('');

  const bars = weeks.map((wk, idx) => {
    const gymV = mode === 'sets' ? wk.gymSets : wk.gymKg;
    const casaV = mode === 'sets' ? wk.casaSets : wk.casaKg;
    const gymH = (gymV / maxVal) * plotH;
    const casaH = (casaV / maxVal) * plotH;
    const x = padL + idx * step + (step - barW) / 2;
    const gymY = padT + plotH - gymH;
    const casaY = gymY - casaH;
    const total = gymV + casaV;
    const topLabel = total > 0
      ? (mode === 'kg' && total >= 1000 ? `${(total / 1000).toFixed(1)}k` : String(total))
      : '';

    return `
      <g>
        ${gymV > 0 ? `<rect x="${x.toFixed(1)}" y="${gymY.toFixed(1)}" width="${barW.toFixed(1)}" height="${gymH.toFixed(1)}" rx="3" fill="#3B82F6"/>` : ''}
        ${casaV > 0 ? `<rect x="${x.toFixed(1)}" y="${casaY.toFixed(1)}" width="${barW.toFixed(1)}" height="${casaH.toFixed(1)}" rx="3" fill="#10B981"/>` : ''}
        ${topLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${Math.max(10, casaY - 4).toFixed(1)}" text-anchor="middle" fill="#CBD5E1" font-size="8.5" font-weight="600">${topLabel}</text>` : ''}
        <text x="${(x + barW / 2).toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="#8B95A5" font-size="8.5">${wk.label}</text>
      </g>
    `;
  }).join('');

  return `
    <svg class="chart-svg" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Gráfico de volumen semanal">
      ${gridLines}
      ${bars}
    </svg>
  `;
}

export function renderStrengthChartSVG(points) {
  if (!points || points.length === 0) {
    return `<div class="chart-empty">Todavía no hay suficientes sesiones con carga para este ejercicio en el período seleccionado.</div>`;
  }

  const w = 340;
  const h = 165;
  const padL = 36;
  const padR = 14;
  const padT = 16;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const allVals = points.flatMap(p => [p.est1RM, p.maxWeight]);
  const minV = Math.max(0, Math.floor(Math.min(...allVals) * 0.9));
  const maxV = Math.ceil(Math.max(...allVals) * 1.08);
  const range = Math.max(5, maxV - minV);

  const getX = idx => points.length === 1 ? padL + plotW / 2 : padL + (idx / (points.length - 1)) * plotW;
  const getY = val => padT + plotH - ((val - minV) / range) * plotH;

  const rmCoords = points.map((p, i) => `${getX(i).toFixed(1)},${getY(p.est1RM).toFixed(1)}`).join(' ');
  const wCoords = points.map((p, i) => `${getX(i).toFixed(1)},${getY(p.maxWeight).toFixed(1)}`).join(' ');

  const grid = [0, 0.5, 1].map(f => {
    const val = Math.round(minV + range * f);
    const y = getY(val);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="#242933" stroke-dasharray="3 3"/>
      <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="#8B95A5" font-size="9">${val}</text>
    `;
  }).join('');

  const xLabels = points.length <= 5
    ? points.map((p, i) => `<text x="${getX(i).toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="#8B95A5" font-size="8.5">${p.date.slice(5)}</text>`).join('')
    : [0, Math.floor(points.length / 2), points.length - 1].map(i =>
        `<text x="${getX(i).toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="#8B95A5" font-size="8.5">${points[i].date.slice(5)}</text>`
      ).join('');

  const dots = points.map((p, i) => `
    <circle cx="${getX(i).toFixed(1)}" cy="${getY(p.est1RM).toFixed(1)}" r="3.4" fill="#F59E0B" stroke="#0B0D10" stroke-width="1.2"/>
    <circle cx="${getX(i).toFixed(1)}" cy="${getY(p.maxWeight).toFixed(1)}" r="3" fill="#3B82F6" stroke="#0B0D10" stroke-width="1.2"/>
  `).join('');

  return `
    <svg class="chart-svg" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Evolución de fuerza 1RM y peso máximo">
      ${grid}
      ${points.length > 1 ? `<polyline fill="none" stroke="#F59E0B" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" points="${rmCoords}"/>` : ''}
      ${points.length > 1 ? `<polyline fill="none" stroke="#3B82F6" stroke-width="2" stroke-dasharray="4 2" stroke-linecap="round" stroke-linejoin="round" points="${wCoords}"/>` : ''}
      ${dots}
      ${xLabels}
    </svg>
  `;
}

export function renderWeightChartSVG(series) {
  if (!series || series.length === 0) {
    return `<div class="chart-empty">Registrá tu peso corporal para ver la tendencia semanal.</div>`;
  }

  const w = 340;
  const h = 155;
  const padL = 38;
  const padR = 14;
  const padT = 16;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const vals = series.flatMap(s => [s.kg, s.movingAvg]);
  const minV = Math.floor((Math.min(...vals) - 0.8) * 10) / 10;
  const maxV = Math.ceil((Math.max(...vals) + 0.8) * 10) / 10;
  const range = Math.max(1, maxV - minV);

  const getX = i => series.length === 1 ? padL + plotW / 2 : padL + (i / (series.length - 1)) * plotW;
  const getY = v => padT + plotH - ((v - minV) / range) * plotH;

  const rawLine = series.map((s, i) => `${getX(i).toFixed(1)},${getY(s.kg).toFixed(1)}`).join(' ');
  const avgLine = series.map((s, i) => `${getX(i).toFixed(1)},${getY(s.movingAvg).toFixed(1)}`).join(' ');

  const grid = [0, 0.5, 1].map(f => {
    const val = minV + range * f;
    const y = getY(val);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="#242933" stroke-dasharray="3 3"/>
      <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="#8B95A5" font-size="9">${val.toFixed(1)}</text>
    `;
  }).join('');

  const xLabels = series.length <= 5
    ? series.map((s, i) => `<text x="${getX(i).toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="#8B95A5" font-size="8.5">${s.date.slice(5)}</text>`).join('')
    : [0, Math.floor(series.length / 2), series.length - 1].map(i =>
        `<text x="${getX(i).toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="#8B95A5" font-size="8.5">${series[i].date.slice(5)}</text>`
      ).join('');

  const dots = series.map((s, i) =>
    `<circle cx="${getX(i).toFixed(1)}" cy="${getY(s.kg).toFixed(1)}" r="2.8" fill="#8B95A5" stroke="#0B0D10" stroke-width="1"/>`
  ).join('');

  return `
    <svg class="chart-svg" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Tendencia de peso corporal y promedio móvil semanal">
      ${grid}
      ${series.length > 1 ? `<polyline fill="none" stroke="#64748B" stroke-width="1.5" stroke-opacity="0.7" points="${rawLine}"/>` : ''}
      ${series.length > 1 ? `<polyline fill="none" stroke="#10B981" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" points="${avgLine}"/>` : ''}
      ${dots}
      ${xLabels}
    </svg>
  `;
}

export function renderMuscleDistributionHTML(stats) {
  const rows = Object.values(stats)
    .sort((a, b) => b.effectiveSets - a.effectiveSets);
  const maxSets = Math.max(1, rows[0]?.effectiveSets || 0);
  const hasAny = rows.some(r => r.effectiveSets > 0);

  if (!hasAny) {
    return `<div class="chart-empty">Completá sesiones para ver el balance de series efectivas por grupo muscular.</div>`;
  }

  return rows.map(r => {
    const pct = Math.round((r.effectiveSets / maxSets) * 100);
    const barColor = pct >= 75 ? '#3B82F6' : (pct >= 40 ? '#10B981' : (pct > 0 ? '#F59E0B' : '#242933'));
    return `
      <div class="dist-row">
        <div class="dist-meta">
          <span class="dist-name">${escapeHTML(r.label)}</span>
          <span class="dist-val tabular">${r.effectiveSets} series · ${r.frequency} ses.</span>
        </div>
        <div class="dist-track">
          <div class="dist-fill" style="width:${Math.max(r.effectiveSets > 0 ? 4 : 0, pct)}%; background:${barColor};"></div>
        </div>
      </div>
    `;
  }).join('');
}

/**
 * Resumen de rendimiento de un perfil para ranking y comparación entre amigos.
 */
export function computeProfileSummary(profileMeta, profileState, rangeKey = '30') {
  const allHistory = profileState?.history || [];
  const ranged = filterByRange(allHistory, rangeKey);
  const distinctDays = new Set(ranged.map(s => String(s.date || '').slice(0, 10)).filter(Boolean));
  const totalSets = ranged.reduce((acc, s) => acc + (Number(s.completedSets) || 0), 0);
  const totalVolume = ranged.reduce((acc, s) => acc + (Number(s.totalVolume) || 0), 0);
  const gymSessions = ranged.filter(s => s.env !== 'casa').length;
  const casaSessions = ranged.filter(s => s.env === 'casa').length;

  const cons = computeConsistency(allHistory);
  const { stats } = computeMuscleMetrics(allHistory, rangeKey);
  const muscleList = Object.values(stats);
  const sortedDesc = [...muscleList].sort((a, b) => b.effectiveSets - a.effectiveSets);
  const sortedAsc = [...muscleList].sort((a, b) => a.effectiveSets - b.effectiveSets);

  const mostTrained = sortedDesc[0] && sortedDesc[0].effectiveSets > 0 ? sortedDesc[0] : null;
  const leastTrained = mostTrained ? sortedAsc[0] : null;
  const prs = computeAllPRs(allHistory);

  return {
    id: profileMeta.id,
    name: profileMeta.name,
    sessions: ranged.length,
    totalAllSessions: allHistory.length,
    gymDays: distinctDays.size,
    gymSessions,
    casaSessions,
    totalSets,
    totalVolume: Math.round(totalVolume),
    weekStreak: cons.weekStreak,
    thisWeekCount: cons.thisWeekCount,
    muscleStats: stats,
    mostTrained,
    leastTrained,
    prs
  };
}

/**
 * Comparativa cara a cara entre dos perfiles (días, volumen, músculos y duelo de PRs).
 */
export function computeFriendComparison(myMeta, myState, friendMeta, friendState, rangeKey = '30') {
  const me = computeProfileSummary(myMeta, myState, rangeKey);
  const friend = computeProfileSummary(friendMeta, friendState, rangeKey);

  // Duelo de PRs: primero ejercicios compartidos, luego los mejores PRs de cada uno
  const myPrMap = new Map(me.prs.map(p => [p.libId || p.name, p]));
  const frPrMap = new Map(friend.prs.map(p => [p.libId || p.name, p]));
  const allKeys = new Set([...myPrMap.keys(), ...frPrMap.keys()]);

  const prDuels = [];
  allKeys.forEach(key => {
    const a = myPrMap.get(key) || null;
    const b = frPrMap.get(key) || null;
    const name = a?.name || b?.name || key;
    const muscle = a?.muscle || b?.muscle || '';
    const my1RM = a?.est1RM || 0;
    const fr1RM = b?.est1RM || 0;
    const shared = !!(a && b);
    let winner = null;
    if (shared) {
      if (my1RM > fr1RM) winner = 'me';
      else if (fr1RM > my1RM) winner = 'friend';
      else winner = 'tie';
    }
    prDuels.push({
      key,
      name,
      muscle,
      shared,
      my1RM,
      myBest: a ? `${a.bestWeight}x${a.bestWeightReps}` : '-',
      friend1RM: fr1RM,
      friendBest: b ? `${b.bestWeight}x${b.bestWeightReps}` : '-',
      winner,
      diffKg: Math.round(Math.abs(my1RM - fr1RM) * 10) / 10
    });
  });

  prDuels.sort((x, y) => {
    if (x.shared !== y.shared) return x.shared ? -1 : 1;
    return Math.max(y.my1RM, y.friend1RM) - Math.max(x.my1RM, x.friend1RM);
  });

  const muscleCompare = HEATMAP_MUSCLES.map(mId => ({
    id: mId,
    label: MUSCLE_LABELS[mId] || mId,
    mySets: me.muscleStats[mId]?.effectiveSets || 0,
    friendSets: friend.muscleStats[mId]?.effectiveSets || 0
  })).sort((a, b) => (b.mySets + b.friendSets) - (a.mySets + a.friendSets));

  return {
    me,
    friend,
    prDuels: prDuels.slice(0, 12),
    muscleCompare
  };
}

function escapeHTML(str) {
  return String(str ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}
