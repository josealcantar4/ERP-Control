/**
 * Modal de gestión de plantillas dinámicas de componentes para grupos de Inventario de Activos.
 * Permite crear, editar y eliminar plantillas rápidas reutilizables con soporte offline.
 */

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Layers,
  Plus,
  Edit2,
  Trash2,
  Check,
  Loader2,
  Lock
} from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import { FloatingInput, playSuccessSound } from '../../shared';
import { activosService, canUserManagePlantilla } from './activosService';

function createEmptyTemplateComponent() {
  return {
    id: `tplc-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    nombre: '',
    marca: '',
    modelo: '',
    numeroSerie: '',
    observaciones: ''
  };
}

function isTemplateComponentCompletelyEmpty(comp) {
  if (!comp) return true;
  return (
    !String(comp.nombre || '').trim() &&
    !String(comp.marca || '').trim() &&
    !String(comp.modelo || '').trim() &&
    !String(comp.numeroSerie || '').trim() &&
    !String(comp.observaciones || '').trim()
  );
}

export function AssetPlantillasModal({
  isOpen,
  onClose,
  plantillas = [],
  currentUser,
  prefill = null,
  onApplyTemplate = null
}) {
  const { shouldRender, isClosing } = useModalAnimation({ isOpen, onClose });

  const [editingId, setEditingId] = useState(null);
  const [nombre, setNombre] = useState('');
  const [componentes, setComponentes] = useState([createEmptyTemplateComponent()]);
  const [errorMsg, setErrorMsg] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setEditingId(null);
    if (prefill && Array.isArray(prefill.componentes) && prefill.componentes.length > 0) {
      setNombre(String(prefill.nombre || '').trim());
      setComponentes(
        prefill.componentes.map((c) => ({
          id: c.id || `tplc-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          nombre: c.nombre || '',
          marca: c.marca || '',
          modelo: c.modelo || '',
          numeroSerie: c.numeroSerie || '',
          observaciones: c.observaciones || ''
        }))
      );
    } else {
      setNombre('');
      setComponentes([createEmptyTemplateComponent()]);
    }
  }, [isOpen, prefill]);

  if (!shouldRender) return null;

  const resetEditor = () => {
    setEditingId(null);
    setNombre('');
    setComponentes([createEmptyTemplateComponent()]);
    setErrorMsg('');
  };

  const handleStartEdit = (tpl) => {
    setErrorMsg('');
    setEditingId(tpl.id);
    setNombre(tpl.nombre || '');
    setComponentes(
      Array.isArray(tpl.componentes) && tpl.componentes.length > 0
        ? tpl.componentes.map((c) => ({ ...c, id: c.id || `tplc-${Date.now()}-${Math.random().toString(36).substring(2, 6)}` }))
        : [createEmptyTemplateComponent()]
    );
  };

  const handleAddPiece = () => {
    if (componentes.some(isTemplateComponentCompletelyEmpty)) {
      setErrorMsg('Completa o elimina la pieza vacía antes de agregar otra.');
      return;
    }
    setErrorMsg('');
    setComponentes((prev) => [...prev, createEmptyTemplateComponent()]);
  };

  const handleUpdatePiece = (idx, field, val) => {
    setComponentes((prev) => prev.map((c, i) => (i === idx ? { ...c, [field]: val } : c)));
  };

  const handleRemovePiece = (idx) => {
    setErrorMsg('');
    if (componentes.length <= 1) {
      setComponentes([createEmptyTemplateComponent()]);
      return;
    }
    setComponentes((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (isSaving) return;
    setErrorMsg('');

    const cleanNombre = nombre.trim();
    if (!cleanNombre) {
      setErrorMsg('Ingresa un nombre para la plantilla.');
      return;
    }

    const validComps = componentes.filter((c) => String(c.nombre || '').trim());
    if (validComps.length === 0) {
      setErrorMsg('Agrega al menos una pieza con nombre a la plantilla.');
      return;
    }
    if (validComps.length !== componentes.length) {
      setErrorMsg('Todas las piezas agregadas deben tener un nombre (o elimina las vacías).');
      return;
    }

    setIsSaving(true);
    try {
      let saved;
      if (editingId) {
        saved = await activosService.updatePlantilla(
          editingId,
          { nombre: cleanNombre, componentes: validComps },
          currentUser
        );
      } else {
        saved = await activosService.createPlantilla(
          { nombre: cleanNombre, componentes: validComps },
          currentUser
        );
      }
      playSuccessSound();
      if (prefill && onApplyTemplate && saved) {
        onApplyTemplate(saved);
      }
      resetEditor();
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo guardar la plantilla.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (tpl) => {
    if (isSaving) return;
    setErrorMsg('');
    setIsSaving(true);
    try {
      await activosService.deletePlantilla(tpl.id, currentUser);
      if (editingId === tpl.id) {
        resetEditor();
      }
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo eliminar la plantilla.');
    } finally {
      setIsSaving(false);
    }
  };

  return createPortal(
    <div
      className={`fixed inset-0 z-[128] flex items-center justify-center p-3 sm:p-4 bg-slate-950/60 backdrop-blur-xs transition-opacity duration-200 ${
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
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center">
              <Layers className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Plantillas Rápidas de Grupo
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Crea, edita o elimina juegos de piezas reutilizables (editable por creador o Administrador)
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

        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
          {errorMsg && (
            <p className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-xl px-3.5 py-2">
              {errorMsg}
            </p>
          )}

          {/* Formulario crear / editar plantilla */}
          <form
            onSubmit={handleSave}
            className="p-4 rounded-2xl bg-slate-50/90 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-slate-800 dark:text-slate-100">
                {editingId ? 'Editar plantilla' : 'Nueva plantilla de componentes'}
              </h4>
              {editingId && (
                <button
                  type="button"
                  onClick={resetEditor}
                  className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 underline cursor-pointer"
                >
                  Cancelar edición
                </button>
              )}
            </div>

            <div className="pt-0.5">
              <FloatingInput
                label="Nombre de la plantilla"
                required
                suppressAutofillBar
                value={nombre}
                onChange={(e) => setNombre(e.target.value)}
                placeholder="Ej. Punto de Venta, Kit Cámaras, Estación..."
                maxLength={50}
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Piezas incluidas ({componentes.length})
                </span>
                <button
                  type="button"
                  onClick={handleAddPiece}
                  className="px-2.5 py-1 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>Pieza</span>
                </button>
              </div>

              <div className="space-y-2.5">
                {componentes.map((comp, idx) => (
                  <div
                    key={comp.id || idx}
                    className="p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 space-y-2"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono font-bold text-slate-400 w-5 shrink-0">
                        {idx + 1}.
                      </span>
                      <FloatingInput
                        label="Nombre de la pieza"
                        required
                        suppressAutofillBar
                        value={comp.nombre}
                        onChange={(e) => handleUpdatePiece(idx, 'nombre', e.target.value)}
                        placeholder="Ej. PC AIO, Teclado, Monitor..."
                      />
                      <button
                        type="button"
                        onClick={() => handleRemovePiece(idx)}
                        className="p-2 rounded-xl text-slate-400 hover:text-red-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0 transition-colors"
                        title="Quitar pieza"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pl-7">
                      <FloatingInput
                        label="Marca (opc.)"
                        suppressAutofillBar
                        value={comp.marca || ''}
                        onChange={(e) => handleUpdatePiece(idx, 'marca', e.target.value)}
                        placeholder="Ej. HP"
                      />
                      <FloatingInput
                        label="Modelo (opc.)"
                        suppressAutofillBar
                        value={comp.modelo || ''}
                        onChange={(e) => handleUpdatePiece(idx, 'modelo', e.target.value)}
                        placeholder="Modelo"
                      />
                      <FloatingInput
                        label="Serie (opc.)"
                        suppressAutofillBar
                        value={comp.numeroSerie || ''}
                        onChange={(e) => handleUpdatePiece(idx, 'numeroSerie', e.target.value)}
                        placeholder="Serie"
                        className="font-mono"
                      />
                    </div>
                    <div className="pl-7 pt-0.5">
                      <FloatingInput
                        label="Notas (opc.)"
                        multiline
                        suppressAutofillBar
                        rows={2}
                        value={comp.observaciones || ''}
                        onChange={(e) => handleUpdatePiece(idx, 'observaciones', e.target.value)}
                        placeholder="Observaciones o notas de esta pieza"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-end pt-1">
              <button
                type="submit"
                disabled={isSaving}
                className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                <span>{editingId ? 'Guardar cambios' : 'Guardar plantilla'}</span>
              </button>
            </div>
          </form>

          {/* Listado de plantillas guardadas */}
          <div className="space-y-2">
            <h4 className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider px-1">
              Plantillas disponibles ({plantillas.length})
            </h4>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
              {plantillas.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-400">
                  No hay plantillas registradas todavía.
                </div>
              ) : (
                plantillas.map((tpl) => {
                  const canManage = canUserManagePlantilla(tpl, currentUser);
                  const pieceNames = (tpl.componentes || []).map((c) => c.nombre).filter(Boolean).join(', ');
                  return (
                    <div
                      key={tpl.id}
                      className="px-3.5 py-3 flex items-center justify-between gap-3 bg-white dark:bg-slate-900"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                            {tpl.nombre}
                          </p>
                          <span className="text-[10px] font-mono text-slate-400 shrink-0">
                            ({tpl.componentes?.length || 0} pzas)
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          {pieceNames || 'Sin piezas'}
                        </p>
                        <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">
                          {tpl.isDefault ? 'Plantilla base del sistema' : `Creada por: ${tpl.createdByNombre || tpl.createdBy || 'Usuario'}`}
                        </p>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {onApplyTemplate && (
                          <button
                            type="button"
                            onClick={() => {
                              onApplyTemplate(tpl);
                              onClose();
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold cursor-pointer mr-1"
                          >
                            Usar
                          </button>
                        )}
                        {canManage ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleStartEdit(tpl)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              title="Editar plantilla"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(tpl)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-red-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              title="Eliminar plantilla"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        ) : (
                          <Lock className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" title="Solo creador o Administrador" />
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
