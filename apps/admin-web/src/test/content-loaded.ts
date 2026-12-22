import { waitFor } from '@testing-library/react';

/**
 * Page headings render together with the loading skeleton, so waiting for the
 * heading does not mean the data is there. Call this before reading page data
 * with a synchronous query.
 */
export async function contentLoaded(): Promise<void> {
  await waitFor(() => {
    if (document.querySelector('.admin-state--skeleton'))
      throw new Error('The page is still loading.');
  });
}
