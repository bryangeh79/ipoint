import { Button } from '@ipoint/ui';
import { useEffect, useRef, useState } from 'react';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  RenderTask,
} from 'pdfjs-dist/types/src/display/api.js';

export function KycPdfPreview({ file }: { file: Blob }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let task: PDFDocumentLoadingTask | undefined;
    async function load() {
      try {
        const [engine, worker, bytes] = await Promise.all([
          import('pdfjs-dist'),
          import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
          file.arrayBuffer(),
        ]);
        if (cancelled) return;
        engine.GlobalWorkerOptions.workerSrc = worker.default;
        task = engine.getDocument({
          data: new Uint8Array(bytes),
          enableXfa: false,
          maxImageSize: 16_000_000,
          useWorkerFetch: false,
          verbosity: 0,
        });
        const loaded = await task.promise;
        if (!cancelled) setPdf(loaded);
      } catch {
        if (!cancelled) setError(true);
      }
    }
    void load();
    return () => {
      cancelled = true;
      if (task) void task.destroy().catch(() => undefined);
    };
  }, [file]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!pdf || !canvas) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    void (async () => {
      try {
        const page = await pdf.getPage(pageNumber);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        if (
          !Number.isFinite(base.width) ||
          !Number.isFinite(base.height) ||
          base.width <= 0 ||
          base.height <= 0
        ) {
          throw new Error('Invalid PDF page size.');
        }
        const scale = Math.min(2, 1800 / Math.max(base.width, base.height));
        const viewport = page.getViewport({ scale });
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        // Canvas only. Do not expose links, attachments, forms or PDF actions.
        task = page.render({ canvas, viewport, annotationMode: 0 });
        await task.promise;
      } catch {
        if (!cancelled) setError(true);
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageNumber]);

  if (error) return <p role="alert">The PDF could not be displayed.</p>;
  return (
    <div>
      {!pdf && <p role="status">Preparing PDF preview…</p>}
      <canvas
        ref={canvasRef}
        aria-label={`KYC PDF original, page ${pageNumber}`}
        style={{
          display: pdf ? 'block' : 'none',
          maxWidth: '100%',
          maxHeight: '60vh',
          margin: 'auto',
        }}
      />
      {pdf && pdf.numPages > 1 && (
        <div className="admin-kyc-action__buttons">
          <Button
            size="sm"
            variant="secondary"
            disabled={pageNumber === 1}
            onClick={() => setPageNumber(pageNumber - 1)}
          >
            Previous page
          </Button>
          <span>
            Page {pageNumber} of {pdf.numPages}
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={pageNumber === pdf.numPages}
            onClick={() => setPageNumber(pageNumber + 1)}
          >
            Next page
          </Button>
        </div>
      )}
    </div>
  );
}
