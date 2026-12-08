/**
 * Codificador vectorial Code 128 (Subconjunto B) para generar códigos de barras nítidos
 * en vistas previas SVG y etiquetas PDF de tamaño personalizado (ej. 60 mm x 15 mm).
 */

const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112'
];

const START_B = 104;
const STOP_CODE = 106;

/**
 * Normaliza un texto para que sea válido en Code 128B (ASCII imprimible 32..126).
 */
export function sanitizeBarcodeText(raw) {
  const cleaned = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '-')
    .trim();
  return cleaned || 'ACT-0001';
}

/**
 * Codifica una cadena en módulos binarios (1 = barra negra, 0 = espacio blanco).
 * @returns {{ text: string, modules: number[] }}
 */
export function encodeCode128B(rawText) {
  const text = sanitizeBarcodeText(rawText);
  const codes = [START_B];
  let checksum = START_B;

  for (let i = 0; i < text.length; i++) {
    const charCode = text.charCodeAt(i);
    const val = charCode >= 32 && charCode <= 126 ? charCode - 32 : 13; // '-' fallback
    codes.push(val);
    checksum += val * (i + 1);
  }

  codes.push(checksum % 103);
  codes.push(STOP_CODE);

  const modules = [];
  for (let c = 0; c < codes.length; c++) {
    const pattern = CODE128_PATTERNS[codes[c]] || CODE128_PATTERNS[0];
    let isBar = true;
    for (let p = 0; p < pattern.length; p++) {
      const width = Number(pattern[p]);
      for (let w = 0; w < width; w++) {
        modules.push(isBar ? 1 : 0);
      }
      isBar = !isBar;
    }
  }

  return { text, modules };
}

/**
 * Convierte módulos binarios en segmentos agrupados { start, length } para dibujar
 * barras vectoriales compactas en SVG o PDF sin dibujar rectángulos redundantes.
 */
export function getCode128BarRuns(rawText) {
  const { text, modules } = encodeCode128B(rawText);
  const runs = [];
  let i = 0;
  while (i < modules.length) {
    if (modules[i] === 1) {
      const start = i;
      while (i < modules.length && modules[i] === 1) i++;
      runs.push({ start, length: i - start });
    } else {
      i++;
    }
  }
  return { text, totalModules: modules.length, runs };
}
