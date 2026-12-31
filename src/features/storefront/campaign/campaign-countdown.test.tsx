// Pins the countdown's wiring, which no unit test of `countdownParts` reaches:
//
// - hydration: the server renders the time left at ITS `now`; the browser's
//   clock is seconds later. The hydrating render must reproduce the server's
//   digits (the clock's server snapshot is "no client time"), or React throws
//   the server's DOM away. Passing `readClock` as the server snapshot is the
//   bug this catches, through `onRecoverableError`;
// - the tick: after hydration it counts on from the server's time by the time
//   elapsed in the browser, never by the browser's date, so a phone whose
//   clock is off still shows the real time left;
// - the end: it disappears, and only the instance asked to refreshes the page,
//   once, a second after the end (the server compares to the millisecond).
//
// Only `setInterval`/`Date` are faked (with `setTimeout` React's scheduler
// would be hijacked too); `next/navigation` is mocked at the module edge.
import { act } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CampaignCountdown } from './campaign-countdown';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const END = '2026-12-04T00:00:00.000Z';
const endMs = Date.parse(END);
/** The server rendered with 1 day, 2 h, 3 min and 4 s left. */
const SERVER_NOW = endMs - (86_400 + 2 * 3_600 + 3 * 60 + 4) * 1000;

let container: HTMLDivElement;
let unmount: () => void = () => undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  container = document.createElement('div');
  document.body.append(container);
});

afterEach(() => {
  act(() => unmount());
  unmount = () => undefined;
  container.remove();
  vi.useRealTimers();
});

const digits = () =>
  [...container.querySelectorAll('[data-campaign-countdown] span span')]
    .filter((_, index) => index % 2 === 0)
    .map((node) => node.textContent)
    .join(' ');

const hydrate = (ui: React.ReactElement) => {
  const recovered: unknown[] = [];
  container.innerHTML = renderToString(ui);
  act(() => {
    const root = hydrateRoot(container, ui, {
      onRecoverableError: (error) => recovered.push(error),
    });
    unmount = () => root.unmount();
  });
  return recovered;
};

describe('CampaignCountdown', () => {
  it('hydrates on the server’s time, then counts on from it', () => {
    // The browser's date is 10 seconds past the server's render.
    vi.setSystemTime(SERVER_NOW + 10_000);
    const ui = (
      <CampaignCountdown endsAt={END} serverNow={SERVER_NOW} variant="tiles" />
    );
    expect(renderToString(ui)).toContain('۰۴');

    const recovered = hydrate(ui);
    expect(recovered).toEqual([]);
    expect(digits()).toBe('۰۱ ۰۲ ۰۳ ۰۴');

    act(() => vi.advanceTimersByTime(1_000));
    expect(digits()).toBe('۰۱ ۰۲ ۰۳ ۰۳');
  });

  it('never skips or repeats a second, whatever the phase of the clock', () => {
    // 1 h left at the server, with the browser 600 ms into its second.
    const serverNow = endMs - 3_600_000;
    vi.setSystemTime(serverNow + 600);
    hydrate(
      <CampaignCountdown endsAt={END} serverNow={serverNow} variant="tiles" />,
    );
    const seen = [digits()];
    for (let i = 0; i < 40; i += 1) {
      act(() => vi.advanceTimersByTime(250));
      if (digits() !== seen.at(-1)) seen.push(digits());
    }
    // Ten seconds of ticks: eleven consecutive readings, one per second.
    expect(seen.map((reading) => reading.split(' ').at(-1))).toEqual([
      '۰۰',
      '۵۹',
      '۵۸',
      '۵۷',
      '۵۶',
      '۵۵',
      '۵۴',
      '۵۳',
      '۵۲',
      '۵۱',
      '۵۰',
    ]);
  });

  it('drops the days tile on the last day', () => {
    vi.setSystemTime(endMs - 5 * 3_600_000);
    hydrate(
      <CampaignCountdown
        endsAt={END}
        serverNow={endMs - 5 * 3_600_000}
        variant="tiles"
      />,
    );
    expect(container.textContent).not.toContain('روز');
    expect(digits()).toBe('۰۵ ۰۰ ۰۰');
  });

  it('says the time left in words to a screen reader, not the digits', () => {
    vi.setSystemTime(SERVER_NOW);
    hydrate(
      <CampaignCountdown endsAt={END} serverNow={SERVER_NOW} variant="chip" />,
    );
    const timer = container.querySelector('[role="timer"]');
    expect(timer?.getAttribute('aria-label')).toBe(
      '۱ روز و ۲ ساعت و ۳ دقیقه تا پایان حراج',
    );
    expect(timer?.textContent).toContain('۱ روز و ۰۲:۰۳:۰۴');
  });

  it('disappears at the end, and refreshes the page once, a second later', () => {
    vi.setSystemTime(endMs - 2_000);
    hydrate(
      <>
        <CampaignCountdown
          endsAt={END}
          serverNow={endMs - 2_000}
          variant="tiles"
          refreshOnEnd
        />
        <CampaignCountdown
          endsAt={END}
          serverNow={endMs - 2_000}
          variant="chip"
        />
      </>,
    );
    expect(container.querySelectorAll('[role="timer"]')).toHaveLength(2);
    expect(refresh).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(2_000));
    expect(container.querySelectorAll('[role="timer"]')).toHaveLength(0);
    // Not yet: a refresh now could still find the sale live on the server.
    expect(refresh).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1_000));
    expect(refresh).toHaveBeenCalledOnce();

    act(() => vi.advanceTimersByTime(5_000));
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each([
    ['two hours fast', 2 * 3_600_000],
    ['two hours slow', -2 * 3_600_000],
  ])('shows the real time left on a device clock %s', (_, skew) => {
    // One hour left by the server; the phone's date is off by `skew`.
    const serverNow = endMs - 3_600_000;
    vi.setSystemTime(serverNow + skew);
    hydrate(
      <CampaignCountdown
        endsAt={END}
        serverNow={serverNow}
        variant="tiles"
        refreshOnEnd
      />,
    );
    expect(digits()).toBe('۰۱ ۰۰ ۰۰');
    expect(refresh).not.toHaveBeenCalled();

    // …and it ends when the sale really does, not when the phone thinks.
    act(() => vi.advanceTimersByTime(3_600_000 + 1_000));
    expect(container.querySelector('[role="timer"]')).toBeNull();
    expect(refresh).toHaveBeenCalledOnce();
  });
});
