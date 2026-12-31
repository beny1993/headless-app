// Pins the transition control's wiring — the part no unit test reaches:
//   · the offered buttons are the `actions` prop (`adminActions` of the stage,
//     built here for real by `Control`), so a status change re-renders new
//     buttons rather than reading a stale local copy. Revert to a
//     `useState(actions)` and the "follows the prop" test fails.
//   · a click POSTs `{ to }` to the transitions endpoint and, on success, calls
//     router.refresh() — never tracking the new status itself.
//   · a terminal order offers nothing;
//   · a cancel refused for its reason puts focus back in the reason field;
//   · shipping a post order asks for the tracking code first and sends it
//     folded to ASCII; a courier order ships on one tap.
//   · a card-to-card transfer still to confirm offers «تأیید پرداخت» and no
//     shipping until the server's re-render says it is confirmed.
//
// Mocked at the module edge only: `next/navigation` (refresh is a recorder) and
// `@/lib/api-client` (postData is a recorder; `ApiRequestError` stays real),
// plus `sonner`'s `toast`, where a refused transition is reported. The
// derivation runs for real.
import { act } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-client';
import {
  apiAdminOrderConfirmPaymentPath,
  apiAdminOrderTransitionsPath,
} from '@/lib/constant/paths';
import {
  CANCELLATION_REASON_MAX,
  CANCELLATION_REASON_REQUIRED_MESSAGE,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  type OrderStatus,
} from '@/lib/orders/order-status';
import {
  DELIVERY_METHODS,
  type DeliveryMethod,
} from '@/lib/orders/delivery-method';
import {
  TRACKING_CODE_INVALID_MESSAGE,
  TRACKING_CODE_REQUIRED_MESSAGE,
} from '@/lib/orders/tracking';
import { adminActions } from '@/lib/orders/admin-actions';
import { OrderTransition } from './order-transition';

const POST = DELIVERY_METHODS.POST;
const COURIER = DELIVERY_METHODS.COURIER;

const { refresh, postData, toast } = vi.hoisted(() => ({
  refresh: vi.fn(),
  postData: vi.fn(),
  toast: { error: vi.fn() },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  postData,
}));
vi.mock('sonner', () => ({ toast }));

const ORDER_ID = '11111111-1111-1111-1111-111111111111';

/**
 * The control as the page renders it, its actions from the real
 * `adminActions`: `paymentToConfirm` stands for a card-to-card order whose
 * transfer is unconfirmed, otherwise one that is paid.
 */
const Control = ({
  status,
  deliveryMethod,
  paymentToConfirm,
}: {
  orderId: string;
  status: OrderStatus;
  deliveryMethod: DeliveryMethod;
  paymentToConfirm: boolean;
}) => (
  <OrderTransition
    orderId={ORDER_ID}
    status={status}
    deliveryMethod={deliveryMethod}
    actions={adminActions({
      status,
      deliveryMethod,
      paymentMethod: PAYMENT_METHODS.COD,
      isPaid: !paymentToConfirm,
    })}
  />
);

/** The `to` values offered, read off each button's umami event. */
const offeredTargets = () =>
  Array.from(document.querySelectorAll('button'))
    .map((b) => b.getAttribute('data-umami-event'))
    .filter(
      (e): e is string => !!e?.startsWith('admin-panel-order-transition-'),
    )
    .map((e) => e.replace('admin-panel-order-transition-', ''));

afterEach(() => {
  cleanup();
  refresh.mockReset();
  postData.mockReset();
  toast.error.mockReset();
});

describe('OrderTransition', () => {
  it('offers exactly the admin next states for the current status', () => {
    render(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={POST}
        paymentToConfirm={false}
        status={ORDER_STATUSES.PAID}
      />,
    );
    expect(offeredTargets().sort()).toEqual(
      [ORDER_STATUSES.PROCESSING, ORDER_STATUSES.CANCELLED].sort(),
    );
  });

  it('follows the status prop when it changes — no stale local copy', () => {
    // The pin: derived-from-prop, not `useState(status)`. A paid order offers
    // {processing, cancelled}; re-rendered as shipped it must offer {delivered}.
    const view = render(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={POST}
        paymentToConfirm={false}
        status={ORDER_STATUSES.PAID}
      />,
    );
    expect(offeredTargets().sort()).toEqual(
      [ORDER_STATUSES.PROCESSING, ORDER_STATUSES.CANCELLED].sort(),
    );

    view.rerender(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={POST}
        paymentToConfirm={false}
        status={ORDER_STATUSES.SHIPPED}
      />,
    );
    expect(offeredTargets()).toEqual([ORDER_STATUSES.DELIVERED]);
  });

  it('offers nothing for a terminal order', () => {
    render(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={POST}
        paymentToConfirm={false}
        status={ORDER_STATUSES.DELIVERED}
      />,
    );
    expect(offeredTargets()).toEqual([]);
    expect(screen.getByText(/وضعیت نهایی/)).toBeTruthy();
  });

  it('POSTs the chosen target then refreshes on success', async () => {
    postData.mockResolvedValue({});
    render(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={POST}
        paymentToConfirm={false}
        status={ORDER_STATUSES.PAID}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: /پرداختی شما تأیید شد/ }),
    );
    await act(async () => {});

    expect(postData).toHaveBeenCalledWith(
      apiAdminOrderTransitionsPath(ORDER_ID),
      { to: ORDER_STATUSES.PROCESSING },
    );
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('re-enables the next status buttons after a successful transition', async () => {
    // The pin for the refresh-preserves-state bug: `router.refresh()` keeps this
    // client component mounted (state survives), so if `busy` were left set after
    // success, the newly-rendered buttons would stay disabled and the admin could
    // not chain paid → processing → shipped without a reload. Simulate the round
    // trip: click, resolve, then re-render with the order's new status.
    postData.mockResolvedValue({});
    const view = render(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={POST}
        paymentToConfirm={false}
        status={ORDER_STATUSES.PAID}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: /پرداختی شما تأیید شد/ }),
    );
    await act(async () => {});

    // The server refresh lands: the control is re-rendered with the new status.
    view.rerender(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={POST}
        paymentToConfirm={false}
        status={ORDER_STATUSES.PROCESSING}
      />,
    );

    const shipButton = screen.getByRole('button', {
      name: /تحویل پست داده شد/,
    }) as HTMLButtonElement;
    expect(shipButton.disabled).toBe(false);
  });

  it('reports a rejected transition as an error toast and does not refresh', async () => {
    postData.mockRejectedValue(
      new ApiRequestError(409, 'این تغییر وضعیت مجاز نیست'),
    );
    render(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={POST}
        paymentToConfirm={false}
        status={ORDER_STATUSES.PAID}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: /پرداختی شما تأیید شد/ }),
    );
    await act(async () => {});

    expect(toast.error).toHaveBeenCalledWith('این تغییر وضعیت مجاز نیست');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('offers a waiting card-to-card order acceptance by hand, or a cancel', () => {
    render(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={POST}
        paymentToConfirm={false}
        status={ORDER_STATUSES.AWAITING_RECEIPT}
      />,
    );
    expect(offeredTargets().sort()).toEqual(
      [ORDER_STATUSES.PROCESSING, ORDER_STATUSES.CANCELLED].sort(),
    );
  });

  describe('cancelling', () => {
    const reasonField = () =>
      document.querySelector<HTMLInputElement>(
        '[data-umami-event="admin-panel-order-cancel-reason"]',
      );
    const submit = () =>
      document.querySelector<HTMLButtonElement>(
        '[data-umami-event="admin-panel-order-cancel-submit"]',
      )!;
    const openCancel = () =>
      fireEvent.click(screen.getByRole('button', { name: /لغو سفارش/ }));

    it('asks for the reason first — the cancel button alone sends nothing', () => {
      render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.PROCESSING}
        />,
      );
      expect(reasonField()).toBeNull();

      openCancel();

      expect(reasonField()).not.toBeNull();
      expect(postData).not.toHaveBeenCalled();
    });

    it('refuses to send a cancel with no reason, saying so in Persian', async () => {
      render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.PROCESSING}
        />,
      );
      openCancel();
      fireEvent.change(reasonField()!, { target: { value: '   ' } });
      fireEvent.click(submit());
      await act(async () => {});

      expect(
        screen.getByText(CANCELLATION_REASON_REQUIRED_MESSAGE),
      ).toBeTruthy();
      expect(postData).not.toHaveBeenCalled();
    });

    it('takes the admin back to the reason field when a cancel is sent without one', async () => {
      render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.PROCESSING}
        />,
      );
      openCancel();
      submit().focus();
      fireEvent.click(submit());
      await act(async () => {});

      expect(document.activeElement).toBe(reasonField());
    });

    it('has the field marked invalid and described by the refusal by the time focus lands on it', async () => {
      render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.PROCESSING}
        />,
      );
      openCancel();
      const field = reasonField()!;
      let atFocus: { invalid: string | null; message?: string | null } = {
        invalid: null,
      };
      field.addEventListener('focus', () => {
        const describedBy = field.getAttribute('aria-describedby');
        atFocus = {
          invalid: field.getAttribute('aria-invalid'),
          message:
            describedBy && document.getElementById(describedBy)?.textContent,
        };
      });
      submit().focus();
      fireEvent.click(submit());
      await act(async () => {});

      expect(atFocus).toEqual({
        invalid: 'true',
        message: CANCELLATION_REASON_REQUIRED_MESSAGE,
      });
    });

    it('makes the reason a named field the browser spell-checks and never autofills', () => {
      render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.PROCESSING}
        />,
      );
      openCancel();

      const field = reasonField()!;
      expect(field.name).toBe('reason');
      expect(field.getAttribute('autocomplete')).toBe('off');
      expect(field.getAttribute('spellcheck')).toBe('true');
    });

    it('refuses a reason carrying a bidi control before sending it', async () => {
      render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.PROCESSING}
        />,
      );
      openCancel();
      fireEvent.change(reasonField()!, {
        target: { value: `دلیل${String.fromCharCode(0x202e)}` },
      });
      fireEvent.click(submit());
      await act(async () => {});

      expect(screen.getByText('مقدار واردشده نامعتبر است.')).toBeTruthy();
      expect(postData).not.toHaveBeenCalled();
    });

    it('sends the trimmed reason with the cancel, then re-renders from the server', async () => {
      postData.mockResolvedValue({});
      const view = render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.AWAITING_RECEIPT}
        />,
      );
      openCancel();
      fireEvent.change(reasonField()!, {
        target: { value: '  رسیدی نرسید  ' },
      });
      fireEvent.click(submit());
      await act(async () => {});

      expect(postData).toHaveBeenCalledWith(
        apiAdminOrderTransitionsPath(ORDER_ID),
        { to: ORDER_STATUSES.CANCELLED, reason: 'رسیدی نرسید' },
      );
      expect(refresh).toHaveBeenCalledTimes(1);

      // The refresh lands: cancelled is terminal, and nothing is left open.
      view.rerender(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.CANCELLED}
        />,
      );
      expect(reasonField()).toBeNull();
      expect(screen.getByText(/وضعیت نهایی/)).toBeTruthy();
    });

    it('caps the field at the reason limit', () => {
      render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.PROCESSING}
        />,
      );
      openCancel();
      expect(reasonField()!.maxLength).toBe(CANCELLATION_REASON_MAX);
    });

    it('tells the admin the reason is shown to the customer', () => {
      render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.PROCESSING}
        />,
      );
      expect(
        screen.getByText(/دلیل برای مشتری نمایش داده می‌شود/),
      ).toBeTruthy();
    });
  });
  describe('shipping', () => {
    const trackingField = () =>
      document.querySelector<HTMLInputElement>(
        '[data-umami-event="admin-panel-order-tracking-code"]',
      );
    const submit = () =>
      document.querySelector<HTMLButtonElement>(
        '[data-umami-event="admin-panel-order-ship-submit"]',
      )!;
    const shipButton = () =>
      screen.getByRole('button', { name: /تحویل پست داده شد/ });

    it('asks a post order for its tracking code first — the button alone sends nothing', () => {
      render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.PROCESSING}
        />,
      );
      expect(trackingField()).toBeNull();

      fireEvent.click(shipButton());

      expect(trackingField()).not.toBeNull();
      expect(shipButton().getAttribute('aria-expanded')).toBe('true');
      expect(postData).not.toHaveBeenCalled();
    });

    it('refuses to ship a post order with no code, and puts focus back in the field', async () => {
      render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.PROCESSING}
        />,
      );
      fireEvent.click(shipButton());
      fireEvent.change(trackingField()!, { target: { value: '   ' } });
      submit().focus();
      fireEvent.click(submit());
      await act(async () => {});

      expect(screen.getByText(TRACKING_CODE_REQUIRED_MESSAGE)).toBeTruthy();
      expect(document.activeElement).toBe(trackingField());
      expect(trackingField()!.getAttribute('aria-invalid')).toBe('true');
      expect(postData).not.toHaveBeenCalled();
    });

    it('refuses a code that is not one, before sending it', async () => {
      render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.PROCESSING}
        />,
      );
      fireEvent.click(shipButton());
      fireEvent.change(trackingField()!, { target: { value: 'ارسال شد' } });
      fireEvent.click(submit());
      await act(async () => {});

      expect(screen.getByText(TRACKING_CODE_INVALID_MESSAGE)).toBeTruthy();
      expect(postData).not.toHaveBeenCalled();
    });

    it('sends the code folded to ASCII with the ship, then refreshes', async () => {
      postData.mockResolvedValue({});
      render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={POST}
          paymentToConfirm={false}
          status={ORDER_STATUSES.PROCESSING}
        />,
      );
      fireEvent.click(shipButton());
      // Persian digits off a Persian keyboard, grouped as the slip prints it.
      fireEvent.change(trackingField()!, {
        target: { value: '۱۲۳۴ ۵۶۷۸-۹۰۱۲ ۳۴۵۶' },
      });
      fireEvent.click(submit());
      await act(async () => {});

      expect(postData).toHaveBeenCalledWith(
        apiAdminOrderTransitionsPath(ORDER_ID),
        { to: ORDER_STATUSES.SHIPPED, trackingCode: '1234567890123456' },
      );
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('ships a courier order on one tap, with no code to ask for', async () => {
      postData.mockResolvedValue({});
      render(
        <Control
          orderId={ORDER_ID}
          deliveryMethod={COURIER}
          paymentToConfirm={false}
          status={ORDER_STATUSES.PROCESSING}
        />,
      );

      // Its button names the courier, never the post.
      expect(
        screen.queryByRole('button', { name: /تحویل پست داده شد/ }),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole('button', {
          name: 'تغییر به «تحویل پیک داده شد»',
        }),
      );
      await act(async () => {});

      expect(trackingField()).toBeNull();
      expect(postData).toHaveBeenCalledWith(
        apiAdminOrderTransitionsPath(ORDER_ID),
        { to: ORDER_STATUSES.SHIPPED },
      );
    });
  });
});

describe('OrderTransition confirming a card-to-card payment', () => {
  const confirmButton = () =>
    screen.queryByRole('button', { name: 'تأیید پرداخت' });
  const shipButton = () =>
    screen.queryByRole('button', { name: /تحویل پست داده شد/ });

  it('offers «تأیید پرداخت» and holds shipping back, cancel still there', () => {
    render(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={POST}
        paymentToConfirm
        status={ORDER_STATUSES.PROCESSING}
      />,
    );
    expect(confirmButton()).not.toBeNull();
    expect(shipButton()).toBeNull();
    expect(offeredTargets()).toEqual([ORDER_STATUSES.CANCELLED]);
  });

  it("holds back a courier order's one-tap ship too", () => {
    render(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={COURIER}
        paymentToConfirm
        status={ORDER_STATUSES.PROCESSING}
      />,
    );
    expect(confirmButton()).not.toBeNull();
    expect(offeredTargets()).toEqual([ORDER_STATUSES.CANCELLED]);
  });

  it('posts to the confirm route, refreshes, and offers shipping once the server says confirmed', async () => {
    postData.mockResolvedValue({});
    const view = render(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={POST}
        paymentToConfirm
        status={ORDER_STATUSES.PROCESSING}
      />,
    );
    fireEvent.click(confirmButton()!);
    await act(async () => {});

    expect(postData).toHaveBeenCalledWith(
      apiAdminOrderConfirmPaymentPath(ORDER_ID),
      {},
    );
    expect(refresh).toHaveBeenCalledTimes(1);

    view.rerender(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={POST}
        paymentToConfirm={false}
        status={ORDER_STATUSES.PROCESSING}
      />,
    );
    expect(confirmButton()).toBeNull();
    expect((shipButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it('reports a refused confirm as an error toast and does not refresh', async () => {
    postData.mockRejectedValue(new ApiRequestError(400, 'قابل تأیید نیست'));
    render(
      <Control
        orderId={ORDER_ID}
        deliveryMethod={POST}
        paymentToConfirm
        status={ORDER_STATUSES.PROCESSING}
      />,
    );
    fireEvent.click(confirmButton()!);
    await act(async () => {});

    expect(toast.error).toHaveBeenCalledWith('قابل تأیید نیست');
    expect(refresh).not.toHaveBeenCalled();
    expect((confirmButton() as HTMLButtonElement).disabled).toBe(false);
  });
});
