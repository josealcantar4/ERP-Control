/**
 * Modal de escaneo exclusivo para etiquetas y números de serie de bienes del Inventario de Activos.
 * Recuerda el último lente seleccionado, estado del flash y zoom sin afectar al escáner de pedidos.
 */

import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import {
  X,
  ScanBarcode,
  AlertCircle,
  Zap,
  ZapOff,
  SwitchCamera,
  Loader2,
  Package,
  ZoomIn
} from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import { findAssetByScannedCode } from './activosService';
import { MarqueeSearchInput, playCheckSound } from '../../shared';

const ASSETS_SCANNER_STORAGE_KEY = 'erp_activos_scanner_settings';

const ASSET_BARCODE_FORMATS = [
  Html5QrcodeSupportedFormats.CODE_128,
  Html5QrcodeSupportedFormats.CODE_39,
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.ITF
];

function getStoredAssetCameraSettings() {
  try {
    const raw = localStorage.getItem(ASSETS_SCANNER_STORAGE_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      return {
        torch: Boolean(data.torch),
        zoom: typeof data.zoom === 'number' ? data.zoom : 1,
        cameraId: data.cameraId || null
      };
    }
  } catch {
    // ignorar error de lectura localStorage
  }
  return { torch: false, zoom: 1, cameraId: null };
}

function saveAssetCameraSettings(partialSettings) {
  try {
    const current = getStoredAssetCameraSettings();
    localStorage.setItem(
      ASSETS_SCANNER_STORAGE_KEY,
      JSON.stringify({ ...current, ...partialSettings })
    );
  } catch {
    // ignorar error de escritura localStorage
  }
}

function classifyAssetCamera(deviceOrLabel, index = 0, totalCount = 1) {
  const rawLabel = typeof deviceOrLabel === 'string'
    ? deviceOrLabel
    : (deviceOrLabel?.label || '');
  const l = rawLabel.toLowerCase();

  if (
    l.includes('front') ||
    l.includes('frontal') ||
    l.includes('delantera') ||
    l.includes('selfie') ||
    l.includes('user') ||
    l.includes('facing front') ||
    l.includes('camera2 1') ||
    (l.includes('camera 1') && !l.includes('camera 10'))
  ) {
    return { type: 'front', label: 'Frontal', sortOrder: 90 };
  }

  if (
    l.includes('0.5') ||
    l.includes('0,5') ||
    l.includes('0.6') ||
    l.includes('0,6') ||
    l.includes('ultra') ||
    l.includes('ultrawide') ||
    l.includes('gran angular') ||
    l.includes('wide-angle') ||
    l.includes('camera2 2') ||
    (l.includes('camera 2') && !l.includes('camera 20'))
  ) {
    return { type: 'wide', label: '0.5x Ultra', sortOrder: 20 };
  }

  if (
    l.includes('tele') ||
    l.includes('periscope') ||
    l.includes('periscopio') ||
    l.includes('camera2 3') ||
    (l.includes('camera 3') && !l.includes('camera 30'))
  ) {
    if (l.includes('3x')) return { type: 'tele', label: '3x Tele', sortOrder: 30 };
    if (l.includes('2x')) return { type: 'tele', label: '2x Tele', sortOrder: 30 };
    if (l.includes('5x')) return { type: 'tele', label: '5x Tele', sortOrder: 30 };
    return { type: 'tele', label: 'Telefoto', sortOrder: 30 };
  }

  if (l.includes('macro') || l.includes('cercano')) {
    return { type: 'macro', label: 'Macro', sortOrder: 40 };
  }

  if (
    l.includes('main') ||
    l.includes('principal') ||
    l.includes('primary') ||
    l.includes('1x') ||
    l.includes('1.0') ||
    l.includes('camera2 0') ||
    (l.includes('camera 0') && !l.includes('camera 00')) ||
    l.includes('back 0') ||
    l.includes('rear 0') ||
    l.includes('facing back') ||
    l === 'back camera' ||
    l === 'cámara trasera'
  ) {
    return { type: 'main', label: '1x Principal', sortOrder: 10 };
  }

  if (index === 0) return { type: 'main', label: '1x Principal', sortOrder: 10 };
  if (index === 1 && totalCount === 2) return { type: 'front', label: 'Frontal', sortOrder: 90 };
  if (index === 1) return { type: 'wide', label: '0.5x Ultra', sortOrder: 20 };
  return { type: 'aux', label: `Lente ${index + 1}`, sortOrder: 50 + index };
}

function prepareAssetCameraList(devices = []) {
  if (!devices || devices.length === 0) return [];
  const classified = devices.map((dev, idx) => {
    const info = classifyAssetCamera(dev, idx, devices.length);
    return {
      ...dev,
      cameraType: info.type,
      displayName: info.label,
      sortOrder: info.sortOrder
    };
  });
  classified.sort((a, b) => a.sortOrder - b.sortOrder);
  return classified;
}

export function AssetBarcodeScannerModal({
  isOpen,
  onClose,
  bienes = [],
  onAssetMatched,
  onRawCodeScanned = null,
  onLookupRemoteCode = null,
  hasMoreRemote = false,
  onLoadAllForSearch = null
}) {
  const { shouldRender, isClosing } = useModalAnimation({ isOpen, onClose });
  const scannerRef = useRef(null);
  const sessionIdRef = useRef(0);
  const lastScanRef = useRef({ code: '', ts: 0 });
  const mountedRef = useRef(false);
  const bienesRef = useRef(bienes);
  const onAssetMatchedRef = useRef(onAssetMatched);
  const onRawCodeScannedRef = useRef(onRawCodeScanned);
  const onLookupRemoteCodeRef = useRef(onLookupRemoteCode);
  const focusResetTimerRef = useRef(null);

  useEffect(() => {
    bienesRef.current = bienes;
    onAssetMatchedRef.current = onAssetMatched;
    onRawCodeScannedRef.current = onRawCodeScanned;
    onLookupRemoteCodeRef.current = onLookupRemoteCode;
  }, [bienes, onAssetMatched, onRawCodeScanned, onLookupRemoteCode]);

  const [cameraError, setCameraError] = useState('');
  const [isStarting, setIsStarting] = useState(false);
  const [availableCameras, setAvailableCameras] = useState([]);
  const [selectedCameraId, setSelectedCameraId] = useState(() => getStoredAssetCameraSettings().cameraId);
  const [cameraLabel, setCameraLabel] = useState('');
  const [isTorchOn, setIsTorchOn] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);
  const [zoomCaps, setZoomCaps] = useState(null);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [focusRing, setFocusRing] = useState(null);
  const [manualQuery, setManualQuery] = useState('');
  const [scanFeedback, setScanFeedback] = useState('');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (focusResetTimerRef.current) clearTimeout(focusResetTimerRef.current);
    };
  }, []);

  const stopScanner = useCallback(async () => {
    if (focusResetTimerRef.current) {
      clearTimeout(focusResetTimerRef.current);
      focusResetTimerRef.current = null;
    }
    const inst = scannerRef.current;
    scannerRef.current = null;
    if (inst) {
      try {
        if (inst.isScanning) {
          await inst.stop();
        }
      } catch {
        // ignorar al detener
      }
      try {
        await inst.clear();
      } catch {
        // ignorar al limpiar
      }
    }
    const container = document.getElementById('asset-barcode-camera-view');
    if (container) {
      const videos = container.querySelectorAll('video');
      videos.forEach((v) => {
        try {
          const stream = v.srcObject;
          if (stream && typeof stream.getTracks === 'function') {
            stream.getTracks().forEach((t) => {
              try { t.stop(); } catch { /* noop */ }
            });
          }
          v.srcObject = null;
        } catch {
          // ignorar
        }
      });
      try {
        container.innerHTML = '';
      } catch {
        // ignorar
      }
    }
    if (mountedRef.current) {
      setIsTorchOn(false);
      setHasTorch(false);
      setZoomCaps(null);
      setZoomLevel(1);
      setFocusRing(null);
    }
  }, []);

  const handleDecodedCode = useCallback(async (decodedText) => {
    const clean = String(decodedText || '').replace(/[\r\n\t\0]/g, '').trim();
    if (!clean) return;

    const now = Date.now();
    if (lastScanRef.current.code === clean && now - lastScanRef.current.ts < 1500) {
      return;
    }
    lastScanRef.current = { code: clean, ts: now };

    if (onRawCodeScannedRef.current) {
      playCheckSound();
      if (navigator.vibrate) {
        try { navigator.vibrate(50); } catch { /* noop */ }
      }
      onRawCodeScannedRef.current(clean);
      return;
    }

    const match = findAssetByScannedCode(clean, bienesRef.current);
    if (match) {
      playCheckSound();
      if (navigator.vibrate) {
        try { navigator.vibrate(50); } catch { /* noop */ }
      }
      onAssetMatchedRef.current?.(match, clean);
      return;
    }

    if (onLookupRemoteCodeRef.current) {
      setScanFeedback(`Buscando "${clean}" en el resto del inventario...`);
      try {
        const remoteMatch = await onLookupRemoteCodeRef.current(clean);
        if (remoteMatch && mountedRef.current) {
          playCheckSound();
          if (navigator.vibrate) {
            try { navigator.vibrate(50); } catch { /* noop */ }
          }
          onAssetMatchedRef.current?.(remoteMatch, clean);
          return;
        }
      } catch {
        // continuar con el aviso estándar
      }
    }

    if (mountedRef.current) {
      setScanFeedback(`Código "${clean}" leído, sin coincidencia exacta en bienes visibles.`);
    }
  }, []);

  const configureTrack = useCallback(async (sortedCameras, targetCamId, storedSettings) => {
    try {
      const videoElem = document.querySelector('#asset-barcode-camera-view video');
      if (!videoElem) return;
      videoElem.muted = true;
      videoElem.playsInline = true;
      videoElem.autoplay = true;
      if (videoElem.paused) {
        videoElem.play().catch(() => {});
      }

      const track = videoElem?.srcObject?.getVideoTracks?.()?.[0];
      if (!track) return;

      const caps = track.getCapabilities ? track.getCapabilities() : {};
      if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
        try {
          await track.applyConstraints({
            advanced: [{ focusMode: 'continuous' }]
          });
        } catch {
          // hardware sin soporte de constraint
        }
      }

      const matchedCam =
        (track.label && sortedCameras.find(c => c.label === track.label)) ||
        (targetCamId && sortedCameras.find(c => c.id === targetCamId)) ||
        sortedCameras[0];
      if (matchedCam) {
        if (mountedRef.current) {
          setCameraLabel(matchedCam.displayName);
          if (matchedCam.id) {
            saveAssetCameraSettings({ cameraId: matchedCam.id });
          }
        }
      } else if (track.label && mountedRef.current) {
        setCameraLabel(classifyAssetCamera(track.label, 0, sortedCameras.length || 1).label);
      }

      const supportsTorch = Boolean(caps.torch);
      if (mountedRef.current) {
        setHasTorch(supportsTorch);
      }

      if (caps.zoom && caps.zoom.max > caps.zoom.min) {
        const minZ = Number(caps.zoom.min || 1);
        const maxZ = Number(caps.zoom.max || 4);
        const clampedZoom = Math.min(maxZ, Math.max(minZ, Number(storedSettings.zoom || minZ)));
        if (mountedRef.current) {
          setZoomCaps({ min: minZ, max: maxZ });
          setZoomLevel(clampedZoom);
        }
        if (clampedZoom > minZ) {
          try {
            await track.applyConstraints({ advanced: [{ zoom: clampedZoom }] });
          } catch {
            // ignorar zoom inicial si el lente activo no acepta el valor
          }
        }
      } else if (mountedRef.current) {
        setZoomCaps(null);
      }

      if (supportsTorch && storedSettings.torch) {
        try {
          await track.applyConstraints({ advanced: [{ torch: true }] });
          if (mountedRef.current) setIsTorchOn(true);
        } catch {
          if (mountedRef.current) setIsTorchOn(false);
        }
      } else if (mountedRef.current) {
        setIsTorchOn(false);
      }
    } catch {
      // ignorar errores de configuración de capacidades
    }
  }, []);

  const startScanner = useCallback(async (explicitCamId = null) => {
    if (!isOpen || !shouldRender) return;
    const mySessionId = ++sessionIdRef.current;
    await stopScanner();
    if (sessionIdRef.current !== mySessionId || !mountedRef.current || !isOpen) return;

    setCameraError('');
    setScanFeedback('');
    setIsStarting(true);

    try {
      const stored = getStoredAssetCameraSettings();
      let devices = [];
      try {
        devices = await Html5Qrcode.getCameras();
      } catch {
        // el navegador puede requerir primer permiso vía facingMode
      }
      if (sessionIdRef.current !== mySessionId || !mountedRef.current || !isOpen) return;

      const sorted = prepareAssetCameraList(devices);
      setAvailableCameras(sorted);

      const candidateId = explicitCamId || stored.cameraId;
      const validSavedCam = candidateId && sorted.some(d => d.id === candidateId)
        ? candidateId
        : null;
      const mainCam = sorted.find(d => d.cameraType === 'main') || sorted[0];
      const chosenCamId = validSavedCam || mainCam?.id || null;

      const startWithInput = async (inputConstraint) => {
        const html5Qr = new Html5Qrcode('asset-barcode-camera-view', {
          formatsToSupport: ASSET_BARCODE_FORMATS,
          verbose: false,
          experimentalFeatures: {
            useBarCodeDetectorIfSupported: true
          }
        });
        scannerRef.current = html5Qr;

        await html5Qr.start(
          inputConstraint,
          {
            fps: 12,
            disableFlip: false
          },
          (decodedText) => {
            if (sessionIdRef.current === mySessionId) {
              handleDecodedCode(decodedText);
            }
          },
          () => {}
        );
      };

      const primaryInput = chosenCamId || { facingMode: 'environment' };
      try {
        await startWithInput(primaryInput);
      } catch (primaryErr) {
        if (sessionIdRef.current !== mySessionId || !mountedRef.current || !isOpen) {
          await stopScanner();
          return;
        }
        await stopScanner();
        if (chosenCamId) {
          await startWithInput({ facingMode: 'environment' });
        } else {
          throw primaryErr;
        }
      }

      if (sessionIdRef.current !== mySessionId || !mountedRef.current || !isOpen) {
        await stopScanner();
        return;
      }

      await configureTrack(sorted, chosenCamId, stored);
    } catch (err) {
      await stopScanner();
      if (sessionIdRef.current === mySessionId && mountedRef.current) {
        setCameraError(
          err?.message?.includes('Permission') || err?.name === 'NotAllowedError'
            ? 'Permiso de cámara denegado. Puedes escribir o buscar el código abajo.'
            : 'No fue posible iniciar la cámara. Usa la búsqueda manual abajo.'
        );
      }
    } finally {
      if (sessionIdRef.current === mySessionId && mountedRef.current) {
        setIsStarting(false);
      }
    }
  }, [isOpen, shouldRender, stopScanner, handleDecodedCode, configureTrack]);

  useEffect(() => {
    if (isOpen && shouldRender) {
      setManualQuery('');
      setScanFeedback('');
      const t = setTimeout(() => {
        startScanner(selectedCameraId);
      }, 150);
      return () => {
        clearTimeout(t);
        sessionIdRef.current += 1;
        stopScanner();
      };
    } else {
      sessionIdRef.current += 1;
      stopScanner();
    }
  }, [isOpen, shouldRender, selectedCameraId, startScanner, stopScanner]);

  const toggleTorch = async () => {
    try {
      const videoElem = document.querySelector('#asset-barcode-camera-view video');
      const track = videoElem?.srcObject?.getVideoTracks?.()?.[0];
      if (!track?.applyConstraints) return;
      const next = !isTorchOn;
      await track.applyConstraints({ advanced: [{ torch: next }] });
      setIsTorchOn(next);
      saveAssetCameraSettings({ torch: next });
    } catch {
      // ignorar si la linterna no responde
    }
  };

  const handleToggleZoom = async () => {
    if (!zoomCaps) return;
    try {
      const videoElem = document.querySelector('#asset-barcode-camera-view video');
      const track = videoElem?.srcObject?.getVideoTracks?.()?.[0];
      if (!track?.applyConstraints) return;
      const targetZoom = zoomLevel > zoomCaps.min + 0.2 ? zoomCaps.min : Math.min(zoomCaps.max, 2);
      await track.applyConstraints({ advanced: [{ zoom: targetZoom }] });
      setZoomLevel(targetZoom);
      saveAssetCameraSettings({ zoom: targetZoom });
    } catch {
      // ignorar
    }
  };

  const handleSwitchCamera = () => {
    if (availableCameras.length <= 1) return;
    const videoElem = document.querySelector('#asset-barcode-camera-view video');
    const activeLabel = videoElem?.srcObject?.getVideoTracks?.()?.[0]?.label || '';
    const storedId = getStoredAssetCameraSettings().cameraId;
    const currentCamId = selectedCameraId || storedId;
    const currentIdx = availableCameras.findIndex(
      (c) => (currentCamId && c.id === currentCamId) || (activeLabel && c.label === activeLabel)
    );
    const safeIdx = currentIdx >= 0 ? currentIdx : 0;
    const nextCam = availableCameras[(safeIdx + 1) % availableCameras.length];
    if (nextCam?.id) {
      saveAssetCameraSettings({ cameraId: nextCam.id });
      setCameraLabel(nextCam.displayName);
      setSelectedCameraId(nextCam.id);
    }
  };

  const handleTapFocus = async (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const xPx = e.clientX - rect.left;
    const yPx = e.clientY - rect.top;
    setFocusRing({ x: xPx, y: yPx });

    if (focusResetTimerRef.current) clearTimeout(focusResetTimerRef.current);
    focusResetTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setFocusRing(null);
    }, 800);

    try {
      const videoElem = document.querySelector('#asset-barcode-camera-view video');
      const track = videoElem?.srcObject?.getVideoTracks?.()?.[0];
      const caps = track?.getCapabilities?.() || {};
      const modes = Array.isArray(caps.focusMode) ? caps.focusMode : [];
      if (!track?.applyConstraints) return;

      const xRatio = Math.max(0.05, Math.min(0.95, xPx / Math.max(1, rect.width)));
      const yRatio = Math.max(0.05, Math.min(0.95, yPx / Math.max(1, rect.height)));

      if (modes.includes('single-shot')) {
        await track.applyConstraints({
          advanced: [{ focusMode: 'single-shot', pointsOfInterest: [{ x: xRatio, y: yRatio }] }]
        });
        setTimeout(() => {
          if (modes.includes('continuous') && track.readyState === 'live') {
            track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
          }
        }, 350);
      } else if (modes.includes('continuous')) {
        await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
      }
    } catch {
      // ignorar si el hardware no soporta enfoque puntual
    }
  };

  const quickResults = useMemo(() => {
    const q = manualQuery.trim().toLowerCase();
    if (!q) return [];
    const exactMatch = findAssetByScannedCode(manualQuery, bienes);
    const filtered = bienes.filter((b) => {
      if ((b.codigoInventario || '').toLowerCase().includes(q)) return true;
      if ((b.nombre || '').toLowerCase().includes(q)) return true;
      if ((b.marca || '').toLowerCase().includes(q)) return true;
      if ((b.modelo || '').toLowerCase().includes(q)) return true;
      if ((b.numeroSerie || '').toLowerCase().includes(q)) return true;
      if (Array.isArray(b.componentes)) {
        const hitComp = b.componentes.some(c =>
          (c.nombre || '').toLowerCase().includes(q) ||
          (c.numeroSerie || '').toLowerCase().includes(q) ||
          (c.codigoComponente || '').toLowerCase().includes(q)
        );
        if (hitComp) return true;
      }
      if (Array.isArray(b.unidadesDetalle)) {
        return b.unidadesDetalle.some(u =>
          Array.isArray(u?.componentes) && u.componentes.some(c =>
            (c.nombre || '').toLowerCase().includes(q) ||
            (c.marca || '').toLowerCase().includes(q) ||
            (c.modelo || '').toLowerCase().includes(q) ||
            (c.numeroSerie || '').toLowerCase().includes(q) ||
            (c.codigoComponente || '').toLowerCase().includes(q)
          )
        );
      }
      return false;
    }).slice(0, 10);

    if (exactMatch?.asset && !filtered.some(f => f.id === exactMatch.asset.id)) {
      return [exactMatch.asset, ...filtered];
    }
    return filtered;
  }, [manualQuery, bienes]);

  if (!shouldRender) return null;

  return createPortal(
    <div
      className={`fixed inset-0 z-[130] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs transition-opacity duration-200 ${
        isClosing ? 'opacity-0' : 'opacity-100'
      }`}
      onClick={onClose}
    >
      <style>{`
        #asset-barcode-camera-view video {
          width: 100% !important;
          height: 100% !important;
          object-fit: cover !important;
        }
      `}</style>
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-lg bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[90dvh] transition-all duration-200 ${
          isClosing ? 'scale-95 opacity-0' : 'scale-100 opacity-100'
        }`}
      >
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-900 dark:bg-slate-800 text-white flex items-center justify-center">
              <ScanBarcode className="w-4.5 h-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Escáner de Bienes (Activos)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Lee etiquetas Code 128 de activos o números de serie
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto">
          <div
            onClick={handleTapFocus}
            className="relative rounded-2xl overflow-hidden bg-slate-950 aspect-[16/10] flex items-center justify-center border border-slate-800 cursor-crosshair"
          >
            <div id="asset-barcode-camera-view" className="w-full h-full" />

            {/* Guía visual horizontal sin recortar la lectura completa de cámara */}
            {!isStarting && !cameraError && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-[88%] h-[42%] rounded-xl border border-white/40 shadow-[0_0_0_9999px_rgba(2,6,23,0.18)] flex items-center">
                  <div className="w-full h-px bg-blue-400/70" />
                </div>
              </div>
            )}

            {cameraLabel && !isStarting && !cameraError && (
              <div className="pointer-events-none absolute top-2.5 left-2.5 px-2.5 py-1 rounded-lg bg-slate-900/70 backdrop-blur-md text-[10px] font-semibold text-white">
                {cameraLabel}
              </div>
            )}

            {focusRing && (
              <span
                style={{ left: focusRing.x - 20, top: focusRing.y - 20 }}
                className="pointer-events-none absolute w-10 h-10 rounded-full border-2 border-amber-400 animate-ping"
              />
            )}

            {isStarting && (
              <div className="absolute inset-0 bg-slate-950/80 flex flex-col items-center justify-center text-white gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-blue-400" />
                <span className="text-xs font-medium">Iniciando cámara de activos...</span>
              </div>
            )}
            {cameraError && (
              <div className="absolute inset-0 bg-slate-950/90 flex flex-col items-center justify-center p-4 text-center gap-2">
                <AlertCircle className="w-6 h-6 text-amber-400" />
                <p className="text-xs text-slate-200 max-w-xs">{cameraError}</p>
              </div>
            )}

            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute bottom-2.5 right-2.5 flex items-center gap-2"
            >
              {zoomCaps && (
                <button
                  type="button"
                  onClick={handleToggleZoom}
                  className={`px-2.5 py-2 rounded-xl text-white backdrop-blur-md transition-colors cursor-pointer flex items-center gap-1 text-[11px] font-bold ${
                    zoomLevel > zoomCaps.min + 0.2 ? 'bg-blue-600' : 'bg-slate-900/70 hover:bg-slate-800'
                  }`}
                  title="Alternar zoom"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                  <span>{zoomLevel > zoomCaps.min + 0.2 ? `${zoomLevel.toFixed(1)}x` : '1x'}</span>
                </button>
              )}
              {hasTorch && (
                <button
                  type="button"
                  onClick={toggleTorch}
                  className={`p-2 rounded-xl text-white backdrop-blur-md transition-colors cursor-pointer ${
                    isTorchOn ? 'bg-amber-500' : 'bg-slate-900/70 hover:bg-slate-800'
                  }`}
                  title="Linterna"
                >
                  {isTorchOn ? <Zap className="w-4 h-4" /> : <ZapOff className="w-4 h-4" />}
                </button>
              )}
              {availableCameras.length > 1 && (
                <button
                  type="button"
                  onClick={handleSwitchCamera}
                  className="p-2 rounded-xl bg-slate-900/70 hover:bg-slate-800 text-white backdrop-blur-md cursor-pointer"
                  title="Cambiar cámara / lente"
                >
                  <SwitchCamera className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {scanFeedback && (
            <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl px-3 py-2 flex items-center justify-between gap-2">
              <span>{scanFeedback}</span>
              <button
                type="button"
                onClick={() => setScanFeedback('')}
                className="text-[11px] font-semibold underline shrink-0 cursor-pointer"
              >
                Ocultar
              </button>
            </div>
          )}

          <div className="space-y-2 pt-1">
            <MarqueeSearchInput
              label="Buscar código, serie o bien manualmente"
              placeholder="Ej. ACT-8K4M2P, HYTUJG749HN o HP AIO..."
              value={manualQuery}
              onChange={(e) => setManualQuery(e.target.value)}
              onClear={() => setManualQuery('')}
            />

            {manualQuery.trim() && (
              <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl">
                {quickResults.length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-400 space-y-2">
                    <p>No hay bienes coincidentes con "{manualQuery}".</p>
                    {hasMoreRemote && onLoadAllForSearch && (
                      <button
                        type="button"
                        onClick={onLoadAllForSearch}
                        className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold cursor-pointer"
                      >
                        Cargar registros restantes y buscar
                      </button>
                    )}
                  </div>
                ) : (
                  quickResults.map((asset) => (
                    <button
                      key={asset.id}
                      type="button"
                      onClick={() => {
                        if (onRawCodeScanned) {
                          onRawCodeScanned(asset.codigoInventario);
                        } else {
                          const match = findAssetByScannedCode(manualQuery, [asset]) || {
                            asset,
                            unitIndex: null,
                            component: null
                          };
                          onAssetMatched?.(match, asset.codigoInventario);
                        }
                      }}
                      className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 flex items-center justify-between gap-3 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-mono font-bold text-slate-900 dark:text-white">
                            {asset.codigoInventario}
                          </span>
                          <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">
                            {asset.nombre}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          {[asset.sede, asset.area, asset.subarea].filter(Boolean).join(' • ')}
                          {asset.numeroSerie ? ` • S/N: ${asset.numeroSerie}` : ''}
                        </p>
                      </div>
                      <Package className="w-4 h-4 text-slate-400 shrink-0" />
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
