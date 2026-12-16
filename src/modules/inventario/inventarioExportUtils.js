/**
 * Exportación de resultados de Inventario Físico a Excel (.xlsx multi-pestaña con ExcelJS)
 * y reporte general PDF (jsPDF + autotable), manteniendo la línea sobria del ERP.
 */

import { downloadThenShareFile } from '../../shared/shareUtils';
import { buildScopeLettersMap, formatExistencia } from './posExcelParser';
import {
  computeTimingMetrics,
  formatDurationMs,
  formatAvgSeconds
} from './inventarioConsolidation';

function resolveScopeMeta(sessionDoc, meta, resumenDepts) {
  const deptIncluidos = meta?.departamentosIncluidos || sessionDoc?.departamentosIncluidos || resumenDepts.map(d => d.departamento);
  const deptExcluidos = meta?.departamentosExcluidos || sessionDoc?.departamentosExcluidos || [];
  const deptTotalPos = meta?.departamentosTotalPos || sessionDoc?.departamentosTotalPos || (deptIncluidos.length + deptExcluidos.length);
  const alcanceLetras = meta?.alcanceLetras || sessionDoc?.alcanceLetras || buildScopeLettersMap(sessionDoc?.bloques);
  const formattedIncluidos = deptIncluidos.map(d => (alcanceLetras[d] ? `${d} (${alcanceLetras[d]})` : d));
  const hasLetterFilter = Object.keys(alcanceLetras).length > 0;
  return { deptIncluidos, deptExcluidos, deptTotalPos, alcanceLetras, formattedIncluidos, hasLetterFilter };
}

function formatShortDateTime(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return '-';
  }
}

const TIPO_LABEL = {
  faltante: 'Faltante',
  sobrante: 'Sobrante',
  sobrante_cero: 'Sobrante (Exist. 0)',
  no_escaneado: 'No escaneado',
  negativo_pos: 'Negativo en POS'
};

const LETTER_LANDSCAPE_SETUP = {
  paperSize: 1,
  orientation: 'landscape',
  fitToPage: true,
  fitToWidth: 1,
  fitToHeight: 0,
  margins: {
    left: 0.35,
    right: 0.35,
    top: 0.45,
    bottom: 0.45,
    header: 0.2,
    footer: 0.2
  }
};

const CELL_BORDER = {
  top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
};

const NAVY_PRIMARY_ARGB = 'FF0F2C59';
const NAVY_SECONDARY_ARGB = 'FF163A70';
const NAVY_TINT_SOFT_ARGB = 'FFEFF6FF';
const NAVY_TINT_BAND_ARGB = 'FFDBEAFE';

function applyBannerAndSubtitle(sheet, lastColLetter, title, subtitle) {
  sheet.mergeCells(`A1:${lastColLetter}1`);
  const titleCell = sheet.getCell('A1');
  titleCell.value = title;
  titleCell.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY_PRIMARY_ARGB } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
  sheet.getRow(1).height = 28;

  sheet.mergeCells(`A2:${lastColLetter}2`);
  const subCell = sheet.getCell('A2');
  subCell.value = subtitle;
  subCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: NAVY_PRIMARY_ARGB } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY_TINT_SOFT_ARGB } };
  subCell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  sheet.getRow(2).height = 22;
}

function styleTableHeaderRow(row, colCount) {
  row.height = 24;
  for (let c = 1; c <= colCount; c++) {
    const cell = row.getCell(c);
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY_SECONDARY_ARGB } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = CELL_BORDER;
  }
}

function computeWrappedHeight(pairs = [], minHeight = 20) {
  let maxLines = 1;
  for (const [text, colWidth] of pairs) {
    const str = String(text || '');
    if (!str) continue;
    const usable = Math.max(8, colWidth - 2);
    let lines = 0;
    for (const part of str.split('\n')) {
      lines += Math.max(1, Math.ceil(part.length / usable));
    }
    if (lines > maxLines) maxLines = lines;
  }
  return Math.max(minHeight, maxLines * 14.5 + 6);
}

function populateItemsSheet(sheet, { title, subtitle, rows }) {
  sheet.columns = [
    { key: 'ean', width: 18 },
    { key: 'descripcion', width: 38 },
    { key: 'departamento', width: 22 },
    { key: 'tipo', width: 18 },
    { key: 'existenciaPos', width: 12 },
    { key: 'contadoGlobal', width: 12 },
    { key: 'diferencia', width: 12 },
    { key: 'etiquetas', width: 16 },
    { key: 'notas', width: 26 }
  ];

  applyBannerAndSubtitle(sheet, 'I', title, subtitle);
  sheet.getRow(3).height = 8;

  const headerRow = sheet.getRow(4);
  headerRow.values = [
    'EAN / CÓDIGO',
    'DESCRIPCIÓN',
    'DEPARTAMENTO',
    'TIPO',
    'EXIST. POS',
    'CONTADO',
    'DIFERENCIA',
    'ETIQUETAS',
    'NOTAS / OBSERVACIONES'
  ];
  styleTableHeaderRow(headerRow, 9);

  if (rows.length === 0) {
    sheet.mergeCells('A5:I5');
    const emptyCell = sheet.getCell('A5');
    emptyCell.value = 'Sin registros en esta categoría.';
    emptyCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF64748B' } };
    emptyCell.alignment = { vertical: 'middle', horizontal: 'center' };
    for (let c = 1; c <= 9; c++) {
      sheet.getRow(5).getCell(c).border = CELL_BORDER;
    }
    sheet.getRow(5).height = 24;
  } else {
    rows.forEach((it, idx) => {
      const rowNum = 5 + idx;
      const r = sheet.getRow(rowNum);
      const etiquetasTxt = (it.etiquetas || []).join(', ') || '-';
      const notasTxt = (it.notas || []).join(' | ') || (it.ajusteManual ? 'Ajustado en cierre' : '-');
      const dif = Number(it.diferencia || 0);

      r.values = [
        String(it.ean || ''),
        String(it.descripcion || ''),
        String(it.departamento || ''),
        TIPO_LABEL[it.tipo] || it.tipo,
        Number(it.existenciaPos || 0),
        Number(it.contadoGlobal || 0),
        dif,
        etiquetasTxt,
        notasTxt
      ];

      r.height = computeWrappedHeight([
        [it.descripcion, 38],
        [it.departamento, 22],
        [etiquetasTxt, 16],
        [notasTxt, 26]
      ], 20);

      for (let c = 1; c <= 9; c++) {
        const cell = r.getCell(c);
        const isDiffCol = c === 7;
        const diffColor = dif < 0 ? 'FFB91C1C' : (dif > 0 ? 'FFB45309' : 'FF0F172A');

        cell.font = {
          name: 'Calibri',
          size: 10,
          bold: isDiffCol && dif !== 0,
          color: { argb: isDiffCol ? diffColor : 'FF0F172A' }
        };
        cell.border = CELL_BORDER;
        cell.alignment = {
          vertical: 'middle',
          horizontal: c === 1 || c === 4 ? 'center' : ([5, 6, 7].includes(c) ? 'right' : 'left'),
          wrapText: true
        };
        if (c === 1) cell.numFmt = '@';
        if ([5, 6].includes(c)) cell.numFmt = '#,##0.##';
        if (c === 7) cell.numFmt = '+#,##0.##;-#,##0.##;0';
        if (idx % 2 === 1) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        }
      }
    });

    sheet.autoFilter = {
      from: { row: 4, column: 1 },
      to: { row: 4 + rows.length, column: 9 }
    };
  }

  sheet.views = [{ state: 'frozen', ySplit: 4, showGridLines: true }];
  sheet.pageSetup = {
    ...LETTER_LANDSCAPE_SETUP,
    printTitlesRow: '1:4'
  };
}

/**
 * Exporta libro Excel (.xlsx) con 4 pestañas estructuradas para impresión Carta Horizontal:
 * Resumen, Inconsistencias, No escaneados, Sobrantes_Existencia0
 */
export async function exportInventarioExcel({ sessionDoc, meta, inconsistencias = [] }) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ERP Control';
  wb.created = new Date();

  const code = sessionDoc?.codigoSesion || meta?.codigoSesion || 'INV';
  const sucursal = sessionDoc?.sucursal || meta?.sucursal || '-';
  const cerradoPor = meta?.cerradoPor || sessionDoc?.creadoPor || '-';
  const fechaCierre = formatShortDateTime(meta?.cerradoEn || sessionDoc?.cerradoEn);
  const kpis = meta?.kpis || {};
  const depts = meta?.resumenDepartamentos || [];
  const scope = resolveScopeMeta(sessionDoc, meta, depts);
  const timingSummary = (meta?.tiempos && Array.isArray(meta?.resumenBloques))
    ? { tiempos: meta.tiempos, resumenBloques: meta.resumenBloques }
    : computeTimingMetrics({ sessionDoc, consolidation: { kpis }, closedAtIso: meta?.cerradoEn || sessionDoc?.cerradoEn });
  const tiempos = timingSummary.tiempos || {};
  const resumenBloques = timingSummary.resumenBloques || [];

  const subHeader = `Sucursal: ${sucursal}   •   Cierre: ${fechaCierre}   •   Responsable: ${cerradoPor}`;

  // 1. Resumen (rejilla fija de 9 columnas A..I diseñada para Carta Horizontal)
  const wsResumen = wb.addWorksheet('Resumen');
  wsResumen.columns = [
    { key: 'dept', width: 28 },
    { key: 'esperados', width: 14 },
    { key: 'escaneados', width: 13 },
    { key: 'exactos', width: 11 },
    { key: 'faltantes', width: 11 },
    { key: 'sobrantes', width: 11 },
    { key: 'sobrCero', width: 14 },
    { key: 'noEsc', width: 15 },
    { key: 'dif', width: 14 }
  ];

  applyBannerAndSubtitle(
    wsResumen,
    'I',
    `REPORTE DE INVENTARIO DE PRODUCTOS — ${code}`,
    subHeader
  );

  let nextRow = 3;

  // Bloque de alcance (departamentos y letras) envuelto limpiamente en todo el ancho A..I
  const alcanceIncluidosTxt = scope.deptExcluidos.length > 0 || scope.hasLetterFilter
    ? `Alcance (${scope.deptIncluidos.length} de ${scope.deptTotalPos} deptos): ${scope.formattedIncluidos.join(', ')}`
    : `Alcance: Todos los departamentos (${scope.deptIncluidos.length})`;

  wsResumen.mergeCells(`A${nextRow}:I${nextRow}`);
  const incCell = wsResumen.getCell(`A${nextRow}`);
  incCell.value = alcanceIncluidosTxt;
  incCell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF1E293B' } };
  incCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
  incCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
  for (let c = 1; c <= 9; c++) wsResumen.getRow(nextRow).getCell(c).border = CELL_BORDER;
  wsResumen.getRow(nextRow).height = computeWrappedHeight([[alcanceIncluidosTxt, 126]], 20);
  nextRow++;

  if (scope.deptExcluidos.length > 0) {
    const exclTxt = `Excluidos del conteo (${scope.deptExcluidos.length}): ${scope.deptExcluidos.join(', ')}`;
    wsResumen.mergeCells(`A${nextRow}:I${nextRow}`);
    const excCell = wsResumen.getCell(`A${nextRow}`);
    excCell.value = exclTxt;
    excCell.font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF475569' } };
    excCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
    excCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    for (let c = 1; c <= 9; c++) wsResumen.getRow(nextRow).getCell(c).border = CELL_BORDER;
    wsResumen.getRow(nextRow).height = computeWrappedHeight([[exclTxt, 126]], 20);
    nextRow++;
  }

  wsResumen.getRow(nextRow).height = 10;
  nextRow++;

  // Tablas paralelas de KPIs: Izquierda (A..C) | Espacio (D) | Derecha (E..I)
  const kpiHeaderRowNum = nextRow;
  wsResumen.mergeCells(`A${kpiHeaderRowNum}:B${kpiHeaderRowNum}`);
  wsResumen.getCell(`A${kpiHeaderRowNum}`).value = 'INDICADOR DE CONTEO';
  wsResumen.getCell(`C${kpiHeaderRowNum}`).value = 'VALOR';
  wsResumen.mergeCells(`E${kpiHeaderRowNum}:G${kpiHeaderRowNum}`);
  wsResumen.getCell(`E${kpiHeaderRowNum}`).value = 'DIFERENCIAS Y UNIDADES';
  wsResumen.mergeCells(`H${kpiHeaderRowNum}:I${kpiHeaderRowNum}`);
  wsResumen.getCell(`H${kpiHeaderRowNum}`).value = 'VALOR';
  wsResumen.getRow(kpiHeaderRowNum).height = 22;

  for (const col of [1, 2, 3, 5, 6, 7, 8, 9]) {
    const cell = wsResumen.getRow(kpiHeaderRowNum).getCell(col);
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY_SECONDARY_ARGB } };
    cell.alignment = {
      vertical: 'middle',
      horizontal: [3, 8, 9].includes(col) ? 'center' : 'left'
    };
    cell.border = CELL_BORDER;
  }
  nextRow++;

  const totalPosActivos = Number(kpis.totalConExistencia ?? 0);
  const exactosVal = Number(kpis.exactos ?? 0);
  const exactitudPct = totalPosActivos > 0 ? Number(((exactosVal / totalPosActivos) * 100).toFixed(1)) : 0;
  const difNetaVal = Number(kpis.diferenciaNeta ?? 0);

  const leftKpis = [
    ['Departamentos inventariados', scope.deptExcluidos.length > 0 || scope.hasLetterFilter ? `${scope.deptIncluidos.length} de ${scope.deptTotalPos}` : `Todos (${scope.deptIncluidos.length})`, '@'],
    ['Total SKUs en sesión', Number(kpis.totalCatalogo ?? 0), '#,##0'],
    ['SKUs con existencia > 0', totalPosActivos, '#,##0'],
    ['SKUs escaneados únicos', Number(kpis.totalEscaneadosUnicos ?? 0), '#,##0'],
    ['SKUs exactos', exactosVal, '#,##0'],
    ['No escaneados (exist. > 0)', Number(kpis.noEscaneadosCount ?? 0), '#,##0'],
    ['Negativos previos en POS', Number(kpis.negativosPosCount ?? 0), '#,##0'],
    ['Inicio (1er escaneo)', tiempos.primerEscaneoEn ? formatShortDateTime(tiempos.primerEscaneoEn) : '-', '@'],
    ['Duración total de sesión', formatDurationMs(tiempos.duracionSesionMs), '@']
  ];

  const rightKpis = [
    ['SKUs con faltante', Number(kpis.faltantesCount ?? 0), '#,##0'],
    ['SKUs con sobrante', Number(kpis.sobrantesCount ?? 0), '#,##0'],
    ['Sobrantes c/ exist. <= 0', Number(kpis.sobrantesCeroCount ?? 0), '#,##0'],
    ['Unidades esperadas POS', Number(kpis.unidadesEsperadas ?? 0), '#,##0.##'],
    ['Unidades contadas globales', Number(kpis.unidadesContadas ?? 0), '#,##0.##'],
    ['Diferencia neta unidades', difNetaVal, '+#,##0.##;-#,##0.##;0'],
    ['Exactitud de conteo (%)', `${exactitudPct}%`, '@'],
    ['Tiempo acumulado bloques', formatDurationMs(tiempos.tiempoAcumuladoMs), '@'],
    ['Promedio por producto', formatAvgSeconds(tiempos.promedioSegPorProducto), '@']
  ];

  for (let i = 0; i < leftKpis.length; i++) {
    const rNum = nextRow++;
    const r = wsResumen.getRow(rNum);
    r.height = 20;
    const [lLabel, lVal, lFmt] = leftKpis[i];
    const [rLabel, rVal, rFmt] = rightKpis[i];

    wsResumen.mergeCells(`A${rNum}:B${rNum}`);
    r.getCell(1).value = lLabel;
    r.getCell(3).value = lVal;

    wsResumen.mergeCells(`E${rNum}:G${rNum}`);
    wsResumen.mergeCells(`H${rNum}:I${rNum}`);
    r.getCell(5).value = rLabel;
    r.getCell(8).value = rVal;

    const stripe = i % 2 === 1;
    for (const c of [1, 2, 3, 5, 6, 7, 8, 9]) {
      const cell = r.getCell(c);
      const isValCol = [3, 8, 9].includes(c);
      const isDiffRow = rLabel === 'Diferencia neta unidades' && [8, 9].includes(c);
      let textColor = 'FF0F172A';
      if (isDiffRow && difNetaVal < 0) textColor = 'FFB91C1C';
      else if (isDiffRow && difNetaVal > 0) textColor = 'FFB45309';

      cell.font = { name: 'Calibri', size: 10, bold: isValCol, color: { argb: textColor } };
      cell.alignment = { vertical: 'middle', horizontal: isValCol ? 'right' : 'left' };
      cell.border = CELL_BORDER;
      if (stripe) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
    }
    r.getCell(3).numFmt = lFmt;
    r.getCell(8).numFmt = rFmt;
  }

  wsResumen.getRow(nextRow).height = 12;
  nextRow++;

  // Tabla de Resumen por Departamento (A..I)
  wsResumen.mergeCells(`A${nextRow}:I${nextRow}`);
  const deptBannerCell = wsResumen.getCell(`A${nextRow}`);
  deptBannerCell.value = 'DESGLOSE POR DEPARTAMENTO';
  deptBannerCell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: NAVY_PRIMARY_ARGB } };
  deptBannerCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY_TINT_BAND_ARGB } };
  deptBannerCell.alignment = { vertical: 'middle', horizontal: 'left' };
  for (let c = 1; c <= 9; c++) wsResumen.getRow(nextRow).getCell(c).border = CELL_BORDER;
  wsResumen.getRow(nextRow).height = 22;
  nextRow++;

  const deptHeaderRow = wsResumen.getRow(nextRow++);
  deptHeaderRow.values = [
    'DEPARTAMENTO',
    'ESPERADOS (>0)',
    'ESCANEADOS',
    'EXACTOS',
    'FALTANTES',
    'SOBRANTES',
    'SOBR. EXIST. 0',
    'NO ESCANEADOS',
    'DIF. UNIDADES'
  ];
  styleTableHeaderRow(deptHeaderRow, 9);

  const totals = {
    clavesEsperadas: 0,
    escaneadas: 0,
    exactas: 0,
    faltantes: 0,
    sobrantes: 0,
    sobrantesCero: 0,
    noEscaneadas: 0,
    diferenciaUnidades: 0
  };

  depts.forEach((d, idx) => {
    const r = wsResumen.getRow(nextRow++);
    const dif = Number(d.diferenciaUnidades || 0);
    totals.clavesEsperadas += Number(d.clavesEsperadas || 0);
    totals.escaneadas += Number(d.escaneadas || 0);
    totals.exactas += Number(d.exactas || 0);
    totals.faltantes += Number(d.faltantes || 0);
    totals.sobrantes += Number(d.sobrantes || 0);
    totals.sobrantesCero += Number(d.sobrantesCero || 0);
    totals.noEscaneadas += Number(d.noEscaneadas || 0);
    totals.diferenciaUnidades += dif;

    const deptLabel = scope.alcanceLetras[d.departamento]
      ? `${d.departamento} (${scope.alcanceLetras[d.departamento]})`
      : d.departamento;

    r.values = [
      deptLabel,
      Number(d.clavesEsperadas || 0),
      Number(d.escaneadas || 0),
      Number(d.exactas || 0),
      Number(d.faltantes || 0),
      Number(d.sobrantes || 0),
      Number(d.sobrantesCero || 0),
      Number(d.noEscaneadas || 0),
      dif
    ];
    r.height = computeWrappedHeight([[deptLabel, 28]], 20);

    for (let c = 1; c <= 9; c++) {
      const cell = r.getCell(c);
      const isDiff = c === 9;
      cell.font = {
        name: 'Calibri',
        size: 10,
        bold: c === 1 || (isDiff && dif !== 0),
        color: { argb: isDiff ? (dif < 0 ? 'FFB91C1C' : (dif > 0 ? 'FFB45309' : 'FF0F172A')) : 'FF0F172A' }
      };
      cell.border = CELL_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'left' : 'right', wrapText: true };
      if (c >= 2 && c <= 8) cell.numFmt = '#,##0';
      if (c === 9) cell.numFmt = '+#,##0.##;-#,##0.##;0';
      if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
    }
  });

  if (depts.length > 0) {
    const totalRow = wsResumen.getRow(nextRow++);
    totalRow.values = [
      'TOTAL GENERAL',
      totals.clavesEsperadas,
      totals.escaneadas,
      totals.exactas,
      totals.faltantes,
      totals.sobrantes,
      totals.sobrantesCero,
      totals.noEscaneadas,
      totals.diferenciaUnidades
    ];
    totalRow.height = 22;
    for (let c = 1; c <= 9; c++) {
      const cell = totalRow.getCell(c);
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: NAVY_PRIMARY_ARGB } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY_TINT_BAND_ARGB } };
      cell.border = CELL_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'left' : 'right' };
      if (c >= 2 && c <= 8) cell.numFmt = '#,##0';
      if (c === 9) cell.numFmt = '+#,##0.##;-#,##0.##;0';
    }
  }

  // Tabla de Tiempos por Bloque (A..I)
  if (resumenBloques.length > 0) {
    wsResumen.getRow(nextRow).height = 12;
    nextRow++;

    wsResumen.mergeCells(`A${nextRow}:I${nextRow}`);
    const blkBannerCell = wsResumen.getCell(`A${nextRow}`);
    blkBannerCell.value = 'MARCAS DE TIEMPO Y RENDIMIENTO POR BLOQUE';
    blkBannerCell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: NAVY_PRIMARY_ARGB } };
    blkBannerCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY_TINT_BAND_ARGB } };
    blkBannerCell.alignment = { vertical: 'middle', horizontal: 'left' };
    for (let c = 1; c <= 9; c++) wsResumen.getRow(nextRow).getCell(c).border = CELL_BORDER;
    wsResumen.getRow(nextRow).height = 22;
    nextRow++;

    const blkHeaderRow = wsResumen.getRow(nextRow++);
    blkHeaderRow.values = [
      'BLOQUE',
      'RESPONSABLE',
      'ESTADO',
      'INICIO (1ER ESC.)',
      'FIN / CIERRE',
      'DURACIÓN',
      'ESPERADOS',
      'ESCANEADOS',
      'PROM. / PROD.'
    ];
    styleTableHeaderRow(blkHeaderRow, 9);

    resumenBloques.forEach((b, idx) => {
      const r = wsResumen.getRow(nextRow++);
      const estadoLabel = b.cerradoForzado
        ? 'Cierre forzado'
        : b.estado === 'completado'
          ? 'Completado'
          : b.estado === 'en_progreso'
            ? 'En conteo'
            : 'Disponible';

      r.values = [
        b.label,
        b.responsable || '-',
        estadoLabel,
        b.primerEscaneoEn ? formatShortDateTime(b.primerEscaneoEn) : '-',
        b.finEn ? formatShortDateTime(b.finEn) : '-',
        formatDurationMs(b.duracionMs),
        Number(b.esperados || 0),
        Number(b.escaneados || 0),
        formatAvgSeconds(b.promedioSegPorProducto)
      ];
      r.height = computeWrappedHeight([[b.label, 28], [b.responsable || '-', 14]], 20);

      for (let c = 1; c <= 9; c++) {
        const cell = r.getCell(c);
        cell.font = {
          name: 'Calibri',
          size: 10,
          bold: c === 1 || c === 6 || c === 9,
          color: { argb: c === 9 ? NAVY_PRIMARY_ARGB : 'FF0F172A' }
        };
        cell.border = CELL_BORDER;
        cell.alignment = {
          vertical: 'middle',
          horizontal: [7, 8].includes(c) ? 'right' : ([3, 4, 5, 6, 9].includes(c) ? 'center' : 'left'),
          wrapText: true
        };
        if ([7, 8].includes(c)) cell.numFmt = '#,##0';
        if (idx % 2 === 1) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        }
      }
    });

    const blkTotalRow = wsResumen.getRow(nextRow++);
    blkTotalRow.values = [
      'RESUMEN GLOBAL DE TIEMPOS',
      '',
      '',
      tiempos.primerEscaneoEn ? formatShortDateTime(tiempos.primerEscaneoEn) : '-',
      tiempos.ultimoCierreEn ? formatShortDateTime(tiempos.ultimoCierreEn) : '-',
      formatDurationMs(tiempos.duracionSesionMs),
      resumenBloques.reduce((sum, b) => sum + Number(b.esperados || 0), 0),
      resumenBloques.reduce((sum, b) => sum + Number(b.escaneados || 0), 0),
      formatAvgSeconds(tiempos.promedioSegPorProducto)
    ];
    blkTotalRow.height = 22;
    for (let c = 1; c <= 9; c++) {
      const cell = blkTotalRow.getCell(c);
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: NAVY_PRIMARY_ARGB } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY_TINT_BAND_ARGB } };
      cell.border = CELL_BORDER;
      cell.alignment = {
        vertical: 'middle',
        horizontal: [7, 8].includes(c) ? 'right' : ([4, 5, 6, 9].includes(c) ? 'center' : 'left')
      };
      if ([7, 8].includes(c)) cell.numFmt = '#,##0';
    }
  }

  wsResumen.views = [{ showGridLines: true }];
  wsResumen.pageSetup = { ...LETTER_LANDSCAPE_SETUP };

  // 2. Inconsistencias (faltantes, sobrantes, sobrantes_cero, negativos_pos)
  const wsIncons = wb.addWorksheet('Inconsistencias');
  const onlyDiffs = inconsistencias.filter(i => i.tipo !== 'no_escaneado');
  populateItemsSheet(wsIncons, {
    title: `INCONSISTENCIAS DE CONTEO — ${code}`,
    subtitle: `${subHeader}   •   Registros: ${onlyDiffs.length}`,
    rows: onlyDiffs
  });

  // 3. No escaneados
  const wsNoScan = wb.addWorksheet('No escaneados');
  const notScanned = inconsistencias.filter(i => i.tipo === 'no_escaneado');
  populateItemsSheet(wsNoScan, {
    title: `PRODUCTOS NO ESCANEADOS (EXISTENCIA > 0) — ${code}`,
    subtitle: `${subHeader}   •   Registros: ${notScanned.length}`,
    rows: notScanned
  });

  // 4. Sobrantes / Existencia <= 0
  const wsSobrCero = wb.addWorksheet('Sobrantes_Existencia0');
  const zeroOrNeg = inconsistencias.filter(i => i.tipo === 'sobrante_cero' || i.tipo === 'negativo_pos');
  populateItemsSheet(wsSobrCero, {
    title: `SOBRANTES CON EXISTENCIA 0 Y NEGATIVOS EN POS — ${code}`,
    subtitle: `${subHeader}   •   Registros: ${zeroOrNeg.length}`,
    rows: zeroOrNeg
  });

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });

  await downloadThenShareFile({
    blob,
    fileName: `Inventario_${code}_${sucursal.replace(/\s+/g, '_')}.xlsx`,
    title: `Inventario de Productos ${code}`
  });
}

/**
 * Dibuja una sección de incidencias en el PDF con EAN, descripción completa y estado de existencia.
 */
function renderPdfIncidentsSection({ docPdf, autoTable, startY, sectionTitle, rows, headFill }) {
  if (!rows || rows.length === 0) return startY;
  let cursorY = startY + 7;
  const pageHeight = docPdf.internal.pageSize.getHeight();
  if (cursorY > pageHeight - 28) {
    docPdf.addPage();
    cursorY = 16;
  }
  docPdf.setFontSize(9.5);
  docPdf.setTextColor(15, 44, 89);
  docPdf.text(`${sectionTitle} (${rows.length})`, 14, cursorY);

  autoTable(docPdf, {
    startY: cursorY + 2.5,
    head: [['EAN', 'Descripción', 'Depto', 'Estado', 'POS', 'Contado', 'Dif.']],
    body: rows.map(it => {
      const difNum = Number(it.diferencia || 0);
      const difStr = difNum > 0 ? `+${formatExistencia(difNum)}` : formatExistencia(difNum);
      return [
        it.ean,
        String(it.descripcion || ''),
        String(it.departamento || ''),
        TIPO_LABEL[it.tipo] || it.tipo,
        formatExistencia(it.existenciaPos),
        formatExistencia(it.contadoGlobal),
        difStr
      ];
    }),
    styles: { fontSize: 7.5, cellPadding: 2, overflow: 'linebreak' },
    headStyles: { fillColor: headFill, textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      0: { cellWidth: 28 },
      1: { cellWidth: 56 },
      2: { cellWidth: 28 },
      3: { cellWidth: 25 },
      4: { cellWidth: 15, halign: 'right' },
      5: { cellWidth: 16, halign: 'right' },
      6: { cellWidth: 15, halign: 'right' }
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 6) {
        const rawText = String(data.cell.raw || '');
        if (rawText.startsWith('-')) {
          data.cell.styles.textColor = [185, 28, 28];
          data.cell.styles.fontStyle = 'bold';
        } else if (rawText.startsWith('+')) {
          data.cell.styles.textColor = [180, 83, 9];
          data.cell.styles.fontStyle = 'bold';
        }
      }
    }
  });
  return docPdf.lastAutoTable.finalY;
}

/**
 * Genera PDF resumen general + tabla de departamentos + detalle completo de incidencias (faltantes, sobrantes y no escaneados).
 */
export async function exportInventarioPdf({ sessionDoc, meta, inconsistencias = [] }) {
  const { default: jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;

  const docPdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'letter' });
  const code = sessionDoc?.codigoSesion || meta?.codigoSesion || 'INV';
  const sucursal = sessionDoc?.sucursal || meta?.sucursal || '-';
  const kpis = meta?.kpis || {};
  const depts = meta?.resumenDepartamentos || [];
  const scope = resolveScopeMeta(sessionDoc, meta, depts);
  const timingSummary = (meta?.tiempos && Array.isArray(meta?.resumenBloques))
    ? { tiempos: meta.tiempos, resumenBloques: meta.resumenBloques }
    : computeTimingMetrics({ sessionDoc, consolidation: { kpis }, closedAtIso: meta?.cerradoEn || sessionDoc?.cerradoEn });
  const tiempos = timingSummary.tiempos || {};
  const resumenBloques = timingSummary.resumenBloques || [];

  docPdf.setFontSize(14);
  docPdf.setTextColor(15, 44, 89);
  docPdf.text(`Inventario de Productos • ${code}`, 14, 16);

  docPdf.setFontSize(9);
  docPdf.setTextColor(51, 65, 85);
  docPdf.text(
    `Sucursal: ${sucursal}   |   Cierre: ${formatShortDateTime(meta?.cerradoEn || new Date().toISOString())}   |   Responsable: ${meta?.cerradoPor || '-'}`,
    14,
    22
  );

  const scopeText = scope.deptExcluidos.length > 0 || scope.hasLetterFilter
    ? `Departamentos (${scope.deptIncluidos.length}/${scope.deptTotalPos}): ${scope.formattedIncluidos.join(', ')}`
    : `Alcance: Todos los departamentos (${scope.deptIncluidos.length})`;
  const scopeLines = docPdf.splitTextToSize(scopeText, 182).slice(0, 3);
  docPdf.setFontSize(8);
  docPdf.text(scopeLines, 14, 27);
  const kpiStartY = 27 + scopeLines.length * 4 + 1;

  autoTable(docPdf, {
    startY: kpiStartY,
    head: [['SKUs POS (>0)', 'Escaneados', 'Exactos', 'Faltantes', 'Sobrantes', 'No escaneados', 'Dif. Neta']],
    body: [[
      String(kpis.totalConExistencia ?? 0),
      String(kpis.totalEscaneadosUnicos ?? 0),
      String(kpis.exactos ?? 0),
      String(kpis.faltantesCount ?? 0),
      String((kpis.sobrantesCount ?? 0) + (kpis.sobrantesCeroCount ?? 0)),
      String(kpis.noEscaneadosCount ?? 0),
      formatExistencia(kpis.diferenciaNeta ?? 0)
    ]],
    styles: { fontSize: 8.5, halign: 'center' },
    headStyles: { fillColor: [15, 44, 89], textColor: 255 }
  });

  autoTable(docPdf, {
    startY: docPdf.lastAutoTable.finalY + 4,
    head: [['Inicio (1er escaneo)', 'Cierre', 'Duración total', 'Tiempo bloques', 'Promedio / producto']],
    body: [[
      tiempos.primerEscaneoEn ? formatShortDateTime(tiempos.primerEscaneoEn) : '-',
      tiempos.ultimoCierreEn ? formatShortDateTime(tiempos.ultimoCierreEn) : '-',
      formatDurationMs(tiempos.duracionSesionMs),
      formatDurationMs(tiempos.tiempoAcumuladoMs),
      formatAvgSeconds(tiempos.promedioSegPorProducto)
    ]],
    styles: { fontSize: 8, halign: 'center' },
    headStyles: { fillColor: [22, 58, 112], textColor: 255 }
  });

  if (depts.length > 0) {
    autoTable(docPdf, {
      startY: docPdf.lastAutoTable.finalY + 6,
      head: [['Departamento', 'Esperados', 'Exactos', 'Falt.', 'Sobr.', 'No esc.', 'Dif. Unid.']],
      body: depts.map(d => [
        scope.alcanceLetras[d.departamento] ? `${d.departamento} (${scope.alcanceLetras[d.departamento]})` : d.departamento,
        d.clavesEsperadas,
        d.exactas,
        d.faltantes,
        d.sobrantes + d.sobrantesCero,
        d.noEscaneadas,
        formatExistencia(d.diferenciaUnidades)
      ]),
      styles: { fontSize: 8 },
      headStyles: { fillColor: [22, 58, 112], textColor: 255 }
    });
  }

  if (resumenBloques.length > 0) {
    autoTable(docPdf, {
      startY: docPdf.lastAutoTable.finalY + 6,
      head: [['Bloque', 'Responsable', 'Inicio', 'Fin', 'Duración', 'Escaneados', 'Prom. / Prod.']],
      body: resumenBloques.map(b => [
        b.label,
        b.responsable || '-',
        b.primerEscaneoEn ? formatShortDateTime(b.primerEscaneoEn) : '-',
        b.finEn ? formatShortDateTime(b.finEn) : '-',
        formatDurationMs(b.duracionMs),
        String(b.escaneados || 0),
        formatAvgSeconds(b.promedioSegPorProducto)
      ]),
      styles: { fontSize: 7.5 },
      headStyles: { fillColor: [15, 44, 89], textColor: 255 }
    });
  }

  const diffsToPrint = inconsistencias.filter(i => i.tipo !== 'no_escaneado');
  const notScannedToPrint = inconsistencias.filter(i => i.tipo === 'no_escaneado');

  let lastY = docPdf.lastAutoTable ? docPdf.lastAutoTable.finalY : kpiStartY;
  lastY = renderPdfIncidentsSection({
    docPdf,
    autoTable,
    startY: lastY,
    sectionTitle: 'Detalle de Faltantes y Sobrantes (para ajuste en POS)',
    rows: diffsToPrint,
    headFill: [15, 44, 89]
  });
  renderPdfIncidentsSection({
    docPdf,
    autoTable,
    startY: lastY,
    sectionTitle: 'Productos No Escaneados con Existencia en POS',
    rows: notScannedToPrint,
    headFill: [22, 58, 112]
  });

  const blob = docPdf.output('blob');
  await downloadThenShareFile({
    blob,
    fileName: `Inventario_${code}_${sucursal.replace(/\s+/g, '_')}.pdf`,
    title: `Reporte Inventario de Productos ${code}`
  });
}
