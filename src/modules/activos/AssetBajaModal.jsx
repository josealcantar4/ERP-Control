/**
 * Modal para registrar bajas parciales, totales o reemplazos de bienes y componentes.
 * Nunca elimina el registro: guarda fecha, usuario y motivo obligatorio en el historial.
 */

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, AlertTriangle, Loader2 } from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import { activosService, CONDICIONES_USO } from './activosService';
import { playSuccessSound } from '../../shared';

export function AssetBajaModal({ isOpen, onClose, asset = null, currentUser }) {
  const { shouldRender, isClosing } = useModalAnimation({ isOpen, onClose });

  const [tipoBaja, setTipoBaja] = useState('solo_baja');
  const [scopeTipo, setScopeTipo] = useState('bien');
  const [componenteId, setComponenteId] = useState('');
  const [juegoNumero, setJuegoNumero] = useState('');
  const [cantidadAfectada, setCantidadAfectada] = useState('1');
  const [motivo, setMotivo] = useState('');

  const [reemplazoNombre, setReemplazoNombre] = useState('');
  const [reemplazoMarca, setReemplazoMarca] = useState('');
  const [reemplazoModelo, setReemplazoModelo] = useState('');
  const [reemplazoSerie, setReemplazoSerie] = useState('');
  const [reemplazoObservaciones, setReemplazoObservaciones] = useState('');
  const [reemplazoCondicion, setReemplazoCondicion] = useState('Nuevo');

  const [errorMsg, setErrorMsg] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!isOpen || !asset) return;
    setErrorMsg('');
    setTipoBaja('solo_baja');
    setScopeTipo('bien');
    setComponenteId(asset.componentes?.[0]?.id || '');
    setJuegoNumero('');
    setCantidadAfectada('1');
    setMotivo('');
    setReemplazoNombre(asset.nombre || '');
    setReemplazoMarca('');
    setReemplazoModelo('');
    setReemplazoSerie('');
    setReemplazoObservaciones('');
    setReemplazoCondicion('Nuevo');
  }, [isOpen, asset]);

  if (!shouldRender || !asset) return null;

  const isGroup = asset.tipoRegistro === 'grupo' && Array.isArray(asset.componentes) && asset.componentes.length > 0;
  const maxActivas = Math.max(0, Number(asset.cantidadActiva ?? asset.cantidadInicial ?? 0));
  const needsReplacementFields = tipoBaja === 'baja_y_reemplazo' || tipoBaja === 'solo_reemplazo';

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSaving) return;
    setErrorMsg('');

    if (!motivo.trim()) {
      setErrorMsg('El motivo de la baja o reemplazo es obligatorio.');
      return;
    }

    const qty = Math.max(1, parseInt(cantidadAfectada || '1', 10) || 1);
    if (scopeTipo === 'bien' && tipoBaja !== 'solo_reemplazo' && qty > maxActivas) {
      setErrorMsg(`Solo hay ${maxActivas} unidad(es) activa(s) disponible(s) para dar de baja.`);
      return;
    }

    const selectedComp = isGroup && scopeTipo === 'componente'
      ? asset.componentes.find(c => c.id === componenteId)
      : null;

    setIsSaving(true);
    try {
      await activosService.registrarBajaBien(
        asset.id,
        {
          tipoBaja,
          scopeTipo,
          componenteId: selectedComp?.id || '',
          componenteNombre: selectedComp?.nombre || '',
          juegoNumero: juegoNumero ? Number(juegoNumero) : null,
          cantidadAfectada: qty,
          motivo: motivo.trim(),
          reemplazoNombre: reemplazoNombre.trim(),
          reemplazoMarca: reemplazoMarca.trim(),
          reemplazoModelo: reemplazoModelo.trim(),
          reemplazoSerie: reemplazoSerie.trim(),
          reemplazoObservaciones: reemplazoObservaciones.trim(),
          reemplazoCondicion
        },
        currentUser
      );
      playSuccessSound();
      onClose();
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo registrar la baja.');
    } finally {
      setIsSaving(false);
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
        className={`w-full max-w-lg bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[90dvh] transition-all duration-200 ${
          isClosing ? 'scale-95 opacity-0' : 'scale-100 opacity-100'
        }`}
      >
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 flex items-center justify-center">
              <AlertTriangle className="w-4.5 h-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Baja o Reemplazo de Bien
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-xs">
                {asset.codigoInventario} • {asset.nombre}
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

        <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
          <div className="text-[11px] text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 rounded-2xl px-3.5 py-2.5">
            Los bienes no se eliminan del sistema. Toda baja o reemplazo queda registrada con fecha, usuario y motivo obligatorio en el historial.
          </div>

          {errorMsg && (
            <div className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-xl px-3.5 py-2">
              {errorMsg}
            </div>
          )}

          {/* Tipo de acción */}
          <div>
            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1.5">
              Tipo de movimiento *
            </label>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'solo_baja', label: 'Solo baja' },
                { id: 'baja_y_reemplazo', label: 'Baja y reemplazo' },
                { id: 'solo_reemplazo', label: 'Solo reemplazo' }
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTipoBaja(opt.id)}
                  className={`py-2 px-2.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                    tipoBaja === opt.id
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Alcance si es grupo */}
          {isGroup && (
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1.5">
                ¿A qué aplica dentro del grupo?
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setScopeTipo('bien')}
                  className={`py-2 px-3 rounded-xl border text-xs font-semibold cursor-pointer ${
                    scopeTipo === 'bien'
                      ? 'bg-slate-100 dark:bg-slate-800 border-slate-400 text-slate-900 dark:text-white'
                      : 'border-slate-200 dark:border-slate-700 text-slate-500'
                  }`}
                >
                  Unidad / Paquete completo
                </button>
                <button
                  type="button"
                  onClick={() => setScopeTipo('componente')}
                  className={`py-2 px-3 rounded-xl border text-xs font-semibold cursor-pointer ${
                    scopeTipo === 'componente'
                      ? 'bg-slate-100 dark:bg-slate-800 border-slate-400 text-slate-900 dark:text-white'
                      : 'border-slate-200 dark:border-slate-700 text-slate-500'
                  }`}
                >
                  Componente específico
                </button>
              </div>
            </div>
          )}

          {isGroup && scopeTipo === 'componente' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                  Pieza / Componente
                </label>
                <select
                  value={componenteId}
                  onChange={(e) => setComponenteId(e.target.value)}
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white"
                >
                  {asset.componentes.map((c) => (
                    <option key={c.id} value={c.id}>{c.nombre}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                  No. de juego (opcional, 1..{asset.cantidadInicial})
                </label>
                <input
                  type="number"
                  min={1}
                  max={asset.cantidadInicial || 1}
                  value={juegoNumero}
                  onChange={(e) => setJuegoNumero(e.target.value)}
                  placeholder="Ej. 2"
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>
            </div>
          )}

          {/* Cantidad (parcial o total) */}
          {(scopeTipo === 'bien' && tipoBaja !== 'solo_reemplazo') && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                  Cantidad a dar de baja (máx. {maxActivas}) *
                </label>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, maxActivas)}
                  value={cantidadAfectada}
                  onChange={(e) => setCantidadAfectada(e.target.value)}
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900 dark:text-white"
                />
              </div>
              <div className="flex items-end pb-1">
                <button
                  type="button"
                  onClick={() => setCantidadAfectada(String(maxActivas))}
                  className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  Baja total ({maxActivas})
                </button>
              </div>
            </div>
          )}

          {/* Motivo obligatorio */}
          <div>
            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
              Motivo de la baja o reemplazo *
            </label>
            <textarea
              rows={2}
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              placeholder="Ej. Daño eléctrico irreversible, pantalla rota, reemplazo por garantía..."
              className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 resize-none"
            />
          </div>

          {/* Datos del equipo reemplazo */}
          {needsReplacementFields && (
            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700 space-y-2.5">
              <p className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Datos del equipo o pieza de reemplazo
              </p>
              {tipoBaja === 'baja_y_reemplazo' && scopeTipo === 'bien' && (
                <input
                  type="text"
                  value={reemplazoNombre}
                  onChange={(e) => setReemplazoNombre(e.target.value)}
                  placeholder="Nombre del nuevo bien"
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                />
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={reemplazoMarca}
                  onChange={(e) => setReemplazoMarca(e.target.value)}
                  placeholder="Marca"
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  value={reemplazoModelo}
                  onChange={(e) => setReemplazoModelo(e.target.value)}
                  placeholder="Modelo"
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  value={reemplazoSerie}
                  onChange={(e) => setReemplazoSerie(e.target.value)}
                  placeholder="No. Serie"
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={reemplazoCondicion}
                  onChange={(e) => setReemplazoCondicion(e.target.value)}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                >
                  {CONDICIONES_USO.map(c => (
                    <option key={c} value={c}>Condición: {c}</option>
                  ))}
                </select>
                <input
                  type="text"
                  value={reemplazoObservaciones}
                  onChange={(e) => setReemplazoObservaciones(e.target.value)}
                  placeholder="Observaciones del reemplazo"
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                />
              </div>
            </div>
          )}

          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Confirmar movimiento</span>
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}
