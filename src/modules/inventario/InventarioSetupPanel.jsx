/**
 * Panel inicial de Inventario Físico: permite unirse a una sesión por código
 * o crear una sesión nueva cargando el Excel limpio del POS (Pharmacy Lite).
 */

import React, { useState, useRef } from 'react';
import {
  FileSpreadsheet,
  Upload,
  LogIn,
  AlertTriangle,
  CheckCircle2,
  Sliders,
  Loader2,
  EyeOff,
  Eye
} from 'lucide-react';
import { FloatingInput, transitionView } from '../../shared';
import { catalogService } from '../catalogo/catalogService';
import {
  parsePosInventoryExcel,
  DEFAULT_ALPHA_RANGES,
  formatExistencia
} from './posExcelParser';
import { inventarioService } from './inventarioService';

function parseCustomRangesInput(rawStr) {
  const parts = String(rawStr || '')
    .split(',')
    .map(p => p.trim().toUpperCase())
    .filter(Boolean);

  const ranges = [];
  for (const part of parts) {
    if (part === '0-9' || part === 'OTROS') {
      continue;
    }
    const m = part.match(/^([A-Z])\s*-\s*([A-Z])$/);
    if (m && m[1] <= m[2]) {
      ranges.push({
        key: `${m[1]}-${m[2]}`,
        label: `${m[1]}-${m[2]}`,
        start: m[1],
        end: m[2]
      });
    }
  }
  if (ranges.length === 0) return DEFAULT_ALPHA_RANGES;
  ranges.push({ key: '0-9', label: '0-9 / Otros', isOther: true });
  return ranges;
}

export function InventarioSetupPanel({
  currentUser,
  sedesList = [],
  onSessionReady,
  onError
}) {
  const [setupMode, setSetupMode] = useState('unirse'); // 'unirse' | 'crear'

  // Unirse
  const [joinCode, setJoinCode] = useState('');
  const [isJoining, setIsJoining] = useState(false);
  const [joinProgress, setJoinProgress] = useState(null);

  // Crear
  const [sucursal, setSucursal] = useState(currentUser?.sede || '');
  const [modoConteoCiego, setModoConteoCiego] = useState(true);
  const [selectedFileName, setSelectedFileName] = useState('');
  const [isParsing, setIsParsing] = useState(false);
  const [parsedResult, setParsedResult] = useState(null);
  const [deptSplitConfig, setDeptSplitConfig] = useState({});
  const [deptRangeInputs, setDeptRangeInputs] = useState({});
  const [isPublishing, setIsPublishing] = useState(false);
  const [publishProgress, setPublishProgress] = useState(null);
  const [showAlertsDetail, setShowAlertsDetail] = useState(false);

  const fileInputRef = useRef(null);

  const handleSwitchMode = (mode) => {
    if (mode === setupMode) return;
    transitionView(() => setSetupMode(mode), { direction: mode === 'crear' ? 'forward' : 'back' });
  };

  const handleJoinSubmit = async (e) => {
    e.preventDefault();
    if (!joinCode.trim() || isJoining) return;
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
      for (const d of parsed.departamentos) {
        const shouldSplit = d.activos >= 1200;
        initialConfig[d.departamento] = {
          mode: shouldSplit ? 'alpha' : 'single',
          ranges: DEFAULT_ALPHA_RANGES
        };
        initialInputs[d.departamento] = 'A-F, G-M, N-Z';
      }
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
    const parsedRanges = parseCustomRangesInput(text);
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

    setIsPublishing(true);
    setPublishProgress({ step: 'Iniciando publicación...', percent: 5 });
    try {
      const res = await inventarioService.createSession({
        currentUser,
        sucursal,
        modoConteoCiego,
        parsedResult,
        deptSplitConfig,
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
            Inventario Físico
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Organiza el conteo por áreas, escanea productos con la cámara y revisa diferencias al instante.
          </p>
        </div>

        <div className="bg-slate-200/80 dark:bg-slate-800 p-1 rounded-full flex text-xs font-medium self-start sm:self-auto">
          <button
            type="button"
            onClick={() => handleSwitchMode('unirse')}
            className={`px-3.5 py-1.5 rounded-full cursor-pointer transition-all ${
              setupMode === 'unirse'
                ? 'bg-white text-slate-900 shadow-sm font-semibold'
                : 'text-slate-500 dark:text-slate-300 hover:text-slate-800'
            }`}
          >
            Unirse a sesión
          </button>
          <button
            type="button"
            onClick={() => handleSwitchMode('crear')}
            className={`px-3.5 py-1.5 rounded-full cursor-pointer transition-all ${
              setupMode === 'crear'
                ? 'bg-white text-slate-900 shadow-sm font-semibold'
                : 'text-slate-500 dark:text-slate-300 hover:text-slate-800'
            }`}
          >
            Crear grupo (Anfitrión)
          </button>
        </div>
      </div>

      {setupMode === 'unirse' ? (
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
            placeholder="Ej. INV-4829 o 4829"
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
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
            disabled={!joinCode.trim() || isJoining}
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

              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 min-h-[60px] rounded-2xl border border-slate-200/80 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50">
                <div className="flex items-center gap-2.5 min-w-0">
                  {modoConteoCiego ? (
                    <EyeOff className="w-4 h-4 text-slate-700 dark:text-slate-200 shrink-0" />
                  ) : (
                    <Eye className="w-4 h-4 text-slate-700 dark:text-slate-200 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-100 block">
                      {modoConteoCiego ? 'Conteo Ciego activo' : 'Conteo Abierto'}
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 block leading-tight">
                      {modoConteoCiego
                        ? 'Oculta esperado hasta capturar si difiere'
                        : 'Muestra la existencia esperada siempre'}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setModoConteoCiego(v => !v)}
                  className={`px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer shrink-0 transition-colors ${
                    modoConteoCiego
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                      : 'bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {modoConteoCiego ? 'Ciego' : 'Abierto'}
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
              <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-200/80 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sliders className="w-4 h-4 text-slate-500" />
                    <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                      Bloques detectados ({parsedResult.departamentos.length} departamentos)
                    </h2>
                  </div>
                  <span className="text-[11px] text-slate-400">
                    Conteo de carga calculado solo con existencia &gt; 0
                  </span>
                </div>

                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {parsedResult.departamentos.map((d) => {
                    const cfg = deptSplitConfig[d.departamento] || { mode: 'single' };
                    const isAlpha = cfg.mode === 'alpha';

                    return (
                      <div key={d.departamento} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        <div>
                          <p className="text-xs font-bold text-slate-900 dark:text-white">
                            {d.departamento}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {d.activos.toLocaleString()} claves esperadas (&gt;0) • {d.total.toLocaleString()} totales en POS
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => toggleDeptMode(d.departamento)}
                            className={`px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer border transition-colors ${
                              isAlpha
                                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-transparent'
                                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {isAlpha ? 'Dividido por letras' : 'Bloque único'}
                          </button>

                          {isAlpha && (
                            <input
                              type="text"
                              value={deptRangeInputs[d.departamento] ?? 'A-F, G-M, N-Z'}
                              onChange={(e) => handleRangeTextChange(d.departamento, e.target.value)}
                              placeholder="A-F, G-M, N-Z"
                              className="w-40 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] font-mono text-slate-800 dark:text-slate-100"
                              title="Rangos separados por coma (0-9 / Otros se agrega automático)"
                            />
                          )}
                        </div>
                      </div>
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
                    disabled={isPublishing || !sucursal.trim()}
                    onClick={handlePublishSession}
                    className="px-5 py-2.5 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer transition-colors shadow-sm"
                  >
                    {isPublishing ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                    <span>{isPublishing ? 'Publicando...' : 'Publicar sesión y generar código'}</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
