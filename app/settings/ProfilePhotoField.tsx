"use client";

import { useEffect, useRef, useState } from "react";
import CdnImg from "@/app/components/CdnImg";
import type { PreparedImage } from "@/lib/client/prepare-image";
import { type Crop, initialCrop, MAX_ZOOM, panCrop, sourceRect, zoomCrop } from "@/lib/square-crop";
import { type ImageError, ImageErrorMessage, NO_CHANGE, type PendingImage } from "./MemberImageField";

/** The side of the saved photo, in pixels. It's shown at 50×50 (100 on sharp screens and in the popup). */
const OUTPUT_SIDE = 400;
/** The cropper's viewport, in CSS pixels. */
const VIEW = 240;

/**
 * The member's profile photo on the Profile page: choose an image, crop it
 * square, or remove it to go back to the profile's avatar. The change waits
 * in `pending` until the form is saved.
 */
export default function ProfilePhotoField({
  current,
  fallback,
  fallbackName,
  pending,
  onChange,
  disabled,
  error,
}: {
  /** URL of the saved foto-log photo, if any. */
  current: string | null;
  /** The profile's avatar, used when there's no foto-log photo; null if there's none (or no fallback). */
  fallback: string | null;
  /** What the fallback is called, e.g. "Bluesky avatar"; null when the account gets no fallback. */
  fallbackName: string | null;
  pending: PendingImage;
  onChange: (change: PendingImage) => void;
  disabled?: boolean;
  error?: ImageError | null;
}) {
  const [cropping, setCropping] = useState<ImageBitmap | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const picked = pending.kind === "set" ? pending.image : null;

  useEffect(() => () => {
    if (picked) URL.revokeObjectURL(picked.url);
  }, [picked]);

  async function onFile(file: File | undefined) {
    if (!file) return;
    setReadError(null);
    try {
      setCropping(await createImageBitmap(file, { imageOrientation: "from-image" }));
    } catch {
      setReadError("That image couldn't be read. Try a JPEG or PNG.");
    }
  }

  const own = picked ? picked.url : pending.kind === "remove" ? null : current;
  const shown = own ?? fallback;
  const status = picked
    ? "Your new photo, saved when you save."
    : own
      ? "Your foto-log profile photo."
      : pending.kind === "remove"
        ? fallbackName
          ? `Removed when you save. Your ${fallbackName} will be used.`
          : "Removed when you save."
        : fallback
          ? `Your ${fallbackName}. Choose a photo to use a different one on foto-log.`
          : "No photo yet. A placeholder is shown.";

  return (
    <div className="field image-setting profile-photo-setting">
      <span className="label" id="avatar-label">
        Profile photo <span className="optional">(optional)</span>
      </span>
      {cropping ? (
        <SquareCropper
          bitmap={cropping}
          onCancel={() => {
            cropping.close();
            setCropping(null);
          }}
          onDone={(image) => {
            cropping.close();
            setCropping(null);
            onChange({ kind: "set", image });
          }}
          onError={() => {
            cropping.close();
            setCropping(null);
            setReadError("That image couldn't be cropped. Try another one.");
          }}
        />
      ) : (
        <>
          <div className="profile-photo-preview">
            {shown ? (
              <CdnImg className="avatar" src={shown} alt="" width={50} height={50} />
            ) : (
              <div className="avatar avatar-empty" aria-hidden="true" />
            )}
            <p className="hint">{status}</p>
          </div>
          <div className="image-setting-row">
            <label className="file-button">
              {own ? "Choose another photo" : "Choose a photo"}
              <input
                type="file"
                accept="image/*"
                aria-labelledby="avatar-label"
                disabled={disabled}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  // Clear it, so choosing the same file again still fires.
                  e.target.value = "";
                  onFile(file);
                }}
              />
            </label>
            {pending.kind !== "none" ? (
              <button type="button" disabled={disabled} onClick={() => onChange(NO_CHANGE)}>
                Undo
              </button>
            ) : (
              current && (
                <button type="button" disabled={disabled} onClick={() => onChange({ kind: "remove" })}>
                  {fallbackName ? `Remove and use my ${fallbackName}` : "Remove"}
                </button>
              )
            )}
          </div>
          <p className="hint">
            Shown at 50×50 next to your name and location.
            {fallbackName && ` It replaces your ${fallbackName} on foto-log.com only.`}
          </p>
        </>
      )}
      {readError && <p className="field-error">{readError}</p>}
      {error && <ImageErrorMessage error={error} />}
    </div>
  );
}

/** Crops a square from `bitmap`: drag to move, the slider to zoom, arrow keys to nudge. */
function SquareCropper({
  bitmap,
  onCancel,
  onDone,
  onError,
}: {
  bitmap: ImageBitmap;
  onCancel: () => void;
  onDone: (image: PreparedImage) => void;
  onError: () => void;
}) {
  const { width, height } = bitmap;
  const [crop, setCrop] = useState<Crop>(() => initialCrop(width, height));
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);

  // Redraw the visible square whenever the crop changes.
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const { x, y, side } = sourceRect(width, height, crop);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bitmap, x, y, side, side, 0, 0, c.width, c.height);
  }, [bitmap, width, height, crop]);

  async function finish() {
    setBusy(true);
    try {
      const out = document.createElement("canvas");
      out.width = OUTPUT_SIDE;
      out.height = OUTPUT_SIDE;
      const ctx = out.getContext("2d")!;
      // Transparent areas become white, like other foto-log images.
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, OUTPUT_SIDE, OUTPUT_SIDE);
      ctx.imageSmoothingQuality = "high";
      const { x, y, side } = sourceRect(width, height, crop);
      ctx.drawImage(bitmap, x, y, side, side, 0, 0, OUTPUT_SIDE, OUTPUT_SIDE);
      // Re-encoding drops all metadata, including EXIF and GPS location.
      const blob = await new Promise<Blob>((resolve, reject) =>
        out.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), "image/jpeg", 0.9),
      );
      onDone({ blob, width: OUTPUT_SIDE, height: OUTPUT_SIDE, url: URL.createObjectURL(blob) });
    } catch {
      onError();
    }
  }

  const ratio = typeof window === "undefined" ? 1 : Math.min(3, window.devicePixelRatio || 1);
  const step = (dx: number, dy: number) => setCrop((c) => panCrop(width, height, c, dx, dy, VIEW));
  return (
    <div className="square-cropper">
      <canvas
        ref={canvas}
        width={Math.round(VIEW * ratio)}
        height={Math.round(VIEW * ratio)}
        style={{ width: VIEW, height: VIEW }}
        tabIndex={0}
        role="img"
        aria-label="Crop preview. Drag, or use the arrow keys, to move the photo."
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          step(e.clientX - d.x, e.clientY - d.y);
          drag.current = { id: d.id, x: e.clientX, y: e.clientY };
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onKeyDown={(e) => {
          const moves: Record<string, [number, number]> = {
            ArrowLeft: [10, 0],
            ArrowRight: [-10, 0],
            ArrowUp: [0, 10],
            ArrowDown: [0, -10],
          };
          const m = moves[e.key];
          if (!m) return;
          e.preventDefault();
          step(m[0], m[1]);
        }}
      />
      <label className="square-cropper-zoom">
        Zoom
        <input
          type="range"
          min={1}
          max={MAX_ZOOM}
          step={0.01}
          value={crop.zoom}
          onChange={(e) => setCrop((c) => zoomCrop(width, height, c, Number(e.target.value)))}
        />
      </label>
      <p className="hint">Drag the photo to choose what shows in the square.</p>
      <div className="image-setting-row">
        <button type="button" className="primary" disabled={busy} onClick={finish}>
          Use this photo
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
