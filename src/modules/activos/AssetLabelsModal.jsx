/**
 * Modal de configuración, vista previa en vivo y exportación PDF de etiquetas físicas
 * con tamaño configurable (por defecto 60 mm x 15 mm) y código de barras Code 128B.
 */

import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, Printer, Check, Loader2, Tag, Download, Share2 } from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import { buildAssetLabels, exportAssetLabelsPdf } from './activosExportUtils';
import { getCode128BarRuns } from './code128Utils';
import { playSuccessSound, FloatingInput } from '../../shared';

function LabelSvgPreview({ label, widthMm, heightMm }) {
  if (!label) return null;
  const { text, totalModules, runs } = getCode128BarRuns(label.barcode);
  const quiet = 8;
  const totalW = totalModules + quiet * 2;
  const aspectRatio = Math.max(1.4, Math.min(6, widthMm / Math.max(10, heightMm)));

  return (
    <div className="bg-slate-100 dark:bg-slate-950 p-3 rounded-2xl border border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center gap-1.5">
      <div
        className="bg-white text-slate-900 border border-dashed border-slate-300 rounded-md px-2 py-1 flex flex-col justify-between overflow-hidden shadow-xs w-full max-w-[330px]"
        style={{ aspectRatio: `${aspectRatio} / 1` }}
      >
        <div className="space-y-0.5 leading-tight">
          <p className="text-[10px] font-bold text-slate-900 truncate">
            {label.titleLine}
          </p>
          {label.observations && (
            <p className="text-[8.5px] text-slate-700 truncate">
              OBSERVACIONES: {label.observations}
            </p>
          )}
        </div>

        <div className="w-full pt-0.5 flex flex-col items-center">
          <svg
            viewBox={`0 0 ${totalW} 24`}
            preserveAspectRatio="none"
            className="w-full h-5"
            aria-label={`Código de barras ${text}`}
          >
            <rect x="0" y="0" width={totalW} height="24" fill="#ffffff" />
            {runs.map((r, i) => (
              <rect
                key={i}
                x={quiet + r.start}
                y="0"
                width={r.length}
                height="24"
                fill="#000000"
              />
            ))}
          </svg>
          <p className="text-[8px] font-mono font-bold text-slate-900 truncate max-w-full leading-none mt-0.5">
            {text}{label.locationShort ? ` • ${label.locationShort}` : ''}
          </p>
        </div>
      </div>
      <span className="text-[10px] text-slate-400">
        Vista previa aproximada ({widthMm} mm × {heightMm} mm)
      </span>
    </div>
  );
}

export function AssetLabelsModal({ isOpen, onClose, asset = null }) {
  const { shouldRender, isClosing } = useModalAnimation({ isOpen, onClose });

  const [printMode, setPrintMode] = useState('general_unica');
  const [selectedCompIds, setSelectedCompIds] = useState([]);
  const [includeGeneralPerUnit, setIncludeGeneralPerUnit] = useState(false);
  const [layoutMode, setLayoutMode] = useState('carta');
  const [widthMm, setWidthMm] = useState('60');
  const [heightMm, setHeightMm] = useState('15');
  const [busyAction, setBusyAction] = useState(null); // null | 'download' | 'share'
  const [errorMsg, setErrorMsg] = useState('');

  const isGroup = asset?.tipoRegistro === 'grupo' && Array.isArray(asset?.componentes) && asset.componentes.length > 0;
  const activeUnits = Math.max(1, Number(asset?.cantidadActiva ?? 1));

  useEffect(() => {
    if (!isOpen || !asset) return;
    setErrorMsg('');
    setWidthMm('60');
    setHeightMm('15');
    setLayoutMode('carta');
    setIncludeGeneralPerUnit(false);
    if (asset.tipoRegistro === 'grupo' && Array.isArray(asset.componentes) && asset.componentes.length > 0) {
      setPrintMode('grupo_completo');
      setSelectedCompIds(asset.componentes.map(c => c.id));
    } else if (Number(asset.cantidadActiva || 1) > 1) {
      setPrintMode('general_unidades');
      setSelectedCompIds([]);
    } else {
      setPrintMode('general_unica');
      setSelectedCompIds([]);
    }
  }, [isOpen, asset]);

  const labelsToPrint = useMemo(() => {
    if (!asset) return [];
    return buildAssetLabels(asset, {
      mode: printMode,
      selectedComponentIds: selectedCompIds,
      includeGeneralPerUnit,
      onlyActiveUnits: true
    });
  }, [asset, printMode, selectedCompIds, includeGeneralPerUnit]);

  if (!shouldRender || !asset) return null;

  const toggleComponent = (id) => {
    setSelectedCompIds(prev => (
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    ));
  };

  const handleExport = async (action = 'download') => {
    if (busyAction || labelsToPrint.length === 0) return;
    setErrorMsg('');
    setBusyAction(action);
    try {
      const w = Math.max(25, Math.min(180, Number(widthMm) || 60));
      const h = Math.max(12, Math.min(100, Number(heightMm) || 15));
      const res = await exportAssetLabelsPdf(labelsToPrint, {
        widthMm: w,
        heightMm: h,
        layoutMode,
        action
      });
      if (res?.status !== 'cancelled') {
        playSuccessSound();
        onClose();
      }
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo generar el PDF de etiquetas.');
    } finally {
      setBusyAction(null);
    }
  };

  return createPortal(
    <div
      className={`fixed inset-0 z-[130] flex items-center justify-center p-3 sm:p-4 bg-slate-950/65 backdrop-blur-xs transition-opacity duration-200 ${
        isClosing ? 'opacity-0' : 'opacity-100'
      }`}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-lg bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[92dvh] transition-all duration-200 ${
          isClosing ? 'scale-95 opacity-0' : 'scale-100 opacity-100'
        }`}
      >
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-900 dark:bg-slate-800 text-white flex items-center justify-center">
              <Printer className="w-4.5 h-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Generar Etiquetas Físicas
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-xs">
                {asset.codigoInventario} • {asset.nombre} ({activeUnits} act.)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center text-slate-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {errorMsg && (
            <div className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-xl px-3 py-2">
              {errorMsg}
            </div>
          )}

          {/* Alcance de etiquetas: pregunta al usuario */}
          <div className="space-y-2">
            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block">
              ¿Qué etiquetas deseas generar?
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setPrintMode('general_unica')}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  printMode === 'general_unica'
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                }`}
              >
                <span className="text-xs font-bold block">Etiqueta general única</span>
                <span className="text-[10px] opacity-75">1 etiqueta resumen del bien/lote</span>
              </button>

              {activeUnits > 1 && (
                <button
                  type="button"
                  onClick={() => setPrintMode('general_unidades')}
                  className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                    printMode === 'general_unidades'
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  <span className="text-xs font-bold block">
                    {isGroup ? `1 por cada grupo (${activeUnits})` : `1 por cada unidad (${activeUnits})`}
                  </span>
                  <span className="text-[10px] opacity-75">
                    {isGroup ? `Grupo 1 a Grupo ${activeUnits}` : `Numeradas 1, 2, 3... (hasta ${activeUnits})`}
                  </span>
                </button>
              )}

              {isGroup && (
                <>
                  <button
                    type="button"
                    onClick={() => setPrintMode('grupo_completo')}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      printMode === 'grupo_completo'
                        ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <span className="text-xs font-bold block">Grupo completo por pieza</span>
                    <span className="text-[10px] opacity-75">
                      {activeUnits} {activeUnits === 1 ? 'grupo' : 'grupos'} × {asset.componentes.length} piezas
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPrintMode('grupo_seleccion')}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      printMode === 'grupo_seleccion'
                        ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <span className="text-xs font-bold block">Elegir piezas del grupo</span>
                    <span className="text-[10px] opacity-75">Solo componentes seleccionados</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {isGroup && (printMode === 'grupo_completo' || printMode === 'grupo_seleccion') && (
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700 space-y-2.5">
              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeGeneralPerUnit}
                  onChange={(e) => setIncludeGeneralPerUnit(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-600"
                />
                <span>Incluir también etiqueta general por cada grupo (Grupo 1 GRAL)</span>
              </label>

              {printMode === 'grupo_seleccion' && (
                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  {asset.componentes.map((comp) => {
                    const checked = selectedCompIds.includes(comp.id);
                    return (
                      <button
                        key={comp.id}
                        type="button"
                        onClick={() => toggleComponent(comp.id)}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs flex items-center justify-between gap-2 cursor-pointer ${
                          checked
                            ? 'bg-white dark:bg-slate-900 border-blue-500 text-slate-900 dark:text-white font-semibold'
                            : 'bg-transparent border-slate-200 dark:border-slate-700 text-slate-500'
                        }`}
                      >
                        <span className="truncate">{comp.nombre}</span>
                        {checked && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Medidas editables y formato de hoja/rollo */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1 items-center">
            <FloatingInput
              type="number"
              min={25}
              max={180}
              label="Ancho (mm)"
              value={widthMm}
              onChange={(e) => setWidthMm(e.target.value)}
              className="font-mono font-bold"
            />

            <FloatingInput
              type="number"
              min={12}
              max={100}
              label="Alto (mm)"
              value={heightMm}
              onChange={(e) => setHeightMm(e.target.value)}
              className="font-mono font-bold"
            />

            <div className="relative">
              <span className="absolute top-0 left-3 -translate-y-1/2 bg-white dark:bg-slate-900 px-1.5 text-[10px] font-bold text-slate-600 dark:text-slate-400 rounded-md z-10 pointer-events-none select-none">
                Formato de impresión
              </span>
              <select
                value={layoutMode}
                onChange={(e) => setLayoutMode(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 focus:border-2 focus:border-blue-500 rounded-2xl px-3.5 py-3 text-xs text-slate-900 dark:text-white outline-none transition-all duration-200"
              >
                <option value="carta">Hoja Carta (cuadrícula)</option>
                <option value="a4">Hoja A4 (cuadrícula)</option>
                <option value="rollo">Etiquetadora / Rollo exacto</option>
              </select>
            </div>
          </div>

          {/* Vista previa */}
          <LabelSvgPreview
            label={labelsToPrint[0]}
            widthMm={Number(widthMm) || 60}
            heightMm={Number(heightMm) || 15}
          />

          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
              <Tag className="w-3.5 h-3.5 text-slate-400" />
              <span>Total a generar: <strong>{labelsToPrint.length}</strong> etiqueta(s)</span>
            </span>

            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={() => handleExport('share')}
                disabled={Boolean(busyAction) || labelsToPrint.length === 0}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
              >
                {busyAction === 'share' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Share2 className="w-3.5 h-3.5" />}
                <span>Compartir</span>
              </button>
              <button
                type="button"
                onClick={() => handleExport('download')}
                disabled={Boolean(busyAction) || labelsToPrint.length === 0}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                {busyAction === 'download' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                <span>Descargar PDF</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
