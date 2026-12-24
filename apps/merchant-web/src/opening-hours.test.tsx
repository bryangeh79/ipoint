// @vitest-environment jsdom
import { ApiError } from '@ipoint/api-client';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OpeningHoursHint, OpeningHoursPage } from './opening-hours';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('./api/client', () => ({ api: { request } }));

const context = { branchId: 'branch-1', marketId: 'market-1' };
const names = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];
const at = (...times: string[]) =>
  times.map((time) => {
    const [opens, closes] = time.split('-');
    return { opens, closes };
  });
const closedWeek = Object.fromEntries(
  names.map((name) => [name.toLowerCase(), [] as unknown]),
);
const user = userEvent.setup();
const group = (name: string) => within(screen.getByRole('group', { name }));
const choice = (name: string) => group(name).getByLabelText(name);
const choose = (name: string, value: string) =>
  user.selectOptions(choice(name), value);
const type = (name: string, label: string, value: string) =>
  fireEvent.change(group(name).getByLabelText(label), { target: { value } });
const save = () =>
  user.click(screen.getByRole('button', { name: 'Save opening hours' }));
const saves = () =>
  request.mock.calls
    .map(([, options]) => options as Record<string, unknown>)
    .filter(({ method }) => method === 'PATCH');

async function open(saved: unknown) {
  request.mockResolvedValueOnce({ phone: '1', business_hours: saved });
  render(<OpeningHoursPage context={context} />);
  await screen.findByRole('group', { name: 'Monday' });
}

describe('Opening hours', () => {
  beforeEach(() => {
    request.mockReset().mockResolvedValue({});
  });

  it('takes nothing as closed and needs a choice for every day', async () => {
    await open(null);
    expect(screen.getByText('No opening hours yet')).toBeInTheDocument();
    for (const name of names) expect(choice(name)).toHaveValue('');
    await choose('Monday', 'closed');
    await save();
    expect(saves()).toEqual([]);
    expect(
      screen.getAllByText('Choose closed, open all day or set times.'),
    ).toHaveLength(6);
    expect(choice('Tuesday')).toHaveFocus();
  });

  it('copies a day, saves only the hours and asks for nothing else', async () => {
    await open(null);
    await choose('Monday', 'hours');
    type('Monday', 'Opens', '09:00');
    type('Monday', 'Closes', '12:00');
    await user.click(
      group('Monday').getByRole('button', { name: 'Add a second period' }),
    );
    expect(
      group('Monday').queryByRole('button', { name: 'Add a second period' }),
    ).not.toBeInTheDocument();
    type('Monday', 'Opens 2', '14:00');
    type('Monday', 'Closes 2', '18:00');
    await user.click(
      screen.getByRole('button', { name: 'Copy Monday to other days' }),
    );
    await user.click(screen.getByRole('button', { name: 'Select all days' }));
    await user.click(screen.getByRole('checkbox', { name: 'Sunday' }));
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(choice('Sunday')).toHaveValue('');
    await choose('Sunday', 'closed');
    await choose('Saturday', 'all-day');
    await save();
    expect(await screen.findByText('Opening hours saved.')).toBeInTheDocument();
    const usual = at('09:00-12:00', '14:00-18:00');
    expect(saves()).toEqual([
      expect.objectContaining({
        marketId: 'market-1',
        body: {
          business_hours: {
            monday: usual,
            tuesday: usual,
            wednesday: usual,
            thursday: usual,
            friday: usual,
            saturday: at('00:00-00:00'),
            sunday: [],
          },
        },
      }),
    ]);
    expect(screen.queryByText('No opening hours yet')).toBeNull();
  });

  it.each([
    ['equal times', { friday: at('09:00-10:00') }, '09:00', /are the same/],
    ['a missing time', { friday: at('09:00-10:00') }, '', /Enter an opening/],
    [
      'an overlap',
      { friday: at('09:00-10:00', '12:00-14:00') },
      '13:00',
      /two periods overlap/,
    ],
    [
      'a run into the next day',
      { friday: at('18:00-23:00'), saturday: at('01:00-05:00') },
      '02:00',
      /into the hours of Saturday/,
    ],
    [
      'a run into a whole day',
      { friday: at('18:00-23:00'), saturday: at('00:00-00:00') },
      '02:00',
      /into the hours of Saturday/,
    ],
  ])('stops at %s and marks the day', async (_, hours, closes, text) => {
    await open({ ...closedWeek, ...hours });
    const label = group('Friday').queryByLabelText('Closes')
      ? 'Closes'
      : 'Closes 1';
    type('Friday', label, closes);
    await save();
    expect(group('Friday').getByText(text)).toBeInTheDocument();
    expect(saves()).toEqual([]);
  });

  it('compares Sunday with Monday and lets periods touch', async () => {
    await open({
      ...closedWeek,
      monday: at('02:00-10:00'),
      sunday: at('18:00-03:00'),
    });
    await save();
    expect(
      group('Sunday').getByText(/into the hours of Monday/),
    ).toBeInTheDocument();
    type('Sunday', 'Closes', '02:00');
    expect(group('Sunday').getByText('Closes on the next day.')).toBeVisible();
    await save();
    expect(saves()).toHaveLength(1);
  });

  it.each([
    ['three periods', at('01:00-02:00', '03:00-04:00', '05:00-06:00'), '05:00'],
    ['equal times', at('09:00-09:00'), '09:00–09:00'],
    ['something else', 'by appointment', 'by appointment'],
  ])('shows saved %s and asks for a new choice', async (_, day, text) => {
    await open({ ...closedWeek, friday: day });
    expect(group('Friday').getByText(/Saved now/)).toHaveTextContent(text);
    expect(choice('Friday')).toHaveValue('');
    await save();
    expect(saves()).toEqual([]);
  });

  it('leaves a day without saved hours open and names unknown content', async () => {
    await open({ monday: [], holiday: 'closed' });
    expect(choice('Monday')).toHaveValue('closed');
    expect(choice('Tuesday')).toHaveValue('');
    expect(screen.getByText(/Saving this page removes it/)).toHaveTextContent(
      '{"holiday":"closed"}',
    );
  });

  it('shows a server refusal at its day', async () => {
    await open(closedWeek);
    request.mockRejectedValueOnce(
      new ApiError(400, {
        code: 'VALIDATION_ERROR',
        details: [
          { path: 'business_hours.friday.0', message: 'Not possible.' },
        ] as never,
      }),
    );
    await save();
    expect(
      await group('Friday').findByText(/refused these hours: Not possible/),
    ).toBeInTheDocument();
    expect(choice('Friday')).toHaveFocus();
  });

  it('repeats an unclear save with the same key', async () => {
    await open(closedWeek);
    request.mockRejectedValueOnce(new ApiError(0, { message: 'offline' }));
    await save();
    expect(await screen.findByText(/could not confirm/)).toBeInTheDocument();
    await save();
    await screen.findByText('Opening hours saved.');
    const [first, second] = saves();
    expect(second!.idempotencyKey).toBe(first!.idempotencyKey);
  });

  it('can load again after a failure', async () => {
    request.mockRejectedValueOnce(new ApiError(500, { message: 'busy' }));
    render(<OpeningHoursPage context={context} />);
    request.mockResolvedValueOnce({ business_hours: closedWeek });
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('group', { name: 'Monday' }),
    ).toBeInTheDocument();
  });

  it('reminds only a store without hours and does not mention the listing', () => {
    const { rerender, container } = render(
      <OpeningHoursHint saved={null} onOpen={vi.fn()} />,
    );
    expect(screen.getByText('Add your opening hours')).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/list/i);
    rerender(<OpeningHoursHint saved={closedWeek} onOpen={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
