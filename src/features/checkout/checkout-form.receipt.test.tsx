// Pins what the card-to-card checkout renders of its receipt — the picker,
// the button, the retry screen and where focus goes. The flow beneath (the
// upload after the create, the resend to the same order, the 409 hand-off,
// the refund line, the address book) is ./use-checkout-submission.test.ts's.
// Each property was verified by putting its bug back and watching this fail:
//   · «ثبت سفارش» stays locked until a screenshot that passes the byte check
//     is attached, and locks again when a later pick is refused;
//   · a screenshot that fails to store keeps the shopper on the checkout with
//     the refusal under the picker, focus on the button turned into
//     «ارسال دوباره رسید» for that same order, a link to the order, the
//     payment method locked and the order's own lines and totals in the
//     summary — and pressing it resends, never creates;
//   · a refused create moves focus to what it says: the top alert, with the
//     refund line for card to card, or the field to fix.
//
// Mocked at the module edge only: `next/navigation` (router recorder) and
// `@/lib/api-client`'s `postData` and `postForm` (recorders; the real
// `ApiRequestError` is kept). The cart store and the receipt byte check run
// for real. Harness as in ./checkout-form.submit.test.tsx.
import { act } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckoutForm } from './checkout-form';
import { DEFAULT_CONTENT } from '@/lib/content/defaults';
import { addToCart, clearCart } from '@/features/storefront/cart/cart';
import { ApiRequestError } from '@/lib/api-client';
import { REFUND_SENTENCE } from '@/lib/checkout/result-view';
import { API_PATHS, apiOrderReceiptsPath } from '@/lib/constant/paths';
import {
  MAX_RECEIPT_BYTES,
  RECEIPT_READ_ERROR,
  RECEIPT_SIZE_ERROR,
  RECEIPT_UPLOAD_FAILED,
} from '@/lib/orders/receipt';
import { IMAGE_TYPE_ERROR } from '@/lib/storage/image-upload';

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

const RATES = [{ provinceId: 1, name: 'تهران', fee: 40_000 }];

/** What `POST /api/checkout` answers for a card-to-card order. */
const CREATED = {
  orderId: 'order-123',
  orderNo: 10_046,
  status: 'awaiting_receipt',
  subtotal: 370_000,
  shippingFee: 40_000,
  discount: 0,
  total: 410_000,
};
const RESULT_PAGE = '/checkout/result/order-123';

/** Fills the first two steps with valid input and lands on the payment step. */
function advanceToPayment({ saveAddress = false } = {}) {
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
    target: { value: '1234567890' },
  });
  if (saveAddress) {
    fireEvent.click(screen.getByLabelText(/این آدرس را در حساب کاربری‌ام/));
  }
  fireEvent.click(screen.getByRole('button', { name: 'ادامه' }));
}

const chooseCardToCard = () =>
  fireEvent.click(screen.getByRole('radio', { name: /کارت به کارت/ }));

const submitButton = () =>
  screen.getByRole('button', {
    name: /ثبت سفارش|در حال|ارسال دوباره رسید/,
  }) as HTMLButtonElement;

const receiptInput = () =>
  document.querySelector<HTMLInputElement>(
    '[data-umami-event="checkout-receipt-file"]',
  );

/** Attaches `file` and lets its byte check settle, as the browser would. */
const attach = async (file: File) => {
  await act(async () => {
    fireEvent.change(receiptInput()!, { target: { files: [file] } });
  });
};

/**
 * Replaces how `file`'s leading bytes are read — its `slice(…).arrayBuffer()`,
 * what the byte check calls — with `read`.
 */
const readBytesWith = (file: File, read: () => Promise<ArrayBuffer>) => {
  const slice = file.slice.bind(file);
  file.slice = (...args) =>
    Object.assign(slice(...args), { arrayBuffer: read });
  return file;
};

/** A phone's screenshot: a JPEG by its bytes, named by its timestamp. */
const screenshot = () =>
  new File(
    [new Uint8Array([0xff, 0xd8, 0xff, 0xe0])],
    'IMG_20261002_0930.jpg',
    {
      type: 'image/jpeg',
    },
  );

const click = async () => {
  await act(async () => {
    fireEvent.click(submitButton());
  });
};

/** The picker's own alert, and the form's top one. */
const receiptAlert = () => document.querySelector('[id$="-receipt-error"]');
const topAlert = () => document.querySelector('[id$="-top-error"]');

/** The creates sent — `postData` also carries the address book's save. */
const creates = () =>
  postData.mock.calls.filter(([path]) => path === API_PATHS.CHECKOUT);

beforeEach(() => {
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
  push.mockReset();
  replace.mockReset();
  postData.mockReset();
  postForm.mockReset();
});

describe('the card-to-card checkout and its screenshot', () => {
  it('keeps «ثبت سفارش» locked until a screenshot that passes the byte check is attached', async () => {
    advanceToPayment();
    chooseCardToCard();
    expect(submitButton().disabled).toBe(true);

    await attach(screenshot());
    expect(submitButton().disabled).toBe(false);
    expect(screen.getByText('یک تصویر انتخاب شد')).toBeTruthy();
    expect(document.body.textContent).not.toContain('IMG_20261002');

    // A PDF renamed .jpg and declared a JPEG: refused by its bytes, inline,
    // and the button locks again.
    await attach(new File(['%PDF-1.4'], 'receipt.jpg', { type: 'image/jpeg' }));
    expect(receiptAlert()?.textContent).toBe(IMAGE_TYPE_ERROR);
    expect(submitButton().disabled).toBe(true);

    // One byte over the cap: refused as too large, still locked.
    await attach(
      new File(
        [new Uint8Array([0xff, 0xd8, 0xff]), new Uint8Array(MAX_RECEIPT_BYTES)],
        'receipt.jpg',
        { type: 'image/jpeg' },
      ),
    );
    expect(receiptAlert()?.textContent).toBe(RECEIPT_SIZE_ERROR);
    expect(submitButton().disabled).toBe(true);

    await click();
    expect(postData).not.toHaveBeenCalled();
  });

  it('locks «ثبت سفارش» while a later pick is still being read', async () => {
    advanceToPayment();
    chooseCardToCard();
    await attach(screenshot());
    expect(submitButton().disabled).toBe(false);

    // The next pick's bytes are slow to arrive: until they are checked,
    // nothing is attached — never the earlier file in its place.
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    const next = screenshot();
    const head = next.slice(0, 12);
    await attach(
      readBytesWith(next, async () => {
        await arrived;
        return head.arrayBuffer();
      }),
    );
    expect(submitButton().disabled).toBe(true);

    await act(async () => arrive());
    expect(submitButton().disabled).toBe(false);
  });

  it('refuses a file whose bytes cannot be read, and keeps «ثبت سفارش» locked', async () => {
    advanceToPayment();
    chooseCardToCard();
    await attach(screenshot());

    await attach(
      readBytesWith(screenshot(), () =>
        Promise.reject(new DOMException('gone', 'NotReadableError')),
      ),
    );

    expect(receiptAlert()?.textContent).toBe(RECEIPT_READ_ERROR);
    expect(submitButton().disabled).toBe(true);
  });

  it('asks a Zarinpal checkout for no screenshot', () => {
    advanceToPayment(); // Zarinpal is the default method

    expect(receiptInput()).toBeNull();
    expect(submitButton().disabled).toBe(false);
  });

  it('turns into the retry for the same order when the screenshot fails to store', async () => {
    postData.mockResolvedValue(CREATED);
    postForm.mockRejectedValue(new TypeError('Failed to fetch'));
    advanceToPayment();
    chooseCardToCard();
    await attach(screenshot());

    await click();

    expect(push).not.toHaveBeenCalled();
    expect(receiptAlert()?.textContent).toBe(RECEIPT_UPLOAD_FAILED);
    expect(submitButton().textContent).toBe('ارسال دوباره رسید');
    // Focus is back on the button that resends, not lost to <body> when it
    // was disabled for the upload.
    expect(document.activeElement).toBe(submitButton());
    // The order is placed at its discount: no code to try against it now.
    expect(
      document.querySelector('[data-umami-event="checkout-discount-code"]'),
    ).toBeNull();
    expect(
      screen.getByRole('link', { name: 'مشاهده سفارش' }).getAttribute('href'),
    ).toBe(RESULT_PAGE);
    // The order exists: its method cannot change under it.
    expect(
      (
        screen.getByRole('radio', {
          name: /کارت به کارت/,
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    // The emptied cart never sent the form to the shop, and the summary
    // still shows what was ordered, at the server's total.
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByText('اسباب‌بازی گربه')).toBeTruthy();
    expect(document.body.textContent).toContain('۴۱۰٬۰۰۰');

    // The retry resends the screenshot to the same order: no second create.
    await click();
    expect(creates()).toHaveLength(1);
    expect(postForm).toHaveBeenCalledTimes(2);
    expect(postForm.mock.calls[1][0]).toBe(apiOrderReceiptsPath('order-123'));
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('keeps the retry locked until a screenshot is attached again', async () => {
    postData.mockResolvedValue(CREATED);
    postForm.mockRejectedValue(new TypeError('Failed to fetch'));
    advanceToPayment();
    chooseCardToCard();
    await attach(screenshot());
    await click();

    // A refused pick drops the file: nothing to resend.
    await attach(
      new File(['%PDF'], 'receipt.pdf', { type: 'application/pdf' }),
    );
    expect(submitButton().disabled).toBe(true);
    await attach(screenshot());
    expect(submitButton().disabled).toBe(false);
  });

  it.each([
    [
      'a phone typed too long',
      400,
      'address.recipientPhone: شماره تماس گیرنده معتبر نیست.',
      'شماره تماس گیرنده',
    ],
    [
      'a province since switched off',
      422,
      'address.provinceId: استان انتخاب‌شده معتبر نیست.',
      'استان',
    ],
    [
      'a discount code refused',
      422,
      'discountCode: کد تخفیف واردشده معتبر نیست.',
      'کد تخفیف',
    ],
  ])(
    'claims no refund for %s, and focuses the field to fix',
    async (_, status, error, label) => {
      // The shopper fixes a typo here; nothing about it needs money back.
      postData.mockRejectedValue(
        new ApiRequestError(status, 'ورودی نامعتبر', [error]),
      );
      advanceToPayment();
      chooseCardToCard();
      await attach(screenshot());

      await click();

      expect(topAlert()).toBeNull();
      expect(document.body.textContent).not.toContain(REFUND_SENTENCE);
      expect(document.activeElement).toBe(screen.getByLabelText(label));
    },
  );

  it.each([
    ['card-to-card', chooseCardToCard, true],
    ['Zarinpal', () => {}, false],
  ])(
    'moves focus to the alert a sold-out %s create shows',
    async (_, choose, refund) => {
      // The alert tops the form, far above the button the shopper pressed:
      // focus takes them, and a screen reader, to it. A sold-out line blocks
      // the order, so a card-to-card shopper also reads how to get a transfer
      // back.
      postData.mockRejectedValue(
        new ApiRequestError(422, 'ورودی نامعتبر', [
          'items.0: موجودی «اسباب‌بازی گربه» کافی نیست.',
        ]),
      );
      advanceToPayment();
      choose();
      if (receiptInput()) await attach(screenshot());

      await click();

      expect(topAlert()?.textContent).toContain('کافی نیست');
      expect(topAlert()?.textContent?.includes(REFUND_SENTENCE)).toBe(refund);
      expect(document.activeElement).toBe(topAlert());
    },
  );
});
