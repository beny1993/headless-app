// Pins the checkout's order submission — the money-critical flow between a
// create and the order's own page — on the hook itself, with the body handed
// in as the form would build it. Each property was verified by putting its bug
// back in `use-checkout-submission.ts` and watching this fail:
//   · a double-submit sends ONE create, and `prepare` (the form's field
//     check) is asked only past that guard;
//   · a refused create releases the guard, says why — the refund line only
//     beside a card-to-card refusal that blocks the order, «may exist» for an
//     unanswered one — and hands its fields to the form; the retry carries the
//     SAME Idempotency-Key;
//   · the key travels with its body: resent after a reload when the answer
//     was lost, fresh for another body, consumed by a created order, not
//     resent after half an hour, kept in memory when storage throws, and
//     never kept as the body itself;
//   · a 2xx clears the cart before anything else and ends on the order's
//     page: the screenshot uploaded first for card to card, the gateway for
//     Zarinpal — decided by the answer's status, not the method sent;
//   · once the create has answered 2xx nothing sends a second create: a
//     screenshot that fails to store parks the flow at `receipt-failed` with
//     the order kept, the resend goes to that same order, a stored one
//     replaces the retry in history, and a 409 leaves for the order's page;
//   · the address book is written only when asked, after the screenshot, and
//     its failure still navigates;
//   · a resumed order starts on its retry, with the create locked.
//
// Mocked at the module edge only: `next/navigation` (router recorders) and
// `@/lib/api-client`'s `postData` and `postForm` (the real `ApiRequestError`
// is kept, since the flow branches on `instanceof`). `checkout-key.ts`, the
// cart store and `sessionStorage` (happy-dom's) run for real; the body's
// SHA-256 is the real one, computed in step by `src/test-setup.ts`'s stand-in
// for `crypto.subtle.digest`. What the form renders of all this —
// the alerts, focus, the locked controls, the retry's summary — is the
// `checkout-form.*.test.tsx` suites'.
import { act } from 'react';
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useCheckoutSubmission,
  type CheckoutRequest,
  type ResumableOrder,
} from './use-checkout-submission';
import { CHECKOUT_KEY_STORAGE } from './checkout-key';
import { addToCart, clearCart, getCart } from '@/features/storefront/cart/cart';
import { ApiRequestError } from '@/lib/api-client';
import type { CheckoutInput } from '@/lib/checkout/checkout-input';
import { REFUND_SENTENCE } from '@/lib/checkout/result-view';
import {
  API_PATHS,
  apiOrderReceiptsPath,
  checkoutResultPath,
} from '@/lib/constant/paths';
import { RECEIPT_UPLOAD_FAILED, receiptSchema } from '@/lib/orders/receipt';
import { IMAGE_FIELD_NAME } from '@/lib/storage/image-upload';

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
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  postData,
  postForm,
}));

const ADDRESS: CheckoutInput['address'] = {
  recipientName: 'سارا محمدی',
  recipientPhone: '09120000000',
  provinceId: 1,
  city: 'تهران',
  postalCode: '1234567890',
  addressLine: 'خیابان آزمایشی، کوچه دوم، پلاک ۱۲',
};

/** A checkout body, as the form builds it: card to card unless overridden. */
const body = (overrides: Partial<CheckoutInput> = {}): CheckoutInput => ({
  items: [{ productId: 'p1', qty: 2 }],
  address: ADDRESS,
  paymentMethod: 'cod',
  deliveryMethod: 'post',
  ...overrides,
});
const ZARINPAL = body({ paymentMethod: 'zarinpal' });

const LINES = [
  { id: 'p1', title: 'اسباب‌بازی گربه', qty: 2, lineTotal: 370_000 },
];

const request = (
  sent: CheckoutInput = body(),
  saveAddress = false,
): CheckoutRequest => ({ body: sent, lines: LINES, saveAddress });

/** What `POST /api/checkout` answers for a card-to-card order. */
const CREATED = {
  orderId: 'order-123',
  orderNo: 10_046,
  status: 'awaiting_receipt',
  deliveryMethod: 'post',
  subtotal: 370_000,
  shippingFee: 40_000,
  discount: 0,
  total: 410_000,
};
const RESULT_PAGE = checkoutResultPath('order-123');
const STORED = {
  id: '22222222-2222-2222-2222-222222222222',
  createdAt: '2026-10-02T09:30:00.000Z',
};

const SOLD_OUT = 'items.0: موجودی «اسباب‌بازی گربه» کافی نیست.';
const CAPPED =
  'paymentMethod: تعداد سفارش‌های شما در یک ساعت گذشته بیش از حد مجاز است.';

/** A phone's screenshot: a JPEG by its bytes, named by its timestamp. */
const screenshot = () =>
  new File(
    [new Uint8Array([0xff, 0xd8, 0xff, 0xe0])],
    'IMG_20261002_0930.jpg',
    { type: 'image/jpeg' },
  );

/** The checkout page, opened afresh — as after a reload. */
function mount(resumed: ResumableOrder | null = null) {
  const onRefused = vi.fn<(fields: Record<string, string>) => void>();
  const hook = renderHook(() => useCheckoutSubmission({ resumed, onRefused }));
  return { ...hook, onRefused };
}
type Mounted = ReturnType<typeof mount>;

/** A screenshot that passed the picker's byte check. */
const attach = ({ result }: Mounted, file: File | null = screenshot()) =>
  act(() => result.current.pickReceipt({ file, error: null }));

/** «ثبت سفارش», with the form's fields valid and sending `sent`. */
const submit = async ({ result }: Mounted, sent = request()) => {
  await act(async () => {
    await result.current.submit(() => sent);
  });
};

/** «ثبت سفارش», not waiting for an answer that may never come. */
const press = async ({ result }: Mounted, sent = request()) => {
  await act(async () => {
    void result.current.submit(() => sent);
  });
};

/** «ارسال دوباره رسید». */
const resend = async ({ result }: Mounted) => {
  await act(async () => {
    await result.current.resendReceipt();
  });
};

/** A card-to-card checkout, its screenshot attached, sent. */
const placeCardToCard = async (mounted: Mounted, sent = request()) => {
  attach(mounted);
  await submit(mounted, sent);
};

/** The creates sent — `postData` also carries the address book and gateway. */
const creates = () =>
  postData.mock.calls.filter(([path]) => path === API_PATHS.CHECKOUT);

/** The Idempotency-Key each create carried, in order. */
const keysSent = () =>
  creates().map(
    ([, , headers]) => (headers as Record<string, string>)['Idempotency-Key'],
  );

/** The create's answer never arrives: the order may well exist. */
const answerLost = () =>
  postData.mockRejectedValueOnce(new TypeError('Failed to fetch'));

/** What `sessionStorage` holds for the checkout keys, as stored. */
const stored = () => window.sessionStorage.getItem(CHECKOUT_KEY_STORAGE);

/**
 * Runs `run` in a browser whose storage throws on the very access, as one
 * with storage switched off does, and counts the accesses.
 */
async function withoutStorage(run: () => Promise<void>) {
  const own = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
  let accessed = 0;
  Object.defineProperty(window, 'sessionStorage', {
    configurable: true,
    get() {
      accessed += 1;
      throw new DOMException('The operation is insecure.', 'SecurityError');
    },
  });
  try {
    await run();
  } finally {
    if (own) Object.defineProperty(window, 'sessionStorage', own);
    else delete (window as { sessionStorage?: Storage }).sessionStorage;
  }
  expect(accessed).toBeGreaterThan(0);
}

beforeEach(() => {
  postForm.mockResolvedValue(STORED);
  clearCart();
  addToCart(
    {
      productId: 'p1',
      slug: 'cat-toy',
      title: 'اسباب‌بازی گربه',
      sku: 'SKU-1',
      unitPrice: 185_000,
    },
    2,
  );
});

afterEach(() => {
  cleanup();
  clearCart();
  window.sessionStorage.clear();
  vi.useRealTimers();
  push.mockReset();
  replace.mockReset();
  postData.mockReset();
  postForm.mockReset();
});

describe('the checkout submission', () => {
  it('sends exactly one create when «ثبت سفارش» is pressed twice', async () => {
    // A create that never settles, so the first press is still in flight.
    postData.mockReturnValue(new Promise(() => undefined));
    const checkout = mount();
    const prepare = vi.fn(() => request(ZARINPAL));

    await act(async () => {
      void checkout.result.current.submit(prepare);
      void checkout.result.current.submit(prepare);
    });

    expect(postData).toHaveBeenCalledTimes(1);
    // The second press never reached the form's field check either.
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(checkout.result.current.status).toBe('submitting');
  });

  it('sends nothing, and stays open, when the fields do not pass', async () => {
    const checkout = mount();

    await act(async () => {
      await checkout.result.current.submit(() => null);
    });
    expect(postData).not.toHaveBeenCalled();
    expect(checkout.result.current.status).toBe('idle');

    // Fixed, the next press sends.
    postData.mockReturnValue(new Promise(() => undefined));
    await press(checkout, request(ZARINPAL));
    expect(creates()).toHaveLength(1);
  });

  it('re-opens on a refusal, says why, keeps the cart, and resends the same key', async () => {
    postData.mockRejectedValue(
      new ApiRequestError(422, 'ورودی نامعتبر', [SOLD_OUT]),
    );
    const checkout = mount();

    await submit(checkout, request(ZARINPAL));

    expect(checkout.result.current.status).toBe('idle');
    expect(checkout.result.current.topError).toContain(
      'موجودی «اسباب‌بازی گربه» کافی نیست.',
    );
    expect(checkout.result.current.orderMayExist).toBe(false);
    expect(checkout.onRefused).toHaveBeenCalledWith({
      'items.0': 'موجودی «اسباب‌بازی گربه» کافی نیست.',
    });
    expect(getCart()).toHaveLength(1);

    await submit(checkout, request(ZARINPAL));
    const [first, second] = keysSent();
    expect(first).toBeTruthy();
    expect(second).toBe(first);
  });

  it('puts a paymentMethod refusal in the top alert — those radios have no error slot', async () => {
    // Where createOrder's two per-user caps land.
    postData.mockRejectedValue(
      new ApiRequestError(422, 'ورودی نامعتبر', [CAPPED]),
    );
    const checkout = mount();

    await submit(checkout, request(ZARINPAL));

    expect(checkout.result.current.topError).toContain(
      'یک ساعت گذشته بیش از حد مجاز است',
    );
    expect(checkout.result.current.status).toBe('idle');
  });

  it('hands a refused field to the form, with nothing in the top alert', async () => {
    postData.mockRejectedValue(
      new ApiRequestError(400, 'ورودی نامعتبر است', [
        'address.city: مقدار واردشده بیش از حد طولانی است.',
      ]),
    );
    const checkout = mount();

    await placeCardToCard(checkout);

    expect(checkout.onRefused).toHaveBeenCalledWith({
      'address.city': 'مقدار واردشده بیش از حد طولانی است.',
    });
    expect(checkout.result.current.topError).toBeUndefined();
    expect(checkout.result.current.orderMayExist).toBe(false);
  });

  it.each([
    ['card to card', body(), true],
    ['Zarinpal', ZARINPAL, false],
  ])(
    'adds the refund line to a refusal that blocks a %s order only for card to card',
    async (_, sent, refund) => {
      postData.mockRejectedValue(
        new ApiRequestError(422, 'ورودی نامعتبر', [CAPPED]),
      );
      const checkout = mount();

      await placeCardToCard(checkout, request(sent));

      expect(checkout.result.current.topError).toContain('بیش از حد مجاز است');
      expect(checkout.result.current.topError?.includes(REFUND_SENTENCE)).toBe(
        refund,
      );
      expect(postForm).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['phone typed too long', 400, 'address.recipientPhone: معتبر نیست.'],
    ['province since switched off', 422, 'address.provinceId: معتبر نیست.'],
    ['discount code refused', 422, 'discountCode: معتبر نیست.'],
  ])(
    'claims no refund for a %s — the shopper fixes it on its field',
    async (_, status, error) => {
      postData.mockRejectedValue(
        new ApiRequestError(status, 'ورودی نامعتبر', [error]),
      );
      const checkout = mount();

      await placeCardToCard(checkout);

      expect(checkout.result.current.topError).toBeUndefined();
      expect(checkout.onRefused).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['card to card', body(), () => new ApiRequestError(500, 'Internal')],
    ['card to card', body(), () => new TypeError('Failed to fetch')],
    ['Zarinpal', ZARINPAL, () => new TypeError('Failed to fetch')],
  ])(
    'says a %s order may exist after no answer — never the refund line',
    async (_, sent, failure) => {
      postData.mockRejectedValue(failure());
      const checkout = mount();

      await placeCardToCard(checkout, request(sent));

      expect(checkout.result.current.orderMayExist).toBe(true);
      // A 5xx message is a developer's: the alert says «may exist» instead.
      expect(checkout.result.current.topError).toBeUndefined();
      expect(checkout.result.current.status).toBe('idle');
      expect(getCart()).toHaveLength(1);
    },
  );

  it('clears «may exist» and the top alert when it sends again', async () => {
    answerLost();
    const checkout = mount();
    await submit(checkout, request(ZARINPAL));
    expect(checkout.result.current.orderMayExist).toBe(true);

    postData.mockReturnValue(new Promise(() => undefined));
    await press(checkout, request(ZARINPAL));

    expect(checkout.result.current.orderMayExist).toBe(false);
    expect(checkout.result.current.topError).toBeUndefined();
  });

  it('clears the cart and opens the result page on a card-to-card order', async () => {
    postData.mockResolvedValue(CREATED);
    const checkout = mount();

    await placeCardToCard(checkout);

    expect(getCart()).toHaveLength(0);
    expect(push).toHaveBeenCalledWith(RESULT_PAGE);
    expect(postData).toHaveBeenCalledTimes(1); // no gateway, no address book
    expect(checkout.result.current.status).toBe('redirecting');
  });

  it('goes to the gateway on a Zarinpal order', async () => {
    const assign = vi
      .spyOn(window.location, 'assign')
      .mockImplementation(() => undefined);
    postData
      .mockResolvedValueOnce({ ...CREATED, status: 'pending_payment' })
      .mockResolvedValueOnce({
        redirectUrl: 'https://gateway.example/pay/abc',
      });
    const checkout = mount();

    await submit(checkout, request(ZARINPAL));

    expect(getCart()).toHaveLength(0);
    expect(postData.mock.calls[1][0]).toBe(API_PATHS.PAYMENT_REQUEST);
    expect(postData.mock.calls[1][1]).toEqual({ orderId: 'order-123' });
    expect(assign).toHaveBeenCalledWith('https://gateway.example/pay/abc');
    expect(push).not.toHaveBeenCalled();
    assign.mockRestore();
  });

  it('lands on the result page when the gateway cannot be started', async () => {
    postData
      .mockResolvedValueOnce({ ...CREATED, status: 'pending_payment' })
      .mockRejectedValueOnce(new ApiRequestError(500, 'خطای درگاه'));
    const checkout = mount();

    await submit(checkout, request(ZARINPAL));

    expect(getCart()).toHaveLength(0);
    expect(postData.mock.calls[1][0]).toBe(API_PATHS.PAYMENT_REQUEST);
    expect(push).toHaveBeenCalledWith(RESULT_PAGE);
  });

  it.each([
    ['card to card, answered with a Zarinpal order', body(), 'pending_payment'],
    [
      'card to card, answered with an order already accepted',
      body(),
      'processing',
    ],
    [
      'Zarinpal, answered with a card-to-card order',
      ZARINPAL,
      'awaiting_receipt',
    ],
  ])(
    'goes straight to the order’s page for %s — no upload, no gateway',
    async (_, sent, status) => {
      // A resent key hands back the order it first made, as it now is: the
      // answer's status decides what follows, not the method sent.
      postData.mockImplementation((path: string) =>
        path === API_PATHS.CHECKOUT
          ? Promise.resolve({ ...CREATED, status })
          : Promise.reject(new Error(`unexpected ${path}`)),
      );
      const checkout = mount();

      await placeCardToCard(checkout, request(sent));

      expect(postForm).not.toHaveBeenCalled();
      expect(postData.mock.calls.map(([path]) => path)).toEqual([
        API_PATHS.CHECKOUT,
      ]);
      expect(push).toHaveBeenCalledWith(RESULT_PAGE);
    },
  );

  it('saves the address only when asked, with the address the order took', async () => {
    postData.mockResolvedValue(CREATED);
    const checkout = mount();

    await placeCardToCard(checkout, request(body(), true));

    const save = postData.mock.calls.find(
      ([path]) => path === API_PATHS.ME_ADDRESSES,
    );
    expect(save?.[1]).toEqual(ADDRESS);
    expect(push).toHaveBeenCalledWith(RESULT_PAGE);
  });

  it('never lets a failed address save block the redirect', async () => {
    postData
      .mockResolvedValueOnce({ ...CREATED, status: 'pending_payment' })
      .mockRejectedValueOnce(
        new ApiRequestError(422, 'به سقف تعداد آدرس‌ها رسیده‌ای.'),
      )
      .mockRejectedValueOnce(new ApiRequestError(500, 'خطای درگاه'));
    const checkout = mount();

    await submit(checkout, request(ZARINPAL, true));

    expect(postData.mock.calls.map(([path]) => path)).toEqual([
      API_PATHS.CHECKOUT,
      API_PATHS.ME_ADDRESSES,
      API_PATHS.PAYMENT_REQUEST,
    ]);
    expect(push).toHaveBeenCalledWith(RESULT_PAGE);
  });
});

describe('the card-to-card screenshot', () => {
  it('places the order, stores its screenshot, then opens its result page — in one press', async () => {
    postData.mockResolvedValue(CREATED);
    let cartDuringUpload: number | undefined;
    let store = () => {};
    postForm.mockImplementation(() => {
      cartDuringUpload = getCart().length;
      return new Promise((resolve) => (store = () => resolve(STORED)));
    });
    const checkout = mount();
    const file = screenshot();
    attach(checkout, file);

    await press(checkout);

    // The order exists and its screenshot is on its way: the cart is already
    // gone, and nothing has navigated yet.
    expect(cartDuringUpload).toBe(0);
    expect(checkout.result.current.status).toBe('uploading');
    expect(push).not.toHaveBeenCalled();

    const [path, form, schema] = postForm.mock.calls[0] as [
      string,
      FormData,
      unknown,
    ];
    expect(path).toBe(apiOrderReceiptsPath('order-123'));
    // The picked bytes, named «receipt»: the shopper's own file name is
    // never sent.
    const sent = form.get(IMAGE_FIELD_NAME) as File;
    expect(sent.name).toBe('receipt');
    expect(sent.type).toBe(file.type);
    expect(new Uint8Array(await sent.arrayBuffer())).toEqual(
      new Uint8Array(await file.arrayBuffer()),
    );
    expect(schema).toBe(receiptSchema);

    await act(async () => store());

    expect(push).toHaveBeenCalledWith(RESULT_PAGE);
    expect(postData.mock.invocationCallOrder[0]).toBeLessThan(
      postForm.mock.invocationCallOrder[0],
    );
    expect(postForm.mock.invocationCallOrder[0]).toBeLessThan(
      push.mock.invocationCallOrder[0],
    );
  });

  const TOO_LARGE = 'حجم تصویر بیش از حد مجاز است.';

  it.each([
    // A refusal the server explained: its own sentence.
    [
      'the server refuses it',
      () => new ApiRequestError(413, TOO_LARGE),
      TOO_LARGE,
    ],
    // A 5xx's message is a developer's, never a shopper's.
    [
      'the server fails',
      () => new ApiRequestError(503, 'Service Unavailable'),
      RECEIPT_UPLOAD_FAILED,
    ],
    [
      'the connection drops',
      () => new TypeError('Failed to fetch'),
      RECEIPT_UPLOAD_FAILED,
    ],
  ])(
    'keeps the order to resend to when %s — never a second order',
    async (_, failure, said) => {
      postData.mockResolvedValue(CREATED);
      postForm.mockRejectedValue(failure());
      const checkout = mount();

      await placeCardToCard(
        checkout,
        request(body({ customerNote: 'رنگ آبی' }), true),
      );

      expect(push).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
      expect(checkout.result.current.status).toBe('receipt-failed');
      expect(checkout.result.current.receiptError).toBe(said);
      // The order as the server answered it, for the retry's summary.
      expect(checkout.result.current.placed).toEqual({
        orderId: 'order-123',
        deliveryMethod: 'post',
        customerNote: 'رنگ آبی',
        addressToSave: ADDRESS,
        lines: LINES,
        subtotal: 370_000,
        discount: 0,
        shippingFee: 40_000,
        total: 410_000,
      });
      // Not saved yet: only once the screenshot is.
      expect(
        postData.mock.calls.some(([path]) => path === API_PATHS.ME_ADDRESSES),
      ).toBe(false);

      // «ثبت سفارش» cannot run again for this order…
      const prepare = vi.fn(() => request());
      await act(async () => {
        await checkout.result.current.submit(prepare);
      });
      expect(prepare).not.toHaveBeenCalled();

      // …and the retry resends the screenshot to the same order.
      await resend(checkout);
      expect(creates()).toHaveLength(1);
      expect(postForm).toHaveBeenCalledTimes(2);
      expect(postForm.mock.calls[1][0]).toBe(apiOrderReceiptsPath('order-123'));
      expect(push).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
    },
  );

  it('opens the order once a resent screenshot is stored, in place of the retry', async () => {
    postData.mockResolvedValue(CREATED);
    postForm
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(STORED);
    const checkout = mount();
    await placeCardToCard(checkout, request(body(), true));

    await resend(checkout);

    expect(creates()).toHaveLength(1);
    // Replaced, not pushed: Back never returns to a retry for an order its
    // screenshot has accepted.
    expect(replace).toHaveBeenCalledWith(RESULT_PAGE);
    expect(push).not.toHaveBeenCalled();
    // The address book, written once the screenshot stored, before leaving.
    const save = postData.mock.calls.findIndex(
      ([path]) => path === API_PATHS.ME_ADDRESSES,
    );
    expect(postForm.mock.invocationCallOrder[1]).toBeLessThan(
      postData.mock.invocationCallOrder[save],
    );
    expect(postData.mock.invocationCallOrder[save]).toBeLessThan(
      replace.mock.invocationCallOrder[0],
    );
  });

  it('sends one resend when «ارسال دوباره رسید» is pressed twice', async () => {
    postData.mockResolvedValue(CREATED);
    postForm.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const checkout = mount();
    await placeCardToCard(checkout);
    postForm.mockReturnValue(new Promise(() => undefined));

    await act(async () => {
      void checkout.result.current.resendReceipt();
      void checkout.result.current.resendReceipt();
    });

    expect(postForm).toHaveBeenCalledTimes(2); // the first upload, one resend
  });

  it('resends nothing once a refused pick dropped the file', async () => {
    postData.mockResolvedValue(CREATED);
    postForm.mockRejectedValue(new TypeError('Failed to fetch'));
    const checkout = mount();
    await placeCardToCard(checkout);

    act(() =>
      checkout.result.current.pickReceipt({ file: null, error: 'refused' }),
    );
    await resend(checkout);

    expect(checkout.result.current.receiptError).toBe('refused');
    expect(postForm).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the first upload', false],
    ['the resend', true],
  ])(
    'leaves for the order’s page when %s is refused with 409',
    async (_, retried) => {
      // Cancelled while the retry waited (its wait ran out, or the shopper
      // cancelled it in another tab): its page says so, and why.
      const notAccepting = new ApiRequestError(
        409,
        'این سفارش رسید نمی‌پذیرد.',
      );
      postData.mockResolvedValue(CREATED);
      if (retried) postForm.mockRejectedValueOnce(new TypeError('offline'));
      postForm.mockRejectedValueOnce(notAccepting);
      const checkout = mount();
      await placeCardToCard(checkout);

      if (retried) await resend(checkout);

      expect(replace).toHaveBeenCalledWith(RESULT_PAGE);
      expect(push).not.toHaveBeenCalled();
      expect(creates()).toHaveLength(1);
      expect(checkout.result.current.status).toBe('redirecting');
    },
  );

  it('saves the address only after the screenshot, and still navigates when that save fails', async () => {
    postData.mockImplementation((path: string) =>
      path === API_PATHS.CHECKOUT
        ? Promise.resolve(CREATED)
        : Promise.reject(
            new ApiRequestError(422, 'به سقف تعداد آدرس‌ها رسیده‌ای.'),
          ),
    );
    const checkout = mount();

    await placeCardToCard(checkout, request(body(), true));

    const save = postData.mock.calls.findIndex(
      ([path]) => path === API_PATHS.ME_ADDRESSES,
    );
    expect(save).toBeGreaterThan(-1);
    expect(postForm.mock.invocationCallOrder[0]).toBeLessThan(
      postData.mock.invocationCallOrder[save],
    );
    expect(push).toHaveBeenCalledWith(RESULT_PAGE);
  });
});

describe('a resumed order', () => {
  const WAITING: ResumableOrder = {
    orderId: '77777777-7777-4777-8777-777777777777',
    deliveryMethod: 'post',
    customerNote: null,
    lines: [
      { id: 'line-1', title: 'غذای خشک گربه', qty: 1, lineTotal: 185_000 },
    ],
    subtotal: 185_000,
    discount: 0,
    shippingFee: 40_000,
    total: 225_000,
  };

  it('opens on its retry and resends to it — no create, no address book', async () => {
    const checkout = mount(WAITING);

    expect(checkout.result.current.status).toBe('receipt-failed');
    expect(checkout.result.current.placed).toBe(WAITING);

    // The order exists: «ثبت سفارش» has nothing to create.
    const prepare = vi.fn(() => request());
    await act(async () => {
      await checkout.result.current.submit(prepare);
    });
    expect(prepare).not.toHaveBeenCalled();

    attach(checkout);
    await resend(checkout);

    expect(postForm.mock.calls[0][0]).toBe(
      apiOrderReceiptsPath(WAITING.orderId),
    );
    expect(postData).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith(checkoutResultPath(WAITING.orderId));
  });
});

describe('the checkout Idempotency-Key', () => {
  it('is resent after a reload when the answer to the same checkout was lost', async () => {
    answerLost();
    await placeCardToCard(mount());

    cleanup(); // the shopper reloads
    postData.mockResolvedValueOnce(CREATED);
    await placeCardToCard(mount());

    const [lost, resent] = keysSent();
    expect(lost).toBeTruthy();
    expect(resent).toBe(lost);
  });

  it('is minted afresh for a different cart', async () => {
    answerLost();
    await placeCardToCard(mount());

    cleanup();
    answerLost();
    await placeCardToCard(
      mount(),
      request(body({ items: [{ productId: 'p1', qty: 3 }] })),
    );

    const [first, second] = keysSent();
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
  });

  it('is never resent once its order was created — the same cart again is a new order', async () => {
    postData.mockResolvedValueOnce(CREATED);
    await placeCardToCard(mount());
    expect(push).toHaveBeenCalledWith(RESULT_PAGE);

    cleanup();
    answerLost();
    await placeCardToCard(mount());

    const [created, next] = keysSent();
    expect(next).toBeTruthy();
    expect(next).not.toBe(created);
  });

  it('is not resent once half an hour has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-02T09:00:00.000Z'));
    answerLost();
    await placeCardToCard(mount());

    cleanup();
    vi.setSystemTime(new Date('2026-10-02T09:30:00.000Z'));
    answerLost();
    await placeCardToCard(mount());

    const [stale, fresh] = keysSent();
    expect(fresh).toBeTruthy();
    expect(fresh).not.toBe(stale);
  });

  it('stays in memory for a retry when storage throws, as it did before', async () => {
    await withoutStorage(async () => {
      postData.mockRejectedValueOnce(
        new ApiRequestError(422, 'ورودی نامعتبر', [SOLD_OUT]),
      );
      const checkout = mount();
      await placeCardToCard(checkout);
      // The refusal re-opened the form; the shopper retries.
      postData.mockResolvedValueOnce(CREATED);
      await submit(checkout);
    });

    const [refused, retried] = keysSent();
    expect(refused).toBeTruthy();
    expect(retried).toBe(refused);
    expect(push).toHaveBeenCalledWith(RESULT_PAGE);
  });

  it.each([
    ['with storage', (run: () => Promise<void>) => run()],
    ['with storage switched off', withoutStorage],
  ])(
    'resends the first key when the shopper goes back to the first cart — %s',
    async (_, browser) => {
      const cartA = request();
      const cartB = request(
        body({
          items: [
            { productId: 'p1', qty: 2 },
            { productId: 'p2', qty: 1 },
          ],
        }),
      );
      await browser(async () => {
        const checkout = mount();
        answerLost();
        await placeCardToCard(checkout, cartA);
        answerLost();
        await submit(checkout, cartB);
        answerLost();
        await submit(checkout, cartA);
      });

      const [a, b, aAgain] = keysSent();
      expect(b).not.toBe(a);
      expect(aAgain).toBe(a);
    },
  );

  it('keeps no name, phone or address in storage — the body’s digest only', async () => {
    answerLost();
    await placeCardToCard(mount());

    const raw = stored() ?? '';
    for (const value of [
      'سارا',
      '09120000000',
      '1234567890',
      'خیابان',
      'تهران',
      'p1',
    ]) {
      expect(raw).not.toContain(value);
    }
    expect(JSON.parse(raw)).toEqual([
      {
        digest: expect.stringMatching(/^[0-9a-f]{64}$/),
        key: keysSent()[0],
        at: expect.any(Number),
      },
    ]);
  });

  it('prunes a key gone stale, and removes the list once it is empty', async () => {
    const stale = {
      digest: 'e'.repeat(64),
      key: '33333333-3333-4333-8333-333333333333',
      at: Date.now() - 31 * 60 * 1000,
    };
    window.sessionStorage.setItem(
      CHECKOUT_KEY_STORAGE,
      JSON.stringify([stale]),
    );

    answerLost();
    const checkout = mount();
    await placeCardToCard(checkout);
    expect(stored()).not.toContain(stale.digest);

    // The resend creates the order: its key is forgotten, and nothing is left.
    postData.mockResolvedValueOnce(CREATED);
    await submit(checkout);
    expect(stored()).toBeNull();
  });

  it('counts the half hour from the last time a key was sent', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-02T09:00:00.000Z'));
    answerLost();
    const checkout = mount();
    await placeCardToCard(checkout);

    vi.setSystemTime(new Date('2026-10-02T09:20:00.000Z'));
    answerLost();
    await submit(checkout);

    // Forty-five minutes after it was minted, twenty-five after it was last sent.
    vi.setSystemTime(new Date('2026-10-02T09:45:00.000Z'));
    answerLost();
    await submit(checkout);

    const [first, second, third] = keysSent();
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it('reuses its memory copy when storage holds only another body’s key', async () => {
    answerLost();
    const checkout = mount();
    await placeCardToCard(checkout);
    // Storage now speaks for another checkout only — this one is in memory.
    window.sessionStorage.setItem(
      CHECKOUT_KEY_STORAGE,
      JSON.stringify([
        {
          digest: 'b'.repeat(64),
          key: '44444444-4444-4444-8444-444444444444',
          at: Date.now(),
        },
      ]),
    );

    answerLost();
    await submit(checkout);

    const [first, resent] = keysSent();
    expect(resent).toBe(first);
  });
});
