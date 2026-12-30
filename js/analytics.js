/**
 * Motor de analíticas, PRs (1RM Epley), sub-secciones musculares (Pecho/Espalda/Abs),
 * Mapa de Calor, gráficas SVG mobile-first y Radar entretenido de Amigos.
 */
import {
  EXERCISES_BY_ID,
  MUSCLE_GROUPS,
  MUSCLE_LABELS,
  SUB_REGIONS,
  SUB_REGION_LABELS,
  resolveExerciseId
} from '../data/exercises.js';
import { HEATMAP_LEGEND, renderHeatmapSVG } from './svg.js';

const HEATMAP_MUSCLES = MUSCLE_GROUPS.map(m => m.id).filter(id => id !== 'fullbody');
const ALL_SUB_REGION_IDS = Object.values(SUB_REGIONS).flat().map(r => r.id);

export function calcEpley1RM(weight, reps) {
  const w = Number(weight) || 0;
  const r = Number(reps) || 0;
  if (w <= 0 || r <= 0) return 0;
  if (r === 1) return Math.round(w * 10) / 10;
  return Math.round(w * (1 + r / 30) * 10) / 10;
}

export function computeAllPRs(history = []) {
  const map = {};
  (history || []).forEach(sess => {
    const dateShort = String(sess.date || '').slice(0, 10);
    (sess.exercises || []).forEach(ex => {
      const isCustom = String(ex.libId || '').startsWith('custom_');
      const resolvedId = isCustom ? ex.libId : resolveExerciseId(ex.libId);
      const baseLib = EXERCISES_BY_ID[resolveExerciseId(ex.baseLibId || ex.libId)] || null;
      const isTimed = ex.isTimed || (!isCustom && baseLib?.modality === 'isometric');
      if (isTimed) return;

      const key = resolvedId || ex.name;
      if (!map[key]) {
        const primary = ex.primary || baseLib?.primary || 'pecho';
        map[key] = {
          key,
          libId: resolvedId || null,
          name: isCustom ? ex.name : (ex.name || baseLib?.name || 'Ejercicio'),
          primary,
          region: ex.region || baseLib?.region || null,
          muscle: MUSCLE_LABELS[primary] || ex.muscle || 'General',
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
 * Métricas musculares por grupo y por sub-sección (Pecho, Espalda, Abdominales).
 */
export function computeMuscleMetrics(allHistory = [], rangeKey = '30') {
  const ranged = filterByRange(allHistory, rangeKey);
  const stats = {};
  const regionStats = {};

  HEATMAP_MUSCLES.forEach(m => {
    stats[m] = {
      id: m,
      label: MUSCLE_LABELS[m] || m,
      effectiveSets: 0,
      frequency: 0,
      lastDate: null,
      daysSince: null,
      exerciseCounts: {},
      regions: null
    };
  });

  ALL_SUB_REGION_IDS.forEach(rid => {
    regionStats[rid] = {
      id: rid,
      label: SUB_REGION_LABELS[rid] || rid,
      effectiveSets: 0,
      frequency: 0,
      lastDate: null,
      daysSince: null
    };
  });

  // Helper para resolver metadatos musculares tanto de catálogo como de ejercicios renombrados
  const resolveMeta = ex => {
    const lib = EXERCISES_BY_ID[resolveExerciseId(ex.baseLibId || ex.libId)] || null;
    const primary = ex.primary || lib?.primary || null;
    if (!primary) return null;
    return {
      name: ex.name || lib?.name || 'Ejercicio',
      primary,
      region: ex.region || lib?.region || null,
      secondary: lib?.secondary || []
    };
  };

  // 1) Última vez entrenado (todo el historial)
  (allHistory || []).forEach(sess => {
    const dStr = String(sess.date || '').slice(0, 10);
    (sess.exercises || []).forEach(ex => {
      const meta = resolveMeta(ex);
      if (!meta || (ex.sets || []).length === 0) return;

      const touch = m => {
        if (!stats[m]) return;
        if (!stats[m].lastDate || dStr > stats[m].lastDate) stats[m].lastDate = dStr;
      };
      if (meta.primary !== 'fullbody') touch(meta.primary);
      (meta.secondary || []).forEach(touch);

      if (meta.region && regionStats[meta.region]) {
        if (!regionStats[meta.region].lastDate || dStr > regionStats[meta.region].lastDate) {
          regionStats[meta.region].lastDate = dStr;
        }
      }
    });
  });

  // 2) Series efectivas, frecuencia y top ejercicios dentro del rango
  ranged.forEach(sess => {
    const touchedMuscles = new Set();
    const touchedRegions = new Set();

    (sess.exercises || []).forEach(ex => {
      const meta = resolveMeta(ex);
      if (!meta) return;
      const setsCount = (ex.sets || []).length;
      if (setsCount === 0) return;

      if (meta.primary !== 'fullbody' && stats[meta.primary]) {
        stats[meta.primary].effectiveSets += setsCount * 1.0;
        touchedMuscles.add(meta.primary);
        stats[meta.primary].exerciseCounts[meta.name] = (stats[meta.primary].exerciseCounts[meta.name] || 0) + setsCount;
      }

      if (meta.region && regionStats[meta.region]) {
        regionStats[meta.region].effectiveSets += setsCount * 1.0;
        touchedRegions.add(meta.region);
      }

      (meta.secondary || []).forEach(sec => {
        if (!stats[sec]) return;
        stats[sec].effectiveSets += setsCount * 0.5;
        touchedMuscles.add(sec);
        if (meta.primary === 'fullbody') {
          stats[sec].exerciseCounts[meta.name] = (stats[sec].exerciseCounts[meta.name] || 0) + setsCount;
        }
      });
    });

    touchedMuscles.forEach(m => { stats[m].frequency += 1; });
    touchedRegions.forEach(r => { regionStats[r].frequency += 1; });
  });

  ALL_SUB_REGION_IDS.forEach(rid => {
    regionStats[rid].effectiveSets = Math.round(regionStats[rid].effectiveSets * 10) / 10;
    regionStats[rid].daysSince = daysBetweenDates(regionStats[rid].lastDate);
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

    if (SUB_REGIONS[m]) {
      st.regions = SUB_REGIONS[m].map(def => ({
        ...def,
        ...(regionStats[def.id] || { effectiveSets: 0, frequency: 0, daysSince: null })
      }));
    }

    if (hasAnyHistory && (st.daysSince === null || st.daysSince >= 10)) {
      staleMuscles.push({
        id: m,
        label: st.label,
        daysSince: st.daysSince,
        urgent: st.daysSince === null || st.daysSince >= 14
      });
    }
  });

  return { stats, regionStats, staleMuscles };
}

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

  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const dayOfWeek = (today.getDay() + 6) % 7;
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

  const startOfWeek = new Date(today);
  startOfWeek.setDate(today.getDate() - dayOfWeek);
  const startWeekKey = startOfWeek.toISOString().slice(0, 10);
  const thisWeekCount = (history || []).filter(s => String(s.date || '').slice(0, 10) >= startWeekKey).length;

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
    if (hasSess) weekStreak += 1;
    else if (w === 0) continue;
    else break;
  }

  const cutoff28 = new Date(today);
  cutoff28.setDate(today.getDate() - 27);
  const c28Key = cutoff28.toISOString().slice(0, 10);
  const last28Count = (history || []).filter(s => String(s.date || '').slice(0, 10) >= c28Key).length;
  const avgPerWeek = Math.round((last28Count / 4) * 10) / 10;

  // Días desde última sesión
  let lastSessionDate = null;
  (history || []).forEach(s => {
    const dStr = String(s.date || '').slice(0, 10);
    if (dStr && (!lastSessionDate || dStr > lastSessionDate)) lastSessionDate = dStr;
  });

  return {
    cells,
    thisWeekCount,
    weekStreak,
    avgPerWeek,
    totalSessions: (history || []).length,
    daysSinceLastSession: daysBetweenDates(lastSessionDate)
  };
}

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
    weeks.push({
      startKey: start.toISOString().slice(0, 10),
      endKey: end.toISOString().slice(0, 10),
      label: `${start.getDate()}/${start.getMonth() + 1}`,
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
    if (s.env === 'casa') {
      bucket.casaKg += Number(s.totalVolume) || 0;
      bucket.casaSets += Number(s.completedSets) || 0;
    } else {
      bucket.gymKg += Number(s.totalVolume) || 0;
      bucket.gymSets += Number(s.completedSets) || 0;
    }
  });

  return weeks;
}

export function getTrackedExercises(history = []) {
  const counts = {};
  (history || []).forEach(sess => {
    (sess.exercises || []).forEach(ex => {
      const isCustom = String(ex.libId || '').startsWith('custom_');
      const id = isCustom ? ex.libId : (resolveExerciseId(ex.libId) || ex.name);
      const lib = !isCustom ? EXERCISES_BY_ID[id] : null;
      if (ex.isTimed || lib?.modality === 'isometric') return;
      const hasWeight = (ex.sets || []).some(s => (parseFloat(s.weight) || 0) > 0 && (parseFloat(s.reps) || 0) > 0);
      if (!hasWeight) return;
      if (!counts[id]) counts[id] = { id, name: isCustom ? ex.name : (lib ? lib.name : ex.name), sessions: 0 };
      counts[id].sessions += 1;
    });
  });

  return Object.values(counts).sort((a, b) => b.sessions - a.sessions);
}

export function computeExerciseProgression(history = [], exerciseId, rangeKey = 'all') {
  const ranged = filterByRange(history, rangeKey);
  const points = [];

  [...ranged].reverse().forEach(sess => {
    const dateKey = String(sess.date || '').slice(0, 10);
    let maxW = 0;
    let max1RM = 0;
    (sess.exercises || []).forEach(ex => {
      const isCustom = String(ex.libId || '').startsWith('custom_');
      const id = isCustom ? ex.libId : (resolveExerciseId(ex.libId) || ex.name);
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
    if (maxW > 0) points.push({ date: dateKey, maxWeight: maxW, est1RM: max1RM });
  });

  return points;
}

export function computeWeightSeries(weights = [], rangeKey = 'all') {
  const sortedAll = [...(weights || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const withAvg = sortedAll.map((entry, idx) => {
    const curMs = new Date(entry.date + 'T12:00:00').getTime();
    const windowVals = [];
    for (let j = idx; j >= 0; j--) {
      const prevMs = new Date(sortedAll[j].date + 'T12:00:00').getTime();
      if (curMs - prevMs <= 6 * 86400000) windowVals.push(Number(sortedAll[j].kg));
      else break;
    }
    const avg = windowVals.reduce((acc, v) => acc + v, 0) / Math.max(1, windowVals.length);
    return { ...entry, kg: Number(entry.kg), movingAvg: Math.round(avg * 10) / 10 };
  });

  const ranged = filterByRange(withAvg, rangeKey, w => w.date);
  return {
    all: withAvg,
    ranged: ranged.length ? ranged : withAvg.slice(-1)
  };
}

/* ============================================================================
   RENDERIZADORES SVG MOBILE-FIRST
   ============================================================================ */
export function renderHeatmapPanelHTML({
  stats,
  regionStats = {},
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

  const regionValues = {};
  let maxRegionValue = 0;
  Object.values(regionStats).forEach(r => {
    const v = metric === 'freq' ? r.frequency : r.effectiveSets;
    regionValues[r.id] = v;
    if (v > maxRegionValue) maxRegionValue = v;
  });

  const staleSet = new Set(staleMuscles.map(s => s.id));
  const svgHTML = renderHeatmapSVG({
    valuesByMuscle,
    regionValues,
    maxValue,
    maxRegionValue,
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
      Tocá cualquier grupo muscular en el esquema para ver series efectivas, sub-secciones y ejercicios más realizados.
    </div>
  `;

  if (selectedMuscle && stats[selectedMuscle]) {
    const st = stats[selectedMuscle];
    const topHTML = st.topExercises.length
      ? st.topExercises.map(t => `<span class="hm-top-chip">${escapeHTML(t.name)} <strong class="tabular">(${t.sets}s)</strong></span>`).join('')
      : '<span class="muted-text">Sin ejercicios registrados en este período.</span>';

    const subRegionsHTML = st.regions
      ? `
        <div class="subregion-mini-grid">
          ${st.regions.map(r => `
            <div class="stat-tile">
              <div class="stat-tile-label">${escapeHTML(r.label)}</div>
              <div class="stat-tile-val tabular" style="font-size:14px;">${metric === 'freq' ? `${r.frequency} ses.` : `${r.effectiveSets} s`}</div>
            </div>
          `).join('')}
        </div>
      `
      : '';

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
        ${subRegionsHTML}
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
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3"/>
      <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--text-secondary)" font-size="9">${label}</text>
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
        ${topLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${Math.max(10, casaY - 4).toFixed(1)}" text-anchor="middle" fill="var(--text-primary)" font-size="8.5" font-weight="600">${topLabel}</text>` : ''}
        <text x="${(x + barW / 2).toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="var(--text-secondary)" font-size="8.5">${wk.label}</text>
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
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3"/>
      <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--text-secondary)" font-size="9">${val}</text>
    `;
  }).join('');

  const xLabels = points.length <= 5
    ? points.map((p, i) => `<text x="${getX(i).toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="var(--text-secondary)" font-size="8.5">${p.date.slice(5)}</text>`).join('')
    : [0, Math.floor(points.length / 2), points.length - 1].map(i =>
        `<text x="${getX(i).toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="var(--text-secondary)" font-size="8.5">${points[i].date.slice(5)}</text>`
      ).join('');

  const dots = points.map((p, i) => `
    <circle cx="${getX(i).toFixed(1)}" cy="${getY(p.est1RM).toFixed(1)}" r="3.4" fill="#F59E0B" stroke="var(--bg-card)" stroke-width="1.2"/>
    <circle cx="${getX(i).toFixed(1)}" cy="${getY(p.maxWeight).toFixed(1)}" r="3" fill="#3B82F6" stroke="var(--bg-card)" stroke-width="1.2"/>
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
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3"/>
      <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--text-secondary)" font-size="9">${val.toFixed(1)}</text>
    `;
  }).join('');

  const xLabels = series.length <= 5
    ? series.map((s, i) => `<text x="${getX(i).toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="var(--text-secondary)" font-size="8.5">${s.date.slice(5)}</text>`).join('')
    : [0, Math.floor(series.length / 2), series.length - 1].map(i =>
        `<text x="${getX(i).toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="var(--text-secondary)" font-size="8.5">${series[i].date.slice(5)}</text>`
      ).join('');

  const dots = series.map((s, i) =>
    `<circle cx="${getX(i).toFixed(1)}" cy="${getY(s.kg).toFixed(1)}" r="2.8" fill="var(--text-secondary)" stroke="var(--bg-card)" stroke-width="1"/>`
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

/**
 * Distribución de volumen por grupo muscular con desglose por secciones
 * para Pecho (Superior/Medio/Inferior), Espalda (Dorsales/Media/Lumbar) y Abdominales (Superior/Inferior/Oblicuos).
 */
export function renderMuscleDistributionHTML(stats) {
  const rows = Object.values(stats)
    .sort((a, b) => b.effectiveSets - a.effectiveSets);
  const maxSets = Math.max(1, rows[0]?.effectiveSets || 0);
  const hasAny = rows.some(r => r.effectiveSets > 0);

  if (!hasAny) {
    return `<div class="chart-empty">Completá sesiones para ver el balance de series efectivas por grupo y sección muscular.</div>`;
  }

  return rows.map(r => {
    const pct = Math.round((r.effectiveSets / maxSets) * 100);
    const barColor = pct >= 75 ? '#3B82F6' : (pct >= 40 ? '#10B981' : (pct > 0 ? '#F59E0B' : '#242933'));

    let subHTML = '';
    if (r.regions && r.regions.length) {
      const subMax = Math.max(1, ...r.regions.map(sr => sr.effectiveSets));
      subHTML = `
        <div class="dist-subregions">
          ${r.regions.map(sr => {
            const subPct = Math.round((sr.effectiveSets / subMax) * 100);
            return `
              <div class="dist-sub-item">
                <div class="dist-sub-meta">
                  <span>${escapeHTML(sr.label)}</span>
                  <span class="tabular">${sr.effectiveSets}s</span>
                </div>
                <div class="dist-sub-track">
                  <div class="dist-sub-fill" style="width:${sr.effectiveSets > 0 ? Math.max(8, subPct) : 0}%; background:${barColor};"></div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    }

    return `
      <div class="dist-row">
        <div class="dist-meta">
          <span class="dist-name">${escapeHTML(r.label)}</span>
          <span class="dist-val tabular">${r.effectiveSets} series · ${r.frequency} ses.</span>
        </div>
        <div class="dist-track">
          <div class="dist-fill" style="width:${Math.max(r.effectiveSets > 0 ? 4 : 0, pct)}%; background:${barColor};"></div>
        </div>
        ${subHTML}
      </div>
    `;
  }).join('');
}

/* ============================================================================
   AMIGOS: RESUMEN, COMPARACIÓN CARA A CARA Y RADAR ENTRETENIDO DE PIQUES
   ============================================================================ */
export function computeProfileSummary(profileMeta, profileState, rangeKey = '30') {
  const allHistory = profileState?.history || [];
  const ranged = filterByRange(allHistory, rangeKey);
  const distinctDays = new Set(ranged.map(s => String(s.date || '').slice(0, 10)).filter(Boolean));
  const totalSets = ranged.reduce((acc, s) => acc + (Number(s.completedSets) || 0), 0);
  const totalVolume = ranged.reduce((acc, s) => acc + (Number(s.totalVolume) || 0), 0);
  const gymSessions = ranged.filter(s => s.env !== 'casa').length;
  const casaSessions = ranged.filter(s => s.env === 'casa').length;

  const cons = computeConsistency(allHistory);
  const { stats, regionStats } = computeMuscleMetrics(allHistory, rangeKey);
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
    daysSinceLastSession: cons.daysSinceLastSession,
    muscleStats: stats,
    regionStats,
    mostTrained,
    leastTrained,
    prs
  };
}

export function computeFriendComparison(myMeta, myState, friendMeta, friendState, rangeKey = '30') {
  const me = computeProfileSummary(myMeta, myState, rangeKey);
  const friend = computeProfileSummary(friendMeta, friendState, rangeKey);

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

  const sectionCompare = Object.values(SUB_REGIONS).flat().map(sr => ({
    id: sr.id,
    label: sr.fullLabel,
    mySets: me.regionStats[sr.id]?.effectiveSets || 0,
    friendSets: friend.regionStats[sr.id]?.effectiveSets || 0
  })).filter(x => x.mySets > 0 || x.friendSets > 0);

  return {
    me,
    friend,
    prDuels: prDuels.slice(0, 12),
    muscleCompare,
    sectionCompare
  };
}

/**
 * Genera el Radar del Grupo: novedades reales y chicanas amigables basadas en datos reales.
 * Ejemplo: "Lucas hace 18 días que no entrena cuádriceps ni isquios."
 */
export function computeFriendsFeed(groupSummaries = [], rangeKey = '30') {
  const items = [];
  const periodLabel = rangeKey === '30' ? 'en los últimos 30 días' : 'en total';

  if (groupSummaries.length === 0) return { items, shareText: '' };

  // 1) Alertas de pierna y grupos olvidados por cada integrante
  groupSummaries.forEach(({ summary: s }) => {
    if (s.totalAllSessions === 0) {
      items.push({
        type: 'warn',
        tag: 'Sin debut',
        text: `${s.name} todavía no registró ningún entrenamiento.`
      });
      return;
    }

    const quadD = s.muscleStats.cuadriceps?.daysSince;
    const isqD = s.muscleStats.isquios?.daysSince;
    const quadMissing = quadD === null || quadD >= 10;
    const isqMissing = isqD === null || isqD >= 10;

    if (quadMissing && isqMissing) {
      if (quadD !== null && isqD !== null) {
        const minDays = Math.min(quadD, isqD);
        items.push({
          type: 'roast',
          tag: 'Día de pierna',
          text: `${s.name} hace ${minDays} días que no entrena cuádriceps ni isquios.`
        });
      } else {
        const sesTxt = s.totalAllSessions === 1 ? '1 sesión guardada' : `${s.totalAllSessions} sesiones guardadas`;
        items.push({
          type: 'roast',
          tag: 'Día de pierna',
          text: `${s.name} tiene ${sesTxt} y todavía no entrenó cuádriceps ni isquios.`
        });
      }
    } else {
      // Buscar otros músculos olvidados (>=12 días) entre los grupos principales
      const neglected = ['pecho', 'espalda', 'hombros', 'cuadriceps', 'isquios', 'gluteos', 'core', 'gemelos']
        .map(id => s.muscleStats[id])
        .filter(m => m && (m.daysSince === null || m.daysSince >= 12))
        .sort((a, b) => (b.daysSince ?? 999) - (a.daysSince ?? 999));

      if (neglected.length >= 2) {
        const a = neglected[0];
        const b = neglected[1];
        if (a.daysSince !== null && b.daysSince !== null) {
          items.push({
            type: 'roast',
            tag: 'Olvidados',
            text: `${s.name} hace más de ${Math.min(a.daysSince, b.daysSince)} días que no entrena ${a.label.toLowerCase()} ni ${b.label.toLowerCase()}.`
          });
        } else {
          items.push({
            type: 'roast',
            tag: 'Olvidados',
            text: `${s.name} todavía tiene en cero ${a.label.toLowerCase()} y ${b.label.toLowerCase()}.`
          });
        }
      } else if (neglected.length === 1) {
        const a = neglected[0];
        items.push({
          type: 'roast',
          tag: 'Olvidado',
          text: a.daysSince !== null
            ? `${s.name} lleva ${a.daysSince} días sin entrenar ${a.label.toLowerCase()}.`
            : `${s.name} todavía no registró series de ${a.label.toLowerCase()}.`
        });
      }
    }

    // Sub-sección olvidada dentro de un músculo que SÍ entrena mucho
    if ((s.muscleStats.pecho?.effectiveSets || 0) >= 6 && (s.regionStats.pecho_superior?.effectiveSets || 0) === 0) {
      items.push({
        type: 'info',
        tag: 'Sección',
        text: `${s.name} metió ${s.muscleStats.pecho.effectiveSets} series de pecho pero 0 de pecho superior.`
      });
    } else if ((s.muscleStats.espalda?.effectiveSets || 0) >= 6 && (s.regionStats.espalda_lumbar?.effectiveSets || 0) === 0) {
      items.push({
        type: 'info',
        tag: 'Sección',
        text: `${s.name} metió ${s.muscleStats.espalda.effectiveSets} series de espalda pero dejó la zona lumbar en cero.`
      });
    } else if ((s.muscleStats.core?.effectiveSets || 0) >= 6 && (s.regionStats.core_oblicuos?.effectiveSets || 0) === 0) {
      items.push({
        type: 'info',
        tag: 'Sección',
        text: `${s.name} entrenó abdominales pero todavía no hizo oblicuos.`
      });
    }

    // Inactividad general
    if (s.daysSinceLastSession !== null && s.daysSinceLastSession >= 7) {
      items.push({
        type: 'warn',
        tag: 'Desaparecido',
        text: `${s.name} hace ${s.daysSinceLastSession} días que no registra una sesión.`
      });
    }
  });

  // 2) Liderazgo, empates y rachas
  if (groupSummaries.length >= 2) {
    const first = groupSummaries[0].summary;
    const second = groupSummaries[1].summary;
    if (first.gymDays > 0 && first.gymDays === second.gymDays) {
      const dTxt = first.gymDays === 1 ? '1 día entrenado' : `${first.gymDays} días entrenados`;
      items.push({
        type: 'leader',
        tag: 'Empate',
        text: `${first.name} y ${second.name} están empatados con ${dTxt} ${periodLabel}: el próximo entreno desempata.`
      });
    } else if (first.gymDays > 0) {
      const diffDays = first.gymDays - second.gymDays;
      const dTxt = first.gymDays === 1 ? '1 día entrenado' : `${first.gymDays} días entrenados`;
      items.push({
        type: 'leader',
        tag: 'Puntero',
        text: `${first.name} lidera el grupo con ${dTxt} ${periodLabel} (+${diffDays} sobre ${second.name}).`
      });
    }

    // Especialista en volumen del grupo
    const byVol = [...groupSummaries].sort((a, b) => b.summary.totalVolume - a.summary.totalVolume);
    if (byVol[0].summary.totalVolume > 0 && byVol[0].summary.mostTrained) {
      const top = byVol[0].summary;
      items.push({
        type: 'info',
        tag: 'Foco fuerte',
        text: `${top.name} movió ${top.totalVolume.toLocaleString('es-AR')} kg ${periodLabel}, con foco principal en ${top.mostTrained.label.toLowerCase()} (${top.mostTrained.effectiveSets}s).`
      });
    }
  }

  // Limitar a las 6 novedades más jugosas priorizando roasts y empates/punteros
  const priority = { roast: 0, leader: 1, warn: 2, info: 3 };
  items.sort((a, b) => (priority[a.type] ?? 9) - (priority[b.type] ?? 9));
  const finalItems = items.slice(0, 6);

  const shareLines = [
    `Resumen del grupo (${rangeKey === '30' ? 'Últimos 30 días' : 'Histórico'}):`,
    ...groupSummaries.map((g, i) => `#${i + 1} ${g.summary.name}: ${g.summary.gymDays} días · ${g.summary.totalSets} series · ${g.summary.totalVolume} kg`),
    '',
    ...finalItems.slice(0, 3).map(it => `- ${it.text}`)
  ];

  return {
    items: finalItems,
    shareText: shareLines.join('\n')
  };
}

/* ============================================================================
   PERFIL DE ENTRENO (DESCRIPCIONES REALES) Y GRÁFICOS EXTRA (AMIGOS + PROGRESO)
   ============================================================================ */
const WEEKDAY_FULL_PLURAL = ['los lunes', 'los martes', 'los miércoles', 'los jueves', 'los viernes', 'los sábados', 'los domingos'];
const WEEKDAY_SHORT = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

/**
 * Genera descripciones reales del perfil de entrenamiento de un usuario según sus datos.
 * Ej: "No le gusta entrenar los viernes", "Suele poner mucho peso y pocas reps", "Nunca hizo un ejercicio isométrico".
 */
export function computeProfileTraits(profileState) {
  const history = profileState?.history || [];
  if (history.length === 0) {
    return ['Todavía no registró entrenamientos para armar su perfil.'];
  }

  const traits = [];
  const weekdayCounts = [0, 0, 0, 0, 0, 0, 0]; // 0=Lun .. 6=Dom
  let weightedSets = 0;
  let totalReps = 0;
  let isoCount = 0;
  let gymCount = 0;
  let casaCount = 0;
  let durSum = 0;
  let durCount = 0;
  const exFreq = {};

  history.forEach(sess => {
    const d = new Date(sess.date);
    if (!Number.isNaN(d.getTime())) {
      const idx = (d.getDay() + 6) % 7;
      weekdayCounts[idx] += 1;
    }
    if (sess.env === 'casa') casaCount += 1;
    else gymCount += 1;

    if (sess.durationSec && sess.durationSec >= 300) {
      durSum += sess.durationSec;
      durCount += 1;
    }

    (sess.exercises || []).forEach(ex => {
      const lib = EXERCISES_BY_ID[resolveExerciseId(ex.baseLibId || ex.libId)];
      const isIso = ex.isTimed || lib?.modality === 'isometric';
      if (isIso) {
        isoCount += 1;
      } else {
        (ex.sets || []).forEach(st => {
          const w = parseFloat(st.weight) || 0;
          const r = parseFloat(st.reps) || 0;
          if (w > 0 && r > 0) {
            weightedSets += 1;
            totalReps += r;
          }
        });
      }
      const exName = ex.name || lib?.name;
      if (exName) exFreq[exName] = (exFreq[exName] || 0) + 1;
    });
  });

  // 1) Estilo de carga y repeticiones
  if (weightedSets >= 3) {
    const avgReps = totalReps / weightedSets;
    if (avgReps <= 7.5) {
      traits.push(`Suele poner mucho peso y pocas reps (prom. ${avgReps.toFixed(1)} reps).`);
    } else if (avgReps >= 13) {
      traits.push(`Prefiere altas repeticiones y bombeo (prom. ${avgReps.toFixed(1)} reps).`);
    } else {
      traits.push(`Clásico de hipertrofia: promedia ${avgReps.toFixed(1)} reps por serie.`);
    }
  }

  // 2) Hábito por día de la semana (días evitados o favoritos)
  if (history.length >= 3) {
    // Priorizar detectar viernes/lunes evitados si tiene 0 sesiones en días hábiles
    const workdaysZero = [4, 0, 2, 1, 3].filter(i => weekdayCounts[i] === 0);
    if (workdaysZero.length > 0 && workdaysZero.length <= 3) {
      traits.push(`No le gusta entrenar ${WEEKDAY_FULL_PLURAL[workdaysZero[0]]}.`);
    } else {
      const maxDayCount = Math.max(...weekdayCounts);
      const favIdx = weekdayCounts.indexOf(maxDayCount);
      if (maxDayCount >= 2) {
        traits.push(`Su día más fijo para entrenar son ${WEEKDAY_FULL_PLURAL[favIdx]}.`);
      }
    }
  }

  // 3) Isométricos
  if (isoCount === 0) {
    traits.push('Nunca hizo un ejercicio isométrico.');
  } else if (isoCount >= 3) {
    traits.push(`Incluye isométricos seguido (${isoCount} veces).`);
  }

  // 4) Balance tren superior vs piernas
  const { stats } = computeMuscleMetrics(history, 'all');
  const upperSets = (stats.pecho?.effectiveSets || 0) + (stats.espalda?.effectiveSets || 0) +
    (stats.hombros?.effectiveSets || 0) + (stats.biceps?.effectiveSets || 0) + (stats.triceps?.effectiveSets || 0);
  const legSets = (stats.cuadriceps?.effectiveSets || 0) + (stats.isquios?.effectiveSets || 0) +
    (stats.gluteos?.effectiveSets || 0) + (stats.gemelos?.effectiveSets || 0);
  const totalMuscleSets = upperSets + legSets;
  if (totalMuscleSets >= 4) {
    const legRatio = legSets / totalMuscleSets;
    if (legRatio < 0.15) traits.push('Prioriza casi todo en tren superior.');
    else if (legRatio >= 0.36) traits.push('No negocia nunca el día de pierna.');
  }

  // 5) Entorno o duración o ejercicio favorito
  if (history.length >= 3 && casaCount === 0) {
    traits.push('100% gimnasio comercial, cero sesiones en casa.');
  } else if (casaCount >= 2 && gymCount >= 2) {
    traits.push('Híbrido real: alterna gimnasio y entrenos en casa.');
  } else if (durCount >= 2) {
    const avgMin = Math.round(durSum / durCount / 60);
    if (avgMin >= 65) traits.push(`Sesiones maratónicas: promedia ${avgMin} min.`);
    else if (avgMin <= 35) traits.push(`Entrenos rápidos y al grano (prom. ${avgMin} min).`);
  }

  const favEx = Object.entries(exFreq).sort((a, b) => b[1] - a[1])[0];
  if (favEx && favEx[1] >= 2 && traits.length < 4) {
    traits.push(`Su ejercicio más repetido es ${favEx[0]}.`);
  }

  return traits.slice(0, 4);
}

/**
 * Gráfico Radar SVG de 6 ejes comparando balance muscular: Vos (azul) vs Amigo (verde).
 */
export function renderFriendRadarSVG(meSummary, friendSummary) {
  const axes = [
    { label: 'Pecho', get: s => s.muscleStats.pecho?.effectiveSets || 0 },
    { label: 'Espalda', get: s => s.muscleStats.espalda?.effectiveSets || 0 },
    { label: 'Hombros', get: s => s.muscleStats.hombros?.effectiveSets || 0 },
    { label: 'Brazos', get: s => (s.muscleStats.biceps?.effectiveSets || 0) + (s.muscleStats.triceps?.effectiveSets || 0) },
    { label: 'Piernas', get: s => (s.muscleStats.cuadriceps?.effectiveSets || 0) + (s.muscleStats.isquios?.effectiveSets || 0) + (s.muscleStats.gluteos?.effectiveSets || 0) },
    { label: 'Abs', get: s => s.muscleStats.core?.effectiveSets || 0 }
  ];

  const myVals = axes.map(a => a.get(meSummary));
  const frVals = axes.map(a => a.get(friendSummary));
  const maxVal = Math.max(1, ...myVals, ...frVals);

  if (myVals.every(v => v === 0) && frVals.every(v => v === 0)) {
    return `<div class="chart-empty">Cuando alguno registre entrenamientos aparecerá el radar muscular comparativo.</div>`;
  }

  const cx = 160;
  const cy = 96;
  const rMax = 64;
  const n = axes.length;
  const pt = (idx, frac) => {
    const ang = -Math.PI / 2 + (idx * 2 * Math.PI) / n;
    return [cx + Math.cos(ang) * rMax * frac, cy + Math.sin(ang) * rMax * frac];
  };

  const rings = [0.33, 0.66, 1].map(f => {
    const pts = axes.map((_, i) => pt(i, f).map(v => v.toFixed(1)).join(',')).join(' ');
    return `<polygon points="${pts}" fill="none" stroke="var(--border)" stroke-width="1"/>`;
  }).join('');

  const spokes = axes.map((ax, i) => {
    const [x2, y2] = pt(i, 1);
    const [lx, ly] = pt(i, 1.24);
    return `
      <line x1="${cx}" y1="${cy}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="var(--border)" stroke-width="0.9"/>
      <text x="${lx.toFixed(1)}" y="${(ly + 3).toFixed(1)}" text-anchor="middle" fill="var(--text-secondary)" font-size="9.5" font-weight="700">${ax.label}</text>
    `;
  }).join('');

  const polyPts = vals => vals.map((v, i) => pt(i, Math.max(0.06, v / maxVal)).map(n2 => n2.toFixed(1)).join(',')).join(' ');

  return `
    <svg class="chart-svg" viewBox="0 0 320 192" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Radar comparativo de balance muscular">
      ${rings}
      ${spokes}
      <polygon points="${polyPts(myVals)}" fill="#3B82F6" fill-opacity="0.26" stroke="#3B82F6" stroke-width="2"/>
      <polygon points="${polyPts(frVals)}" fill="#10B981" fill-opacity="0.24" stroke="#10B981" stroke-width="2"/>
    </svg>
  `;
}

/**
 * Gráfico de barras agrupadas: Volumen semanal comparativo Vos vs Amigo (últimas 6 semanas).
 */
export function renderFriendWeeklyCompareSVG(myHistory = [], friendHistory = [], rangeKey = '30') {
  const myWeeks = computeWeeklyVolume(myHistory, rangeKey === 'all' ? '90' : '30').slice(-6);
  const frWeeks = computeWeeklyVolume(friendHistory, rangeKey === 'all' ? '90' : '30').slice(-6);

  const myTotals = myWeeks.map(w => w.gymKg + w.casaKg);
  const frTotals = frWeeks.map(w => w.gymKg + w.casaKg);
  const maxVal = Math.max(500, ...myTotals, ...frTotals);

  if (myTotals.every(v => v === 0) && frTotals.every(v => v === 0)) {
    return `<div class="chart-empty">Sin volumen semanal registrado todavía para comparar.</div>`;
  }

  const w = 340;
  const h = 158;
  const padL = 36;
  const padR = 10;
  const padT = 14;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const step = plotW / myWeeks.length;
  const barW = Math.min(14, Math.max(7, step * 0.28));

  const grid = [0, 0.5, 1].map(f => {
    const y = padT + plotH - f * plotH;
    const raw = Math.round(maxVal * f);
    const lbl = raw >= 1000 ? `${(raw / 1000).toFixed(1)}k` : String(raw);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3"/>
      <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--text-secondary)" font-size="9">${lbl}</text>
    `;
  }).join('');

  const groups = myWeeks.map((wk, i) => {
    const v1 = myTotals[i];
    const v2 = frTotals[i];
    const h1 = (v1 / maxVal) * plotH;
    const h2 = (v2 / maxVal) * plotH;
    const cx = padL + i * step + step / 2;
    return `
      <g>
        ${v1 > 0 ? `<rect x="${(cx - barW - 1.5).toFixed(1)}" y="${(padT + plotH - h1).toFixed(1)}" width="${barW.toFixed(1)}" height="${h1.toFixed(1)}" rx="2.5" fill="#3B82F6"/>` : ''}
        ${v2 > 0 ? `<rect x="${(cx + 1.5).toFixed(1)}" y="${(padT + plotH - h2).toFixed(1)}" width="${barW.toFixed(1)}" height="${h2.toFixed(1)}" rx="2.5" fill="#10B981"/>` : ''}
        <text x="${cx.toFixed(1)}" y="${h - 7}" text-anchor="middle" fill="var(--text-secondary)" font-size="8.5">${wk.label}</text>
      </g>
    `;
  }).join('');

  return `
    <svg class="chart-svg" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Volumen semanal comparativo">
      ${grid}
      ${groups}
    </svg>
  `;
}

/**
 * Gráfico de barras Lun–Dom: muestra qué días de la semana entrena cada uno (solo o comparativo).
 */
export function renderWeekdayChartSVG(myHistory = [], friendHistory = null) {
  const countDays = hist => {
    const arr = [0, 0, 0, 0, 0, 0, 0];
    (hist || []).forEach(s => {
      const d = new Date(s.date);
      if (!Number.isNaN(d.getTime())) arr[(d.getDay() + 6) % 7] += 1;
    });
    return arr;
  };

  const c1 = countDays(myHistory);
  const c2 = friendHistory ? countDays(friendHistory) : null;
  const maxVal = Math.max(1, ...c1, ...(c2 || [0]));

  if (c1.every(v => v === 0) && (!c2 || c2.every(v => v === 0))) {
    return `<div class="chart-empty">Registrá entrenamientos para ver qué días de la semana entrenás más.</div>`;
  }

  const w = 340;
  const h = 136;
  const padL = 24;
  const padR = 10;
  const padT = 16;
  const padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const step = plotW / 7;

  const grid = [0, 1].map(f => {
    const y = padT + plotH - f * plotH;
    const val = Math.round(maxVal * f);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3"/>
      <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--text-secondary)" font-size="9">${val}</text>
    `;
  }).join('');

  const bars = WEEKDAY_SHORT.map((lbl, i) => {
    const cx = padL + i * step + step / 2;
    if (!c2) {
      const bw = 20;
      const bh = (c1[i] / maxVal) * plotH;
      const y = padT + plotH - bh;
      return `
        <g>
          ${c1[i] > 0 ? `<rect x="${(cx - bw / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${bw}" height="${bh.toFixed(1)}" rx="3" fill="var(--accent)"/>` : `<rect x="${(cx - bw / 2).toFixed(1)}" y="${(padT + plotH - 2).toFixed(1)}" width="${bw}" height="2" rx="1" fill="var(--border-strong)"/>`}
          ${c1[i] > 0 ? `<text x="${cx.toFixed(1)}" y="${Math.max(10, y - 4).toFixed(1)}" text-anchor="middle" fill="var(--text-primary)" font-size="8.5" font-weight="700">${c1[i]}</text>` : ''}
          <text x="${cx.toFixed(1)}" y="${h - 6}" text-anchor="middle" fill="var(--text-secondary)" font-size="9">${lbl}</text>
        </g>
      `;
    }
    const bw = 11;
    const h1 = (c1[i] / maxVal) * plotH;
    const h2 = (c2[i] / maxVal) * plotH;
    return `
      <g>
        ${c1[i] > 0 ? `<rect x="${(cx - bw - 1.5).toFixed(1)}" y="${(padT + plotH - h1).toFixed(1)}" width="${bw}" height="${h1.toFixed(1)}" rx="2.5" fill="#3B82F6"/>` : ''}
        ${c2[i] > 0 ? `<rect x="${(cx + 1.5).toFixed(1)}" y="${(padT + plotH - h2).toFixed(1)}" width="${bw}" height="${h2.toFixed(1)}" rx="2.5" fill="#10B981"/>` : ''}
        <text x="${cx.toFixed(1)}" y="${h - 6}" text-anchor="middle" fill="var(--text-secondary)" font-size="9">${lbl}</text>
      </g>
    `;
  }).join('');

  return `
    <svg class="chart-svg" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Entrenamientos por día de la semana">
      ${grid}
      ${bars}
    </svg>
  `;
}

function escapeHTML(str) {
  return String(str ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}
