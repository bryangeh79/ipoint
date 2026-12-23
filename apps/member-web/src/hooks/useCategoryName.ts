import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Names a store category in the member's language. The server keeps one name,
 * which is shown for a category that has no translation.
 */
export function useCategoryName() {
  const { t } = useTranslation();
  return useCallback(
    ({ code, name }: { code: string; name: string }): string =>
      t(`industries.${code}`, { defaultValue: name }),
    [t],
  );
}
