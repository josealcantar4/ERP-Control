/**
 * Panel inicial de Inventario Físico: permite unirse a una sesión por código
 * o crear una sesión nueva cargando el Excel limpio del POS (Pharmacy Lite).
 */

import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  FileSpreadsheet,
  FileText,
  Upload,
  LogIn,
  AlertTriangle,
  CheckCircle2,
  Check,
  Minus,
  Loader2,
  EyeOff,
  Eye,
  Lock,
  History,
  RefreshCw
} from 'lucide-react';
import { FloatingInput, transitionView, playSuccessSound } from '../../shared';
import { catalogService } from '../catalogo/catalogService';
import {
  parsePosInventoryExcel,
  DEFAULT_ALPHA_RANGES,
  parseAlphaRangesInput,
  countDeptActivosForConfig,
  formatExistencia
} from './posExcelParser';
import { inventarioService, COUNT_MODE_LABELS, resolveCountMode } from './inventarioService';
import { exportInventarioExcel, exportInventarioPdf } from './inventarioExportUtils';

function TodoCircleCheck({ checked, indeterminate = false, onChange, ariaLabel }) {
  return (
    <span className="relative inline-flex items-center justify-center shrink-0">
      <input
        type="checkbox"
        checked={checked}
        onChange={onChange}
        aria-label={ariaLabel}
        className="sr-only peer"
      />
      <span
        aria-hidden="true"
        className={`w-5 h-5 rounded-full border-2 flex items-center justify-center transition-all peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500/40 ${
          checked
            ? 'bg-blue-600 border-blue-600 text-white shadow-xs'
            : indeterminate
              ? 'bg-blue-600/15 dark:bg-blue-500/20 border-blue-600 dark:border-blue-400 text-blue-600 dark:text-blue-400'
              : 'border-slate-300 dark:border-slate-600 bg-transparent group-hover:border-blue-500 dark:group-hover:border-blue-400'
        }`}
      >
        {checked && <Check className="w-3 h-3 stroke-[3]" />}
        {!checked && indeterminate && <Minus className="w-3 h-3 stroke-[3]" />}
      </span>
    </span>
  );
}

function formatHistoryDate(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return '-';
  }
}

export function InventarioSetupPanel({
  currentUser,
  sedesList = [],
  initialMode = 'unirse',
  onSessionReady,
  onOpenHistorySession,
  onError
}) {
  const [setupMode, setSetupMode] = useState(initialMode || 'unirse'); // 'unirse' | 'crear' | 'historial'

  // Unirse
  const [joinCode, setJoinCode] = useState('INV-');
  const [isJoining, setIsJoining] = useState(false);
  const [joinProgress, setJoinProgress] = useState(null);

  // Historial de inventarios cerrados del organizador
  const [historyItems, setHistoryItems] = useState(() => inventarioService.getLocalHostHistory(currentUser));
  const [historySearch, setHistorySearch] = useState('');
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [historyLoadedRemote, setHistoryLoadedRemote] = useState(false);
  const [busyHistoryKey, setBusyHistoryKey] = useState('');

  const hasJoinCodeSuffix = joinCode.replace(/^INV-/, '').trim().length > 0;

  const handleJoinCodeChange = (rawVal) => {
    const upper = String(rawVal || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
    if (!upper || upper === 'I' || upper === 'IN' || upper === 'INV') {
      setJoinCode('INV-');
      return;
    }
    const suffix = upper.replace(/INV-?/g, '').replace(/-/g, '');
    setJoinCode(`INV-${suffix}`);
  };

  // Crear
  const [sucursal, setSucursal] = useState(currentUser?.sede || '');
  const [modoConteo, setModoConteo] = useState('ciego'); // 'ciego' | 'totalmente_ciego' | 'abierto'
  const [selectedFileName, setSelectedFileName] = useState('');
  const [isParsing, setIsParsing] = useState(false);
  const [parsedResult, setParsedResult] = useState(null);
  const [selectedDepts, setSelectedDepts] = useState({});
  const [deptSplitConfig, setDeptSplitConfig] = useState({});
  const [deptRangeInputs, setDeptRangeInputs] = useState({});
  const [isPublishing, setIsPublishing] = useState(false);
  const [publishProgress, setPublishProgress] = useState(null);
  const [showAlertsDetail, setShowAlertsDetail] = useState(false);

  const fileInputRef = useRef(null);

  const loadHostHistory = useCallback(async () => {
    setIsLoadingHistory(true);
    try {
      const list = await inventarioService.fetchHostClosedSessions(currentUser);
      setHistoryItems(list);
      setHistoryLoadedRemote(true);
    } catch (err) {
      onError?.(err?.message || 'No se pudo cargar el historial de inventarios.');
    } finally {
      setIsLoadingHistory(false);
    }
  }, [currentUser, onError]);

  useEffect(() => {
    if (setupMode !== 'historial' || historyLoadedRemote) return;
    let cancelled = false;
    Promise.resolve().then(async () => {
      if (cancelled) return;
      await loadHostHistory();
    });
    return () => {
      cancelled = true;
    };
  }, [setupMode, historyLoadedRemote, loadHostHistory]);

  const filteredHistoryItems = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return historyItems;
    return historyItems.filter(it =>
      String(it.codigoSesion || '').toLowerCase().includes(q) ||
      String(it.sucursal || '').toLowerCase().includes(q) ||
      String(it.cerradoPor || '').toLowerCase().includes(q) ||
      (it.departamentosIncluidos || []).some(d => String(d).toLowerCase().includes(q))
    );
  }, [historyItems, historySearch]);

  const handleQuickExportHistory = async (item, format) => {
    if (!item?.codigoSesion || busyHistoryKey) return;
    const opKey = `${item.codigoSesion}::${format}`;
    setBusyHistoryKey(opKey);
    try {
      const rep = await inventarioService.loadClosedReport(item.codigoSesion);
      if (!rep) {
        onError?.(`No se encontró el reporte cerrado para ${item.codigoSesion}.`);
        return;
      }
      const payload = {
        sessionDoc: item,
        meta: rep.meta,
        inconsistencias: rep.inconsistencias
      };
      if (format === 'excel') await exportInventarioExcel(payload);
      else await exportInventarioPdf(payload);
      playSuccessSound();
    } catch (err) {
      onError?.(err?.message || 'No se pudo descargar el reporte.');
    } finally {
      setBusyHistoryKey('');
    }
  };

  const handleOpenHistoryItem = async (item) => {
    if (!item?.codigoSesion || busyHistoryKey || typeof onOpenHistorySession !== 'function') return;
    setBusyHistoryKey(`${item.codigoSesion}::open`);
    try {
      await onOpenHistorySession(item);
    } finally {
      setBusyHistoryKey('');
    }
  };

  const handleSwitchMode = (mode) => {
    if (mode === setupMode) return;
    const order = { unirse: 0, crear: 1, historial: 2 };
    transitionView(() => setSetupMode(mode), {
      direction: (order[mode] ?? 0) >= (order[setupMode] ?? 0) ? 'forward' : 'back'
    });
  };

  const handleJoinSubmit = async (e) => {
    e.preventDefault();
    if (!hasJoinCodeSuffix || isJoining) return;
    setIsJoining(true);
    setJoinProgress({ step: 'Conectando...', percent: 10 });
    try {
      const res = await inventarioService.joinSession(joinCode, setJoinProgress);
      onSessionReady(res);
    } catch (err) {
      onError(err?.message || 'No fue posible unirse a la sesión.');
    } finally {
      setIsJoining(false);
      setJoinProgress(null);
    }
  };

  const handlePosFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFileName(file.name);
    setIsParsing(true);
    setParsedResult(null);
    try {
      const [buffer, deptIndex] = await Promise.all([
        file.arrayBuffer(),
        catalogService.getBaseDepartmentIndex()
      ]);
      const parsed = parsePosInventoryExcel(buffer, deptIndex);
      setParsedResult(parsed);

      const initialConfig = {};
      const initialInputs = {};
      const initialSelected = {};
      for (const d of parsed.departamentos) {
        const shouldSplit = d.activos >= 1200;
        initialSelected[d.departamento] = true;
        initialConfig[d.departamento] = {
          mode: shouldSplit ? 'alpha' : 'single',
          ranges: DEFAULT_ALPHA_RANGES
        };
        initialInputs[d.departamento] = 'A-F, G-M, N-Z';
      }
      setSelectedDepts(initialSelected);
      setDeptSplitConfig(initialConfig);
      setDeptRangeInputs(initialInputs);
    } catch (err) {
      onError(err?.message || 'No se pudo procesar el archivo Excel del POS.');
      setSelectedFileName('');
    } finally {
      setIsParsing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const toggleDeptIncluded = (deptName) => {
    setSelectedDepts(prev => ({
      ...prev,
      [deptName]: prev[deptName] === false
    }));
  };

  const handleSelectAllDepts = (includeAll) => {
    if (!parsedResult?.departamentos) return;
    const next = {};
    for (const d of parsedResult.departamentos) {
      next[d.departamento] = includeAll;
    }
    setSelectedDepts(next);
  };

  const toggleDeptMode = (deptName) => {
    setDeptSplitConfig(prev => {
      const current = prev[deptName] || { mode: 'single', ranges: DEFAULT_ALPHA_RANGES };
      const nextMode = current.mode === 'single' ? 'alpha' : 'single';
      return {
        ...prev,
        [deptName]: {
          ...current,
          mode: nextMode,
          ranges: current.ranges || DEFAULT_ALPHA_RANGES
        }
      };
    });
  };

  const handleRangeTextChange = (deptName, text) => {
    setDeptRangeInputs(prev => ({ ...prev, [deptName]: text }));
    const parsedRanges = parseAlphaRangesInput(text);
    setDeptSplitConfig(prev => ({
      ...prev,
      [deptName]: {
        ...(prev[deptName] || { mode: 'alpha' }),
        mode: 'alpha',
        ranges: parsedRanges
      }
    }));
  };

  const handlePublishSession = async () => {
    if (!parsedResult || isPublishing) return;
    if (!sucursal.trim()) {
      onError('Selecciona la sucursal antes de publicar la sesión.');
      return;
    }

    const includedDeptsList = parsedResult.departamentos
      .map(d => d.departamento)
      .filter(name => selectedDepts[name] !== false);

    if (includedDeptsList.length === 0) {
      onError('Selecciona al menos un departamento para iniciar el inventario.');
      return;
    }

    for (const deptName of includedDeptsList) {
      const cfg = deptSplitConfig[deptName];
      if (cfg?.mode === 'alpha' && (!Array.isArray(cfg.ranges) || cfg.ranges.length === 0)) {
        onError(`Ingresa al menos una letra o rango válido para "${deptName}" (ej. I, A, B o A-F, G-M).`);
        return;
      }
    }

    setIsPublishing(true);
    setPublishProgress({ step: 'Iniciando publicación...', percent: 5 });
    try {
      const res = await inventarioService.createSession({
        currentUser,
        sucursal,
        modoConteo,
        modoConteoCiego: modoConteo !== 'abierto',
        parsedResult,
        deptSplitConfig,
        selectedDepts: includedDeptsList,
        onProgress: setPublishProgress
      });
      onSessionReady({
        ...res,
        loadedFromCache: true,
        closedOnly: false
      });
    } catch (err) {
      onError(err?.message || 'Error al publicar el paquete de inventario.');
    } finally {
      setIsPublishing(false);
      setPublishProgress(null);
    }
  };

  const sedeOptions = Array.from(
    new Set([
      ...(sedesList || []).map(s => s.nombre).filter(Boolean),
      currentUser?.sede
    ].filter(Boolean))
  );

  const hasAlerts = parsedResult && (
    parsedResult.alerts.scientificCodes.length > 0 ||
    parsedResult.alerts.missingEanRows.length > 0 ||
    parsedResult.alerts.duplicateEans.length > 0 ||
    parsedResult.alerts.negativeStockCount > 0
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Inventario de Productos
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Organiza el conteo por áreas, escanea productos con la cámara y revisa diferencias al instante.
          </p>
        </div>

        <div className="bg-slate-200/80 dark:!bg-slate-950/80 p-1 rounded-full flex items-center flex-nowrap text-xs font-medium border border-transparent dark:border-slate-700/80 shadow-xs self-start sm:self-auto overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-w-full">
          <button
            type="button"
            onClick={() => handleSwitchMode('unirse')}
            className={`px-3.5 py-1.5 rounded-full cursor-pointer transition-all whitespace-nowrap ${
              setupMode === 'unirse'
                ? 'bg-white text-slate-900 shadow-sm font-semibold dark:!bg-slate-800 dark:text-white'
                : 'text-slate-500 dark:text-slate-300 hover:text-slate-800 dark:hover:text-white'
            }`}
          >
            Unirse a sesión
          </button>
          <button
            type="button"
            onClick={() => handleSwitchMode('crear')}
            className={`px-3.5 py-1.5 rounded-full cursor-pointer transition-all whitespace-nowrap ${
              setupMode === 'crear'
                ? 'bg-white text-slate-900 shadow-sm font-semibold dark:!bg-slate-800 dark:text-white'
                : 'text-slate-500 dark:text-slate-300 hover:text-slate-800 dark:hover:text-white'
            }`}
          >
            Crear grupo
          </button>
          <button
            type="button"
            onClick={() => handleSwitchMode('historial')}
            className={`px-3.5 py-1.5 rounded-full cursor-pointer transition-all whitespace-nowrap inline-flex items-center gap-1.5 ${
              setupMode === 'historial'
                ? 'bg-white text-slate-900 shadow-sm font-semibold dark:!bg-slate-800 dark:text-white'
                : 'text-slate-500 dark:text-slate-300 hover:text-slate-800 dark:hover:text-white'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Historial</span>
          </button>
        </div>
      </div>

      {setupMode === 'historial' ? (
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 sm:p-6 border border-slate-200/80 dark:border-slate-800 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Historial de inventarios cerrados
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Sesiones que organizaste y finalizaste; abre cualquiera para ver el detalle o descargar PDF y Excel.
              </p>
            </div>
            <button
              type="button"
              onClick={loadHostHistory}
              disabled={isLoadingHistory}
              className="px-3.5 py-1.5 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 self-start sm:self-auto cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingHistory ? 'animate-spin' : ''}`} />
              <span>Actualizar</span>
            </button>
          </div>

          {historyItems.length > 3 && (
            <FloatingInput
              label="Buscar por folio, sucursal o departamento"
              placeholder="Ej. INV-5875 o MEDICAMENTO..."
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
            />
          )}

          {isLoadingHistory && historyItems.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
              <span>Cargando historial de inventarios...</span>
            </div>
          ) : filteredHistoryItems.length === 0 ? (
            <div className="py-10 text-center space-y-1">
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                {historySearch.trim()
                  ? 'Sin inventarios que coincidan con tu búsqueda.'
                  : 'Aún no tienes inventarios cerrados en tu historial.'}
              </p>
              <p className="text-[11px] text-slate-400">
                Cuando finalices un inventario organizado por ti, aparecerá aquí para descargar sus reportes en cualquier momento.
              </p>
            </div>
          ) : (
            <div>
              <div className="mx-4 sm:mx-8 h-px bg-slate-200/80 dark:bg-slate-700/80" />
              {filteredHistoryItems.map((item) => {
                const inc = item.departamentosIncluidos || [];
                const exc = item.departamentosExcluidos || [];
                const lettersMap = item.alcanceLetras || {};
                const formattedScope = inc.map(d => (lettersMap[d] ? `${d} (${lettersMap[d]})` : d));
                const scopePreview = exc.length > 0 || Object.keys(lettersMap).length > 0
                  ? `${inc.length} de ${item.departamentosTotalPos || inc.length} deptos (${formattedScope.slice(0, 3).join(', ')}${formattedScope.length > 3 ? ` +${formattedScope.length - 3}` : ''})`
                  : `Todos los deptos (${inc.length})`;

                const isBusyPdf = busyHistoryKey === `${item.codigoSesion}::pdf`;
                const isBusyExcel = busyHistoryKey === `${item.codigoSesion}::excel`;
                const isBusyOpen = busyHistoryKey === `${item.codigoSesion}::open`;

                return (
                  <React.Fragment key={item.codigoSesion}>
                    <div className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-extrabold font-mono text-slate-900 dark:text-white">
                            {item.codigoSesion}
                          </span>
                          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                            • {item.sucursal || 'Sucursal'}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            • {formatHistoryDate(item.cerradoEn || item.creadoEn)}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {Number(item.totalCatalogo || 0).toLocaleString()} productos • {scopePreview}
                        </p>
                        <p className="text-[11px] text-slate-400">
                          Cerrado por: {item.cerradoPor || item.creadoPor || '-'} • {COUNT_MODE_LABELS[resolveCountMode(item)]}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={Boolean(busyHistoryKey)}
                          onClick={() => handleQuickExportHistory(item, 'pdf')}
                          className="px-3 py-1.5 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                        >
                          {isBusyPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
                          <span>PDF</span>
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(busyHistoryKey)}
                          onClick={() => handleQuickExportHistory(item, 'excel')}
                          className="px-3 py-1.5 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                        >
                          {isBusyExcel ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
                          <span>Excel</span>
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(busyHistoryKey)}
                          onClick={() => handleOpenHistoryItem(item)}
                          className="px-3.5 py-1.5 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                        >
                          {isBusyOpen && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          <span>Ver reporte</span>
                        </button>
                      </div>
                    </div>
                    <div className="mx-4 sm:mx-8 h-px bg-slate-200/80 dark:bg-slate-700/80" />
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </div>
      ) : setupMode === 'unirse' ? (
        <form
          onSubmit={handleJoinSubmit}
          className="bg-white dark:bg-slate-900 rounded-3xl p-5 sm:p-6 border border-slate-200/80 dark:border-slate-800 space-y-4 max-w-lg"
        >
          <div className="space-y-1">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Unirse a un inventario activo
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Ingresa el código corto que generó el anfitrión. El catálogo se descarga una sola vez a tu dispositivo.
            </p>
          </div>

          <FloatingInput
            label="Código de sesión *"
            placeholder="Ej. INV-4829"
            value={joinCode}
            onChange={(e) => handleJoinCodeChange(e.target.value)}
            inputMode="numeric"
            className="font-mono tracking-wide"
            disabled={isJoining}
          />

          {joinProgress && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-[11px] font-medium text-slate-500">
                <span>{joinProgress.step}</span>
                <span>{joinProgress.percent}%</span>
              </div>
              <div className="h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-600 transition-all duration-300"
                  style={{ width: `${joinProgress.percent}%` }}
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={!hasJoinCodeSuffix || isJoining}
            className="w-full py-2.5 px-4 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors"
          >
            {isJoining ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
            <span>{isJoining ? 'Descargando sesión...' : 'Entrar a la sesión'}</span>
          </button>
        </form>
      ) : (
        <div className="space-y-4">
          {/* Paso 1: Sucursal + Archivo Excel POS */}
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-200/80 dark:border-slate-800 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-stretch">
              <div className="relative flex">
                <label className="absolute -top-2 left-3.5 px-1 bg-white dark:bg-slate-900 text-[10px] font-bold text-slate-500 uppercase tracking-wider z-10 pointer-events-none">
                  Sucursal a inventariar
                </label>
                <select
                  value={sucursal}
                  onChange={(e) => setSucursal(e.target.value)}
                  className="w-full h-full min-h-[60px] px-4 py-3 rounded-2xl border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 transition-colors"
                >
                  <option value="">— Selecciona una sucursal —</option>
                  {sedeOptions.map(s => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 min-h-[72px] rounded-2xl border border-slate-200/80 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50">
                <div className="flex items-center gap-2.5 min-w-0">
                  {modoConteo === 'totalmente_ciego' ? (
                    <Lock className="w-4 h-4 text-slate-700 dark:text-slate-200 shrink-0" />
                  ) : modoConteo === 'ciego' ? (
                    <EyeOff className="w-4 h-4 text-slate-700 dark:text-slate-200 shrink-0" />
                  ) : (
                    <Eye className="w-4 h-4 text-slate-700 dark:text-slate-200 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-100 block leading-snug">
                      {modoConteo === 'totalmente_ciego'
                        ? 'Totalmente ciego'
                        : modoConteo === 'ciego'
                          ? 'Conteo Ciego'
                          : 'Conteo Abierto'}
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 block leading-tight">
                      {modoConteo === 'totalmente_ciego'
                        ? 'Nunca muestra cantidad POS; solo avisa si difiere'
                        : modoConteo === 'ciego'
                          ? 'Oculta esperado hasta capturar si difiere'
                          : 'Muestra la existencia esperada siempre'}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const order = ['ciego', 'totalmente_ciego', 'abierto'];
                    setModoConteo(prev => order[(order.indexOf(prev) + 1) % order.length]);
                  }}
                  className={`w-32 h-8 px-3 rounded-full text-[11px] font-semibold cursor-pointer shrink-0 transition-colors whitespace-nowrap flex items-center justify-center text-center ${
                    modoConteo !== 'abierto'
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                      : 'bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {modoConteo === 'totalmente_ciego'
                    ? 'Totalmente ciego'
                    : modoConteo === 'ciego'
                      ? 'Ciego'
                      : 'Abierto'}
                </button>
              </div>
            </div>

            <div className="border-t border-slate-100 dark:border-slate-800 pt-4">
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls"
                onChange={handlePosFileChange}
                className="hidden"
                id="pos-excel-upload"
              />
              <label
                htmlFor="pos-excel-upload"
                className="flex flex-col sm:flex-row items-center justify-between gap-3 p-4 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 hover:border-blue-500 bg-slate-50/50 dark:bg-slate-800/30 cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 flex items-center justify-center shrink-0">
                    {isParsing ? <Loader2 className="w-5 h-5 animate-spin" /> : <FileSpreadsheet className="w-5 h-5" />}
                  </div>
                  <div>
                    <p className="text-xs font-bold text-slate-900 dark:text-white">
                      {selectedFileName || 'Cargar Excel de Pharmacy Lite (.xlsx / .xls)'}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Limpia títulos, columnas vacías y Costo/Importe automáticamente y cruza departamentos.
                    </p>
                  </div>
                </div>
                <span className="px-3.5 py-1.5 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 shrink-0">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{selectedFileName ? 'Cambiar archivo' : 'Seleccionar'}</span>
                </span>
              </label>
            </div>
          </div>

          {parsedResult && (
            <>
              {/* Métricas del análisis */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-slate-200/80 dark:border-slate-800">
                  <span className="text-[11px] font-semibold text-slate-400 uppercase block">Total Catálogo POS</span>
                  <span className="text-xl font-extrabold font-mono text-slate-900 dark:text-white">
                    {parsedResult.stats.totalCatalogo.toLocaleString()}
                  </span>
                </div>
                <div className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-slate-200/80 dark:border-slate-800">
                  <span className="text-[11px] font-semibold text-slate-400 uppercase block">Con Existencia &gt; 0</span>
                  <span className="text-xl font-extrabold font-mono text-slate-900 dark:text-white">
                    {parsedResult.stats.totalConExistencia.toLocaleString()}
                  </span>
                </div>
                <div className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-slate-200/80 dark:border-slate-800">
                  <span className="text-[11px] font-semibold text-slate-400 uppercase block">Existencia 0</span>
                  <span className="text-xl font-extrabold font-mono text-slate-600 dark:text-slate-300">
                    {parsedResult.stats.zeroStockCount.toLocaleString()}
                  </span>
                </div>
                <div className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-slate-200/80 dark:border-slate-800">
                  <span className="text-[11px] font-semibold text-slate-400 uppercase block">Negativos en POS</span>
                  <span className="text-xl font-extrabold font-mono text-amber-600 dark:text-amber-400">
                    {parsedResult.stats.negativeStockCount.toLocaleString()}
                  </span>
                </div>
              </div>

              {/* Avisos de limpieza (notación científica, filas sin EAN, EAN duplicados, negativos) */}
              {hasAlerts && (
                <div className="bg-white dark:bg-slate-900 rounded-3xl p-4 border border-amber-300/80 dark:border-amber-700/60 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span className="text-xs font-bold">
                        Avisos detectados durante la limpieza del Excel
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowAlertsDetail(v => !v)}
                      className="text-xs font-semibold text-blue-600 dark:text-blue-400 cursor-pointer"
                    >
                      {showAlertsDetail ? 'Ocultar detalle' : 'Ver detalle'}
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                    {parsedResult.alerts.scientificCodes.length > 0 && (
                      <p>• <strong>{parsedResult.alerts.scientificCodes.length}</strong> código(s) en notación científica (ej. 7.501E+12).</p>
                    )}
                    {parsedResult.alerts.missingEanRows.length > 0 && (
                      <p>• <strong>{parsedResult.alerts.missingEanRows.length}</strong> fila(s) sin EAN separadas sin romper el índice.</p>
                    )}
                    {parsedResult.alerts.duplicateEans.length > 0 && (
                      <p>• <strong>{parsedResult.alerts.duplicateEans.length}</strong> EAN duplicado(s): sus existencias fueron sumadas.</p>
                    )}
                    {parsedResult.alerts.negativeStockCount > 0 && (
                      <p>• <strong>{parsedResult.alerts.negativeStockCount}</strong> producto(s) con existencia menor a 0 en POS.</p>
                    )}
                  </div>

                  {showAlertsDetail && (
                    <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 max-h-48 overflow-y-auto space-y-2 text-[11px] text-slate-500 dark:text-slate-400">
                      {parsedResult.alerts.scientificCodes.slice(0, 15).map((s, idx) => (
                        <div key={`sci-${idx}`}>Fila {s.rowNumber}: {s.raw} • {s.descripcion}</div>
                      ))}
                      {parsedResult.alerts.missingEanRows.slice(0, 15).map((m, idx) => (
                        <div key={`miss-${idx}`}>Sin EAN (Fila {m.rowNumber}): {m.descripcion} (Exist: {formatExistencia(m.existencia)})</div>
                      ))}
                      {parsedResult.alerts.duplicateEans.slice(0, 15).map((d, idx) => (
                        <div key={`dup-${idx}`}>
                          Duplicado EAN {d.ean}: {d.occurrences} filas sumadas = {formatExistencia(d.totalExistencia)}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Configuración de Bloques por Departamento */}
              {(() => {
                const totalDeptsCount = parsedResult.departamentos.length;
                const includedDepts = parsedResult.departamentos.filter(
                  d => selectedDepts[d.departamento] !== false
                );
                const selectedDeptsCount = includedDepts.length;
                const selectedActivosTotal = includedDepts.reduce(
                  (acc, d) => acc + countDeptActivosForConfig(d, deptSplitConfig[d.departamento]),
                  0
                );
                const allSelected = totalDeptsCount > 0 && selectedDeptsCount === totalDeptsCount;
                const someSelected = selectedDeptsCount > 0 && selectedDeptsCount < totalDeptsCount;

                return (
              <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-200/80 dark:border-slate-800 space-y-3">
                <div className="flex items-center gap-3 pb-1">
                  <label className="group flex items-center gap-2 cursor-pointer select-none shrink-0 pr-3 border-r border-slate-200 dark:border-slate-700/80">
                    <TodoCircleCheck
                      checked={allSelected}
                      indeterminate={someSelected}
                      onChange={() => handleSelectAllDepts(!allSelected)}
                      ariaLabel="Seleccionar todos los departamentos"
                    />
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                      Todo
                    </span>
                  </label>

                  <div className="min-w-0">
                    <h2 className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                      Departamentos a inventariar ({selectedDeptsCount} de {totalDeptsCount})
                    </h2>
                    <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                      {selectedActivosTotal.toLocaleString()} claves esperadas (&gt;0) en la selección • Solo los seleccionados entran al conteo y al reporte
                    </p>
                  </div>
                </div>

                <div>
                  <div className="mx-6 sm:mx-10 h-px bg-slate-200/80 dark:bg-slate-700/80" />
                  {parsedResult.departamentos.map((d) => {
                    const isIncluded = selectedDepts[d.departamento] !== false;
                    const cfg = deptSplitConfig[d.departamento] || { mode: 'single' };
                    const isAlpha = cfg.mode === 'alpha';
                    const activeRanges = Array.isArray(cfg.ranges) ? cfg.ranges : [];
                    const hasInvalidRanges = isAlpha && activeRanges.length === 0;
                    const deptSelectedActivos = isAlpha
                      ? countDeptActivosForConfig(d, cfg)
                      : d.activos;
                    const rangesPreview = activeRanges.map(r => r.label).join(', ');

                    return (
                      <React.Fragment key={d.departamento}>
                        <div
                          className={`py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-opacity ${
                            isIncluded ? 'opacity-100' : 'opacity-50'
                          }`}
                        >
                          <label className="group flex items-center gap-3 cursor-pointer select-none min-w-0">
                            <TodoCircleCheck
                              checked={isIncluded}
                              onChange={() => toggleDeptIncluded(d.departamento)}
                              ariaLabel={`Incluir ${d.departamento}`}
                            />
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                {d.departamento}
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                {isIncluded && isAlpha ? (
                                  hasInvalidRanges ? (
                                    <span className="text-amber-600 dark:text-amber-400 font-medium">
                                      Ingresa letras o rangos válidos (ej. I, A, B o A-F)
                                    </span>
                                  ) : (
                                    <>
                                      {deptSelectedActivos.toLocaleString()} claves esperadas en ({rangesPreview}) • {d.activos.toLocaleString()} &gt;0 en depto
                                    </>
                                  )
                                ) : (
                                  <>
                                    {d.activos.toLocaleString()} claves esperadas (&gt;0) • {d.total.toLocaleString()} totales en POS
                                    {!isIncluded && ' • Excluido del conteo y reporte'}
                                  </>
                                )}
                              </p>
                            </div>
                          </label>

                          {isIncluded && (
                            <div className="flex flex-wrap items-center gap-2 pl-6 sm:pl-0">
                              <button
                                type="button"
                                onClick={() => toggleDeptMode(d.departamento)}
                                className={`px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer border transition-colors ${
                                  isAlpha
                                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-transparent'
                                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                                }`}
                              >
                                {isAlpha ? 'Por letras' : 'Bloque único'}
                              </button>

                              {isAlpha && (
                                <input
                                  type="text"
                                  value={deptRangeInputs[d.departamento] ?? 'A-F, G-M, N-Z'}
                                  onChange={(e) => handleRangeTextChange(d.departamento, e.target.value)}
                                  placeholder="Ej. I, A-F, G-M"
                                  className={`w-44 px-3 py-1.5 rounded-xl border bg-slate-50 dark:bg-slate-800 text-[11px] font-mono text-slate-800 dark:text-slate-100 ${
                                    hasInvalidRanges
                                      ? 'border-amber-500 dark:border-amber-500'
                                      : 'border-slate-200 dark:border-slate-700'
                                  }`}
                                  title="Letras sueltas (ej. I o A, B) o rangos (ej. A-F, G-M, N-Z). Si cubres A-Z se agrega 0-9 automático."
                                />
                              )}
                            </div>
                          )}
                        </div>
                        <div className="mx-6 sm:mx-10 h-px bg-slate-200/80 dark:bg-slate-700/80" />
                      </React.Fragment>
                    );
                  })}
                </div>

                {publishProgress && (
                  <div className="space-y-1.5 pt-2">
                    <div className="flex justify-between text-[11px] font-medium text-slate-500">
                      <span>{publishProgress.step}</span>
                      <span>{publishProgress.percent}%</span>
                    </div>
                    <div className="h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-blue-600 transition-all duration-300"
                        style={{ width: `${publishProgress.percent}%` }}
                      />
                    </div>
                  </div>
                )}

                <div className="pt-2 flex justify-end">
                  <button
                    type="button"
                    disabled={isPublishing || !sucursal.trim() || selectedDeptsCount === 0}
                    onClick={handlePublishSession}
                    className="px-5 py-2.5 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer transition-colors shadow-sm"
                  >
                    {isPublishing ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                    <span>
                      {isPublishing
                        ? 'Publicando...'
                        : `Publicar sesión (${selectedDeptsCount} ${selectedDeptsCount === 1 ? 'depto' : 'deptos'})`}
                    </span>
                  </button>
                </div>
              </div>
                );
              })()}
            </>
          )}
        </div>
      )}
    </div>
  );
}
