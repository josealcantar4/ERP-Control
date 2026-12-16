/**
 * Pantalla de captura en anaquel 100% respaldada en IndexedDB (0 escrituras en Firestore al escanear).
 * Incluye switch Escaneo + Cantidad / Escaneo rápido (+1), resolución vía códigos relacionados,
 * validación de conteo ciego, respaldo manual y respaldo automático cada 60 min solo si hubo cambios.
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  ScanBarcode,
  Save,
  CheckCircle2,
  ArrowLeft,
  AlertTriangle,
  Search,
  Trash2,
  X,
  Plus,
  Minus,
  Loader2
} from 'lucide-react';
import {
  BarcodeScannerModal,
  FloatingInput,
  ModalDialog,
  playCheckSound,
  playSuccessSound
} from '../../shared';
import { catalogService, normalizeBarcode } from '../catalogo/catalogService';
import { inventarioStorage } from './inventarioStorage';
import { inventarioService, resolveCountMode } from './inventarioService';
import { formatExistencia } from './posExcelParser';

const AUTO_BACKUP_MS = 60 * 60 * 1000; // 60 minutos exactos
const QUICK_TAGS = ['Caducado', 'Dañado', 'Maltratado'];
const DIFF_QUICK_TAGS = ['Caducado', 'Dañado', 'Maltratado', 'Ausente'];

function buildInitialQuickState() {
  return {
    open: false,
    product: null,
    scannedRaw: '',
    qtyInput: '1',
    note: '',
    etiqueta: '',
    isRepeat: false,
    existingContado: 0,
    recountPrompt: null // { expected, entered }
  };
}

export function InventarioCountingScreen({
  sessionDoc,
  bloque,
  hydratedCatalog,
  currentUser,
  isOffline = false,
  onBackToLobby,
  onBlockCompleted
}) {
  const codigoSesion = sessionDoc?.codigoSesion || '';
  const bloqueId = bloque?.id || '';
  const countMode = resolveCountMode(sessionDoc);
  const isBlind = countMode !== 'abierto';
  const isTotallyBlind = countMode === 'totalmente_ciego';

  const [countsMap, setCountsMap] = useState(new Map());
  const [isLoaded, setIsLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [lastBackupAt, setLastBackupAt] = useState(bloque?.ultimoRespaldoEn || null);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [isCompleting, setIsCompleting] = useState(false);

  const [quickMode, setQuickMode] = useState(false); // false = Escaneo + Cantidad, true = Escaneo rápido (+1)
  const [codeInput, setCodeInput] = useState('');
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [listFilter, setListFilter] = useState('');
  const [captureState, setCaptureState] = useState(buildInitialQuickState);
  const [showMissingModal, setShowMissingModal] = useState(false);
  const [missingSearch, setMissingSearch] = useState('');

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

  const codeInputRef = useRef(null);
  const qtyInputRef = useRef(null);

  // Cargar conteos guardados en IndexedDB al abrir bloque
  useEffect(() => {
    let active = true;
    const loadLocal = async () => {
      const [rows, meta] = await Promise.all([
        inventarioStorage.getCountsForBloque(codigoSesion, bloqueId),
        inventarioStorage.getSessionMeta(codigoSesion)
      ]);
      if (!active) return;
      const map = new Map();
      for (const r of rows) {
        map.set(r.ean, r);
      }
      setCountsMap(map);
      setDirty(Boolean(meta?.dirtyBloques?.[bloqueId]));
      setLastBackupAt(meta?.lastBackupAtByBloque?.[bloqueId] || bloque?.ultimoRespaldoEn || null);
      setIsLoaded(true);
    };
    loadLocal();
    return () => { active = false; };
  }, [codigoSesion, bloqueId, bloque?.ultimoRespaldoEn]);

  // Temporizador de respaldo automático cada 60 minutos (solo si hubo cambios nuevos)
  useEffect(() => {
    const timer = setInterval(async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      try {
        const res = await inventarioService.backupBlockProgress(
          codigoSesion,
          bloqueId,
          currentUser,
          { onlyIfDirty: true }
        );
        if (!res.skipped) {
          setDirty(false);
          setLastBackupAt(res.syncedAt);
        }
      } catch (err) {
        console.warn('Respaldo automático pospuesto:', err?.message);
      }
    }, AUTO_BACKUP_MS);

    return () => clearInterval(timer);
  }, [codigoSesion, bloqueId, currentUser]);

  const blockItems = useMemo(() => {
    return hydratedCatalog?.blockItemsMap?.get(bloqueId) || [];
  }, [hydratedCatalog, bloqueId]);

  const unscannedExpectedItems = useMemo(() => {
    return blockItems.filter(it => it.existenciaPos > 0 && !countsMap.has(it.ean));
  }, [blockItems, countsMap]);

  const filteredUnscanned = useMemo(() => {
    const q = missingSearch.trim().toLowerCase();
    if (!q) return unscannedExpectedItems;
    return unscannedExpectedItems.filter(
      it => it.ean.toLowerCase().includes(q) || it.descripcion.toLowerCase().includes(q)
    );
  }, [unscannedExpectedItems, missingSearch]);

  const countsList = useMemo(() => {
    const arr = Array.from(countsMap.values()).sort(
      (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime()
    );
    const q = listFilter.trim().toLowerCase();
    if (!q) return arr;
    return arr.filter(c => {
      const prod = hydratedCatalog?.itemsMap?.get(c.ean);
      const desc = (prod?.descripcion || '').toLowerCase();
      return c.ean.toLowerCase().includes(q) || desc.includes(q);
    });
  }, [countsMap, listFilter, hydratedCatalog]);

  const markLocalDirty = async (scannedAt = '') => {
    setDirty(true);
    const meta = (await inventarioStorage.getSessionMeta(codigoSesion)) || { codigoSesion };
    const existingFirst = meta.firstScanAtByBloque?.[bloqueId] || bloque?.primerEscaneoEn || '';
    const nextFirstMap = scannedAt && !existingFirst
      ? { ...(meta.firstScanAtByBloque || {}), [bloqueId]: scannedAt }
      : (meta.firstScanAtByBloque || {});
    const nextLastMap = scannedAt
      ? { ...(meta.lastScanAtByBloque || {}), [bloqueId]: scannedAt }
      : (meta.lastScanAtByBloque || {});

    await inventarioStorage.saveSessionMeta({
      ...meta,
      activeBloqueId: bloqueId,
      dirtyBloques: { ...(meta.dirtyBloques || {}), [bloqueId]: true },
      firstScanAtByBloque: nextFirstMap,
      lastScanAtByBloque: nextLastMap
    });
  };

  const resolveScannedCode = async (rawCode) => {
    const clean = normalizeBarcode(rawCode);
    if (!clean) return null;

    const direct = hydratedCatalog?.itemsMap?.get(clean);
    if (direct) {
      return { product: direct, viaRelated: false, scannedRaw: clean };
    }

    // Si no existe en catálogo POS directo, intentar vía catálogo de códigos relacionados
    const related = await catalogService.getRelatedCode(clean).catch(() => null);
    if (related?.codigoMaestro) {
      const masterClean = normalizeBarcode(related.codigoMaestro);
      const masterProd = hydratedCatalog?.itemsMap?.get(masterClean);
      if (masterProd) {
        return { product: masterProd, viaRelated: true, scannedRaw: clean };
      }
    }

    return null;
  };

  const persistCountEntry = async ({
    product,
    finalQty,
    primerConteo,
    reconteo,
    esParcial,
    nota,
    etiqueta
  }) => {
    const fueraDeBloque = product.bloqueId !== bloqueId;
    const nowIso = new Date().toISOString();
    const entry = {
      codigoSesion,
      bloqueId,
      ean: product.ean,
      contado: Number(Number(finalQty).toFixed(4)),
      primerConteo: primerConteo ?? Number(Number(finalQty).toFixed(4)),
      reconteo: Boolean(reconteo),
      esParcial: Boolean(esParcial),
      fueraDeBloque,
      sobranteCero: product.existenciaPos <= 0,
      nota: String(nota || '').trim(),
      etiqueta: String(etiqueta || '').trim(),
      updatedAt: nowIso
    };

    await inventarioStorage.saveCountEntry(entry);
    await markLocalDirty(nowIso);
    setCountsMap(prev => {
      const next = new Map(prev);
      next.set(entry.ean, entry);
      return next;
    });
    playCheckSound();
  };

  const openProductCapture = async (rawCode) => {
    const resolved = await resolveScannedCode(rawCode);
    if (!resolved) {
      setDialog({
        isOpen: true,
        type: 'alert',
        variant: 'danger',
        title: 'Producto no encontrado',
        message: `Código: ${rawCode}`,
        confirmText: 'Entendido',
        onConfirm: closeDialog
      });
      return;
    }

    const { product, scannedRaw } = resolved;
    const existing = countsMap.get(product.ean);

    // En modo +1 rápido sin repetido y sin conflicto, evaluar si ya existía primero
    if (quickMode && !existing) {
      const quickQty = 1;
      const differs = Math.abs(quickQty - product.existenciaPos) > 1e-6;
      if (!differs) {
        await persistCountEntry({
          product,
          finalQty: quickQty,
          primerConteo: quickQty,
          reconteo: false,
          esParcial: false,
          nota: '',
          etiqueta: ''
        });
        setCodeInput('');
        return;
      }
      // Si difiere de existenciaPos, mostramos validación inmediata para permitir Recontar o Confirmar parcial
      setCaptureState({
        open: true,
        product,
        scannedRaw,
        qtyInput: '1',
        note: '',
        etiqueta: '',
        isRepeat: false,
        existingContado: 0,
        recountPrompt: { expected: product.existenciaPos, entered: 1 }
      });
      setCodeInput('');
      return;
    }

    setCaptureState({
      open: true,
      product,
      scannedRaw,
      qtyInput: existing ? '1' : (!quickMode ? '' : '1'),
      note: existing?.nota || '',
      etiqueta: existing?.etiqueta || '',
      isRepeat: Boolean(existing),
      existingContado: existing ? Number(existing.contado || 0) : 0,
      recountPrompt: null
    });
    setCodeInput('');
  };

  const handleManualCodeSubmit = async (e) => {
    e.preventDefault();
    if (!codeInput.trim()) return;
    await openProductCapture(codeInput.trim());
  };

  const handleSearchDropdownSelect = async (prod) => {
    setCodeInput('');
    await openProductCapture(prod.ean);
  };

  const quickSearchMatches = useMemo(() => {
    const q = codeInput.trim().toLowerCase();
    if (q.length < 2 || !hydratedCatalog?.itemsMap) return [];
    const results = [];
    for (const item of hydratedCatalog.itemsMap.values()) {
      if (item.ean.toLowerCase().includes(q) || item.descripcion.toLowerCase().includes(q)) {
        results.push(item);
        if (results.length >= 12) break;
      }
    }
    return results;
  }, [codeInput, hydratedCatalog]);

  const adjustCaptureQty = (delta) => {
    setCaptureState(prev => {
      const currentRaw = String(prev.qtyInput ?? '').trim();
      const parsed = currentRaw === '' ? 0 : parseFloat(currentRaw.replace(',', '.'));
      const base = Number.isNaN(parsed) ? 0 : parsed;
      const next = Math.max(0, Number((base + delta).toFixed(4)));
      return {
        ...prev,
        qtyInput: String(next),
        recountPrompt: null
      };
    });
  };

  const commitCapture = async ({ mode = 'replace', asParcial = false, bypassDiffCheck = false }) => {
    const { product, qtyInput, note, etiqueta, existingContado, isRepeat, recountPrompt } = captureState;
    if (!product) return;

    const enteredNum = parseFloat(String(qtyInput).replace(',', '.'));
    if (Number.isNaN(enteredNum) || enteredNum < 0) {
      return;
    }

    const finalQty = mode === 'sum' && isRepeat
      ? Number((existingContado + enteredNum).toFixed(4))
      : enteredNum;

    const differs = Math.abs(finalQty - product.existenciaPos) > 1e-6;

    // Validación inmediata (si conteo ciego activo, solo después de capturar el primer valor)
    if (!bypassDiffCheck && differs && !recountPrompt) {
      setCaptureState(prev => ({
        ...prev,
        recountPrompt: {
          expected: product.existenciaPos,
          entered: finalQty
        }
      }));
      return;
    }

    const existing = countsMap.get(product.ean);
    await persistCountEntry({
      product,
      finalQty,
      primerConteo: existing?.primerConteo ?? finalQty,
      reconteo: Boolean(recountPrompt || existing),
      esParcial: Boolean(asParcial),
      nota: note,
      etiqueta
    });
    setCaptureState(buildInitialQuickState());
  };

  const handleManualBackup = async () => {
    if (isBackingUp || isOffline) return;
    setIsBackingUp(true);
    try {
      const res = await inventarioService.backupBlockProgress(
        codigoSesion,
        bloqueId,
        currentUser,
        { onlyIfDirty: false }
      );
      setDirty(false);
      setLastBackupAt(res.syncedAt);
      playSuccessSound();
    } catch (err) {
      setDialog({
        isOpen: true,
        type: 'alert',
        variant: 'danger',
        title: 'Error al respaldar',
        message: err?.message || 'No se pudo subir el respaldo del bloque.',
        confirmText: 'Entendido',
        onConfirm: closeDialog
      });
    } finally {
      setIsBackingUp(false);
    }
  };

  const handleConfirmCompleteBlock = async () => {
    if (isCompleting || isOffline) return;
    setIsCompleting(true);
    try {
      await inventarioService.completeBlock(codigoSesion, bloqueId, currentUser);
      setDirty(false);
      setShowMissingModal(false);
      playSuccessSound();
      onBlockCompleted();
    } catch (err) {
      setDialog({
        isOpen: true,
        type: 'alert',
        variant: 'danger',
        title: 'Error al terminar bloque',
        message: err?.message || 'No se pudo completar el bloque.',
        confirmText: 'Entendido',
        onConfirm: closeDialog
      });
    } finally {
      setIsCompleting(false);
    }
  };

  const handleDeleteEntry = async (ean) => {
    await inventarioStorage.deleteCountEntry(codigoSesion, bloqueId, ean);
    await markLocalDirty();
    setCountsMap(prev => {
      const next = new Map(prev);
      next.delete(ean);
      return next;
    });
  };

  const scannedInThisBlockCount = useMemo(() => {
    let n = 0;
    for (const c of countsMap.values()) {
      if (!c.fueraDeBloque) n++;
    }
    return n;
  }, [countsMap]);

  if (!isLoaded) {
    return (
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-8 text-center text-xs text-slate-500">
        Cargando tus conteos guardados...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Cabecera de bloque en captura */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-4 sm:p-5 border border-slate-200/80 dark:border-slate-800 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div>
            <button
              type="button"
              onClick={onBackToLobby}
              className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 dark:text-blue-400 mb-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Ver todos los bloques</span>
            </button>
            <h2 className="text-lg font-extrabold text-slate-900 dark:text-white tracking-tight">
              {bloque?.label || bloqueId}
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {scannedInThisBlockCount} / {bloque?.esperados || 0} del bloque • {countsMap.size} capturas totales
              {dirty ? ' • Cambios locales pendientes de respaldo' : (lastBackupAt ? ` • Respaldado ${new Date(lastBackupAt).toLocaleTimeString('es-MX', { timeStyle: 'short' })}` : '')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleManualBackup}
              disabled={isBackingUp || isOffline}
              className="px-3.5 py-2 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 flex items-center gap-1.5 cursor-pointer"
            >
              {isBackingUp ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>Guardar respaldo</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setMissingSearch('');
                setShowMissingModal(true);
              }}
              disabled={isOffline}
              className="px-4 py-2 rounded-full bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Terminar bloque</span>
            </button>
          </div>
        </div>

        {/* Switch de modo de escaneo */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            Modo de captura:
          </span>
          <div className="bg-slate-100 dark:!bg-slate-950/80 p-1 rounded-full flex items-center flex-nowrap overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-w-full text-[11px] font-semibold border border-slate-200/70 dark:border-slate-700/80">
            <button
              type="button"
              onClick={() => setQuickMode(false)}
              className={`px-3 py-1 rounded-full cursor-pointer transition-all whitespace-nowrap shrink-0 ${
                !quickMode
                  ? 'bg-white dark:!bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-500 dark:text-slate-300 hover:text-slate-800 dark:hover:text-white'
              }`}
            >
              Escaneo + Cantidad
            </button>
            <button
              type="button"
              onClick={() => setQuickMode(true)}
              className={`px-3 py-1 rounded-full cursor-pointer transition-all whitespace-nowrap shrink-0 ${
                quickMode
                  ? 'bg-white dark:!bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-500 dark:text-slate-300 hover:text-slate-800 dark:hover:text-white'
              }`}
            >
              Escaneo rápido (+1)
            </button>
          </div>
        </div>
      </div>

      {/* Barra de escaneo / búsqueda manual */}
      <div className="relative bg-white dark:bg-slate-900 rounded-3xl p-4 border border-slate-200/80 dark:border-slate-800 space-y-2">
        <form onSubmit={handleManualCodeSubmit} className="flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <FloatingInput
              ref={codeInputRef}
              label="Escanear EAN o buscar producto"
              placeholder="Código de barras o descripción..."
              icon={Search}
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value)}
              endAdornment={codeInput ? (
                <button
                  type="button"
                  onClick={() => setCodeInput('')}
                  className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  aria-label="Limpiar búsqueda"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : null}
            />
          </div>
          <button
            type="button"
            onClick={() => setIsScannerOpen(true)}
            className="h-11 px-4 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <ScanBarcode className="w-4 h-4" />
            <span className="hidden sm:inline">Cámara</span>
          </button>
        </form>

        {quickSearchMatches.length > 0 && (
          <div className="border-t border-slate-100 dark:border-slate-800 pt-2 max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {quickSearchMatches.map(m => {
              const otherBlock = m.bloqueId !== bloqueId;
              return (
                <button
                  key={m.ean}
                  type="button"
                  onClick={() => handleSearchDropdownSelect(m)}
                  className="w-full text-left py-2 px-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 rounded-xl flex items-center justify-between gap-2 cursor-pointer"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                      {m.descripcion}
                    </p>
                    <p className="text-[11px] font-mono text-slate-400">
                      {m.ean} • {m.departamento}
                      {otherBlock ? ' • Otro bloque' : ''}
                    </p>
                  </div>
                  {!isBlind && (
                    <span className="text-xs font-mono font-bold text-slate-600 dark:text-slate-300 shrink-0">
                      POS: {formatExistencia(m.existenciaPos)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Lista de productos capturados */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-4 border border-slate-200/80 dark:border-slate-800 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Productos contados ({countsMap.size})
          </h3>
          <FloatingInput
            label="Filtrar contados"
            placeholder="EAN o descripción..."
            icon={Search}
            value={listFilter}
            onChange={(e) => setListFilter(e.target.value)}
            containerClassName="sm:w-72"
            endAdornment={listFilter ? (
              <button
                type="button"
                onClick={() => setListFilter('')}
                className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Limpiar filtro"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : null}
          />
        </div>

        {countsList.length === 0 ? (
          <p className="text-xs text-slate-400 py-6 text-center">
            Aún no hay productos contados en este bloque. Escanea el primero para comenzar.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {countsList.map((entry) => {
              const prod = hydratedCatalog?.itemsMap?.get(entry.ean);
              const expected = prod ? Number(prod.existenciaPos) : 0;
              const diff = Number((entry.contado - expected).toFixed(4));
              const showDiff = !isBlind || entry.reconteo || Math.abs(diff) > 1e-6;

              return (
                <div
                  key={entry.ean}
                  onClick={() => prod && openProductCapture(entry.ean)}
                  className="py-2.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-slate-50/70 dark:hover:bg-slate-800/40 px-2 rounded-xl"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {prod?.descripcion || entry.ean}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap gap-x-2">
                      <span className="font-mono">{entry.ean}</span>
                      {entry.fueraDeBloque && <span className="text-amber-600 font-semibold">• Fuera de bloque</span>}
                      {entry.sobranteCero && <span className="text-amber-600 font-semibold">• Exist. POS ≤ 0</span>}
                      {entry.esParcial && <span className="text-blue-600 font-semibold">• Parcial</span>}
                      {entry.etiqueta && <span>• [{entry.etiqueta}]</span>}
                      {entry.nota && <span>• {entry.nota}</span>}
                    </p>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right">
                      <span className="text-sm font-extrabold font-mono text-slate-900 dark:text-white block">
                        {formatExistencia(entry.contado)}
                      </span>
                      {isTotallyBlind ? (
                        (entry.reconteo || Math.abs(diff) > 1e-6) && (
                          <span className="text-[10px] font-mono font-semibold text-amber-600">
                            {Math.abs(diff) > 1e-6 ? 'No coincide' : 'Recontado'}
                          </span>
                        )
                      ) : (
                        showDiff && (
                          <span className={`text-[10px] font-mono font-semibold ${
                            Math.abs(diff) < 1e-6
                              ? 'text-emerald-600'
                              : 'text-amber-600'
                          }`}>
                            {Math.abs(diff) < 1e-6 ? 'Exacto' : `POS ${formatExistencia(expected)} (${diff > 0 ? '+' : ''}${formatExistencia(diff)})`}
                          </span>
                        )
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteEntry(entry.ean);
                      }}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                      title="Quitar captura"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Modal de captura / repetido / validación inmediata / etiquetas rápidas */}
      {captureState.open && captureState.product && (() => {
        const parsedInputQty = parseFloat(String(captureState.qtyInput ?? '').replace(',', '.'));
        const showAbsentTag = Boolean(captureState.recountPrompt) ||
          captureState.etiqueta === 'Ausente' ||
          (!isBlind &&
            captureState.qtyInput !== '' &&
            !Number.isNaN(parsedInputQty) &&
            Math.abs(parsedInputQty - Number(captureState.product.existenciaPos || 0)) > 1e-6);
        const visibleTags = showAbsentTag ? DIFF_QUICK_TAGS : QUICK_TAGS;

        const captureModal = (
        <div className="fixed inset-0 z-[165] bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white dark:bg-slate-900 w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-5 border border-slate-200/80 dark:border-slate-800 space-y-4 shadow-2xl animate-fade-in">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <span className="text-[11px] font-mono text-slate-400 block">
                  {captureState.product.ean} • {captureState.product.departamento}
                </span>
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white leading-snug mt-0.5">
                  {captureState.product.descripcion}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCaptureState(buildInitialQuickState())}
                className="p-1.5 rounded-full text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {(captureState.product.bloqueId !== bloqueId || (!isTotallyBlind && captureState.product.existenciaPos <= 0)) && (
              <div className="p-3 rounded-2xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/60 text-xs text-amber-800 dark:text-amber-300 space-y-0.5">
                {captureState.product.bloqueId !== bloqueId && (
                  <p>• Pertenece a otro bloque (se registrará como <strong>fuera de bloque</strong> para consolidación global).</p>
                )}
                {!isTotallyBlind && captureState.product.existenciaPos <= 0 && (
                  <p>• En POS tiene existencia <strong>{formatExistencia(captureState.product.existenciaPos)}</strong> (se registrará como <strong>sobrante / incidencia</strong>).</p>
                )}
              </div>
            )}

            {!isBlind && !captureState.recountPrompt && (
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                Existencia esperada en POS: <strong className="font-mono text-slate-900 dark:text-white">{formatExistencia(captureState.product.existenciaPos)}</strong>
              </p>
            )}

            {captureState.isRepeat && !captureState.recountPrompt && (
              <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200">
                Ya habías contado <strong className="font-mono">{formatExistencia(captureState.existingContado)}</strong> pzas de este producto en este teléfono. Elige si deseas <strong>Sumar</strong> o <strong>Reemplazar</strong>.
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => adjustCaptureQty(-1)}
                className="w-11 h-11 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 active:scale-95 flex items-center justify-center text-slate-700 dark:text-slate-200 shrink-0 cursor-pointer transition-all"
                title="Disminuir 1"
                aria-label="Disminuir 1"
              >
                <Minus className="w-4 h-4" />
              </button>
              <FloatingInput
                ref={qtyInputRef}
                type="number"
                step="any"
                min="0"
                autoFocus
                label={captureState.isRepeat ? 'Cantidad a sumar o nuevo total' : 'Cantidad contada *'}
                placeholder="Ej. 12"
                value={captureState.qtyInput}
                onChange={(e) => setCaptureState(prev => ({ ...prev, qtyInput: e.target.value, recountPrompt: null }))}
                className="text-center text-base font-mono font-extrabold"
              />
              <button
                type="button"
                onClick={() => adjustCaptureQty(1)}
                className="w-11 h-11 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 active:scale-95 flex items-center justify-center text-slate-700 dark:text-slate-200 shrink-0 cursor-pointer transition-all"
                title="Aumentar 1"
                aria-label="Aumentar 1"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>

            {/* Validación inmediata tras capturar si difiere de existenciaPos */}
            {captureState.recountPrompt && (
              <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-700 space-y-2">
                <div className="flex items-start gap-2 text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="text-xs">
                    <p className="font-bold">Diferencia detectada</p>
                    {isTotallyBlind ? (
                      <p>
                        La cantidad capturada (<strong className="font-mono">{formatExistencia(captureState.recountPrompt.entered)}</strong>) no coincide con el registro del sistema. Verifica si deseas recontar o confirmar.
                      </p>
                    ) : (
                      <p>
                        El sistema esperaba <strong className="font-mono">{formatExistencia(captureState.recountPrompt.expected)}</strong> piezas y capturaste <strong className="font-mono">{formatExistencia(captureState.recountPrompt.entered)}</strong>.
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setCaptureState(prev => ({ ...prev, recountPrompt: null }));
                      setTimeout(() => qtyInputRef.current?.focus(), 40);
                    }}
                    className="flex-1 py-2 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer"
                  >
                    Recontar
                  </button>
                  <button
                    type="button"
                    onClick={() => commitCapture({ mode: 'replace', asParcial: true, bypassDiffCheck: true })}
                    className="flex-1 py-2 px-3 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
                  >
                    Confirmar parcial / dif.
                  </button>
                </div>
              </div>
            )}

            {/* Etiqueta rápida opcional + nota corta */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {visibleTags.map(tag => {
                  const selected = captureState.etiqueta === tag;
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setCaptureState(prev => ({ ...prev, etiqueta: selected ? '' : tag }))}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border cursor-pointer transition-colors ${
                        selected
                          ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-transparent'
                          : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>

              <FloatingInput
                label="Nota opcional"
                placeholder="Observación breve (lote, ubicación...)"
                value={captureState.note}
                onChange={(e) => setCaptureState(prev => ({ ...prev, note: e.target.value }))}
              />
            </div>

            {!captureState.recountPrompt && (
              <div className="flex gap-2 pt-1">
                {captureState.isRepeat ? (
                  <>
                    <button
                      type="button"
                      disabled={captureState.qtyInput === ''}
                      onClick={() => commitCapture({ mode: 'sum' })}
                      className="flex-1 py-2.5 px-3 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Sumar (+{captureState.qtyInput || 0})</span>
                    </button>
                    <button
                      type="button"
                      disabled={captureState.qtyInput === ''}
                      onClick={() => commitCapture({ mode: 'replace' })}
                      className="flex-1 py-2.5 px-3 rounded-2xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 disabled:opacity-45 text-xs font-semibold cursor-pointer"
                    >
                      Reemplazar ({captureState.qtyInput || 0})
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={captureState.qtyInput === ''}
                    onClick={() => commitCapture({ mode: 'replace' })}
                    className="w-full py-2.5 px-4 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white text-xs font-semibold cursor-pointer"
                  >
                    Guardar conteo
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        );

        return typeof document !== 'undefined' ? createPortal(captureModal, document.body) : captureModal;
      })()}

      {/* Modal de revisión de productos NO escaneados antes de Terminar Bloque */}
      {showMissingModal && (
        <div className="fixed inset-0 z-[165] bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white dark:bg-slate-900 w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl p-5 border border-slate-200/80 dark:border-slate-800 space-y-3 max-h-[85vh] flex flex-col shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                  Revisión previa al cierre del bloque
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {unscannedExpectedItems.length === 0
                    ? 'Todos los productos esperados (>0) de este bloque fueron escaneados.'
                    : `${unscannedExpectedItems.length} producto(s) con existencia > 0 en este bloque aún no han sido escaneados.`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowMissingModal(false)}
                className="p-1.5 rounded-full text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {unscannedExpectedItems.length > 0 && (
              <>
                <FloatingInput
                  label="Buscar faltante"
                  placeholder="EAN o descripción..."
                  icon={Search}
                  value={missingSearch}
                  onChange={(e) => setMissingSearch(e.target.value)}
                  endAdornment={missingSearch ? (
                    <button
                      type="button"
                      onClick={() => setMissingSearch('')}
                      className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                      aria-label="Limpiar búsqueda"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  ) : null}
                />
                <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 min-h-[180px]">
                  {filteredUnscanned.slice(0, 120).map(it => (
                    <div
                      key={it.ean}
                      className="py-2 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {it.descripcion}
                        </p>
                        <p className="text-[11px] font-mono text-slate-400">
                          {it.ean} {!isBlind ? `• Esperado: ${formatExistencia(it.existenciaPos)}` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setShowMissingModal(false);
                          openProductCapture(it.ean);
                        }}
                        className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-200 shrink-0 cursor-pointer"
                      >
                        Contar
                      </button>
                    </div>
                  ))}
                  {filteredUnscanned.length > 120 && (
                    <p className="text-[11px] text-slate-400 py-2 text-center">
                      Mostrando 120 de {filteredUnscanned.length} pendientes. Usa el filtro para buscar uno en particular.
                    </p>
                  )}
                </div>
              </>
            )}

            <div className="flex gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowMissingModal(false)}
                className="flex-1 py-2.5 px-4 rounded-2xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Seguir contando
              </button>
              <button
                type="button"
                disabled={isCompleting || isOffline}
                onClick={handleConfirmCompleteBlock}
                className="flex-1 py-2.5 px-4 rounded-2xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-45 cursor-pointer"
              >
                {isCompleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                <span>{isCompleting ? 'Cerrando...' : 'Confirmar fin de bloque'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <BarcodeScannerModal
        isOpen={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        isPaused={captureState.open || showMissingModal || dialog.isOpen}
        onDetected={(code) => {
          openProductCapture(code);
        }}
      />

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
