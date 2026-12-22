import axe from 'axe-core';
import type { AdminAuditTransactionSummaryDto } from '@ipoint/api-client';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApp, createAdminMemoryRouter } from './admin-app.js';
import { adminApi, adminAuditOpsApi } from './admin-api.js';
import {
  P7S9_ENTRY_ID,
  P7S9_MARKET_ID,
  auditListFixture,
  maskedAuditEntryFixture,
  mockP7S9OpsApi,
} from './test/p7-s9-ops-mock.js';
import { contentLoaded } from './test/content-loaded.js';

const AUDIT_URL = `/admin/${P7S9_MARKET_ID}/audit`;

beforeEach(() => {
  adminApi.onSessionExpired = null;
  adminApi.clearSession();
});

afterEach(() => {
  cleanup();
});

async function signIn(url: string) {
  render(<AdminApp router={createAdminMemoryRouter([url])} />);
  fireEvent.change(await screen.findByLabelText('Admin email'), {
    target: { value: 'admin@example.com' },
  });
  fireEvent.change(await screen.findByLabelText('Password'), {
    target: { value: 'Admin-Password-123!' },
  });
  await userEvent.click(
    screen.getByRole('button', { name: 'Continue securely' }),
  );
  fireEvent.change(await screen.findByLabelText('Authentication code'), {
    target: { value: '123456' },
  });
  await userEvent.click(
    screen.getByRole('button', { name: 'Open Admin workspace' }),
  );
  await screen.findByText('Bryan Admin');
}

describe('P7-S9 audit viewer page', () => {
  const saleScenarios: Array<
    [string, AdminAuditTransactionSummaryDto, string[]]
  > = [
    [
      'awaiting settlement',
      {
        transactionNumber: '210001',
        mcpDeducted: '10.0000000000',
        credited: { status: 'NOT_POSTED', amount: null },
        recovered: { status: 'NOT_RECOVERED', amount: null },
        refundStatus: 'NONE',
      },
      ['210001', 'Not yet credited', 'No refund'],
    ],
    [
      'refunded',
      {
        transactionNumber: '210002',
        mcpDeducted: '10.0000000000',
        credited: { status: 'POSTED', amount: '0.0600000000' },
        recovered: { status: 'RECOVERED', amount: '0.0600000000' },
        refundStatus: 'REFUNDED',
      },
      ['210002', 'Refund completed'],
    ],
    [
      'missing evidence',
      {
        transactionNumber: null,
        mcpDeducted: null,
        credited: { status: 'UNAVAILABLE', amount: null },
        recovered: { status: 'UNAVAILABLE', amount: null },
        refundStatus: 'UNAVAILABLE',
      },
      ['Temporarily unavailable'],
    ],
    [
      'actual zero',
      {
        transactionNumber: '210003',
        mcpDeducted: '10.0000000000',
        credited: { status: 'POSTED', amount: '0' },
        recovered: { status: 'NOT_RECOVERED', amount: null },
        refundStatus: 'NONE',
      },
      ['0 iPoint', 'No refund'],
    ],
  ];

  it.each(saleScenarios)(
    'shows the D2 sale from its confirmation entry when %s',
    async (_label, transactionSummary, expected) => {
      mockP7S9OpsApi({
        permissions: ['audit.read'],
        auditList: auditListFixture([
          maskedAuditEntryFixture({
            action: 'TRANSACTION_CONFIRMED',
            entityType: 'transaction',
          }),
        ]),
        transactionSummary,
      });
      await signIn(AUDIT_URL);
      expect(
        screen.queryByRole('heading', { name: 'Sale summary' }),
      ).not.toBeInTheDocument();
      await userEvent.click(
        await screen.findByRole('button', { name: 'TRANSACTION_CONFIRMED' }),
      );
      await screen.findAllByText(expected[0]!);
      for (const label of expected)
        expect(screen.getAllByText(label).length).toBeGreaterThan(0);
      const summaryCall = vi
        .mocked(fetch)
        .mock.calls.find(([url]) =>
          String(url).endsWith(`/entries/${P7S9_ENTRY_ID}/transaction`),
        );
      expect(new Headers(summaryCall?.[1]?.headers).get('authorization')).toBe(
        'Bearer admin-access-token',
      );
      expect(screen.queryByTestId('raw-open')).not.toBeInTheDocument();
    },
  );

  it('refreshes the same exact finance receipt and clears its status while editing', async () => {
    mockP7S9OpsApi({
      roleCode: 'FINANCE_OPERATOR',
      permissions: ['audit.read'],
    });
    const lookup = vi
      .spyOn(adminAuditOpsApi, 'getReceiptSummary')
      .mockResolvedValueOnce({
        ...saleScenarios[0]![1],
        transactionNumber: '17',
      })
      .mockResolvedValueOnce({
        ...saleScenarios[1]![1],
        transactionNumber: '17',
      });
    try {
      await signIn(AUDIT_URL);
      const input = await screen.findByLabelText(
        'Original iPoint transaction number',
      );
      fireEvent.change(input, { target: { value: '17' } });
      const submit = screen.getByRole('button', {
        name: 'Find exact transaction',
      });
      await userEvent.click(submit);
      await screen.findByText('No refund');
      await userEvent.click(submit);
      await screen.findByText('Refund completed');
      fireEvent.change(input, { target: { value: '170' } });
      expect(screen.queryByText('Refund completed')).not.toBeInTheDocument();
      expect(lookup).toHaveBeenCalledTimes(2);
    } finally {
      lookup.mockRestore();
    }
  });

  it('keeps Support on the existing masked audit entry flow', async () => {
    mockP7S9OpsApi({
      roleCode: 'SUPPORT_READONLY_AUDITOR',
      permissions: ['audit.read'],
    });
    await signIn(AUDIT_URL);
    await screen.findByRole('table', { name: 'Audit entries' });
    expect(
      screen.queryByLabelText('Original iPoint transaction number'),
    ).not.toBeInTheDocument();
  });

  it('renders the masked audit list with masked evidence and no raw fields', async () => {
    mockP7S9OpsApi();
    await signIn(AUDIT_URL);

    await screen.findByRole('heading', { name: 'Audit viewer' });
    await contentLoaded();
    expect(screen.getByTestId('audit-total')).toHaveTextContent(
      '1 audit entry',
    );
    expect(screen.getByText('REDEMPTION_REFUND_APPROVE')).toBeInTheDocument();
    expect(screen.getByTestId('audit-result-SUCCESS')).toHaveTextContent(
      'Success',
    );

    // Expand the row: masked evidence only (identity masked, token redacted).
    fireEvent.click(await screen.findByTestId(`audit-row-${P7S9_ENTRY_ID}`));
    await screen.findByTestId('audit-entry-detail');
    const evidenceBlocks = screen.getAllByTestId('masked-evidence');
    const evidenceText = evidenceBlocks
      .map((block) => block.textContent)
      .join('\n');
    expect(evidenceText).toContain('[MASKED]');
    expect(evidenceText).toContain('[REDACTED]');
    expect(evidenceText).not.toContain('800101-14-5678');
    expect(evidenceText).not.toContain('203.0.113.9');
  });

  it('passes filters and free-text search to the adapter', async () => {
    mockP7S9OpsApi();
    await signIn(AUDIT_URL);
    await screen.findByRole('heading', { name: 'Audit viewer' });
    await contentLoaded();

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fireEvent.change(await screen.findByLabelText('Search'), {
      target: { value: 'refund' },
    });
    fireEvent.change(await screen.findByLabelText('Result'), {
      target: { value: 'SUCCESS' },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const calls = fetchSpy.mock.calls
      .map((call) => String(call[0]))
      .filter((callUrl) => callUrl.includes('/admin/audit-ops/'));
    expect(calls.length).toBeGreaterThan(0);
    const last = calls[calls.length - 1] ?? '';
    expect(last).toContain('q=refund');
    expect(last).toContain('result=SUCCESS');
  });

  it('locks raw evidence for roles without audit.sensitive-diff.view (Support)', async () => {
    mockP7S9OpsApi({ permissions: ['audit.read', 'report.read'] });
    await signIn(AUDIT_URL);
    await screen.findByRole('heading', { name: 'Audit viewer' });
    await contentLoaded();

    fireEvent.click(await screen.findByTestId(`audit-row-${P7S9_ENTRY_ID}`));
    await screen.findByTestId('raw-locked');
    expect(screen.getByText(/Raw evidence is locked/i)).toBeInTheDocument();
    expect(screen.queryByTestId('raw-open')).not.toBeInTheDocument();
  });

  it('shows the raw evidence flow with a recorded reason (super admin)', async () => {
    mockP7S9OpsApi();
    await signIn(AUDIT_URL);
    await screen.findByRole('heading', { name: 'Audit viewer' });
    await contentLoaded();

    fireEvent.click(await screen.findByTestId(`audit-row-${P7S9_ENTRY_ID}`));
    await screen.findByTestId('raw-open');
    fireEvent.click(screen.getByTestId('raw-open'));

    const reasonBox = await screen.findByLabelText(
      /Reason for viewing raw evidence/i,
    );
    fireEvent.change(reasonBox, {
      target: { value: 'Refund approval evidence review' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'View raw evidence' }));

    await screen.findByTestId('raw-evidence');
    expect(screen.getByTestId('raw-evidence').textContent).toContain(
      '800101-14-5678',
    );
    expect(screen.getByTestId('raw-evidence').textContent).toContain(
      '203.0.113.9',
    );
    expect(
      screen.getByText(/Every sensitive view is server-audited/i),
    ).toBeInTheDocument();
  });

  it('runs the MFA step-up flow when the raw view demands a fresh grant', async () => {
    // The RbacGuard returns MFA_STEP_UP_REQUIRED as 403 (not 401), so the
    // api-client does not attempt a session refresh; the page runs the
    // step-up challenge/verify flow and retries with the fresh grant.
    mockP7S9OpsApi({ rawStatus: 403 });
    await signIn(AUDIT_URL);
    await screen.findByRole('heading', { name: 'Audit viewer' });
    await contentLoaded();

    fireEvent.click(await screen.findByTestId(`audit-row-${P7S9_ENTRY_ID}`));
    await screen.findByTestId('raw-open');
    fireEvent.click(screen.getByTestId('raw-open'));

    const reasonBox = await screen.findByLabelText(
      /Reason for viewing raw evidence/i,
    );
    fireEvent.change(reasonBox, {
      target: { value: 'Refund approval evidence review' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'View raw evidence' }));

    await screen.findByTestId('raw-stepup');
    fireEvent.change(await screen.findByLabelText('MFA verification code'), {
      target: { value: '123456' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Verify and view raw evidence' }),
    );

    await screen.findByTestId('raw-evidence');
    expect(screen.getByTestId('raw-evidence').textContent).toContain(
      '800101-14-5678',
    );
  });

  it('is accessible (axe-clean)', async () => {
    mockP7S9OpsApi();
    await signIn(AUDIT_URL);
    await screen.findByRole('heading', { name: 'Audit viewer' });
    await contentLoaded();
    const results = await axe.run(document.body);
    expect(results.violations).toHaveLength(0);
  });
});
