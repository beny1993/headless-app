// Pins what the form sends and shows around a create — the body built from
// its fields (address, postal code, note, discount code, save-this-address)
// and where a refusal lands on screen. The submission flow itself — the
// double-submit guard, the Idempotency-Key, the gateway, the address book's
// best-effort save — is ./use-checkout-submission.test.ts's. Each property was
// verified by reverting its guard and watching this fail:
//   · a 422 re-enables the form, surfaces the message and keeps the cart;
//   · a field refusal shows on its input, on the step it lives on;
//   · a 2xx clears the local cart and navigates to the result page, never
//     bounced to the shop by the cart it just emptied.
//
// Mocked at the module edge only: `next/navigation` (router recorder) and
// `@/lib/api-client` (postData and postForm recorders — the real ApiRequestError
// is kept, since the form branches on `instanceof`). The cart store and
// `parseFieldErrors` run for real, so the cart-clear and error-mapping happen
// exactly as in production. A card-to-card checkout attaches its screenshot
// first, and its upload succeeds unless a test says otherwise — the receipt's
// own wiring is ./checkout-form.receipt.test.tsx's.
import { act } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckoutForm } from './checkout-form';
import { DEFAULT_CONTENT } from '@/lib/content/defaults';
import {
  addToCart,
  clearCart,
  getCart,
  type CartLineInput,
} from '@/features/storefront/cart/cart';
import { ApiRequestError } from '@/lib/api-client';
import { API_PATHS, PATHS } from '@/lib/constant/paths';

const { push, replace } = vi.hoisted(() => ({
  push: vi.fn<(href: string) => void>(),
  replace: vi.fn<(href: string) => void>(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace }),
}));

const { postData, postForm } = vi.hoisted(() => ({
  postData: vi.fn(),
  postForm: vi.fn(),
}));
vi.mock('@/lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>();
  return { ...actual, postData, postForm };
});

const RATES = [{ provinceId: 1, name: 'تهران', fee: 40_000 }];

const CAT_TOY: CartLineInput = {
  productId: 'p1',
  slug: 'cat-toy',
  title: 'اسباب‌بازی گربه',
  sku: 'SKU-1',
  unitPrice: 185_000,
};

/** Fills the three steps with valid input and lands on the payment step. */
function advanceToPayment({
  saveAddress = false,
  postalCode = '1234567890',
} = {}) {
  fireEvent.change(screen.getByLabelText('نام و نام خانوادگی گیرنده'), {
    target: { value: 'سارا محمدی' },
  });
  fireEvent.change(screen.getByLabelText('شماره تماس گیرنده'), {
    target: { value: '09120000000' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'ادامه' }));

  fireEvent.change(screen.getByLabelText('استان'), { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('شهر'), {
    target: { value: 'تهران' },
  });
  fireEvent.change(screen.getByLabelText('آدرس کامل'), {
    target: { value: 'خیابان آزمایشی، کوچه دوم، پلاک ۱۲' },
  });
  fireEvent.change(screen.getByLabelText('کد پستی (اختیاری)'), {
    target: { value: postalCode },
  });
  if (saveAddress) {
    fireEvent.click(screen.getByLabelText(/این آدرس را در حساب کاربری‌ام/));
  }
  fireEvent.click(screen.getByRole('button', { name: 'ادامه' }));
}

const submitButton = () =>
  screen.getByRole('button', { name: /ثبت سفارش/ }) as HTMLButtonElement;

/** Chooses card to card and attaches a screenshot — a JPEG by its bytes. */
async function payCardToCard() {
  fireEvent.click(screen.getByRole('radio', { name: /کارت به کارت/ }));
  await act(async () => {
    fireEvent.change(
      document.querySelector('[data-umami-event="checkout-receipt-file"]')!,
      {
        target: {
          files: [
            new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'رسید.jpg', {
              type: 'image/jpeg',
            }),
          ],
        },
      },
    );
  });
}

beforeEach(() => {
  postForm.mockResolvedValue({
    id: '22222222-2222-2222-2222-222222222222',
    createdAt: '2026-10-02T09:30:00.000Z',
  });
  clearCart();
  addToCart(CAT_TOY, 2);
  render(
    <CheckoutForm
      rates={RATES}
      defaultName=""
      defaultPhone=""
      payment={DEFAULT_CONTENT['checkout.payment']}
    />,
  );
});

afterEach(() => {
  cleanup();
  clearCart();
  window.sessionStorage.clear();
  push.mockReset();
  replace.mockReset();
  postData.mockReset();
  postForm.mockReset();
});

describe('the checkout form submitting', () => {
  it('sends exactly one create when the button is double-clicked', async () => {
    // A create that never settles, so the form stays "submitting" across
    // clicks. The guard is the hook's; this pins that the button reaches it.
    postData.mockReturnValue(new Promise(() => undefined));
    advanceToPayment();

    const button = submitButton();
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    expect(postData).toHaveBeenCalledTimes(1);
  });

  it('builds the same body after a reload, so a lost answer is resent with its key', async () => {
    // The key is the body's (`checkout-key.ts`): a form that built a
    // different body for the same checkout on each mount would send a lost
    // create again under a new key, and place a second order.
    postData.mockRejectedValue(new TypeError('Failed to fetch'));
    advanceToPayment();
    await act(async () => {
      fireEvent.click(submitButton());
    });

    cleanup(); // the shopper reloads; the cart is still there
    render(
      <CheckoutForm
        rates={RATES}
        defaultName=""
        defaultPhone=""
        payment={DEFAULT_CONTENT['checkout.payment']}
      />,
    );
    advanceToPayment();
    await act(async () => {
      fireEvent.click(submitButton());
    });

    const [lost, resent] = postData.mock.calls;
    expect(resent[1]).toEqual(lost[1]);
    expect(lost[2]['Idempotency-Key']).toBeTruthy();
    expect(resent[2]['Idempotency-Key']).toBe(lost[2]['Idempotency-Key']);
  });

  it('re-enables the form on a 422, shows the message and keeps the cart', async () => {
    postData.mockRejectedValue(
      new ApiRequestError(422, 'ورودی نامعتبر', [
        'items.0: موجودی «اسباب‌بازی گربه» کافی نیست.',
      ]),
    );
    advanceToPayment();

    await act(async () => {
      fireEvent.click(submitButton());
    });

    // The item message reached the top-level alert…
    expect(screen.getByRole('alert').textContent).toContain(
      'موجودی «اسباب‌بازی گربه» کافی نیست.',
    );
    // …the button is enabled again (no order was created)…
    expect(submitButton().disabled).toBe(false);
    // …and the cart is untouched.
    expect(getCart()).toHaveLength(1);
  });

  it('maps a 400 per-field error inline and jumps back to its step', async () => {
    // A body-schema 400 (e.g. an over-length field) carries the same
    // `field: message` shape as a 422; the form must render it on the input and
    // jump to that step, not dump a generic message in the top alert. Revert the
    // `|| error.status === 400` guard and this fails (the city field — on step 2
    // — is never shown, so getByLabelText below throws).
    postData.mockRejectedValue(
      new ApiRequestError(400, 'ورودی نامعتبر است', [
        'address.city: مقدار واردشده بیش از حد طولانی است.',
      ]),
    );
    advanceToPayment(); // lands on the payment step (step 3)

    await act(async () => {
      fireEvent.click(submitButton());
    });

    // Jumped back to step 2 (the city field is on screen again)…
    expect(screen.getByLabelText('شهر')).toBeTruthy();
    // …with the server's Persian message rendered inline on the field…
    expect(
      screen.getByText('مقدار واردشده بیش از حد طولانی است.'),
    ).toBeTruthy();
    // …and the cart kept (nothing was created).
    expect(getCart()).toHaveLength(1);
  });

  it('clears the local cart and navigates to the result page on a COD success', async () => {
    postData.mockResolvedValue({
      orderId: 'order-123',
      orderNo: 10_046,
      status: 'awaiting_receipt',
      subtotal: 370_000,
      shippingFee: 40_000,
      discount: 0,
      total: 410_000,
    });
    advanceToPayment();

    // Card to card, its screenshot attached — the branch that navigates
    // straight to the result page (no gateway hop).
    await payCardToCard();

    await act(async () => {
      fireEvent.click(submitButton());
    });

    // Cart cleared immediately on the 2xx, before any navigation…
    expect(getCart()).toHaveLength(0);
    // …and the browser is sent to this order's result page.
    expect(push).toHaveBeenCalledWith('/checkout/result/order-123');
    // Only the checkout create ran — COD makes no payment-request call.
    expect(postData).toHaveBeenCalledTimes(1);
    // The now-empty cart must NOT bounce the shopper to the shop — the status
    // guard keeps the empty-cart redirect off while we are navigating to the
    // result. (Revert the `status === 'idle'` guard and this fails.)
    expect(replace).not.toHaveBeenCalled();
  });

  it('redirects an empty cart to the shop', () => {
    // Back-button to /checkout after an order cleared the cart: no page to sit
    // on, and no accidental second order.
    cleanup();
    clearCart();
    render(
      <CheckoutForm
        rates={RATES}
        defaultName=""
        defaultPhone=""
        payment={DEFAULT_CONTENT['checkout.payment']}
      />,
    );

    expect(replace).toHaveBeenCalledWith('/shop');
  });

  it('with Zarinpal switched off, disables that option and preselects card to card', () => {
    cleanup();
    render(
      <CheckoutForm
        rates={RATES}
        defaultName=""
        defaultPhone=""
        payment={DEFAULT_CONTENT['checkout.payment']}
        zarinpalEnabled={false}
      />,
    );
    advanceToPayment();

    const zarinpal = screen.getByRole('radio', {
      name: /زرین‌پال/,
    }) as HTMLInputElement;
    const card = screen.getByRole('radio', {
      name: /کارت به کارت/,
    }) as HTMLInputElement;
    expect(zarinpal.disabled).toBe(true);
    expect(zarinpal.checked).toBe(false);
    expect(card.checked).toBe(true);
    // No gateway hop is offered: the button is the plain "place order".
    expect(submitButton().textContent).toBe('ثبت سفارش');
  });

  it('saves the address to the account when opted in, then still navigates', async () => {
    // COD: create resolves, then the best-effort address save resolves too.
    postData.mockResolvedValue({
      orderId: 'order-555',
      orderNo: 10_050,
      status: 'awaiting_receipt',
      subtotal: 370_000,
      shippingFee: 40_000,
      discount: 0,
      total: 410_000,
    });
    advanceToPayment({ saveAddress: true });
    await payCardToCard();

    await act(async () => {
      fireEvent.click(submitButton());
    });

    // The save fired against the owner-scoped addresses route, carrying the same
    // address the order snapshotted. (Revert the `if (saveAddress)` block and no
    // such call exists — this fails.)
    const saveCall = postData.mock.calls.find(
      (call) => call[0] === API_PATHS.ME_ADDRESSES,
    );
    expect(saveCall).toBeTruthy();
    expect(saveCall![1]).toMatchObject({
      recipientName: 'سارا محمدی',
      provinceId: 1,
      city: 'تهران',
      postalCode: '1234567890',
    });
    // …and the shopper still lands on the result page.
    expect(push).toHaveBeenCalledWith('/checkout/result/order-555');
  });

  it('applies a code from the server preview and sends discountCode in the create body', async () => {
    // The discount amount shown must be the SERVER's — the form calls the preview
    // endpoint and reflects its `{subtotal, discount}`, then the create carries the
    // code so the server re-validates and claims it. Revert the `discountCode` line
    // in the submit body and the create call below no longer carries it.
    postData.mockImplementation((path: string) => {
      if (path === API_PATHS.CHECKOUT_PREVIEW) {
        return Promise.resolve({ subtotal: 370_000, discount: 37_000 });
      }
      if (path === API_PATHS.CHECKOUT) {
        return Promise.resolve({
          orderId: 'order-900',
          orderNo: 10_060,
          status: 'awaiting_receipt',
          subtotal: 370_000,
          shippingFee: 40_000,
          discount: 37_000,
          total: 373_000,
        });
      }
      return Promise.resolve({});
    });

    fireEvent.change(screen.getByLabelText('کد تخفیف'), {
      target: { value: 'save10' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'اعمال' }));
    });
    // The preview ran against the current cart + code…
    const previewCall = postData.mock.calls.find(
      (call) => call[0] === API_PATHS.CHECKOUT_PREVIEW,
    );
    expect(previewCall![1]).toMatchObject({ discountCode: 'save10' });
    // …and the server-computed discount is confirmed to the shopper.
    expect(screen.getByText('کد تخفیف اعمال شد.')).toBeTruthy();

    advanceToPayment();
    await payCardToCard();
    await act(async () => {
      fireEvent.click(submitButton());
    });

    const createCall = postData.mock.calls.find(
      (call) => call[0] === API_PATHS.CHECKOUT,
    );
    expect(createCall![1]).toMatchObject({ discountCode: 'save10' });
  });

  it('drops the applied discount when the code text changes (derived, not sticky)', async () => {
    // The applied preview is valid only while the code text still matches what it
    // was computed for — `activeDiscount` DERIVES that at render, no setState in an
    // effect. Revert the derivation to `activeDiscount = applied` (drop the code
    // match) and this fails: the stale confirmation sticks after a retype.
    postData.mockResolvedValue({ subtotal: 370_000, discount: 37_000 });

    const codeInput = screen.getByLabelText('کد تخفیف');
    fireEvent.change(codeInput, { target: { value: 'save10' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'اعمال' }));
    });
    expect(screen.getByText('کد تخفیف اعمال شد.')).toBeTruthy();

    // Retype: the applied preview no longer matches the code, so the confirmation
    // drops at render — no effect, no cascading update.
    fireEvent.change(codeInput, { target: { value: 'save11' } });
    expect(screen.queryByText('کد تخفیف اعمال شد.')).toBeNull();
  });

  it('shows a preview 400 for another field in Persian, never its zod text', async () => {
    // A zod 400 names `items.0.quantity` in English; the code input has no such
    // field, so it reads the envelope's own Persian sentence instead.
    postData.mockRejectedValue(
      new ApiRequestError(400, 'ورودی نامعتبر است', [
        'items.0.quantity: Too small: expected number to be >0',
      ]),
    );
    fireEvent.change(screen.getByLabelText('کد تخفیف'), {
      target: { value: 'save10' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'اعمال' }));
    });

    expect(screen.getByText('ورودی نامعتبر است')).toBeTruthy();
    expect(screen.queryByText(/Too small/)).toBeNull();
  });

  it('renders a discountCode 422 inline on the code input', async () => {
    postData.mockRejectedValue(
      new ApiRequestError(422, 'کد تخفیف واردشده معتبر نیست.', [
        'discountCode: کد تخفیف واردشده معتبر نیست.',
      ]),
    );
    fireEvent.change(screen.getByLabelText('کد تخفیف'), {
      target: { value: 'BADCODE' },
    });
    advanceToPayment();
    await payCardToCard();

    await act(async () => {
      fireEvent.click(submitButton());
    });

    // The message is shown inline (the code input's own error), and the cart kept.
    expect(screen.getByText('کد تخفیف واردشده معتبر نیست.')).toBeTruthy();
    expect(getCart()).toHaveLength(1);
  });

  it('surfaces a server error in Persian in the top-level alert', async () => {
    // A 5xx `message` is the literal `Internal server error` — English
    // developer text the shopper must never read. No answer is not a refusal
    // either: the order may exist, so the alert says to look first.
    postData.mockRejectedValue(
      new ApiRequestError(500, 'Internal server error'),
    );
    advanceToPayment();

    await act(async () => {
      fireEvent.click(submitButton());
    });

    expect(screen.getByRole('alert').textContent).toBe(
      'ممکن است سفارش ثبت شده باشد؛ پیش از تلاش دوباره، «سفارش‌های من» را ببین.',
    );
    expect(
      screen.getByRole('link', { name: 'سفارش‌های من' }).getAttribute('href'),
    ).toBe(PATHS.ACCOUNT);
    expect(submitButton().disabled).toBe(false);
    expect(getCart()).toHaveLength(1); // nothing created, cart kept
  });
});

describe('the optional postal code', () => {
  const createAddress = () =>
    (postData.mock.calls[0][1] as { address: Record<string, unknown> }).address;

  it.each([
    ['left empty', ''],
    ['only spaces', '   '],
  ])(
    'places the order with it %s, sending no postalCode key',
    async (_label, postalCode) => {
      postData.mockReturnValue(new Promise(() => undefined));
      advanceToPayment({ postalCode });

      // Past the address step, with nothing flagged on the field.
      expect(screen.queryByText('کد پستی باید ۱۰ رقم باشد.')).toBeNull();
      await act(async () => {
        fireEvent.click(submitButton());
      });

      expect(postData).toHaveBeenCalledTimes(1);
      expect('postalCode' in createAddress()).toBe(false);
    },
  );

  it('sends a typed code as ASCII digits, separators dropped', async () => {
    postData.mockReturnValue(new Promise(() => undefined));
    advanceToPayment({ postalCode: '۱۲۳۴۵-۶۷۸۹۰' });

    await act(async () => {
      fireEvent.click(submitButton());
    });

    expect(createAddress().postalCode).toBe('1234567890');
  });

  it('still holds the address step on a code that is not ten digits', () => {
    advanceToPayment({ postalCode: '12345' });

    expect(screen.getByText('کد پستی باید ۱۰ رقم باشد.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /ثبت سفارش/ })).toBeNull();
  });
});

describe("the shopper's note", () => {
  const noteField = () =>
    screen.getByLabelText('توضیحات سفارش (اختیاری)') as HTMLTextAreaElement;
  const createBody = () => postData.mock.calls[0][1] as Record<string, unknown>;

  it('sends the note, trimmed, in the create body', async () => {
    postData.mockReturnValue(new Promise(() => undefined));
    advanceToPayment();
    const LF = String.fromCharCode(10);

    fireEvent.change(noteField(), {
      target: { value: `  لطفاً یک روز دیرتر بفرستید${LF}رنگ آبی  ` },
    });
    await act(async () => {
      fireEvent.click(submitButton());
    });

    expect(postData).toHaveBeenCalledTimes(1);
    expect(createBody().customerNote).toBe(
      `لطفاً یک روز دیرتر بفرستید${LF}رنگ آبی`,
    );
  });

  it('sends the note as the server will store it, blank lines folded', async () => {
    postData.mockReturnValue(new Promise(() => undefined));
    advanceToPayment();
    const LF = String.fromCharCode(10);

    fireEvent.change(noteField(), {
      target: { value: `رنگ آبی   ${LF}${LF}${LF}${LF}یک روز دیرتر` },
    });
    await act(async () => {
      fireEvent.click(submitButton());
    });

    // Not merely trimmed: the body — and the Idempotency-Key hashed from it —
    // carries the stored form, so an edit that stores the same note keeps the
    // same key.
    expect(createBody().customerNote).toBe(`رنگ آبی${LF}${LF}یک روز دیرتر`);
  });

  it('sends no note key for a note of only a ZWNJ', async () => {
    postData.mockReturnValue(new Promise(() => undefined));
    advanceToPayment();

    fireEvent.change(noteField(), {
      target: { value: String.fromCharCode(0x200c) },
    });
    await act(async () => {
      fireEvent.click(submitButton());
    });

    expect('customerNote' in createBody()).toBe(false);
  });

  it.each([
    ['left empty', ''],
    ['only spaces', '   '],
  ])(
    'sends no note key when it is %s — the body stays as it always was',
    async (_label, value) => {
      postData.mockReturnValue(new Promise(() => undefined));
      advanceToPayment();

      fireEvent.change(noteField(), { target: { value } });
      await act(async () => {
        fireEvent.click(submitButton());
      });

      expect(postData).toHaveBeenCalledTimes(1);
      expect('customerNote' in createBody()).toBe(false);
    },
  );

  it('caps the textarea at the contract length', () => {
    advanceToPayment();
    expect(noteField().maxLength).toBe(500);
  });

  it('refuses a pasted bidi mark before any request, inline on the note', async () => {
    advanceToPayment();

    fireEvent.change(noteField(), {
      target: { value: `رنگ آبی${String.fromCharCode(0x200f)}` },
    });
    await act(async () => {
      fireEvent.click(submitButton());
    });

    expect(postData).not.toHaveBeenCalled();
    expect(noteField().getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('مقدار واردشده نامعتبر است.')).toBeTruthy();
    expect(getCart()).toHaveLength(1);

    // Editing the note clears its error.
    fireEvent.change(noteField(), { target: { value: 'رنگ آبی' } });
    expect(noteField().getAttribute('aria-invalid')).toBe('false');
  });

  it('shows a server 400 on the note inline, not in the top alert', async () => {
    postData.mockRejectedValue(
      new ApiRequestError(400, 'ورودی نامعتبر است', [
        'customerNote: مقدار واردشده بیش از حد طولانی است.',
      ]),
    );
    advanceToPayment();
    fireEvent.change(noteField(), { target: { value: 'رنگ آبی' } });

    await act(async () => {
      fireEvent.click(submitButton());
    });

    expect(noteField().getAttribute('aria-invalid')).toBe('true');
    expect(
      screen.getByText('مقدار واردشده بیش از حد طولانی است.'),
    ).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
