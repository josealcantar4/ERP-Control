/**
 * Modal de vista detallada de un bien o grupo del Inventario de Activos,
 * mostrando componentes, condición, auditoría e historial completo de bajas y reemplazos.
 */

import React from 'react';
import { createPortal } from 'react-dom';
import { X, Package, Printer, Edit2, AlertTriangle, MapPin, Calendar, User } from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import { canUserManageAsset } from './activosService';

function formatDateTime(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return '-';
  }
}

export function AssetDetailModal({
  isOpen,
  onClose,
  asset = null,
  scanHint = null,
  currentUser,
  onEdit,
  onLabels,
  onBaja
}) {
  const { shouldRender, isClosing } = useModalAnimation({ isOpen, onClose });
  if (!shouldRender || !asset) return null;

  const canManage = canUserManageAsset(asset, currentUser);
  const bajas = Array.isArray(asset.bajas) ? asset.bajas : [];
  const isFullyDisposed = asset.estado === 'Dado de baja' || Number(asset.cantidadActiva ?? 0) === 0;

  return createPortal(
    <div
      className={`fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-4 bg-slate-950/60 backdrop-blur-xs transition-opacity duration-200 ${
        isClosing ? 'opacity-0' : 'opacity-100'
      }`}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-2xl bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[90dvh] transition-all duration-200 ${
          isClosing ? 'scale-95 opacity-0' : 'scale-100 opacity-100'
        }`}
      >
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0">
              <Package className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono font-bold text-slate-500 dark:text-slate-400">
                  {asset.codigoInventario}
                </span>
                {isFullyDisposed && (
                  <span className="text-[11px] font-semibold text-red-600 dark:text-red-400">
                    • Dado de baja
                  </span>
                )}
              </div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {asset.nombre}
              </h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center text-slate-500 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {scanHint && (
            <div className="px-3.5 py-2 rounded-2xl bg-slate-100 dark:bg-slate-800 text-xs text-slate-700 dark:text-slate-200 font-medium">
              Etiqueta escaneada: <strong>{scanHint}</strong>
            </div>
          )}

          {/* Resumen limpio */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 dark:bg-slate-800/40 p-3.5 rounded-2xl border border-slate-200/70 dark:border-slate-800">
            <div>
              <span className="text-[10px] uppercase tracking-wider text-slate-400 block">Activos / Total</span>
              <span className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                {asset.cantidadActiva ?? 0} / {asset.cantidadInicial ?? 0}
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase tracking-wider text-slate-400 block">Estado</span>
              <span className={`text-xs font-semibold ${isFullyDisposed ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-white'}`}>
                {asset.estado || 'En buen estado'}
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase tracking-wider text-slate-400 block">Situación</span>
              <span className="text-xs font-semibold text-slate-900 dark:text-white">
                {asset.condicionUso || 'Instalado'}
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase tracking-wider text-slate-400 block">Etiqueta</span>
              <span className="text-xs font-semibold text-slate-900 dark:text-white">
                {asset.etiquetaNombre || 'Sin etiqueta'}
              </span>
            </div>
          </div>

          <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
            <p className="flex items-center gap-2">
              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>{[asset.sede, asset.area || 'General', asset.subarea].filter(Boolean).join(' • ')}</span>
            </p>
            {(asset.marca || asset.modelo || asset.numeroSerie) && (
              <p className="pl-5.5 font-medium text-slate-800 dark:text-slate-100">
                {[asset.marca, asset.modelo, asset.numeroSerie ? `S/N: ${asset.numeroSerie}` : ''].filter(Boolean).join(' • ')}
              </p>
            )}
            {asset.observaciones && (
              <p className="pl-5.5 text-slate-600 dark:text-slate-300">
                <strong className="text-slate-700 dark:text-slate-200">Observaciones:</strong> {asset.observaciones}
              </p>
            )}
            <p className="flex items-center gap-4 pl-5.5 pt-1 text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1">
                <User className="w-3 h-3" /> {asset.createdByNombre || asset.createdBy}
              </span>
              <span className="inline-flex items-center gap-1">
                <Calendar className="w-3 h-3" /> {formatDateTime(asset.createdAt)}
              </span>
            </p>
          </div>

          {/* Componentes si es grupo */}
          {asset.tipoRegistro === 'grupo' && Array.isArray(asset.componentes) && asset.componentes.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Componentes por unidad ({asset.componentes.length} piezas)
              </h4>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                {asset.componentes.map((comp, idx) => (
                  <div key={comp.id || idx} className="px-3.5 py-2.5 bg-white dark:bg-slate-900">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900 dark:text-white">
                        {idx + 1}. {comp.nombre}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        {comp.codigoComponente || `${asset.codigoInventario}-C${idx + 1}`}
                      </span>
                    </div>
                    {(comp.marca || comp.modelo || comp.numeroSerie || comp.observaciones) && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {[comp.marca, comp.modelo, comp.numeroSerie ? `S/N: ${comp.numeroSerie}` : '', comp.observaciones].filter(Boolean).join(' • ')}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Historial de bajas y reemplazos */}
          <div className="space-y-2">
            <h4 className="text-xs font-bold text-slate-800 dark:text-slate-100">
              Historial de Bajas y Reemplazos ({bajas.length})
            </h4>
            {bajas.length === 0 ? (
              <p className="text-xs text-slate-400 dark:text-slate-500 py-2">
                Sin movimientos de baja o reemplazo registrados.
              </p>
            ) : (
              <div className="space-y-2">
                {bajas.map((baja) => (
                  <div
                    key={baja.id}
                    className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800 space-y-1 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {baja.tipoBaja === 'baja_y_reemplazo'
                          ? 'Baja y reemplazo'
                          : baja.tipoBaja === 'solo_reemplazo'
                          ? 'Solo reemplazo'
                          : 'Solo baja'}{' '}
                        • {baja.cantidadAfectada} unid.
                        {baja.componenteNombre ? ` (${baja.componenteNombre}${baja.juegoNumero ? ` #${baja.juegoNumero}` : ''})` : ''}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {formatDateTime(baja.fechaBaja)}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300">
                      <strong>Motivo:</strong> {baja.motivo}
                    </p>
                    {(baja.reemplazoBienCodigo || baja.reemplazoMarca || baja.reemplazoModelo || baja.reemplazoSerie) && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Reemplazo: {[baja.reemplazoBienCodigo ? `ID ${baja.reemplazoBienCodigo}` : '', baja.reemplazoMarca, baja.reemplazoModelo, baja.reemplazoSerie ? `S/N: ${baja.reemplazoSerie}` : ''].filter(Boolean).join(' • ')}
                      </p>
                    )}
                    <p className="text-[10px] text-slate-400">
                      Registrado por: {baja.usuarioBajaNombre || baja.usuarioBaja}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => onLabels?.(asset)}
            className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 hover:bg-slate-50 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Etiquetas</span>
          </button>

          <div className="flex items-center gap-2">
            {canManage && (
              <>
                <button
                  type="button"
                  onClick={() => onEdit?.(asset)}
                  className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 hover:bg-slate-50 cursor-pointer"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  <span>Editar</span>
                </button>
                <button
                  type="button"
                  onClick={() => onBaja?.(asset)}
                  className="px-3.5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Baja / Reemplazo</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
