import {
  formatCondition,
  projectQuoteTerms,
  QuoteTermsSchema,
  unsetCondition,
  type QuoteTerms,
  type QuoteTermsV2,
} from './terms';
import {
  isFlatFeeMethod,
  isTieredMethod,
  merchantTierLabel,
  MERCHANT_TIERS,
  paymentMethodLabel,
  PAYMENT_METHODS,
  type CustomFeesDisplay,
  type CustomPaymentMethod,
  type PaymentFeesDisplay,
} from '@/lib/types/bid';
import { formatKRW, formatPct } from '@/lib/utils';

export type StoredQuoteConditions = {
  quoteTerms: unknown;
  signupFee: string | null;
  guaranteeInsurance: string | null;
  paymentFees: unknown;
  customFees: unknown;
};

type QuoteAmounts = ReturnType<typeof projectQuoteTerms>;
export type BidQuoteDetails = QuoteAmounts & {
  quoteTerms: QuoteTerms;
  signupFeeText: string;
  guaranteeInsuranceText: string;
};

export type BidFeeValue = string | null | {
  lines: { label: string; value: string }[];
  compact: boolean;
};
export type BidFeeRow = {
  key: string;
  label: string;
  cells: { bidId: string; value: BidFeeValue }[];
};

type FeeColumn = {
  methods: Iterable<string>;
  customIds: Iterable<string>;
  methodFee(method: string): BidFeeValue;
  customFee(id: string): BidFeeValue;
};

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function legacyMethodFee(method: string, fee: unknown): BidFeeValue {
  if (typeof fee === 'number') {
    return isFlatFeeMethod(method) ? `${formatKRW(fee)} (건당)` : formatPct(fee);
  }
  if (fee == null) return null;
  const rates = asRecord(fee);
  const lines = MERCHANT_TIERS.flatMap((tier) => {
    const rate = rates[tier];
    return typeof rate === 'number' ? [{ label: merchantTierLabel(tier), value: formatPct(rate) }] : [];
  });
  return lines.length ? { lines, compact: true } : null;
}

function conditionMethodFee(method: string, terms: QuoteTermsV2): BidFeeValue {
  if (isTieredMethod(method)) {
    return {
      lines: MERCHANT_TIERS.map((tier) => ({
        label: merchantTierLabel(tier),
        value: formatCondition(terms.fees[`${method}:${tier}`], '%'),
      })),
      compact: false,
    };
  }
  const value = formatCondition(terms.fees[method], isFlatFeeMethod(method) ? '원/건' : '%');
  const [, tier] = method.split(':');
  return tier === undefined ? value : { lines: [{ label: merchantTierLabel(tier), value }], compact: false };
}

function formatLegacyCost(value: number | null) {
  return formatCondition(value === null ? undefined : { state: 'confirmed', value });
}

function readQuote(row: StoredQuoteConditions): { details: BidQuoteDetails; fees: FeeColumn } {
  if (asRecord(row.quoteTerms)._v === 1) {
    const paymentFees = asRecord(row.paymentFees) as PaymentFeesDisplay;
    const customFees = asRecord(row.customFees) as CustomFeesDisplay;
    const signupFee = row.signupFee == null ? null : Number(row.signupFee);
    const guaranteeInsurance = row.guaranteeInsurance == null ? null : Number(row.guaranteeInsurance);
    return {
      details: {
        quoteTerms: { _v: 1 },
        signupFee,
        guaranteeInsurance,
        signupFeeText: formatLegacyCost(signupFee),
        guaranteeInsuranceText: formatLegacyCost(guaranteeInsurance),
        paymentFees,
        customFees,
      },
      fees: {
        methods: Object.keys(paymentFees),
        customIds: Object.keys(customFees),
        methodFee: (method) => legacyMethodFee(method, paymentFees[method]),
        customFee: (id) => typeof customFees[id] === 'number' ? formatPct(customFees[id]) : null,
      },
    };
  }

  const parsed = QuoteTermsSchema.safeParse(row.quoteTerms);
  const terms: QuoteTermsV2 = parsed.success
    ? parsed.data
    : { _v: 2, signupFee: unsetCondition(), guaranteeInsurance: unsetCondition(), fees: {} };
  const amounts = projectQuoteTerms(terms);
  // 기존 비교표는 요청 외 수단 중 확정 금액이 있는 수단을 먼저 표시한다.
  const methods = new Set(Object.keys(amounts.paymentFees));
  const customIds = new Set(Object.keys(amounts.customFees));
  for (const key of Object.keys(terms.fees)) {
    const [method] = key.split(':');
    if ((PAYMENT_METHODS as readonly string[]).includes(method)) methods.add(method);
    else customIds.add(key);
  }
  return {
    details: {
      ...amounts,
      quoteTerms: terms,
      signupFeeText: formatCondition(terms.signupFee),
      guaranteeInsuranceText: formatCondition(terms.guaranteeInsurance),
    },
    fees: {
      methods,
      customIds,
      methodFee: (method) => conditionMethodFee(method, terms),
      customFee: (id) => formatCondition(terms.fees[id], '%'),
    },
  };
}

/** 견적별 숫자·상태와 목록의 표시 금액, RFP 전체의 수수료 비교 행을 함께 읽는다. */
export function readRfpBidQuotes<T extends StoredQuoteConditions & { id: string }>(
  rows: T[],
  requiredPaymentMethods: string[],
  customPaymentMethods: CustomPaymentMethod[],
) {
  const columns = rows.map((row) => {
    const { details, fees } = readQuote(row);
    const bid: Omit<T, keyof StoredQuoteConditions> & BidQuoteDetails = { ...row, ...details };
    return { bid, fees };
  });

  const methods = new Set(requiredPaymentMethods);
  const customIds = new Set(customPaymentMethods.map(({ id }) => id));
  for (const { fees } of columns) {
    for (const method of fees.methods) methods.add(method);
    for (const id of fees.customIds) customIds.add(id);
  }

  const feeRows: BidFeeRow[] = [
    ...Array.from(methods, (method) => ({
      key: `method:${method}`,
      label: paymentMethodLabel(method),
      cells: columns.map(({ bid, fees }) => ({ bidId: bid.id, value: fees.methodFee(method) })),
    })),
    ...Array.from(customIds, (id) => ({
      key: `custom:${id}`,
      label: customPaymentMethods.find((method) => method.id === id)?.label ?? id,
      cells: columns.map(({ bid, fees }) => ({ bidId: bid.id, value: fees.customFee(id) })),
    })),
  ];
  return { bids: columns.map(({ bid }) => bid), feeRows };
}
