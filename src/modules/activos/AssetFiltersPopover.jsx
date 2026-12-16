/**
 * Popover tipo Message Box (análogo al de notificaciones) anclado al botón de filtros
 * dentro de la barra de búsqueda del Inventario de Activos.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { SlidersHorizontal, X, RotateCcw } from 'lucide-react';
import { CONDICIONES_USO } from './activosService';

export function AssetFiltersPopover({
  isOpen,
  onClose,
  anchorId = 'activos-filter-popover-btn',
  isAdmin = false,
  sedesList = [],
  areasOptions = [],
  subareasOptions = [],
  etiquetas = [],
  filterSede,
  setFilterSede,
  filterArea,
  setFilterArea,
  filterSubarea,
  setFilterSubarea,
  filterEtiqueta,
  setFilterEtiqueta,
  filterEstado,
  setFilterEstado,
  filterCondicion,
  setFilterCondicion,
  activeCount = 0,
  onReset
}) {
  const [shouldRender, setShouldRender] = useState(isOpen);
  const [isClosing, setIsClosing] = useState(false);
  const [coords, setCoords] = useState({
    top: 120,
    left: 16,
    width: 360,
    arrowLeft: 310
  });
  const isPointerDownInsideRef = useRef(false);

  useEffect(() => {
    if (isOpen) {
      setShouldRender(true);
      setIsClosing(false);
    } else if (shouldRender) {
      setIsClosing(true);
      const timer = setTimeout(() => {
        setShouldRender(false);
        setIsClosing(false);
      }, 180);
      return () => clearTimeout(timer);
    }
  }, [isOpen, shouldRender]);

  const updatePosition = useCallback(() => {
    const anchor = document.getElementById(anchorId);
    const viewportW = window.innerWidth;
    const boxWidth = Math.min(380, viewportW - 24);

    if (!anchor) {
      setCoords({
        top: 132,
        left: Math.max(12, viewportW - boxWidth - 16),
        width: boxWidth,
        arrowLeft: boxWidth - 40
      });
      return;
    }

    const rect = anchor.getBoundingClientRect();
    const anchorCenter = rect.left + rect.width / 2;

    let targetLeft = anchorCenter - boxWidth + 32;
    if (targetLeft + boxWidth > viewportW - 12) {
      targetLeft = viewportW - boxWidth - 12;
    }
    if (targetLeft < 12) {
      targetLeft = 12;
    }

    const arrowLeft = Math.max(24, Math.min(boxWidth - 24, anchorCenter - targetLeft));
    setCoords({
      top: Math.round(rect.bottom + 10),
      left: Math.round(targetLeft),
      width: Math.round(boxWidth),
      arrowLeft: Math.round(arrowLeft)
    });
  }, [anchorId]);

  useEffect(() => {
    if (!shouldRender) return;
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);

    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !isClosing) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);

    const handlePointerDown = (e) => {
      if (isClosing) return;
      const box = document.getElementById('activos-filters-messagebox-card');
      const btn = document.getElementById(anchorId);
      const insideBox = Boolean(box && (box === e.target || box.contains(e.target)));
      isPointerDownInsideRef.current = insideBox;
      if (insideBox) return;
      if (btn && (btn === e.target || btn.contains(e.target) || e.target.closest?.(`#${anchorId}`))) {
        return;
      }
      onClose();
    };

    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('touchstart', handlePointerDown, { passive: true });

    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('touchstart', handlePointerDown);
    };
  }, [shouldRender, isClosing, onClose, anchorId, updatePosition]);

  if (!shouldRender) return null;

  return createPortal(
    <>
      <div
        className={`fixed inset-0 z-40 bg-slate-900/5 sm:bg-transparent transition-opacity cursor-default ${
          isClosing ? 'animate-backdrop-exit' : 'animate-backdrop-enter'
        }`}
        onClick={isClosing ? undefined : () => {
          if (isPointerDownInsideRef.current) {
            isPointerDownInsideRef.current = false;
            return;
          }
          onClose();
        }}
        aria-hidden="true"
      />

      <div
        id="activos-filters-messagebox-card"
        role="dialog"
        aria-label="Filtros de Inventario de Activos"
        className={`fixed z-[60] bg-white dark:bg-slate-900 rounded-3xl shadow-2xl shadow-slate-900/20 border border-slate-200 dark:border-slate-800 flex flex-col max-h-[80vh] overscroll-contain ${
          isClosing ? 'animate-popover-exit pointer-events-none' : 'animate-popover-enter'
        }`}
        style={{
          top: `${coords.top}px`,
          left: `${coords.left}px`,
          width: `${coords.width}px`,
          transformOrigin: `${coords.arrowLeft}px -8px`
        }}
      >
        <div
          className="absolute -top-[7px] w-3.5 h-3.5 bg-white dark:bg-slate-900 border-t border-l border-slate-200 dark:border-slate-800 z-20 pointer-events-none"
          style={{
            left: `${coords.arrowLeft}px`,
            transform: 'translateX(-50%) rotate(45deg)'
          }}
          aria-hidden="true"
        />

        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-white dark:bg-slate-900 rounded-t-3xl shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center">
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </div>
            <div>
              <h3 className="text-xs font-bold text-slate-900 dark:text-white leading-tight">
                Filtros de Búsqueda
              </h3>
              <p className="text-[10px] text-slate-400">
                {activeCount > 0 ? `${activeCount} filtro(s) activo(s)` : 'Refinar resultados del inventario'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center text-slate-500 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto">
          {isAdmin && (
            <div>
              <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">Sede</label>
              <select
                value={filterSede}
                onChange={(e) => {
                  setFilterSede(e.target.value);
                  setFilterArea('');
                  setFilterSubarea('');
                }}
                className="w-full bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="">Todas las sedes</option>
                {sedesList.map(s => (
                  <option key={s.id} value={s.nombre}>{s.nombre}</option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">Área</label>
              <select
                value={filterArea}
                onChange={(e) => {
                  setFilterArea(e.target.value);
                  setFilterSubarea('');
                }}
                className="w-full bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2 text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="">Todas</option>
                <option value="__general__">General / Toda la sede</option>
                {areasOptions.map(aName => (
                  <option key={aName} value={aName}>{aName}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">Sub-área</label>
              <select
                value={filterSubarea}
                onChange={(e) => setFilterSubarea(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2 text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="">Todas</option>
                <option value="__none__">Sin sub-área</option>
                {subareasOptions.map(sb => (
                  <option key={sb.id} value={sb.nombre}>
                    {filterArea ? sb.nombre : `${sb.nombre} (${sb.area || 'General'})`}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">Etiqueta</label>
              <select
                value={filterEtiqueta}
                onChange={(e) => setFilterEtiqueta(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2 text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="">Todas</option>
                {etiquetas.map(t => (
                  <option key={t.id} value={t.nombre}>{t.nombre}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">Estado</label>
              <select
                value={filterEstado}
                onChange={(e) => setFilterEstado(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2 text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="todos">Todos</option>
                <option value="En buen estado">En buen estado</option>
                <option value="Dado de baja">Con / Dado de baja</option>
                <option value="parciales">Baja parcial</option>
              </select>
            </div>
          </div>

          <div>
            <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">Situación operativa</label>
            <select
              value={filterCondicion}
              onChange={(e) => setFilterCondicion(e.target.value)}
              className="w-full bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2 text-xs text-slate-800 dark:text-slate-100"
            >
              <option value="todas">Todas</option>
              {CONDICIONES_USO.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-900 rounded-b-3xl">
          <button
            type="button"
            disabled={activeCount === 0}
            onClick={onReset}
            className="px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Limpiar</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
          >
            Listo
          </button>
        </div>
      </div>
    </>,
    document.body
  );
}
