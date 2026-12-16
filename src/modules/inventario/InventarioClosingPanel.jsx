/**
 * Vista de consolidación global y cierre definitivo del anfitrión.
 * Suma todos los conteos por EAN a nivel global, permite ajustes manuales de última ronda,
 * publica `cierre/meta` y `cierre/inconsistencias_*`, limpia `paquete/chunk_*` y exporta Excel/PDF.
 */

import React, { useState, useEffect, useMemo } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Loader2,
  Search,
  Edit3,
  X
} from 'lucide-react';
import { inventarioService } from './inventarioService';
import {
  consolidateInventory,
  computeTimingMetrics,
  formatDurationMs,
  formatAvgSeconds
} from './inventarioConsolidation';
import { exportInventarioExcel, exportInventarioPdf } from './inventarioExportUtils';
import { buildScopeLettersMap, formatExistencia } from './posExcelParser';
import { FloatingInput, ModalDialog, playSuccessSound, transitionView } from '../../shared';

export function InventarioClosingPanel({
  sessionDoc,
  hydratedCatalog,
  currentUser,
  closedModeOnly = false,
  onBackToLobby,
  onExitToHistory,
  onClosedDone
}) {
  const codigoSesion = sessionDoc?.codigoSesion || '';

  const [isLoading, setIsLoading] = useState(true);
  const [blockCountsList, setBlockCountsList] = useState([]);
  const [manualAdjustments, setManualAdjustments] = useState({});
  const [closedReport, setClosedReport] = useState(null);

  const [tab, setTab] = useState('inconsistencias'); // 'inconsistencias' | 'no_escaneados' | 'negativos' | 'departamentos'
  const [search, setSearch] = useState('');
  const [isClosing, setIsClosing] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  const [editingItem, setEditingItem] = useState(null);
  const [editQtyInput, setEditQtyInput] = useState('');

  const [dialog, setDialog] = useState({
    isOpen: false,
    type: 'alert',
    title: '',
    message: '',
    variant: 'primary',
    confirmText: 'Aceptar',
    onConfirm: () => {}
  });
  const closeDialog = () => setDialog(prev => ({ ...prev, isOpen: false }));

  useEffect(() => {
    let active = true;
    const loadData = async () => {
      setIsLoading(true);
      try {
        if (closedModeOnly || sessionDoc?.estado === 'cerrada') {
          const rep = await inventarioService.loadClosedReport(codigoSesion);
          if (active && rep) {
            setClosedReport(rep);
            setIsLoading(false);
            return;
          }
        }
        const counts = await inventarioService.fetchAllBlockCountsForConsolidation(
          codigoSesion,
          sessionDoc?.bloques || {}
        );
        if (active) setBlockCountsList(counts);
      } catch (err) {
        if (active) {
          setDialog({
            isOpen: true,
            type: 'alert',
            variant: 'danger',
            title: 'Error cargando consolidación',
            message: err?.message || 'No se pudieron descargar los conteos de los bloques.',
            confirmText: 'Entendido',
            onConfirm: closeDialog
          });
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };
    loadData();
    return () => { active = false; };
  }, [codigoSesion, closedModeOnly, sessionDoc?.estado, sessionDoc?.bloques]);

  const liveConsolidation = useMemo(() => {
    if (closedReport) return null;
    if (!hydratedCatalog) return null;
    return consolidateInventory({
      hydratedCatalog,
      blockCountsList,
      manualAdjustments
    });
  }, [closedReport, hydratedCatalog, blockCountsList, manualAdjustments]);

  const activeData = closedReport
    ? {
        meta: closedReport.meta,
        kpis: closedReport.meta.kpis,
        resumenDepartamentos: closedReport.meta.resumenDepartamentos,
        inconsistencias: closedReport.inconsistencias
      }
    : { meta: null, ...(liveConsolidation || { kpis: {}, resumenDepartamentos: [], inconsistencias: [] }) };

  const isClosed = Boolean(closedReport || sessionDoc?.estado === 'cerrada');

  const timingData = useMemo(() => {
    if (activeData.meta?.tiempos && Array.isArray(activeData.meta?.resumenBloques)) {
      return {
        tiempos: activeData.meta.tiempos,
        resumenBloques: activeData.meta.resumenBloques
      };
    }
    return computeTimingMetrics({
      sessionDoc,
      consolidation: { kpis: activeData.kpis },
      closedAtIso: activeData.meta?.cerradoEn || sessionDoc?.cerradoEn || ''
    });
  }, [activeData.meta, activeData.kpis, sessionDoc]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    const source = (activeData.inconsistencias || []).filter((it) => {
      if (tab === 'inconsistencias') return it.tipo !== 'no_escaneado' && it.tipo !== 'negativo_pos';
      if (tab === 'no_escaneados') return it.tipo === 'no_escaneado';
      if (tab === 'negativos') return it.tipo === 'negativo_pos' || it.tipo === 'sobrante_cero';
      return true;
    });

    if (!q) return source;
    return source.filter(
      it => it.ean.toLowerCase().includes(q) ||
        String(it.descripcion || '').toLowerCase().includes(q) ||
        String(it.departamento || '').toLowerCase().includes(q)
    );
  }, [activeData.inconsistencias, tab, search]);

  const handleSaveManualAdjust = () => {
    if (!editingItem) return;
    const val = parseFloat(String(editQtyInput).replace(',', '.'));
    if (Number.isNaN(val) || val < 0) return;
    setManualAdjustments(prev => ({ ...prev, [editingItem.ean]: val }));
    setEditingItem(null);
  };

  const handleFinalizeSession = async () => {
    if (!liveConsolidation || isClosing) return;
    setIsClosing(true);
    try {
      const closed = await inventarioService.closeInventorySession({
        codigoSesion,
        currentUser,
        sessionDoc,
        consolidation: liveConsolidation,
        manualAdjustmentsCount: Object.keys(manualAdjustments).length
      });
      setClosedReport(closed);
      playSuccessSound();
      if (typeof onClosedDone === 'function') onClosedDone();
    } catch (err) {
      setDialog({
        isOpen: true,
        type: 'alert',
        variant: 'danger',
        title: 'Error al cerrar inventario',
        message: err?.message || 'No se pudo publicar el cierre final.',
        confirmText: 'Entendido',
        onConfirm: closeDialog
      });
    } finally {
      setIsClosing(false);
    }
  };

  const handleExport = async (type) => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      const payload = {
        sessionDoc,
        meta: activeData.meta || {
          codigoSesion,
          sucursal: sessionDoc?.sucursal,
          cerradoEn: new Date().toISOString(),
          cerradoPor: currentUser?.nombre || currentUser?.username,
          kpis: activeData.kpis,
          tiempos: timingData.tiempos,
          resumenBloques: timingData.resumenBloques,
          resumenDepartamentos: activeData.resumenDepartamentos
        },
        inconsistencias: activeData.inconsistencias
      };
      if (type === 'excel') await exportInventarioExcel(payload);
      else await exportInventarioPdf(payload);
      playSuccessSound();
    } catch (err) {
      setDialog({
        isOpen: true,
        type: 'alert',
        variant: 'danger',
        title: 'Error al exportar',
        message: err?.message || 'No fue posible generar el archivo.',
        confirmText: 'Entendido',
        onConfirm: closeDialog
      });
    } finally {
      setIsExporting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-10 text-center space-y-2 border border-slate-200/80 dark:border-slate-800">
        <Loader2 className="w-6 h-6 animate-spin text-blue-600 mx-auto" />
        <p className="text-xs font-semibold text-slate-500">
          Consolidando conteos globales por EAN...
        </p>
      </div>
    );
  }

  const k = activeData.kpis || {};

  return (
    <div className="space-y-4">
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-200/80 dark:border-slate-800 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            {isClosed ? (
              <button
                type="button"
                onClick={onExitToHistory || onBackToLobby}
                className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 dark:text-blue-400 mb-1 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Salir al historial</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onBackToLobby}
                className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 dark:text-blue-400 mb-1 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Volver a bloques</span>
              </button>
            )}
            <h2 className="text-lg font-extrabold text-slate-900 dark:text-white tracking-tight">
              {isClosed ? `Cierre Definitivo • ${codigoSesion}` : `Consolidación Global • ${codigoSesion}`}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {sessionDoc?.sucursal} • Suma global de todos los bloques y escaneos fuera de bloque antes de comparar.
            </p>
            {(() => {
              const inc = activeData?.departamentosIncluidos || sessionDoc?.departamentosIncluidos || [];
              const exc = activeData?.departamentosExcluidos || sessionDoc?.departamentosExcluidos || [];
              const tot = activeData?.departamentosTotalPos || sessionDoc?.departamentosTotalPos || inc.length;
              const lettersMap = activeData?.alcanceLetras || sessionDoc?.alcanceLetras || buildScopeLettersMap(sessionDoc?.bloques);
              const hasLetters = Object.keys(lettersMap).length > 0;
              if ((!Array.isArray(exc) || exc.length === 0) && !hasLetters) return null;
              const formattedInc = inc.map(d => (lettersMap[d] ? `${d} (${lettersMap[d]})` : d));
              return (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  Alcance: <strong>{inc.length}</strong> de {tot} departamentos incluidos ({formattedInc.join(', ')})
                </p>
              );
            })()}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isExporting}
              onClick={() => handleExport('pdf')}
              className="px-3.5 py-2 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Exportar PDF</span>
            </button>
            <button
              type="button"
              disabled={isExporting}
              onClick={() => handleExport('excel')}
              className="px-3.5 py-2 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Exportar Excel</span>
            </button>
            {!isClosed && (
              <button
                type="button"
                disabled={isClosing}
                onClick={() => {
                  setDialog({
                    isOpen: true,
                    type: 'confirm',
                    variant: 'danger',
                    title: 'Confirmar cierre definitivo',
                    message: 'Al cerrar la jornada se publicará el resultado final, la sesión cambiará a cerrada y se borrarán los chunks temporales del catálogo en Firestore. ¿Deseas continuar?',
                    confirmText: 'Sí, cerrar jornada',
                    onConfirm: () => {
                      closeDialog();
                      handleFinalizeSession();
                    }
                  });
                }}
                className="px-4 py-2 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
              >
                {isClosing ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                <span>Confirmar Cierre Final</span>
              </button>
            )}
          </div>
        </div>

        {/* KPIs sobrios */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50">
            <span className="text-[11px] text-slate-400 font-semibold uppercase block">Exactos</span>
            <span className="text-lg font-extrabold font-mono text-emerald-600">{k.exactos ?? 0}</span>
          </div>
          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50">
            <span className="text-[11px] text-slate-400 font-semibold uppercase block">Faltantes</span>
            <span className="text-lg font-extrabold font-mono text-red-600">{k.faltantesCount ?? 0}</span>
          </div>
          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50">
            <span className="text-[11px] text-slate-400 font-semibold uppercase block">Sobrantes</span>
            <span className="text-lg font-extrabold font-mono text-amber-600">{(k.sobrantesCount ?? 0) + (k.sobrantesCeroCount ?? 0)}</span>
          </div>
          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50">
            <span className="text-[11px] text-slate-400 font-semibold uppercase block">No escaneados</span>
            <span className="text-lg font-extrabold font-mono text-slate-700 dark:text-slate-200">{k.noEscaneadosCount ?? 0}</span>
          </div>
          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 col-span-2 sm:col-span-1">
            <span className="text-[11px] text-slate-400 font-semibold uppercase block">Dif. Neta</span>
            <span className="text-lg font-extrabold font-mono text-slate-900 dark:text-white">{formatExistencia(k.diferenciaNeta ?? 0)}</span>
          </div>
        </div>

        {/* Métricas de tiempo del conteo */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="p-2.5 rounded-2xl bg-slate-50/70 dark:bg-slate-800/35">
            <span className="text-[10px] text-slate-400 font-semibold uppercase block">Inicio (1er escaneo)</span>
            <span className="text-xs font-bold font-mono text-slate-800 dark:text-slate-100">
              {timingData.tiempos.primerEscaneoEn
                ? new Date(timingData.tiempos.primerEscaneoEn).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })
                : '-'}
            </span>
          </div>
          <div className="p-2.5 rounded-2xl bg-slate-50/70 dark:bg-slate-800/35">
            <span className="text-[10px] text-slate-400 font-semibold uppercase block">Duración total</span>
            <span className="text-xs font-extrabold font-mono text-slate-900 dark:text-white">
              {formatDurationMs(timingData.tiempos.duracionSesionMs)}
            </span>
          </div>
          <div className="p-2.5 rounded-2xl bg-slate-50/70 dark:bg-slate-800/35">
            <span className="text-[10px] text-slate-400 font-semibold uppercase block">Tiempo bloques</span>
            <span className="text-xs font-extrabold font-mono text-slate-900 dark:text-white">
              {formatDurationMs(timingData.tiempos.tiempoAcumuladoMs)}
            </span>
          </div>
          <div className="p-2.5 rounded-2xl bg-slate-50/70 dark:bg-slate-800/35">
            <span className="text-[10px] text-slate-400 font-semibold uppercase block">Promedio / producto</span>
            <span className="text-xs font-extrabold font-mono text-blue-600 dark:text-blue-400">
              {formatAvgSeconds(timingData.tiempos.promedioSegPorProducto)}
            </span>
          </div>
        </div>
      </div>

      {/* Pestañas + buscador */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="bg-slate-200/80 dark:!bg-slate-950/80 p-1 rounded-full flex items-center flex-nowrap overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-w-full text-xs font-medium border border-transparent dark:border-slate-700/80 shadow-xs self-start sm:self-auto">
          {[
            { id: 'inconsistencias', label: `Diferencias (${(k.faltantesCount ?? 0) + (k.sobrantesCount ?? 0)})` },
            { id: 'no_escaneados', label: `No escaneados (${k.noEscaneadosCount ?? 0})` },
            { id: 'negativos', label: `Exist ≤ 0 (${(k.sobrantesCeroCount ?? 0) + (k.negativosPosCount ?? 0)})` },
            { id: 'departamentos', label: 'Por departamento' },
            { id: 'bloques', label: 'Tiempos por bloque' }
          ].map((t, idx, arr) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                if (t.id === tab) return;
                const prevIdx = arr.findIndex(item => item.id === tab);
                transitionView(() => setTab(t.id), { direction: idx >= prevIdx ? 'forward' : 'back' });
              }}
              className={`px-3 py-1.5 rounded-full cursor-pointer transition-all whitespace-nowrap shrink-0 ${
                tab === t.id
                  ? 'bg-white text-slate-900 shadow-sm font-semibold dark:!bg-slate-800 dark:text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab !== 'departamentos' && tab !== 'bloques' && (
          <FloatingInput
            label="Buscar EAN o descripción"
            placeholder="Escribe código o producto..."
            icon={Search}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            containerClassName="sm:w-72 shrink-0"
            endAdornment={search ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Limpiar búsqueda"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : null}
          />
        )}
      </div>

      {tab === 'bloques' ? (
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-4 border border-slate-200/80 dark:border-slate-800 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="text-[11px] text-slate-400 uppercase border-b border-slate-100 dark:border-slate-800">
              <tr>
                <th className="py-2 pr-3">Bloque</th>
                <th className="py-2 px-2">Responsable</th>
                <th className="py-2 px-2">Inicio</th>
                <th className="py-2 px-2">Fin</th>
                <th className="py-2 px-2 text-right">Duración</th>
                <th className="py-2 px-2 text-right">Escaneados</th>
                <th className="py-2 pl-2 text-right">Prom. / Prod.</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(timingData.resumenBloques || []).map(b => (
                <tr key={b.id}>
                  <td className="py-2 pr-3 font-semibold text-slate-900 dark:text-white">{b.label}</td>
                  <td className="py-2 px-2 text-slate-600 dark:text-slate-300">{b.responsable}</td>
                  <td className="py-2 px-2 font-mono text-[11px] text-slate-500">
                    {b.primerEscaneoEn ? new Date(b.primerEscaneoEn).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : '-'}
                  </td>
                  <td className="py-2 px-2 font-mono text-[11px] text-slate-500">
                    {b.finEn ? new Date(b.finEn).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : '-'}
                  </td>
                  <td className="py-2 px-2 text-right font-mono font-semibold text-slate-800 dark:text-slate-100">
                    {formatDurationMs(b.duracionMs)}
                  </td>
                  <td className="py-2 px-2 text-right font-mono">{b.escaneados}</td>
                  <td className="py-2 pl-2 text-right font-mono font-bold text-blue-600 dark:text-blue-400">
                    {formatAvgSeconds(b.promedioSegPorProducto)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : tab === 'departamentos' ? (
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-4 border border-slate-200/80 dark:border-slate-800 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="text-[11px] text-slate-400 uppercase border-b border-slate-100 dark:border-slate-800">
              <tr>
                <th className="py-2 pr-3">Departamento</th>
                <th className="py-2 px-2 text-right">Esperados</th>
                <th className="py-2 px-2 text-right">Exactos</th>
                <th className="py-2 px-2 text-right">Falt.</th>
                <th className="py-2 px-2 text-right">Sobr.</th>
                <th className="py-2 px-2 text-right">No esc.</th>
                <th className="py-2 pl-2 text-right">Dif. Unid.</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(activeData.resumenDepartamentos || []).map(d => (
                <tr key={d.departamento}>
                  <td className="py-2 pr-3 font-semibold text-slate-900 dark:text-white">{d.departamento}</td>
                  <td className="py-2 px-2 text-right font-mono">{d.clavesEsperadas}</td>
                  <td className="py-2 px-2 text-right font-mono text-emerald-600">{d.exactas}</td>
                  <td className="py-2 px-2 text-right font-mono text-red-600">{d.faltantes}</td>
                  <td className="py-2 px-2 text-right font-mono text-amber-600">{d.sobrantes + d.sobrantesCero}</td>
                  <td className="py-2 px-2 text-right font-mono">{d.noEscaneadas}</td>
                  <td className="py-2 pl-2 text-right font-mono font-bold">{formatExistencia(d.diferenciaUnidades)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-4 border border-slate-200/80 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {filteredItems.length === 0 ? (
            <p className="text-xs text-slate-400 py-6 text-center">Sin registros en esta vista.</p>
          ) : (
            filteredItems.slice(0, 300).map((it) => (
              <div key={it.ean} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white truncate">{it.descripcion}</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="font-mono">{it.ean}</span> • {it.departamento}
                    {it.ajusteManual && ' • Ajustado por anfitrión'}
                    {(it.etiquetas || []).length > 0 && ` • [${it.etiquetas.join(', ')}]`}
                  </p>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <div className="text-right font-mono">
                    <span className="text-xs font-bold text-slate-900 dark:text-white block">
                      {formatExistencia(it.contadoGlobal)} / {formatExistencia(it.existenciaPos)}
                    </span>
                    <span className={`text-[11px] font-semibold ${
                      it.diferencia < 0 ? 'text-red-600' : 'text-amber-600'
                    }`}>
                      {it.diferencia > 0 ? `+${formatExistencia(it.diferencia)}` : formatExistencia(it.diferencia)}
                    </span>
                  </div>

                  {!isClosed && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingItem(it);
                        setEditQtyInput(String(it.contadoGlobal));
                      }}
                      className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                      title="Reconteo / ajuste manual final"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
          {filteredItems.length > 300 && (
            <p className="text-[11px] text-slate-400 pt-3 text-center">
              Mostrando los primeros 300 resultados. Exporta a Excel para ver el listado completo de {filteredItems.length} registros.
            </p>
          )}
        </div>
      )}

      {/* Modal rápido de ajuste manual de última ronda */}
      {editingItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 w-full max-w-sm rounded-3xl p-5 border border-slate-200 dark:border-slate-800 space-y-3 shadow-2xl">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Ajuste manual de última ronda
            </h3>
            <p className="text-xs text-slate-500">
              {editingItem.descripcion} (<span className="font-mono">{editingItem.ean}</span>) • POS: {formatExistencia(editingItem.existenciaPos)}
            </p>
            <FloatingInput
              label="Cantidad contada final"
              type="number"
              step="any"
              min="0"
              autoFocus
              value={editQtyInput}
              onChange={(e) => setEditQtyInput(e.target.value)}
              className="text-sm font-mono font-bold"
            />
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="flex-1 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSaveManualAdjust}
                className="flex-1 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold cursor-pointer"
              >
                Aplicar ajuste
              </button>
            </div>
          </div>
        </div>
      )}

      <ModalDialog
        isOpen={dialog.isOpen}
        type={dialog.type}
        title={dialog.title}
        message={dialog.message}
        variant={dialog.variant}
        confirmText={dialog.confirmText}
        onConfirm={dialog.onConfirm}
        onCancel={closeDialog}
      />
    </div>
  );
}
