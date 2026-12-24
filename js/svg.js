/**
 * Diagramas anatómicos SVG reutilizables (Frente y Espalda).
 * Soporta dos modos:
 * 1. Tarjeta de ejercicio (músculo principal + secundarios)
 * 2. Mapa de calor muscular interactivo (escala térmica OLED + selección táctil)
 */
import { MUSCLE_LABELS } from '../data/exercises.js';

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
      <!-- Trapecio frontal (mapea a espalda) -->
      <path d="M51 25 L39 30 L44 33 L51 28 Z" ${getAttr('espalda')}/>
      <path d="M59 25 L71 30 L66 33 L59 28 Z" ${getAttr('espalda')}/>
      <!-- Hombros frontales/laterales -->
      <path d="M39 30 C33 32, 31 38, 33 44 L39 42 Z" ${getAttr('hombros')}/>
      <path d="M71 30 C77 32, 79 38, 77 44 L71 42 Z" ${getAttr('hombros')}/>
      <!-- Pecho -->
      <path d="M40 33 L54 33 L54 47 C48 49, 41 47, 39 42 Z" ${getAttr('pecho')}/>
      <path d="M70 33 L56 33 L56 47 C62 49, 69 47, 71 42 Z" ${getAttr('pecho')}/>
      <!-- Bíceps -->
      <path d="M33 44 L38 43 L37 61 L31 60 Z" ${getAttr('biceps')}/>
      <path d="M77 44 L72 43 L73 61 L79 60 Z" ${getAttr('biceps')}/>
      <!-- Antebrazos frente -->
      <path d="M31 61 L36.5 62 L34 81 L29 80 Z" ${getAttr('antebrazos')}/>
      <path d="M79 61 L73.5 62 L76 81 L81 80 Z" ${getAttr('antebrazos')}/>
      <!-- Core (recto + oblicuos) -->
      <path d="M40 48 L46 49 L45 73 L41 72 Z" ${getAttr('core')}/>
      <path d="M70 48 L64 49 L65 73 L69 72 Z" ${getAttr('core')}/>
      <rect x="47.5" y="49" width="6.5" height="7" rx="1.5" ${getAttr('core')}/>
      <rect x="56" y="49" width="6.5" height="7" rx="1.5" ${getAttr('core')}/>
      <rect x="47.5" y="57.5" width="6.5" height="7" rx="1.5" ${getAttr('core')}/>
      <rect x="56" y="57.5" width="6.5" height="7" rx="1.5" ${getAttr('core')}/>
      <rect x="48" y="66" width="6" height="8" rx="1.5" ${getAttr('core')}/>
      <rect x="56" y="66" width="6" height="8" rx="1.5" ${getAttr('core')}/>
      <!-- Pelvis neutra -->
      <path d="M41 74 L69 74 L66 85 L55 88 L44 85 Z" fill="#181D26" stroke="#2D3545" stroke-width="0.9"/>
      <!-- Cuádriceps -->
      <path d="M42 85 L54 88 L52 121 L42 120 C40 108, 40 96, 42 85 Z" ${getAttr('cuadriceps')}/>
      <path d="M68 85 L56 88 L58 121 L68 120 C70 108, 70 96, 68 85 Z" ${getAttr('cuadriceps')}/>
      <!-- Tibiales / pierna baja frente -->
      <path d="M43 122 L51 122 L49 154 L44 154 Z" ${getAttr('gemelos', true)}/>
      <path d="M67 122 L59 122 L61 154 L66 154 Z" ${getAttr('gemelos', true)}/>
    </g>

    <line x1="110" y1="14" x2="110" y2="156" stroke="#242933" stroke-width="1" stroke-dasharray="3 3"/>

    <!-- ESPALDA -->
    <g>
      <ellipse cx="165" cy="14" rx="7.5" ry="9" fill="#181D26" stroke="#2D3545" stroke-width="1"/>
      <rect x="161" y="22.5" width="8" height="5" rx="2" fill="#181D26" stroke="#2D3545" stroke-width="0.9"/>
      <!-- Trapecio + Espalda media + Dorsales -->
      <path d="M161 25 L149 30 L165 42 L181 30 L169 25 Z" ${getAttr('espalda')}/>
      <path d="M156 38 L165 43 L174 38 L172 56 L165 59 L158 56 Z" ${getAttr('espalda')}/>
      <path d="M149 42 L156 42 L157 68 L151 67 C148 58, 148 50, 149 42 Z" ${getAttr('espalda')}/>
      <path d="M181 42 L174 42 L173 68 L179 67 C182 58, 182 50, 181 42 Z" ${getAttr('espalda')}/>
      <!-- Deltoides posterior -->
      <path d="M149 30 C143 32, 141 38, 143 44 L149 42 Z" ${getAttr('hombros')}/>
      <path d="M181 30 C187 32, 189 38, 187 44 L181 42 Z" ${getAttr('hombros')}/>
      <!-- Lumbar -->
      <path d="M157 59 L173 59 L172 73 L158 73 Z" ${getAttr('espalda', true)}/>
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
 */
export function renderAnatomySVG(primary, secondaries = [], uid = 'm') {
  const secSet = new Set(secondaries || []);
  const fullbodyHighlights = new Set(['pecho', 'espalda', 'hombros', 'core', 'cuadriceps', 'gluteos']);
  const filterId = `glow-${String(uid).replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const getAttr = (key, mutedPart = false) => {
    const isPrimary = primary === key || (primary === 'fullbody' && fullbodyHighlights.has(key));
    const isSecondary = !isPrimary && secSet.has(key);

    if (isPrimary && !mutedPart) {
      return `fill="var(--accent)" fill-opacity="0.92" stroke="var(--accent)" stroke-width="1" filter="url(#${filterId})"`;
    }
    if (isSecondary && !mutedPart) {
      return `fill="#F59E0B" fill-opacity="0.65" stroke="#F59E0B" stroke-width="0.9"`;
    }
    return `fill="#1E2430" stroke="#333C4D" stroke-width="0.9"`;
  };

  return `
    <svg class="anatomy-svg-wrap" viewBox="0 0 220 175" xmlns="http://www.w3.org/2000/svg" fill="none" role="img" aria-label="Diagrama muscular de ${MUSCLE_LABELS[primary] || primary}">
      <defs>
        <filter id="${filterId}" x="-25%" y="-25%" width="150%" height="150%">
          <feGaussianBlur stdDeviation="1.8" result="blur"/>
          <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
      </defs>
      ${buildBodyShapes(getAttr)}
    </svg>
  `;
}

/**
 * SVG interactivo de Mapa de Calor Muscular (Body Heatmap).
 * Cada grupo muscular es clickeable/táctil y enfocable por teclado.
 */
export function renderHeatmapSVG({
  valuesByMuscle = {},
  maxValue = 0,
  selectedMuscle = null,
  staleSet = new Set(),
  metricLabel = 'series'
}) {
  const getAttr = (key, mutedPart = false) => {
    if (mutedPart) {
      return `fill="#181D26" stroke="#2B3240" stroke-width="0.85"`;
    }
    const val = valuesByMuscle[key] || 0;
    const heat = getHeatColor(val, maxValue);
    const isSelected = selectedMuscle === key;
    const isStale = staleSet.has(key) && val === 0;
    const stroke = isSelected ? '#F3F4F6' : (isStale ? '#F59E0B' : heat.stroke);
    const strokeWidth = isSelected ? '1.8' : (isStale ? '1.15' : '0.95');
    const dash = isStale && !isSelected ? ' stroke-dasharray="2.5 1.8"' : '';
    const label = MUSCLE_LABELS[key] || key;
    const valStr = Number.isInteger(val) ? String(val) : val.toFixed(1);

    return `class="hm-region${isSelected ? ' is-selected' : ''}" data-muscle="${key}" role="button" tabindex="0" aria-label="${label}: ${valStr} ${metricLabel}" fill="${heat.fill}" fill-opacity="${heat.opacity}" stroke="${stroke}" stroke-width="${strokeWidth}"${dash}`;
  };

  return `
    <svg class="heatmap-svg" viewBox="0 0 220 175" xmlns="http://www.w3.org/2000/svg" fill="none">
      ${buildBodyShapes(getAttr)}
    </svg>
  `;
}
