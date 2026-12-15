/**
 * Módulo principal de Inventario de Activos (bienes muebles, equipos agrupados, bajas y etiquetas).
 * Diseño sobrio compatible con el ERP, con suscripciones activas únicamente mientras el módulo está abierto.
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  ArrowLeft,
  Plus,
  History,
  SlidersHorizontal,
  Tag,
  Layers,
  Bookmark,
  ScanBarcode,
  FileSpreadsheet,
  FileText,
  Printer,
  Edit2,
  AlertTriangle,
  Eye,
  MapPin,
  Package,
  ChevronDown,
  Loader2
} from 'lucide-react';
import {
  activosService,
  ACTIVOS_INITIAL_PAGE_SIZE,
  ACTIVOS_LOAD_STEP,
  isAssetAdmin,
  canUserAccessActivos,
  canUserManageAsset,
  normalizeAssetStr
} from './activosService';
import { organizationService } from '../usuarios/organizationService';
import { exportActivosExcel, exportActivosPdf } from './activosExportUtils';
import { AssetFormModal } from './AssetFormModal';
import { AssetLocationModal } from './AssetLocationModal';
import { AssetTagsModal } from './AssetTagsModal';
import { AssetSubareasModal } from './AssetSubareasModal';
import { AssetBajaModal } from './AssetBajaModal';
import { AssetLabelsModal } from './AssetLabelsModal';
import { AssetPlantillasModal } from './AssetPlantillasModal';
import { AssetDetailModal } from './AssetDetailModal';
import { AssetBarcodeScannerModal } from './AssetBarcodeScannerModal';
import { AssetFiltersPopover } from './AssetFiltersPopover';
import { MarqueeSearchInput, playSuccessSound, transitionView } from '../../shared';
import { ModalDialog } from '../../shared/ModalDialog';

function formatShortDate(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return '-';
  }
}

function matchesBienFilters(b, {
  effectiveFilterSede,
  filterArea,
  filterSubarea,
  filterEtiqueta,
  filterEstado,
  filterCondicion,
  searchQuery
}) {
  if (effectiveFilterSede && normalizeAssetStr(b.sede) !== normalizeAssetStr(effectiveFilterSede)) return false;
  if (filterArea && normalizeAssetStr(b.area) !== normalizeAssetStr(filterArea)) return false;
  if (filterSubarea && normalizeAssetStr(b.subarea) !== normalizeAssetStr(filterSubarea)) return false;
  if (filterEtiqueta && normalizeAssetStr(b.etiquetaNombre) !== normalizeAssetStr(filterEtiqueta)) return false;

  if (filterEstado === 'En buen estado') {
    if (b.estado !== 'En buen estado' || Number(b.cantidadActiva ?? 0) === 0) return false;
  } else if (filterEstado === 'Dado de baja') {
    if (b.estado !== 'Dado de baja' && Number(b.cantidadBaja ?? 0) === 0) return false;
  } else if (filterEstado === 'parciales') {
    if (!(Number(b.cantidadActiva ?? 0) > 0 && Number(b.cantidadBaja ?? 0) > 0)) return false;
  }

  if (filterCondicion !== 'todas' && b.condicionUso !== filterCondicion) return false;

  const q = String(searchQuery || '').trim().toLowerCase();
  if (q) {
    const hay = [
      b.codigoInventario,
      b.nombre,
      b.etiquetaNombre,
      b.sede,
      b.area,
      b.subarea,
      b.marca,
      b.modelo,
      b.numeroSerie,
      b.observaciones,
      ...(Array.isArray(b.componentes)
        ? b.componentes.flatMap(c => [c.nombre, c.marca, c.modelo, c.numeroSerie, c.codigoComponente, c.observaciones])
        : []),
      ...(Array.isArray(b.unidadesDetalle)
        ? b.unidadesDetalle.flatMap(u =>
            Array.isArray(u?.componentes)
              ? u.componentes.flatMap(c => [c.nombre, c.marca, c.modelo, c.numeroSerie, c.codigoComponente, c.observaciones])
              : []
          )
        : [])
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (!hay.includes(q)) return false;
  }

  return true;
}

export const ActivosModule = React.memo(function ActivosModule({ currentUser, onBack }) {
  const isAdmin = isAssetAdmin(currentUser);
  const hasAccess = canUserAccessActivos(currentUser);

  const [bienes, setBienes] = useState(() => activosService.getLocalBienes(currentUser));
  const [etiquetas, setEtiquetas] = useState(() => activosService.getLocalEtiquetas());
  const [subareas, setSubareas] = useState(() => activosService.getLocalSubareas(currentUser));
  const [plantillas, setPlantillas] = useState(() => activosService.getLocalPlantillas());
  const [sedesList, setSedesList] = useState([]);
  const [areasList, setAreasList] = useState([]);

  const [activeTab, setActiveTab] = useState('inventario'); // 'inventario' | 'bajas'
  const [searchQuery, setSearchQuery] = useState('');
  const [filterSede, setFilterSede] = useState(isAdmin ? '' : (currentUser?.sede || ''));
  const [filterArea, setFilterArea] = useState('');
  const [filterSubarea, setFilterSubarea] = useState('');
  const [filterEtiqueta, setFilterEtiqueta] = useState('');
  const [filterEstado, setFilterEstado] = useState('todos'); // 'todos' | 'En buen estado' | 'Dado de baja' | 'parciales'
  const [filterCondicion, setFilterCondicion] = useState('todas');

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isLocationOpen, setIsLocationOpen] = useState(false);
  const [adminLocationContext, setAdminLocationContext] = useState(null);
  const [editingAsset, setEditingAsset] = useState(null);
  const [isTagsOpen, setIsTagsOpen] = useState(false);
  const [isSubareasOpen, setIsSubareasOpen] = useState(false);
  const [isPlantillasOpen, setIsPlantillasOpen] = useState(false);
  const [plantillaPrefill, setPlantillaPrefill] = useState(null);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isFiltersOpen, setIsFiltersOpen] = useState(false);
  const isFiltersOpenRef = useRef(false);
  useEffect(() => {
    isFiltersOpenRef.current = isFiltersOpen;
  }, [isFiltersOpen]);

  const [hasMoreRemote, setHasMoreRemote] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [visibleInventoryLimit, setVisibleInventoryLimit] = useState(ACTIVOS_INITIAL_PAGE_SIZE);
  const [visibleHistoryLimit, setVisibleHistoryLimit] = useState(ACTIVOS_INITIAL_PAGE_SIZE);

  const [bajaTarget, setBajaTarget] = useState(null);
  const [labelsTarget, setLabelsTarget] = useState(null);
  const [detailState, setDetailState] = useState({ asset: null, scanHint: null, scanMatch: null });
  const [isExporting, setIsExporting] = useState(false);
  const [pendingSyncCount, setPendingSyncCount] = useState(() => activosService.getPendingSyncCount());

  const handleSwitchTab = (newTab) => {
    if (newTab === activeTab) return;
    const direction = newTab === 'bajas' ? 'forward' : 'back';
    transitionView(() => {
      setActiveTab(newTab);
    }, { direction });
  };

  const [dialog, setDialog] = useState({
    isOpen: false,
    type: 'alert',
    title: '',
    message: '',
    variant: 'primary',
    confirmText: 'Aceptar',
    onConfirm: () => {}
  });

  const closeDialog = () => setDialog(prev => ({ ...prev, isOpen: false }));
  const currentUserRef = useRef(currentUser);
  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  const currentUsername = currentUser?.username || '';
  const currentUserSede = currentUser?.sede || '';

  useEffect(() => {
    if (!hasAccess) return;
    const activeUser = currentUserRef.current;
    const unsubBienes = activosService.subscribeBienes(
      setBienes,
      activeUser,
      (meta) => setHasMoreRemote(Boolean(meta?.hasMoreRemote))
    );
    const unsubEtiq = activosService.subscribeEtiquetas(setEtiquetas);
    const unsubSub = activosService.subscribeSubareas(setSubareas, activeUser);
    const unsubPlantillas = activosService.subscribePlantillas(setPlantillas);
    const unsubPending = activosService.subscribePendingSync(setPendingSyncCount);
    const unsubSedes = organizationService.subscribeSedes(setSedesList);
    const unsubAreas = organizationService.subscribeAreas(setAreasList);

    return () => {
      if (typeof unsubBienes === 'function') unsubBienes();
      if (typeof unsubEtiq === 'function') unsubEtiq();
      if (typeof unsubSub === 'function') unsubSub();
      if (typeof unsubPlantillas === 'function') unsubPlantillas();
      if (typeof unsubPending === 'function') unsubPending();
      if (typeof unsubSedes === 'function') unsubSedes();
      if (typeof unsubAreas === 'function') unsubAreas();
    };
  }, [hasAccess, currentUsername, currentUserSede, isAdmin]);

  const effectiveFilterSede = isAdmin ? filterSede : currentUserSede;

  const filterAreasOptions = useMemo(() => {
    const sedeMatch = sedesList.find(s => normalizeAssetStr(s.nombre) === normalizeAssetStr(effectiveFilterSede));
    if (sedeMatch && Array.isArray(sedeMatch.areas) && sedeMatch.areas.length > 0) {
      return sedeMatch.areas.map(ref => {
        const found = areasList.find(a => a.id === ref || normalizeAssetStr(a.nombre) === normalizeAssetStr(ref));
        return found ? found.nombre : ref;
      });
    }
    return areasList.map(a => a.nombre);
  }, [effectiveFilterSede, sedesList, areasList]);

  const filterSubareasOptions = useMemo(() => {
    return subareas.filter(sb => {
      if (effectiveFilterSede && normalizeAssetStr(sb.sede) !== normalizeAssetStr(effectiveFilterSede)) return false;
      if (filterArea && normalizeAssetStr(sb.area) !== normalizeAssetStr(filterArea)) return false;
      return true;
    });
  }, [subareas, effectiveFilterSede, filterArea]);

  const filteredBienes = useMemo(() => {
    return bienes.filter((b) =>
      matchesBienFilters(b, {
        effectiveFilterSede,
        filterArea,
        filterSubarea,
        filterEtiqueta,
        filterEstado,
        filterCondicion,
        searchQuery
      })
    );
  }, [bienes, effectiveFilterSede, filterArea, filterSubarea, filterEtiqueta, filterEstado, filterCondicion, searchQuery]);

  const allBajasHistory = useMemo(() => {
    const rows = [];
    filteredBienes.forEach((b) => {
      if (Array.isArray(b.bajas)) {
        b.bajas.forEach((bj) => {
          rows.push({ ...bj, asset: b });
        });
      }
    });
    return rows.sort((a, b) => new Date(b.fechaBaja || 0).getTime() - new Date(a.fechaBaja || 0).getTime());
  }, [filteredBienes]);

  const visibleBienes = useMemo(
    () => filteredBienes.slice(0, visibleInventoryLimit),
    [filteredBienes, visibleInventoryLimit]
  );

  const visibleHistory = useMemo(
    () => allBajasHistory.slice(0, visibleHistoryLimit),
    [allBajasHistory, visibleHistoryLimit]
  );

  const hasMoreInventoryItems = filteredBienes.length > visibleInventoryLimit || hasMoreRemote;
  const hasMoreHistoryItems = allBajasHistory.length > visibleHistoryLimit || hasMoreRemote;

  const handleLoadMoreInventory = async () => {
    if (isLoadingMore) return;
    if (filteredBienes.length > visibleInventoryLimit) {
      setVisibleInventoryLimit(prev => prev + ACTIVOS_LOAD_STEP);
      return;
    }
    if (!hasMoreRemote) return;
    setIsLoadingMore(true);
    try {
      await activosService.loadMoreBienes(currentUserRef.current, ACTIVOS_LOAD_STEP);
      setVisibleInventoryLimit(prev => prev + ACTIVOS_LOAD_STEP);
    } finally {
      setIsLoadingMore(false);
    }
  };

  const handleLoadMoreHistory = async () => {
    if (isLoadingMore) return;
    if (allBajasHistory.length > visibleHistoryLimit) {
      setVisibleHistoryLimit(prev => prev + ACTIVOS_LOAD_STEP);
      return;
    }
    if (!hasMoreRemote) return;
    setIsLoadingMore(true);
    try {
      await activosService.loadMoreBienes(currentUserRef.current, ACTIVOS_LOAD_STEP);
      setVisibleHistoryLimit(prev => prev + ACTIVOS_LOAD_STEP);
    } finally {
      setIsLoadingMore(false);
    }
  };

  const handleLoadAllBienes = async () => {
    if (isLoadingMore) return;
    if (!hasMoreRemote) {
      setVisibleInventoryLimit(Math.max(filteredBienes.length, ACTIVOS_INITIAL_PAGE_SIZE));
      setVisibleHistoryLimit(Math.max(allBajasHistory.length, ACTIVOS_INITIAL_PAGE_SIZE));
      return;
    }
    setIsLoadingMore(true);
    try {
      const all = await activosService.loadAllRemainingBienes(currentUserRef.current);
      setBienes(all);
      setVisibleInventoryLimit(Math.max(all.length, ACTIVOS_INITIAL_PAGE_SIZE));
      setVisibleHistoryLimit((prev) => Math.max(prev, all.length));
    } finally {
      setIsLoadingMore(false);
    }
  };

  const metrics = useMemo(() => {
    let registrosActivos = 0;
    let unidadesActivas = 0;
    let unidadesBaja = 0;

    bienes.forEach((b) => {
      const act = Number(b.cantidadActiva ?? 0);
      const baj = Number(b.cantidadBaja ?? 0);
      if (act > 0 && b.estado !== 'Dado de baja') registrosActivos++;
      unidadesActivas += act;
      unidadesBaja += baj;
    });
    return { registrosActivos, unidadesActivas, unidadesBaja };
  }, [bienes]);

  const activeFiltersCount = [
    Boolean(isAdmin && filterSede),
    Boolean(filterArea),
    Boolean(filterSubarea),
    Boolean(filterEtiqueta),
    filterEstado !== 'todos',
    filterCondicion !== 'todas'
  ].filter(Boolean).length;

  const handleResetFilters = () => {
    setSearchQuery('');
    if (isAdmin) setFilterSede('');
    setFilterArea('');
    setFilterSubarea('');
    setFilterEtiqueta('');
    setFilterEstado('todos');
    setFilterCondicion('todas');
  };

  const handleExportPdf = async () => {
    if (isExporting || (filteredBienes.length === 0 && !hasMoreRemote)) return;
    setIsExporting(true);
    try {
      let listToExport = filteredBienes;
      if (hasMoreRemote) {
        const allBienes = await activosService.loadAllRemainingBienes(currentUserRef.current);
        setBienes(allBienes);
        listToExport = allBienes.filter((b) =>
          matchesBienFilters(b, {
            effectiveFilterSede,
            filterArea,
            filterSubarea,
            filterEtiqueta,
            filterEstado,
            filterCondicion,
            searchQuery
          })
        );
      }
      if (listToExport.length === 0) return;
      await exportActivosPdf(listToExport, {
        sede: effectiveFilterSede,
        area: filterArea,
        subarea: filterSubarea,
        etiqueta: filterEtiqueta,
        estado: filterEstado,
        condicion: filterCondicion,
        search: searchQuery.trim()
      });
      playSuccessSound();
    } catch (err) {
      setDialog({
        isOpen: true,
        type: 'alert',
        variant: 'danger',
        title: 'Error al exportar PDF',
        message: err.message || 'No se pudo generar el reporte PDF.',
        confirmText: 'Entendido',
        onConfirm: closeDialog
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportExcel = async () => {
    if (isExporting || (filteredBienes.length === 0 && !hasMoreRemote)) return;
    setIsExporting(true);
    try {
      let listToExport = filteredBienes;
      if (hasMoreRemote) {
        const allBienes = await activosService.loadAllRemainingBienes(currentUserRef.current);
        setBienes(allBienes);
        listToExport = allBienes.filter((b) =>
          matchesBienFilters(b, {
            effectiveFilterSede,
            filterArea,
            filterSubarea,
            filterEtiqueta,
            filterEstado,
            filterCondicion,
            searchQuery
          })
        );
      }
      if (listToExport.length === 0) return;
      await exportActivosExcel(listToExport, {
        sede: effectiveFilterSede,
        area: filterArea,
        subarea: filterSubarea,
        etiqueta: filterEtiqueta,
        estado: filterEstado,
        condicion: filterCondicion,
        search: searchQuery.trim()
      });
      playSuccessSound();
    } catch (err) {
      setDialog({
        isOpen: true,
        type: 'alert',
        variant: 'danger',
        title: 'Error al exportar Excel',
        message: err.message || 'No se pudo generar el archivo Excel.',
        confirmText: 'Entendido',
        onConfirm: closeDialog
      });
    } finally {
      setIsExporting(false);
    }
  };

  if (!hasAccess) {
    return (
      <div className="max-w-xl mx-auto p-6 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 text-center space-y-3">
        <p className="text-sm font-bold text-slate-900 dark:text-white">Acceso restringido</p>
        <p className="text-xs text-slate-500">No cuentas con permisos para el módulo de Inventario de Activos.</p>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold cursor-pointer"
        >
          Volver al panel
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-5 pb-20 animate-fade-in">
      {/* Barra superior fija estilo Solicitar / Despachar */}
      <div className="sticky top-16 z-[45] bg-slate-50 dark:bg-slate-900 border-b border-slate-200/80 dark:border-slate-800 pt-2 pb-3 -mx-4 px-4 sm:-mx-6 sm:px-6 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-white dark:bg-slate-900 px-3 py-1.5 rounded-full border border-slate-200/80 dark:border-slate-800 shadow-sm cursor-pointer transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Volver al Inicio</span>
          </button>

          <div className="bg-slate-200/80 dark:bg-slate-800 p-1 rounded-full flex text-xs font-medium border border-transparent dark:border-slate-700/60">
            <button
              type="button"
              onClick={() => handleSwitchTab('inventario')}
              className={`px-3 py-1 rounded-full cursor-pointer transition-all duration-200 ${
                activeTab === 'inventario'
                  ? 'bg-white text-slate-900 shadow-sm font-semibold'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              Inventario ({filteredBienes.length})
            </button>
            <button
              type="button"
              onClick={() => handleSwitchTab('bajas')}
              className={`px-3 py-1 rounded-full flex items-center gap-1 cursor-pointer transition-all duration-200 ${
                activeTab === 'bajas'
                  ? 'bg-white text-slate-900 shadow-sm font-semibold'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>Historial ({allBajasHistory.length})</span>
            </button>
          </div>
        </div>

        {/* Barra de búsqueda unificada con botones de Filtros (Message Box) y Escáner integrados a la derecha */}
        <div className="flex items-center bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs pr-1.5 focus-within:border-blue-500 transition-colors">
          <div className="flex-1 min-w-0">
            <MarqueeSearchInput
              label="Buscar bien, código, marca, modelo o serie"
              placeholder="Ej. ACT-8K4M2P, HP AIO, HYTUJG749HN..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onClear={() => setSearchQuery('')}
              className="!border-0 !bg-transparent !shadow-none"
            />
          </div>

          <div className="flex items-center gap-1 pl-1 border-l border-slate-200/80 dark:border-slate-800 shrink-0">
            <button
              id="activos-filter-popover-btn"
              type="button"
              onClick={() => {
                if (isFiltersOpenRef.current) {
                  setIsFiltersOpen(false);
                  return;
                }
                setIsFiltersOpen(true);
              }}
              className={`relative p-2 rounded-xl transition-colors cursor-pointer ${
                isFiltersOpen || activeFiltersCount > 0
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                  : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
              title={isFiltersOpen ? 'Cerrar filtros' : 'Filtros de búsqueda'}
              aria-label={isFiltersOpen ? 'Cerrar filtros' : 'Filtros de búsqueda'}
            >
              <SlidersHorizontal className="w-4 h-4" />
              {activeFiltersCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-blue-600 text-white text-[9px] font-extrabold flex items-center justify-center shadow-xs">
                  {activeFiltersCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setIsFiltersOpen(false);
                setIsScannerOpen(true);
              }}
              className="p-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
              title="Escanear etiqueta de bien"
              aria-label="Escanear etiqueta de bien"
            >
              <ScanBarcode className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Encabezado, acciones y métricas (en Historial se muestra únicamente el listado limpio) */}
      {activeTab === 'inventario' ? (
        <>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
                Inventario de Activos
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isAdmin ? 'Vista global (Todas las sedes)' : `Sede asignada: ${currentUser?.sede || 'Sin sede'}`}
                {pendingSyncCount > 0 && (
                  <span className="ml-2 text-amber-600 dark:text-amber-400 font-semibold">
                    • {pendingSyncCount} {pendingSyncCount === 1 ? 'cambio en cola por sincronizar' : 'cambios en cola por sincronizar'}
                  </span>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setIsTagsOpen(true)}
                className="px-3.5 py-2 rounded-full bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 shadow-2xs cursor-pointer"
              >
                <Tag className="w-3.5 h-3.5 text-slate-500" />
                <span>Etiquetas</span>
              </button>
              <button
                type="button"
                onClick={() => setIsSubareasOpen(true)}
                className="px-3.5 py-2 rounded-full bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 shadow-2xs cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5 text-slate-500" />
                <span>Sub-áreas</span>
              </button>
              <button
                type="button"
                onClick={() => { setPlantillaPrefill(null); setIsPlantillasOpen(true); }}
                className="px-3.5 py-2 rounded-full bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 shadow-2xs cursor-pointer"
              >
                <Bookmark className="w-3.5 h-3.5 text-slate-500" />
                <span>Plantillas</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingAsset(null);
                  if (isAdmin) {
                    setIsLocationOpen(true);
                  } else {
                    setAdminLocationContext(null);
                    setIsFormOpen(true);
                  }
                }}
                className="px-4 py-2 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Registrar Bien</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-slate-200/80 dark:border-slate-800">
              <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">
                Registros Activos
              </span>
              <span className="text-xl sm:text-2xl font-extrabold font-mono text-slate-900 dark:text-white mt-0.5 block">
                {metrics.registrosActivos}
              </span>
            </div>
            <div className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-slate-200/80 dark:border-slate-800">
              <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">
                Unidades Vigentes
              </span>
              <span className="text-xl sm:text-2xl font-extrabold font-mono text-slate-900 dark:text-white mt-0.5 block">
                {metrics.unidadesActivas}
              </span>
            </div>
            <div className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-slate-200/80 dark:border-slate-800">
              <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">
                Bajas Registradas
              </span>
              <span className="text-xl sm:text-2xl font-extrabold font-mono text-slate-900 dark:text-white mt-0.5 block">
                {metrics.unidadesBaja}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            {hasMoreRemote ? (
              <span className="text-[11px] text-slate-400 dark:text-slate-500">
                Mostrando los últimos {bienes.length} registros cargados
              </span>
            ) : <span />}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportPdf}
                disabled={isExporting || (filteredBienes.length === 0 && !hasMoreRemote)}
                className="px-3 py-1.5 rounded-full bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-slate-500" />
                <span>Exportar PDF</span>
              </button>
              <button
                type="button"
                onClick={handleExportExcel}
                disabled={isExporting || (filteredBienes.length === 0 && !hasMoreRemote)}
                className="px-3 py-1.5 rounded-full bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-slate-500" />
                <span>Exportar Excel</span>
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="pt-1">
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Historial de Bajas y Reemplazos
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {isAdmin ? 'Movimientos registrados en todas las sedes' : `Movimientos registrados en ${currentUser?.sede || 'tu sede'}`}
          </p>
        </div>
      )}

      {/* Contenido principal */}
      {activeTab === 'inventario' ? (
        filteredBienes.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-10 border border-slate-200/80 dark:border-slate-800 text-center space-y-3">
            <Package className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
            <p className="text-sm font-bold text-slate-800 dark:text-slate-200">
              {bienes.length === 0 ? 'Sin bienes registrados todavía' : 'No hay resultados en los registros cargados'}
            </p>
            <p className="text-xs text-slate-400">
              {bienes.length === 0
                ? 'Usa "Registrar Bien" para inventariar equipos individuales o paquetes completos.'
                : 'Ajusta el buscador o limpia los filtros para ver más bienes.'}
            </p>
            {hasMoreRemote && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={handleLoadAllBienes}
                  disabled={isLoadingMore}
                  className="px-4 py-2 rounded-full bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {isLoadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Buscar en todo el inventario</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {visibleBienes.map((asset) => {
              const canManage = canUserManageAsset(asset, currentUser);
              const isDisposed = asset.estado === 'Dado de baja' || Number(asset.cantidadActiva ?? 0) === 0;
              const isGroup = asset.tipoRegistro === 'grupo' && Array.isArray(asset.componentes) && asset.componentes.length > 0;

              return (
                <div
                  key={asset.id}
                  onClick={() => setDetailState({ asset, scanHint: null })}
                  className="bg-white dark:bg-slate-900 rounded-3xl p-4 border border-slate-200/80 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 transition-all cursor-pointer space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        <span className="font-mono font-bold text-slate-700 dark:text-slate-300">
                          {asset.codigoInventario}
                        </span>
                        <span>&bull;</span>
                        <span>{asset.etiquetaNombre || 'Sin etiqueta'}</span>
                        <span>&bull;</span>
                        <span>{asset.condicionUso || 'Instalado'}</span>
                        {isGroup && (
                          <>
                            <span>&bull;</span>
                            <span>Grupo ({asset.componentes.length} piezas)</span>
                          </>
                        )}
                        {isDisposed && (
                          <>
                            <span>&bull;</span>
                            <span className="font-semibold text-red-600 dark:text-red-400">Dado de baja</span>
                          </>
                        )}
                      </div>

                      <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-snug">
                        {asset.nombre}
                      </h3>
                    </div>

                    <div className="text-right shrink-0">
                      <span className="text-sm font-extrabold font-mono text-slate-900 dark:text-white block">
                        {asset.cantidadActiva ?? 0} act.
                      </span>
                      {Number(asset.cantidadBaja || 0) > 0 && (
                        <span className="text-[11px] font-mono text-red-600 dark:text-red-400 block">
                          {asset.cantidadBaja} baja
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                    <span className="inline-flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-slate-400" />
                      <span>{[asset.sede, asset.area || 'General', asset.subarea].filter(Boolean).join(' • ')}</span>
                    </span>
                    {(asset.marca || asset.modelo || asset.numeroSerie) && (
                      <span className="text-slate-500 dark:text-slate-400">
                        {[asset.marca, asset.modelo, asset.numeroSerie].filter(Boolean).join(' • ')}
                      </span>
                    )}
                  </div>

                  {isGroup && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-1">
                      Incluye: {asset.componentes.map(c => c.nombre).join(', ')}
                    </p>
                  )}

                  {asset.observaciones && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-1">
                      Obs: {asset.observaciones}
                    </p>
                  )}

                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="text-[10px] text-slate-400">
                      Registrado por {asset.createdByNombre || asset.createdBy}
                    </span>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setDetailState({ asset, scanHint: null })}
                        className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Detalle</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setLabelsTarget(asset)}
                        className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>Etiquetas</span>
                      </button>
                      {canManage && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingAsset(asset);
                              setIsFormOpen(true);
                            }}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                            <span>Editar</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setBajaTarget(asset)}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-semibold text-red-600 dark:text-red-400 flex items-center gap-1 cursor-pointer"
                          >
                            <AlertTriangle className="w-3.5 h-3.5" />
                            <span>Baja</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {hasMoreInventoryItems && (
              <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={handleLoadMoreInventory}
                  disabled={isLoadingMore}
                  className="px-5 py-2.5 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 shadow-2xs cursor-pointer disabled:opacity-50"
                >
                  {isLoadingMore ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                  <span>{isLoadingMore ? 'Cargando...' : 'Ver 10 más'}</span>
                </button>
                {hasMoreRemote && (
                  <button
                    type="button"
                    onClick={handleLoadAllBienes}
                    disabled={isLoadingMore}
                    className="px-4 py-2.5 rounded-full text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/70 cursor-pointer disabled:opacity-50"
                  >
                    Cargar todo
                  </button>
                )}
              </div>
            )}
          </div>
        )
      ) : (
        /* Tab Historial de Bajas */
        allBajasHistory.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-10 border border-slate-200/80 dark:border-slate-800 text-center space-y-3">
            <AlertTriangle className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
            <p className="text-sm font-bold text-slate-800 dark:text-slate-200">Sin bajas registradas</p>
            <p className="text-xs text-slate-400">
              Las bajas parciales, totales y reemplazos aparecerán aquí conservando fecha y motivo.
            </p>
            {hasMoreRemote && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={handleLoadAllBienes}
                  disabled={isLoadingMore}
                  className="px-4 py-2 rounded-full bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {isLoadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Revisar en registros anteriores</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {visibleHistory.map((baja) => (
              <div
                key={baja.id}
                onClick={() => setDetailState({ asset: baja.asset, scanHint: null })}
                className="bg-white dark:bg-slate-900 rounded-3xl p-4 border border-slate-200/80 dark:border-slate-800 hover:border-slate-300 cursor-pointer space-y-1.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-[11px] text-slate-500">
                      <span className="font-mono font-bold text-slate-700 dark:text-slate-300">
                        {baja.asset.codigoInventario}
                      </span>
                      <span>&bull;</span>
                      <span>
                        {baja.tipoBaja === 'baja_y_reemplazo'
                          ? 'Baja y reemplazo'
                          : baja.tipoBaja === 'solo_reemplazo'
                          ? 'Solo reemplazo'
                          : 'Solo baja'}
                      </span>
                    </div>
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white mt-0.5">
                      {baja.asset.nombre}
                      {baja.componenteNombre ? ` — ${baja.componenteNombre}` : ''}
                      {baja.juegoNumero ? ` (Juego ${baja.juegoNumero})` : ''}
                    </h4>
                  </div>
                  <span className="text-xs font-mono font-bold text-red-600 dark:text-red-400 shrink-0">
                    -{baja.cantidadAfectada} unid.
                  </span>
                </div>

                <p className="text-xs text-slate-700 dark:text-slate-200">
                  <strong>Motivo:</strong> {baja.motivo}
                </p>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 pt-1">
                  <span>
                    {[baja.asset.sede, baja.asset.area, baja.asset.subarea].filter(Boolean).join(' • ')}
                  </span>
                  <span>
                    {formatShortDate(baja.fechaBaja)} • {baja.usuarioBajaNombre || baja.usuarioBaja}
                  </span>
                </div>
              </div>
            ))}

            {hasMoreHistoryItems && (
              <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={handleLoadMoreHistory}
                  disabled={isLoadingMore}
                  className="px-5 py-2.5 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 shadow-2xs cursor-pointer disabled:opacity-50"
                >
                  {isLoadingMore ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                  <span>{isLoadingMore ? 'Cargando...' : 'Ver 10 más'}</span>
                </button>
                {hasMoreRemote && (
                  <button
                    type="button"
                    onClick={handleLoadAllBienes}
                    disabled={isLoadingMore}
                    className="px-4 py-2.5 rounded-full text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/70 cursor-pointer disabled:opacity-50"
                  >
                    Cargar todo
                  </button>
                )}
              </div>
            )}
          </div>
        )
      )}

      {/* Modales */}
      <AssetLocationModal
        isOpen={isLocationOpen}
        onClose={() => setIsLocationOpen(false)}
        sedesList={sedesList}
        areasList={areasList}
        subareas={subareas}
        initialLocation={adminLocationContext}
        currentUser={currentUser}
        onConfirmLocation={(loc) => {
          setAdminLocationContext(loc);
          setIsLocationOpen(false);
          setEditingAsset(null);
          setIsFormOpen(true);
        }}
      />

      <AssetFormModal
        isOpen={isFormOpen}
        onClose={() => { setIsFormOpen(false); setEditingAsset(null); }}
        editingAsset={editingAsset}
        presetLocation={adminLocationContext}
        onRequestChangeLocation={(loc) => {
          setIsFormOpen(false);
          setAdminLocationContext(loc);
          setIsLocationOpen(true);
        }}
        sedesList={sedesList}
        areasList={areasList}
        etiquetas={etiquetas}
        subareas={subareas}
        plantillas={plantillas}
        onOpenPlantillas={(prefill) => {
          setPlantillaPrefill(prefill || null);
          setIsPlantillasOpen(true);
        }}
        currentUser={currentUser}
      />

      <AssetPlantillasModal
        isOpen={isPlantillasOpen}
        onClose={() => { setIsPlantillasOpen(false); setPlantillaPrefill(null); }}
        plantillas={plantillas}
        currentUser={currentUser}
        prefill={plantillaPrefill}
      />

      <AssetTagsModal
        isOpen={isTagsOpen}
        onClose={() => setIsTagsOpen(false)}
        etiquetas={etiquetas}
        currentUser={currentUser}
      />

      <AssetSubareasModal
        isOpen={isSubareasOpen}
        onClose={() => setIsSubareasOpen(false)}
        subareas={subareas}
        sedesList={sedesList}
        areasList={areasList}
        currentUser={currentUser}
      />

      <AssetBajaModal
        isOpen={Boolean(bajaTarget)}
        onClose={() => setBajaTarget(null)}
        asset={bajaTarget}
        currentUser={currentUser}
      />

      <AssetLabelsModal
        isOpen={Boolean(labelsTarget)}
        onClose={() => setLabelsTarget(null)}
        asset={labelsTarget}
      />

      <AssetDetailModal
        isOpen={Boolean(detailState.asset)}
        onClose={() => setDetailState({ asset: null, scanHint: null, scanMatch: null })}
        asset={detailState.asset}
        scanHint={detailState.scanHint}
        scanMatch={detailState.scanMatch}
        currentUser={currentUser}
        onEdit={(asset) => {
          setDetailState({ asset: null, scanHint: null, scanMatch: null });
          setEditingAsset(asset);
          setIsFormOpen(true);
        }}
        onLabels={(asset) => {
          setDetailState({ asset: null, scanHint: null, scanMatch: null });
          setLabelsTarget(asset);
        }}
        onBaja={(asset) => {
          setDetailState({ asset: null, scanHint: null, scanMatch: null });
          setBajaTarget(asset);
        }}
      />

      <AssetBarcodeScannerModal
        isOpen={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        bienes={bienes}
        hasMoreRemote={hasMoreRemote}
        onLoadAllForSearch={handleLoadAllBienes}
        onLookupRemoteCode={(rawCode) => activosService.findAssetByCodeOnDemand(rawCode, currentUserRef.current)}
        onAssetMatched={(match, rawCode) => {
          setIsScannerOpen(false);
          const hintParts = [rawCode];
          if (match.unitIndex) hintParts.push(`Grupo ${match.unitIndex}`);
          if (match.component?.nombre) hintParts.push(`Pieza: ${match.component.nombre}`);
          setDetailState({
            asset: match.asset,
            scanHint: hintParts.join(' • '),
            scanMatch: {
              rawCode: String(rawCode || '').trim(),
              unitIndex: match.unitIndex || null,
              componentId: match.component?.id || null,
              componentNombre: match.component?.nombre || null
            }
          });
        }}
      />

      <AssetFiltersPopover
        isOpen={isFiltersOpen}
        onClose={() => setIsFiltersOpen(false)}
        anchorId="activos-filter-popover-btn"
        isAdmin={isAdmin}
        sedesList={sedesList}
        areasOptions={filterAreasOptions}
        subareasOptions={filterSubareasOptions}
        etiquetas={etiquetas}
        filterSede={filterSede}
        setFilterSede={setFilterSede}
        filterArea={filterArea}
        setFilterArea={setFilterArea}
        filterSubarea={filterSubarea}
        setFilterSubarea={setFilterSubarea}
        filterEtiqueta={filterEtiqueta}
        setFilterEtiqueta={setFilterEtiqueta}
        filterEstado={filterEstado}
        setFilterEstado={setFilterEstado}
        filterCondicion={filterCondicion}
        setFilterCondicion={setFilterCondicion}
        activeCount={activeFiltersCount}
        onReset={handleResetFilters}
      />

      <ModalDialog
        isOpen={dialog.isOpen}
        type={dialog.type}
        title={dialog.title}
        message={dialog.message}
        variant={dialog.variant}
        confirmText={dialog.confirmText}
        onConfirm={dialog.onConfirm}
        onCancel={closeDialog}
      />
    </div>
  );
});
