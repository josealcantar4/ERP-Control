/**
 * Modal compacto de creación y edición de bienes muebles (individuales o grupos/paquetes completos)
 * con botones -/+ de cantidad, etiqueta obligatoria sin preselección, registro continuo y soporte offline.
 */

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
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
  Bookmark,
  BookmarkPlus,
  Settings2,
  MapPin
} from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import {
  activosService,
  isAssetAdmin,
  normalizeAssetStr,
  CONDICIONES_USO
} from './activosService';
import { playSuccessSound, FloatingInput } from '../../shared';
import { ModalDialog } from '../../shared/ModalDialog';
import { AssetUnitChromeTabs } from './AssetUnitChromeTabs';

function createComponentId() {
  return `comp-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
}

function createEmptyComponent(id = null, condicionUso = 'Instalado') {
  return {
    id: id || createComponentId(),
    nombre: '',
    cantidadPorGrupo: 1,
    marca: '',
    modelo: '',
    numeroSerie: '',
    observaciones: '',
    condicionUso
  };
}

function isComponentRowBlank(comp) {
  return !String(comp?.nombre || '').trim();
}

function cloneUnitTemplateFromFirst(firstUnit = [], fallbackCondicion = 'Instalado') {
  return firstUnit.map((c) => ({
    id: c.id || createComponentId(),
    nombre: c.nombre || '',
    cantidadPorGrupo: Math.max(1, Number(c.cantidadPorGrupo || 1)),
    marca: '',
    modelo: '',
    numeroSerie: '',
    observaciones: '',
    condicionUso: c.condicionUso || fallbackCondicion
  }));
}

function ensureUnitsSize(currentUnits = [], targetCount = 1, fallbackCondicion = 'Instalado') {
  const count = Math.max(1, targetCount);
  if (currentUnits.length === 0) {
    const baseRow = [createEmptyComponent(null, fallbackCondicion)];
    return Array.from({ length: count }, (_, idx) => (
      idx === 0 ? baseRow.map(c => ({ ...c })) : cloneUnitTemplateFromFirst(baseRow, fallbackCondicion)
    ));
  }
  if (currentUnits.length >= count) {
    return currentUnits;
  }
  const next = [...currentUnits];
  const template = next[0] || [createEmptyComponent(null, fallbackCondicion)];
  while (next.length < count) {
    next.push(cloneUnitTemplateFromFirst(template, fallbackCondicion));
  }
  return next;
}

function buildInitialUnitsForAsset(asset) {
  if (!asset || asset.tipoRegistro !== 'grupo') return [];
  const qty = Math.max(1, Number(asset.cantidadInicial || 1));
  const fallbackCond = asset.condicionUso || 'Instalado';
  const baseComps = Array.isArray(asset.componentes)
    ? asset.componentes.map((c) => ({ ...c, id: c.id || createComponentId() }))
    : [];

  if (baseComps.length === 0) return [];

  const hasDetalle = Array.isArray(asset.unidadesDetalle) && asset.unidadesDetalle.length > 0;
  const units = [];

  for (let u = 0; u < qty; u++) {
    const unitNum = u + 1;
    const rawEntry = hasDetalle
      ? (asset.unidadesDetalle.find(x => Number(x?.numero) === unitNum) || asset.unidadesDetalle[u])
      : null;
    const rawUnitComps = Array.isArray(rawEntry?.componentes) ? rawEntry.componentes : null;
    const sourceList = rawUnitComps || baseComps;

    const comps = sourceList.map((srcComp) => ({
      id: srcComp?.id || createComponentId(),
      nombre: srcComp?.nombre || '',
      cantidadPorGrupo: Math.max(1, Number(srcComp?.cantidadPorGrupo || 1)),
      marca: srcComp?.marca || '',
      modelo: srcComp?.modelo || '',
      numeroSerie: srcComp?.numeroSerie || '',
      observaciones: srcComp?.observaciones || '',
      condicionUso: srcComp?.condicionUso || fallbackCond,
      estado: srcComp?.estado || 'En buen estado'
    }));
    units.push(comps);
  }
  return units;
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
  plantillas = [],
  onOpenPlantillas = null,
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
  const [unidadesData, setUnidadesData] = useState([]);
  const [activeUnitIdx, setActiveUnitIdx] = useState(0);

  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const [showBlankPiecesConfirm, setShowBlankPiecesConfirm] = useState({ isOpen: false, count: 0 });
  const [showAddPieceScopeConfirm, setShowAddPieceScopeConfirm] = useState(false);
  const initialUnidadesJsonRef = useRef('[]');
  const lastSavedLocationRef = useRef({ area: '', subarea: '' });
  const rememberedUserLocationRef = useRef({ key: '', area: '', subarea: '' });
  const formRef = useRef(null);
  const lastFocusedFieldRef = useRef({ el: null, ts: 0 });
  const focusCenterTimersRef = useRef([]);

  const clearFocusCenterTimers = useCallback(() => {
    focusCenterTimersRef.current.forEach((id) => clearTimeout(id));
    focusCenterTimersRef.current = [];
  }, []);

  const centerFieldInViewport = useCallback((rawTarget) => {
    const container = formRef.current;
    if (!container || !rawTarget || !container.contains(rawTarget)) return;

    const fieldEl = rawTarget.closest?.('[data-floating-field="true"]') || rawTarget;
    const containerRect = container.getBoundingClientRect();
    const fieldRect = fieldEl.getBoundingClientRect();
    if (containerRect.height <= 0 || fieldRect.height <= 0) return;

    const stickyEl = container.querySelector('[data-activos-sticky-header="true"]');
    const groupWrapperEl = container.querySelector('[data-activos-group-wrapper="true"]');
    const isInsideGroupBody = Boolean(fieldEl.closest?.('[data-activos-group-body="true"]'));

    const visibleBottom = containerRect.bottom;
    let visibleTop = containerRect.top;

    if (stickyEl && isInsideGroupBody) {
      const stickyStyle = typeof window !== 'undefined' ? window.getComputedStyle(stickyEl) : null;
      const topCssPx = stickyStyle ? (parseFloat(stickyStyle.top) || 0) : 0;
      const pinnedStickyHeight = Math.max(0, stickyEl.offsetHeight + topCssPx);
      visibleTop = containerRect.top + pinnedStickyHeight;
    }

    const safeVisibleTop = Math.min(visibleBottom - 20, visibleTop);
    const targetCenter = (safeVisibleTop + visibleBottom) / 2;
    const fieldCenter = (fieldRect.top + fieldRect.bottom) / 2;
    let desiredScrollTop = container.scrollTop + (fieldCenter - targetCenter);

    if (stickyEl && isInsideGroupBody) {
      const containerStyle = typeof window !== 'undefined' ? window.getComputedStyle(container) : null;
      const padTop = containerStyle ? (parseFloat(containerStyle.paddingTop) || 0) : 0;
      const restStickyOffset = groupWrapperEl ? Math.max(0, groupWrapperEl.offsetTop - padTop) : 0;
      if (desiredScrollTop < restStickyOffset) {
        const unpinnedCenter = (containerRect.top + visibleBottom) / 2;
        desiredScrollTop = container.scrollTop + (fieldCenter - unpinnedCenter);
      }
    }

    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    const clampedTarget = Math.max(0, Math.min(maxScroll, desiredScrollTop));

    if (Math.abs(clampedTarget - container.scrollTop) > 2) {
      container.scrollTo({ top: clampedTarget, behavior: 'smooth' });
    }
  }, []);

  const handleFormFocusCapture = useCallback((e) => {
    const target = e.target;
    if (!target || !target.tagName) return;
    const tag = target.tagName.toUpperCase();
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return;
    if (tag === 'INPUT' && (target.type === 'checkbox' || target.type === 'radio' || target.type === 'button' || target.type === 'submit')) {
      return;
    }

    lastFocusedFieldRef.current = { el: target, ts: Date.now() };
    clearFocusCenterTimers();

    // Esperar a que termine cualquier salto nativo de enfoque antes de animar el centrado suave
    const t1 = setTimeout(() => {
      if (document.activeElement === target) {
        centerFieldInViewport(target);
      }
    }, 60);
    const t2 = setTimeout(() => {
      if (document.activeElement === target) {
        centerFieldInViewport(target);
      }
    }, 300);
    focusCenterTimersRef.current.push(t1, t2);
  }, [centerFieldInViewport, clearFocusCenterTimers]);

  useEffect(() => {
    if (!isOpen) {
      clearFocusCenterTimers();
      return;
    }
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;

    const handleViewportResize = () => {
      const container = formRef.current;
      const active = document.activeElement;
      if (!container || !active || !container.contains(active)) return;
      if (Date.now() - lastFocusedFieldRef.current.ts > 900) return;
      requestAnimationFrame(() => centerFieldInViewport(active));
    };

    vv.addEventListener('resize', handleViewportResize);
    return () => {
      vv.removeEventListener('resize', handleViewportResize);
      clearFocusCenterTimers();
    };
  }, [isOpen, centerFieldInViewport, clearFocusCenterTimers]);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setSuccessMsg('');
    setIsAddingSubarea(false);
    setQuickNewSubarea('');
    setShowDiscardConfirm(false);
    setShowBlankPiecesConfirm({ isOpen: false, count: 0 });
    setShowAddPieceScopeConfirm(false);
    setActiveUnitIdx(0);

    if (editingAsset) {
      setTipoRegistro(editingAsset.tipoRegistro === 'grupo' ? 'grupo' : 'individual');
      setNombre(editingAsset.nombre || '');
      setEtiquetaId(editingAsset.etiquetaId || '');
      setSede(editingAsset.sede || currentUser?.sede || '');
      const editArea = editingAsset.area || '';
      const editSubarea = editingAsset.subarea || '';
      setArea(editArea);
      setSubarea(editSubarea);
      lastSavedLocationRef.current = { area: editArea, subarea: editSubarea };
      setCantidadInicial(String(editingAsset.cantidadInicial || 1));
      setCondicionUso(editingAsset.condicionUso || 'Instalado');
      setMarca(editingAsset.marca || '');
      setModelo(editingAsset.modelo || '');
      setNumeroSerie(editingAsset.numeroSerie || '');
      setObservaciones(editingAsset.observaciones || '');
      const initialUnits = buildInitialUnitsForAsset(editingAsset);
      setUnidadesData(initialUnits);
      initialUnidadesJsonRef.current = JSON.stringify(initialUnits);
    } else {
      setTipoRegistro('individual');
      setNombre('');
      setEtiquetaId('');
      const targetSede = isAdmin ? (presetLocation?.sede || currentUser?.sede || sedesList[0]?.nombre || '') : (currentUser?.sede || '');
      setSede(targetSede);
      let initArea = presetLocation?.area || '';
      let initSubarea = presetLocation?.subarea || '';
      if (!isAdmin) {
        const userKey = `${currentUser?.username || ''}::${currentUser?.sede || ''}`;
        if (rememberedUserLocationRef.current.key !== userKey) {
          rememberedUserLocationRef.current = {
            key: userKey,
            area: currentUser?.area || '',
            subarea: ''
          };
        }
        initArea = rememberedUserLocationRef.current.area;
        initSubarea = rememberedUserLocationRef.current.subarea;
      }
      setArea(initArea);
      setSubarea(initSubarea);
      lastSavedLocationRef.current = { area: initArea, subarea: initSubarea };
      setCantidadInicial('1');
      setCondicionUso('Instalado');
      setMarca('');
      setModelo('');
      setNumeroSerie('');
      setObservaciones('');
      setUnidadesData([]);
      initialUnidadesJsonRef.current = '[]';
    }
  }, [isOpen, editingAsset, presetLocation, currentUser, isAdmin, sedesList]);

  const availableAreasForSede = useMemo(() => {
    const sedeObj = sedesList.find(s => normalizeAssetStr(s.nombre) === normalizeAssetStr(sede));
    const configured = Array.isArray(sedeObj?.areas) ? sedeObj.areas : [];
    const baseList = configured.length > 0
      ? configured.map((ref) => {
          const found = areasList.find(a => a.id === ref || normalizeAssetStr(a.nombre) === normalizeAssetStr(ref));
          return found ? found.nombre : ref;
        })
      : areasList.map(a => a.nombre);

    const merged = [...baseList];
    if (area && !merged.some(a => normalizeAssetStr(a) === normalizeAssetStr(area))) {
      merged.push(area);
    }
    if (
      !isAdmin &&
      currentUser?.area &&
      !merged.some(a => normalizeAssetStr(a) === normalizeAssetStr(currentUser.area))
    ) {
      merged.push(currentUser.area);
    }
    return merged;
  }, [sede, sedesList, areasList, area, isAdmin, currentUser?.area]);

  const availableSubareas = useMemo(() => {
    return subareas.filter(sub => {
      const sameSede = normalizeAssetStr(sub.sede) === normalizeAssetStr(sede);
      if (!sameSede) return false;
      return normalizeAssetStr(sub.area) === normalizeAssetStr(area);
    });
  }, [subareas, sede, area]);

  const minQty = editingAsset ? Math.max(1, Number(editingAsset.cantidadBaja || 0)) : 1;
  const numericQty = Math.max(minQty, parseInt(cantidadInicial || String(minQty), 10) || minQty);

  const hasUnsavedChanges = () => {
    const typingSubarea = isAddingSubarea && quickNewSubarea.trim() !== '';
    if (editingAsset) {
      const origTipo = editingAsset.tipoRegistro === 'grupo' ? 'grupo' : 'individual';
      const individualSpecsChanged = tipoRegistro === 'individual' && (
        marca !== (editingAsset.marca || '') ||
        modelo !== (editingAsset.modelo || '') ||
        numeroSerie !== (editingAsset.numeroSerie || '')
      );
      const groupUnitsJson = tipoRegistro === 'grupo'
        ? JSON.stringify(ensureUnitsSize(unidadesData, numericQty, condicionUso).slice(0, numericQty))
        : '[]';
      return (
        tipoRegistro !== origTipo ||
        nombre !== (editingAsset.nombre || '') ||
        etiquetaId !== (editingAsset.etiquetaId || '') ||
        area !== (editingAsset.area || '') ||
        subarea !== (editingAsset.subarea || '') ||
        cantidadInicial !== String(editingAsset.cantidadInicial || 1) ||
        condicionUso !== (editingAsset.condicionUso || 'Instalado') ||
        individualSpecsChanged ||
        observaciones !== (editingAsset.observaciones || '') ||
        typingSubarea ||
        (tipoRegistro === 'grupo' && groupUnitsJson !== initialUnidadesJsonRef.current)
      );
    }
    return (
      tipoRegistro !== 'individual' ||
      nombre.trim() !== '' ||
      etiquetaId !== '' ||
      (!isAdmin && (
        area !== lastSavedLocationRef.current.area ||
        subarea !== lastSavedLocationRef.current.subarea
      )) ||
      cantidadInicial !== '1' ||
      condicionUso !== 'Instalado' ||
      (tipoRegistro === 'individual' && (
        marca.trim() !== '' ||
        modelo.trim() !== '' ||
        numeroSerie.trim() !== ''
      )) ||
      observaciones.trim() !== '' ||
      (tipoRegistro === 'grupo' && unidadesData.some(u => u.some(c =>
        String(c?.nombre || '').trim() ||
        String(c?.marca || '').trim() ||
        String(c?.modelo || '').trim() ||
        String(c?.numeroSerie || '').trim() ||
        String(c?.observaciones || '').trim()
      ))) ||
      typingSubarea
    );
  };

  const attemptClose = () => {
    if (isSaving || showDiscardConfirm || showBlankPiecesConfirm.isOpen || showAddPieceScopeConfirm) return;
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

  const safeUnitIdx = Math.min(activeUnitIdx, Math.max(0, numericQty - 1));
  const paddedUnits = tipoRegistro === 'grupo'
    ? ensureUnitsSize(unidadesData, numericQty, condicionUso)
    : [];
  const currentUnitComponents = paddedUnits[safeUnitIdx] || [];

  const applyQtyChange = (rawNextVal) => {
    setCantidadInicial(rawNextVal);
    const parsed = Math.max(minQty, parseInt(rawNextVal || String(minQty), 10) || minQty);
    if (tipoRegistro === 'grupo') {
      setUnidadesData(prev => ensureUnitsSize(prev, parsed, condicionUso));
      if (activeUnitIdx >= parsed) {
        setActiveUnitIdx(Math.max(0, parsed - 1));
      }
    }
  };

  const handleQtyStep = (delta) => {
    const next = Math.max(minQty, numericQty + delta);
    applyQtyChange(String(next));
  };

  const handleApplyTemplate = (tpl) => {
    if (!tpl) return;
    setErrorMsg('');
    if (!nombre.trim() && tpl.nombre) {
      setNombre(tpl.nombre);
    }
    setTipoRegistro('grupo');
    setActiveUnitIdx(0);
    const items = Array.isArray(tpl.componentes) ? tpl.componentes : [];
    const sharedIds = items.map(() => createComponentId());
    const targetUnits = Math.max(numericQty, unidadesData.length, 1);

    const nextUnits = Array.from({ length: targetUnits }, () =>
      items.map((comp, idx) => ({
        ...createEmptyComponent(sharedIds[idx], condicionUso),
        nombre: comp?.nombre || '',
        marca: comp?.marca || '',
        modelo: comp?.modelo || '',
        numeroSerie: comp?.numeroSerie || '',
        observaciones: comp?.observaciones || '',
        condicionUso
      }))
    );
    setUnidadesData(nextUnits);
  };

  const appendEmptyPieceToScope = (scope) => {
    const working = ensureUnitsSize(unidadesData, numericQty, condicionUso);
    if (scope === 'all') {
      const sharedId = createComponentId();
      setUnidadesData(() =>
        working.map((uComps) => [
          ...uComps,
          createEmptyComponent(sharedId, condicionUso)
        ])
      );
    } else {
      const unitId = createComponentId();
      setUnidadesData(() =>
        working.map((uComps, uIdx) =>
          uIdx === safeUnitIdx
            ? [...uComps, createEmptyComponent(unitId, condicionUso)]
            : uComps
        )
      );
    }
  };

  const handleAddComponent = () => {
    const hasEmptyRowInCurrentUnit = currentUnitComponents.some(
      (c) =>
        !String(c?.nombre || '').trim() &&
        !String(c?.marca || '').trim() &&
        !String(c?.modelo || '').trim() &&
        !String(c?.numeroSerie || '').trim() &&
        !String(c?.observaciones || '').trim()
    );

    if (hasEmptyRowInCurrentUnit) {
      setErrorMsg('Completa o elimina la pieza vacía antes de agregar otra.');
      return;
    }

    setErrorMsg('');
    if (numericQty <= 1) {
      appendEmptyPieceToScope('current');
      return;
    }
    setShowAddPieceScopeConfirm(true);
  };

  const handleUpdateComponentName = (compIdx, val) => {
    if (errorMsg) setErrorMsg('');
    setUnidadesData((prev) => {
      const working = ensureUnitsSize(prev, numericQty, condicionUso);
      return working.map((uComps, uIdx) =>
        uIdx === safeUnitIdx
          ? uComps.map((c, i) => (i === compIdx ? { ...c, nombre: val } : c))
          : uComps
      );
    });
  };

  const handleUpdateUnitField = (compIdx, field, val) => {
    if (errorMsg) setErrorMsg('');
    setUnidadesData((prev) => {
      const working = ensureUnitsSize(prev, numericQty, condicionUso);
      return working.map((uComps, uIdx) =>
        uIdx === safeUnitIdx
          ? uComps.map((c, i) => (i === compIdx ? { ...c, [field]: val } : c))
          : uComps
      );
    });
  };

  const handleRemoveComponent = (compIdx) => {
    if (errorMsg) setErrorMsg('');
    setUnidadesData((prev) => {
      const working = ensureUnitsSize(prev, numericQty, condicionUso);
      return working.map((uComps, uIdx) =>
        uIdx === safeUnitIdx ? uComps.filter((_, i) => i !== compIdx) : uComps
      );
    });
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
      if (!isAdmin && !editingAsset) {
        rememberedUserLocationRef.current = {
          key: `${currentUser?.username || ''}::${currentUser?.sede || ''}`,
          area,
          subarea: created.nombre
        };
      }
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
    setUnidadesData([]);
    setActiveUnitIdx(0);
    setIsAddingSubarea(false);
    setQuickNewSubarea('');
    setShowBlankPiecesConfirm({ isOpen: false, count: 0 });
    initialUnidadesJsonRef.current = '[]';
    lastSavedLocationRef.current = { area, subarea };
    if (!isAdmin) {
      rememberedUserLocationRef.current = {
        key: `${currentUser?.username || ''}::${currentUser?.sede || ''}`,
        area,
        subarea
      };
    }
    if (formRef.current) {
      formRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const validateAndPrepareSave = (stripBlankRows = false) => {
    setErrorMsg('');
    setSuccessMsg('');

    const rawQty = parseInt(cantidadInicial, 10);
    if (isNaN(rawQty) || rawQty < minQty) {
      setErrorMsg(`La cantidad mínima válida es ${minQty}.`);
      return null;
    }
    if (!nombre.trim() || nombre.trim().length < 2) {
      setErrorMsg('Ingresa un nombre o descripción válido para el bien.');
      return null;
    }
    if (!etiquetaId) {
      setErrorMsg('Debes escoger una etiqueta o categoría para el bien.');
      return null;
    }
    const selectedTag = etiquetas.find(t => t.id === etiquetaId);
    if (!selectedTag) {
      setErrorMsg('La etiqueta seleccionada no es válida. Escoge una de la lista.');
      return null;
    }
    if (!sede) {
      setErrorMsg('La sede es obligatoria.');
      return null;
    }

    let finalComponentes = [];
    let finalUnidadesDetalle = [];

    if (tipoRegistro === 'grupo') {
      const workingUnits = ensureUnitsSize(unidadesData, rawQty, condicionUso).slice(0, rawQty);
      const totalBlankCount = workingUnits.reduce(
        (acc, uComps) => acc + uComps.filter(isComponentRowBlank).length,
        0
      );
      const unitsMissingValidPiece = workingUnits
        .map((uComps, uIdx) => (uComps.some(c => !isComponentRowBlank(c)) ? null : uIdx + 1))
        .filter(Boolean);

      if (unitsMissingValidPiece.length === rawQty) {
        setErrorMsg('Agrega al menos una pieza con nombre al grupo.');
        return null;
      }

      if (unitsMissingValidPiece.length > 0) {
        setErrorMsg(
          `Cada grupo debe tener al menos una pieza con nombre (revisa ${
            unitsMissingValidPiece.length === 1
              ? `el Grupo ${unitsMissingValidPiece[0]}`
              : `los Grupos ${unitsMissingValidPiece.join(', ')}`
          }).`
        );
        return null;
      }

      if (totalBlankCount > 0 && !stripBlankRows) {
        setShowBlankPiecesConfirm({ isOpen: true, count: totalBlankCount });
        return null;
      }

      const cleanedUnits = workingUnits.map((uComps) =>
        uComps
          .filter(c => !isComponentRowBlank(c))
          .map((item) => ({
            ...item,
            id: item.id || createComponentId(),
            nombre: String(item.nombre || '').trim()
          }))
      );

      if (totalBlankCount > 0 && stripBlankRows) {
        setUnidadesData(cleanedUnits);
      }

      const unionMap = new Map();
      cleanedUnits.forEach((uComps) => {
        uComps.forEach((c) => {
          if (!unionMap.has(c.id)) {
            unionMap.set(c.id, c);
          }
        });
      });

      finalComponentes = Array.from(unionMap.values());
      finalUnidadesDetalle = cleanedUnits.map((comps, uIdx) => ({
        numero: uIdx + 1,
        componentes: comps
      }));
    }

    return { rawQty, selectedTag, finalComponentes, finalUnidadesDetalle };
  };

  const executeSave = async (stripBlankRows = false) => {
    if (isSaving) return;
    const prepared = validateAndPrepareSave(stripBlankRows);
    if (!prepared) return;

    const { rawQty, selectedTag, finalComponentes, finalUnidadesDetalle } = prepared;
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
        marca: tipoRegistro === 'grupo' ? '' : marca.trim(),
        modelo: tipoRegistro === 'grupo' ? '' : modelo.trim(),
        numeroSerie: tipoRegistro === 'grupo' ? '' : numeroSerie.trim(),
        observaciones: observaciones.trim(),
        componentes: finalComponentes,
        unidadesDetalle: finalUnidadesDetalle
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

  const handleSubmit = async (e) => {
    e.preventDefault();
    await executeSave(false);
  };

  const handleConfirmStripBlankPiecesAndSave = async () => {
    setShowBlankPiecesConfirm({ isOpen: false, count: 0 });
    await executeSave(true);
  };

  return (
    <>
      {createPortal(
        <div
          className={`fixed inset-0 z-[120] flex items-center justify-center p-2.5 sm:p-4 bg-slate-950/60 backdrop-blur-xs transition-opacity duration-200 ${
            isClosing ? 'opacity-0' : 'opacity-100'
          }`}
          onClick={attemptClose}
        >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-2xl bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col transition-[transform,opacity] duration-200 ${
          tipoRegistro === 'grupo'
            ? 'h-full max-h-full sm:h-[min(88dvh,780px)] sm:max-h-[90dvh]'
            : 'max-h-full sm:max-h-[90dvh]'
        } ${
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

        <form onSubmit={handleSubmit} autoComplete="off" className="flex flex-col flex-1 min-h-0">
          <div
            ref={formRef}
            onFocusCapture={handleFormFocusCapture}
            className={`relative p-4 sm:p-5 space-y-3.5 overflow-y-auto flex-1 min-h-0 scroll-smooth ${
              tipoRegistro === 'grupo' ? 'pb-24' : ''
            }`}
          >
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
              <div className="space-y-2.5">
                <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                  <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">
                    <strong>{sede}</strong>
                    {' • '}
                    {area || 'General / Toda la sede'}
                    {subarea ? ` • ${subarea}` : ''}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                      Área
                    </label>
                    <select
                      value={area}
                      onChange={(e) => {
                        const nextArea = e.target.value;
                        setArea(nextArea);
                        setSubarea('');
                        setIsAddingSubarea(false);
                        setQuickNewSubarea('');
                        if (!editingAsset) {
                          rememberedUserLocationRef.current = {
                            key: `${currentUser?.username || ''}::${currentUser?.sede || ''}`,
                            area: nextArea,
                            subarea: ''
                          };
                        }
                      }}
                      className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 focus:border-2 focus:border-blue-500 rounded-2xl px-3 py-2.5 text-xs text-slate-900 dark:text-white outline-none transition-all duration-200"
                    >
                      <option value="">General / Toda la sede</option>
                      {availableAreasForSede.map((aName) => (
                        <option key={aName} value={aName}>{aName}</option>
                      ))}
                    </select>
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
                      <div className="flex items-center gap-1.5">
                        <FloatingInput
                          label="Nueva sub-área"
                          suppressAutofillBar
                          value={quickNewSubarea}
                          onChange={(e) => setQuickNewSubarea(e.target.value)}
                          placeholder="Ej. Caja 1, Mostrador..."
                          maxLength={50}
                        />
                        <button
                          type="button"
                          onClick={handleCreateQuickSubarea}
                          className="px-3 py-3 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer shrink-0 transition-colors"
                        >
                          <Check className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      <select
                        value={subarea}
                        onChange={(e) => {
                          const nextSub = e.target.value;
                          setSubarea(nextSub);
                          if (!editingAsset) {
                            rememberedUserLocationRef.current = {
                              key: `${currentUser?.username || ''}::${currentUser?.sede || ''}`,
                              area,
                              subarea: nextSub
                            };
                          }
                        }}
                        className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 focus:border-2 focus:border-blue-500 rounded-2xl px-3 py-2.5 text-xs text-slate-900 dark:text-white outline-none transition-all duration-200"
                      >
                        <option value="">Sin sub-área</option>
                        {availableSubareas.map((sb) => (
                          <option key={sb.id} value={sb.nombre}>{sb.nombre}</option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Tipo de registro */}
          <div className="grid grid-cols-2 gap-2 bg-slate-100 dark:bg-slate-800/70 p-1 rounded-2xl">
            <button
              type="button"
              onClick={() => {
                setTipoRegistro('individual');
                if (errorMsg) setErrorMsg('');
              }}
              className={`py-2 px-3 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                tipoRegistro === 'individual'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800'
              }`}
            >
              Individual
            </button>
            <button
              type="button"
              onClick={() => {
                setTipoRegistro('grupo');
                if (errorMsg) setErrorMsg('');
                setUnidadesData(prev => ensureUnitsSize(prev, numericQty, condicionUso));
              }}
              className={`py-2 px-3 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                tipoRegistro === 'grupo'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800'
              }`}
            >
              Grupo
            </button>
          </div>

          {/* Nombre, Cantidad (- / +) y Etiqueta obligatoria */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-1">
            <div className="sm:col-span-5">
              <FloatingInput
                label={tipoRegistro === 'grupo' ? 'Nombre del grupo' : 'Nombre del bien'}
                required
                suppressAutofillBar
                value={nombre}
                onChange={(e) => setNombre(e.target.value)}
                placeholder={tipoRegistro === 'grupo' ? 'Ej. Punto de Venta Completo' : 'Ej. Contador de billetes'}
              />
            </div>

            <div className="sm:col-span-3 relative">
              <span className="absolute top-0 left-3 -translate-y-1/2 bg-white dark:bg-slate-900 px-1.5 text-[10px] font-bold text-slate-600 dark:text-slate-400 rounded-md z-10 pointer-events-none select-none">
                Cantidad <span className="text-red-500">*</span>
              </span>
              <div className="flex items-stretch bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 focus-within:border-2 focus-within:border-blue-500 focus-within:shadow-sm rounded-2xl overflow-hidden transition-all duration-200">
                <button
                  type="button"
                  onClick={() => handleQtyStep(-1)}
                  disabled={numericQty <= minQty}
                  className="px-2.5 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer transition-colors"
                  aria-label="Disminuir cantidad"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <input
                  type="number"
                  min={minQty}
                  value={cantidadInicial}
                  onChange={(e) => applyQtyChange(e.target.value)}
                  className="w-full min-w-0 bg-transparent text-center py-3 text-xs font-mono font-bold text-slate-900 dark:text-white focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleQtyStep(1)}
                  className="px-2.5 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
                  aria-label="Aumentar cantidad"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="sm:col-span-4 relative">
              <span className="absolute top-0 left-3 -translate-y-1/2 bg-white dark:bg-slate-900 px-1.5 text-[10px] font-bold text-slate-600 dark:text-slate-400 rounded-md z-10 pointer-events-none select-none max-w-[calc(100%-1.5rem)] truncate">
                Etiqueta / Categoría <span className="text-red-500">*</span>
              </span>
              <select
                value={etiquetaId}
                onChange={(e) => setEtiquetaId(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 focus:border-2 focus:border-blue-500 focus:shadow-sm rounded-2xl px-3.5 py-3 text-xs text-slate-900 dark:text-white outline-none transition-all duration-200"
              >
                <option value="">— Escoge una etiqueta / Categoría —</option>
                {etiquetas.map((t) => (
                  <option key={t.id} value={t.id}>{t.nombre}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Situación operativa y ficha técnica */}
          <div className="space-y-3.5">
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

            {tipoRegistro === 'individual' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                <FloatingInput
                  label="Marca (opcional)"
                  suppressAutofillBar
                  value={marca}
                  onChange={(e) => setMarca(e.target.value)}
                  placeholder="Ej. HP"
                />

                <FloatingInput
                  label="Modelo (opcional)"
                  suppressAutofillBar
                  value={modelo}
                  onChange={(e) => setModelo(e.target.value)}
                  placeholder="Ej. AIO G27-847-H4FBH"
                />

                <FloatingInput
                  label="No. de serie (opcional)"
                  suppressAutofillBar
                  value={numeroSerie}
                  onChange={(e) => setNumeroSerie(e.target.value)}
                  placeholder="Ej. HYTUJG749HN"
                  className="font-mono"
                />
              </div>
            )}

            <div className="pt-0.5">
              <FloatingInput
                label="Observaciones y notas (aparece en la etiqueta)"
                multiline
                suppressAutofillBar
                rows={2}
                value={observaciones}
                onChange={(e) => setObservaciones(e.target.value)}
                placeholder="Ej. RAYADA CON MARCADOR EN TODO EL CUERPO"
              />
            </div>
          </div>

          {/* Componentes del grupo */}
          {tipoRegistro === 'grupo' && (
            <div className="border-t border-slate-100 dark:border-slate-800 pt-1">
              <AssetUnitChromeTabs
                stickyHeader
                headerSlot={(
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                          <Layers className="w-3.5 h-3.5 text-slate-500" />
                          <span>Componentes incluidos por grupo</span>
                        </h4>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {numericQty > 1
                            ? `Personaliza las piezas, marca, modelo, serie y notas en cada grupo (${numericQty}).`
                            : 'Define las piezas incluidas y sus datos opcionales.'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {onOpenPlantillas && currentUnitComponents.some(c => String(c.nombre || '').trim()) && (
                          <button
                            type="button"
                            onClick={() => onOpenPlantillas({
                              nombre: nombre.trim(),
                              componentes: currentUnitComponents.filter(c => String(c.nombre || '').trim())
                            })}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                            title="Guardar estas piezas como una plantilla rápida"
                          >
                            <BookmarkPlus className="w-3 h-3" />
                            <span>Guardar plantilla</span>
                          </button>
                        )}
                        {onOpenPlantillas && (
                          <button
                            type="button"
                            onClick={() => onOpenPlantillas(null)}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                            title="Crear, editar o eliminar plantillas"
                          >
                            <Settings2 className="w-3 h-3" />
                            <span>Plantillas</span>
                          </button>
                        )}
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

                    {plantillas.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500 mr-0.5">
                          Plantillas:
                        </span>
                        {plantillas.map((tpl) => (
                          <button
                            key={tpl.id}
                            type="button"
                            onClick={() => handleApplyTemplate(tpl)}
                            className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200/80 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                            title={`Aplicar plantilla (${tpl.componentes?.length || 0} piezas)`}
                          >
                            <Bookmark className="w-3 h-3 text-slate-500 shrink-0" />
                            <span>{tpl.nombre}</span>
                            <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500">
                              ({tpl.componentes?.length || 0})
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                tabs={
                  numericQty > 1
                    ? Array.from({ length: numericQty }, (_, uIdx) => {
                        const uComps = paddedUnits[uIdx] || [];
                        const hasDetails = uComps.some(
                          (c) =>
                            String(c?.marca || '').trim() ||
                            String(c?.modelo || '').trim() ||
                            String(c?.numeroSerie || '').trim() ||
                            String(c?.observaciones || '').trim()
                        );
                        return {
                          key: uIdx,
                          label: `Grupo ${uIdx + 1}`,
                          hasIndicator: hasDetails
                        };
                      })
                    : []
                }
                activeIndex={safeUnitIdx}
                onSelect={setActiveUnitIdx}
                subtitle={`Grupo ${safeUnitIdx + 1} de ${numericQty} · Piezas y datos individuales de este grupo`}
              >
                <div className="space-y-3">
                  {currentUnitComponents.length === 0 ? (
                    <div className="py-5 px-4 text-center rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 text-xs text-slate-400 dark:text-slate-500">
                      Este grupo no tiene piezas. Pulsa <strong>+ Pieza</strong> para agregar una o selecciona una plantilla.
                    </div>
                  ) : (
                    currentUnitComponents.map((comp, idx) => (
                    <div
                      key={comp.id || idx}
                      className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-900/85 border border-slate-200/80 dark:border-slate-700/80 focus-within:border-blue-300 dark:focus-within:border-blue-700/80 focus-within:shadow-xs transition-all duration-300 space-y-2.5"
                    >
                      <div className="flex items-center gap-2 pt-0.5">
                        <span className="text-[11px] font-mono font-bold text-slate-400 w-5 shrink-0">
                          {idx + 1}.
                        </span>
                        <FloatingInput
                          label="Nombre de la pieza"
                          required
                          suppressAutofillBar
                          value={comp.nombre || ''}
                          onChange={(e) => handleUpdateComponentName(idx, e.target.value)}
                          placeholder="Ej. PC AIO, Teclado, Escáner..."
                        />
                        <button
                          type="button"
                          onClick={() => handleRemoveComponent(idx)}
                          className="p-2 rounded-xl text-slate-400 hover:text-red-600 hover:bg-white dark:hover:bg-slate-800 cursor-pointer shrink-0 transition-colors"
                          title="Quitar componente"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pl-7 pt-0.5">
                        <FloatingInput
                          label="Marca (opc.)"
                          suppressAutofillBar
                          value={comp.marca || ''}
                          onChange={(e) => handleUpdateUnitField(idx, 'marca', e.target.value)}
                          placeholder="Ej. HP"
                        />
                        <FloatingInput
                          label="Modelo (opc.)"
                          suppressAutofillBar
                          value={comp.modelo || ''}
                          onChange={(e) => handleUpdateUnitField(idx, 'modelo', e.target.value)}
                          placeholder="Ej. ProOne"
                        />
                        <FloatingInput
                          label="Serie (opc.)"
                          suppressAutofillBar
                          value={comp.numeroSerie || ''}
                          onChange={(e) => handleUpdateUnitField(idx, 'numeroSerie', e.target.value)}
                          placeholder="No. Serie"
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
                          onChange={(e) => handleUpdateUnitField(idx, 'observaciones', e.target.value)}
                          placeholder="Observaciones o notas específicas de esta pieza (aparece en la etiqueta)"
                        />
                      </div>
                    </div>
                  ))
                  )}
                </div>
              </AssetUnitChromeTabs>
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

      <ModalDialog
        isOpen={showBlankPiecesConfirm.isOpen}
        type="confirm"
        variant="primary"
        title="Piezas en blanco detectadas"
        message={`Tienes ${showBlankPiecesConfirm.count} pieza(s) sin nombre en blanco que no se pueden guardar así. ¿Deseas eliminarlas automáticamente y continuar guardando?`}
        confirmText="Eliminar y guardar"
        cancelText="No, revisar"
        onConfirm={handleConfirmStripBlankPiecesAndSave}
        onCancel={() => setShowBlankPiecesConfirm({ isOpen: false, count: 0 })}
      />

      {showAddPieceScopeConfirm && createPortal(
        <div
          className="fixed inset-0 z-[140] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setShowAddPieceScopeConfirm(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  ¿En dónde deseas agregar la pieza?
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Puedes añadir esta pieza únicamente al <strong>Grupo {safeUnitIdx + 1}</strong> o replicarla en todos los <strong>{numericQty} grupos</strong>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddPieceScopeConfirm(false)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center text-slate-500 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowAddPieceScopeConfirm(false)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddPieceScopeConfirm(false);
                  appendEmptyPieceToScope('current');
                }}
                className="px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
              >
                Solo Grupo {safeUnitIdx + 1}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddPieceScopeConfirm(false);
                  appendEmptyPieceToScope('all');
                }}
                className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer shadow-xs"
              >
                Todos los grupos ({numericQty})
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
