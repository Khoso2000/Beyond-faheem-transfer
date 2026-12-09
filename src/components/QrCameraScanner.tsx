import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { AlertCircle, Camera, CameraOff, QrCode } from 'lucide-react';

interface QrCameraScannerProps {
  onDecoded: (rawPayload: string) => void;
  onClose: () => void;
}

export const QrCameraScanner: React.FC<QrCameraScannerProps> = ({
  onDecoded,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  const [cameraState, setCameraState] = useState<
    'requesting' | 'active' | 'denied' | 'unavailable'
  >('requesting');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [manualQrText, setManualQrText] = useState<string>('');

  useEffect(() => {
    let cancelled = false;

    const stopStream = () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    };

    const startCamera = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia
      ) {
        if (!cancelled) {
          setCameraState('unavailable');
          setErrorMessage(
            'Camera access is unavailable in this browser context. Use HTTPS or enter the Room ID and 6-digit code manually.'
          );
        }
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraState('active');

        const scanFrame = () => {
          if (cancelled) return;
          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
            const width = video.videoWidth;
            const height = video.videoHeight;
            if (width > 0 && height > 0) {
              canvas.width = width;
              canvas.height = height;
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(video, 0, 0, width, height);
                const imageData = ctx.getImageData(0, 0, width, height);
                const code = jsQR(imageData.data, width, height, {
                  inversionAttempts: 'dontInvert',
                });
                if (code?.data) {
                  stopStream();
                  onDecoded(code.data);
                  return;
                }
              }
            }
          }
          rafRef.current = requestAnimationFrame(scanFrame);
        };

        rafRef.current = requestAnimationFrame(scanFrame);
      } catch (err) {
        if (cancelled) return;
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraState('denied');
          setErrorMessage(
            'Camera permission was denied. Allow camera access in your browser settings or paste/enter the room details below.'
          );
        } else {
          setCameraState('unavailable');
          setErrorMessage(
            'No camera detected or camera is busy. You can still paste a pairing link or enter the Room ID and 6-digit code manually.'
          );
        }
      }
    };

    startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [onDecoded]);

  const handleManualParse = (e: React.FormEvent) => {
    e.preventDefault();
    if (manualQrText.trim()) {
      onDecoded(manualQrText.trim());
    }
  };

  return (
    <div className="rounded-xl border border-violet-200/80 dark:border-white/12 bg-white dark:bg-[#141026] p-5 space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-white">
          <Camera className="h-4 w-4 text-violet-600 dark:text-[#C49BFF]" />
          QR Code Camera Scanner
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white transition-colors"
        >
          Close Scanner
        </button>
      </div>

      {cameraState === 'active' || cameraState === 'requesting' ? (
        <div className="relative overflow-hidden rounded-xl border border-violet-200 dark:border-white/15 bg-[#090714] aspect-video max-h-64 flex items-center justify-center">
          <video
            ref={videoRef}
            playsInline
            muted
            className="h-full w-full object-cover"
          />
          <canvas ref={canvasRef} className="hidden" />

          {/* Viewfinder Overlay */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="relative h-36 w-36">
              <span className="absolute top-0 left-0 h-6 w-6 border-t-2 border-l-2 border-[#C49BFF] rounded-tl-sm" />
              <span className="absolute top-0 right-0 h-6 w-6 border-t-2 border-r-2 border-[#C49BFF] rounded-tr-sm" />
              <span className="absolute bottom-0 left-0 h-6 w-6 border-b-2 border-l-2 border-[#C49BFF] rounded-bl-sm" />
              <span className="absolute bottom-0 right-0 h-6 w-6 border-b-2 border-r-2 border-[#C49BFF] rounded-br-sm" />
            </div>
          </div>

          {cameraState === 'requesting' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#090714]/85 text-white text-xs gap-2">
              <QrCode className="h-6 w-6 text-[#C49BFF]" />
              <span>Requesting camera permission...</span>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 flex items-start gap-3 text-xs text-amber-800 dark:text-amber-200">
          {cameraState === 'denied' ? (
            <CameraOff className="h-4 w-4 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <p className="leading-relaxed">{errorMessage}</p>
        </div>
      )}

      {/* Paste Pairing Link / QR String Fallback */}
      <form onSubmit={handleManualParse} className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          value={manualQrText}
          onChange={(e) => setManualQrText(e.target.value)}
          placeholder="Or paste QR pairing URI (beyondfaheem://pair?room=...)"
          className="flex-1 rounded-lg border border-violet-200 dark:border-white/15 bg-violet-50/50 dark:bg-[#0D0A1A] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white placeholder:text-slate-400 focus:border-violet-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={!manualQrText.trim()}
          className="rounded-full border border-violet-200 dark:border-white/15 bg-violet-50 dark:bg-white/[0.08] hover:bg-violet-100 dark:hover:bg-white/15 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 transition-colors whitespace-nowrap shrink-0"
        >
          Parse QR URI
        </button>
      </form>
    </div>
  );
};
