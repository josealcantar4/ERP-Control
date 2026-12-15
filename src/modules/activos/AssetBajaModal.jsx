/**
 * Modal paso a paso para registrar bajas parciales, totales o reemplazos de bienes y componentes.
 * Nunca elimina el registro: guarda fecha, usuario y motivo obligatorio en el historial.
 */

import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, AlertTriangle, Loader2, Check } from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import { activosService, CONDICIONES_USO, getAssetUnitComponents } from './activosService';
import { playSuccessSound, FloatingInput } from '../../shared';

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

  const isGroup = asset?.tipoRegistro === 'grupo' && Array.isArray(asset?.componentes) && asset.componentes.length > 0;
  const totalGrupos = Math.max(1, Number(asset?.cantidadInicial || 1));

  useEffect(() => {
    if (!isOpen || !asset) return;
    setErrorMsg('');
    setTipoBaja('solo_baja');
    setScopeTipo('bien');
    const singleGroup = Math.max(1, Number(asset.cantidadInicial || 1)) === 1;
    setJuegoNumero(singleGroup ? '1' : '');
    setComponenteId(singleGroup ? (asset.componentes?.[0]?.id || '') : '');
    setCantidadAfectada('1');
    setMotivo('');
    setReemplazoNombre(asset.nombre || '');
    setReemplazoMarca('');
    setReemplazoModelo('');
    setReemplazoSerie('');
    setReemplazoObservaciones('');
    setReemplazoCondicion('Nuevo');
  }, [isOpen, asset]);

  const activeGroupNum = juegoNumero ? Number(juegoNumero) : (totalGrupos === 1 ? 1 : null);

  const groupComponents = useMemo(() => {
    if (!isGroup || !asset || !activeGroupNum) return [];
    return getAssetUnitComponents(asset, activeGroupNum);
  }, [isGroup, asset, activeGroupNum]);

  if (!shouldRender || !asset) return null;

  const maxActivas = Math.max(0, Number(asset.cantidadActiva ?? asset.cantidadInicial ?? 0));
  const needsReplacementFields = tipoBaja === 'baja_y_reemplazo' || tipoBaja === 'solo_reemplazo';

  const handleSelectScope = (nextScope) => {
    setErrorMsg('');
    setScopeTipo(nextScope);
    if (nextScope === 'componente') {
      if (totalGrupos === 1) {
        setJuegoNumero('1');
        const comps = getAssetUnitComponents(asset, 1);
        setComponenteId((prev) => (comps.some(c => c.id === prev) ? prev : (comps[0]?.id || '')));
      } else {
        setJuegoNumero('');
        setComponenteId('');
      }
    }
  };

  const handleSelectGroupNum = (num) => {
    setErrorMsg('');
    setJuegoNumero(String(num));
    const comps = getAssetUnitComponents(asset, num);
    setComponenteId((prev) => (comps.some(c => c.id === prev) ? prev : ''));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSaving) return;
    setErrorMsg('');

    if (isGroup && scopeTipo === 'componente') {
      if (!activeGroupNum) {
        setErrorMsg('Selecciona primero a qué grupo pertenece el componente.');
        return;
      }
      if (!componenteId) {
        setErrorMsg(`Toca el componente del Grupo ${activeGroupNum} que deseas seleccionar.`);
        return;
      }
    }

    if (!motivo.trim()) {
      setErrorMsg('El motivo de la baja o reemplazo es obligatorio.');
      return;
    }

    const qty = Math.max(1, parseInt(cantidadAfectada || '1', 10) || 1);
    if (scopeTipo === 'bien' && tipoBaja !== 'solo_reemplazo' && qty > maxActivas) {
      setErrorMsg(
        `Solo hay ${maxActivas} ${isGroup ? 'grupo(s) activo(s)' : 'unidad(es) activa(s)'} disponible(s) para dar de baja.`
      );
      return;
    }

    const selectedComp = isGroup && scopeTipo === 'componente'
      ? (groupComponents.find(c => c.id === componenteId) || asset.componentes.find(c => c.id === componenteId))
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
          juegoNumero: activeGroupNum || null,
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

  const selectedCompObj = groupComponents.find(c => c.id === componenteId);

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
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between shrink-0">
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

          {/* Paso 1: Tipo de movimiento */}
          <div>
            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1.5">
              1. Tipo de movimiento *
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

          {/* Paso 2: ¿A qué aplica dentro del grupo? */}
          {isGroup && (
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1.5">
                2. ¿A qué aplica dentro del grupo?
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleSelectScope('bien')}
                  className={`py-2 px-3 rounded-xl border text-xs font-semibold cursor-pointer transition-all ${
                    scopeTipo === 'bien'
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Paquete completo
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectScope('componente')}
                  className={`py-2 px-3 rounded-xl border text-xs font-semibold cursor-pointer transition-all ${
                    scopeTipo === 'componente'
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Componente específico
                </button>
              </div>
            </div>
          )}

          {/* Paso 3: Selección de grupo (si hay más de 1) */}
          {isGroup && scopeTipo === 'componente' && totalGrupos > 1 && (
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1.5">
                3. ¿A qué grupo pertenece? *
              </label>
              <div className="flex flex-wrap gap-1.5">
                {Array.from({ length: totalGrupos }, (_, idx) => {
                  const num = idx + 1;
                  const active = activeGroupNum === num;
                  return (
                    <button
                      key={num}
                      type="button"
                      onClick={() => handleSelectGroupNum(num)}
                      className={`px-3 py-1.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                        active
                          ? 'bg-blue-600 border-blue-600 text-white shadow-xs'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      Grupo {num}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Paso 4: Tocar la pieza/componente específico de ese grupo */}
          {isGroup && scopeTipo === 'componente' && activeGroupNum && (
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1.5">
                {totalGrupos > 1 ? `4. Toca la pieza del Grupo ${activeGroupNum} *` : '3. Toca la pieza del grupo *'}
              </label>
              <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl overflow-hidden">
                {groupComponents.map((comp, idx) => {
                  const isSelected = comp.id === componenteId;
                  const specTxt = [
                    comp.marca,
                    comp.modelo,
                    comp.numeroSerie ? `S/N: ${comp.numeroSerie}` : ''
                  ]
                    .filter(Boolean)
                    .join(' • ');
                  return (
                    <button
                      key={comp.id || idx}
                      type="button"
                      onClick={() => {
                        setErrorMsg('');
                        setComponenteId(comp.id);
                      }}
                      className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-950 dark:text-blue-100'
                          : 'bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold truncate">
                          {idx + 1}. {comp.nombre}
                          {comp.estado === 'Dado de baja' && (
                            <span className="ml-1.5 text-[10px] font-semibold text-red-600 dark:text-red-400">
                              • Dado de baja
                            </span>
                          )}
                        </p>
                        {specTxt && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                            {specTxt}
                          </p>
                        )}
                      </div>
                      <span
                        className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border ${
                          isSelected
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {isSelected && <Check className="w-3 h-3" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Cantidad (parcial o total) */}
          {(scopeTipo === 'bien' && tipoBaja !== 'solo_reemplazo') && (
            <div className="grid grid-cols-2 gap-3 items-stretch pt-1">
              <FloatingInput
                type="number"
                required
                min={1}
                max={Math.max(1, maxActivas)}
                label={`Cantidad a dar de baja (máx. ${maxActivas})`}
                value={cantidadAfectada}
                onChange={(e) => setCantidadAfectada(e.target.value)}
                className="font-mono font-bold"
              />
              <button
                type="button"
                onClick={() => setCantidadAfectada(String(maxActivas))}
                className="px-3.5 py-3 rounded-2xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
              >
                Baja total ({maxActivas})
              </button>
            </div>
          )}

          {/* Motivo obligatorio */}
          <div className="pt-1">
            <FloatingInput
              label="Motivo de la baja o reemplazo"
              required
              multiline
              suppressAutofillBar
              rows={2}
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              placeholder="Ej. Daño eléctrico irreversible, pantalla rota, reemplazo por garantía..."
            />
          </div>

          {/* Datos del equipo o pieza de reemplazo */}
          {needsReplacementFields && (
            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700 space-y-3">
              <div>
                <p className="text-xs font-bold text-slate-800 dark:text-slate-100">
                  Datos del equipo o pieza de reemplazo
                </p>
                {isGroup && scopeTipo === 'componente' && activeGroupNum && selectedCompObj && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Actualizará <strong>{selectedCompObj.nombre}</strong> en el <strong>Grupo {activeGroupNum}</strong>.
                  </p>
                )}
              </div>

              {tipoBaja === 'baja_y_reemplazo' && scopeTipo === 'bien' && (
                <FloatingInput
                  label="Nombre del nuevo bien"
                  suppressAutofillBar
                  value={reemplazoNombre}
                  onChange={(e) => setReemplazoNombre(e.target.value)}
                  placeholder="Nombre del nuevo bien"
                />
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-0.5">
                <FloatingInput
                  label="Marca (opcional)"
                  suppressAutofillBar
                  value={reemplazoMarca}
                  onChange={(e) => setReemplazoMarca(e.target.value)}
                  placeholder="Marca"
                />
                <FloatingInput
                  label="Modelo (opcional)"
                  suppressAutofillBar
                  value={reemplazoModelo}
                  onChange={(e) => setReemplazoModelo(e.target.value)}
                  placeholder="Modelo"
                />
                <FloatingInput
                  label="No. de serie (opcional)"
                  suppressAutofillBar
                  value={reemplazoSerie}
                  onChange={(e) => setReemplazoSerie(e.target.value)}
                  placeholder="No. Serie"
                  className="font-mono"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-0.5 items-stretch">
                <div className="relative">
                  <span className="absolute top-0 left-3 -translate-y-1/2 bg-white dark:bg-slate-900 px-1.5 text-[10px] font-bold text-slate-600 dark:text-slate-400 rounded-md z-10 pointer-events-none select-none">
                    Condición de uso
                  </span>
                  <select
                    value={reemplazoCondicion}
                    onChange={(e) => setReemplazoCondicion(e.target.value)}
                    className="w-full h-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 focus:border-2 focus:border-blue-500 rounded-2xl px-3.5 py-3 text-xs text-slate-900 dark:text-white outline-none transition-all duration-200"
                  >
                    {CONDICIONES_USO.map(c => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <FloatingInput
                  label="Observaciones del reemplazo"
                  suppressAutofillBar
                  value={reemplazoObservaciones}
                  onChange={(e) => setReemplazoObservaciones(e.target.value)}
                  placeholder="Observaciones del reemplazo"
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
