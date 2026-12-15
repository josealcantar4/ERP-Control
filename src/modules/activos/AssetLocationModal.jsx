/**
 * Modal previo exclusivo para el Administrador: permite elegir Sede, Área y Sub-área opcional
 * antes de iniciar un registro individual o continuo en esa ubicación.
 */

import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, MapPin, Check, ArrowRight } from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import { FloatingInput } from '../../shared';
import { activosService, isAssetAdmin, normalizeAssetStr } from './activosService';

export function AssetLocationModal({
  isOpen,
  onClose,
  sedesList = [],
  areasList = [],
  subareas = [],
  initialLocation = null,
  currentUser,
  onConfirmLocation
}) {
  const { shouldRender, isClosing } = useModalAnimation({ isOpen, onClose });
  const isAdmin = isAssetAdmin(currentUser);

  const [sede, setSede] = useState('');
  const [area, setArea] = useState('');
  const [subarea, setSubarea] = useState('');
  const [continuousMode, setContinuousMode] = useState(true);
  const [isAddingSubarea, setIsAddingSubarea] = useState(false);
  const [quickNewSubarea, setQuickNewSubarea] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setIsAddingSubarea(false);
    setQuickNewSubarea('');
    setSede(initialLocation?.sede || currentUser?.sede || sedesList[0]?.nombre || '');
    setArea(initialLocation?.area || '');
    setSubarea(initialLocation?.subarea || '');
    setContinuousMode(initialLocation?.continuousMode !== undefined ? Boolean(initialLocation.continuousMode) : true);
  }, [isOpen, initialLocation, currentUser?.sede, sedesList]);

  const availableAreas = useMemo(() => {
    const sedeObj = sedesList.find(s => normalizeAssetStr(s.nombre) === normalizeAssetStr(sede));
    const configured = Array.isArray(sedeObj?.areas) ? sedeObj.areas : [];
    if (configured.length > 0) {
      return configured.map((ref) => {
        const found = areasList.find(a => a.id === ref || normalizeAssetStr(a.nombre) === normalizeAssetStr(ref));
        return found ? found.nombre : ref;
      });
    }
    return areasList.map(a => a.nombre);
  }, [sede, sedesList, areasList]);

  const availableSubareas = useMemo(() => {
    return subareas.filter(sb => {
      if (normalizeAssetStr(sb.sede) !== normalizeAssetStr(sede)) return false;
      return normalizeAssetStr(sb.area) === normalizeAssetStr(area);
    });
  }, [subareas, sede, area]);

  if (!shouldRender || !isAdmin) return null;

  const handleCreateQuickSubarea = async () => {
    if (!quickNewSubarea.trim()) {
      setErrorMsg('Escribe un nombre para la nueva sub-área.');
      return;
    }
    if (!sede) {
      setErrorMsg('Selecciona primero una sede.');
      return;
    }
    setErrorMsg('');
    try {
      const sedeObj = sedesList.find(s => normalizeAssetStr(s.nombre) === normalizeAssetStr(sede));
      const areaObj = areasList.find(a => normalizeAssetStr(a.nombre) === normalizeAssetStr(area));
      const created = await activosService.createSubarea(
        {
          nombre: quickNewSubarea.trim(),
          sede,
          sedeId: sedeObj?.id || '',
          area,
          areaId: areaObj?.id || ''
        },
        currentUser
      );
      setSubarea(created.nombre);
      setQuickNewSubarea('');
      setIsAddingSubarea(false);
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo crear la sub-área.');
    }
  };

  const handleContinue = (e) => {
    e.preventDefault();
    if (!sede) {
      setErrorMsg('Debes seleccionar una sede.');
      return;
    }
    const sedeObj = sedesList.find(s => normalizeAssetStr(s.nombre) === normalizeAssetStr(sede));
    const areaObj = areasList.find(a => normalizeAssetStr(a.nombre) === normalizeAssetStr(area));
    const subObj = availableSubareas.find(sb => normalizeAssetStr(sb.nombre) === normalizeAssetStr(subarea));

    onConfirmLocation?.({
      sede,
      sedeId: sedeObj?.id || '',
      area,
      areaId: areaObj?.id || '',
      subarea,
      subareaId: subObj?.id || '',
      continuousMode
    });
  };

  return createPortal(
    <div
      className={`fixed inset-0 z-[122] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs transition-opacity duration-200 ${
        isClosing ? 'opacity-0' : 'opacity-100'
      }`}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col transition-all duration-200 ${
          isClosing ? 'scale-95 opacity-0' : 'scale-100 opacity-100'
        }`}
      >
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-900 dark:bg-slate-800 text-white flex items-center justify-center">
              <MapPin className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                ¿Dónde vas a registrar?
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Define la ubicación para registrar uno o varios bienes seguidos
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

        <form onSubmit={handleContinue} className="p-5 space-y-4">
          {errorMsg && (
            <div className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-xl px-3 py-2">
              {errorMsg}
            </div>
          )}

          <div className="bg-slate-50/80 dark:bg-slate-800/40 p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3">
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                Sede *
              </label>
              <select
                value={sede}
                onChange={(e) => {
                  setSede(e.target.value);
                  setArea('');
                  setSubarea('');
                }}
                className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-white"
              >
                <option value="">— Escoge una sede —</option>
                {sedesList.map((s) => (
                  <option key={s.id} value={s.nombre}>{s.nombre}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                Área
              </label>
              <select
                value={area}
                onChange={(e) => {
                  setArea(e.target.value);
                  setSubarea('');
                }}
                className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-white"
              >
                <option value="">General / Toda la sede</option>
                {availableAreas.map((aName) => (
                  <option key={aName} value={aName}>{aName}</option>
                ))}
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                  Sub-área (opcional)
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddingSubarea(prev => !prev);
                    setErrorMsg('');
                  }}
                  className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  {isAddingSubarea ? 'Cancelar' : '+ Nueva'}
                </button>
              </div>
              {isAddingSubarea ? (
                <div className="flex items-center gap-2 pt-1">
                  <FloatingInput
                    label="Nueva sub-área"
                    suppressAutofillBar
                    enterKeyHint="done"
                    value={quickNewSubarea}
                    onChange={(e) => setQuickNewSubarea(e.target.value)}
                    placeholder="Ej. Caja 1, Mostrador..."
                    maxLength={50}
                  />
                  <button
                    type="button"
                    onClick={handleCreateQuickSubarea}
                    className="px-3.5 py-3 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer shrink-0 transition-colors"
                    title="Guardar sub-área"
                  >
                    <Check className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <select
                  value={subarea}
                  onChange={(e) => setSubarea(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-white"
                >
                  <option value="">Sin sub-área</option>
                  {availableSubareas.map((sb) => (
                    <option key={sb.id} value={sb.nombre}>{sb.nombre}</option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <label className="flex items-start gap-2.5 px-1 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={continuousMode}
              onChange={(e) => setContinuousMode(e.target.checked)}
              className="w-4 h-4 mt-0.5 rounded border-slate-300 text-blue-600 cursor-pointer"
            />
            <span className="text-xs text-slate-600 dark:text-slate-300 leading-snug">
              <strong className="text-slate-800 dark:text-slate-100 block">Registro continuo en esta ubicación</strong>
              Mantener esta Sede / Área / Sub-área para registrar varios bienes sin volver a elegirla.
            </span>
          </label>

          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <span>Continuar</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}
