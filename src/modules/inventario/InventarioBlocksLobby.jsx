/**
 * Sala de bloques y Monitor en tiempo real de Inventario Físico (un solo onSnapshot ligero).
 * Permite tomar bloques disponibles, continuar bloques propios, liberar bloques estancados
 * (conservando su último respaldo horario) y disparar la consolidación global al anfitrión.
 */

import React, { useState, useMemo } from 'react';
import {
  Copy,
  Check,
  Play,
  Unlock,
  CheckCircle2,
  Clock,
  Layers,
  ShieldCheck,
  LogOut,
  FileCheck2
} from 'lucide-react';
import { auth } from '../../config/firebase';
import { sharePlainText } from '../../shared/shareUtils';
import { COUNT_MODE_LABELS, resolveCountMode } from './inventarioService';

function formatShortTime(iso) {
  if (!iso) return 'Sin respaldo aún';
  try {
    return new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return '-';
  }
}

export function InventarioBlocksLobby({
  sessionDoc,
  currentUser,
  isOffline = false,
  onTakeBlock,
  onOpenBlock,
  onReleaseBlock,
  onOpenConsolidation,
  onOpenClosedReport,
  onLeaveSession
}) {
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busyBlockId, setBusyBlockId] = useState('');

  const uid = auth?.currentUser?.uid || currentUser?.uid || '';
  const isHost = Boolean(
    sessionDoc?.hostUid === uid ||
    currentUser?.username?.toLowerCase() === 'administrador' ||
    currentUser?.roles?.includes('admin')
  );

  const bloquesList = useMemo(() => {
    const rawMap = sessionDoc?.bloques || {};
    return Object.values(rawMap).sort((a, b) => (a.label || '').localeCompare(b.label || ''));
  }, [sessionDoc?.bloques]);

  const summary = useMemo(() => {
    let disponibles = 0;
    let enProgreso = 0;
    let completados = 0;
    for (const b of bloquesList) {
      if (b.estado === 'completado') completados++;
      else if (b.estado === 'en_progreso') enProgreso++;
      else disponibles++;
    }
    return { total: bloquesList.length, disponibles, enProgreso, completados };
  }, [bloquesList]);

  const visibleBlocks = useMemo(() => {
    if (!onlyAvailable) return bloquesList;
    return bloquesList.filter(b => b.estado === 'disponible' || b.asignadoUid === uid);
  }, [bloquesList, onlyAvailable, uid]);

  const handleCopyCode = async () => {
    const code = sessionDoc?.codigoSesion || '';
    if (!code) return;
    await sharePlainText({
      title: `Sesión de Inventario ${code}`,
      text: code
    });
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleTakeOrOpen = async (blk) => {
    if (busyBlockId) return;
    if (blk.estado === 'en_progreso' && blk.asignadoUid === uid) {
      onOpenBlock(blk.id);
      return;
    }
    setBusyBlockId(blk.id);
    try {
      await onTakeBlock(blk.id);
    } finally {
      setBusyBlockId('');
    }
  };

  const isClosed = sessionDoc?.estado === 'cerrada';

  return (
    <div className="space-y-4">
      {/* Encabezado de sesión */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-200/80 dark:border-slate-800 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-extrabold font-mono text-slate-900 dark:text-white tracking-tight">
                {sessionDoc?.codigoSesion}
              </h1>
              <button
                type="button"
                onClick={handleCopyCode}
                className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
              >
                {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                <span>{copied ? 'Copiado' : 'Copiar código'}</span>
              </button>
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                • {sessionDoc?.sucursal || 'Sucursal'}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Anfitrión: {sessionDoc?.creadoPor || '-'} • {COUNT_MODE_LABELS[resolveCountMode(sessionDoc)]} • {(sessionDoc?.totalCatalogo || 0).toLocaleString()} productos cargados
              {Array.isArray(sessionDoc?.departamentosExcluidos) && sessionDoc.departamentosExcluidos.length > 0 && (
                <> • {(sessionDoc?.departamentosIncluidos || []).length} de {sessionDoc?.departamentosTotalPos || (sessionDoc?.departamentosIncluidos || []).length} deptos</>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isClosed ? (
              <button
                type="button"
                onClick={onOpenClosedReport}
                className="px-4 py-2 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <FileCheck2 className="w-4 h-4" />
                <span>Ver reporte de cierre</span>
              </button>
            ) : (
              isHost && (
                <button
                  type="button"
                  onClick={onOpenConsolidation}
                  disabled={isOffline}
                  className="px-4 py-2 rounded-full bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>
                    {summary.completados === summary.total && summary.total > 0
                      ? 'Consolidar y cerrar'
                      : 'Monitor / Forzar cierre'}
                  </span>
                </button>
              )
            )}

            <button
              type="button"
              onClick={onLeaveSession}
              className="px-3.5 py-2 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Cambiar sesión</span>
            </button>
          </div>
        </div>

        {/* Métricas globales de avance */}
        <div className="grid grid-cols-3 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50">
            <span className="text-[11px] font-semibold text-slate-400 uppercase block">Disponibles</span>
            <span className="text-lg font-extrabold font-mono text-slate-900 dark:text-white">{summary.disponibles}</span>
          </div>
          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50">
            <span className="text-[11px] font-semibold text-slate-400 uppercase block">En conteo</span>
            <span className="text-lg font-extrabold font-mono text-blue-600 dark:text-blue-400">{summary.enProgreso}</span>
          </div>
          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50">
            <span className="text-[11px] font-semibold text-slate-400 uppercase block">Completados</span>
            <span className="text-lg font-extrabold font-mono text-emerald-600 dark:text-emerald-400">
              {summary.completados} / {summary.total}
            </span>
          </div>
        </div>
      </div>

      {/* Filtro rápido de bloques */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200">
          <Layers className="w-4 h-4 text-slate-500" />
          <span>Bloques de Inventario ({visibleBlocks.length})</span>
        </div>
        <button
          type="button"
          onClick={() => setOnlyAvailable(v => !v)}
          className="px-3 py-1.5 rounded-full bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
        >
          {onlyAvailable ? 'Mostrando disponibles y míos' : 'Mostrar solo disponibles'}
        </button>
      </div>

      {/* Lista de bloques */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {visibleBlocks.map((blk) => {
          const isMine = blk.asignadoUid === uid;
          const isBusy = busyBlockId === blk.id;
          const statusLabel =
            blk.estado === 'completado'
              ? 'Completado'
              : blk.estado === 'en_progreso'
              ? isMine ? 'Asignado a ti' : `En conteo • ${blk.asignadoNombre || 'Usuario'}`
              : 'Disponible';

          return (
            <div
              key={blk.id}
              className="bg-white dark:bg-slate-900 rounded-3xl p-4 border border-slate-200/80 dark:border-slate-800 flex flex-col justify-between gap-3"
            >
              <div className="space-y-1">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                    {blk.label}
                  </h3>
                  <span className={`text-[11px] font-semibold shrink-0 ${
                    blk.estado === 'completado'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : blk.estado === 'en_progreso'
                      ? 'text-blue-600 dark:text-blue-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}>
                    {statusLabel}
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {blk.esperados?.toLocaleString() || 0} claves esperadas (&gt;0) • {blk.escaneados || 0} escaneadas
                </p>
                <p className="text-[11px] text-slate-400 flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  <span>Respaldo: {formatShortTime(blk.ultimoRespaldoEn)}</span>
                </p>
              </div>

              {!isClosed && (
                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  {blk.estado === 'en_progreso' && (isHost || isMine) && (
                    <button
                      type="button"
                      disabled={isOffline}
                      onClick={() => onReleaseBlock(blk.id)}
                      className="px-3 py-1.5 rounded-full border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 flex items-center gap-1 cursor-pointer"
                    >
                      <Unlock className="w-3.5 h-3.5" />
                      <span>Liberar</span>
                    </button>
                  )}

                  {blk.estado === 'disponible' && (
                    <button
                      type="button"
                      disabled={isOffline || isBusy}
                      onClick={() => handleTakeOrOpen(blk)}
                      className="px-4 py-1.5 rounded-full bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>{isBusy ? 'Abriendo...' : 'Tomar bloque'}</span>
                    </button>
                  )}

                  {blk.estado === 'en_progreso' && isMine && (
                    <button
                      type="button"
                      onClick={() => handleTakeOrOpen(blk)}
                      className="px-4 py-1.5 rounded-full bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>Continuar conteo</span>
                    </button>
                  )}

                  {blk.estado === 'completado' && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Finalizado</span>
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
