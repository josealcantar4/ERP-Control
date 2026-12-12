/**
 * Contenedor integrado con pestañas estilo Chrome para alternar entre las unidades de un grupo,
 * con desplazamiento horizontal suave automático al pulsar pestañas cercanas a los extremos.
 */

import React, { useEffect, useRef } from 'react';

export function AssetUnitChromeTabs({
  tabs = [],
  activeIndex = 0,
  onSelect,
  subtitle = '',
  children
}) {
  const tablistRef = useRef(null);
  const tabRefs = useRef([]);
  const prevIndexRef = useRef(activeIndex);

  useEffect(() => {
    const container = tablistRef.current;
    const tabEl = tabRefs.current[activeIndex];
    if (!container || !tabEl || tabs.length <= 1) {
      prevIndexRef.current = activeIndex;
      return;
    }

    const prevIndex = prevIndexRef.current;
    prevIndexRef.current = activeIndex;

    const cWidth = container.clientWidth;
    const cLeft = container.scrollLeft;
    const cRight = cLeft + cWidth;
    const maxScroll = Math.max(0, container.scrollWidth - cWidth);
    if (maxScroll <= 0) return;

    const prevEl = activeIndex > 0 ? tabRefs.current[activeIndex - 1] : null;
    const nextEl = activeIndex < tabs.length - 1 ? tabRefs.current[activeIndex + 1] : null;

    // Dejar margen suficiente para que la siguiente/anterior pestaña completa (y la curva Chrome de 10px) quede visible
    const desiredRight = nextEl
      ? nextEl.offsetLeft + nextEl.offsetWidth + 16
      : tabEl.offsetLeft + tabEl.offsetWidth + 14;
    const desiredLeft = prevEl
      ? Math.max(0, prevEl.offsetLeft - 16)
      : Math.max(0, tabEl.offsetLeft - 14);

    let targetScroll = null;
    const needsRightReveal = desiredRight > cRight;
    const needsLeftReveal = desiredLeft < cLeft;

    if (needsRightReveal && !needsLeftReveal) {
      targetScroll = Math.min(maxScroll, desiredRight - cWidth);
    } else if (needsLeftReveal && !needsRightReveal) {
      targetScroll = Math.max(0, desiredLeft);
    } else if (needsRightReveal && needsLeftReveal) {
      if (activeIndex >= prevIndex) {
        targetScroll = Math.min(maxScroll, desiredRight - cWidth);
      } else {
        targetScroll = Math.max(0, desiredLeft);
      }
    }

    // Asegurar que la propia pestaña pulsada nunca quede fuera de cuadro en pantallas muy angostas
    if (targetScroll !== null) {
      const tabLeftLimit = Math.max(0, tabEl.offsetLeft - 14);
      const tabRightLimit = Math.min(maxScroll, tabEl.offsetLeft + tabEl.offsetWidth + 14 - cWidth);
      if (targetScroll > tabLeftLimit) {
        targetScroll = tabLeftLimit;
      } else if (targetScroll < tabRightLimit) {
        targetScroll = tabRightLimit;
      }

      if (Math.abs(targetScroll - cLeft) > 2) {
        container.scrollTo({ left: targetScroll, behavior: 'smooth' });
      }
    }
  }, [activeIndex, tabs.length]);

  if (!Array.isArray(tabs) || tabs.length <= 1) {
    return <>{children}</>;
  }

  return (
    <div className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-2xs">
      {/* Barra superior estilo Chrome (sin barra de scroll visible, con desplazamiento suave automático) */}
      <div
        ref={tablistRef}
        role="tablist"
        aria-label="Unidades del grupo"
        className="relative bg-slate-200/75 dark:bg-slate-800/90 pt-2 px-3 flex items-end gap-0.5 overflow-x-auto scroll-smooth [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab, idx) => {
          const isActive = idx === activeIndex;
          const nextIsActive = idx + 1 === activeIndex;
          const showDivider = !isActive && !nextIsActive && idx < tabs.length - 1;

          return (
            <React.Fragment key={tab.key ?? idx}>
              <button
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onSelect(idx)}
                className={`relative px-3.5 py-2 text-[11px] font-semibold flex items-center gap-1.5 shrink-0 select-none cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 ${
                  isActive
                    ? 'z-10 rounded-t-xl bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-bold shadow-[0_-1px_4px_rgba(15,23,42,0.05)]'
                    : 'mb-1 py-1.5 rounded-t-lg text-slate-600 dark:text-slate-400 hover:bg-slate-300/60 dark:hover:bg-slate-700/60 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {isActive && (
                  <>
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 10 10"
                      className="pointer-events-none absolute bottom-0 -left-[10px] w-[10px] h-[10px] text-white dark:text-slate-900"
                    >
                      <path d="M 10 10 L 0 10 A 10 10 0 0 0 10 0 Z" fill="currentColor" />
                    </svg>
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 10 10"
                      className="pointer-events-none absolute bottom-0 -right-[10px] w-[10px] h-[10px] text-white dark:text-slate-900"
                    >
                      <path d="M 0 10 L 10 10 A 10 10 0 0 1 0 0 Z" fill="currentColor" />
                    </svg>
                  </>
                )}

                <span>{tab.label}</span>

                {tab.badgeText ? (
                  <span className="px-1.5 py-0.5 rounded-full bg-blue-100 dark:bg-blue-900/60 text-blue-700 dark:text-blue-300 text-[9px] font-bold leading-none">
                    {tab.badgeText}
                  </span>
                ) : tab.hasIndicator ? (
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      isActive ? 'bg-blue-600 dark:bg-blue-400' : 'bg-blue-500/80'
                    }`}
                    title="Con datos capturados"
                  />
                ) : null}
              </button>

              {showDivider && (
                <span
                  aria-hidden="true"
                  className="w-px h-3.5 bg-slate-300 dark:bg-slate-700 self-center mb-1 shrink-0"
                />
              )}
            </React.Fragment>
          );
        })}
      </div>

      {/* Cuerpo integrado conectado directamente a la pestaña activa */}
      <div className="p-3 sm:p-3.5 bg-white dark:bg-slate-900 space-y-3">
        {subtitle && (
          <p className="text-[11px] text-slate-500 dark:text-slate-400 px-0.5">
            {subtitle}
          </p>
        )}
        {children}
      </div>
    </div>
  );
}
