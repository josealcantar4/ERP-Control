/**
 * Contenedor con soporte de gesto horizontal (deslizar a la derecha o izquierda)
 * sin interferir con el scroll vertical ni con botones internos interactivos.
 */

import React, { useRef, useState } from 'react';
import { BookmarkPlus, Trash2 } from 'lucide-react';

export function SwipeableRow({
  children,
  onSwipeRight,
  onSwipeLeft,
  rightLabel = 'Poca existencia',
  leftLabel = 'Quitar',
  threshold = 64,
  disabled = false,
  className = '',
  contentClassName = ''
}) {
  const startRef = useRef(null);
  const didSwipeRef = useRef(false);
  const [offsetX, setOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const canSwipeRight = typeof onSwipeRight === 'function' && !disabled;
  const canSwipeLeft = typeof onSwipeLeft === 'function' && !disabled;

  if (!canSwipeRight && !canSwipeLeft) {
    return <div className={className}>{children}</div>;
  }

  const isInteractiveTarget = (target) => {
    if (!target || typeof target.closest !== 'function') return false;
    return Boolean(target.closest('button, input, textarea, select, a, [data-no-swipe="true"]'));
  };

  const handlePointerDown = (e) => {
    if (disabled) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (isInteractiveTarget(e.target)) return;

    startRef.current = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      locked: null
    };
  };

  const handlePointerMove = (e) => {
    const start = startRef.current;
    if (!start || start.pointerId !== e.pointerId) return;

    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;

    if (start.locked === null) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        startRef.current = null;
        return;
      }
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        if ((dx > 0 && !canSwipeRight) || (dx < 0 && !canSwipeLeft)) {
          startRef.current = null;
          return;
        }
        start.locked = 'x';
        setIsDragging(true);
      } else {
        return;
      }
    }

    if (start.locked === 'x') {
      const minX = canSwipeLeft ? -108 : 0;
      const maxX = canSwipeRight ? 108 : 0;
      const clamped = Math.max(minX, Math.min(maxX, dx));
      setOffsetX(clamped);
    }
  };

  const finishSwipe = (e) => {
    const start = startRef.current;
    if (!start || (e && start.pointerId !== e.pointerId)) return;

    if (start.locked === 'x') {
      didSwipeRef.current = true;
      setTimeout(() => {
        didSwipeRef.current = false;
      }, 90);

      if (offsetX >= threshold && canSwipeRight) {
        onSwipeRight();
      } else if (offsetX <= -threshold && canSwipeLeft) {
        onSwipeLeft();
      }
    }

    startRef.current = null;
    setIsDragging(false);
    setOffsetX(0);
  };

  const handleClickCapture = (e) => {
    if (didSwipeRef.current) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const showingRight = offsetX > 6 && canSwipeRight;
  const showingLeft = offsetX < -6 && canSwipeLeft;
  const rightActive = offsetX >= threshold;
  const leftActive = offsetX <= -threshold;

  return (
    <div
      className={`relative overflow-hidden ${className}`}
      style={{ touchAction: 'pan-y' }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishSwipe}
      onPointerCancel={finishSwipe}
      onClickCapture={handleClickCapture}
    >
      {(showingRight || showingLeft) && (
        <div
          className={`absolute inset-0 flex items-center px-5 text-xs font-bold transition-colors pointer-events-none select-none ${
            showingRight
              ? (rightActive ? 'bg-blue-700 text-white justify-start' : 'bg-blue-600/90 text-white justify-start')
              : (leftActive ? 'bg-rose-600 text-white justify-end' : 'bg-rose-500/90 text-white justify-end')
          }`}
        >
          {showingRight ? (
            <span className="inline-flex items-center gap-1.5">
              <BookmarkPlus className="w-4 h-4 shrink-0" />
              <span>{rightLabel}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <span>{leftLabel}</span>
              <Trash2 className="w-4 h-4 shrink-0" />
            </span>
          )}
        </div>
      )}

      <div
        className={`relative ${contentClassName} ${isDragging ? '' : 'transition-transform duration-200 ease-out'}`}
        style={{ transform: offsetX !== 0 ? `translate3d(${offsetX}px, 0, 0)` : undefined }}
      >
        {children}
      </div>
    </div>
  );
}
