// The shopper's order SMS: the message for each stage, when there is none to
// send, and the two promises the orchestration owes its hook sites — it never
// rejects, and a template not yet made on the SMS.ir panel is a quiet skip.
//
// The DAOs and the SMS seam are mocked at the module edge; that the hooks fire
// from the real transitions is lifecycle.integration.test.ts and
// notify-new-order.hooks.integration.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SMS_TEMPLATES } from '@/lib/sms';

const mocks = vi.hoisted(() => ({
  getById: vi.fn(),
  getPhoneNumber: vi.fn(),
  sendSms: vi.fn(),
  isSmsTemplateConfigured: vi.fn(),
  captureException: vi.fn(),
  warnOnce: vi.fn(),
}));

vi.mock('@/db/dao/OrderDao', () => ({ OrderDao: { getById: mocks.getById } }));
vi.mock('@/db/dao/UserDao', () => ({
  UserDao: { getPhoneNumber: mocks.getPhoneNumber },
}));
vi.mock('@/lib/sms', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sms')>()),
  sendSms: mocks.sendSms,
  isSmsTemplateConfigured: mocks.isSmsTemplateConfigured,
}));
vi.mock('@/lib/warn-once', () => ({ warnOnce: mocks.warnOnce }));
vi.mock('@sentry/nextjs', () => ({
  captureException: mocks.captureException,
  captureMessage: vi.fn(),
}));

const { customerOrderSms, notifyCustomer } = await import('./notify-customer');

const PHONE = '+989121234567';
const ORDER = {
  id: 'order-uuid',
  userId: 'user-1',
  orderNo: 1024,
  trackingCode: '123456789012345678901234' as string | null,
  recipientPhone: '+989350000000',
};

describe('customerOrderSms', () => {
  it('confirms with the order number in Persian digits, ungrouped', () => {
    expect(customerOrderSms('confirmed', ORDER)).toEqual({
      template: SMS_TEMPLATES.ORDER_CONFIRMED,
      parameters: { ORDER: '۱۰۲۴' },
    });
  });

  it('ships with the tracking code left in ASCII', () => {
    expect(customerOrderSms('shipped', ORDER)).toEqual({
      template: SMS_TEMPLATES.ORDER_SHIPPED,
      parameters: { ORDER: '۱۰۲۴', TRACKING: ORDER.trackingCode },
    });
  });

  it('has nothing to say of a shipment with no code — a courier ride', () => {
    expect(
      customerOrderSms('shipped', { ...ORDER, trackingCode: null }),
    ).toBeNull();
  });

  it('confirms a courier order all the same', () => {
    expect(
      customerOrderSms('confirmed', { ...ORDER, trackingCode: null }),
    ).not.toBeNull();
  });
});

describe('notifyCustomer', () => {
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.isSmsTemplateConfigured.mockReturnValue(true);
    mocks.getById.mockResolvedValue(ORDER);
    mocks.getPhoneNumber.mockResolvedValue(PHONE);
    mocks.sendSms.mockResolvedValue(undefined);
  });
  afterEach(() => {
    error.mockRestore();
    vi.resetAllMocks();
  });

  it('texts the account that placed the order, never the recipient typed at checkout', async () => {
    await notifyCustomer(ORDER.id, 'confirmed');

    expect(mocks.getPhoneNumber).toHaveBeenCalledWith(ORDER.userId);
    expect(mocks.sendSms).toHaveBeenCalledTimes(1);
    expect(mocks.sendSms).toHaveBeenCalledWith(
      PHONE,
      customerOrderSms('confirmed', ORDER),
    );
  });

  it('sends the shipment with its code', async () => {
    await notifyCustomer(ORDER.id, 'shipped');

    expect(mocks.sendSms).toHaveBeenCalledWith(
      PHONE,
      customerOrderSms('shipped', ORDER),
    );
  });

  it('skips with one warning, reading nothing, while the template is not made', async () => {
    mocks.isSmsTemplateConfigured.mockReturnValue(false);

    await notifyCustomer(ORDER.id, 'shipped');

    expect(mocks.isSmsTemplateConfigured).toHaveBeenCalledWith(
      SMS_TEMPLATES.ORDER_SHIPPED,
    );
    expect(mocks.warnOnce).toHaveBeenCalledTimes(1);
    expect(mocks.getById).not.toHaveBeenCalled();
    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it('sends nothing for a shipment with no code', async () => {
    mocks.getById.mockResolvedValue({ ...ORDER, trackingCode: null });

    await notifyCustomer(ORDER.id, 'shipped');

    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it('sends nothing, and reports nothing, to an account with no phone', async () => {
    mocks.getPhoneNumber.mockResolvedValue(null);

    await notifyCustomer(ORDER.id, 'confirmed');

    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it('never rejects when the provider refuses, and reports the order number alone', async () => {
    mocks.sendSms.mockRejectedValue(new Error('SMS.ir said no'));

    await expect(
      notifyCustomer(ORDER.id, 'confirmed'),
    ).resolves.toBeUndefined();

    expect(mocks.captureException).toHaveBeenCalledTimes(1);
    const [, context] = mocks.captureException.mock.calls[0]!;
    expect(context).toEqual({
      extra: { orderNo: ORDER.orderNo, event: 'confirmed' },
    });
    expect(JSON.stringify(mocks.captureException.mock.calls)).not.toContain(
      PHONE,
    );
  });

  it('never rejects when the order is gone, or the database throws', async () => {
    mocks.getById.mockResolvedValueOnce(null);
    await expect(
      notifyCustomer('missing', 'confirmed'),
    ).resolves.toBeUndefined();

    mocks.getById.mockRejectedValueOnce(new Error('connection reset'));
    await expect(notifyCustomer(ORDER.id, 'shipped')).resolves.toBeUndefined();

    expect(mocks.captureException).toHaveBeenCalledTimes(2);
    expect(mocks.sendSms).not.toHaveBeenCalled();
  });

  it('never rejects even when reporting itself throws', async () => {
    mocks.sendSms.mockRejectedValue(new Error('refused'));
    mocks.captureException.mockImplementation(() => {
      throw new Error('sentry down');
    });

    await expect(
      notifyCustomer(ORDER.id, 'confirmed'),
    ).resolves.toBeUndefined();
  });
});
