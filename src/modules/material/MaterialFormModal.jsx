/**
 * Modal con formulario para registrar una nueva entrega o préstamo de material con especificación de responsable y vigencia.
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, Calendar, User, Package, Check, AlertCircle, PlusCircle, Building2, Tag, Minus, Plus, Search, Briefcase, RotateCcw } from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import { FloatingInput, MarqueeSearchInput, playSuccessSound } from '../../shared';

const normalizeSearchText = (str = '') =>
  String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

export function MaterialFormModal({
  isOpen,
  editingItem = null,
  tipos = [],
  personalList = [],
  areasList = [],
  onClose,
  onSave,
  onOpenManageTipos,
  onOpenManagePersonal
}) {
  const { shouldRender, cardRef, handleClose, handleBackdropClick, backdropClass, cardClass, cardStyle } = useModalAnimation({
    isOpen,
    onClose
  });

  const [formData, setFormData] = useState({
    tipoControl: '',
    personal: '',
    area: '',
    descripcion: '',
    cantidad: 1,
    fechaEntrega: new Date().toISOString().split('T')[0],
    requiereReemplazo: false,
    fechaReemplazo: '',
    estado: 'activo',
    notas: ''
  });

  const [selectedPerson, setSelectedPerson] = useState(null);
  const [personQuery, setPersonQuery] = useState('');
  const [isPersonSearchFocused, setIsPersonSearchFocused] = useState(false);
  const [isCantidadFocused, setIsCantidadFocused] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [cantidadRaw, setCantidadRaw] = useState('1');

  const personPickerRef = useRef(null);
  const wasOpenRef = useRef(false);
  const prevEditingIdRef = useRef(null);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      prevEditingIdRef.current = null;
      return;
    }

    const editingId = editingItem?.id || null;
    if (wasOpenRef.current && prevEditingIdRef.current === editingId) {
      return;
    }
    wasOpenRef.current = true;
    prevEditingIdRef.current = editingId;

    if (editingItem) {
      const targetName = (editingItem.personal || '').trim().toLowerCase();
      const matched = personalList.find(
        (p) => (p.nombre || '').trim().toLowerCase() === targetName
      );
      const resolvedArea = (matched?.area || editingItem.area || '').trim();

      if (matched) {
        setSelectedPerson(matched);
      } else if (editingItem.personal?.trim()) {
        setSelectedPerson({
          nombre: editingItem.personal.trim(),
          puesto: '',
          area: resolvedArea,
          isUnregistered: true
        });
      } else {
        setSelectedPerson(null);
      }

      setPersonQuery('');
      setIsPersonSearchFocused(false);
      setFormData({
        tipoControl: editingItem.tipoControl || '',
        personal: matched?.nombre || editingItem.personal || '',
        area: resolvedArea,
        descripcion: editingItem.descripcion || '',
        cantidad: editingItem.cantidad || 1,
        fechaEntrega: editingItem.fechaEntrega || new Date().toISOString().split('T')[0],
        requiereReemplazo: Boolean(editingItem.requiereReemplazo),
        fechaReemplazo: editingItem.fechaReemplazo || '',
        estado: editingItem.estado || 'activo',
        notas: editingItem.notas || ''
      });
      setCantidadRaw(String(editingItem.cantidad || 1));
    } else {
      setSelectedPerson(null);
      setPersonQuery('');
      setIsPersonSearchFocused(false);
      setFormData({
        tipoControl: tipos.length > 0 ? tipos[0].nombre : '',
        personal: '',
        area: '',
        descripcion: '',
        cantidad: 1,
        fechaEntrega: new Date().toISOString().split('T')[0],
        requiereReemplazo: false,
        fechaReemplazo: '',
        estado: 'activo',
        notas: ''
      });
      setCantidadRaw('1');
    }
    setErrorMsg('');
    setIsSubmitting(false);
  }, [isOpen, editingItem, tipos, personalList]);

  const filteredPersonal = useMemo(() => {
    const q = normalizeSearchText(personQuery);
    if (!q) return personalList;
    return personalList.filter((p) => {
      const n = normalizeSearchText(p.nombre);
      const pu = normalizeSearchText(p.puesto);
      const ar = normalizeSearchText(p.area);
      return n.includes(q) || pu.includes(q) || ar.includes(q);
    });
  }, [personalList, personQuery]);

  const handleSelectPerson = (person) => {
    setSelectedPerson(person);
    setPersonQuery('');
    setIsPersonSearchFocused(false);
    setFormData(prev => ({
      ...prev,
      personal: person.nombre,
      area: (person.area || '').trim()
    }));
    setErrorMsg('');
  };

  const handleResetPerson = () => {
    setSelectedPerson(null);
    setPersonQuery('');
    setIsPersonSearchFocused(true);
    setFormData(prev => ({
      ...prev,
      personal: '',
      area: ''
    }));
  };

  const showAreaFallbackSelect =
    personalList.length === 0 ||
    Boolean(selectedPerson && (selectedPerson.isUnregistered || !selectedPerson.area?.trim()));

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg('');

    if (!formData.tipoControl) {
      setErrorMsg('Selecciona un tipo de control (ej. Papelería, Informática).');
      return;
    }
    if (!formData.personal?.trim()) {
      setErrorMsg(
        personalList.length > 0
          ? 'Busca y selecciona de la lista a qué persona se le entrega el material.'
          : 'Indica a qué persona se le entrega el material.'
      );
      return;
    }
    if (!formData.area?.trim()) {
      setErrorMsg('Selecciona el área correspondiente de la persona.');
      return;
    }
    if (!formData.descripcion?.trim()) {
      setErrorMsg('Escribe la descripción de la herramienta o material.');
      return;
    }
    if (!formData.cantidad || Number(formData.cantidad) <= 0) {
      setErrorMsg('La cantidad entregada debe ser mayor a 0.');
      return;
    }
    if (!formData.fechaEntrega) {
      setErrorMsg('Indica la fecha de entrega.');
      return;
    }
    if (formData.requiereReemplazo && !formData.fechaReemplazo) {
      setErrorMsg('Has marcado que requiere reemplazo. Indica la fecha programada de cambio/revisión.');
      return;
    }

    try {
      setIsSubmitting(true);
      await onSave(formData);
      playSuccessSound();
      onClose();
    } catch (err) {
      setErrorMsg(err.message || 'Error al guardar la entrega de material.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!shouldRender) return null;

  const modalContent = (
    <div
      onClick={(e) => handleBackdropClick(e, !isSubmitting)}
      className={`fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-4 bg-slate-900/70 select-none overflow-y-auto overscroll-contain ${backdropClass}`}
    >
      <div
        ref={cardRef}
        style={cardStyle}
        className={`bg-white dark:bg-slate-900 rounded-3xl w-full max-w-lg shadow-2xl border border-slate-100 dark:border-slate-800 flex flex-col my-auto max-h-[calc(100dvh-1.5rem)] sm:max-h-[92dvh] overflow-hidden overscroll-contain ${cardClass}`}
      >
        
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-white dark:bg-slate-900 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-amber-50 dark:bg-transparent text-amber-600 dark:text-amber-400 flex items-center justify-center shadow-sm dark:border dark:border-amber-500/30">
              <Package className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 leading-tight">
                {editingItem ? 'Editar Entrega de Material' : 'Registrar Material Brindado'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Control de herramientas, papelería y equipo asignado al personal
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col overflow-hidden text-xs font-sans">
          
          <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 overscroll-contain">
          
          {errorMsg && (
            <div className="p-3 bg-red-50 border border-red-200/80 rounded-2xl text-red-700 flex items-start gap-2.5 animate-fade-in">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
              <span className="font-semibold text-xs leading-relaxed">{errorMsg}</span>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="font-semibold text-slate-700 dark:text-slate-300 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                Tipo de Control *
              </label>
              {onOpenManageTipos && (
                <button
                  type="button"
                  onClick={onOpenManageTipos}
                  className="text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                >
                  <PlusCircle className="w-3 h-3" />
                  <span>Gestionar Tipos</span>
                </button>
              )}
            </div>
            <select
              value={formData.tipoControl}
              onChange={(e) => setFormData({ ...formData, tipoControl: e.target.value })}
              className="w-full bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-2xl px-3.5 py-2.5 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:bg-white dark:focus:bg-slate-800 focus:border-blue-500 transition-colors"
            >
              <option value="">-- Seleccionar Tipo de Control --</option>
              {tipos.map((t) => (
                <option key={t.id} value={t.nombre}>{t.nombre}</option>
              ))}
            </select>
          </div>

          <div className="space-y-3">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="font-semibold text-slate-700 dark:text-slate-300 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  A quién se le brinda *
                </label>
                {onOpenManagePersonal && (
                  <button
                    type="button"
                    onClick={onOpenManagePersonal}
                    className="text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <PlusCircle className="w-3 h-3" />
                    <span>Persona</span>
                  </button>
                )}
              </div>

              {selectedPerson ? (
                <div className="p-3 bg-indigo-50/70 dark:bg-indigo-950/35 rounded-2xl border border-indigo-200/80 dark:border-indigo-500/30 flex items-center justify-between gap-3 animate-fade-in">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                        {selectedPerson.nombre}
                      </span>
                      {selectedPerson.isUnregistered && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30">
                          No registrada
                        </span>
                      )}
                    </div>
                    {(selectedPerson.puesto || selectedPerson.area || formData.area) && (
                      <div className="flex items-center gap-2 flex-wrap text-[11px]">
                        {selectedPerson.puesto && (
                          <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300">
                            <Briefcase className="w-3 h-3 text-slate-400 shrink-0" />
                            <span>{selectedPerson.puesto}</span>
                          </span>
                        )}
                        {(selectedPerson.area || formData.area) && (
                          <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 px-2 py-0.5 rounded-lg border border-emerald-200/80 dark:border-emerald-500/30">
                            <Building2 className="w-3 h-3 shrink-0" />
                            <span>{selectedPerson.area || formData.area}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={handleResetPerson}
                    className="p-1.5 sm:px-2.5 sm:py-1.5 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 rounded-xl transition-colors cursor-pointer shrink-0 flex items-center gap-1 text-[11px] font-semibold"
                    title="Cambiar persona"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Cambiar</span>
                  </button>
                </div>
              ) : personalList.length > 0 ? (
                <div
                  ref={personPickerRef}
                  onBlur={(e) => {
                    if (!personPickerRef.current?.contains(e.relatedTarget)) {
                      setIsPersonSearchFocused(false);
                    }
                  }}
                  className="relative z-40"
                >
                  <MarqueeSearchInput
                    name="material-recipient-lookup"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    label="Buscar persona por nombre, puesto o área"
                    placeholder="Escribe nombre, puesto o área..."
                    value={personQuery}
                    onChange={(e) => {
                      setPersonQuery(e.target.value);
                      setIsPersonSearchFocused(true);
                    }}
                    onFocus={() => setIsPersonSearchFocused(true)}
                    onClear={() => setPersonQuery('')}
                    icon={Search}
                  />

                  {(isPersonSearchFocused || personQuery.trim().length > 0) && (
                    <div className="absolute left-0 right-0 top-full mt-1.5 z-50 max-h-52 overflow-y-auto overscroll-contain space-y-1 p-1.5 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl shadow-slate-900/20 dark:shadow-black/60 animate-fade-in">
                      {filteredPersonal.length > 0 ? (
                        filteredPersonal.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => handleSelectPerson(p)}
                            className="w-full text-left p-2.5 rounded-xl hover:bg-slate-100/90 dark:hover:bg-slate-800/80 border border-transparent hover:border-slate-200 dark:hover:border-slate-700 transition-all flex items-center justify-between gap-2 group cursor-pointer"
                          >
                            <div className="min-w-0 flex-1">
                              <span className="text-xs font-bold text-slate-900 dark:text-slate-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 block truncate">
                                {p.nombre}
                              </span>
                              {(p.puesto || p.area) && (
                                <div className="flex items-center gap-2 flex-wrap text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                                  {p.puesto && (
                                    <span className="inline-flex items-center gap-1">
                                      <Briefcase className="w-2.5 h-2.5 text-slate-400 shrink-0" />
                                      <span>{p.puesto}</span>
                                    </span>
                                  )}
                                  {p.area && (
                                    <span className="inline-flex items-center gap-1 font-medium text-indigo-600 dark:text-indigo-400 bg-indigo-50/80 dark:bg-indigo-950/50 px-1.5 py-0.5 rounded-md border border-indigo-100 dark:border-indigo-500/30">
                                      <Building2 className="w-2.5 h-2.5 shrink-0" />
                                      <span>{p.area}</span>
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                            <Check className="w-3.5 h-3.5 text-slate-300 dark:text-slate-500 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 shrink-0" />
                          </button>
                        ))
                      ) : (
                        <div className="p-3 text-center space-y-1.5">
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            No se encontraron personas que coincidan con &ldquo;{personQuery}&rdquo;.
                          </p>
                          {onOpenManagePersonal && (
                            <button
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={onOpenManagePersonal}
                              className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                            >
                              <PlusCircle className="w-3 h-3" />
                              <span>Registrar nueva persona</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <FloatingInput
                  label="A quién se le brinda"
                  required
                  placeholder="Nombre de la persona"
                  value={formData.personal}
                  onChange={(e) => setFormData({ ...formData, personal: e.target.value })}
                />
              )}
            </div>

            {showAreaFallbackSelect && (
              <div className="animate-fade-in">
                <label className="font-semibold text-slate-700 dark:text-slate-300 uppercase tracking-wider text-[11px] mb-1 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  Área del Personal *
                </label>
                <select
                  value={formData.area}
                  onChange={(e) => setFormData({ ...formData, area: e.target.value })}
                  className="w-full bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-2xl px-3.5 py-2.5 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:bg-white dark:focus:bg-slate-800 focus:border-blue-500 transition-colors"
                >
                  <option value="">-- Seleccionar Área --</option>
                  {areasList.map((a) => (
                    <option key={a.id} value={a.nombre}>{a.nombre}</option>
                  ))}
                </select>
                {selectedPerson && !selectedPerson.isUnregistered && !selectedPerson.area?.trim() && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-1 pl-1">
                    Esta persona no tiene área habitual registrada en el directorio; selecciona el área para esta entrega.
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
            <div className="sm:col-span-2">
              <FloatingInput
                label="Herramienta / Material Entregado"
                required
                placeholder="Ej. Engrapadora industrial, Laptop Dell, Cúter..."
                value={formData.descripcion}
                onChange={(e) => setFormData({ ...formData, descripcion: e.target.value })}
              />
            </div>

            <div
              className={`relative flex items-center justify-between h-[42px] bg-white dark:bg-slate-900 rounded-2xl px-1.5 transition-all duration-200 ${
                isCantidadFocused
                  ? 'border-2 border-blue-500 shadow-sm'
                  : 'border border-slate-300 dark:border-slate-600 hover:border-slate-400 dark:hover:border-slate-500'
              }`}
            >
              <span
                className={`absolute left-3 top-0 -translate-y-1/2 bg-white dark:bg-slate-900 px-1 text-[10px] font-bold rounded-md pointer-events-none select-none z-10 transition-colors ${
                  isCantidadFocused
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Cantidad <span className="text-red-500 ml-0.5">*</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  const next = Math.max(1, (formData.cantidad || 1) - 1);
                  setFormData({ ...formData, cantidad: next });
                  setCantidadRaw(String(next));
                }}
                disabled={formData.cantidad <= 1}
                className="w-7 h-7 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 text-slate-700 dark:text-slate-300 flex items-center justify-center transition-colors cursor-pointer shrink-0"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={cantidadRaw}
                onFocus={() => setIsCantidadFocused(true)}
                onChange={(e) => {
                  const raw = e.target.value.replace(/[^0-9]/g, '');
                  setCantidadRaw(raw);
                  const parsed = parseInt(raw, 10);
                  if (!isNaN(parsed) && parsed >= 1) {
                    setFormData({ ...formData, cantidad: parsed });
                  }
                }}
                onBlur={() => {
                  setIsCantidadFocused(false);
                  const parsed = parseInt(cantidadRaw, 10);
                  const valid = !isNaN(parsed) && parsed >= 1 ? parsed : 1;
                  setFormData({ ...formData, cantidad: valid });
                  setCantidadRaw(String(valid));
                }}
                className="flex-1 min-w-0 bg-transparent px-1 text-slate-900 dark:text-slate-100 text-sm text-center outline-none font-mono font-bold"
              />
              <button
                type="button"
                onClick={() => {
                  const next = (formData.cantidad || 1) + 1;
                  setFormData({ ...formData, cantidad: next });
                  setCantidadRaw(String(next));
                }}
                className="w-7 h-7 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 flex items-center justify-center transition-colors cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div>
            <label className="font-semibold text-slate-700 dark:text-slate-300 uppercase tracking-wider text-[11px] mb-1 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-slate-500" />
              Fecha de Entrega *
            </label>
            <input
              type="date"
              value={formData.fechaEntrega}
              onChange={(e) => setFormData({ ...formData, fechaEntrega: e.target.value })}
              className="w-full bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-2xl px-3.5 py-2.5 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:bg-white dark:focus:bg-slate-800 focus:border-blue-500 font-mono"
            />
          </div>

          <div className="bg-slate-50/80 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/80 rounded-2xl p-3.5 space-y-3 transition-all">
            <label className="flex items-start gap-3 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={formData.requiereReemplazo}
                onChange={(e) => setFormData({ ...formData, requiereReemplazo: e.target.checked })}
                className="mt-0.5 w-4 h-4 text-blue-600 rounded border-slate-300 dark:border-slate-600 focus:ring-blue-500 cursor-pointer"
              />
              <div>
                <span className="font-bold text-slate-800 dark:text-white block text-xs">
                  Programar fecha de reemplazo o revisión periódica
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-300 block leading-tight mt-0.5">
                  El sistema generará alertas y notificaciones automáticas cuando se acerque o venza la fecha.
                </span>
              </div>
            </label>

            {formData.requiereReemplazo && (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-700 animate-fade-in space-y-1">
                <label className="block font-semibold text-slate-700 dark:text-slate-200 uppercase tracking-wider text-[10px]">
                  Fecha Programada de Reemplazo / Devolución *
                </label>
                <input
                  type="date"
                  required={formData.requiereReemplazo}
                  value={formData.fechaReemplazo}
                  onChange={(e) => setFormData({ ...formData, fechaReemplazo: e.target.value })}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-400 font-mono"
                />
              </div>
            )}
          </div>

          {editingItem && (
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 uppercase tracking-wider text-[11px] mb-1">
                Estado del Material
              </label>
              <select
                value={formData.estado}
                onChange={(e) => setFormData({ ...formData, estado: e.target.value })}
                className="w-full bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-2xl px-3.5 py-2.5 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:bg-white dark:focus:bg-slate-800 focus:border-blue-500"
              >
                <option value="activo">Activo / En uso por el personal</option>
                <option value="reemplazado">Reemplazado / Renovación Completada</option>
                <option value="devuelto">Devuelto al almacén / Dado de baja</option>
              </select>
            </div>
          )}

          <div>
            <FloatingInput
              label="Notas u Observaciones (Opcional)"
              multiline
              rows={2}
              placeholder="Número de serie, condición de entrega, accesorios incluidos..."
              value={formData.notas}
              onChange={(e) => setFormData({ ...formData, notas: e.target.value })}
            />
          </div>

          </div>

          <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/90 flex items-center justify-end gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleClose}
              disabled={isSubmitting}
              className="px-4 py-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 font-semibold rounded-2xl cursor-pointer transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-500 disabled:bg-slate-300 text-white font-bold rounded-2xl shadow-sm transition-all cursor-pointer flex items-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              <span>{editingItem ? 'Guardar Cambios' : 'Registrar Entrega'}</span>
            </button>
          </div>

        </form>

      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
