/**
 * Parser limpio para exportaciones Excel del POS (Pharmacy Lite) y constructor de bloques
 * alfabéticos o por departamento completo para el módulo de Inventario Físico.
 */

import * as XLSX from 'xlsx';

function normalizeBarcode(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw).trim().replace(/\s+/g, '').replace(/\//g, '-');
}

function normText(v) {
  return String(v ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function slugifyId(str) {
  return normText(str)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'dept';
}

export function normalizeInitialChar(descripcion) {
  const first = normText(descripcion).charAt(0).toUpperCase();
  if (/^[A-Z]$/.test(first)) return first;
  return '0-9';
}

export function formatExistencia(num) {
  const n = Number(num || 0);
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n - Math.round(n)) < 1e-6) return String(Math.round(n));
  return Number(n.toFixed(4)).toString();
}

function readCellCodeString(cell, fallbackVal) {
  if (!cell) {
    return { text: String(fallbackVal ?? '').trim(), isScientific: false };
  }
  const formatted = cell.w !== undefined ? String(cell.w).trim() : '';
  const rawStr = cell.v !== undefined && cell.v !== null ? String(cell.v).trim() : '';
  const hasScientificText = /[eE][+-]?\d+/.test(formatted) || /[eE][+-]?\d+/.test(rawStr);

  let text = '';
  if (cell.t === 's') {
    text = rawStr;
  } else if (formatted && !hasScientificText && !formatted.includes(',')) {
    text = formatted;
  } else {
    text = rawStr || formatted;
  }

  const lostPrecisionNum = cell.t === 'n' && typeof cell.v === 'number' && Math.abs(cell.v) > 999999999999999;
  return {
    text,
    isScientific: hasScientificText || lostPrecisionNum,
    rawFormatted: formatted || rawStr
  };
}

function parseNumericExistencia(val) {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : NaN;
  }
  const cleaned = String(val ?? '')
    .trim()
    .replace(/[$,\s]/g, '');
  if (!cleaned) return NaN;
  const parsed = parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function isBannerOrRepeatedHeaderRow(rawCodeText, descText, existRaw, colMap) {
  const nc = normText(rawCodeText);
  const nd = normText(descText);

  if (!nc && !nd && (existRaw === undefined || existRaw === null || String(existRaw).trim() === '')) {
    return true;
  }

  // Encabezado repetido de reporte paginado (Pharmacy Lite / Crystal Reports)
  if (
    (nc === 'codigo' || nc === 'ean' || nc === 'clave') &&
    (nd.includes('descripcion') || nd.includes('producto'))
  ) {
    return true;
  }

  // Encabezados de página / totales comunes del reporte
  const combined = `${nc} ${nd}`.trim();
  if (
    combined.startsWith('inventario valorizado') ||
    combined.includes('pharmacy lite') ||
    combined.startsWith('pagina :') ||
    combined.startsWith('fecha:') ||
    (nc === '' && (nd.startsWith('total ') || nd === 'totales' || nd.startsWith('subtotal')))
  ) {
    return true;
  }

  // Fila donde solo viene texto decorativo sin código ni existencia numérica
  if (!nc && Number.isNaN(parseNumericExistencia(existRaw))) {
    // Si tiene columnas de costo/importe numéricas sin código/existencia, podría ser subtotal; si no, banner
    if (colMap.descCol >= 0 && nd.length > 0 && existRaw === undefined) {
      return true;
    }
  }

  return false;
}

/**
 * Parsea el Excel de Pharmacy Lite (o exportación POS compatible), limpia columnas vacías y de
 * costo/importe, cruza departamento contra catálogo maestro y reporta alertas sin romper el índice.
 */
export function parsePosInventoryExcel(arrayBuffer, { baseMap = new Map(), relatedMap = new Map() } = {}) {
  const workbook = XLSX.read(arrayBuffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('El archivo Excel no contiene hojas válidas.');
  }

  const worksheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '' });
  if (!rawRows || rawRows.length === 0) {
    throw new Error('El archivo Excel está vacío.');
  }

  // 1. Detectar dinámicamente la fila de encabezados reales
  let headerRowIdx = -1;
  let codeCol = -1;
  let descCol = -1;
  let existCol = -1;

  const searchLimit = Math.min(rawRows.length, 60);
  for (let r = 0; r < searchLimit; r++) {
    const row = rawRows[r];
    if (!Array.isArray(row)) continue;

    let cCode = -1;
    let cDesc = -1;
    let cExist = -1;

    for (let c = 0; c < row.length; c++) {
      const h = normText(row[c]);
      if (!h) continue;
      if (cCode === -1 && /^(codigo|ean|codigo de barras|clave|upc|barras)$/.test(h)) {
        cCode = c;
      } else if (cDesc === -1 && /^(descripcion|producto|nombre|articulo)$/.test(h)) {
        cDesc = c;
      } else if (cExist === -1 && /^(existencia|existencias|exist|stock|cantidad|inventario)$/.test(h)) {
        cExist = c;
      }
    }

    if (cCode !== -1 && cDesc !== -1 && cExist !== -1) {
      headerRowIdx = r;
      codeCol = cCode;
      descCol = cDesc;
      existCol = cExist;
      break;
    }
  }

  if (headerRowIdx === -1) {
    throw new Error(
      'No se detectaron los encabezados "Código", "Descripción" y "Existencia". Verifica que sea el reporte del POS.'
    );
  }

  const colMap = { codeCol, descCol, existCol };
  const mergedMap = new Map();
  const duplicateEanSet = new Map();
  const scientificCodes = [];
  const missingEanRows = [];
  let negativeStockCount = 0;
  let zeroStockCount = 0;
  let positiveStockCount = 0;
  let processedRows = 0;

  for (let r = headerRowIdx + 1; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!Array.isArray(row) || row.length === 0) continue;

    const codeCellAddr = XLSX.utils.encode_cell({ c: codeCol, r });
    const codeCell = worksheet[codeCellAddr] || null;
    const { text: rawCodeText, isScientific, rawFormatted } = readCellCodeString(codeCell, row[codeCol]);
    const cleanDesc = String(row[descCol] ?? '').trim().toUpperCase();
    const existRaw = row[existCol];

    if (isBannerOrRepeatedHeaderRow(rawCodeText, cleanDesc, existRaw, colMap)) {
      continue;
    }

    const parsedExist = parseNumericExistencia(existRaw);

    if (!rawCodeText) {
      if (cleanDesc || !Number.isNaN(parsedExist)) {
        missingEanRows.push({
          rowNumber: r + 1,
          descripcion: cleanDesc || '(Sin descripción)',
          existencia: Number.isNaN(parsedExist) ? 0 : parsedExist
        });
      }
      continue;
    }

    if (isScientific) {
      scientificCodes.push({
        rowNumber: r + 1,
        raw: rawFormatted || rawCodeText,
        descripcion: cleanDesc
      });
    }

    const ean = normalizeBarcode(rawCodeText);
    if (!ean) {
      missingEanRows.push({
        rowNumber: r + 1,
        descripcion: cleanDesc || '(Sin descripción)',
        existencia: Number.isNaN(parsedExist) ? 0 : parsedExist
      });
      continue;
    }

    const existencia = Number.isNaN(parsedExist) ? 0 : parsedExist;
    processedRows++;

    if (mergedMap.has(ean)) {
      const existing = mergedMap.get(ean);
      const prevExist = existing.existenciaPos;
      existing.existenciaPos = Number((prevExist + existencia).toFixed(4));
      if (!existing.descripcion && cleanDesc) existing.descripcion = cleanDesc;

      const dupEntry = duplicateEanSet.get(ean) || {
        ean,
        descripcion: existing.descripcion,
        occurrences: 1,
        summedValues: [prevExist]
      };
      dupEntry.occurrences += 1;
      dupEntry.summedValues.push(existencia);
      dupEntry.totalExistencia = existing.existenciaPos;
      duplicateEanSet.set(ean, dupEntry);
    } else {
      let depto = '';
      const directMaster = baseMap.get(ean);
      if (directMaster?.departamento) {
        depto = String(directMaster.departamento).trim();
      } else {
        const rel = relatedMap.get(ean);
        if (rel?.codigoMaestro) {
          const masterByRel = baseMap.get(String(rel.codigoMaestro));
          if (masterByRel?.departamento) {
            depto = String(masterByRel.departamento).trim();
          }
        }
      }

      mergedMap.set(ean, {
        ean,
        descripcion: cleanDesc || directMaster?.descripcion || 'SIN DESCRIPCIÓN',
        existenciaPos: existencia,
        departamento: depto || 'Sin departamento'
      });
    }
  }

  const items = Array.from(mergedMap.values());
  const deptCountsMap = new Map();

  for (const item of items) {
    if (item.existenciaPos > 0) positiveStockCount++;
    else if (item.existenciaPos < 0) negativeStockCount++;
    else zeroStockCount++;

    const deptName = item.departamento || 'Sin departamento';
    if (!deptCountsMap.has(deptName)) {
      deptCountsMap.set(deptName, {
        departamento: deptName,
        total: 0,
        activos: 0,
        cero: 0,
        negativos: 0,
        letterCounts: {}
      });
    }
    const stat = deptCountsMap.get(deptName);
    stat.total += 1;
    if (item.existenciaPos > 0) {
      stat.activos += 1;
      const ch = normalizeInitialChar(item.descripcion);
      stat.letterCounts[ch] = (stat.letterCounts[ch] || 0) + 1;
    } else if (item.existenciaPos < 0) {
      stat.negativos += 1;
    } else {
      stat.cero += 1;
    }
  }

  const departamentos = Array.from(deptCountsMap.values()).sort((a, b) => b.activos - a.activos);

  return {
    items,
    departamentos,
    stats: {
      headerRow: headerRowIdx + 1,
      processedRows,
      totalCatalogo: items.length,
      totalConExistencia: positiveStockCount,
      zeroStockCount,
      negativeStockCount
    },
    alerts: {
      scientificCodes,
      missingEanRows,
      duplicateEans: Array.from(duplicateEanSet.values()),
      negativeStockCount
    }
  };
}

export const DEFAULT_ALPHA_RANGES = [
  { key: 'A-F', label: 'A-F', start: 'A', end: 'F' },
  { key: 'G-M', label: 'G-M', start: 'G', end: 'M' },
  { key: 'N-Z', label: 'N-Z', start: 'N', end: 'Z' },
  { key: '0-9', label: '0-9 / Otros', isOther: true }
];

/**
 * Parsea letras sueltas (ej. "I", "A, B, C"), rangos (ej. "A-F, G-M") o "0-9".
 * Agrega automáticamente "0-9 / Otros" únicamente cuando los rangos cubren todo A-Z.
 */
export function parseAlphaRangesInput(rawStr) {
  const tokens = String(rawStr || '')
    .split(/[,;]+/)
    .map(p => p.trim().toUpperCase())
    .filter(Boolean)
    .flatMap(part => {
      if (!part.includes('-') && /^[A-Z](\s+[A-Z])+$/.test(part)) {
        return part.split(/\s+/);
      }
      return [part];
    });

  const ranges = [];
  const seenKeys = new Set();
  const coveredLetters = new Set();
  let hasExplicitOther = false;

  const addRange = (rangeObj) => {
    if (seenKeys.has(rangeObj.key)) return;
    seenKeys.add(rangeObj.key);
    ranges.push(rangeObj);
  };

  for (const part of tokens) {
    if (part === '0-9' || part === 'OTROS' || part === '0-9 / OTROS') {
      hasExplicitOther = true;
      addRange({ key: '0-9', label: '0-9 / Otros', isOther: true });
      continue;
    }

    const singleMatch = part.match(/^([A-Z])$/);
    if (singleMatch) {
      const ch = singleMatch[1];
      coveredLetters.add(ch);
      addRange({ key: ch, label: ch, start: ch, end: ch });
      continue;
    }

    const rangeMatch = part.match(/^([A-Z])\s*-\s*([A-Z])$/);
    if (rangeMatch && rangeMatch[1] <= rangeMatch[2]) {
      const start = rangeMatch[1];
      const end = rangeMatch[2];
      for (let code = start.charCodeAt(0); code <= end.charCodeAt(0); code++) {
        coveredLetters.add(String.fromCharCode(code));
      }
      if (start === end) {
        addRange({ key: start, label: start, start, end });
      } else {
        addRange({ key: `${start}-${end}`, label: `${start}-${end}`, start, end });
      }
    }
  }

  if (ranges.length > 0 && !hasExplicitOther && coveredLetters.size === 26) {
    addRange({ key: '0-9', label: '0-9 / Otros', isOther: true });
  }

  return ranges;
}

/**
 * Calcula en O(26) cuántas claves activas (>0) coinciden con la configuración de letras de un departamento.
 */
export function countDeptActivosForConfig(deptStat, cfg) {
  if (!deptStat) return 0;
  if (!cfg || cfg.mode !== 'alpha') return Number(deptStat.activos || 0);
  const ranges = Array.isArray(cfg.ranges) ? cfg.ranges : [];
  if (ranges.length === 0) return 0;

  let total = 0;
  for (const [ch, count] of Object.entries(deptStat.letterCounts || {})) {
    const matched = ranges.some(rDef => {
      if (rDef.isOther || rDef.key === '0-9') return ch === '0-9';
      if (ch === '0-9') return false;
      return ch >= rDef.start && ch <= rDef.end;
    });
    if (matched) total += Number(count || 0);
  }
  return total;
}

/**
 * Construye un mapa { [departamento]: "I" | "A-F, G-M" } solo para departamentos divididos o filtrados por letra.
 */
export function buildScopeLettersMap(bloquesMapOrArray) {
  const list = Array.isArray(bloquesMapOrArray)
    ? bloquesMapOrArray
    : Object.values(bloquesMapOrArray || {});
  const map = {};
  for (const b of list) {
    if (!b?.dept || !b?.letras || b.letras === 'TODO') continue;
    if (!map[b.dept]) map[b.dept] = [];
    if (!map[b.dept].includes(b.letras)) {
      map[b.dept].push(b.letras);
    }
  }
  const formatted = {};
  for (const [dept, arr] of Object.entries(map)) {
    formatted[dept] = arr.join(', ');
  }
  return formatted;
}

export function matchAlphaRange(descripcion, rangeDef) {
  const ch = normalizeInitialChar(descripcion);
  if (rangeDef.isOther || rangeDef.key === '0-9') {
    return ch === '0-9';
  }
  if (ch === '0-9') return false;
  return ch >= rangeDef.start && ch <= rangeDef.end;
}

/**
 * Construye los bloques configurados según la preferencia por departamento ('single' o 'alpha' con letras/rangos)
 * y genera el payload compacto listo para comprimir.
 */
export function buildCompactInventoryPayload({
  items = [],
  departamentos = [],
  deptSplitConfig = {}, // { [deptName]: { mode: 'single' | 'alpha', ranges?: [{ label, start, end, isOther }] } }
  selectedDepts = null // Array opcional con los departamentos incluidos (por defecto todos)
}) {
  const allowedSet = Array.isArray(selectedDepts) && selectedDepts.length > 0
    ? new Set(selectedDepts)
    : null;

  const filteredDepartamentos = allowedSet
    ? departamentos.filter(d => allowedSet.has(d.departamento || 'Sin departamento'))
    : departamentos;
  const filteredItems = allowedSet
    ? items.filter(it => allowedSet.has(it.departamento || 'Sin departamento'))
    : items;

  const depts = filteredDepartamentos.map(d => d.departamento || 'Sin departamento');
  if (
    filteredItems.some(it => !it.departamento || it.departamento === 'Sin departamento') &&
    !depts.includes('Sin departamento')
  ) {
    depts.push('Sin departamento');
  }
  const deptIndexMap = new Map(depts.map((name, idx) => [name, idx]));

  const bloques = [];
  const includedItems = [];

  for (let deptIdx = 0; deptIdx < depts.length; deptIdx++) {
    const deptName = depts[deptIdx];
    const deptItems = filteredItems.filter(it => (it.departamento || 'Sin departamento') === deptName);
    if (deptItems.length === 0) continue;

    const cfg = deptSplitConfig[deptName] || { mode: 'single' };
    const slug = slugifyId(deptName);

    if (cfg.mode !== 'alpha') {
      includedItems.push(...deptItems);
      const esperados = deptItems.filter(it => it.existenciaPos > 0).length;
      bloques.push({
        id: `${slug}_ALL`,
        label: deptName,
        dept: deptName,
        deptIdx,
        letras: 'TODO',
        esperados,
        totalItems: deptItems.length,
        rangeDef: null
      });
    } else {
      const ranges = Array.isArray(cfg.ranges) ? cfg.ranges : DEFAULT_ALPHA_RANGES;
      if (ranges.length === 0) continue;

      const deptMatchedSet = new Set();
      for (const rDef of ranges) {
        const rangeItems = deptItems.filter(
          it => !deptMatchedSet.has(it) && matchAlphaRange(it.descripcion, rDef)
        );
        if (rangeItems.length === 0) continue;
        for (const it of rangeItems) deptMatchedSet.add(it);
        const esperados = rangeItems.filter(it => it.existenciaPos > 0).length;
        const rangeSlug = String(rDef.key || rDef.label || 'R').replace(/[^a-zA-Z0-9-]+/g, '');
        bloques.push({
          id: `${slug}_${rangeSlug}`,
          label: `${deptName} (${rDef.label})`,
          dept: deptName,
          deptIdx,
          letras: rDef.label,
          esperados,
          totalItems: rangeItems.length,
          rangeDef: rDef
        });
      }
      if (deptMatchedSet.size > 0) {
        includedItems.push(...deptMatchedSet);
      }
    }
  }

  // Tupla compacta: [ean, descripcion, existenciaPos, deptIdx]
  const compactItems = includedItems.map(it => [
    it.ean,
    it.descripcion,
    it.existenciaPos,
    deptIndexMap.get(it.departamento || 'Sin departamento') ?? (depts.length - 1)
  ]);

  const payload = {
    v: 1,
    depts,
    bloques: bloques.map(({ id, label, dept, deptIdx, letras, esperados, totalItems, rangeDef }) => ({
      id,
      label,
      dept,
      deptIdx,
      letras,
      esperados,
      totalItems,
      rangeDef
    })),
    items: compactItems
  };

  let totalConExistencia = 0;
  let negativeStockCount = 0;
  for (const it of includedItems) {
    if (it.existenciaPos > 0) totalConExistencia++;
    else if (it.existenciaPos < 0) negativeStockCount++;
  }

  const activeDepts = Array.from(new Set(bloques.map(b => b.dept)));

  return {
    payload,
    bloques,
    stats: {
      totalCatalogo: includedItems.length,
      totalConExistencia,
      negativeStockCount,
      departamentosIncluidos: activeDepts
    }
  };
}

/**
 * Dado un payload descomprimido, indexa productos en memoria O(1) y resuelve a qué bloque pertenece cada EAN.
 */
export function hydrateInventoryPayload(payload) {
  const depts = Array.isArray(payload?.depts) ? payload.depts : [];
  const bloques = Array.isArray(payload?.bloques) ? payload.bloques : [];
  const rawItems = Array.isArray(payload?.items) ? payload.items : [];

  const blocksByDeptIdx = new Map();
  for (const b of bloques) {
    if (!blocksByDeptIdx.has(b.deptIdx)) blocksByDeptIdx.set(b.deptIdx, []);
    blocksByDeptIdx.get(b.deptIdx).push(b);
  }

  const itemsMap = new Map();
  const blockItemsMap = new Map();
  for (const b of bloques) blockItemsMap.set(b.id, []);

  for (const tuple of rawItems) {
    const [ean, descripcion, existenciaPos, deptIdx] = tuple;
    const deptName = depts[deptIdx] || 'Sin departamento';
    const candidates = blocksByDeptIdx.get(deptIdx) || [];
    let bloqueId = '';
    if (candidates.length === 1 && !candidates[0].rangeDef) {
      bloqueId = candidates[0].id;
    } else {
      const matched = candidates.find(b => !b.rangeDef || matchAlphaRange(descripcion, b.rangeDef));
      bloqueId = matched ? matched.id : (candidates[0]?.id || '');
    }

    const hydrated = {
      ean: String(ean),
      descripcion: String(descripcion || ''),
      existenciaPos: Number(existenciaPos || 0),
      deptIdx,
      departamento: deptName,
      bloqueId
    };

    itemsMap.set(hydrated.ean, hydrated);
    if (bloqueId && blockItemsMap.has(bloqueId)) {
      blockItemsMap.get(bloqueId).push(hydrated);
    }
  }

  return {
    depts,
    bloques,
    itemsMap,
    blockItemsMap,
    totalItems: itemsMap.size
  };
}
