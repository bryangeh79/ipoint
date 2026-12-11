import { Button, Dialog } from '@ipoint/ui';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { adminKycOpsApi } from './admin-api.js';
import { KycEvidencePanel } from './kyc-evidence-panel.js';
import { KycPdfPreview } from './kyc-pdf-preview.js';

interface KycOriginalPreviewProps {
  caseId: string;
  documentId: string;
  marketId: string;
}

export function KycOriginalPreview(props: KycOriginalPreviewProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        View original
      </Button>
      {open &&
        createPortal(
          <OriginalDialog {...props} close={() => setOpen(false)} />,
          document.body,
        )}
    </>
  );
}

function OriginalDialog({
  caseId,
  documentId,
  marketId,
  close,
}: KycOriginalPreviewProps & {
  close: () => void;
}) {
  const request = useRef<AbortController | null>(null);
  const objectUrl = useRef<string | null>(null);
  const [preview, setPreview] = useState<
    { url: string } | { pdf: Blob } | null
  >(null);

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    return () => {
      controller.abort();
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    };
  }, []);

  return (
    <Dialog open onClose={close} title="Private KYC original">
      <KycEvidencePanel
        permission="member.kyc.evidence.view"
        marketId={marketId}
        target={`${caseId}:${documentId}`}
        permitted
        fetchEvidence={async (input) => {
          const blob = await adminKycOpsApi.memberKycOriginal(
            caseId,
            documentId,
            input,
            request.current?.signal,
          );
          if (
            !['image/jpeg', 'image/png', 'application/pdf'].includes(blob.type)
          ) {
            throw new Error('The original file type could not be displayed.');
          }
          return blob;
        }}
        onLoaded={(blob) => {
          if (!request.current || request.current.signal.aborted) return;
          if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
          if (blob.type === 'application/pdf') {
            objectUrl.current = null;
            setPreview({ pdf: blob });
          } else {
            objectUrl.current = URL.createObjectURL(blob);
            setPreview({ url: objectUrl.current });
          }
        }}
      />
      {preview &&
        ('pdf' in preview ? (
          <KycPdfPreview file={preview.pdf} />
        ) : (
          <img
            src={preview.url}
            alt="KYC original document"
            style={{
              display: 'block',
              maxWidth: '100%',
              maxHeight: '60vh',
              margin: 'auto',
            }}
          />
        ))}
    </Dialog>
  );
}
