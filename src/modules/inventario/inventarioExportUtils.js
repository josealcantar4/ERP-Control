/**
 * Exportación de resultados de Inventario Físico a Excel (.xlsx multi-pestaña con ExcelJS)
 * y reporte general PDF (jsPDF + autotable), manteniendo la línea sobria del ERP.
 */

import { shareOrDownloadFile } from '../../shared/shareUtils';
import { formatExistencia } from './posExcelParser';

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

function styleHeaderRow(row) {
  row.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  row.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
  row.height = 22;
}

function autoFitSheetColumns(sheet, startRow = 1, maxWidth = 52) {
  const colCount = sheet.columnCount || (sheet.columns?.length || 0);
  for (let c = 1; c <= colCount; c++) {
    let widest = 10;
    for (let r = startRow; r <= sheet.rowCount; r++) {
      const val = sheet.getRow(r).getCell(c).value;
      if (val === null || val === undefined) continue;
      const text = String(val);
      for (const line of text.split('\n')) {
        if (line.length > widest) widest = line.length;
      }
    }
    sheet.getColumn(c).width = Math.min(maxWidth, Math.max(11, widest + 3));
  }
}

function populateItemsSheet(sheet, rows) {
  sheet.addRow([
    'EAN / Código',
    'Descripción',
    'Departamento',
    'Tipo',
    'Existencia POS',
    'Contado Global',
    'Diferencia',
    'Etiquetas',
    'Notas / Observaciones'
  ]);
  styleHeaderRow(sheet.getRow(1));
  sheet.views = [{ state: 'frozen', ySplit: 1 }];

  for (const it of rows) {
    sheet.addRow([
      it.ean,
      it.descripcion,
      it.departamento,
      TIPO_LABEL[it.tipo] || it.tipo,
      Number(it.existenciaPos || 0),
      Number(it.contadoGlobal || 0),
      Number(it.diferencia || 0),
      (it.etiquetas || []).join(', ') || '-',
      (it.notas || []).join(' | ') || (it.ajusteManual ? 'Ajustado en cierre' : '-')
    ]);
  }
  autoFitSheetColumns(sheet, 1);
}

/**
 * Exporta libro Excel (.xlsx) con 4 pestañas:
 * Resumen, Inconsistencias, No escaneados, Sobrantes_Existencia0
 */
export async function exportInventarioExcel({ sessionDoc, meta, inconsistencias = [] }) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const code = sessionDoc?.codigoSesion || meta?.codigoSesion || 'INV';
  const sucursal = sessionDoc?.sucursal || meta?.sucursal || '-';
  const kpis = meta?.kpis || {};
  const depts = meta?.resumenDepartamentos || [];

  // 1. Resumen
  const wsResumen = wb.addWorksheet('Resumen');
  wsResumen.addRow([`Reporte de Inventario Físico - ${code}`]);
  wsResumen.getRow(1).font = { bold: true, size: 13 };
  wsResumen.addRow([`Sucursal: ${sucursal} | Cerrado: ${formatShortDateTime(meta?.cerradoEn || sessionDoc?.cerradoEn)} | Por: ${meta?.cerradoPor || sessionDoc?.creadoPor || '-'}`]);
  wsResumen.addRow([]);

  wsResumen.addRow(['Indicador', 'Valor']);
  styleHeaderRow(wsResumen.getRow(4));
  const kpiRows = [
    ['Total SKUs catálogo POS', kpis.totalCatalogo ?? 0],
    ['SKUs con existencia > 0', kpis.totalConExistencia ?? 0],
    ['SKUs escaneados únicos', kpis.totalEscaneadosUnicos ?? 0],
    ['SKUs exactos', kpis.exactos ?? 0],
    ['Faltantes', kpis.faltantesCount ?? 0],
    ['Sobrantes', kpis.sobrantesCount ?? 0],
    ['Sobrantes con existencia <= 0', kpis.sobrantesCeroCount ?? 0],
    ['No escaneados (existencia > 0)', kpis.noEscaneadosCount ?? 0],
    ['Negativos previos en POS', kpis.negativosPosCount ?? 0],
    ['Unidades esperadas POS', kpis.unidadesEsperadas ?? 0],
    ['Unidades contadas globales', kpis.unidadesContadas ?? 0],
    ['Diferencia neta unidades', kpis.diferenciaNeta ?? 0]
  ];
  for (const r of kpiRows) wsResumen.addRow(r);

  wsResumen.addRow([]);
  const deptHeaderIdx = wsResumen.rowCount + 1;
  wsResumen.addRow([
    'Departamento',
    'Esperados (>0)',
    'Escaneados',
    'Exactos',
    'Faltantes',
    'Sobrantes',
    'Sobr. Exist 0',
    'No escaneados',
    'Dif. Unidades'
  ]);
  styleHeaderRow(wsResumen.getRow(deptHeaderIdx));
  for (const d of depts) {
    wsResumen.addRow([
      d.departamento,
      d.clavesEsperadas,
      d.escaneadas,
      d.exactas,
      d.faltantes,
      d.sobrantes,
      d.sobrantesCero,
      d.noEscaneadas,
      d.diferenciaUnidades
    ]);
  }
  autoFitSheetColumns(wsResumen, 4);

  // 2. Inconsistencias (faltantes, sobrantes, sobrantes_cero, negativos_pos)
  const wsIncons = wb.addWorksheet('Inconsistencias');
  const onlyDiffs = inconsistencias.filter(i => i.tipo !== 'no_escaneado');
  populateItemsSheet(wsIncons, onlyDiffs);

  // 3. No escaneados
  const wsNoScan = wb.addWorksheet('No escaneados');
  const notScanned = inconsistencias.filter(i => i.tipo === 'no_escaneado');
  populateItemsSheet(wsNoScan, notScanned);

  // 4. Sobrantes / Existencia <= 0
  const wsSobrCero = wb.addWorksheet('Sobrantes_Existencia0');
  const zeroOrNeg = inconsistencias.filter(i => i.tipo === 'sobrante_cero' || i.tipo === 'negativo_pos');
  populateItemsSheet(wsSobrCero, zeroOrNeg);

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });

  await shareOrDownloadFile({
    blob,
    fileName: `Inventario_${code}_${sucursal.replace(/\s+/g, '_')}.xlsx`,
    title: `Inventario Físico ${code}`
  });
}

/**
 * Genera PDF resumen general + tabla de departamentos + inconsistencias principales.
 */
export async function exportInventarioPdf({ sessionDoc, meta, inconsistencias = [] }) {
  const { default: jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;

  const docPdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'letter' });
  const code = sessionDoc?.codigoSesion || meta?.codigoSesion || 'INV';
  const sucursal = sessionDoc?.sucursal || meta?.sucursal || '-';
  const kpis = meta?.kpis || {};
  const depts = meta?.resumenDepartamentos || [];

  docPdf.setFontSize(14);
  docPdf.setTextColor(15, 23, 42);
  docPdf.text(`Inventario Físico • ${code}`, 14, 16);

  docPdf.setFontSize(9);
  docPdf.setTextColor(71, 85, 105);
  docPdf.text(
    `Sucursal: ${sucursal}   |   Cierre: ${formatShortDateTime(meta?.cerradoEn || new Date().toISOString())}   |   Responsable: ${meta?.cerradoPor || '-'}`,
    14,
    22
  );

  autoTable(docPdf, {
    startY: 27,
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
    headStyles: { fillColor: [15, 23, 42], textColor: 255 }
  });

  if (depts.length > 0) {
    autoTable(docPdf, {
      startY: docPdf.lastAutoTable.finalY + 6,
      head: [['Departamento', 'Esperados', 'Exactos', 'Falt.', 'Sobr.', 'No esc.', 'Dif. Unid.']],
      body: depts.map(d => [
        d.departamento,
        d.clavesEsperadas,
        d.exactas,
        d.faltantes,
        d.sobrantes + d.sobrantesCero,
        d.noEscaneadas,
        formatExistencia(d.diferenciaUnidades)
      ]),
      styles: { fontSize: 8 },
      headStyles: { fillColor: [30, 41, 59], textColor: 255 }
    });
  }

  const diffsToPrint = inconsistencias.filter(i => i.tipo !== 'no_escaneado');
  if (diffsToPrint.length > 0) {
    autoTable(docPdf, {
      startY: docPdf.lastAutoTable.finalY + 7,
      head: [['EAN', 'Descripción', 'Depto', 'Tipo', 'POS', 'Contado', 'Dif.']],
      body: diffsToPrint.slice(0, 600).map(it => [
        it.ean,
        String(it.descripcion || '').slice(0, 38),
        String(it.departamento || '').slice(0, 18),
        TIPO_LABEL[it.tipo] || it.tipo,
        formatExistencia(it.existenciaPos),
        formatExistencia(it.contadoGlobal),
        formatExistencia(it.diferencia)
      ]),
      styles: { fontSize: 7.5 },
      headStyles: { fillColor: [15, 23, 42], textColor: 255 }
    });
  }

  const blob = docPdf.output('blob');
  await shareOrDownloadFile({
    blob,
    fileName: `Inventario_${code}_${sucursal.replace(/\s+/g, '_')}.pdf`,
    title: `Reporte Inventario Físico ${code}`
  });
}
