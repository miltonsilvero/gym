/**
 * Motor lógico del armador de rutinas y rotación inteligente.
 * - Conserva la rutina híbrida de 5 días como preset inicial
 * - Respeta filtro estricto (entorno, equipamiento, músculos)
 * - Orden fisiológico obligatorio: compound -> secondary -> isolation -> isometric/core -> finisher
 * - Diversidad de patrones biomecánicos en el mismo día
 * - Reparto proporcional entre los músculos seleccionados
 * - Memoria de rotación + anclaje de ejercicios (locked)
 */
import { EXERCISES, EXERCISES_BY_ID, resolveExerciseId } from '../data/exercises.js';

export const DURATION_TO_COUNT = {
  30: 5,
  45: 6,
  60: 8,
  75: 10
};

export const ROUTINE_STYLES = [
  { id: 'clasico', label: 'Clásico', desc: 'Series estándar y piramidales enfocadas en fuerza e hipertrofia.' },
  { id: 'variado', label: 'Variado', desc: 'Combina básicos con dropsets, descendentes e isométricos.' },
  { id: 'metabolico', label: 'Metabólico', desc: 'Mayor densidad con AMRAP, dropsets, rest-pause y descansos ágiles.' }
];

export const DEFAULT_HOME_EQUIPMENT = ['peso_corporal', 'mancuernas', 'banco', 'banda', 'barra_fija'];
export const WEEKDAY_LABELS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

export function createBlankDay(idx = 0, overrides = {}) {
  const shortDay = overrides.shortDay || WEEKDAY_LABELS[idx % WEEKDAY_LABELS.length] || `D${idx + 1}`;
  const env = overrides.env === 'casa' ? 'casa' : 'gym';
  const durationMin = overrides.durationMin || 60;
  return {
    id: overrides.id || `d_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
    shortDay,
    env,
    title: overrides.title || `Día ${idx + 1}`,
    muscles: Array.isArray(overrides.muscles) && overrides.muscles.length
      ? [...overrides.muscles]
      : ['pecho', 'espalda'],
    durationMin,
    exerciseCount: overrides.exerciseCount || DURATION_TO_COUNT[durationMin] || 8,
    style: overrides.style || 'clasico',
    homeEquipment: Array.isArray(overrides.homeEquipment) && overrides.homeEquipment.length
      ? [...overrides.homeEquipment]
      : [...DEFAULT_HOME_EQUIPMENT],
    slots: []
  };
}

export function createBlankRoutine({ name = 'Mi Semana Personalizada', days = [] } = {}) {
  const normalizedDays = days.length
    ? days.map((d, idx) => createBlankDay(idx, d))
    : [createBlankDay(0, { shortDay: 'Lun', title: 'Día 1' })];

  return {
    id: `rut_${Date.now().toString(36)}`,
    name: String(name || '').trim() || 'Mi Semana Personalizada',
    isPreset: false,
    createdAt: new Date().toISOString().slice(0, 10),
    days: normalizedDays
  };
}

const INTENSITY_FINISHER_MODS = new Set(['dropset', 'descending_failure', 'rest_pause']);

/**
 * Asigna fase fisiológica estricta para ordenar los ejercicios del día:
 * 0: compound (no core, no finisher)
 * 1: secondary (no core, no finisher)
 * 2: isolation estándar/piramidal (no core)
 * 3: isometric y ejercicios de core no finisher
 * 4: finishers y técnicas de alta fatiga (dropset, descending_failure, rest_pause, finisher)
 */
export function getPhysiologicalRank(exercise) {
  if (!exercise) return 2;
  const isFinisherTier = exercise.tier === 'finisher';
  const isIntensityFinish = INTENSITY_FINISHER_MODS.has(exercise.modality);
  const isCore = exercise.primary === 'core';
  const isIso = exercise.tier === 'isometric' || exercise.modality === 'isometric';

  if (isFinisherTier || (isIntensityFinish && exercise.tier !== 'compound')) return 4;
  if (isCore || isIso) return 3;
  if (exercise.tier === 'compound') return 0;
  if (exercise.tier === 'secondary') return 1;
  return 2;
}

export function sortSlotsPhysiologically(slots) {
  return [...slots].sort((a, b) => {
    const exA = EXERCISES_BY_ID[a.libId];
    const exB = EXERCISES_BY_ID[b.libId];
    const rankA = getPhysiologicalRank(exA);
    const rankB = getPhysiologicalRank(exB);
    if (rankA !== rankB) return rankA - rankB;

    // Dentro de la misma fase, priorizar compuestos pesados (más descanso) antes que accesorios
    const restA = exA?.defaultRest || a.restSec || 90;
    const restB = exB?.defaultRest || b.restSec || 90;
    if (rankA <= 1 && restA !== restB) return restB - restA;
    return 0;
  });
}

/**
 * Verifica compatibilidad estricta de un ejercicio con entorno y equipamiento disponible.
 */
export function isExerciseCompatible(exercise, env = 'gym', homeEquipment = null) {
  if (!exercise) return false;
  if (env === 'gym') {
    return exercise.location === 'gym' || exercise.location === 'ambos';
  }
  // Entorno casa
  if (exercise.location !== 'casa' && exercise.location !== 'ambos') return false;
  if (Array.isArray(homeEquipment) && homeEquipment.length > 0) {
    const allowed = new Set(homeEquipment);
    return exercise.equipment.every(eq => allowed.has(eq));
  }
  return true;
}

/**
 * Busca hasta 2 alternativas rápidas compatibles para un ejercicio dado.
 */
export function pickSmartAlternatives(exercise, env = 'gym', homeEquipment = null, usedInDay = new Set()) {
  if (!exercise) return [];
  const pool = EXERCISES.filter(cand =>
    cand.id !== exercise.id &&
    cand.primary === exercise.primary &&
    isExerciseCompatible(cand, env, homeEquipment)
  );

  // Priorizar mismo tier o patrón similar sin estar duplicado en el día
  const scored = pool.map(cand => {
    let score = 0;
    if (!usedInDay.has(cand.id)) score += 10;
    if (cand.tier === exercise.tier) score += 5;
    if (cand.pattern === exercise.pattern) score += 4;
    if (cand.modality === exercise.modality) score += 2;
    return { cand, score };
  }).sort((a, b) => b.score - a.score);

  return scored.slice(0, 2).map(item => item.cand.id);
}

function makeSlot(slotId, libId, setsCount, target, restSec, altIds = [], extra = {}) {
  const resolved = resolveExerciseId(libId) || 'press_inclinado_mancuernas';
  const ex = EXERCISES_BY_ID[resolved];
  return {
    slotId,
    libId: resolved,
    todayLibId: null,
    setsCount: setsCount || ex.defaultSets || 3,
    target: target || ex.defaultTarget || '10-12 reps',
    restSec: restSec || ex.defaultRest || 90,
    altIds: (altIds || []).map(resolveExerciseId).filter(Boolean),
    isoDefaultSec: extra.isoDefaultSec || extractIsoSeconds(target || ex.defaultTarget),
    locked: !!extra.locked
  };
}

export function extractIsoSeconds(targetStr) {
  const match = String(targetStr || '').match(/(\d+)\s*(?:-\s*(\d+))?\s*seg/i);
  if (!match) return 45;
  return parseInt(match[1], 10) || 45;
}

/**
 * Preset inicial: Rutina Híbrida de 5 días (idéntica a v1, con IDs v2 y metadatos completos).
 */
export function createDefaultHybridRoutine() {
  return {
    id: 'preset_hibrida_5d',
    name: 'Rutina Híbrida 5 Días (Gym & Casa)',
    isPreset: true,
    createdAt: '2026-01-01',
    days: [
      {
        id: 'lun',
        shortDay: 'Lun',
        env: 'gym',
        title: 'Torso A: Pecho y Espalda',
        muscles: ['pecho', 'espalda', 'hombros', 'biceps'],
        durationMin: 60,
        exerciseCount: 8,
        style: 'clasico',
        homeEquipment: [...DEFAULT_HOME_EQUIPMENT],
        slots: [
          makeSlot('lun_1', 'press_inclinado_mancuernas', 4, '8-10 reps', 120, ['press_inclinado_maquina', 'press_plano_mancuernas'], { locked: true }),
          makeSlot('lun_2', 'jalon_pecho_ancho', 4, '8-10 reps', 120, ['dominadas_asistidas_maquina', 'jalon_unilateral_polea'], { locked: true }),
          makeSlot('lun_3', 'press_plano_maquina', 3, '8-10 reps', 120, ['press_banca_plano_barra', 'press_plano_mancuernas']),
          makeSlot('lun_4', 'remo_polea_baja_gironda', 3, '10-12 reps', 90, ['remo_maquina_pecho_apoyado', 'remo_mancuerna_un_brazo']),
          makeSlot('lun_5', 'cruce_poleas_medio', 3, '12-15 reps', 90, ['aperturas_peck_deck', 'aperturas_inclinadas_mancuernas']),
          makeSlot('lun_6', 'elevaciones_laterales_mancuernas', 3, '12-15 reps', 60, ['elevaciones_laterales_polea', 'elevaciones_laterales_maquina']),
          makeSlot('lun_7', 'face_pull_polea', 3, '12-15 reps', 60, ['pajaros_mancuernas_inclinado', 'pajaros_peck_deck_inverso']),
          makeSlot('lun_8', 'curl_inclinado_mancuernas', 3, '10-12 reps', 75, ['curl_bayesian_polea', 'curl_alterno_mancuernas'])
        ]
      },
      {
        id: 'mar',
        shortDay: 'Mar',
        env: 'casa',
        title: 'Core y Brazos A',
        muscles: ['biceps', 'triceps', 'core'],
        durationMin: 60,
        exerciseCount: 8,
        style: 'variado',
        homeEquipment: ['peso_corporal', 'mancuernas', 'banco'],
        slots: [
          makeSlot('mar_3', 'curl_alterno_mancuernas', 4, '10-12 reps', 75, ['curl_zottman_mancuernas', 'curl_21_mancuernas']),
          makeSlot('mar_4', 'extension_sobre_cabeza_2manos', 4, '12-15 reps', 75, ['extension_sobre_cabeza_unilateral', 'fondos_entre_bancos']),
          makeSlot('mar_5', 'curl_martillo_mancuernas', 3, '12-15 reps', 60, ['curl_inverso_barra', 'curl_martillo_cruzado']),
          makeSlot('mar_7', 'patada_triceps_mancuerna', 3, '12-15/lado', 60, ['flexiones_diamante', 'tate_press_mancuernas']),
          makeSlot('mar_1', 'plancha_frontal', 3, '45-60 seg', 60, ['plancha_toque_hombros', 'hollow_body_hold'], { isoDefaultSec: 45 }),
          makeSlot('mar_2', 'elevacion_piernas_acostado', 3, '12-15 reps', 60, ['tijeras_verticales', 'v_ups_abdominales']),
          makeSlot('mar_6', 'dead_bug_controlado', 3, '12/lado', 60, ['giros_rusos_mancuerna', 'bicicleta_abdominal_lenta']),
          makeSlot('mar_8', 'escaladores_lentos', 3, '20 totales', 60, ['bicicleta_abdominal_lenta', 'toques_talon_acostado'])
        ]
      },
      {
        id: 'mie',
        shortDay: 'Mié',
        env: 'gym',
        title: 'Piernas y Hombros',
        muscles: ['cuadriceps', 'isquios', 'hombros', 'gemelos', 'core'],
        durationMin: 60,
        exerciseCount: 8,
        style: 'clasico',
        homeEquipment: [...DEFAULT_HOME_EQUIPMENT],
        slots: [
          makeSlot('mie_1', 'sentadilla_barra', 4, '6-8 reps', 150, ['prensa_piernas_45', 'sentadilla_hack_maquina'], { locked: true }),
          makeSlot('mie_2', 'peso_muerto_rumano_barra', 3, '8-10 reps', 120, ['peso_muerto_rumano_mancuernas', 'hip_thrust_barra'], { locked: true }),
          makeSlot('mie_5', 'press_militar_mancuernas', 3, '8-10 reps', 120, ['press_hombros_maquina', 'press_arnold_mancuernas']),
          makeSlot('mie_3', 'estocadas_bulgaras_mancuernas', 3, '10-12 reps', 90, ['sillon_cuadriceps', 'estocadas_caminando']),
          makeSlot('mie_4', 'curl_femoral_acostado', 3, '10-12 reps', 90, ['curl_femoral_sentado', 'curl_femoral_unilateral_pie']),
          makeSlot('mie_6', 'gemelos_de_pie_maquina', 4, '12-15 reps', 60, ['gemelos_en_prensa', 'gemelos_sentado_maquina']),
          makeSlot('mie_7', 'pajaros_peck_deck_inverso', 3, '12-15 reps', 60, ['pajaros_mancuernas_sentado', 'cruce_inverso_polea_alta']),
          makeSlot('mie_8', 'crunch_polea_alta_soga', 3, '12-15 reps', 60, ['elevacion_piernas_colgado', 'rueda_abdominal'])
        ]
      },
      {
        id: 'jue',
        shortDay: 'Jue',
        env: 'casa',
        title: 'Core, Brazos B y Pecho',
        muscles: ['pecho', 'hombros', 'biceps', 'triceps', 'core'],
        durationMin: 60,
        exerciseCount: 8,
        style: 'variado',
        homeEquipment: ['peso_corporal', 'mancuernas', 'banco'],
        slots: [
          makeSlot('jue_1', 'flexiones_lentas_tempo', 3, 'AMRAP técnico', 90, ['flexiones_declinadas', 'squeeze_press_mancuernas']),
          makeSlot('jue_5', 'press_frances_mancuernas', 3, '12-15 reps', 75, ['tate_press_mancuernas', 'flexiones_diamante']),
          makeSlot('jue_4', 'curl_concentrado_mancuerna', 3, '12-15/lado', 60, ['curl_arana_mancuernas', 'curl_21_mancuernas']),
          makeSlot('jue_6', 'elevaciones_laterales_mancuernas', 3, '15-20 reps', 60, ['elevaciones_laterales_sentado', 'elevaciones_frontales_mancuernas']),
          makeSlot('jue_7', 'aperturas_piso_mancuernas', 3, '12-15 reps', 60, ['squeeze_press_mancuernas', 'pullover_mancuerna_pecho']),
          makeSlot('jue_2', 'plancha_lateral', 3, '35-45 seg/lado', 60, ['paseo_granjero_unilateral', 'toques_talon_acostado'], { isoDefaultSec: 40 }),
          makeSlot('jue_3', 'crunch_mancuerna_pecho', 3, '15-20 reps', 60, ['giros_rusos_mancuerna', 'v_ups_abdominales']),
          makeSlot('jue_8', 'hollow_body_hold', 3, '30-45 seg', 60, ['v_ups_abdominales', 'plancha_frontal'], { isoDefaultSec: 35 })
        ]
      },
      {
        id: 'vie',
        shortDay: 'Vie',
        env: 'gym',
        title: 'Torso B: Pecho y Brazos',
        muscles: ['pecho', 'espalda', 'biceps', 'triceps'],
        durationMin: 60,
        exerciseCount: 8,
        style: 'clasico',
        homeEquipment: [...DEFAULT_HOME_EQUIPMENT],
        slots: [
          makeSlot('vie_1', 'press_inclinado_maquina', 4, '8-10 reps', 120, ['press_inclinado_mancuernas', 'press_banca_plano_barra'], { locked: true }),
          makeSlot('vie_2', 'remo_maquina_pecho_apoyado', 4, '8-10 reps', 120, ['remo_con_barra', 'remo_barra_t'], { locked: true }),
          makeSlot('vie_3', 'fondos_paralelas_pecho', 3, '10-12 reps', 90, ['cruce_polea_baja_alta', 'press_declinado_maquina']),
          makeSlot('vie_4', 'jalon_agarre_neutro', 3, '10-12 reps', 90, ['jalon_agarre_supino', 'pullover_polea_alta_soga']),
          makeSlot('vie_7', 'pullover_mancuerna_pecho', 3, '10-12 reps', 90, ['press_declinado_maquina', 'aperturas_peck_deck']),
          makeSlot('vie_5', 'extension_polea_soga', 3, '12-15 reps', 75, ['extension_polea_barra_v', 'extension_sobre_cabeza_polea']),
          makeSlot('vie_6', 'curl_polea_baja_barra', 3, '10-12 reps', 75, ['curl_barra_z', 'curl_predicador_maquina']),
          makeSlot('vie_8', 'curl_predicador_maquina', 3, '12-15 reps', 60, ['curl_martillo_polea_soga', 'curl_muneca_mancuernas'])
        ]
      }
    ]
  };
}

/**
 * Puntúa candidatos según estilo, memoria de rotación y diversidad.
 */
function scoreCandidate(ex, { style, recentMap, excludeIds, needCompound, needSpecial, jitter }) {
  let score = 100;

  // Memoria de rotación: penalizar fuertemente ejercicios usados recientemente
  if (excludeIds.has(ex.id)) score -= 65;
  if (recentMap.has(ex.id)) {
    const recencyWeight = recentMap.get(ex.id); // mayor = más reciente
    score -= 30 + recencyWeight * 6;
  }

  // Preferencia de tier según necesidad actual del músculo
  if (needCompound) {
    if (ex.tier === 'compound') score += 40;
    else if (ex.tier === 'secondary') score += 20;
    else if (ex.tier === 'finisher') score -= 35;
  } else if (needSpecial) {
    if (ex.modality !== 'standard') score += 35;
    if (ex.tier === 'finisher' || ex.tier === 'isometric') score += 25;
  } else {
    if (ex.tier === 'secondary' || ex.tier === 'isolation') score += 18;
    if (ex.tier === 'compound') score += 6;
  }

  // Estilo de rutina
  if (style === 'clasico') {
    if (ex.modality === 'standard' || ex.modality === 'pyramid') score += 24;
    else if (ex.modality === 'isometric' && ex.primary === 'core') score += 18;
    else score -= 18;
  } else if (style === 'variado') {
    if (ex.modality === 'standard') score += 10;
    if (['dropset', 'descending_failure', 'rest_pause', 'isometric', 'pyramid'].includes(ex.modality)) {
      score += needSpecial ? 32 : 8;
    }
  } else if (style === 'metabolico') {
    if (['amrap', 'dropset', 'descending_failure', 'rest_pause', 'isometric'].includes(ex.modality)) {
      score += 34;
    }
    if (ex.tier === 'finisher') score += 14;
  }

  // Variación ligera controlada para que "Rotar" no sea determinista rígido
  score += jitter();
  return score;
}

/**
 * Calcula cuotas proporcionales de ejercicios por músculo.
 */
function distributeMuscleQuotas(muscles, totalSlots, lockedSlots) {
  const validMuscles = muscles.length ? muscles : ['pecho', 'espalda'];
  const quotas = Object.fromEntries(validMuscles.map(m => [m, 0]));

  // Contar lo ya cubierto por ejercicios anclados
  const lockedCountByMuscle = {};
  lockedSlots.forEach(s => {
    const ex = EXERCISES_BY_ID[s.libId];
    if (ex && Object.prototype.hasOwnProperty.call(quotas, ex.primary)) {
      lockedCountByMuscle[ex.primary] = (lockedCountByMuscle[ex.primary] || 0) + 1;
    }
  });

  const remainingToFill = Math.max(0, totalSlots - lockedSlots.length);
  if (remainingToFill === 0) return quotas;

  // Asignación proporcional round-robin empezando por músculos con menos anclados
  for (let i = 0; i < remainingToFill; i++) {
    let chosen = validMuscles[0];
    let minTotal = Infinity;
    for (const m of validMuscles) {
      const currTotal = (lockedCountByMuscle[m] || 0) + quotas[m];
      if (currTotal < minTotal) {
        minTotal = currTotal;
        chosen = m;
      }
    }
    quotas[chosen] += 1;
  }
  return quotas;
}

/**
 * Genera o rota los ejercicios de un día respetando todas las reglas fisiológicas y de anclaje.
 */
export function generateDaySlots(dayConfig, options = {}) {
  const env = dayConfig.env === 'casa' ? 'casa' : 'gym';
  const muscles = Array.isArray(dayConfig.muscles) && dayConfig.muscles.length
    ? dayConfig.muscles
    : (env === 'casa' ? ['pecho', 'core', 'biceps', 'triceps'] : ['pecho', 'espalda', 'hombros']);
  const targetCount = Math.max(
    1,
    Math.min(12, dayConfig.exerciseCount || DURATION_TO_COUNT[dayConfig.durationMin] || 8)
  );
  const style = dayConfig.style || 'clasico';
  const homeEquipment = env === 'casa'
    ? (Array.isArray(dayConfig.homeEquipment) && dayConfig.homeEquipment.length ? dayConfig.homeEquipment : DEFAULT_HOME_EQUIPMENT)
    : null;

  const lockedSlots = (options.lockedSlots || [])
    .filter(s => s && s.locked && EXERCISES_BY_ID[s.libId])
    .map(s => ({ ...s, todayLibId: null, locked: true }));

  const excludeIds = new Set(options.excludeIds || []);
  const recentList = options.recentExerciseIds || [];
  const recentMap = new Map();
  recentList.forEach((id, idx) => {
    // Últimos elementos en la lista son los más recientes
    const weight = idx + 1;
    recentMap.set(id, weight);
  });

  const usedIds = new Set(lockedSlots.map(s => s.libId));
  const usedPatterns = new Set(
    lockedSlots.map(s => EXERCISES_BY_ID[s.libId]?.pattern).filter(Boolean)
  );

  // Determinar cuántos ejercicios especiales (dropset/descendente/isometric/etc.) incluir según estilo
  let specialBudget = 0;
  if (style === 'variado') specialBudget = Math.max(1, Math.round(targetCount * 0.3));
  if (style === 'metabolico') specialBudget = Math.max(2, Math.round(targetCount * 0.55));
  let specialsPicked = lockedSlots.filter(s => EXERCISES_BY_ID[s.libId]?.modality !== 'standard').length;

  const quotas = distributeMuscleQuotas(muscles, targetCount, lockedSlots);
  const generated = [];
  const jitter = () => (options.deterministic ? 0 : Math.random() * 14);

  const pickForMuscle = (muscle, isFirstForMuscle) => {
    // 1) Filtro estricto por músculo + entorno + equipamiento + sin repetir ID ni pattern
    const strictBase = EXERCISES.filter(ex =>
      ex.primary === muscle &&
      isExerciseCompatible(ex, env, homeEquipment) &&
      !usedIds.has(ex.id)
    );

    let candidates = strictBase.filter(ex => !usedPatterns.has(ex.pattern));
    // Si se agotaron todos los patterns únicos para ese músculo, permitir otro ejercicio compatible distinto
    if (candidates.length === 0) candidates = strictBase;
    if (candidates.length === 0) return null;

    const hasCompoundForMuscle = [...lockedSlots, ...generated].some(
      s => EXERCISES_BY_ID[s.libId]?.primary === muscle && EXERCISES_BY_ID[s.libId]?.tier === 'compound'
    );
    const needCompound = isFirstForMuscle && !hasCompoundForMuscle && muscle !== 'gemelos' && muscle !== 'antebrazos';
    const needSpecial = !needCompound && specialsPicked < specialBudget;

    const ranked = candidates
      .map(ex => ({
        ex,
        score: scoreCandidate(ex, { style, recentMap, excludeIds, needCompound, needSpecial, jitter })
      }))
      .sort((a, b) => b.score - a.score);

    const chosen = ranked[0].ex;
    usedIds.add(chosen.id);
    if (chosen.pattern) usedPatterns.add(chosen.pattern);
    if (chosen.modality !== 'standard') specialsPicked += 1;

    // Ajustar descanso si el estilo es metabólico
    const restSec = style === 'metabolico'
      ? Math.max(45, Math.min(75, chosen.defaultRest - 15))
      : chosen.defaultRest;

    return makeSlot(
      `slot_${dayConfig.id || 'd'}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      chosen.id,
      chosen.defaultSets,
      chosen.defaultTarget,
      restSec,
      [],
      { locked: false }
    );
  };

  // Recorrer cuotas por músculo
  const muscleOrder = Object.keys(quotas);
  const maxQuota = Math.max(0, ...Object.values(quotas));
  for (let round = 0; round < maxQuota; round++) {
    for (const m of muscleOrder) {
      if (quotas[m] > round) {
        const picked = pickForMuscle(m, round === 0);
        if (picked) generated.push(picked);
      }
    }
  }

  // Si algún músculo tenía menos ejercicios compatibles que su cuota, rellenar con otros músculos del día
  while (lockedSlots.length + generated.length < targetCount) {
    let added = false;
    for (const m of muscleOrder) {
      if (lockedSlots.length + generated.length >= targetCount) break;
      const picked = pickForMuscle(m, false);
      if (picked) {
        generated.push(picked);
        added = true;
      }
    }
    if (!added) break;
  }

  // Orden fisiológico obligatorio sobre todos los slots del día
  const combined = sortSlotsPhysiologically([...lockedSlots, ...generated]);

  // Asignar 2 alternativas inteligentes a cada slot que no tenga (o regeneradas)
  const finalUsedSet = new Set(combined.map(s => s.libId));
  combined.forEach(slot => {
    if (!slot.locked || !slot.altIds || slot.altIds.length === 0) {
      const ex = EXERCISES_BY_ID[slot.libId];
      slot.altIds = pickSmartAlternatives(ex, env, homeEquipment, finalUsedSet);
    }
  });

  return combined;
}

/**
 * Rota los ejercicios desbloqueados de un día, respetando todos los anclados (locked).
 */
export function rotateDaySlots(currentSlots = [], dayConfig, rotationHistory = [], options = {}) {
  const lockedSlots = currentSlots.filter(s => s.locked);
  const unlockedIds = currentSlots.filter(s => !s.locked).map(s => s.libId);

  const nextSlots = generateDaySlots(
    {
      ...dayConfig,
      exerciseCount: Math.max(currentSlots.length || 0, dayConfig.exerciseCount || DURATION_TO_COUNT[dayConfig.durationMin] || 6)
    },
    {
      lockedSlots,
      excludeIds: unlockedIds,
      recentExerciseIds: rotationHistory,
      deterministic: !!options.deterministic
    }
  );

  const newlySelected = nextSlots.filter(s => !s.locked).map(s => s.libId);
  return {
    slots: nextSlots,
    newlySelected
  };
}

/**
 * Genera una rutina completa de 1 a 7 días a partir de la configuración del usuario.
 */
export function generateFullRoutine(routineConfig, rotationHistory = []) {
  const usedAcrossRoutine = [...rotationHistory];
  const days = (routineConfig.days || []).map((dayCfg, idx) => {
    const id = dayCfg.id || `d${idx + 1}`;
    const slots = generateDaySlots(
      { ...dayCfg, id },
      { recentExerciseIds: usedAcrossRoutine }
    );
    slots.forEach(s => usedAcrossRoutine.push(s.libId));
    return {
      id,
      shortDay: dayCfg.shortDay || `D${idx + 1}`,
      env: dayCfg.env === 'casa' ? 'casa' : 'gym',
      title: dayCfg.title?.trim() || `Día ${idx + 1}`,
      muscles: dayCfg.muscles?.length ? [...dayCfg.muscles] : ['pecho', 'espalda'],
      durationMin: dayCfg.durationMin || 60,
      exerciseCount: dayCfg.exerciseCount || DURATION_TO_COUNT[dayCfg.durationMin] || slots.length,
      style: dayCfg.style || 'clasico',
      homeEquipment: dayCfg.env === 'casa'
        ? (dayCfg.homeEquipment?.length ? [...dayCfg.homeEquipment] : [...DEFAULT_HOME_EQUIPMENT])
        : [...DEFAULT_HOME_EQUIPMENT],
      slots
    };
  });

  return {
    id: routineConfig.id || `rut_${Date.now().toString(36)}`,
    name: routineConfig.name?.trim() || 'Mi Rutina Personalizada',
    isPreset: false,
    createdAt: new Date().toISOString().slice(0, 10),
    days
  };
}
