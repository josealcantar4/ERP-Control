/**
 * Modal de gestión de sub-áreas opcionales exclusivas del módulo Inventario de Activos.
 * Lee las sedes y áreas globales sin modificarlas.
 */

import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Layers, Plus, Trash2, Loader2, Lock, Edit2, Check } from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import {
  activosService,
  isAssetAdmin,
  canUserManageSubarea,
  canUserEditSubarea,
  normalizeAssetStr
} from './activosService';
import { playSuccessSound, FloatingInput } from '../../shared';

function getAreasForSedeName(sedeName, sedesList = [], areasList = [], extraAreas = []) {
  const sedeObj = sedesList.find(s => normalizeAssetStr(s.nombre) === normalizeAssetStr(sedeName));
  const configured = Array.isArray(sedeObj?.areas) ? sedeObj.areas : [];
  const baseList = configured.length > 0
    ? configured.map((ref) => {
        const found = areasList.find(a => a.id === ref || normalizeAssetStr(a.nombre) === normalizeAssetStr(ref));
        return found ? found.nombre : ref;
      })
    : areasList.map(a => a.nombre);

  const merged = [...baseList];
  extraAreas.forEach((extra) => {
    const trimmed = String(extra || '').trim();
    if (trimmed && !merged.some(a => normalizeAssetStr(a) === normalizeAssetStr(trimmed))) {
      merged.push(trimmed);
    }
  });
  return merged;
}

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
  const [selectedArea, setSelectedArea] = useState(null);
  const [nombreSubarea, setNombreSubarea] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [editNombre, setEditNombre] = useState('');
  const [editSede, setEditSede] = useState('');
  const [editArea, setEditArea] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setSelectedSede((prev) => (isAdmin ? (prev || currentUser?.sede || sedesList[0]?.nombre || '') : (currentUser?.sede || '')));
      setSelectedArea((prev) => (prev === null ? (currentUser?.area || '') : prev));
      setEditingId(null);
      setErrorMsg('');
    }
  }, [isOpen, isAdmin, currentUser?.sede, currentUser?.area, sedesList]);

  const availableAreasForSede = useMemo(() => {
    return getAreasForSedeName(
      selectedSede,
      sedesList,
      areasList,
      !isAdmin && currentUser?.area ? [currentUser.area] : []
    );
  }, [selectedSede, sedesList, areasList, isAdmin, currentUser?.area]);

  const availableAreasForEditSede = useMemo(() => {
    return getAreasForSedeName(editSede, sedesList, areasList, editArea ? [editArea] : []);
  }, [editSede, sedesList, areasList, editArea]);

  if (!shouldRender) return null;

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!nombreSubarea.trim() || !selectedSede || isSaving) return;
    setErrorMsg('');
    setIsSaving(true);
    try {
      const effectiveArea = selectedArea ?? '';
      const sedeObj = sedesList.find(s => normalizeAssetStr(s.nombre) === normalizeAssetStr(selectedSede));
      const areaObj = areasList.find(a => normalizeAssetStr(a.nombre) === normalizeAssetStr(effectiveArea));
      await activosService.createSubarea(
        {
          nombre: nombreSubarea.trim(),
          sede: selectedSede,
          sedeId: sedeObj?.id || '',
          area: effectiveArea,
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
      if (editingId === sub.id) setEditingId(null);
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo eliminar la sub-área.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleStartEdit = (sub) => {
    if (!canUserEditSubarea(sub, currentUser) || isSaving) return;
    setErrorMsg('');
    setEditingId(sub.id);
    setEditNombre(sub.nombre || '');
    setEditSede(sub.sede || sedesList[0]?.nombre || '');
    setEditArea(sub.area || '');
  };

  const handleSaveEdit = async (subId) => {
    if (!editNombre.trim() || !editSede || isSaving) return;
    setErrorMsg('');
    setIsSaving(true);
    try {
      const sedeObj = sedesList.find(s => normalizeAssetStr(s.nombre) === normalizeAssetStr(editSede));
      const areaObj = areasList.find(a => normalizeAssetStr(a.nombre) === normalizeAssetStr(editArea));
      await activosService.updateSubarea(
        subId,
        {
          nombre: editNombre.trim(),
          sede: editSede,
          sedeId: sedeObj?.id || '',
          area: editArea,
          areaId: areaObj?.id || ''
        },
        currentUser
      );
      playSuccessSound();
      setEditingId(null);
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo actualizar la sub-área.');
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
                <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">Área (opcional)</label>
                <select
                  value={selectedArea ?? ''}
                  onChange={(e) => setSelectedArea(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                >
                  <option value="">General / Toda la sede</option>
                  {availableAreasForSede.map((aName) => (
                    <option key={aName} value={aName}>{aName}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <FloatingInput
                label="Nombre de la sub-área"
                suppressAutofillBar
                enterKeyHint="send"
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
                const canDelete = canUserManageSubarea(sub, currentUser);
                const canEdit = canUserEditSubarea(sub, currentUser);
                const isEditingRow = editingId === sub.id;

                if (isEditingRow) {
                  return (
                    <div key={sub.id} className="p-3.5 space-y-2.5 bg-slate-50/90 dark:bg-slate-800/40">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                            Sede
                          </label>
                          <select
                            value={editSede}
                            onChange={(e) => {
                              const nextSede = e.target.value;
                              setEditSede(nextSede);
                              const nextAreas = getAreasForSedeName(nextSede, sedesList, areasList);
                              if (editArea && !nextAreas.some(a => normalizeAssetStr(a) === normalizeAssetStr(editArea))) {
                                setEditArea('');
                              }
                            }}
                            className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                          >
                            {sedesList.map(s => (
                              <option key={s.id} value={s.nombre}>{s.nombre}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                            Área
                          </label>
                          <select
                            value={editArea}
                            onChange={(e) => setEditArea(e.target.value)}
                            className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                          >
                            <option value="">General / Toda la sede</option>
                            {availableAreasForEditSede.map((aName) => (
                              <option key={aName} value={aName}>{aName}</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 pt-0.5">
                        <FloatingInput
                          label="Nombre de la sub-área"
                          suppressAutofillBar
                          enterKeyHint="done"
                          value={editNombre}
                          onChange={(e) => setEditNombre(e.target.value)}
                          placeholder="Ej. Caja 1, Mostrador..."
                          maxLength={50}
                        />
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(sub.id)}
                          disabled={!editNombre.trim() || !editSede || isSaving}
                          className="p-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white cursor-pointer shrink-0 transition-colors"
                          title="Guardar cambios"
                        >
                          {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(null);
                            setErrorMsg('');
                          }}
                          disabled={isSaving}
                          className="p-2.5 rounded-xl bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 cursor-pointer shrink-0 transition-colors"
                          title="Cancelar edición"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                }

                return (
                  <div key={sub.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-white dark:bg-slate-900">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
                        {sub.nombre}
                      </p>
                      <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                        {sub.sede}
                        {' • '}
                        {sub.area ? (
                          sub.area
                        ) : (
                          <span className="text-amber-600 dark:text-amber-400 font-medium">
                            General / Sin área específica
                          </span>
                        )}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => handleStartEdit(sub)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          title="Editar sub-área"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {canDelete ? (
                        <button
                          type="button"
                          onClick={() => handleDelete(sub)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-red-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          title="Eliminar sub-área"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      ) : !canEdit ? (
                        <Lock className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
                      ) : null}
                    </div>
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
