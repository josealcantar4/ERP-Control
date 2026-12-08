/**
 * Modal compacto de creación y edición de bienes muebles (individuales o grupos/paquetes completos)
 * con botones -/+ de cantidad, etiqueta obligatoria sin preselección, registro continuo y soporte offline.
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Package,
  Layers,
  Plus,
  Minus,
  Trash2,
  Check,
  Loader2,
  Monitor,
  MapPin
} from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import {
  activosService,
  isAssetAdmin,
  normalizeAssetStr,
  CONDICIONES_USO
} from './activosService';
import { playSuccessSound } from '../../shared';
import { ModalDialog } from '../../shared/ModalDialog';

const POS_PRESET_COMPONENTS = [
  'PC AIO',
  'Teclado',
  'Mouse',
  'Cajón de dinero',
  'Impresora de tickets',
  'Escáner'
];

function createEmptyComponent() {
  return {
    id: `comp-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    nombre: '',
    cantidadPorGrupo: 1,
    marca: '',
    modelo: '',
    numeroSerie: '',
    observaciones: '',
    condicionUso: 'Instalado'
  };
}

export function AssetFormModal({
  isOpen,
  onClose,
  editingAsset = null,
  presetLocation = null,
  onRequestChangeLocation = null,
  sedesList = [],
  areasList = [],
  etiquetas = [],
  subareas = [],
  currentUser
}) {
  const attemptCloseRef = useRef(null);
  const { shouldRender, isClosing } = useModalAnimation({
    isOpen,
    onClose: () => attemptCloseRef.current?.()
  });
  const isAdmin = isAssetAdmin(currentUser);

  const [tipoRegistro, setTipoRegistro] = useState('individual');
  const [nombre, setNombre] = useState('');
  const [etiquetaId, setEtiquetaId] = useState('');
  const [sede, setSede] = useState('');
  const [area, setArea] = useState('');
  const [subarea, setSubarea] = useState('');
  const [quickNewSubarea, setQuickNewSubarea] = useState('');
  const [isAddingSubarea, setIsAddingSubarea] = useState(false);

  const [cantidadInicial, setCantidadInicial] = useState('1');
  const [condicionUso, setCondicionUso] = useState('Instalado');
  const [marca, setMarca] = useState('');
  const [modelo, setModelo] = useState('');
  const [numeroSerie, setNumeroSerie] = useState('');
  const [observaciones, setObservaciones] = useState('');
  const [componentes, setComponentes] = useState([]);

  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const formRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setSuccessMsg('');
    setIsAddingSubarea(false);
    setQuickNewSubarea('');
    setShowDiscardConfirm(false);

    if (editingAsset) {
      setTipoRegistro(editingAsset.tipoRegistro === 'grupo' ? 'grupo' : 'individual');
      setNombre(editingAsset.nombre || '');
      setEtiquetaId(editingAsset.etiquetaId || '');
      setSede(editingAsset.sede || currentUser?.sede || '');
      setArea(editingAsset.area || '');
      setSubarea(editingAsset.subarea || '');
      setCantidadInicial(String(editingAsset.cantidadInicial || 1));
      setCondicionUso(editingAsset.condicionUso || 'Instalado');
      setMarca(editingAsset.marca || '');
      setModelo(editingAsset.modelo || '');
      setNumeroSerie(editingAsset.numeroSerie || '');
      setObservaciones(editingAsset.observaciones || '');
      setComponentes(
        Array.isArray(editingAsset.componentes) && editingAsset.componentes.length > 0
          ? editingAsset.componentes.map(c => ({ ...c }))
          : []
      );
    } else {
      setTipoRegistro('individual');
      setNombre('');
      setEtiquetaId('');
      setSede(isAdmin ? (presetLocation?.sede || currentUser?.sede || sedesList[0]?.nombre || '') : (currentUser?.sede || ''));
      setArea(isAdmin ? (presetLocation?.area || '') : (currentUser?.area || ''));
      setSubarea(isAdmin ? (presetLocation?.subarea || '') : '');
      setCantidadInicial('1');
      setCondicionUso('Instalado');
      setMarca('');
      setModelo('');
      setNumeroSerie('');
      setObservaciones('');
      setComponentes([]);
    }
  }, [isOpen, editingAsset, presetLocation, currentUser, isAdmin, sedesList]);

  const availableSubareas = useMemo(() => {
    return subareas.filter(sub => {
      const sameSede = normalizeAssetStr(sub.sede) === normalizeAssetStr(sede);
      if (!sameSede) return false;
      if (!area) return true;
      return !sub.area || normalizeAssetStr(sub.area) === normalizeAssetStr(area);
    });
  }, [subareas, sede, area]);

  const hasUnsavedChanges = () => {
    const typingSubarea = isAddingSubarea && quickNewSubarea.trim() !== '';
    if (editingAsset) {
      const origTipo = editingAsset.tipoRegistro === 'grupo' ? 'grupo' : 'individual';
      const origComps = Array.isArray(editingAsset.componentes) ? editingAsset.componentes : [];
      return (
        tipoRegistro !== origTipo ||
        nombre !== (editingAsset.nombre || '') ||
        etiquetaId !== (editingAsset.etiquetaId || '') ||
        subarea !== (editingAsset.subarea || '') ||
        cantidadInicial !== String(editingAsset.cantidadInicial || 1) ||
        condicionUso !== (editingAsset.condicionUso || 'Instalado') ||
        marca !== (editingAsset.marca || '') ||
        modelo !== (editingAsset.modelo || '') ||
        numeroSerie !== (editingAsset.numeroSerie || '') ||
        observaciones !== (editingAsset.observaciones || '') ||
        typingSubarea ||
        JSON.stringify(componentes) !== JSON.stringify(origComps)
      );
    }
    return (
      tipoRegistro !== 'individual' ||
      nombre.trim() !== '' ||
      etiquetaId !== '' ||
      (!isAdmin && subarea !== '') ||
      cantidadInicial !== '1' ||
      condicionUso !== 'Instalado' ||
      marca.trim() !== '' ||
      modelo.trim() !== '' ||
      numeroSerie.trim() !== '' ||
      observaciones.trim() !== '' ||
      componentes.length > 0 ||
      typingSubarea
    );
  };

  const attemptClose = () => {
    if (isSaving || showDiscardConfirm) return;
    if (hasUnsavedChanges()) {
      setShowDiscardConfirm(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    attemptCloseRef.current = attemptClose;
  });

  if (!shouldRender) return null;

  const minQty = editingAsset ? Math.max(1, Number(editingAsset.cantidadBaja || 0)) : 1;
  const numericQty = Math.max(minQty, parseInt(cantidadInicial || String(minQty), 10) || minQty);

  const handleQtyStep = (delta) => {
    const next = Math.max(minQty, numericQty + delta);
    setCantidadInicial(String(next));
  };

  const handleApplyPosPreset = () => {
    if (!nombre.trim()) {
      setNombre('Punto de Venta Completo');
    }
    setTipoRegistro('grupo');
    setComponentes(
      POS_PRESET_COMPONENTS.map((compName) => ({
        ...createEmptyComponent(),
        nombre: compName,
        condicionUso
      }))
    );
  };

  const handleAddComponent = () => {
    setComponentes(prev => [...prev, { ...createEmptyComponent(), condicionUso }]);
  };

  const handleUpdateComponent = (idx, field, val) => {
    setComponentes(prev => prev.map((c, i) => (i === idx ? { ...c, [field]: val } : c)));
  };

  const handleRemoveComponent = (idx) => {
    setComponentes(prev => prev.filter((_, i) => i !== idx));
  };

  const handleCreateQuickSubarea = async () => {
    if (!quickNewSubarea.trim()) {
      setErrorMsg('Escribe el nombre de la sub-área.');
      return;
    }
    if (!sede) {
      setErrorMsg('La sede es obligatoria para crear una sub-área.');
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

  const resetFormForNext = () => {
    setTipoRegistro('individual');
    setNombre('');
    setEtiquetaId('');
    setCantidadInicial('1');
    setCondicionUso('Instalado');
    setMarca('');
    setModelo('');
    setNumeroSerie('');
    setObservaciones('');
    setComponentes([]);
    setIsAddingSubarea(false);
    setQuickNewSubarea('');
    if (!isAdmin) {
      setSubarea('');
    }
    if (formRef.current) {
      formRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSaving) return;
    setErrorMsg('');
    setSuccessMsg('');

    const rawQty = parseInt(cantidadInicial, 10);
    if (isNaN(rawQty) || rawQty < minQty) {
      setErrorMsg(`La cantidad mínima válida es ${minQty}.`);
      return;
    }
    if (!nombre.trim() || nombre.trim().length < 2) {
      setErrorMsg('Ingresa un nombre o descripción válido para el bien.');
      return;
    }
    if (!etiquetaId) {
      setErrorMsg('Debes escoger una etiqueta o categoría para el bien.');
      return;
    }
    const selectedTag = etiquetas.find(t => t.id === etiquetaId);
    if (!selectedTag) {
      setErrorMsg('La etiqueta seleccionada no es válida. Escoge una de la lista.');
      return;
    }
    if (!sede) {
      setErrorMsg('La sede es obligatoria.');
      return;
    }

    if (tipoRegistro === 'grupo') {
      const validComps = componentes.filter(c => c.nombre && c.nombre.trim());
      if (validComps.length === 0) {
        setErrorMsg('Agrega al menos un componente con nombre al grupo/paquete.');
        return;
      }
      if (validComps.length !== componentes.length) {
        setErrorMsg('Todos los componentes agregados deben tener un nombre (o elimina los vacíos).');
        return;
      }
    }

    const sedeObj = sedesList.find(s => normalizeAssetStr(s.nombre) === normalizeAssetStr(sede));
    const areaObj = areasList.find(a => normalizeAssetStr(a.nombre) === normalizeAssetStr(area));
    const subObj = availableSubareas.find(sb => normalizeAssetStr(sb.nombre) === normalizeAssetStr(subarea));

    setIsSaving(true);
    try {
      const payload = {
        tipoRegistro,
        nombre: nombre.trim(),
        etiquetaId: selectedTag.id,
        etiquetaNombre: selectedTag.nombre,
        sede,
        sedeId: sedeObj?.id || '',
        area,
        areaId: areaObj?.id || '',
        subarea,
        subareaId: subObj?.id || '',
        cantidadInicial: rawQty,
        estado: editingAsset ? editingAsset.estado : 'En buen estado',
        condicionUso,
        marca: marca.trim(),
        modelo: modelo.trim(),
        numeroSerie: numeroSerie.trim(),
        observaciones: observaciones.trim(),
        componentes: tipoRegistro === 'grupo' ? componentes : []
      };

      if (editingAsset) {
        await activosService.updateBien(editingAsset.id, payload, currentUser);
        playSuccessSound();
        onClose();
      } else {
        const created = await activosService.createBien(payload, currentUser);
        playSuccessSound();
        resetFormForNext();
        setSuccessMsg(`Bien ${created.codigoInventario} guardado correctamente.`);
      }
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo guardar el registro.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      {createPortal(
        <div
          className={`fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-4 bg-slate-950/60 backdrop-blur-xs transition-opacity duration-200 ${
            isClosing ? 'opacity-0' : 'opacity-100'
          }`}
          onClick={attemptClose}
        >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-2xl bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[92dvh] transition-all duration-200 ${
          isClosing ? 'scale-95 opacity-0' : 'scale-100 opacity-100'
        }`}
      >
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-900 dark:bg-slate-800 text-white flex items-center justify-center">
              <Package className="w-4.5 h-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {editingAsset ? `Editar Bien (${editingAsset.codigoInventario})` : 'Registrar Bien Mueble'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Estado inicial: En buen estado
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={attemptClose}
            className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center text-slate-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div ref={formRef} className="p-4 sm:p-5 space-y-3.5 overflow-y-auto flex-1 min-h-0">
          {errorMsg && (
            <div className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-xl px-3.5 py-2.5">
              {errorMsg}
            </div>
          )}

          {successMsg && (
            <div className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-xl px-3.5 py-2 flex items-center gap-2">
              <Check className="w-4 h-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Ubicación compacta según rol */}
          <div className="bg-slate-50/90 dark:bg-slate-800/40 px-3.5 py-2.5 rounded-2xl border border-slate-200/80 dark:border-slate-800">
            {isAdmin ? (
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                  <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">
                    <strong>{sede || 'Sin sede'}</strong>
                    {' • '}
                    {area || 'General / Toda la sede'}
                    {subarea ? ` • ${subarea}` : ''}
                  </span>
                </div>
                {onRequestChangeLocation && !editingAsset && (
                  <button
                    type="button"
                    onClick={() => onRequestChangeLocation({ sede, area, subarea })}
                    className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline shrink-0 cursor-pointer"
                  >
                    Cambiar ubicación
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                  <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">
                    <strong>{sede}</strong> • {area || 'General'}
                  </span>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      Sub-área (opcional)
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setIsAddingSubarea(prev => !prev);
                        setErrorMsg('');
                      }}
                      className="text-[10px] font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {isAddingSubarea ? 'Cancelar' : '+ Nueva'}
                    </button>
                  </div>
                  {isAddingSubarea ? (
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={quickNewSubarea}
                        onChange={(e) => setQuickNewSubarea(e.target.value)}
                        placeholder="Ej. Caja 1, Mostrador..."
                        maxLength={50}
                        className="flex-1 min-w-0 bg-white dark:bg-slate-900 border border-blue-400 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={handleCreateQuickSubarea}
                        className="px-2.5 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-semibold cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <select
                      value={subarea}
                      onChange={(e) => setSubarea(e.target.value)}
                      className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                    >
                      <option value="">Sin sub-área</option>
                      {availableSubareas.map((sb) => (
                        <option key={sb.id} value={sb.nombre}>{sb.nombre}</option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Tipo de registro */}
          <div className="grid grid-cols-2 gap-2 bg-slate-100 dark:bg-slate-800/70 p-1 rounded-2xl">
            <button
              type="button"
              onClick={() => setTipoRegistro('individual')}
              className={`py-2 px-3 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                tipoRegistro === 'individual'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800'
              }`}
            >
              Bien Individual / Lote
            </button>
            <button
              type="button"
              onClick={() => {
                setTipoRegistro('grupo');
                if (componentes.length === 0) {
                  setComponentes([createEmptyComponent()]);
                }
              }}
              className={`py-2 px-3 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                tipoRegistro === 'grupo'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800'
              }`}
            >
              Grupo / Paquete Completo
            </button>
          </div>

          {/* Nombre, Cantidad (- / +) y Etiqueta obligatoria */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-5">
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                Nombre del bien o grupo *
              </label>
              <input
                type="text"
                value={nombre}
                onChange={(e) => setNombre(e.target.value)}
                placeholder={tipoRegistro === 'grupo' ? 'Ej. Punto de Venta Completo' : 'Ej. Contador de billetes'}
                className="w-full bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
              />
            </div>

            <div className="sm:col-span-3">
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                Cantidad *
              </label>
              <div className="flex items-stretch bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => handleQtyStep(-1)}
                  disabled={numericQty <= minQty}
                  className="px-2.5 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 disabled:opacity-35 cursor-pointer"
                  aria-label="Disminuir cantidad"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <input
                  type="number"
                  min={minQty}
                  value={cantidadInicial}
                  onChange={(e) => setCantidadInicial(e.target.value)}
                  className="w-full min-w-0 bg-transparent text-center py-2 text-xs font-mono font-bold text-slate-900 dark:text-white focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleQtyStep(1)}
                  className="px-2.5 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 cursor-pointer"
                  aria-label="Aumentar cantidad"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="sm:col-span-4">
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                Etiqueta / Categoría *
              </label>
              <select
                value={etiquetaId}
                onChange={(e) => setEtiquetaId(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
              >
                <option value="">— Escoge una etiqueta / Categoría —</option>
                {etiquetas.map((t) => (
                  <option key={t.id} value={t.id}>{t.nombre}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Situación operativa y ficha técnica */}
          <div className="space-y-3">
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1.5">
                Situación operativa del equipo *
              </label>
              <div className="grid grid-cols-3 gap-2">
                {CONDICIONES_USO.map((cond) => (
                  <button
                    key={cond}
                    type="button"
                    onClick={() => setCondicionUso(cond)}
                    className={`py-2 px-3 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                      condicionUso === cond
                        ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {cond}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                  Marca (opcional)
                </label>
                <input
                  type="text"
                  value={marca}
                  onChange={(e) => setMarca(e.target.value)}
                  placeholder="Ej. HP"
                  className="w-full bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                  Modelo (opcional)
                </label>
                <input
                  type="text"
                  value={modelo}
                  onChange={(e) => setModelo(e.target.value)}
                  placeholder="Ej. AIO G27-847-H4FBH"
                  className="w-full bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                  No. de serie (opcional)
                </label>
                <input
                  type="text"
                  value={numeroSerie}
                  onChange={(e) => setNumeroSerie(e.target.value)}
                  placeholder="Ej. HYTUJG749HN"
                  className="w-full bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                Observaciones y notas (aparece en la etiqueta)
              </label>
              <textarea
                rows={2}
                value={observaciones}
                onChange={(e) => setObservaciones(e.target.value)}
                placeholder="Ej. RAYADA CON MARCADOR EN TODO EL CUERPO"
                className="w-full bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 resize-none"
              />
            </div>
          </div>

          {/* Componentes del grupo */}
          {tipoRegistro === 'grupo' && (
            <div className="space-y-2.5 border-t border-slate-100 dark:border-slate-800 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-slate-500" />
                    <span>Componentes incluidos por cada unidad</span>
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Ej. Para 6 Puntos de Venta, define las piezas que incluye cada juego.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleApplyPosPreset}
                    className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <Monitor className="w-3 h-3" />
                    <span>Plantilla Punto de Venta</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleAddComponent}
                    className="px-2.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Pieza</span>
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                {componentes.map((comp, idx) => (
                  <div
                    key={comp.id || idx}
                    className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800 space-y-2"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono font-bold text-slate-400 w-5">
                        {idx + 1}.
                      </span>
                      <input
                        type="text"
                        value={comp.nombre}
                        onChange={(e) => handleUpdateComponent(idx, 'nombre', e.target.value)}
                        placeholder="Nombre pieza (ej. PC AIO, Teclado, Escáner...)"
                        className="flex-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => handleRemoveComponent(idx)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                        title="Quitar componente"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pl-7">
                      <input
                        type="text"
                        value={comp.marca || ''}
                        onChange={(e) => handleUpdateComponent(idx, 'marca', e.target.value)}
                        placeholder="Marca (opc.)"
                        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-900 dark:text-white"
                      />
                      <input
                        type="text"
                        value={comp.modelo || ''}
                        onChange={(e) => handleUpdateComponent(idx, 'modelo', e.target.value)}
                        placeholder="Modelo (opc.)"
                        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-900 dark:text-white"
                      />
                      <input
                        type="text"
                        value={comp.numeroSerie || ''}
                        onChange={(e) => handleUpdateComponent(idx, 'numeroSerie', e.target.value)}
                        placeholder="Serie (opc.)"
                        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px] font-mono text-slate-900 dark:text-white"
                      />
                      <input
                        type="text"
                        value={comp.observaciones || ''}
                        onChange={(e) => handleUpdateComponent(idx, 'observaciones', e.target.value)}
                        placeholder="Observaciones (opc.)"
                        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          </div>

          <div className="px-4 sm:px-5 py-3 border-t border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-end shrink-0">
            <button
              type="submit"
              disabled={isSaving}
              className="px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Guardar</span>
            </button>
          </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      <ModalDialog
        isOpen={showDiscardConfirm}
        type="confirm"
        variant="danger"
        title="Información sin guardar"
        message="Tienes información capturada que aún no se ha guardado. ¿Deseas descartarla y cerrar?"
        confirmText="Descartar y cerrar"
        cancelText="Seguir aquí"
        onConfirm={() => {
          setShowDiscardConfirm(false);
          onClose();
        }}
        onCancel={() => setShowDiscardConfirm(false)}
      />
    </>
  );
}
