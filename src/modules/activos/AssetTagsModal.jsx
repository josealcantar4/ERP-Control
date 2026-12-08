/**
 * Modal de gestión de etiquetas/categorías para el Inventario de Activos.
 * Solo permite editar o eliminar al usuario creador de la etiqueta o a un Administrador.
 */

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Tag, Plus, Edit2, Trash2, Check, Loader2, Lock } from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import { activosService, canUserManageTag } from './activosService';
import { playSuccessSound } from '../../shared';

export function AssetTagsModal({ isOpen, onClose, etiquetas = [], currentUser }) {
  const { shouldRender, isClosing } = useModalAnimation({ isOpen, onClose });
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [editingName, setEditingName] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  if (!shouldRender) return null;

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!newName.trim() || isSaving) return;
    setErrorMsg('');
    setIsSaving(true);
    try {
      await activosService.createEtiqueta(newName, currentUser);
      playSuccessSound();
      setNewName('');
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo crear la etiqueta.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveEdit = async (tag) => {
    if (!editingName.trim() || isSaving) return;
    setErrorMsg('');
    setIsSaving(true);
    try {
      await activosService.updateEtiqueta(tag.id, editingName, currentUser);
      playSuccessSound();
      setEditingId(null);
      setEditingName('');
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo actualizar la etiqueta.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (tag) => {
    if (isSaving) return;
    setErrorMsg('');
    setIsSaving(true);
    try {
      await activosService.deleteEtiqueta(tag.id, currentUser);
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo eliminar la etiqueta.');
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
              <Tag className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Etiquetas de Bienes</h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Modificables solo por su creador o Administrador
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
          <form onSubmit={handleCreate} className="flex gap-2">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Ej. Informático, Papelería, Gestión..."
              maxLength={40}
              className="flex-1 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-3.5 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
            />
            <button
              type="submit"
              disabled={!newName.trim() || isSaving}
              className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              <span>Agregar</span>
            </button>
          </form>

          {errorMsg && (
            <p className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-xl px-3 py-2">
              {errorMsg}
            </p>
          )}

          <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
            {etiquetas.map((tag) => {
              const canManage = canUserManageTag(tag, currentUser);
              const isEditing = editingId === tag.id;

              return (
                <div
                  key={tag.id}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-white dark:bg-slate-900"
                >
                  {isEditing ? (
                    <div className="flex-1 flex items-center gap-2">
                      <input
                        type="text"
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        className="flex-1 bg-slate-50 dark:bg-slate-800 border border-blue-400 rounded-lg px-2.5 py-1 text-xs text-slate-900 dark:text-white focus:outline-none"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveEdit(tag)}
                        className="p-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer"
                        title="Guardar"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => { setEditingId(null); setEditingName(''); }}
                        className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 hover:bg-slate-200 cursor-pointer"
                        title="Cancelar"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
                          {tag.nombre}
                        </p>
                        <p className="text-[10px] text-slate-400 dark:text-slate-500">
                          {tag.isDefault ? 'Etiqueta base del sistema' : `Creada por: ${tag.createdByNombre || tag.createdBy || 'Usuario'}`}
                        </p>
                      </div>

                      {canManage ? (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => { setEditingId(tag.id); setEditingName(tag.nombre); setErrorMsg(''); }}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            title="Editar etiqueta"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(tag)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-red-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            title="Eliminar etiqueta"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <Lock className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" title="Solo creador o Administrador" />
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
