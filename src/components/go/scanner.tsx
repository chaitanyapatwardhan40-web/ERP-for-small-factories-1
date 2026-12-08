"use client";

import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";

type Detector = { detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]> };
declare global {
  interface Window {
    BarcodeDetector?: new (opts?: { formats?: string[] }) => Detector;
  }
}

/**
 * The phone's camera reads a QR code (or, where the browser can, a product
 * barcode) and hands it to the form it sits in, which opens the record. The
 * browser's own detector is used where there is one; elsewhere each frame
 * goes through a small QR decoder.
 */
export function CameraScanner({ inputName = "code" }: { inputName?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"starting" | "scanning" | "denied" | "none" | "found">("starting");

  useEffect(() => {
    let stream: MediaStream | null = null;
    let frame = 0;
    let stopped = false;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    const found = (value: string) => {
      if (stopped) return;
      stopped = true;
      setStatus("found");
      stream?.getTracks().forEach((t) => t.stop());
      const form = holder.current?.closest("form");
      const input = form?.elements.namedItem(inputName);
      if (form && input instanceof HTMLInputElement) {
        input.value = value;
        form.requestSubmit();
      }
    };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) return setStatus("none");
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      } catch {
        return setStatus("denied");
      }
      const v = video.current;
      if (!v || stopped) return stream.getTracks().forEach((t) => t.stop());
      v.srcObject = stream;
      await v.play().catch(() => undefined);
      setStatus("scanning");
      let detector: Detector | null = null;
      if (window.BarcodeDetector) {
        try {
          detector = new window.BarcodeDetector({ formats: ["qr_code", "ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39"] });
        } catch {
          detector = null;
        }
      }
      const tick = async () => {
        if (stopped || !v.videoWidth) {
          if (!stopped) frame = requestAnimationFrame(tick);
          return;
        }
        try {
          if (detector) {
            const codes = await detector.detect(v);
            if (codes[0]?.rawValue) return found(codes[0].rawValue);
          } else if (ctx) {
            const w = Math.min(640, v.videoWidth);
            const h = Math.round((v.videoHeight / v.videoWidth) * w);
            canvas.width = w;
            canvas.height = h;
            ctx.drawImage(v, 0, 0, w, h);
            const img = ctx.getImageData(0, 0, w, h);
            const code = jsQR(img.data, w, h, { inversionAttempts: "dontInvert" });
            if (code?.data) return found(code.data);
          }
        } catch {
          // A frame that cannot be read is skipped.
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    })();

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [inputName]);

  return (
    <div ref={holder} className="space-y-2">
      <div className="relative overflow-hidden rounded-lg border border-line bg-ink">
        <video ref={video} playsInline muted className="aspect-[4/3] w-full object-cover" />
        <div className="pointer-events-none absolute inset-10 rounded-lg border-4 border-white/70" />
      </div>
      <p className="text-center text-base text-ink-2" data-scan-status={status}>
        {status === "starting" && "Starting the camera…"}
        {status === "scanning" && "Point the camera at the code."}
        {status === "found" && "Got it. Opening…"}
        {status === "denied" && "The camera is blocked. Allow it in the browser, or type the code below."}
        {status === "none" && "This browser has no camera access. Type the code below, or use a barcode scanner."}
      </p>
    </div>
  );
}
