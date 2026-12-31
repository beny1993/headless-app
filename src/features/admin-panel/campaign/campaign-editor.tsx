'use client';

import { useId, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  CalendarClock,
  GripVertical,
  Loader2,
  Megaphone,
  Plus,
  RotateCcw,
  Save,
  Search,
  ShoppingBag,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { postData, putData } from '@/lib/api-client';
import {
  CAMPAIGN_STATE_LABELS,
  campaignEndLabel,
  campaignInputSchema,
  campaignState,
  discountPercent,
  tehranLocalToDate,
  type CampaignState,
} from '@/lib/campaign/campaign';
import { requestFieldErrors } from '@/lib/checkout/field-errors';
import { API_PATHS } from '@/lib/constant/paths';
import {
  formatJalaliDateTime,
  formatPercent,
  formatToman,
  parseDigits,
  toPersianDigits,
} from '@/lib/format';
import { normalizeSearchText } from '@/lib/catalog/search-text';
import { cn } from '@/lib/utils';
import { DRAG_HINT, useDragReorder } from '@/hooks/use-drag-reorder';
import { Pill } from '@/features/admin-panel/shared/pill';
import {
  controlClass,
  fieldAria,
  FieldMessage,
  FieldShell,
  TextField,
} from '@/components/ui/field';

/** A product the admin can put on sale, as the picker lists it. */
export type CampaignProductOption = {
  id: string;
  /** `displayTitle`: a family's sizes must be told apart. */
  title: string;
  sku: string;
  /**
   * Its regular price: what it costs now, or — on the saved campaign — the
   * snapshot the campaign will put back, never the sale price it shows now.
   */
  price: number;
  stock: number;
};

/** One picked product: its regular price is the snapshot once it is saved. */
export type CampaignEditorItem = {
  productId: string;
  title: string;
  regularPrice: number;
  /** The text in its sale price input. */
  salePrice: string;
  isActive: boolean;
  stock: number;
  /** Already on the saved campaign (its price is live). */
  saved: boolean;
};

export type CampaignEditorValues = {
  isEnabled: boolean;
  title: string;
  subtitle: string;
  ctaLabel: string;
  /** Blank: no tag on the strip or the banner. */
  badgeLabel: string;
  showCountdown: boolean;
  /** Tehran wall-clock `YYYY-MM-DDTHH:mm`, or `''` for none. */
  startsAt: string;
  endsAt: string;
  items: CampaignEditorItem[];
};

const TONE: Record<CampaignState, 'success' | 'muted' | 'accent'> = {
  live: 'success',
  scheduled: 'accent',
  ended: 'muted',
  off: 'muted',
};

const SAVE_FAILED = 'ذخیرهٔ کمپین ناموفق بود. دوباره تلاش کن.';
const END_FAILED = 'پایان کمپین ناموفق بود. دوباره تلاش کن.';

/**
 * The admin's «کمپین» page: the switch, the optional window and the countdown
 * switch, the banner's copy and badge, and the products on sale with their sale prices — saved together by one PUT, which
 * also writes the prices onto the products (`src/logic/admin/campaign.ts`).
 * «پایان کمپین» puts every price back. Validation is the shared
 * `campaignInputSchema`; the server re-checks and answers what needs the
 * products (a sale price above the regular one) per field.
 */
export function CampaignEditor({
  initial,
  hasCampaign,
  options,
  now,
}: {
  initial: CampaignEditorValues;
  hasCampaign: boolean;
  options: CampaignProductOption[];
  /** The server's clock at render, so the state pill hydrates as rendered. */
  now: string;
}) {
  const router = useRouter();
  const fieldId = useId();
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<'save' | 'end' | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);

  const set = <K extends keyof CampaignEditorValues>(
    key: K,
    value: CampaignEditorValues[K],
  ) => setValues((prev) => ({ ...prev, [key]: value }));
  const setItems = (items: CampaignEditorItem[]) => set('items', items);

  const startsAt = tehranLocalToDate(values.startsAt);
  const endsAt = tehranLocalToDate(values.endsAt);
  // The state of what is SAVED drives the warnings about live prices; what the
  // form holds would claim «فعال» before the save.
  const savedState = campaignState(
    hasCampaign && initial.isEnabled
      ? {
          isEnabled: true,
          // A blank time is no bound (`null`), as the server reads it.
          startsAt: tehranLocalToDate(initial.startsAt),
          endsAt: tehranLocalToDate(initial.endsAt),
        }
      : null,
    new Date(now),
  );
  const savedItems = initial.items.length;

  const submit = async () => {
    if (busy) return;
    setErrors({});
    const candidate = {
      isEnabled: values.isEnabled,
      title: values.title,
      subtitle: values.subtitle,
      ctaLabel: values.ctaLabel,
      badgeLabel: values.badgeLabel,
      showCountdown: values.showCountdown,
      startsAt: values.startsAt,
      endsAt: values.endsAt,
      items: values.items.map((item) => ({
        productId: item.productId,
        salePrice: parseDigits(item.salePrice) ?? Number.NaN,
      })),
    };
    const local: Record<string, string> = {};
    const parsed = campaignInputSchema.safeParse(candidate);
    // Dotted issue paths (`items.2.salePrice`), as the server's errors[] name
    // them: a flattened error would keep only `items`.
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const path = issue.path.join('.');
        local[path] ??= issue.message;
      }
    }
    // The same rule the server applies, said before the round trip.
    values.items.forEach((item, index) => {
      const sale = parseDigits(item.salePrice);
      if (sale !== undefined && sale >= item.regularPrice) {
        local[`items.${index}.salePrice`] =
          `قیمت حراج باید کمتر از قیمت عادی (${formatToman(item.regularPrice)}) باشد.`;
      }
    });
    if (Object.keys(local).length > 0) {
      setErrors(local);
      return;
    }

    setBusy('save');
    try {
      await putData(API_PATHS.ADMIN_CAMPAIGN, candidate);
      toast.success('کمپین ذخیره شد و قیمت‌ها روی سایت اعمال شد.');
      router.refresh();
    } catch (error) {
      const { fields, message } = requestFieldErrors(error, SAVE_FAILED);
      setErrors(fields);
      if (message) toast.error(message);
    } finally {
      setBusy(null);
    }
  };

  const end = async () => {
    if (busy) return;
    setBusy('end');
    try {
      await postData(API_PATHS.ADMIN_CAMPAIGN_END);
      toast.success('کمپین تمام شد و قیمت همهٔ محصولات برگشت.');
      setConfirmEnd(false);
      router.refresh();
    } catch (error) {
      const { message } = requestFieldErrors(error, END_FAILED);
      toast.error(message ?? END_FAILED);
    } finally {
      setBusy(null);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="flex min-w-0 flex-col gap-6"
      noValidate
    >
      <PriceWarning state={savedState} items={savedItems} />

      <section className="border-border bg-card flex flex-col gap-4 rounded-2xl border p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Megaphone
              size={18}
              className="text-accent-strong"
              aria-hidden="true"
            />
            <h2 className="font-bold">وضعیت و زمان</h2>
          </div>
          <span data-testid="campaign-state">
            <Pill tone={TONE[savedState]}>
              {CAMPAIGN_STATE_LABELS[savedState]}
            </Pill>
          </span>
        </div>

        <label className="flex items-center gap-3 text-sm font-medium">
          <input
            type="checkbox"
            checked={values.isEnabled}
            onChange={(event) => set('isEnabled', event.target.checked)}
            className="accent-brand size-5"
            data-umami-event="admin-panel-campaign-enabled"
          />
          کمپین روشن باشد (اگر شروع یا پایان داشته باشد، بنر و صفحهٔ حراج فقط در
          همان بازه دیده می‌شوند)
        </label>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <DateTimeField
            id={`${fieldId}-starts`}
            label="شروع (به وقت تهران)"
            value={values.startsAt}
            instant={startsAt}
            error={errors.startsAt}
            onChange={(value) => set('startsAt', value)}
            umami="admin-panel-campaign-starts"
            blankHint="خالی: از لحظهٔ روشن شدن"
          />
          <DateTimeField
            id={`${fieldId}-ends`}
            label="پایان (به وقت تهران)"
            value={values.endsAt}
            instant={endsAt}
            error={errors.endsAt}
            onChange={(value) => set('endsAt', value)}
            umami="admin-panel-campaign-ends"
            blankHint="خالی: بدون پایان، تا «پایان کمپین»"
            isEnd
            announced={values.showCountdown}
          />
        </div>

        <label className="flex items-center gap-3 text-sm font-medium">
          <input
            type="checkbox"
            checked={values.showCountdown}
            onChange={(event) => set('showCountdown', event.target.checked)}
            className="accent-brand size-5"
            data-umami-event="admin-panel-campaign-countdown"
          />
          نمایش شمارش معکوس و تاریخ پایان روی سایت
        </label>
      </section>

      <section className="border-border bg-card flex flex-col gap-4 rounded-2xl border p-6">
        <div className="flex items-center gap-2">
          <CalendarClock
            size={18}
            className="text-accent-strong"
            aria-hidden="true"
          />
          <h2 className="font-bold">متن بنر</h2>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextField
            id={`${fieldId}-title`}
            label="عنوان"
            value={values.title}
            onChange={(value) => set('title', value)}
            error={errors.title}
            umami="admin-panel-campaign-title"
          />
          <TextField
            id={`${fieldId}-badge`}
            label="برچسب (اختیاری)"
            value={values.badgeLabel}
            onChange={(value) => set('badgeLabel', value)}
            error={errors.badgeLabel}
            hint="مثل «بلک فرایدی»؛ خالی بماند، برچسبی دیده نمی‌شود."
            umami="admin-panel-campaign-badge"
          />
          <TextField
            id={`${fieldId}-cta`}
            label="متن دکمه"
            value={values.ctaLabel}
            onChange={(value) => set('ctaLabel', value)}
            error={errors.ctaLabel}
            umami="admin-panel-campaign-cta"
          />
        </div>
        <TextField
          id={`${fieldId}-subtitle`}
          label="زیرعنوان"
          value={values.subtitle}
          onChange={(value) => set('subtitle', value)}
          error={errors.subtitle}
          hint="تاریخ پایان، اگر نمایشش روشن باشد، خودکار کنار بنر نوشته می‌شود؛ لازم نیست اینجا بیاید."
          umami="admin-panel-campaign-subtitle"
        />
      </section>

      <ProductsSection
        items={values.items}
        options={options}
        errors={errors}
        onChange={setItems}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="submit"
          disabled={busy !== null}
          className="bg-brand text-brand-foreground hover:bg-brand-hover inline-flex min-h-11 items-center gap-2 rounded-xl px-6 font-bold transition-colors disabled:opacity-60"
          data-umami-event="admin-panel-campaign-save"
        >
          {busy === 'save' ? (
            <Loader2 size={16} className="animate-spin" aria-hidden="true" />
          ) : (
            <Save size={16} aria-hidden="true" />
          )}
          ذخیره و اعمال قیمت‌ها
        </button>

        {hasCampaign && savedItems > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {confirmEnd ? (
              <>
                <span className="text-sm">
                  قیمت {toPersianDigits(savedItems)} محصول برمی‌گردد و کمپین
                  خاموش می‌شود.
                </span>
                <button
                  type="button"
                  onClick={end}
                  disabled={busy !== null}
                  className="bg-destructive inline-flex min-h-11 items-center gap-2 rounded-xl px-4 text-sm font-bold text-white disabled:opacity-60"
                  data-umami-event="admin-panel-campaign-end-confirm"
                >
                  {busy === 'end' && (
                    <Loader2
                      size={14}
                      className="animate-spin"
                      aria-hidden="true"
                    />
                  )}
                  بله، پایان بده
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmEnd(false)}
                  className="border-border min-h-11 rounded-xl border px-4 text-sm"
                  data-umami-event="admin-panel-campaign-end-cancel"
                >
                  انصراف
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmEnd(true)}
                className="border-destructive text-destructive hover:bg-destructive/5 inline-flex min-h-11 items-center gap-2 rounded-xl border px-4 text-sm font-medium"
                data-umami-event="admin-panel-campaign-end"
              >
                <RotateCcw size={14} aria-hidden="true" />
                پایان کمپین و برگرداندن قیمت‌ها
              </button>
            )}
          </div>
        )}
      </div>
    </form>
  );
}

/**
 * What the SAVED campaign means for prices right now. Prices go live at the
 * save, not at the start (Benyamin, 2026-11-21), so before the start and after
 * the end the site is selling at the sale price with no banner saying why.
 */
function PriceWarning({
  state,
  items,
}: {
  state: CampaignState;
  items: number;
}) {
  if (items === 0 || state === 'live') return null;
  const text =
    state === 'ended'
      ? 'کمپین تمام شده اما قیمت محصولاتش هنوز حراج است. برای برگرداندن قیمت‌ها «پایان کمپین» را بزن.'
      : state === 'scheduled'
        ? 'قیمت‌های حراج از همین حالا روی سایت فعال‌اند؛ بنر و صفحهٔ حراج از زمان شروع دیده می‌شوند.'
        : 'کمپین خاموش است اما قیمت‌های حراج روی سایت فعال‌اند.';
  return (
    <p
      role="status"
      className="border-accent/40 bg-accent-soft text-accent-hover flex items-start gap-2 rounded-2xl border p-4 text-sm"
    >
      <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
      {text}
    </p>
  );
}

function DateTimeField({
  id,
  label,
  value,
  instant,
  error,
  onChange,
  umami,
  blankHint,
  isEnd = false,
  announced = true,
}: {
  id: string;
  label: string;
  value: string;
  instant: Date | null;
  /** What leaving it blank means; a blank time is no bound. */
  blankHint: string;
  /** The end is exclusive: midnight of the 13th is «تا پایان ۱۲ آذر». */
  isEnd?: boolean;
  /** Whether the storefront prints this end (the countdown switch). */
  announced?: boolean;
  error?: string;
  onChange: (value: string) => void;
  umami: string;
}) {
  // The browser's picker is Gregorian; the Jalali reading is said beside it,
  // so «۶ آذر» can be checked without a converter.
  const hint = !instant
    ? value === ''
      ? blankHint
      : 'تاریخ و ساعت را کامل انتخاب کن'
    : !isEnd
      ? formatJalaliDateTime(instant)
      : announced
        ? `${formatJalaliDateTime(instant)} · بنر می‌نویسد «${campaignEndLabel(instant)}»`
        : `${formatJalaliDateTime(instant)} · روی سایت نوشته نمی‌شود`;
  return (
    <FieldShell id={id} label={label} error={error} hint={hint}>
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="datetime-local"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          dir="ltr"
          {...fieldAria(id, error, hint)}
          className={cn(controlClass(Boolean(error)), 'min-w-0 flex-1')}
          data-umami-event={umami}
        />
        {value !== '' && (
          // The picker's own clear control differs per browser (none in
          // Safari); this one is the same everywhere.
          <button
            type="button"
            onClick={() => onChange('')}
            className="border-border hover:bg-secondary inline-flex min-h-11 shrink-0 items-center rounded-xl border px-3 text-sm"
            data-umami-event={`${umami}-clear`}
          >
            حذف تاریخ
          </button>
        )}
      </div>
    </FieldShell>
  );
}

function ProductsSection({
  items,
  options,
  errors,
  onChange,
}: {
  items: CampaignEditorItem[];
  options: CampaignProductOption[];
  errors: Record<string, string>;
  onChange: (items: CampaignEditorItem[]) => void;
}) {
  const searchId = useId();
  const dragHintId = useId();
  const [query, setQuery] = useState('');

  const picked = new Set(items.map((item) => item.productId));
  const matches = useMemo(() => {
    const needle = normalizeSearchText(query);
    if (!needle) return [];
    return options
      .filter(
        (option) =>
          !picked.has(option.id) &&
          (normalizeSearchText(option.title).includes(needle) ||
            option.sku.toLowerCase().includes(needle)),
      )
      .slice(0, 8);
    // `picked` is derived from `items` on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, options, items]);

  const reorderable = items.map((item) => ({ ...item, id: item.productId }));
  const {
    slotRefs,
    draggingId,
    onHandleKeyDown,
    onHandlePointerDown,
    liveRegionProps,
  } = useDragReorder({
    items: reorderable,
    onChange: (next) => onChange(next.map(({ id: _id, ...item }) => item)),
    movedMessage: (from, to) =>
      `${items[from].title} به جایگاه ${toPersianDigits(to + 1)} منتقل شد.`,
    handleSelector: '[data-campaign-handle]',
  });

  const add = (option: CampaignProductOption) => {
    onChange([
      ...items,
      {
        productId: option.id,
        title: option.title,
        regularPrice: option.price,
        salePrice: '',
        isActive: true,
        stock: option.stock,
        saved: false,
      },
    ]);
    setQuery('');
  };

  return (
    <section className="border-border bg-card flex flex-col gap-4 rounded-2xl border p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShoppingBag
            size={18}
            className="text-accent-strong"
            aria-hidden="true"
          />
          <h2 className="font-bold">محصولات حراج</h2>
        </div>
        <span
          className="text-muted-foreground text-xs"
          data-testid="campaign-item-count"
        >
          {toPersianDigits(items.length)} محصول
        </span>
      </div>
      <p className="text-muted-foreground text-sm">
        هر محصول قیمت حراج خودش را دارد. با ذخیره، قیمت حراج روی محصول می‌نشیند
        و قیمت عادی خط‌خورده کنارش دیده می‌شود؛ کد تخفیف روی کالای حراج اعمال
        نمی‌شود.
      </p>

      <div className="relative">
        <label htmlFor={searchId} className="mb-1.5 block text-sm font-medium">
          افزودن محصول
        </label>
        <div className="relative">
          <Search
            size={16}
            className="text-muted-foreground pointer-events-none absolute start-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            id={searchId}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="نام یا SKU محصول"
            className={cn(controlClass(false), 'ps-9')}
            autoComplete="off"
            data-umami-event="admin-panel-campaign-search"
          />
        </div>
        {query.trim() !== '' && (
          <ul className="border-border bg-card mt-2 divide-y overflow-hidden rounded-xl border">
            {matches.length === 0 ? (
              <li className="text-muted-foreground px-4 py-3 text-sm">
                محصولی پیدا نشد.
              </li>
            ) : (
              matches.map((option) => (
                <li key={option.id}>
                  <button
                    type="button"
                    onClick={() => add(option)}
                    className="hover:bg-secondary flex min-h-11 w-full items-center gap-3 px-4 py-2 text-start text-sm"
                    data-umami-event="admin-panel-campaign-add"
                  >
                    <Plus
                      size={14}
                      className="text-accent-strong shrink-0"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {option.title}
                    </span>
                    <span className="text-muted-foreground nums shrink-0 text-xs">
                      {formatToman(option.price)}
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
        )}
      </div>

      {items.length === 0 ? (
        <p className="bg-secondary/40 text-muted-foreground rounded-xl px-4 py-8 text-center text-sm">
          هنوز محصولی انتخاب نشده. از جست‌وجوی بالا محصول اضافه کن.
        </p>
      ) : (
        <>
          <p id={dragHintId} className="sr-only">
            {DRAG_HINT}
          </p>
          <ol className="border-border divide-y overflow-hidden rounded-xl border">
            {items.map((item, index) => {
              const sale = parseDigits(item.salePrice);
              const percent =
                sale !== undefined
                  ? discountPercent(sale, item.regularPrice)
                  : null;
              const priceId = `${searchId}-price-${item.productId}`;
              const priceError = errors[`items.${index}.salePrice`];
              const productError = errors[`items.${index}.productId`];
              return (
                <li
                  key={item.productId}
                  ref={(slot) => {
                    slotRefs.current[index] = slot;
                  }}
                  data-campaign-item={item.productId}
                  className={cn(
                    'flex flex-col gap-3 p-4 sm:flex-row sm:items-start',
                    item.productId === draggingId && 'bg-secondary opacity-60',
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2">
                    <button
                      type="button"
                      onKeyDown={(event) => onHandleKeyDown(event, index)}
                      onPointerDown={(event) =>
                        onHandlePointerDown(event, index)
                      }
                      aria-label={`جابه‌جایی ${item.title}`}
                      aria-describedby={dragHintId}
                      data-campaign-handle=""
                      data-umami-event="admin-panel-campaign-reorder"
                      className="text-muted-foreground -ms-2 flex size-11 shrink-0 cursor-grab touch-none items-center justify-center"
                    >
                      <GripVertical size={16} aria-hidden="true" />
                    </button>
                    <div className="min-w-0 flex-1 pt-2.5">
                      <p className="text-sm font-medium">
                        <span className="text-muted-foreground me-2">
                          {toPersianDigits(index + 1)}
                        </span>
                        {item.title}
                      </p>
                      <p className="text-muted-foreground mt-1 text-xs">
                        قیمت عادی:{' '}
                        <span className="nums">
                          {formatToman(item.regularPrice)}
                        </span>
                        {!item.isActive &&
                          ' · غیرفعال (در فروشگاه دیده نمی‌شود)'}
                        {item.isActive &&
                          item.stock === 0 &&
                          ' · ناموجود (آخر فهرست می‌آید)'}
                      </p>
                      <FieldMessage
                        id={`${priceId}-product`}
                        error={productError}
                      />
                    </div>
                  </div>
                  <div className="flex items-start gap-2 sm:w-72">
                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor={priceId}
                        className="mb-1 block text-xs font-medium"
                      >
                        قیمت حراج (تومان)
                      </label>
                      <input
                        id={priceId}
                        type="text"
                        inputMode="numeric"
                        dir="ltr"
                        value={item.salePrice}
                        onChange={(event) =>
                          onChange(
                            items.map((other) =>
                              other.productId === item.productId
                                ? { ...other, salePrice: event.target.value }
                                : other,
                            ),
                          )
                        }
                        {...fieldAria(
                          priceId,
                          priceError,
                          percent !== null
                            ? `${formatPercent(percent / 100)} تخفیف`
                            : undefined,
                        )}
                        className={cn(
                          controlClass(Boolean(priceError)),
                          'h-11 py-0',
                        )}
                        data-umami-event="admin-panel-campaign-sale-price"
                      />
                      <FieldMessage
                        id={priceId}
                        error={priceError}
                        hint={
                          percent !== null
                            ? `${formatPercent(percent / 100)} تخفیف`
                            : undefined
                        }
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onChange(
                          items.filter(
                            (other) => other.productId !== item.productId,
                          ),
                        )
                      }
                      aria-label={`برداشتن ${item.title} از کمپین`}
                      className="text-muted-foreground hover:text-destructive mt-5 flex size-11 shrink-0 items-center justify-center rounded-xl"
                      data-umami-event="admin-panel-campaign-remove"
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
          <p {...liveRegionProps} />
          {items.some((item) => item.saved) && (
            <p className="text-muted-foreground text-xs">
              برداشتن یک محصول و ذخیره، قیمت عادی‌اش را برمی‌گرداند.
            </p>
          )}
        </>
      )}
    </section>
  );
}
