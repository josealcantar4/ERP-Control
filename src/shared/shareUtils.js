/**
 * Utilidades para compartir resúmenes en texto mediante la hoja nativa del dispositivo (WhatsApp, etc.)
 * con respaldo automático al portapapeles en navegadores de escritorio.
 */

import { formatTransferFolio, getTransferObservations, getTransferParticipants } from '../modules/transferencias/transferService';

export async function sharePlainText({ title = 'ERP Control', text = '' }) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return { status: 'empty' };

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text: cleanText });
      return { status: 'shared' };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { status: 'cancelled' };
      }
      // Si falla navigator.share (p. ej. escritorio sin soporte), usar portapapeles
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(cleanText);
      return { status: 'copied' };
    } catch (_) {}
  }

  if (typeof document !== 'undefined') {
    try {
      const ta = document.createElement('textarea');
      ta.value = cleanText;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) return { status: 'copied' };
    } catch (_) {}
  }

  return { status: 'error' };
}

export function buildPocaExistenciaShareText(items = [], solicitud = null) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return '';

  const folio = solicitud ? (solicitud.folio || `Ref: ${formatTransferFolio(solicitud)}`) : '';
  const destino = solicitud?.sucursalOrigen ? ` - ${solicitud.sucursalOrigen}` : '';
  const header = folio
    ? `*Lista de Poca Existencia (${folio}${destino})*`
    : '*Lista de Poca Existencia*';

  const lines = list.map((it, idx) => {
    const desc = String(it.descripcion || 'Producto').trim();
    const ean = String(it.codigo || '').trim();
    return `${idx + 1}. ${desc}\n   EAN: ${ean || 'Sin código'}`;
  });

  return `${header}\n\n${lines.join('\n')}`;
}

function getPocaHeaderMeta(solicitud) {
  const folio = solicitud ? (solicitud.folio || `Ref: ${formatTransferFolio(solicitud)}`) : 'Sin Folio';
  const safeFolio = String(folio).replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'lista';
  const { dispatchSede, dispatchArea } = solicitud ? getTransferParticipants(solicitud) : { dispatchSede: '', dispatchArea: '' };
  const cleanSede = String(dispatchSede || '').trim();
  const cleanArea = String(dispatchArea || '').trim();
  const isNoArea = !cleanArea || /^(sin\s*[aá]rea|n\/a|ninguna)$/i.test(cleanArea);
  const lugarSurtio = cleanSede && !isNoArea
    ? `${cleanSede} - ${cleanArea}`
    : (!isNoArea ? cleanArea : (cleanSede || 'Almacén / Despacho'));

  const dateSource = solicitud?.fechaDespacho || solicitud?.fecha || new Date().toISOString();
  const fechaStr = new Date(dateSource).toLocaleString('es-MX', {
    dateStyle: 'short',
    timeStyle: 'short'
  });

  return { folio, safeFolio, lugarSurtio, fechaStr };
}

export function downloadBlobFile({ blob, fileName }) {
  if (!blob || !fileName) return { status: 'error' };
  if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
    try {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      return { status: 'downloaded' };
    } catch (_) {}
  }
  return { status: 'error' };
}

export async function shareOrDownloadFile({ blob, fileName, title = 'ERP Control' }) {
  if (!blob || !fileName) return { status: 'error' };

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File === 'function') {
    try {
      const file = new File([blob], fileName, { type: blob.type || 'application/octet-stream' });
      const canShareFiles = typeof navigator.canShare === 'function'
        ? navigator.canShare({ files: [file] })
        : true;
      if (canShareFiles) {
        await navigator.share({ title, files: [file] });
        return { status: 'shared' };
      }
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { status: 'cancelled' };
      }
      // Si el navegador no permite compartir archivos directamente, descargar archivo
    }
  }

  return downloadBlobFile({ blob, fileName });
}

export async function downloadThenShareFile({ blob, fileName, title = 'ERP Control' }) {
  if (!blob || !fileName) return { status: 'error' };

  const downloadRes = downloadBlobFile({ blob, fileName });

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File === 'function') {
    try {
      const file = new File([blob], fileName, { type: blob.type || 'application/octet-stream' });
      const canShareFiles = typeof navigator.canShare === 'function'
        ? navigator.canShare({ files: [file] })
        : true;
      if (canShareFiles) {
        await navigator.share({ title, files: [file] });
        return { status: 'downloaded_and_shared' };
      }
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { status: downloadRes.status === 'downloaded' ? 'downloaded' : 'cancelled' };
      }
      // Si el navegador no permite compartir archivos tras descargar, conservar la descarga realizada
    }
  }

  return downloadRes;
}

export async function sharePocaExistenciaExcel(items = [], solicitud = null) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return { status: 'empty' };

  const { folio, safeFolio, lugarSurtio, fechaStr } = getPocaHeaderMeta(solicitud);
  const excelMod = await import('exceljs');
  const ExcelJS = excelMod.default || excelMod;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ERP Control';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Poca Existencia');
  sheet.columns = [
    { key: 'ean', width: 22 },
    { key: 'descripcion', width: 52 },
    { key: 'cantidad', width: 16 }
  ];

  const thinBorder = {
    top: { style: 'thin', color: { argb: 'FF94A3B8' } },
    left: { style: 'thin', color: { argb: 'FF94A3B8' } },
    bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
    right: { style: 'thin', color: { argb: 'FF94A3B8' } }
  };

  sheet.mergeCells('A1:C1');
  const titleCell = sheet.getCell('A1');
  titleCell.value = `LISTA DE POCA EXISTENCIA — ${folio}`;
  titleCell.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
  titleCell.border = thinBorder;
  sheet.getRow(1).height = 28;

  sheet.mergeCells('A2:C2');
  const subCell = sheet.getCell('A2');
  subCell.value = `Surtió: ${lugarSurtio}   •   Fecha: ${fechaStr}`;
  subCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E3A8A' } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'center' };
  subCell.border = thinBorder;
  sheet.getRow(2).height = 22;

  sheet.getRow(3).height = 8;

  const headerRow = sheet.getRow(4);
  headerRow.values = ['EAN', 'DESCRIPCIÓN', 'CANTIDAD'];
  headerRow.height = 24;
  headerRow.eachCell((cell, colNumber) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E40AF' } };
    cell.alignment = {
      vertical: 'middle',
      horizontal: colNumber === 2 ? 'left' : 'center'
    };
    cell.border = {
      top: { style: 'medium', color: { argb: 'FF1E3A8A' } },
      left: { style: 'thin', color: { argb: 'FF1E3A8A' } },
      bottom: { style: 'medium', color: { argb: 'FF1E3A8A' } },
      right: { style: 'thin', color: { argb: 'FF1E3A8A' } }
    };
  });

  list.forEach((it, idx) => {
    const row = sheet.getRow(5 + idx);
    row.values = [
      String(it.codigo || '').trim(),
      String(it.descripcion || 'Producto').trim(),
      ''
    ];
    row.height = 22;
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
      cell.border = thinBorder;
      cell.alignment = {
        vertical: 'middle',
        horizontal: colNumber === 2 ? 'left' : 'center',
        wrapText: colNumber === 2
      };
      if (colNumber === 1) {
        cell.numFmt = '@';
      }
      if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
    });
  });

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });

  return shareOrDownloadFile({
    blob,
    fileName: `Poca_Existencia_${safeFolio}.xlsx`,
    title: `Lista de Poca Existencia (${folio})`
  });
}

export async function sharePocaExistenciaPdf(items = [], solicitud = null) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return { status: 'empty' };

  const { folio, safeFolio, lugarSurtio, fechaStr } = getPocaHeaderMeta(solicitud);
  const { jsPDF } = await import('jspdf');
  const autoTableMod = await import('jspdf-autotable');
  const autoTable = autoTableMod.default || autoTableMod.autoTable;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  doc.setFillColor(29, 78, 216);
  doc.rect(14, 14, pageWidth - 28, 12, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(`LISTA DE POCA EXISTENCIA — ${folio}`, pageWidth / 2, 21.5, { align: 'center' });

  doc.setFillColor(239, 246, 255);
  doc.rect(14, 26, pageWidth - 28, 9, 'F');
  doc.setDrawColor(148, 163, 184);
  doc.rect(14, 14, pageWidth - 28, 21, 'S');
  doc.setTextColor(30, 58, 138);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text(`Surtió: ${lugarSurtio}   •   Fecha: ${fechaStr}`, pageWidth / 2, 32, { align: 'center' });

  const rows = list.map((it) => [
    String(it.codigo || '').trim(),
    String(it.descripcion || 'Producto').trim(),
    ''
  ]);

  autoTable(doc, {
    startY: 39,
    head: [['EAN', 'DESCRIPCIÓN', 'CANTIDAD']],
    body: rows,
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 9,
      cellPadding: 3,
      lineColor: [148, 163, 184],
      lineWidth: 0.25,
      textColor: [15, 23, 42],
      valign: 'middle'
    },
    headStyles: {
      fillColor: [30, 64, 175],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      halign: 'center'
    },
    columnStyles: {
      0: { cellWidth: 38, halign: 'center', font: 'courier' },
      1: { cellWidth: 'auto', halign: 'left' },
      2: { cellWidth: 28, halign: 'center' }
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252]
    },
    margin: { left: 14, right: 14 }
  });

  const blob = doc.output('blob');
  return shareOrDownloadFile({
    blob,
    fileName: `Poca_Existencia_${safeFolio}.pdf`,
    title: `Lista de Poca Existencia (${folio})`
  });
}

export function buildDiscrepancyShareText(solicitud) {
  if (!solicitud) return '';

  const folio = solicitud.folio || `Ref: ${formatTransferFolio(solicitud)}`;
  const fecha = solicitud.fechaRecepcion || solicitud.fecha || new Date().toISOString();
  const formattedDate = new Date(fecha).toLocaleString('es-MX', {
    dateStyle: 'short',
    timeStyle: 'short'
  });

  const {
    recipientSede,
    recipientArea,
    dispatchSede,
    dispatchArea
  } = getTransferParticipants(solicitud);

  const origenTxt = `${dispatchSede || 'Bodega'}${dispatchArea ? ` (${dispatchArea})` : ''}`;
  const destinoTxt = `${recipientSede || 'Sucursal'}${recipientArea ? ` (${recipientArea})` : ''}`;

  const rawDiscrepancies =
    (solicitud.reporteDiscrepancias?.discrepancias?.length > 0
      ? solicitud.reporteDiscrepancias.discrepancias
      : null) ||
    (solicitud.reporteFaltantes?.length > 0 ? solicitud.reporteFaltantes : []);

  const lines = [
    `*Reporte de Incidencias / Faltantes*`,
    `Folio: ${folio}`,
    `Fecha: ${formattedDate}`,
    `De: ${origenTxt}`,
    `Para: ${destinoTxt}`,
    ''
  ];

  if (rawDiscrepancies.length > 0) {
    lines.push('*Detalle de diferencias:*');
    rawDiscrepancies.forEach((d, idx) => {
      const desc = String(d.descripcion || 'Producto').trim();
      const ean = String(d.codigo || '').trim();
      const desp = d.cantidadDespachada ?? d.cantidadEsperada ?? d.cantidadSolicitada ?? 0;
      const rec = d.cantidadRecibida ?? (Number(desp) - Math.abs(Number(d.cantidadFaltante || d.diferencia || 0)));
      const diff = d.diferencia !== undefined
        ? Number(d.diferencia)
        : -(Number(d.cantidadFaltante || 0));
      const estadoTxt = d.tipo === 'ausencia_total' || Number(rec) === 0
        ? `No recibido (faltan ${Math.abs(diff)} pzas)`
        : diff < 0
        ? `Faltante: ${Math.abs(diff)} pzas (recibidas ${rec}/${desp})`
        : `Excedente: +${diff} pzas (recibidas ${rec}/${desp})`;
      const obs = String(d.observacion || d.motivoRecepcion || d.motivo || '').trim();

      lines.push(`${idx + 1}. ${desc}`);
      lines.push(`   EAN: ${ean || 'Sin código'}`);
      lines.push(`   ${estadoTxt}`);
      if (obs) {
        lines.push(`   Motivo: "${obs}"`);
      }
    });
  } else {
    lines.push('Se reportaron incidencias en la recepción de este pedido.');
  }

  const { receptionObs } = getTransferObservations(solicitud);
  const generalObs = receptionObs || solicitud.reporteDiscrepancias?.observaciones || '';
  if (generalObs && String(generalObs).trim()) {
    lines.push('');
    lines.push(`Observaciones generales: "${String(generalObs).trim()}"`);
  }

  return lines.join('\n');
}
