import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Button } from '@/components/ui/button';
import { MAX_SIGNATURE_BYTES, dataUrlBytes, type Acknowledgement } from '@/pages/lifecycle/api';

const WIDTH = 400;
const HEIGHT = 150;

/** Canvas that captures a drawn signature and reports it as a PNG data URL (<= 500 KB), or null. */
export function SignaturePad({
  onChange,
  disabled,
}: {
  onChange: (dataUrl: string | null) => void;
  disabled?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctx = canvas.current?.getContext?.('2d');
    if (ctx) {
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#111827';
    }
  }, []);

  const point = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const sx = r.width ? WIDTH / r.width : 1;
    const sy = r.height ? HEIGHT / r.height : 1;
    return { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy };
  };

  function start(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (disabled) return;
    const ctx = canvas.current?.getContext?.('2d');
    if (!ctx) return;
    drawing.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const p = point(e);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  }
  function move(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    const ctx = canvas.current?.getContext?.('2d');
    if (!ctx) return;
    const p = point(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }
  function end() {
    if (!drawing.current) return;
    drawing.current = false;
    const url = canvas.current?.toDataURL('image/png');
    if (!url) return;
    if (dataUrlBytes(url) > MAX_SIGNATURE_BYTES) {
      setError('The signature is larger than 500 KB. Clear it and sign again.');
      onChange(null);
      return;
    }
    setError(null);
    onChange(url);
  }
  function clear() {
    const c = canvas.current;
    c?.getContext?.('2d')?.clearRect(0, 0, WIDTH, HEIGHT);
    setError(null);
    onChange(null);
  }

  return (
    <div className="space-y-2">
      <canvas
        ref={canvas}
        width={WIDTH}
        height={HEIGHT}
        aria-label="Signature pad"
        className="w-full max-w-md touch-none rounded-md border bg-white"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerLeave={end}
      />
      <Button type="button" variant="outline" size="sm" onClick={clear} disabled={disabled}>
        Clear signature
      </Button>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </div>
  );
}

/** Choice between a typed name and a drawn signature. Emits null until a valid value exists. */
export function AcknowledgementInput({
  onChange,
  error,
}: {
  onChange: (ack: Acknowledgement | null) => void;
  error?: string;
}) {
  const [mode, setMode] = useState<'typed' | 'drawn'>('typed');
  const [name, setName] = useState('');

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Acknowledgement (optional)</legend>
      <div className="flex gap-4 text-sm">
        <label className="flex items-center gap-1">
          <input
            type="radio"
            name="ack-mode"
            checked={mode === 'typed'}
            onChange={() => {
              setMode('typed');
              onChange(name.trim() ? { type: 'typed', name } : null);
            }}
          />
          Typed name
        </label>
        <label className="flex items-center gap-1">
          <input
            type="radio"
            name="ack-mode"
            checked={mode === 'drawn'}
            onChange={() => {
              setMode('drawn');
              onChange(null);
            }}
          />
          Draw signature
        </label>
      </div>
      {mode === 'typed' ? (
        <input
          aria-label="Acknowledgement name"
          className="h-9 w-full rounded-md border bg-background px-3 text-sm"
          maxLength={100}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            onChange(e.target.value.trim() ? { type: 'typed', name: e.target.value } : null);
          }}
        />
      ) : (
        <SignaturePad onChange={(url) => onChange(url ? { type: 'drawn', imageBase64: url } : null)} />
      )}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </fieldset>
  );
}
