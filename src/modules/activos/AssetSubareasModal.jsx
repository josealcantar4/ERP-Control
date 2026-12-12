/**
 * Modal de gestión de sub-áreas opcionales exclusivas del módulo Inventario de Activos.
 * Lee las sedes y áreas globales sin modificarlas.
 */

import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Layers, Plus, Trash2, Loader2, Lock } from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import { activosService, isAssetAdmin, canUserManageSubarea, normalizeAssetStr } from './activosService';
import { playSuccessSound, FloatingInput } from '../../shared';

export function AssetSubareasModal({
  isOpen,
  onClose,
  subareas = [],
  sedesList = [],
  areasList = [],
  currentUser
}) {
  const { shouldRender, isClosing } = useModalAnimation({ isOpen, onClose });
  const isAdmin = isAssetAdmin(currentUser);

  const [selectedSede, setSelectedSede] = useState(currentUser?.sede || '');
  const [selectedArea, setSelectedArea] = useState('');
  const [nombreSubarea, setNombreSubarea] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setSelectedSede((prev) => (isAdmin ? (prev || currentUser?.sede || sedesList[0]?.nombre || '') : (currentUser?.sede || '')));
      setSelectedArea((prev) => (isAdmin ? prev : (currentUser?.area || '')));
      setErrorMsg('');
    }
  }, [isOpen, isAdmin, currentUser?.sede, currentUser?.area, sedesList]);

  const availableAreasForSede = useMemo(() => {
    const sedeObj = sedesList.find(s => normalizeAssetStr(s.nombre) === normalizeAssetStr(selectedSede));
    const configured = Array.isArray(sedeObj?.areas) ? sedeObj.areas : [];
    if (configured.length > 0) {
      return configured.map((ref) => {
        const found = areasList.find(a => a.id === ref || normalizeAssetStr(a.nombre) === normalizeAssetStr(ref));
        return found ? found.nombre : ref;
      });
    }
    return areasList.map(a => a.nombre);
  }, [selectedSede, sedesList, areasList]);

  if (!shouldRender) return null;

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!nombreSubarea.trim() || !selectedSede || isSaving) return;
    setErrorMsg('');
    setIsSaving(true);
    try {
      const sedeObj = sedesList.find(s => normalizeAssetStr(s.nombre) === normalizeAssetStr(selectedSede));
      const areaObj = areasList.find(a => normalizeAssetStr(a.nombre) === normalizeAssetStr(selectedArea));
      await activosService.createSubarea(
        {
          nombre: nombreSubarea.trim(),
          sede: selectedSede,
          sedeId: sedeObj?.id || '',
          area: selectedArea,
          areaId: areaObj?.id || ''
        },
        currentUser
      );
      playSuccessSound();
      setNombreSubarea('');
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo crear la sub-área.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (sub) => {
    if (isSaving) return;
    setErrorMsg('');
    setIsSaving(true);
    try {
      await activosService.deleteSubarea(sub.id, currentUser);
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo eliminar la sub-área.');
    } finally {
      setIsSaving(false);
    }
  };

  return createPortal(
    <div
      className={`fixed inset-0 z-[125] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs transition-opacity duration-200 ${
        isClosing ? 'opacity-0' : 'opacity-100'
      }`}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[85dvh] transition-all duration-200 ${
          isClosing ? 'scale-95 opacity-0' : 'scale-100 opacity-100'
        }`}
      >
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center">
              <Layers className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Sub-áreas de Activos</h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Subdivisiones opcionales solo para este módulo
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

        <div className="p-5 space-y-4 overflow-y-auto">
          <form onSubmit={handleCreate} className="space-y-2.5 bg-slate-50 dark:bg-slate-800/40 p-3.5 rounded-2xl border border-slate-200/80 dark:border-slate-800">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">Sede</label>
                <select
                  value={selectedSede}
                  disabled={!isAdmin}
                  onChange={(e) => {
                    setSelectedSede(e.target.value);
                    setSelectedArea('');
                  }}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2 text-xs text-slate-900 dark:text-white disabled:opacity-70"
                >
                  {isAdmin ? (
                    sedesList.map(s => (
                      <option key={s.id} value={s.nombre}>{s.nombre}</option>
                    ))
                  ) : (
                    <option value={currentUser?.sede}>{currentUser?.sede}</option>
                  )}
                </select>
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">Área {!isAdmin ? '' : '(opcional)'}</label>
                <select
                  value={isAdmin ? selectedArea : (currentUser?.area || '')}
                  disabled={!isAdmin}
                  onChange={(e) => setSelectedArea(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2 text-xs text-slate-900 dark:text-white disabled:opacity-70"
                >
                  {isAdmin ? (
                    <>
                      <option value="">General / Toda la sede</option>
                      {availableAreasForSede.map((aName) => (
                        <option key={aName} value={aName}>{aName}</option>
                      ))}
                    </>
                  ) : (
                    <option value={currentUser?.area || ''}>
                      {currentUser?.area || 'General / Toda la sede'}
                    </option>
                  )}
                </select>
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <FloatingInput
                label="Nombre de la sub-área"
                value={nombreSubarea}
                onChange={(e) => setNombreSubarea(e.target.value)}
                placeholder="Ej. Caja 1, Mostrador, Almacén..."
                maxLength={50}
              />
              <button
                type="submit"
                disabled={!nombreSubarea.trim() || !selectedSede || isSaving}
                className="px-4 py-3 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
              >
                {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                <span>Crear</span>
              </button>
            </div>
          </form>

          {errorMsg && (
            <p className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-xl px-3 py-2">
              {errorMsg}
            </p>
          )}

          <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
            {subareas.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-400">
                No hay sub-áreas registradas aún.
              </div>
            ) : (
              subareas.map((sub) => {
                const canManage = canUserManageSubarea(sub, currentUser);
                return (
                  <div key={sub.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-white dark:bg-slate-900">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
                        {sub.nombre}
                      </p>
                      <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                        {sub.sede}{sub.area ? ` • ${sub.area}` : ' • General'}
                      </p>
                    </div>
                    {canManage ? (
                      <button
                        type="button"
                        onClick={() => handleDelete(sub)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-red-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        title="Eliminar sub-área"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <Lock className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
