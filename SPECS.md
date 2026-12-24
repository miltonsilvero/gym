# BRIEFING TÉCNICO: Rutina Híbrida Tracker v2 (GitHub Pages + Google Sheets + Analíticas)

## 1. Contexto y punto de partida

En este repositorio tenés la versión inicial (`rutina_tracker.html`), una app web **100% mobile-first** con estética **OLED Dark** (negro carbón `#0B0D10`, tarjetas `#15181E`, bordes `1px`, acento azul eléctrico para días de Gym y verde esmeralda para días de Casa).

La v1 ya cuenta con:

* Registro de series (Peso, Reps/Segundos, columna "Anterior", check ✓), temporizador de descanso flotante con aviso y cronómetro para isométricos.
* Desplegable por ejercicio con diagrama anatómico SVG (frente y espalda con resaltado dinámico de músculo principal y secundario), tips técnicos y 2 alternativas intercambiables.
* Pestañas de Entrenar, Historial, PRs (con 1RM Epley y detección de nuevo PR en vivo), Peso Corporal y Ajustes.
* Sincronización mediante Google Apps Script Web App (`/exec`) contra un Google Sheet con 4 pestañas: `Sesiones`, `PesoCorporal`, `PRs_Resumen` y `EstadoApp`, más caché local en `localStorage` y backup JSON.

Tu objetivo es refactorizar y escalar esta aplicación a **v2** lista para **GitHub Pages**, manteniendo la estética limpia OLED Dark, el enfoque estricto mobile-first y la compatibilidad total con el Google Apps Script existente.

---

## 2. Arquitectura y Deploy (GitHub Pages + PWA)

1. **Estructura modular limpia** (Vanilla JS ES Modules, sin frameworks pesados ni build steps para correr directo en GitHub Pages con rutas relativas `./`):
   * `index.html`
   * `manifest.json` + icono SVG simple (para instalar en Android en pantalla completa sin barra del navegador)
   * `css/styles.css`
   * `js/config.js` (configuración permanente del endpoint de Google Sheets)
   * `js/app.js` (estado global, navegación, render principal)
   * `js/sync.js` (sincronización automática con Google Apps Script + `localStorage` offline-first + reintento/cola si no hay señal)
   * `js/builder.js` (motor lógico del armador de rutinas y rotación inteligente)
   * `js/analytics.js` (cálculos de volumen, frecuencia, tendencias y renderizado de gráficas + mapa de calor)
   * `js/svg.js` (diagramas anatómicos frente/espalda reutilizables tanto para tarjetas de ejercicio como para el mapa de calor)
   * `data/exercises.js` (catálogo curado de **250 ejercicios**)

---

## 3. Conexión Permanente a Google Sheets (Zero-Config)

El usuario NO debe tener que volver a pegar ni configurar la URL del Google Sheet cada vez que entra o cambia de navegador:

1. Crear `js/config.js` con una constante clara y fácil de completar una sola vez:

   ```js
   export const APP_CONFIG = {
     DEFAULT_SHEET_URL: "PEGA_AQUI_TU_URL_EXEC", // URL fija de Google Apps Script (/exec)
     AUTO_SYNC_ON_LOAD: true,
     AUTO_SYNC_ON_SAVE: true
   };
   ```
2. **Orden de resolución de URL:**
   * 1º: URL guardada por el usuario en `localStorage` (si decidió sobreescribirla en Ajustes).
   * 2º: `APP_CONFIG.DEFAULT_SHEET_URL` (si es una URL válida que empiece con `https://script.google.com/`).
3. **Auto-sincronización silenciosa:**
   * Al abrir la app, cargar primero desde `localStorage` para arranque instantáneo y en paralelo hacer `GET` automático al Sheet para traer los últimos datos (sesiones, peso, PRs y rutinas).
   * Al terminar una sesión, registrar peso o guardar/editar una rutina, hacer `POST` automático al Sheet en segundo plano.
   * Mostrar un indicador mínimo de estado en la cabecera (ej. puntito verde *Sincronizado* / amarillo *Sincronizando* / gris *Offline - pendiente*) sin molestar ni bloquear la pantalla.
   * Si no hay internet en el gimnasio, guardar en `localStorage` como pendiente y sincronizar automáticamente apenas vuelva la conexión (`online` event o próximo guardado).
4. Conservar el contrato exacto de las 4 pestañas (`Sesiones`, `PesoCorporal`, `PRs_Resumen`, `EstadoApp`), almacenando dentro de `EstadoApp` las rutinas creadas y el historial de rotación.

---

## 4. Corrección Crítica de UI Mobile (Menú Siempre Visible)

* La barra de navegación principal (**Entrenar**, **Rutinas**, **Progreso/Gráficas**, **PRs**, **Ajustes**) **NUNCA debe desaparecer, colapsar ni ocultarse al hacer scroll en mobile**.
* Implementarla como **Bottom Navigation Bar fija**:
  * `position: fixed; bottom: 0; left: 0; right: 0; z-index: 1000;`
  * Respetar `padding-bottom: env(safe-area-inset-bottom);`
  * Evitar `overflow: hidden` o `transform` en ancestros que rompan `position: fixed`.
  * Agregar `padding-bottom` suficiente al contenedor principal (`main`) para que el último botón o tarjeta nunca quede tapado por el menú ni por el timer flotante (el timer flotante debe posicionarse siempre *por encima* de la barra inferior).
  * Usar `100dvh` en lugar de `100vh` para evitar saltos con la barra de direcciones en Android.
* Todos los controles táctiles (botones, chips, inputs, filtros de gráficas) deben tener un área mínima cómoda de `44px` de alto y usarse fácil con el pulgar.

---

## 5. Base de Datos Ampliada: 250 Ejercicios con Variedad Real

Crear en `data/exercises.js` un catálogo real, curado y sin duplicados de **exactamente 250 ejercicios** en español.

### Estructura obligatoria de cada ejercicio:

```js
{
  id: "press_inclinado_mancuernas",
  name: "Press Inclinado con Mancuernas",
  primary: "pecho", // pecho, espalda, hombros, biceps, triceps, cuadriceps, isquios, gluteos, gemelos, core, antebrazos, fullbody
  secondary: ["hombros", "triceps"],
  location: "ambos", // "gym" | "casa" | "ambos"
  equipment: ["mancuernas", "banco"], // barra, mancuernas, polea, maquina, peso_corporal, paralelas, barra_fija, disco, banda, banco
  tier: "compound", // "compound" | "secondary" | "isolation" | "isometric" | "finisher"
  pattern: "push_incline", // para evitar repetir patrones iguales el mismo día
  modality: "standard", // "standard" | "isometric" | "dropset" | "rest_pause" | "descending_failure" | "pyramid" | "amrap"
  defaultSets: 4,
  defaultTarget: "8-10 reps", // o "45-60 seg", "15-12-10-Fallo", "3 drops al fallo", etc.
  defaultRest: 120,
  cue: "Descripción breve y clara de cómo ejecutarlo correctamente en 1-2 frases.",
  tip: "Tempo o ajuste práctico (ej. bajada en 3s, o variante unilateral si el peso en casa es limitado)."
}
```

### Cobertura obligatoria:

* Distribución equilibrada en todos los grupos musculares (pecho, espalda, hombros, bíceps, tríceps, cuádriceps, isquios, glúteos, gemelos, core/abdominales, antebrazos).
* **Con y sin elementos:** gimnasio comercial completo y entrenamiento en casa (peso corporal puro y mancuernas hasta 12.5 kg con variantes unilaterales).
* **Modalidades variadas:**
  * `standard` (series y reps clásicas)
  * `isometric` (por tiempo en segundos, con cronómetro integrado en la tarjeta)
  * `descending_failure` (series descendentes al fallo, ej. 15-12-10-8 al fallo técnico)
  * `dropset` (descarga de peso/dificultad sin descanso hasta el fallo)
  * `rest_pause` (serie al fallo + micropausas de 15-20s + mini-series)
  * `pyramid` (piramidal ascendente/descendente)
  * `amrap` (máximas repeticiones con buena técnica)
* Mostrar un badge sutil con la modalidad en cada tarjeta y adaptar los inputs de las series (cronómetro para isométricos, indicación clara de descarga para dropset/descendente).
* Buscador instantáneo al editar o agregar ejercicios (ignora tildes/mayúsculas, con filtros por músculo, lugar/equipamiento y modalidad).

---

## 6. Armador Inteligente de Rutinas + Rotación con Lógica de Entrenamiento

Sección dedicada **"Rutinas"** que permita:

1. Conservar la rutina híbrida de 5 días actual como preset inicial y permitir crear/guardar múltiples rutinas.
2. Configurar una rutina a medida:
   * Cantidad de días (1 a 7).
   * Por cada día: nombre, lugar (**Gimnasio** o **Casa**, con filtro opcional de equipamiento en casa), **grupos musculares** (selección múltiple con chips), cantidad de ejercicios o duración estimada (30, 45, 60, 75 min) y estilo (*Clásico*, *Variado con dropsets/descendentes/isométricos*, o *Metabólico*).
3. **Motor lógico (`js/builder.js`) al generar o tocar "Rotar ejercicios":**
   * **Filtro estricto:** solo ejercicios compatibles con lugar/equipamiento y grupos musculares elegidos.
   * **Orden fisiológico obligatorio:** `compound` → `secondary` → `isolation` → `isometric` / `core` / `finisher` (`dropset`, `descending_failure`, `rest_pause` siempre al final del músculo o de la sesión).
   * **Diversidad de patrones (`pattern`):** no repetir el mismo patrón mecánico en el mismo día (ej. no dos presses planos ni dos curls idénticos).
   * **Reparto proporcional** entre los músculos seleccionados para ese día.
   * **Memoria de rotación + Anclaje (🔒):** priorizar ejercicios no usados recientemente y permitir anclar con candado (🔒) los ejercicios básicos que el usuario quiera mantener fijos para medir sobrecarga progresiva y PRs.

---

## 7. Pestaña de Progreso, Gráficas y Mapa de Calor Corporal (Mobile-First)

Unificar o potenciar la vista de **Progreso / Analíticas** con visualizaciones limpias, táctiles y rápidas (SVG puro o Chart.js liviano, sin desbordes horizontales en 390px) con selector de rango temporal (**7 días**, **30 días**, **90 días**, **Todo**):

1. **Esquema de Calor Muscular (Body Heatmap SVG - Frente y Espalda):**
   * Dos siluetas anatómicas limpias lado a lado (vista frontal y posterior) que colorean cada grupo muscular en una escala térmica OLED (ej. gris grafito = 0 series → azul/celeste → verde/ámbar → rojo/naranja intenso = mayor carga).
   * Toggle rápido para ver el mapa por **Series efectivas** (sumando `1.0` al músculo principal y `0.5` a los secundarios) o por **Frecuencia (sesiones entrenadas)**.
   * **Interactivo al toque:** tocar cualquier músculo del mapa abre un mini resumen debajo con: sesiones totales, series en el período, última vez entrenado (ej. *"Hace 2 días"*) y ejercicios más hechos para ese músculo.
   * Alerta visual discreta si algún grupo muscular lleva más de 10-14 días sin entrenarse.
2. **Gráficas clave (en tarjetas apiladas mobile-first):**
   * **Consistencia / Calendario semanal:** racha actual, entrenamientos completados por semana y cuadrícula tipo *contribution heatmap* mensual.
   * **Volumen semanal total (kg movidos y series totales):** gráfico de barras o área comparando las últimas semanas (distinguiendo Gym vs Casa).
   * **Evolución de fuerza por ejercicio:** selector de ejercicio (por defecto los básicos o los que tengan más registros) mostrando la curva de **1RM estimado (Epley)** y **Peso máximo** a lo largo del tiempo.
   * **Tendencia de Peso Corporal:** línea con promedio móvil semanal (para suavizar fluctuaciones diarias) arrancando desde el historial guardado.
   * **Distribución de volumen por grupo muscular:** barras horizontales ordenadas de mayor a menor para detectar desbalances de un vistazo (ej. si Pecho está recibiendo el foco deseado frente a otros grupos).
3. **Historial de sesiones** accesible debajo o en sub-pestaña limpia dentro de Progreso, con detalle expandible de cada sesión guardada.

---

## 8. Verificación antes de finalizar

1. Confirmar que `data/exercises.js` tenga **exactamente 250 ejercicios válidos**, sin IDs duplicados y con todos los campos consistentes.
2. Probar en viewport mobile (`390×844`):
   * La barra inferior nunca desaparece al scrollear y el timer flotante no la tapa.
   * El mapa de calor SVG y todas las gráficas se leen sin scroll horizontal ni textos cortados.
   * Tocar músculos en el mapa de calor muestra el detalle correctamente.
3. Verificar que `js/config.js` permita dejar la URL `/exec` fija y que al abrir la app sincronice sola sin pasar por Ajustes.
4. Verificar que el armador de rutinas respete orden fisiológico, diversidad de patrones y ejercicios anclados (🔒).
5. Comprobar que todas las rutas sean relativas (`./`) para GitHub Pages y dejar el resumen de archivos listos para `git push`.