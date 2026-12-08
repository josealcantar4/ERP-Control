/**
 * Modal de escaneo exclusivo para etiquetas y números de serie de bienes del Inventario de Activos.
 * Completamente independiente del catálogo de productos farmacéuticos.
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
  Package
} from 'lucide-react';
import { useModalAnimation } from '../../hooks';
import { findAssetByScannedCode } from './activosService';
import { MarqueeSearchInput, playCheckSound } from '../../shared';

const ASSET_BARCODE_FORMATS = [
  Html5QrcodeSupportedFormats.CODE_128,
  Html5QrcodeSupportedFormats.CODE_39,
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.ITF
];

export function AssetBarcodeScannerModal({
  isOpen,
  onClose,
  bienes = [],
  onAssetMatched,
  onRawCodeScanned = null
}) {
  const { shouldRender, isClosing } = useModalAnimation({ isOpen, onClose });
  const scannerRef = useRef(null);
  const lastScanRef = useRef({ code: '', ts: 0 });
  const mountedRef = useRef(false);
  const bienesRef = useRef(bienes);
  const onAssetMatchedRef = useRef(onAssetMatched);
  const onRawCodeScannedRef = useRef(onRawCodeScanned);

  useEffect(() => {
    bienesRef.current = bienes;
    onAssetMatchedRef.current = onAssetMatched;
    onRawCodeScannedRef.current = onRawCodeScanned;
  }, [bienes, onAssetMatched, onRawCodeScanned]);

  const [cameraError, setCameraError] = useState('');
  const [isStarting, setIsStarting] = useState(false);
  const [availableCameras, setAvailableCameras] = useState([]);
  const [activeCameraIdx, setActiveCameraIdx] = useState(0);
  const [isTorchOn, setIsTorchOn] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);
  const [manualQuery, setManualQuery] = useState('');
  const [scanFeedback, setScanFeedback] = useState('');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const stopScanner = useCallback(async () => {
    const inst = scannerRef.current;
    scannerRef.current = null;
    if (inst) {
      try {
        if (inst.isScanning) {
          await inst.stop();
        }
      } catch (_) {}
      try {
        await inst.clear();
      } catch (_) {}
    }
    const container = document.getElementById('asset-barcode-camera-view');
    if (container) {
      const videos = container.querySelectorAll('video');
      videos.forEach((v) => {
        try {
          const stream = v.srcObject;
          if (stream && typeof stream.getTracks === 'function') {
            stream.getTracks().forEach((t) => {
              try { t.stop(); } catch (_) {}
            });
          }
          v.srcObject = null;
        } catch (_) {}
      });
    }
    if (mountedRef.current) {
      setIsTorchOn(false);
      setHasTorch(false);
    }
  }, []);

  const handleDecodedCode = useCallback((decodedText) => {
    const clean = String(decodedText || '').trim();
    if (!clean) return;

    const now = Date.now();
    if (lastScanRef.current.code === clean && now - lastScanRef.current.ts < 1800) {
      return;
    }
    lastScanRef.current = { code: clean, ts: now };

    if (onRawCodeScannedRef.current) {
      playCheckSound();
      onRawCodeScannedRef.current(clean);
      return;
    }

    const match = findAssetByScannedCode(clean, bienesRef.current);
    if (match) {
      playCheckSound();
      onAssetMatchedRef.current?.(match, clean);
    } else {
      setScanFeedback(`Código "${clean}" leído, sin coincidencia exacta en bienes visibles.`);
    }
  }, []);

  const startScanner = useCallback(async (cameraIndex = 0) => {
    if (!isOpen || !shouldRender) return;
    await stopScanner();
    setCameraError('');
    setScanFeedback('');
    setIsStarting(true);

    try {
      const devices = await Html5Qrcode.getCameras();
      if (!mountedRef.current || !isOpen) return;

      const sorted = [...(devices || [])].sort((a, b) => {
        const aBack = /back|rear|trasera|environment/i.test(a.label || '') ? 0 : 1;
        const bBack = /back|rear|trasera|environment/i.test(b.label || '') ? 0 : 1;
        return aBack - bBack;
      });
      setAvailableCameras(sorted);

      if (sorted.length === 0) {
        setCameraError('No se detectó cámara disponible en el dispositivo.');
        setIsStarting(false);
        return;
      }

      const targetCam = sorted[cameraIndex % sorted.length] || sorted[0];
      const html5Qr = new Html5Qrcode('asset-barcode-camera-view', {
        formatsToSupport: ASSET_BARCODE_FORMATS,
        verbose: false
      });
      scannerRef.current = html5Qr;

      await html5Qr.start(
        targetCam.id,
        {
          fps: 12,
          qrbox: { width: 260, height: 110 },
          aspectRatio: 1.777
        },
        (decodedText) => handleDecodedCode(decodedText),
        () => {}
      );

      if (!mountedRef.current || !isOpen) {
        await stopScanner();
        return;
      }

      try {
        const videoElem = document.querySelector('#asset-barcode-camera-view video');
        const track = videoElem?.srcObject?.getVideoTracks?.()?.[0];
        const caps = track?.getCapabilities?.();
        if (caps?.torch) {
          setHasTorch(true);
        }
      } catch (_) {}
    } catch (err) {
      if (mountedRef.current) {
        setCameraError(
          err?.message?.includes('Permission') || err?.name === 'NotAllowedError'
            ? 'Permiso de cámara denegado. Puedes escribir o buscar el código abajo.'
            : 'No fue posible iniciar la cámara. Usa la búsqueda manual abajo.'
        );
      }
    } finally {
      if (mountedRef.current) {
        setIsStarting(false);
      }
    }
  }, [isOpen, shouldRender, stopScanner, handleDecodedCode]);

  useEffect(() => {
    if (isOpen && shouldRender) {
      setManualQuery('');
      setScanFeedback('');
      const t = setTimeout(() => {
        startScanner(activeCameraIdx);
      }, 160);
      return () => {
        clearTimeout(t);
        stopScanner();
      };
    } else {
      stopScanner();
    }
  }, [isOpen, shouldRender, activeCameraIdx, startScanner, stopScanner]);

  const toggleTorch = async () => {
    try {
      const videoElem = document.querySelector('#asset-barcode-camera-view video');
      const track = videoElem?.srcObject?.getVideoTracks?.()?.[0];
      if (!track?.applyConstraints) return;
      const next = !isTorchOn;
      await track.applyConstraints({ advanced: [{ torch: next }] });
      setIsTorchOn(next);
    } catch (_) {}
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
        return b.componentes.some(c =>
          (c.nombre || '').toLowerCase().includes(q) ||
          (c.numeroSerie || '').toLowerCase().includes(q) ||
          (c.codigoComponente || '').toLowerCase().includes(q)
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
          <div className="relative rounded-2xl overflow-hidden bg-slate-950 aspect-[16/10] flex items-center justify-center border border-slate-800">
            <div id="asset-barcode-camera-view" className="w-full h-full" />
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

            <div className="absolute bottom-2.5 right-2.5 flex items-center gap-2">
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
                  onClick={() => setActiveCameraIdx((prev) => prev + 1)}
                  className="p-2 rounded-xl bg-slate-900/70 hover:bg-slate-800 text-white backdrop-blur-md cursor-pointer"
                  title="Cambiar cámara"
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
                  <div className="p-4 text-center text-xs text-slate-400">
                    No hay bienes coincidentes con "{manualQuery}".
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
