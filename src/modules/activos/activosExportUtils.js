/**
 * Utilidades de exportación a Excel, reportes PDF y generación vectorial de etiquetas
 * con código de barras Code 128B para el módulo Inventario de Activos.
 */

import { shareOrDownloadFile, downloadBlobFile } from '../../shared/shareUtils';
import { getCode128BarRuns } from './code128Utils';
import { getAssetUnitComponents } from './activosService';

function formatDateShort(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('es-MX', {
      dateStyle: 'short',
      timeStyle: 'short'
    });
  } catch {
    return '-';
  }
}

function formatLocation(asset) {
  return [asset?.sede, asset?.area, asset?.subarea].filter(Boolean).join(' • ') || '-';
}

function formatSingleCompLine(c, idx) {
  const tech = [
    c?.marca,
    c?.modelo,
    c?.numeroSerie ? `S/N:${c.numeroSerie}` : '',
    c?.observaciones ? `Nota:${c.observaciones}` : '',
    c?.estado === 'Dado de baja' ? 'BAJA' : ''
  ].filter(Boolean).join(' • ');
  const base = `${idx + 1}. ${c?.nombre || ''}${c?.cantidadPorGrupo > 1 ? ` (x${c.cantidadPorGrupo})` : ''}`;
  return tech ? `${base} [${tech}]` : base;
}

function formatGroupSummaryForSheet1(asset) {
  if (asset?.tipoRegistro !== 'grupo' || !Array.isArray(asset.componentes) || asset.componentes.length === 0) {
    return '-';
  }

  const totalUnits = Array.isArray(asset.unidadesDetalle) && asset.unidadesDetalle.length > 0
    ? asset.unidadesDetalle.length
    : Math.max(1, Number(asset.cantidadInicial || 1));

  let totalPieces = 0;
  for (let u = 1; u <= totalUnits; u++) {
    totalPieces += getAssetUnitComponents(asset, u).length;
  }

  if (totalUnits <= 1) {
    return `${totalPieces} ${totalPieces === 1 ? 'pieza' : 'piezas'} (ver hoja "Desglose por Grupo")`;
  }
  return `${totalUnits} grupos • ${totalPieces} piezas en total (ver hoja "Desglose por Grupo")`;
}

function formatComponentsSummary(asset) {
  if (asset?.tipoRegistro !== 'grupo' || !Array.isArray(asset.componentes) || asset.componentes.length === 0) {
    return '-';
  }

  const totalUnits = Array.isArray(asset.unidadesDetalle) && asset.unidadesDetalle.length > 0
    ? asset.unidadesDetalle.length
    : Math.max(1, Number(asset.cantidadInicial || 1));

  if (totalUnits <= 1) {
    const unitComps = getAssetUnitComponents(asset, 1);
    return unitComps.map((c, idx) => formatSingleCompLine(c, idx)).join('\n');
  }

  const groupLines = [];
  for (let u = 1; u <= totalUnits; u++) {
    const uComps = getAssetUnitComponents(asset, u);
    const itemsTxt = uComps.map((c, idx) => formatSingleCompLine(c, idx)).join(' | ');
    groupLines.push(`Grupo ${u}: ${itemsTxt}`);
  }
  return groupLines.join('\n');
}

/**
 * Ajusta dinámicamente el ancho de todas las columnas y la altura de cada fila en Excel
 * según el contenido real y los saltos de línea, evitando textos recortados.
 */
function autoFitExcelSheet(sheet, headerRowNumber = 1, dataStartRow = 2, columnCaps = {}) {
  const colCount = sheet.columnCount || (sheet.columns?.length || 0);
  if (!colCount) return;

  const computedWidths = [];
  for (let c = 1; c <= colCount; c++) {
    const cap = columnCaps[c] || {};
    const minW = cap.min ?? 12;
    const maxW = cap.max ?? 58;
    const baseW = sheet.getColumn(c).width || minW;
    let widestLine = Math.max(minW - 3, baseW - 3);

    for (let r = headerRowNumber; r <= sheet.rowCount; r++) {
      const val = sheet.getRow(r).getCell(c).value;
      const str = val === null || val === undefined ? '' : String(val);
      if (!str) continue;
      str.split(/\r?\n/).forEach((line) => {
        if (line.length > widestLine) widestLine = line.length;
      });
    }

    const finalW = Math.max(minW, Math.min(maxW, Math.ceil(widestLine + 4)));
    sheet.getColumn(c).width = finalW;
    computedWidths[c] = finalW;
  }

  for (let r = dataStartRow; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    let maxLines = 1;

    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      const val = cell.value;
      const str = val === null || val === undefined ? '' : String(val);
      if (!str) continue;

      const usableCols = Math.max(8, (computedWidths[c] || 14) - 3);
      const lines = str.split(/\r?\n/).reduce((sum, seg) => {
        return sum + Math.max(1, Math.ceil(seg.length / usableCols));
      }, 0);
      if (lines > maxLines) maxLines = lines;
    }

    row.height = Math.max(22, Math.ceil(maxLines * 14.5 + 8));
  }
}

function getBajaTypeLabel(tipoBaja) {
  if (tipoBaja === 'baja_y_reemplazo') return 'Baja y reemplazo';
  if (tipoBaja === 'solo_reemplazo') return 'Solo reemplazo';
  return 'Solo baja';
}

function buildFilterSubtitle(meta = {}) {
  const parts = [];
  if (meta.sede) parts.push(`Sede: ${meta.sede}`);
  if (meta.area === '__general__') parts.push('Área: General / Toda la sede');
  else if (meta.area) parts.push(`Área: ${meta.area}`);
  if (meta.subarea === '__none__') parts.push('Sub-área: Sin sub-área');
  else if (meta.subarea) parts.push(`Sub-área: ${meta.subarea}`);
  if (meta.etiqueta) parts.push(`Etiqueta: ${meta.etiqueta}`);
  if (meta.estado && meta.estado !== 'todos') parts.push(`Estado: ${meta.estado}`);
  if (meta.condicion && meta.condicion !== 'todas') parts.push(`Condición: ${meta.condicion}`);
  if (meta.search) parts.push(`Búsqueda: "${meta.search}"`);
  return parts.length > 0 ? parts.join('   •   ') : 'Inventario General Completo';
}

export async function exportActivosExcel(bienes = [], filtersMeta = {}) {
  const list = Array.isArray(bienes) ? bienes : [];
  if (list.length === 0) return { status: 'empty' };

  const excelMod = await import('exceljs');
  const ExcelJS = excelMod.default || excelMod;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ERP Control';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Inventario de Activos');
  sheet.columns = [
    { key: 'codigo', width: 16 },
    { key: 'nombre', width: 32 },
    { key: 'tipo', width: 14 },
    { key: 'etiqueta', width: 18 },
    { key: 'sede', width: 20 },
    { key: 'area', width: 18 },
    { key: 'subarea', width: 18 },
    { key: 'activas', width: 13 },
    { key: 'bajas', width: 13 },
    { key: 'condicion', width: 15 },
    { key: 'estado', width: 16 },
    { key: 'marca', width: 16 },
    { key: 'modelo', width: 20 },
    { key: 'serie', width: 20 },
    { key: 'observaciones', width: 34 },
    { key: 'componentes', width: 38 },
    { key: 'fechaRegistro', width: 18 },
    { key: 'registradoPor', width: 18 }
  ];

  const thinBorder = {
    top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
  };

  sheet.mergeCells('A1:R1');
  const titleCell = sheet.getCell('A1');
  titleCell.value = 'REPORTE DE INVENTARIO DE ACTIVOS';
  titleCell.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
  sheet.getRow(1).height = 28;

  sheet.mergeCells('A2:R2');
  const subCell = sheet.getCell('A2');
  subCell.value = `${buildFilterSubtitle(filtersMeta)}   •   Generado: ${new Date().toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}`;
  subCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF334155' } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'center' };
  sheet.getRow(2).height = 22;

  sheet.getRow(3).height = 8;

  const headerRow = sheet.getRow(4);
  headerRow.values = [
    'CÓDIGO',
    'BIEN / DESCRIPCIÓN',
    'TIPO',
    'ETIQUETA',
    'SEDE',
    'ÁREA',
    'SUB-ÁREA',
    'ACTIVOS',
    'EN BAJA',
    'CONDICIÓN',
    'ESTADO',
    'MARCA',
    'MODELO',
    'NO. SERIE',
    'OBSERVACIONES',
    'RESUMEN DEL GRUPO',
    'FECHA REGISTRO',
    'REGISTRADO POR'
  ];
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.border = thinBorder;
  });

  const allBajasRows = [];
  const groupDetailRows = [];
  let groupBlockSeq = 0;

  list.forEach((b, idx) => {
    const row = sheet.getRow(5 + idx);
    row.values = [
      b.codigoInventario || '',
      b.nombre || '',
      b.tipoRegistro === 'grupo' ? 'Grupo / Kit' : 'Individual',
      b.etiquetaNombre || 'Sin etiqueta',
      b.sede || '',
      b.area || 'General',
      b.subarea || '-',
      Number(b.cantidadActiva ?? 0),
      Number(b.cantidadBaja ?? 0),
      b.condicionUso || 'Instalado',
      b.estado || 'En buen estado',
      b.marca || '',
      b.modelo || '',
      b.numeroSerie || '',
      b.observaciones || '',
      formatGroupSummaryForSheet1(b),
      formatDateShort(b.createdAt),
      b.createdByNombre || b.createdBy || ''
    ];
    row.eachCell({ includeEmpty: true }, (cell, colNum) => {
      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
      cell.border = thinBorder;
      cell.alignment = {
        vertical: 'top',
        horizontal: [1, 3, 8, 9, 10, 11, 17].includes(colNum) ? 'center' : 'left',
        wrapText: true
      };
      if (colNum === 1 || colNum === 14) {
        cell.numFmt = '@';
      }
      if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
    });

    if (b.tipoRegistro === 'grupo' && Array.isArray(b.componentes) && b.componentes.length > 0) {
      const totalGroups = Array.isArray(b.unidadesDetalle) && b.unidadesDetalle.length > 0
        ? b.unidadesDetalle.length
        : Math.max(1, Number(b.cantidadInicial || 1));

      for (let g = 1; g <= totalGroups; g++) {
        const gComps = getAssetUnitComponents(b, g);
        const currentGroupIdx = groupBlockSeq++;
        gComps.forEach((comp, cIdx) => {
          groupDetailRows.push({
            codigoBien: b.codigoInventario || '',
            paquete: b.nombre || '',
            etiqueta: b.etiquetaNombre || 'Sin etiqueta',
            sede: b.sede || '',
            area: b.area || 'General',
            subarea: b.subarea || '-',
            grupoLabel: totalGroups > 1 ? `Grupo ${g}` : 'Grupo 1',
            piezaNum: cIdx + 1,
            piezaNombre: comp.nombre || '',
            codigoPieza: totalGroups > 1
              ? `${b.codigoInventario}-U${g}-C${cIdx + 1}`
              : (comp.codigoComponente || `${b.codigoInventario}-C${cIdx + 1}`),
            marca: comp.marca || '',
            modelo: comp.modelo || '',
            serie: comp.numeroSerie || '',
            condicion: comp.condicionUso || b.condicionUso || 'Instalado',
            estado: comp.estado || 'En buen estado',
            notas: comp.observaciones || '',
            isFirstPieceOfAsset: g === 1 && cIdx === 0,
            isFirstPieceOfGroup: cIdx === 0,
            groupStripeIdx: currentGroupIdx
          });
        });
      }
    }

    if (Array.isArray(b.bajas)) {
      b.bajas.forEach((baja) => {
        allBajasRows.push({
          codigo: b.codigoInventario || '',
          nombre: b.nombre || '',
          ubicacion: formatLocation(b),
          fechaBaja: formatDateShort(baja.fechaBaja),
          tipo: getBajaTypeLabel(baja.tipoBaja),
          cantidad: Number(baja.cantidadAfectada || 1),
          pieza: baja.componenteNombre
            ? `${baja.componenteNombre}${baja.juegoNumero ? ` (Grupo ${baja.juegoNumero})` : ''}`
            : (baja.juegoNumero ? `Grupo ${baja.juegoNumero}` : 'Paquete / Bien'),
          motivo: baja.motivo || '',
          reemplazo: [
            baja.reemplazoBienCodigo ? `Nuevo ID: ${baja.reemplazoBienCodigo}` : '',
            baja.reemplazoMarca,
            baja.reemplazoModelo,
            baja.reemplazoSerie ? `Serie: ${baja.reemplazoSerie}` : ''
          ].filter(Boolean).join(' • ') || '-',
          usuario: baja.usuarioBajaNombre || baja.usuarioBaja || ''
        });
      });
    }
  });

  sheet.views = [{ state: 'frozen', ySplit: 4 }];
  sheet.autoFilter = {
    from: { row: 4, column: 1 },
    to: { row: 4 + list.length, column: 18 }
  };
  sheet.pageSetup = {
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0
  };
  autoFitExcelSheet(sheet, 4, 5, {
    1: { min: 15, max: 20 },
    2: { min: 24, max: 38 },
    8: { min: 10, max: 14 },
    9: { min: 10, max: 14 },
    15: { min: 22, max: 45 },
    16: { min: 32, max: 48 },
    17: { min: 18, max: 22 },
    18: { min: 18, max: 36 }
  });

  if (groupDetailRows.length > 0) {
    const groupSheet = workbook.addWorksheet('Desglose por Grupo');
    groupSheet.columns = [
      { key: 'codigoBien', width: 16 },
      { key: 'paquete', width: 26 },
      { key: 'etiqueta', width: 16 },
      { key: 'sede', width: 16 },
      { key: 'area', width: 18 },
      { key: 'subarea', width: 18 },
      { key: 'grupoLabel', width: 12 },
      { key: 'piezaNum', width: 7 },
      { key: 'piezaNombre', width: 26 },
      { key: 'codigoPieza', width: 22 },
      { key: 'marca', width: 16 },
      { key: 'modelo', width: 20 },
      { key: 'serie', width: 22 },
      { key: 'condicion', width: 14 },
      { key: 'estado', width: 16 },
      { key: 'notas', width: 40 }
    ];

    groupSheet.mergeCells('A1:P1');
    const gTitleCell = groupSheet.getCell('A1');
    gTitleCell.value = 'DESGLOSE DETALLADO POR GRUPO Y PIEZA';
    gTitleCell.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
    gTitleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    gTitleCell.alignment = { vertical: 'middle', horizontal: 'center' };
    groupSheet.getRow(1).height = 28;

    groupSheet.mergeCells('A2:P2');
    const gSubCell = groupSheet.getCell('A2');
    gSubCell.value = `${buildFilterSubtitle(filtersMeta)}   •   Total piezas desglosadas: ${groupDetailRows.length}`;
    gSubCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF334155' } };
    gSubCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    gSubCell.alignment = { vertical: 'middle', horizontal: 'center' };
    groupSheet.getRow(2).height = 22;

    groupSheet.getRow(3).height = 8;

    const ghRow = groupSheet.getRow(4);
    ghRow.values = [
      'CÓDIGO BIEN',
      'PAQUETE / GRUPO',
      'ETIQUETA',
      'SEDE',
      'ÁREA',
      'SUB-ÁREA',
      'GRUPO',
      '#',
      'PIEZA / COMPONENTE',
      'CÓDIGO PIEZA',
      'MARCA',
      'MODELO',
      'NO. SERIE',
      'CONDICIÓN',
      'ESTADO',
      'NOTAS / OBSERVACIONES'
    ];
    ghRow.height = 24;
    ghRow.eachCell((cell) => {
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      cell.border = thinBorder;
    });

    const groupSeparatorTop = { style: 'medium', color: { argb: 'FF94A3B8' } };
    const assetSeparatorTop = { style: 'medium', color: { argb: 'FF334155' } };

    groupDetailRows.forEach((item, idx) => {
      const r = groupSheet.getRow(5 + idx);
      r.values = [
        item.codigoBien,
        item.paquete,
        item.etiqueta,
        item.sede,
        item.area,
        item.subarea,
        item.grupoLabel,
        item.piezaNum,
        item.piezaNombre,
        item.codigoPieza,
        item.marca,
        item.modelo,
        item.serie,
        item.condicion,
        item.estado,
        item.notas
      ];
      r.eachCell({ includeEmpty: true }, (cell, colNum) => {
        const isDisposedRow = item.estado === 'Dado de baja';
        cell.font = {
          name: 'Calibri',
          size: 10,
          bold: colNum === 7 || (colNum === 15 && isDisposedRow),
          color: { argb: colNum === 15 && isDisposedRow ? 'FFB91C1C' : 'FF0F172A' }
        };
        cell.border = {
          top: idx > 0 && item.isFirstPieceOfAsset
            ? assetSeparatorTop
            : (idx > 0 && item.isFirstPieceOfGroup ? groupSeparatorTop : thinBorder.top),
          left: thinBorder.left,
          bottom: thinBorder.bottom,
          right: thinBorder.right
        };
        cell.alignment = {
          vertical: 'top',
          horizontal: [1, 7, 8, 10, 14, 15].includes(colNum) ? 'center' : 'left',
          wrapText: true
        };
        if ([1, 10, 13].includes(colNum)) {
          cell.numFmt = '@';
        }
        if (colNum === 15 && isDisposedRow) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
        } else if (item.groupStripeIdx % 2 === 1) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        }
      });
    });

    groupSheet.views = [{ state: 'frozen', ySplit: 4 }];
    groupSheet.autoFilter = {
      from: { row: 4, column: 1 },
      to: { row: 4 + groupDetailRows.length, column: 16 }
    };
    groupSheet.pageSetup = {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0
    };
    autoFitExcelSheet(groupSheet, 4, 5, {
      1: { min: 15, max: 20 },
      2: { min: 22, max: 32 },
      7: { min: 11, max: 14 },
      8: { min: 6, max: 8 },
      9: { min: 22, max: 38 },
      10: { min: 20, max: 26 },
      13: { min: 16, max: 26 },
      16: { min: 24, max: 60 }
    });
  }

  if (allBajasRows.length > 0) {
    const bajaSheet = workbook.addWorksheet('Historial de Bajas');
    bajaSheet.columns = [
      { key: 'codigo', width: 16 },
      { key: 'nombre', width: 28 },
      { key: 'ubicacion', width: 28 },
      { key: 'fechaBaja', width: 18 },
      { key: 'tipo', width: 18 },
      { key: 'cantidad', width: 12 },
      { key: 'pieza', width: 24 },
      { key: 'motivo', width: 34 },
      { key: 'reemplazo', width: 30 },
      { key: 'usuario', width: 20 }
    ];

    const hRow = bajaSheet.getRow(1);
    hRow.values = [
      'CÓDIGO',
      'BIEN',
      'UBICACIÓN',
      'FECHA BAJA',
      'ACCIÓN',
      'CANTIDAD',
      'PIEZA / GRUPO',
      'MOTIVO OBLIGATORIO',
      'DATOS REEMPLAZO',
      'USUARIO'
    ];
    hRow.height = 24;
    hRow.eachCell((cell) => {
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF334155' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      cell.border = thinBorder;
    });

    allBajasRows.forEach((item, idx) => {
      const r = bajaSheet.getRow(2 + idx);
      r.values = [
        item.codigo,
        item.nombre,
        item.ubicacion,
        item.fechaBaja,
        item.tipo,
        item.cantidad,
        item.pieza,
        item.motivo,
        item.reemplazo,
        item.usuario
      ];
      r.eachCell({ includeEmpty: true }, (cell, colNum) => {
        cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
        cell.border = thinBorder;
        cell.alignment = {
          vertical: 'top',
          horizontal: [1, 4, 5, 6].includes(colNum) ? 'center' : 'left',
          wrapText: true
        };
        if (idx % 2 === 1) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        }
      });
    });

    bajaSheet.views = [{ state: 'frozen', ySplit: 1 }];
    bajaSheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1 + allBajasRows.length, column: 10 }
    };
    bajaSheet.pageSetup = {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0
    };
    autoFitExcelSheet(bajaSheet, 1, 2, {
      6: { min: 10, max: 14 },
      8: { min: 26, max: 50 },
      9: { min: 24, max: 48 },
      10: { min: 18, max: 36 }
    });
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });

  const stamp = new Date().toISOString().slice(0, 10);
  return shareOrDownloadFile({
    blob,
    fileName: `Inventario_Activos_${stamp}.xlsx`,
    title: 'Reporte de Inventario de Activos'
  });
}

export async function exportActivosPdf(bienes = [], filtersMeta = {}) {
  const list = Array.isArray(bienes) ? bienes : [];
  if (list.length === 0) return { status: 'empty' };

  const { jsPDF } = await import('jspdf');
  const autoTableMod = await import('jspdf-autotable');
  const autoTable = autoTableMod.default || autoTableMod.autoTable;

  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  doc.setFillColor(15, 23, 42);
  doc.rect(12, 12, pageWidth - 24, 11, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('REPORTE DE INVENTARIO DE ACTIVOS — ERP CONTROL', pageWidth / 2, 19, { align: 'center' });

  doc.setFillColor(241, 245, 249);
  doc.rect(12, 23, pageWidth - 24, 8, 'F');
  doc.setDrawColor(203, 213, 225);
  doc.rect(12, 12, pageWidth - 24, 19, 'S');
  doc.setTextColor(51, 65, 85);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(
    `${buildFilterSubtitle(filtersMeta)}   •   Total registros: ${list.length}   •   ${new Date().toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}`,
    pageWidth / 2,
    28.5,
    { align: 'center' }
  );

  const rows = list.map((b) => {
    const tech = [b.marca, b.modelo, b.numeroSerie ? `S/N: ${b.numeroSerie}` : ''].filter(Boolean).join(' ');
    const compTxt = b.tipoRegistro === 'grupo' ? `\nComponentes: ${formatComponentsSummary(b)}` : '';
    const obsTxt = b.observaciones ? `\nObs: ${b.observaciones}` : '';
    return [
      b.codigoInventario || '',
      `${b.nombre || ''}${compTxt}`,
      b.etiquetaNombre || 'Sin etiqueta',
      formatLocation(b),
      `${b.cantidadActiva ?? 0} act.${b.cantidadBaja ? `\n(${b.cantidadBaja} baja)` : ''}`,
      `${b.condicionUso || 'Instalado'}\n${b.estado || 'En buen estado'}`,
      `${tech || '-'}${obsTxt}`
    ];
  });

  autoTable(doc, {
    startY: 35,
    head: [['CÓDIGO', 'BIEN / COMPONENTES', 'ETIQUETA', 'UBICACIÓN', 'CANT.', 'ESTADO', 'DETALLE / OBSERVACIONES']],
    body: rows,
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 7.5,
      cellPadding: 2.2,
      lineColor: [203, 213, 225],
      lineWidth: 0.2,
      textColor: [15, 23, 42],
      valign: 'middle'
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      halign: 'center'
    },
    columnStyles: {
      0: { cellWidth: 25, halign: 'center', font: 'courier', fontStyle: 'bold' },
      1: { cellWidth: 58 },
      2: { cellWidth: 26, halign: 'center' },
      3: { cellWidth: 48 },
      4: { cellWidth: 20, halign: 'center' },
      5: { cellWidth: 32, halign: 'center' },
      6: { cellWidth: 'auto' }
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252]
    },
    margin: { left: 12, right: 12, bottom: 14 }
  });

  const bajasList = [];
  list.forEach((b) => {
    if (Array.isArray(b.bajas)) {
      b.bajas.forEach((bj) => {
        bajasList.push([
          b.codigoInventario || '',
          b.nombre || '',
          formatDateShort(bj.fechaBaja),
          getBajaTypeLabel(bj.tipoBaja),
          `${bj.cantidadAfectada || 1}${bj.componenteNombre ? ` (${bj.componenteNombre}${bj.juegoNumero ? ` • Grupo ${bj.juegoNumero}` : ''})` : ''}`,
          bj.motivo || '',
          bj.usuarioBajaNombre || bj.usuarioBaja || ''
        ]);
      });
    }
  });

  if (bajasList.length > 0) {
    const nextY = (doc.lastAutoTable?.finalY || 40) + 8;
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text('Historial de Bajas y Reemplazos Registrados', 12, nextY);

    autoTable(doc, {
      startY: nextY + 2.5,
      head: [['CÓDIGO', 'BIEN', 'FECHA', 'ACCIÓN', 'CANT. / PIEZA', 'MOTIVO', 'USUARIO']],
      body: bajasList,
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: 7.5,
        cellPadding: 2,
        lineColor: [203, 213, 225],
        lineWidth: 0.2,
        textColor: [15, 23, 42],
        valign: 'middle'
      },
      headStyles: {
        fillColor: [51, 65, 85],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        halign: 'center'
      },
      margin: { left: 12, right: 12, bottom: 14 }
    });
  }

  const pdfBlob = doc.output('blob');
  const stamp = new Date().toISOString().slice(0, 10);
  return shareOrDownloadFile({
    blob: pdfBlob,
    fileName: `Inventario_Activos_${stamp}.pdf`,
    title: 'Reporte de Inventario de Activos'
  });
}

/**
 * Construye la lista exacta de etiquetas a imprimir a partir de un bien individual o grupo.
 * mode:
 *   - 'general_unica': 1 etiqueta general del bien/grupo
 *   - 'general_unidades': 1 etiqueta por unidad (ej. 1/6 .. 6/6)
 *   - 'grupo_completo': todas las piezas/componentes de cada unidad (ej. 1/6 PC AIO, 1/6 Teclado...)
 *   - 'grupo_seleccion': solo las piezas seleccionadas en selectedComponentIds para las unidades elegidas
 */
export function buildAssetLabels(asset, options = {}) {
  if (!asset) return [];
  const {
    mode = 'general_unica',
    selectedComponentIds = null,
    includeGeneralPerUnit = false,
    onlyActiveUnits = true
  } = options;

  const totalUnits = Math.max(
    1,
    onlyActiveUnits ? Number(asset.cantidadActiva ?? 1) : Number(asset.cantidadInicial ?? 1)
  );
  const baseCode = String(asset.codigoInventario || 'ACT-0001').trim().toUpperCase();
  const locShort = [asset.sede, asset.area, asset.subarea].filter(Boolean).join(' • ');

  const formatTechLine = (source, fallbackName, suffixTag = '') => {
    const tech = [source?.marca, source?.modelo, source?.numeroSerie].filter(Boolean).join(' ').trim();
    const head = tech || fallbackName || asset.nombre || 'Bien';
    return suffixTag ? `${suffixTag} ${head}` : head;
  };

  if (mode === 'general_unica') {
    return [
      {
        id: `${baseCode}-GEN`,
        barcode: baseCode,
        titleLine: formatTechLine(asset, asset.nombre),
        observations: asset.observaciones || '',
        locationShort: locShort,
        badgeLabel: asset.cantidadActiva > 1 ? `Lote x${asset.cantidadActiva}` : ''
      }
    ];
  }

  const labels = [];

  if (mode === 'general_unidades' || asset.tipoRegistro !== 'grupo' || !Array.isArray(asset.componentes) || asset.componentes.length === 0) {
    const isGroupType = asset.tipoRegistro === 'grupo';
    for (let u = 1; u <= totalUnits; u++) {
      const barcode = totalUnits > 1 ? `${baseCode}-U${u}` : baseCode;
      const unitPrefix = totalUnits > 1 ? (isGroupType ? `[Grupo ${u}]` : `[${u}]`) : '';
      labels.push({
        id: barcode,
        barcode,
        titleLine: formatTechLine(asset, asset.nombre, unitPrefix),
        observations: asset.observaciones || '',
        locationShort: locShort,
        badgeLabel: totalUnits > 1 ? (isGroupType ? `Grupo ${u}` : `Bien #${u}`) : ''
      });
    }
    return labels;
  }

  for (let u = 1; u <= totalUnits; u++) {
    const unitComps = getAssetUnitComponents(asset, u);
    const selectedForUnit =
      mode === 'grupo_seleccion' && Array.isArray(selectedComponentIds) && selectedComponentIds.length > 0
        ? unitComps.filter(uc => selectedComponentIds.includes(uc.id))
        : unitComps;

    if (includeGeneralPerUnit) {
      const genCode = totalUnits > 1 ? `${baseCode}-U${u}` : baseCode;
      labels.push({
        id: genCode,
        barcode: genCode,
        titleLine: formatTechLine(asset, asset.nombre, `[Grupo ${u} GRAL]`),
        observations: asset.observaciones || '',
        locationShort: locShort,
        badgeLabel: `Grupo ${u}`
      });
    }

    selectedForUnit.forEach((unitComp) => {
      const compIdx = unitComps.findIndex(uc => uc.id === unitComp.id) + 1;
      const barcode = `${baseCode}-U${u}-C${compIdx}`;
      const pieceHeader = `[Grupo ${u} • ${unitComp.nombre}]`;
      labels.push({
        id: barcode,
        barcode,
        titleLine: formatTechLine(unitComp, unitComp.nombre, pieceHeader),
        observations: unitComp.observaciones || asset.observaciones || '',
        locationShort: locShort,
        badgeLabel: `Grupo ${u} · ${compIdx}. ${unitComp.nombre}`
      });
    });
  }

  return labels;
}

function drawVectorLabelInPdf(doc, label, x, y, widthMm, heightMm, drawBorder = false) {
  const padX = Math.max(1.2, Math.min(2.5, widthMm * 0.03));
  const padY = Math.max(0.7, Math.min(1.8, heightMm * 0.05));
  const innerW = widthMm - padX * 2;
  const innerH = heightMm - padY * 2;

  if (drawBorder) {
    doc.setDrawColor(180, 190, 204);
    doc.setLineWidth(0.15);
    doc.setLineDashPattern([1, 1], 0);
    doc.rect(x, y, widthMm, heightMm, 'S');
    doc.setLineDashPattern([], 0);
  }

  const hasObs = Boolean(label.observations && label.observations.trim());
  const scaleFactor = Math.min(1.4, Math.max(0.85, heightMm / 15));
  const titleFontSize = Math.min(8.5, Math.max(4.6, 5.1 * scaleFactor));
  const obsFontSize = Math.min(7.5, Math.max(4.1, 4.4 * scaleFactor));
  const codeFontSize = Math.min(7, Math.max(3.9, 4.2 * scaleFactor));

  let cursorY = y + padY + titleFontSize * 0.32;

  // Línea 1: Marca / Modelo / Serie (con identificador de grupo/pieza)
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(titleFontSize);
  const titleText = String(label.titleLine || '').trim();
  const titleLines = doc.splitTextToSize(titleText, innerW);
  const maxTitleLines = heightMm >= 22 ? 2 : 1;
  const shownTitle = titleLines.slice(0, maxTitleLines);
  doc.text(shownTitle, x + padX, cursorY);
  cursorY += shownTitle.length * (titleFontSize * 0.38);

  // Salto de línea: OBSERVACIONES: ...
  if (hasObs) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(obsFontSize);
    doc.setTextColor(51, 65, 85);
    const obsText = `OBSERVACIONES: ${String(label.observations).trim()}`;
    const obsLines = doc.splitTextToSize(obsText, innerW);
    const maxObsLines = heightMm >= 24 ? 2 : 1;
    const shownObs = obsLines.slice(0, maxObsLines);
    doc.text(shownObs, x + padX, cursorY + 0.3);
    cursorY += shownObs.length * (obsFontSize * 0.36) + 0.4;
  } else {
    cursorY += 0.3;
  }

  // Espacio restante para código de barras Code 128B vectorial + texto de código abajo
  const codeTextHeight = codeFontSize * 0.36;
  const bottomBaseline = y + heightMm - padY;
  const barcodeTop = Math.max(cursorY + 0.2, y + padY + innerH * (hasObs ? 0.46 : 0.34));
  const barcodeMaxH = Math.max(3.2, bottomBaseline - codeTextHeight - 0.6 - barcodeTop);

  const { text, totalModules, runs } = getCode128BarRuns(label.barcode);
  const quietZoneModules = 8;
  const effectiveModules = totalModules + quietZoneModules * 2;
  const moduleWidth = innerW / effectiveModules;
  const barcodeStartX = x + padX + quietZoneModules * moduleWidth;

  doc.setFillColor(0, 0, 0);
  runs.forEach((run) => {
    doc.rect(
      barcodeStartX + run.start * moduleWidth,
      barcodeTop,
      run.length * moduleWidth,
      barcodeMaxH,
      'F'
    );
  });

  // Pie de etiqueta: Código legible + ubicación corta si cabe
  doc.setFont('courier', 'bold');
  doc.setFontSize(codeFontSize);
  doc.setTextColor(15, 23, 42);
  const footerText = label.locationShort && widthMm >= 55
    ? `${text} • ${label.locationShort}`
    : text;
  const fittedFooter = doc.splitTextToSize(footerText, innerW)[0] || text;
  doc.text(fittedFooter, x + widthMm / 2, bottomBaseline, { align: 'center' });
}

/**
 * Genera y descarga/comparte el PDF con etiquetas Code 128B vectoriales.
 * Soporta hoja ('carta' | 'a4') en cuadrícula o rollo directo ('rollo') al tamaño exacto widthMm x heightMm.
 */
export async function exportAssetLabelsPdf(labels = [], options = {}) {
  const list = Array.isArray(labels) ? labels : [];
  if (list.length === 0) return { status: 'empty' };

  const widthMm = Math.max(25, Math.min(180, Number(options.widthMm || 60)));
  const heightMm = Math.max(12, Math.min(100, Number(options.heightMm || 15)));
  const layoutMode = ['rollo', 'carta', 'a4'].includes(options.layoutMode) ? options.layoutMode : 'carta';

  const { jsPDF } = await import('jspdf');
  let doc;

  if (layoutMode === 'rollo') {
    const orientation = widthMm >= heightMm ? 'landscape' : 'portrait';
    doc = new jsPDF({
      orientation,
      unit: 'mm',
      format: [widthMm, heightMm]
    });

    list.forEach((label, idx) => {
      if (idx > 0) {
        doc.addPage([widthMm, heightMm], orientation);
      }
      drawVectorLabelInPdf(doc, label, 0, 0, widthMm, heightMm, false);
    });
  } else {
    const pageFormat = layoutMode === 'a4' ? 'a4' : 'letter';
    doc = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: pageFormat
    });

    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const marginX = 8;
    const marginY = 10;
    const gapX = 3;
    const gapY = 3;

    const usableW = pageW - marginX * 2;
    const usableH = pageH - marginY * 2;
    const cols = Math.max(1, Math.floor((usableW + gapX) / (widthMm + gapX)));
    const rowsPerPage = Math.max(1, Math.floor((usableH + gapY) / (heightMm + gapY)));
    const perPage = cols * rowsPerPage;

    const totalGridW = cols * widthMm + (cols - 1) * gapX;
    const startX = (pageW - totalGridW) / 2;

    list.forEach((label, idx) => {
      if (idx > 0 && idx % perPage === 0) {
        doc.addPage(pageFormat, 'portrait');
      }
      const posInPage = idx % perPage;
      const col = posInPage % cols;
      const row = Math.floor(posInPage / cols);
      const x = startX + col * (widthMm + gapX);
      const y = marginY + row * (heightMm + gapY);
      drawVectorLabelInPdf(doc, label, x, y, widthMm, heightMm, true);
    });
  }

  const blob = doc.output('blob');
  const stamp = new Date().toISOString().slice(0, 10);
  const safeMode = layoutMode === 'rollo' ? `${widthMm}x${heightMm}mm` : layoutMode.toUpperCase();
  const fileName = `Etiquetas_Activos_${safeMode}_${stamp}.pdf`;

  if (options.action === 'download') {
    return downloadBlobFile({ blob, fileName });
  }

  return shareOrDownloadFile({
    blob,
    fileName,
    title: 'Etiquetas de Inventario de Activos'
  });
}
