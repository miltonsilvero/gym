/**
 * Diagramas anatómicos SVG reutilizables (Frente y Espalda).
 * Divide Pecho (superior/medio/inferior), Espalda (dorsales/media/lumbar)
 * y Abdominales (superior/inferior/oblicuos) tanto en tarjetas como en el mapa de calor.
 */
import { MUSCLE_LABELS, SUB_REGION_LABELS } from '../data/exercises.js';

export const HEATMAP_LEGEND = [
  { label: '0', color: '#1E2430' },
  { label: 'Bajo', color: '#2563EB' },
  { label: 'Medio', color: '#10B981' },
  { label: 'Alto', color: '#F59E0B' },
  { label: 'Máx', color: '#EF4444' }
];

export function getHeatColor(value, maxValue) {
  if (!value || value <= 0 || !maxValue || maxValue <= 0) {
    return { fill: '#1E2430', stroke: '#333C4D', opacity: 1 };
  }
  const ratio = Math.min(1, value / maxValue);
  if (ratio <= 0.25) return { fill: '#2563EB', stroke: '#60A5FA', opacity: 0.85 };
  if (ratio <= 0.55) return { fill: '#10B981', stroke: '#34D399', opacity: 0.88 };
  if (ratio <= 0.80) return { fill: '#F59E0B', stroke: '#FBBF24', opacity: 0.92 };
  return { fill: '#EF4444', stroke: '#F87171', opacity: 0.95 };
}

function buildBodyShapes(getAttr) {
  return `
    <!-- FRENTE -->
    <g>
      <ellipse cx="55" cy="14" rx="7.5" ry="9" fill="#181D26" stroke="#2D3545" stroke-width="1"/>
      <rect x="51" y="22.5" width="8" height="5" rx="2" fill="#181D26" stroke="#2D3545" stroke-width="0.9"/>
      <!-- Trapecio frontal (Espalda media) -->
      <path d="M51 25 L39 30 L44 33 L51 28 Z" ${getAttr('espalda', 'espalda_media')}/>
      <path d="M59 25 L71 30 L66 33 L59 28 Z" ${getAttr('espalda', 'espalda_media')}/>
      <!-- Hombros frontales/laterales -->
      <path d="M39 30 C33 32, 31 38, 33 44 L39 42 Z" ${getAttr('hombros')}/>
      <path d="M71 30 C77 32, 79 38, 77 44 L71 42 Z" ${getAttr('hombros')}/>

      <!-- PECHO DIVIDIDO EN 3 SECCIONES (Superior / Medio / Inferior) -->
      <!-- Pecho Superior -->
      <path d="M40 32.5 L54 32.5 L54 37.2 L39.5 37.2 Z" ${getAttr('pecho', 'pecho_superior')}/>
      <path d="M70 32.5 L56 32.5 L56 37.2 L70.5 37.2 Z" ${getAttr('pecho', 'pecho_superior')}/>
      <!-- Pecho Medio -->
      <path d="M39.5 37.6 L54 37.6 L54 43 L39.4 42.6 Z" ${getAttr('pecho', 'pecho_medio')}/>
      <path d="M70.5 37.6 L56 37.6 L56 43 L70.6 42.6 Z" ${getAttr('pecho', 'pecho_medio')}/>
      <!-- Pecho Inferior -->
      <path d="M39.6 43.2 L54 43.4 L54 47.4 C48 48.8, 42 47.5, 39.6 43.2 Z" ${getAttr('pecho', 'pecho_inferior')}/>
      <path d="M70.4 43.2 L56 43.4 L56 47.4 C62 48.8, 68 47.5, 70.4 43.2 Z" ${getAttr('pecho', 'pecho_inferior')}/>

      <!-- Bíceps -->
      <path d="M33 44 L38 43 L37 61 L31 60 Z" ${getAttr('biceps')}/>
      <path d="M77 44 L72 43 L73 61 L79 60 Z" ${getAttr('biceps')}/>
      <!-- Antebrazos frente -->
      <path d="M31 61 L36.5 62 L34 81 L29 80 Z" ${getAttr('antebrazos')}/>
      <path d="M79 61 L73.5 62 L76 81 L81 80 Z" ${getAttr('antebrazos')}/>

      <!-- ABDOMINALES DIVIDIDOS EN 3 SECCIONES (Superior / Inferior / Oblicuos) -->
      <!-- Oblicuos -->
      <path d="M40 48.5 L46 49.5 L45 73 L41 72 Z" ${getAttr('core', 'core_oblicuos')}/>
      <path d="M70 48.5 L64 49.5 L65 73 L69 72 Z" ${getAttr('core', 'core_oblicuos')}/>
      <!-- Abdomen Superior -->
      <rect x="47.5" y="49" width="6.5" height="6.8" rx="1.5" ${getAttr('core', 'core_superior')}/>
      <rect x="56" y="49" width="6.5" height="6.8" rx="1.5" ${getAttr('core', 'core_superior')}/>
      <rect x="47.5" y="57.2" width="6.5" height="6.8" rx="1.5" ${getAttr('core', 'core_superior')}/>
      <rect x="56" y="57.2" width="6.5" height="6.8" rx="1.5" ${getAttr('core', 'core_superior')}/>
      <!-- Abdomen Inferior -->
      <rect x="48" y="65.6" width="6" height="8.2" rx="1.5" ${getAttr('core', 'core_inferior')}/>
      <rect x="56" y="65.6" width="6" height="8.2" rx="1.5" ${getAttr('core', 'core_inferior')}/>

      <!-- Pelvis neutra -->
      <path d="M41 74.5 L69 74.5 L66 85 L55 88 L44 85 Z" fill="#181D26" stroke="#2D3545" stroke-width="0.9"/>
      <!-- Cuádriceps -->
      <path d="M42 85 L54 88 L52 121 L42 120 C40 108, 40 96, 42 85 Z" ${getAttr('cuadriceps')}/>
      <path d="M68 85 L56 88 L58 121 L68 120 C70 108, 70 96, 68 85 Z" ${getAttr('cuadriceps')}/>
      <!-- Tibiales / pierna baja frente -->
      <path d="M43 122 L51 122 L49 154 L44 154 Z" ${getAttr('gemelos', null, true)}/>
      <path d="M67 122 L59 122 L61 154 L66 154 Z" ${getAttr('gemelos', null, true)}/>
    </g>

    <line x1="110" y1="14" x2="110" y2="156" stroke="#242933" stroke-width="1" stroke-dasharray="3 3"/>

    <!-- ESPALDA -->
    <g>
      <ellipse cx="165" cy="14" rx="7.5" ry="9" fill="#181D26" stroke="#2D3545" stroke-width="1"/>
      <rect x="161" y="22.5" width="8" height="5" rx="2" fill="#181D26" stroke="#2D3545" stroke-width="0.9"/>

      <!-- ESPALDA DIVIDIDA EN 3 SECCIONES (Media/Trapecio, Dorsales, Lumbar) -->
      <!-- Espalda Media y Trapecio -->
      <path d="M161 25 L149 30 L165 42 L181 30 L169 25 Z" ${getAttr('espalda', 'espalda_media')}/>
      <path d="M156 38 L165 43 L174 38 L172 56 L165 59 L158 56 Z" ${getAttr('espalda', 'espalda_media')}/>
      <!-- Dorsales -->
      <path d="M149 42 L156 42 L157 68 L151 67 C148 58, 148 50, 149 42 Z" ${getAttr('espalda', 'espalda_dorsales')}/>
      <path d="M181 42 L174 42 L173 68 L179 67 C182 58, 182 50, 181 42 Z" ${getAttr('espalda', 'espalda_dorsales')}/>
      <!-- Espalda Baja / Lumbar -->
      <path d="M157 59.5 L173 59.5 L172 73.5 L158 73.5 Z" ${getAttr('espalda', 'espalda_lumbar')}/>

      <!-- Deltoides posterior -->
      <path d="M149 30 C143 32, 141 38, 143 44 L149 42 Z" ${getAttr('hombros')}/>
      <path d="M181 30 C187 32, 189 38, 187 44 L181 42 Z" ${getAttr('hombros')}/>
      <!-- Tríceps -->
      <path d="M143 44 L148 43 L147 61 L141 60 Z" ${getAttr('triceps')}/>
      <path d="M187 44 L182 43 L183 61 L189 60 Z" ${getAttr('triceps')}/>
      <!-- Antebrazos espalda -->
      <path d="M141 61 L146.5 62 L144 81 L139 80 Z" ${getAttr('antebrazos')}/>
      <path d="M189 61 L183.5 62 L186 81 L191 80 Z" ${getAttr('antebrazos')}/>
      <!-- Glúteos -->
      <path d="M151 74 L164.5 74 L164.5 92 C157 93, 151 88, 151 74 Z" ${getAttr('gluteos')}/>
      <path d="M179 74 L165.5 74 L165.5 92 C173 93, 179 88, 179 74 Z" ${getAttr('gluteos')}/>
      <!-- Isquiotibiales -->
      <path d="M152 92 L163 93 L162 121 L153 121 Z" ${getAttr('isquios')}/>
      <path d="M178 92 L167 93 L168 121 L177 121 Z" ${getAttr('isquios')}/>
      <!-- Gemelos -->
      <path d="M153 122 L161 122 C162 132, 161 142, 159 154 L154 154 C152 142, 152 132, 153 122 Z" ${getAttr('gemelos')}/>
      <path d="M177 122 L169 122 C168 132, 169 142, 171 154 L176 154 C178 142, 178 132, 177 122 Z" ${getAttr('gemelos')}/>
    </g>

    <text x="55" y="169" text-anchor="middle" fill="#8B95A5" font-size="9" font-weight="700" letter-spacing="1.2">FRENTE</text>
    <text x="165" y="169" text-anchor="middle" fill="#8B95A5" font-size="9" font-weight="700" letter-spacing="1.2">ESPALDA</text>
  `;
}

/**
 * SVG anatómico para la tarjeta desplegable de cada ejercicio.
 * Si el ejercicio tiene `region` (ej: pecho_superior), resalta esa sección al máximo
 * y el resto del grupo muscular de forma más tenue para dar contexto anatómico.
 */
export function renderAnatomySVG(primary, secondaries = [], uid = 'm', region = null) {
  const secSet = new Set(secondaries || []);
  const fullbodyHighlights = new Set(['pecho', 'espalda', 'hombros', 'core', 'cuadriceps', 'gluteos']);
  const filterId = `glow-${String(uid).replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const getAttr = (groupKey, subRegionKey = null, mutedPart = false) => {
    if (mutedPart) return `fill="#1E2430" stroke="#333C4D" stroke-width="0.9"`;

    const isPrimaryGroup = primary === groupKey || (primary === 'fullbody' && fullbodyHighlights.has(groupKey));
    const isSecondaryGroup = !isPrimaryGroup && secSet.has(groupKey);

    if (isPrimaryGroup) {
      if (region && subRegionKey) {
        if (region === subRegionKey) {
          return `fill="var(--accent)" fill-opacity="0.96" stroke="var(--accent)" stroke-width="1.15" filter="url(#${filterId})"`;
        }
        return `fill="var(--accent)" fill-opacity="0.28" stroke="var(--accent)" stroke-opacity="0.55" stroke-width="0.85"`;
      }
      return `fill="var(--accent)" fill-opacity="0.92" stroke="var(--accent)" stroke-width="1" filter="url(#${filterId})"`;
    }

    if (isSecondaryGroup) {
      return `fill="#F59E0B" fill-opacity="0.62" stroke="#F59E0B" stroke-width="0.9"`;
    }

    return `fill="#1E2430" stroke="#333C4D" stroke-width="0.9"`;
  };

  const ariaName = (region && SUB_REGION_LABELS[region]) || MUSCLE_LABELS[primary] || primary;

  return `
    <svg class="anatomy-svg-wrap" viewBox="0 0 220 175" xmlns="http://www.w3.org/2000/svg" fill="none" role="img" aria-label="Diagrama muscular de ${ariaName}">
      <defs>
        <filter id="${filterId}" x="-25%" y="-25%" width="150%" height="150%">
          <feGaussianBlur stdDeviation="1.6" result="blur"/>
          <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
      </defs>
      ${buildBodyShapes(getAttr)}
    </svg>
  `;
}

/**
 * SVG interactivo de Mapa de Calor Muscular (Body Heatmap).
 * Colorea independientemente cada sub-sección de Pecho, Espalda y Abdominales.
 */
export function renderHeatmapSVG({
  valuesByMuscle = {},
  regionValues = {},
  maxValue = 0,
  maxRegionValue = 0,
  selectedMuscle = null,
  staleSet = new Set(),
  metricLabel = 'series'
}) {
  const getAttr = (groupKey, subRegionKey = null, mutedPart = false) => {
    if (mutedPart) {
      return `fill="#181D26" stroke="#2B3240" stroke-width="0.85"`;
    }

    const useSub = !!(subRegionKey && Object.prototype.hasOwnProperty.call(regionValues, subRegionKey));
    const val = useSub ? (regionValues[subRegionKey] || 0) : (valuesByMuscle[groupKey] || 0);
    const scaleMax = useSub ? Math.max(maxRegionValue || 0, maxValue * 0.55) : maxValue;
    const heat = getHeatColor(val, scaleMax);

    const isSelected = selectedMuscle === groupKey;
    const isStale = staleSet.has(groupKey) && (valuesByMuscle[groupKey] || 0) === 0;
    const stroke = isSelected ? '#F3F4F6' : (isStale ? '#F59E0B' : heat.stroke);
    const strokeWidth = isSelected ? '1.6' : (isStale ? '1.1' : '0.9');
    const dash = isStale && !isSelected ? ' stroke-dasharray="2.5 1.8"' : '';
    const label = (subRegionKey && SUB_REGION_LABELS[subRegionKey]) || MUSCLE_LABELS[groupKey] || groupKey;
    const valStr = Number.isInteger(val) ? String(val) : val.toFixed(1);

    return `class="hm-region${isSelected ? ' is-selected' : ''}" data-muscle="${groupKey}" role="button" tabindex="0" aria-label="${label}: ${valStr} ${metricLabel}" fill="${heat.fill}" fill-opacity="${heat.opacity}" stroke="${stroke}" stroke-width="${strokeWidth}"${dash}`;
  };

  return `
    <svg class="heatmap-svg" viewBox="0 0 220 175" xmlns="http://www.w3.org/2000/svg" fill="none">
      ${buildBodyShapes(getAttr)}
    </svg>
  `;
}
