import type { CommerceEvidenceDto } from '@ipoint/api-client';
import { useEffect, useState } from 'react';
import { apiClient } from './client';

export function useStorefrontImage(id: string | undefined) {
  const [image, setImage] = useState<{ id: string; url: string }>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void apiClient
      .get<CommerceEvidenceDto>(
        `/members/storefront-media/${encodeURIComponent(id)}`,
        { signal: controller.signal },
      )
      .then(({ data }) => {
        if (
          controller.signal.aborted ||
          !['image/png', 'image/jpeg', 'image/webp'].includes(data.type)
        )
          return;
        const bytes = Uint8Array.from(atob(data.base64), (character) =>
          character.charCodeAt(0),
        );
        objectUrl = URL.createObjectURL(new Blob([bytes], { type: data.type }));
        setImage({ id, url: objectUrl });
      })
      .catch(() => {
        /* Leave existing image fallback in place. */
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id]);
  return image?.id === id ? image?.url : undefined;
}
