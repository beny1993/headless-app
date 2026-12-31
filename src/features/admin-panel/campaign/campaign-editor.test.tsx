// Pins the campaign editor's wiring: what one save sends (the whole campaign,
// the rows in their order, Persian-digit prices as integers), the sale-above-
// regular refusal said before any request, a server refusal landing on its
// row, and the warnings that say the saved prices are live outside the
// window. Mocked at the module edge: the api-client's senders, `sonner` and
// the router; `ApiRequestError` stays real.
import { act } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-client';
import { API_PATHS } from '@/lib/constant/paths';
import {
  CampaignEditor,
  type CampaignEditorValues,
  type CampaignProductOption,
} from './campaign-editor';

const { putData, postData, toast, refresh } = vi.hoisted(() => ({
  putData: vi.fn(),
  postData: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn() },
  refresh: vi.fn(),
}));
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()),
  putData,
  postData,
}));
vi.mock('sonner', () => ({ toast }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

const OPTIONS: CampaignProductOption[] = [
  { id: B, title: 'غذای خشک سگ', sku: 'DOG-1', price: 340_000, stock: 5 },
];

const initial = (
  over: Partial<CampaignEditorValues> = {},
): CampaignEditorValues => ({
  isEnabled: true,
  title: 'بلک فرایدی اسموکی',
  subtitle: 'تخفیف ویژه',
  ctaLabel: 'دیدن تخفیف‌ها',
  badgeLabel: 'بلک فرایدی',
  showCountdown: true,
  startsAt: '2026-11-27T00:00',
  endsAt: '2026-12-04T00:00',
  items: [
    {
      productId: A,
      title: 'غذای خشک گربه',
      regularPrice: 285_000,
      salePrice: '199000',
      isActive: true,
      stock: 3,
      saved: true,
    },
  ],
  ...over,
});

const renderEditor = (values = initial(), now = '2026-11-28T10:00:00.000Z') =>
  render(
    <CampaignEditor initial={values} hasCampaign options={OPTIONS} now={now} />,
  );

const save = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /ذخیره و اعمال/ }));
  });
};

const addProduct = () => {
  fireEvent.change(screen.getByLabelText('افزودن محصول'), {
    target: { value: 'سگ' },
  });
  fireEvent.click(screen.getByRole('button', { name: /غذای خشک سگ/ }));
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('CampaignEditor', () => {
  it('saves the whole campaign with every row, in order, prices as integers', async () => {
    putData.mockResolvedValue({});
    renderEditor();
    addProduct();
    fireEvent.change(
      screen.getByLabelText('قیمت حراج (تومان)', {
        selector: `[id$="price-${B}"]`,
      }),
      { target: { value: '۲۸۹٬۰۰۰' } },
    );

    await save();

    expect(putData).toHaveBeenCalledExactlyOnceWith(API_PATHS.ADMIN_CAMPAIGN, {
      isEnabled: true,
      title: 'بلک فرایدی اسموکی',
      subtitle: 'تخفیف ویژه',
      ctaLabel: 'دیدن تخفیف‌ها',
      badgeLabel: 'بلک فرایدی',
      showCountdown: true,
      startsAt: '2026-11-27T00:00',
      endsAt: '2026-12-04T00:00',
      items: [
        { productId: A, salePrice: 199_000 },
        { productId: B, salePrice: 289_000 },
      ],
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('saves an always-on sale: no dates, no badge, no countdown', async () => {
    putData.mockResolvedValue({});
    renderEditor();
    for (const clear of screen.getAllByRole('button', { name: 'حذف تاریخ' })) {
      fireEvent.click(clear);
    }
    // Cleared, a date says what blank means and offers nothing to clear.
    expect(screen.queryByRole('button', { name: 'حذف تاریخ' })).toBeNull();
    expect(screen.getByText('خالی: از لحظهٔ روشن شدن')).toBeTruthy();
    expect(screen.getByText('خالی: بدون پایان، تا «پایان کمپین»')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('برچسب (اختیاری)'), {
      target: { value: '' },
    });
    fireEvent.click(
      screen.getByLabelText('نمایش شمارش معکوس و تاریخ پایان روی سایت'),
    );

    await save();

    expect(putData).toHaveBeenCalledExactlyOnceWith(
      API_PATHS.ADMIN_CAMPAIGN,
      expect.objectContaining({
        badgeLabel: '',
        showCountdown: false,
        startsAt: '',
        endsAt: '',
      }),
    );
  });

  it('says a dated end is not printed while the countdown is off', () => {
    renderEditor(initial({ showCountdown: false }));
    expect(
      screen.getByText(/روی سایت نوشته نمی‌شود/).textContent,
    ).not.toContain('بنر می‌نویسد');
  });

  it.each([
    ['long before', '2020-01-01T00:00:00.000Z'],
    ['long after', '2030-01-01T00:00:00.000Z'],
  ])('reads a saved sale with no dates as live %s', (_when, now) => {
    renderEditor(initial({ startsAt: '', endsAt: '' }), now);
    expect(screen.getByTestId('campaign-state').textContent).toBe('فعال');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows each row its own percent as the price is typed', () => {
    renderEditor();
    // 285,000 → 199,000 is 30.2%: the floor.
    expect(screen.getByText('۳۰٪ تخفیف')).toBeTruthy();
  });

  it('refuses a sale price not below the regular one before any request', async () => {
    renderEditor(
      initial({
        items: [{ ...initial().items[0], salePrice: '285000' }],
      }),
    );
    await save();
    expect(putData).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        'قیمت حراج باید کمتر از قیمت عادی (۲۸۵٬۰۰۰ تومان) باشد.',
      ),
    ).toBeTruthy();
  });

  it('refuses an end before the start before any request', async () => {
    renderEditor(initial({ endsAt: '2026-11-26T00:00' }));
    await save();
    expect(putData).not.toHaveBeenCalled();
    expect(
      screen.getByText('پایان کمپین باید بعد از شروع آن باشد.'),
    ).toBeTruthy();
  });

  it('puts a server refusal on the row it names', async () => {
    putData.mockRejectedValue(
      new ApiRequestError(400, 'کمپین ذخیره نشد؛ ورودی را بررسی کن.', [
        'items.0.productId: این محصول یافت نشد یا غیرفعال است.',
      ]),
    );
    renderEditor();
    await save();
    const row = document.querySelector(`[data-campaign-item="${A}"]`);
    expect(row?.textContent).toContain('این محصول یافت نشد یا غیرفعال است.');
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    [
      'before the start',
      '2026-11-20T10:00:00.000Z',
      'از همین حالا روی سایت فعال‌اند',
    ],
    ['after the end', '2026-12-05T10:00:00.000Z', 'هنوز حراج است'],
  ])('warns that saved prices are live %s', (_when, now, warning) => {
    renderEditor(initial(), now);
    expect(screen.getByRole('status').textContent).toContain(warning);
  });

  it('says nothing about prices while the campaign is live', () => {
    renderEditor();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('ends the campaign only on the second, confirming tap', async () => {
    postData.mockResolvedValue({});
    renderEditor();
    fireEvent.click(
      screen.getByRole('button', { name: /پایان کمپین و برگرداندن قیمت‌ها/ }),
    );
    expect(postData).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'بله، پایان بده' }));
    });
    expect(postData).toHaveBeenCalledExactlyOnceWith(
      API_PATHS.ADMIN_CAMPAIGN_END,
    );
    expect(refresh).toHaveBeenCalledOnce();
  });
});
