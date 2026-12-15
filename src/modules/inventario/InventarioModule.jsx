/**
 * Módulo principal de Inventario Físico de Productos (Firestore ligero + IndexedDB local).
 * La suscripción onSnapshot solo se activa mientras el módulo está abierto y sobre la sesión activa.
 */

import React, { useState, useEffect, useCallback } from 'react';
import { ArrowLeft, WifiOff } from 'lucide-react';
import { organizationService } from '../usuarios/organizationService';
import { inventarioService, canUserAccessInventario } from './inventarioService';
import { inventarioStorage } from './inventarioStorage';
import { InventarioSetupPanel } from './InventarioSetupPanel';
import { InventarioBlocksLobby } from './InventarioBlocksLobby';
import { InventarioCountingScreen } from './InventarioCountingScreen';
import { InventarioClosingPanel } from './InventarioClosingPanel';
import { ModalDialog } from '../../shared/ModalDialog';

export const InventarioModule = React.memo(function InventarioModule({ currentUser, onBack }) {
  const hasAccess = canUserAccessInventario(currentUser);

  const [sedesList, setSedesList] = useState([]);
  const [sessionCode, setSessionCode] = useState(() => inventarioService.getSavedActiveSessionCode());
  const [sessionDoc, setSessionDoc] = useState(null);
  const [hydratedCatalog, setHydratedCatalog] = useState(null);
  const [closedOnlyView, setClosedOnlyView] = useState(false);

  const [view, setView] = useState('lobby'); // 'lobby' | 'counting' | 'closing'
  const [activeBloqueId, setActiveBloqueId] = useState('');
  const [isRestoring, setIsRestoring] = useState(() => Boolean(inventarioService.getSavedActiveSessionCode()));
  const [isOffline, setIsOffline] = useState(() => (typeof navigator !== 'undefined' ? !navigator.onLine : false));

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

  const showError = useCallback((msg, title = 'Aviso') => {
    setDialog({
      isOpen: true,
      type: 'alert',
      variant: 'danger',
      title,
      message: msg,
      confirmText: 'Entendido',
      onConfirm: closeDialog
    });
  }, []);

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (!hasAccess) return;
    const unsubSedes = organizationService.subscribeSedes(setSedesList);
    return () => {
      if (typeof unsubSedes === 'function') unsubSedes();
    };
  }, [hasAccess]);

  // Restaurar sesión guardada al recargar (lee IndexedDB local con 0 lecturas a paquete/)
  useEffect(() => {
    if (!hasAccess || !sessionCode || hydratedCatalog || closedOnlyView) {
      setIsRestoring(false);
      return;
    }

    let active = true;
    const restore = async () => {
      try {
        const res = await inventarioService.joinSession(sessionCode);
        if (!active) return;
        setSessionDoc(res.sessionDoc);
        setHydratedCatalog(res.hydratedCatalog);
        setClosedOnlyView(Boolean(res.closedOnly));

        const localMeta = await inventarioStorage.getSessionMeta(res.codigoSesion);
        if (res.closedOnly) {
          setView('closing');
        } else if (localMeta?.activeBloqueId && res.sessionDoc?.bloques?.[localMeta.activeBloqueId]?.estado === 'en_progreso') {
          setActiveBloqueId(localMeta.activeBloqueId);
          setView('counting');
        } else {
          setView('lobby');
        }
      } catch (_err) {
        if (active) {
          inventarioService.setSavedActiveSessionCode('');
          setSessionCode('');
          setSessionDoc(null);
          setHydratedCatalog(null);
        }
      } finally {
        if (active) setIsRestoring(false);
      }
    };
    restore();
    return () => { active = false; };
  }, [hasAccess, sessionCode, hydratedCatalog, closedOnlyView]);

  // Suscripción única ligera sobre inventarios/{codigoSesion}
  useEffect(() => {
    if (!hasAccess || !sessionCode) return;
    const unsub = inventarioService.subscribeSession(
      sessionCode,
      (docData) => {
        if (docData) setSessionDoc(docData);
      }
    );
    return () => {
      if (typeof unsub === 'function') unsub();
    };
  }, [hasAccess, sessionCode]);

  const handleSessionReady = async (res) => {
    setSessionCode(res.codigoSesion);
    setSessionDoc(res.sessionDoc);
    setHydratedCatalog(res.hydratedCatalog || null);
    setClosedOnlyView(Boolean(res.closedOnly));

    const localMeta = await inventarioStorage.getSessionMeta(res.codigoSesion);
    if (res.closedOnly) {
      setView('closing');
    } else if (localMeta?.activeBloqueId && res.sessionDoc?.bloques?.[localMeta.activeBloqueId]?.estado === 'en_progreso') {
      setActiveBloqueId(localMeta.activeBloqueId);
      setView('counting');
    } else {
      setView('lobby');
    }
  };

  const handleTakeBlock = async (bloqueId) => {
    try {
      await inventarioService.takeBlock(sessionCode, bloqueId, currentUser);
      setActiveBloqueId(bloqueId);
      setView('counting');
    } catch (err) {
      showError(err?.message || 'No se pudo tomar el bloque.', 'Bloque no disponible');
    }
  };

  const handleReleaseBlock = (bloqueId) => {
    setDialog({
      isOpen: true,
      type: 'confirm',
      variant: 'danger',
      title: 'Liberar bloque',
      message: 'El bloque volverá a estar disponible conservando su último respaldo remoto para quien lo retome. ¿Continuar?',
      confirmText: 'Liberar bloque',
      onConfirm: async () => {
        closeDialog();
        try {
          await inventarioService.releaseBlock(sessionCode, bloqueId);
          if (activeBloqueId === bloqueId) {
            setActiveBloqueId('');
            setView('lobby');
          }
        } catch (err) {
          showError(err?.message || 'No se pudo liberar el bloque.');
        }
      }
    });
  };

  const handleLeaveSession = () => {
    inventarioService.setSavedActiveSessionCode('');
    setSessionCode('');
    setSessionDoc(null);
    setHydratedCatalog(null);
    setClosedOnlyView(false);
    setActiveBloqueId('');
    setView('lobby');
  };

  if (!hasAccess) {
    return (
      <div className="max-w-xl mx-auto p-6 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 text-center space-y-3">
        <p className="text-sm font-bold text-slate-900 dark:text-white">Acceso restringido</p>
        <p className="text-xs text-slate-500">No cuentas con permiso para el módulo de Inventario Físico.</p>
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

  const activeBloque = activeBloqueId ? sessionDoc?.bloques?.[activeBloqueId] : null;

  return (
    <div className="max-w-4xl mx-auto space-y-5 pb-20 animate-fade-in">
      {/* Barra superior fija estilo Activos */}
      <div className="sticky top-16 z-30 bg-slate-50 dark:bg-slate-900 border-b border-slate-200/80 dark:border-slate-800 pt-2 pb-3 -mx-4 px-4 sm:-mx-6 sm:px-6 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-white dark:bg-slate-900 px-3 py-1.5 rounded-full border border-slate-200/80 dark:border-slate-800 shadow-sm cursor-pointer transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Volver al Inicio</span>
        </button>

        <div className="flex items-center gap-2">
          {isOffline && (
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-600 dark:text-amber-400">
              <WifiOff className="w-3.5 h-3.5" />
              <span>Sin conexión (conteo local activo)</span>
            </span>
          )}
          {sessionDoc?.codigoSesion && (
            <span className="text-xs font-mono font-bold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 px-3 py-1 rounded-full border border-slate-200/80 dark:border-slate-800">
              {sessionDoc.codigoSesion}
            </span>
          )}
        </div>
      </div>

      {isRestoring ? (
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-8 border border-slate-200/80 dark:border-slate-800 text-center text-xs text-slate-500">
          Restaurando sesión de inventario...
        </div>
      ) : !sessionDoc ? (
        <InventarioSetupPanel
          currentUser={currentUser}
          sedesList={sedesList}
          onSessionReady={handleSessionReady}
          onError={(msg) => showError(msg)}
        />
      ) : view === 'counting' && activeBloque && hydratedCatalog ? (
        <InventarioCountingScreen
          sessionDoc={sessionDoc}
          bloque={activeBloque}
          hydratedCatalog={hydratedCatalog}
          currentUser={currentUser}
          isOffline={isOffline}
          onBackToLobby={() => setView('lobby')}
          onBlockCompleted={() => {
            setActiveBloqueId('');
            setView('lobby');
          }}
        />
      ) : view === 'closing' ? (
        <InventarioClosingPanel
          sessionDoc={sessionDoc}
          hydratedCatalog={hydratedCatalog}
          currentUser={currentUser}
          closedModeOnly={closedOnlyView}
          onBackToLobby={() => setView('lobby')}
        />
      ) : (
        <InventarioBlocksLobby
          sessionDoc={sessionDoc}
          currentUser={currentUser}
          isOffline={isOffline}
          onTakeBlock={handleTakeBlock}
          onOpenBlock={(id) => {
            setActiveBloqueId(id);
            setView('counting');
          }}
          onReleaseBlock={handleReleaseBlock}
          onOpenConsolidation={() => setView('closing')}
          onOpenClosedReport={() => setView('closing')}
          onLeaveSession={handleLeaveSession}
        />
      )}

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
