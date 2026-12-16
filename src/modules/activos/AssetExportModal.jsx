/**
 * Modal de exportación personalizada (Excel o PDF) con filtros completos por sucursal,
 * área, sub-área, etiqueta, estado, condición y búsqueda de texto.
 */

import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, FileSpreadsheet, FileText, RotateCcw, Loader2, MapPin, Download } from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import {
  CONDICIONES_USO,
  getAreasForAssetSede,
  matchesAssetFilters,
  normalizeAssetStr
} from './activosService';
import { exportActivosExcel, exportActivosPdf } from './activosExportUtils';
import { FloatingInput, playSuccessSound } from '../../shared';

export function AssetExportModal({
  isOpen,
  onClose,
  initialFormat = 'excel',
  isAdmin = false,
  currentUserSede = '',
  sedesList = [],
  areasList = [],
  subareas = [],
  etiquetas = [],
  bienes = [],
  hasMoreRemote = false,
  onLoadAllBienes,
  initialFilters = {},
  onError
}) {
  const { shouldRender, isClosing } = useModalAnimation({ isOpen, onClose });

  const [format, setFormat] = useState(initialFormat === 'pdf' ? 'pdf' : 'excel');
  const [expSearch, setExpSearch] = useState('');
  const [expSede, setExpSede] = useState('');
  const [expArea, setExpArea] = useState('');
  const [expSubarea, setExpSubarea] = useState('');
  const [expEtiqueta, setExpEtiqueta] = useState('');
  const [expEstado, setExpEstado] = useState('todos');
  const [expCondicion, setExpCondicion] = useState('todas');
  const [isLoadingAll, setIsLoadingAll] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setFormat(initialFormat === 'pdf' ? 'pdf' : 'excel');
    setExpSearch(initialFilters?.search || '');
    setExpSede(isAdmin ? (initialFilters?.sede || '') : (currentUserSede || ''));
    setExpArea(initialFilters?.area || '');
    setExpSubarea(initialFilters?.subarea || '');
    setExpEtiqueta(initialFilters?.etiqueta || '');
    setExpEstado(initialFilters?.estado || 'todos');
    setExpCondicion(initialFilters?.condicion || 'todas');
  }, [isOpen, initialFormat, initialFilters, isAdmin, currentUserSede]);

  useEffect(() => {
    if (!isOpen || !hasMoreRemote || typeof onLoadAllBienes !== 'function') return;
    let active = true;
    setIsLoadingAll(true);
    Promise.resolve(onLoadAllBienes())
      .catch(() => {})
      .finally(() => {
        if (active) setIsLoadingAll(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, hasMoreRemote, onLoadAllBienes]);

  const effectiveSede = isAdmin ? expSede : currentUserSede;

  const availableAreas = useMemo(() => {
    return getAreasForAssetSede(effectiveSede, sedesList, areasList);
  }, [effectiveSede, sedesList, areasList]);

  const availableSubareas = useMemo(() => {
    return subareas.filter((sb) => {
      if (effectiveSede && normalizeAssetStr(sb.sede) !== normalizeAssetStr(effectiveSede)) return false;
      if (expArea === '__general__') return normalizeAssetStr(sb.area) === '';
      if (expArea && normalizeAssetStr(sb.area) !== normalizeAssetStr(expArea)) return false;
      return true;
    });
  }, [subareas, effectiveSede, expArea]);

  const activeFiltersCount = [
    Boolean(isAdmin && expSede),
    Boolean(expArea),
    Boolean(expSubarea),
    Boolean(expEtiqueta),
    expEstado !== 'todos',
    expCondicion !== 'todas',
    Boolean(expSearch.trim())
  ].filter(Boolean).length;

  const matchingAssets = useMemo(() => {
    return bienes.filter((b) =>
      matchesAssetFilters(b, {
        sede: effectiveSede,
        area: expArea,
        subarea: expSubarea,
        etiqueta: expEtiqueta,
        estado: expEstado,
        condicion: expCondicion,
        search: expSearch
      })
    );
  }, [bienes, effectiveSede, expArea, expSubarea, expEtiqueta, expEstado, expCondicion, expSearch]);

  const activeUnitsCount = useMemo(() => {
    return matchingAssets.reduce((sum, b) => sum + Number(b.cantidadActiva ?? 0), 0);
  }, [matchingAssets]);

  if (!shouldRender) return null;

  const handleResetFilters = () => {
    setExpSearch('');
    if (isAdmin) setExpSede('');
    setExpArea('');
    setExpSubarea('');
    setExpEtiqueta('');
    setExpEstado('todos');
    setExpCondicion('todas');
  };

  const handleConfirmExport = async () => {
    if (isExporting || isLoadingAll || matchingAssets.length === 0) return;
    setIsExporting(true);
    try {
      let listToExport = matchingAssets;
      if (hasMoreRemote && typeof onLoadAllBienes === 'function') {
        const all = await onLoadAllBienes();
        if (Array.isArray(all)) {
          listToExport = all.filter((b) =>
            matchesAssetFilters(b, {
              sede: effectiveSede,
              area: expArea,
              subarea: expSubarea,
              etiqueta: expEtiqueta,
              estado: expEstado,
              condicion: expCondicion,
              search: expSearch
            })
          );
        }
      }
      if (listToExport.length === 0) return;

      const filtersMeta = {
        sede: effectiveSede,
        area: expArea,
        subarea: expSubarea,
        etiqueta: expEtiqueta,
        estado: expEstado,
        condicion: expCondicion,
        search: expSearch.trim()
      };

      if (format === 'pdf') {
        await exportActivosPdf(listToExport, filtersMeta);
      } else {
        await exportActivosExcel(listToExport, filtersMeta);
      }
      playSuccessSound();
      onClose();
    } catch (err) {
      onError?.(err?.message || `No se pudo generar el reporte ${format.toUpperCase()}.`, format);
    } finally {
      setIsExporting(false);
    }
  };

  return createPortal(
    <div
      className={`fixed inset-0 z-[124] flex items-center justify-center p-3 sm:p-4 bg-slate-950/60 backdrop-blur-xs transition-opacity duration-200 ${
        isClosing ? 'opacity-0' : 'opacity-100'
      }`}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-lg bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[90dvh] transition-[transform,opacity] duration-200 ${
          isClosing ? 'scale-95 opacity-0' : 'scale-100 opacity-100'
        }`}
      >
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-900 dark:bg-slate-800 text-white flex items-center justify-center">
              <Download className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Exportar Reporte de Activos
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Elige el formato y filtra qué bienes incluir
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

        <div className="p-4 sm:p-5 space-y-3.5 overflow-y-auto flex-1 min-h-0">
          {/* Selector de formato */}
          <div className="grid grid-cols-2 gap-2 bg-slate-100 dark:bg-slate-800/70 p-1 rounded-2xl">
            <button
              type="button"
              onClick={() => setFormat('excel')}
              className={`py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                format === 'excel'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Excel (.xlsx)</span>
            </button>
            <button
              type="button"
              onClick={() => setFormat('pdf')}
              className={`py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                format === 'pdf'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>PDF</span>
            </button>
          </div>

          {/* Buscador de texto para filtrar exportación */}
          <div className="pt-1">
            <FloatingInput
              label="Filtrar por texto, código, marca o serie (opcional)"
              suppressAutofillBar
              enterKeyHint="done"
              value={expSearch}
              onChange={(e) => setExpSearch(e.target.value)}
              placeholder="Ej. Punto de Venta, HP, La Fé..."
            />
          </div>

          {/* Sucursal / Sede */}
          {isAdmin ? (
            <div>
              <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                Sucursal / Sede
              </label>
              <select
                value={expSede}
                onChange={(e) => {
                  setExpSede(e.target.value);
                  setExpArea('');
                  setExpSubarea('');
                }}
                className="w-full bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="">Todas las sedes</option>
                {sedesList.map((s) => (
                  <option key={s.id} value={s.nombre}>{s.nombre}</option>
                ))}
              </select>
            </div>
          ) : (
            <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-200">
              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>Sede: <strong>{currentUserSede || 'Sin sede'}</strong></span>
            </div>
          )}

          {/* Área y Sub-área */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                Área
              </label>
              <select
                value={expArea}
                onChange={(e) => {
                  setExpArea(e.target.value);
                  setExpSubarea('');
                }}
                className="w-full bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2.5 text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="">Todas</option>
                <option value="__general__">General / Toda la sede</option>
                {availableAreas.map((aName) => (
                  <option key={aName} value={aName}>{aName}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                Sub-área
              </label>
              <select
                value={expSubarea}
                onChange={(e) => setExpSubarea(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2.5 text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="">Todas</option>
                <option value="__none__">Sin sub-área</option>
                {availableSubareas.map((sb) => (
                  <option key={sb.id} value={sb.nombre}>
                    {expArea ? sb.nombre : `${sb.nombre} (${sb.area || 'General'})`}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Etiqueta y Estado */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                Etiqueta / Categoría
              </label>
              <select
                value={expEtiqueta}
                onChange={(e) => setExpEtiqueta(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2.5 text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="">Todas</option>
                {etiquetas.map((t) => (
                  <option key={t.id} value={t.nombre}>{t.nombre}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                Estado
              </label>
              <select
                value={expEstado}
                onChange={(e) => setExpEstado(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2.5 text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="todos">Todos</option>
                <option value="En buen estado">En buen estado</option>
                <option value="Dado de baja">Con / Dado de baja</option>
                <option value="parciales">Baja parcial</option>
              </select>
            </div>
          </div>

          {/* Situación operativa */}
          <div>
            <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
              Situación operativa
            </label>
            <select
              value={expCondicion}
              onChange={(e) => setExpCondicion(e.target.value)}
              className="w-full bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2.5 text-xs text-slate-800 dark:text-slate-100"
            >
              <option value="todas">Todas</option>
              {CONDICIONES_USO.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>

          {/* Resumen en vivo de registros a exportar */}
          <div className="px-3.5 py-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
            {isLoadingAll ? (
              <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Cargando inventario completo...</span>
              </span>
            ) : matchingAssets.length === 0 ? (
              <span className="text-amber-700 dark:text-amber-400 font-medium">
                Ningún registro coincide con los filtros elegidos.
              </span>
            ) : (
              <span className="text-slate-700 dark:text-slate-200">
                Se exportarán <strong>{matchingAssets.length}</strong>{' '}
                {matchingAssets.length === 1 ? 'registro' : 'registros'} ({activeUnitsCount} unidades activas)
              </span>
            )}
          </div>
        </div>

        <div className="px-4 sm:px-5 py-3 border-t border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={handleResetFilters}
            disabled={activeFiltersCount === 0 || isExporting}
            className="px-3 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Limpiar filtros</span>
          </button>

          <button
            type="button"
            onClick={handleConfirmExport}
            disabled={isExporting || isLoadingAll || matchingAssets.length === 0}
            className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-sm transition-colors"
          >
            {isExporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : format === 'pdf' ? (
              <FileText className="w-3.5 h-3.5" />
            ) : (
              <FileSpreadsheet className="w-3.5 h-3.5" />
            )}
            <span>
              {isExporting
                ? 'Generando...'
                : format === 'pdf'
                ? 'Exportar PDF'
                : 'Exportar Excel'}
            </span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
