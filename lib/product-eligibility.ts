// Shared verbatim by bidit and admin-supporter-b. The caller supplies the catalog and
// published PG rules. No admin notes, aliases or PG identifiers enter the question DTO.
import { z } from 'zod';

const id = z.string().regex(/^[a-z0-9_-]{1,80}$/i);
const words = z.array(z.string().trim().min(1).max(80)).max(60);
export const channels = ['consult', 'instant', 'signup', 'billing'] as const;
export type Channel = (typeof channels)[number];
export const channelNames: Record<Channel, string> = {
  consult: '상담',
  instant: '즉시 견적',
  signup: '제휴 가입',
  billing: '정기결제',
};
const choiceSchema = z
  .object({
    id,
    label: z.string().trim().min(1).max(100),
    detail: z.boolean().optional(),
    productId: z.string().uuid().optional(),
    requiredBy: words.optional(),
  })
  .strict();
const periodSchema = z
  .object({
    subject: z.enum(['delivery', 'service']),
    amount: z.int().min(1).max(3650),
    unit: z.enum(['day', 'week', 'month']),
    comparison: z.enum(['gt', 'gte']),
  })
  .strict();
export type PeriodCondition = z.infer<typeof periodSchema>;
export const questionSchema = z
  .object({
    period: periodSchema.optional(),
    key: id,
    prompt: z.string().trim().min(1).max(160),
    multi: z.boolean(),
    recheckOn: z
      .array(z.enum(['salesMethods', 'cashConvertible', 'deliveryPeriod', 'hasMarketplaceSellers']))
      .max(4)
      .optional(),
    triggers: words,
    exceptions: words,
    choices: z.array(choiceSchema).min(2).max(12),
  })
  .strict();
export type QuestionDefinition = z.infer<typeof questionSchema>;
export const eligibilityRuleSchema = z
  .object({
    id: z.string().uuid(),
    revision: z.number().int().positive(),
    title: z.string().trim().min(1).max(120),
    kind: z.enum(['block', 'conditional']),
    channels: z.array(z.enum(channels)).min(1).max(4),
    target: z.enum(['question', 'product', 'industry']),
    targetId: z.string().uuid().optional(),
    question: questionSchema.optional(),
    disallow: z.array(id).max(12),
    starts: z.iso.date(),
    ends: z.iso.date().optional(),
  })
  .strict();
export type EligibilityRule = z.infer<typeof eligibilityRuleSchema>;
export type PgRules = { pgId: string; rules: EligibilityRule[] };
export const publishedSchema = z.array(eligibilityRuleSchema).max(500);
export const productAnswersSchema = z
  .array(
    z
      .object({
        questionId: id,
        choices: z
          .array(
            z
              .object({
                id,
                detail: z.string().trim().max(100).optional(),
              })
              .strict(),
          )
          .min(1)
          .max(12),
      })
      .strict(),
  )
  .max(40);
export type ProductAnswer = z.infer<typeof productAnswersSchema>[number];
export const productOriginSchema = z.enum(['manual', 'auto', 'analysis', 'unknown']);
export const productFactsSchema = z
  .object({
    conditions: z
      .object({
        salesMethods: z.array(z.string().max(30)).max(6).optional(),
        cashConvertible: z.boolean().optional(),
        deliveryPeriod: z.string().max(100).optional(),
        hasMarketplaceSellers: z.boolean().optional(),
      })
      .strict()
      .optional(),
    mainProducts: z.string().max(200),
    productId: z.string().uuid().optional(),
    productOrigin: productOriginSchema.optional(),
    productAnswers: productAnswersSchema.optional(),
    industryGroupId: z.string().uuid().optional(),
    customIndustryName: z.string().max(100).optional(),
  })
  .strict();
export type ProductFacts = z.infer<typeof productFactsSchema>;
export type Catalog = {
  products: { id: string; name: string; groupId: string | null; examples?: string; keywords?: string[] }[];
  groups: { id: string; name: string; black: boolean }[];
};
export type PurchaserQuestion = {
  id: string;
  prompt: string;
  multi: boolean;
  choices: { id: string; label: string; detail?: boolean }[];
  error?: string;
};
export type ProductCheck = { questions: PurchaserQuestion[]; error?: string };
export type Block = {
  pgId: string;
  channels: Channel[];
  ruleId: string;
  revision: number;
  questionId?: string;
};

export function yesNoQuestion(
  key: string,
  prompt: string,
  triggers: string[],
  exceptions: string[] = [],
): QuestionDefinition {
  return {
    key,
    prompt,
    triggers,
    exceptions,
    multi: false,
    choices: [
      { id: 'yes', label: '네' },
      { id: 'no', label: '아니요' },
    ],
  };
}

export function periodPrompt(p: PeriodCondition) {
  const unit = { day: '일', week: '주', month: '개월' }[p.unit];
  const period = String(p.amount) + unit;
  const subject = p.subject === 'delivery' ? '상품을 배송하기까지' : '서비스 제공을 마치기까지';
  return (
    '결제 후 ' +
    subject +
    ' ' +
    period +
    (p.comparison === 'gt' ? (p.unit === 'week' ? '를' : '을') + ' 초과하나요?' : ' 이상 걸리나요?')
  );
}

// An aggregate D+n could mean delivery or service. Compare only a typed, exact
// duration for this one product. Months are never approximated as days.
function periodChoice(input: ProductFacts, p: PeriodCondition) {
  const text = input.conditions?.deliveryPeriod?.normalize('NFKC').trim() ?? '';
  const match = /^(배송|서비스(?:\s*제공)?)\s*[:：]?\s*(\d{1,4})\s*(일|주|개월)$/.exec(text);
  if (
    !match ||
    (match[1] === '배송') !== (p.subject === 'delivery') ||
    (match[3] === '개월') !== (p.unit === 'month')
  )
    return;
  const duration = Number(match[2]) * (match[3] === '주' ? 7 : 1);
  const limit = p.amount * (p.unit === 'week' ? 7 : 1);
  return (p.comparison === 'gte' ? duration >= limit : duration > limit) ? 'yes' : 'no';
}

// These questions identify what the buyer sells. Only a reviewed, published PG rule
// can exclude a PG. A shared question is asked once, even for multiple PGs.
export const templates = {
  chat: {
    key: 'chat',
    prompt: '고객이 무엇에 돈을 내나요?',
    multi: true,
    triggers: [
      '채팅',
      '챗팅',
      '체팅',
      '오픈챗',
      '채팅앱',
      '랜덤챗',
      '랜덤톡',
      'chat',
      'chatting',
      '폰팅',
      '060전화',
      '유료 대화권',
      '유료 대화 이용권',
      '익명 대화방 입장권',
    ],
    exceptions: [
      '문의는 채팅으로',
      '문의 사항은 채팅으로',
      'ChatGPT',
      '채팅으로 문의',
      '상담은 채팅으로',
      '주문은 채팅으로',
      '채팅으로 주문을 받',
      '유료 대화권은 판매하지 않',
      '유료 대화권을 판매하지 않',
      '유료 대화 이용권은 판매하지 않',
      '유료 대화 이용권을 판매하지 않',
      '유료 채팅 이용권은 판매하지 않',
      '유료 채팅 이용권을 판매하지 않',
      '익명 대화방 입장권은 판매하지 않',
      '익명 대화방 입장권을 판매하지 않',
      '채팅은 제공하지 않',
    ],
    choices: [
      {
        id: 'paid',
        label: '다른 사람과 대화할 때 쓰는 이용권이나 포인트',
        requiredBy: ['유료 채팅 이용권', '유료 대화권', '유료 대화 이용권', '익명 대화방 입장권'],
      },
      { id: 'ai', label: 'AI와 대화하는 서비스' },
      { id: 'business', label: '기업이 고객 상담에 쓰는 채팅 프로그램' },
      { id: 'order', label: '채팅으로 주문이나 문의를 받는 다른 상품', detail: true },
      { id: 'other', label: '그 밖의 상품이나 서비스', detail: true },
    ],
  },
  random: yesNoQuestion(
    'random',
    '고객이 결제한 뒤에 받을 상품이 무작위로 정해지나요?',
    ['랜덤박스', '랜덤 상품', '럭키박스', '미스터리박스', '뽑기'],
    ['무료 추첨 행사'],
  ),
  usedPhone: yesNoQuestion(
    'used-phone',
    '중고 휴대폰 본체를 판매하나요?',
    ['중고폰', '중고 휴대폰', '리퍼폰', '공기계', '휴대폰', '스마트폰'],
    ['중고폰 케이스', '중고폰용 케이스', '새 휴대폰'],
  ),
  figure: yesNoQuestion(
    'figure',
    '피규어 본체를 판매하나요?',
    ['피규어', '프라모델', '미니어처'],
    ['피규어 진열장', '피규어 보관함'],
  ),
  introduction: yesNoQuestion(
    'introduction',
    '고객이 소개팅이나 만남 서비스를 이용하기 위해 결제하나요?',
    ['소개팅', '만남 사이트', '소개 서비스', '만남 주선'],
    ['결혼중매', '결혼 중매'],
  ),
  animal: yesNoQuestion('animal', '살아 있는 동물을 분양하거나 판매하나요?', [
    '동물 분양',
    '강아지 분양',
    '고양이 분양',
    '생물 판매',
  ]),
  points: yesNoQuestion(
    'points',
    '고객이 돈을 내고 포인트를 충전하나요?',
    ['포인트', '캐시 충전', '코인 충전'],
    ['무료 적립 포인트'],
  ),
  cosmetics: yesNoQuestion('cosmetics', '고객을 직접 방문해서 화장품을 판매하나요?', [
    '화장품',
    '화장품 방판',
    '뷰티방판',
  ]),
  delivery: {
    ...yesNoQuestion('delivery', '결제 후 상품을 배송하기까지 6주를 초과하나요?', [
      '예약 판매',
      '주문 제작',
      '예약배송',
      '배송대행',
    ]),
    period: { subject: 'delivery', amount: 6, unit: 'week', comparison: 'gt' },
    recheckOn: ['deliveryPeriod', 'salesMethods'],
  },
  proxy: yesNoQuestion('proxy', '고객을 대신해 상품을 구매하나요?', ['구매대행', '해외 직구']),
} satisfies Record<string, QuestionDefinition>;

export const comparisonKey = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]|[\u318D\u119E]/gu, '');
const basic = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Cf}/gu, '');
const meaningful = (s: string) =>
  !['', '기타', '서비스', '상품', '기타상품', '기타서비스', '미정', '없음'].includes(comparisonKey(s));
export function effective(rule: EligibilityRule, date: string) {
  return rule.starts <= date && (!rule.ends || date <= rule.ends);
}
const genericChat = (name: string) =>
  [
    '채팅',
    '챗팅',
    '체팅',
    '오픈챗',
    'chat',
    'chatting',
    '랜덤채팅',
    '채팅앱',
    '랜덤챗',
    '랜덤톡',
    '영상채팅',
    '폰팅',
  ].includes(comparisonKey(name));
export function ruleProblem(rule: EligibilityRule, catalog: Catalog): string | undefined {
  if (rule.ends && rule.ends < rule.starts) return '종료일은 시작일과 같거나 늦어야 해요.';
  if (rule.target === 'industry' && !catalog.groups.some((g) => g.id === rule.targetId))
    return '연결할 업종을 확인해 주세요.';
  if (rule.target === 'product' && !catalog.products.some((p) => p.id === rule.targetId))
    return '연결할 상품을 확인해 주세요.';
  const q = rule.question;
  if (
    rule.target === 'product' &&
    !q &&
    genericChat(catalog.products.find((p) => p.id === rule.targetId)?.name ?? '')
  )
    return '채팅처럼 결제 대상이 여러 가지인 상품은 확인 질문과 제외할 답을 연결해 주세요.';
  if (!q)
    return rule.target === 'question' || rule.kind === 'conditional' || rule.disallow.length
      ? '조건과 확인 질문을 연결해 주세요.'
      : undefined;
  if (rule.target === 'question' && !q.triggers.length) return '질문을 표시할 표현을 추가해 주세요.';
  if (!rule.disallow.length || rule.disallow.some((x) => !q.choices.some((c) => c.id === x)))
    return '제외할 답을 선택해 주세요.';
  if (
    q.period &&
    (rule.disallow.length !== 1 ||
      rule.disallow[0] !== 'yes' ||
      q.multi ||
      q.prompt !== periodPrompt(q.period) ||
      q.choices.length !== 2 ||
      q.choices.some(
        (c) =>
          c.productId ||
          c.detail ||
          c.requiredBy?.length ||
          !((c.id === 'yes' && c.label === '네') || (c.id === 'no' && c.label === '아니요')),
      ))
  )
    return '기간 기준의 질문과 네, 아니요 보기를 확인해 주세요.';
  const ids = new Set(q.choices.map((c) => c.id));
  if (
    ids.size !== q.choices.length ||
    new Set(q.choices.map((c) => comparisonKey(c.label))).size !== ids.size
  )
    return '서로 다른 보기를 등록해 주세요.';
  const required = new Map<string, string>();
  const exceptions = new Set(q.exceptions.map(comparisonKey));
  for (const word of [...q.triggers, ...q.exceptions])
    if (!comparisonKey(word)) return '기호만으로 표현을 등록할 수 없어요.';
  for (const value of q.triggers)
    if (exceptions.has(comparisonKey(value))) return '같은 표현이 질문과 예외에 모두 있어요.';
  for (const c of q.choices) {
    if (c.detail && c.productId) return '직접 입력 보기에는 상품을 미리 연결할 수 없어요.';
    if (c.productId && !catalog.products.some((p) => p.id === c.productId))
      return '보기에 연결한 판매 상품이 없어요.';
    for (const value of c.requiredBy ?? []) {
      const k = comparisonKey(value);
      if (genericChat(value)) return '채팅처럼 모호한 표현으로는 특정 답을 요구할 수 없어요.';
      if (!k || exceptions.has(k) || (required.has(k) && required.get(k) !== c.id))
        return '필수 답을 정하는 표현이 서로 충돌해요.';
      required.set(k, c.id);
    }
  }
}

// Keys invalidate an old answer after the product or the meaning of an option changes.
// They are never permissions. Every answer is checked against the server-side choices.
function displayKey(value: string) {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
// Triggers and exceptions govern discovery, not the meaning of a confirmed answer.
function choiceIdentity(q: QuestionDefinition) {
  return q.choices.map((c) => [c.id, c.label, c.detail || undefined, c.productId]);
}
function recheckFields(q: QuestionDefinition) {
  return q.recheckOn?.length ? [...new Set(q.recheckOn)].sort() : undefined;
}
export function sameQuestion(a: QuestionDefinition, b: QuestionDefinition) {
  const meaning = (q: QuestionDefinition) =>
    JSON.stringify([q.key, q.prompt, q.multi, q.period, choiceIdentity(q), recheckFields(q)]);
  return meaning(a) === meaning(b);
}
function questionId(q: QuestionDefinition, input: ProductFacts) {
  return (
    'q-' +
    displayKey(
      JSON.stringify([
        q.key,
        q.prompt,
        q.multi,
        q.period,
        q.period ? input.conditions?.deliveryPeriod : undefined,
        choiceIdentity(q),
        input.mainProducts.trim(),
        input.productId,
        input.productOrigin,
        input.industryGroupId,
        input.customIndustryName?.trim(),
        recheckFields(q)?.map((field) => [field, input.conditions?.[field]]),
      ]),
    )
  );
}
function stripped(text: string, exceptions: string[]) {
  let compact = comparisonKey(text);
  for (const x of exceptions
    .map(comparisonKey)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)) {
    compact = compact.replaceAll(x, '|');
  }
  return compact;
}
function includesWord(text: string, compact: string, word: string) {
  const key = comparisonKey(word);
  if (!key || !compact.includes(key)) return false;
  if (!/^[a-z0-9]+$/.test(key)) return true;
  // English tokens must not turn e.g. ChatGPT into a chat-service application.
  return new RegExp('(?:^|[^a-z0-9])' + key.split('').join('[^a-z0-9]*') + '(?![a-z0-9])').test(basic(text));
}
function hits(q: QuestionDefinition, text: string) {
  const compact = stripped(text, q.exceptions);
  const has = (w: string) => includesWord(text, compact, w);
  const required = q.choices.filter((c) => c.requiredBy?.some(has)).map((c) => c.id);
  return { required, matched: required.length > 0 || q.triggers.some(has) };
}

// Avoid matching a shorter catalog name (학, 약, 컴퓨터공학) inside a noun.
// A suffix like 약과 can also be the end of a longer item plus 과 (치약과).
const nounEnding = /(?:학과|결과|외과|내과|산부인과)$/u;
// Preserve compound food names while treating 과 in '치약과' and '원단과' as a conjunction.
const foodNoun =
  /^(?:수제|전통|모둠|모듬|꿀|찹쌀|개성|한입|미니|믹스|매일)?(?:약과|한과|견과|빙과|청과|정과|생과|아이스빙과|강정과|수정과)$/u;
const ambiguousEnding = /(?:약과|한과|견과|안과|단과|성과)$/u;
// Every replacement is one UTF-16 unit. Split by these offsets in the original
// input so an unsplit name, its question and the buyer's answer keep their spelling.
const listPunctuation = (value: string) =>
  value
    .replace(/[ㆍᆞ・･•‧∙⋅]/gu, '·')
    .replace(/[，、､]/gu, ',')
    .replace(/[／∕⁄]/gu, '/')
    .replace(/＆/gu, '&')
    .replace(/＋/gu, '+');
// Ignore only a complete contact instruction. An unrecognised suffix can be
// what the buyer sells (상담 플랫폼, 문의 게시판 솔루션, 상담 1회 5만원).
const contactAddress =
  /(?:0\d{1,2}[-.\s]?\d{3,4}[-.\s]?\d{4}|1[568]\d{2}[-.\s]?\d{4}|[\w.+-]+@[\w.-]+\.[a-z]{2,})$/u;
const contactChannel =
  /^(?:(?:전화(?:번호)?|유선|문자|카톡|카카오톡|메일|이메일|온라인|채팅|dm)(?:채널)?(?:으로|로)?){1,2}/u;
const contactLabel = /^(?:문의(?:사항|처)?|연락처(?:문의)?|상담(?:문의)?)(?:은|는|을|를)?/u;
const contactEnding =
  /^(?:예약|신청|요망|필수|하기|하세요|바랍니다|부탁(?:드립니다|합니다|드려요)?|환영(?:합니다)?|가능(?:합니다|해요)?|(?:해)?주세요|주시면됩니다)?$/u;
function contactNote(name: string) {
  const text = basic(name).trim();
  const label = text.replace(contactAddress, '');
  const key = comparisonKey(label);
  if (label !== text && (!key || key === '상담센터' || !key.replace(contactChannel, ''))) return true;
  const via = key.replace(/^주문은/u, '');
  // Only a complete ordering instruction is a notice. A trailing item
  // such as ‘주문은 전화로만 받는 수제 가구’ is still a sale.
  const tail = via.startsWith('홈페이지에서')
    ? via.slice('홈페이지에서'.length)
    : via.replace(contactChannel, '');
  if (via !== tail) {
    if (via !== key && !tail) return true;
    if (/^(?:가능(?:합니다|해요)?|만?(?:주문을?)?받(?:습니다|아요|음|고있(?:습니다|어요)))$/u.test(tail))
      return true;
  }
  const head = key
    .replace(/^(?:가격|별도|도매|대량(?:구매|주문|(?=문의|상담))|무료|24시간)/u, '')
    .replace(contactChannel, '');
  if (!contactLabel.test(head)) return false;
  const instruction = head.replace(contactLabel, '');
  const rest = instruction.replace(contactChannel, '');
  if (rest !== instruction && /^진행(?:해요|합니다|됩니다|중)?$/u.test(rest)) return true;
  // Hours of operation differ from a billable duration such as 상담 60분.
  if (/^시간(?:\d{1,2}시부터\d{1,2}시(?:까지)?|\d{8})$/u.test(rest)) return true;
  const ending = rest.replace(/^24시간/u, '').replace(/^후(?:결제|진행|구매|견적)(?=가능|$)/u, '');
  return contactEnding.test(ending);
}

// Require the entire subject to be a restricted name. In particular, the
// last syllable of '미술 문의' is not a second product named '술'.
function subjectToConfirm(name: string, restricted: Set<string>, knownNames: Set<string>) {
  if (!restricted.size) return;
  const text = basic(name).replace(/[:()]/gu, ' ').trim();
  if (!/(?:문의|상담|연락처|@|\d)/u.test(text)) return;
  const subject = (part: string) => {
    const key = comparisonKey(part);
    if (knownNames.has(key)) return restricted.has(key) ? key : undefined;
    const bare = key.replace(/[은는도]$/u, '');
    if (bare && restricted.has(bare)) return bare;
  };
  const joined = /^([가-힣](?:은|는|도)?)(?:문의|상담)$/u.exec(text);
  if (joined) return subject(joined[1]);
  const words = text.split(/\s+/u);
  for (let i = 1; i < words.length; i++) {
    const left = words.slice(0, i).join(' ');
    const right = words.slice(i).join(' ');
    const first = subject(left);
    if (first && contactNote(right)) return first;
    const last = subject(right);
    if (last && contactNote(left)) return last;
  }
  if (words.length === 3 && !words[0].replace(contactChannel, '') && contactNote(words[2]))
    return subject(words[1]);
}
const salesSuffix = /\s*(?:판매|판매중|팝니다)$/;
// Match a whole notice, never a prefix of a sale such as '무료 배송 케이크'.
const offerNotice =
  /^(?:무료(?:추첨|증정)|(?:전국)?무료배송)(?:(?:행사|이벤트)(?:중|진행중)?)?(?:입니다|이에요|예요)?$/u;
const deliveryNotice =
  /^배송은(?:무료|착불|택배로?|\d+일(?:이내)?(?:소요(?:됩니다|돼요)?)?)(?:입니다|이에요|예요)?$/u;
// Match a heading in full. ‘배송 안내 문자 발송’ is an actual service.
const noticeHeading =
  /^(?:(?:상품|판매|주문|배송|결제|이용)(?:관련)?)?(?:안내|공지|알림|참고|유의|주의)(?:사항)?$/u;
const noSale = /(?:판매하지않|채팅은제공하지않)(?:습니다|아요|음|는다|고있(?:어요|습니다))?$|판매안함$/u;
const exceptFor = /(?:(?:이외에?|외에|말고|빼고)는?|이?외의?\s*(?:상품|제품|품목)(?:은|을)?)$/u;
// A second instruction can follow the end of a denial without a comma.
function denialEnd(text: string) {
  let key = '';
  for (const word of text.matchAll(/[^\s\p{P}]+/gu)) {
    key += comparisonKey(word[0]);
    if (noSale.test(key)) return word.index + word[0].length;
  }
}
// A spaced dash separates an item or heading from a denial. Treat it like
// a comma only there, keeping offsets into the buyer's original spelling.
function separateDenials(text: string) {
  return text.replace(/(?<=\s)[-–—](?=\s)/gu, (dash, index: number) => {
    const next = text.slice(index + 1).split(/[,·+&/\n]|\s(?:[-–—]|및)\s/u, 1)[0];
    return denialEnd(next) ? ',' : dash;
  });
}
type NoticeCatalog = {
  names: string[];
  registered: ReadonlySet<string>;
  products: Catalog['products'];
};

// A complete notice can still identify a sale: ‘의류 외에는 판매하지
// 않아요’ says the buyer sells 의류. Keep the original subject boundaries
// so ‘해외에는’ cannot invent a product named 해.
function saleStatement(text: string, { registered, products }: NoticeCatalog): { item?: string } | undefined {
  const key = comparisonKey(text);
  if (deliveryNotice.test(key) || (key.includes('배송') && offerNotice.test(key))) return {};
  const denial = noSale.exec(key);
  if (!denial || /[.!?。！？]\s*\S/u.test(text)) return;
  const phrase = text.replace(/\p{Cf}/gu, '');
  const index = phrase.lastIndexOf(denial[0].startsWith('판매') ? '판매' : '채팅');
  const subject = (index < 0 ? key.slice(0, denial.index) : phrase.slice(0, index)).trim();
  const exception = exceptFor.exec(subject);
  if (exception) {
    const before = subject.slice(0, exception.index);
    if (exception[0].startsWith('외') && /^[해국야실시교관역]$/u.test(before)) return {};
    let item = before.trim();
    // In ‘오이외에는’ the first 이 can belong to the catalog name.
    if (item === before && exception[0].startsWith('이외') && registered.has(comparisonKey(item + '이')))
      item += '이';
    if (exception[0].startsWith('빼고') && !registered.has(comparisonKey(item)))
      item = item.replace(/[을를]$/u, '').trim();
    if (!item || /^(?:그|이|저|그것|이것|기타)$/u.test(item)) return {};
    if (/\s$/u.test(before) || registered.has(comparisonKey(item))) return { item };
  }
  // Do not swallow an affirmative clause, e.g. ‘의류만 팔고 술은 판매하지 않습니다’.
  if (/(?:판매(?!용)|제공|취급|팝니다|팔(?:고|며|아요))/u.test(comparisonKey(subject))) return;
  // In ‘의류 술은 판매하지 않아요’ retain a separately registered
  // item, without splitting a multi-word subject such as ‘수제 케이크’.
  const noun = subject.replace(/[은는]$/u, '');
  // A keyword can mark the boundary of the *denied* item. It cannot
  // select a product, add an industry or establish a restriction.
  const isTerm = (key: string) =>
    registered.has(key) || products.some((p) => p.keywords?.some((word) => comparisonKey(word) === key));
  if (/\s/u.test(noun) && !isTerm(comparisonKey(noun))) {
    for (const space of noun.matchAll(/\s+/gu)) {
      const item = noun.slice(0, space.index);
      if (registered.has(comparisonKey(item)) && isTerm(comparisonKey(noun.slice(space.index))))
        return { item };
    }
  }
  return {};
}

// Treat punctuation inside a price, abbreviation or compound as part of the
// name. For a weak separator, look at its two neighbours, not the entire tail.
function listItemName(value: string, knownNames: Set<string>) {
  // A catalog name can itself end in 판매, e.g. 서적 판매.
  return knownNames.has(comparisonKey(value)) ? value : value.replace(salesSuffix, '').trim();
}
// Protect only the interior of a registered compound. A price, comment or
// sales suffix does not turn "음료·커피·차" into three items. "·술" outside
// that span is still a separate item. Keep punctuation in this comparison.
function catalogInterior(text: string, names: string[]) {
  const compact = (value: string) => basic(value).replace(/\s/gu, '');
  const source = compact(text);
  const positions = new Set<number>();
  for (const raw of names) {
    if (!/[,·+&/]|[와과및]\s/u.test(raw)) continue;
    const name = compact(raw);
    if (name.length < 3) continue;
    for (let at = source.indexOf(name); at >= 0; at = source.indexOf(name, at + 1)) {
      for (let i = at + 1; i < at + name.length - 1; i++) positions.add(i);
    }
  }
  return (index: number) => positions.size > 0 && positions.has(compact(text.slice(0, index)).length);
}
// Product parsing preserves prices, parentheses and ++ inside names. Here
// we only need to know whether *all* the text consists of notices.
// A separator can also be part of a contact (전화/카톡 문의, a+b@example.com).
function onlyNotices(source: string, catalog: NoticeCatalog) {
  const { names, registered } = catalog;
  const text = separateDenials(listPunctuation(source));
  const insideName = catalogInterior(text, names);
  const starts = [0];
  let itemStart = 0;
  let phraseStart = 0;
  const itemStarts = new Set([0]);
  const itemEnds = new Set<number>();
  let key = '';
  const recordItem = (end: number, separator = '') => {
    key += comparisonKey(text.slice(itemStart, end));
    itemEnds.add(key.length);
    key += comparisonKey(separator);
    itemStarts.add(key.length);
    itemStart = end + separator.length;
  };
  // Retain every possible end of a complete instruction. A greedy split
  // after '전화 상담' would leave '환영' in '전화 상담 환영 (문자 문의)'.
  const covered = (end: number, itemEnd: boolean) =>
    starts.some((start) => {
      const part = text.slice(start, end);
      if (itemEnd && start === itemStart && !meaningful(part)) {
        // '미정' is still a placeholder in parentheses. '서비스' can
        // qualify its own phrase, as in '전화 상담(서비스)'.
        const placeholder = comparisonKey(part);
        return (
          (placeholder !== '서비스' && placeholder !== '상품') || !meaningful(text.slice(phraseStart, end))
        );
      }
      // A negation cannot span a list boundary: ‘의류, 술은 판매하지 않아요’.
      const statement = start >= itemStart ? saleStatement(part, catalog) : undefined;
      const notice =
        contactNote(part) ||
        (statement && !statement.item) ||
        (itemEnd && start === itemStart && noticeHeading.test(comparisonKey(part)));
      return notice && !registered.has(comparisonKey(part)) && !hits(templates.chat, part).matched;
    });
  const boundaries =
    /[,·+&/\n;；]|[.!?。！？](?=[가-힣])|([\p{Ps}\p{Pe}\p{Pi}\p{Pf}<>|｜])|[와과](?=\s)|(?<=\s)(?:및|또는|혹은|그리고)(?=\s)|[^\S\n]+/gu;
  for (const match of text.matchAll(boundaries)) {
    const { index } = match;
    if (insideName(index)) continue;
    const [token, wrapper] = match;
    const next = index + token.length;
    const itemEnd = token === '\n' || token.trim() !== '';
    if (covered(index, itemEnd)) starts.unshift(next);
    if (itemEnd) {
      recordItem(index, token);
      if (!wrapper) phraseStart = next;
    }
  }
  if (!covered(text.length, true)) return false;
  recordItem(text.length);
  // A registered service takes precedence. Its name can span several
  // instructions, as in '전화 상담 (예약), 문자 문의'. Compare only
  // complete items, never a substring inside another product name.
  for (const name of registered) {
    if (!name || name.length > key.length) continue;
    for (let i = key.indexOf(name); i >= 0; i = key.indexOf(name, i + 1)) {
      if (itemStarts.has(i) && itemEnds.has(i + name.length) && meaningful(name)) return false;
    }
  }
  return true;
}

// ‘술 외에는 판매하지 않아요 카톡 문의’ still names 술. Only strip
// a remainder made entirely of notices, never another sale.
function statedItem(text: string, catalog: NoticeCatalog) {
  if (catalog.registered.has(comparisonKey(text))) return;
  const item = saleStatement(text, catalog)?.item;
  if (item) return item;
  const end = denialEnd(text);
  if (!end || end === text.length) return;
  const first = saleStatement(text.slice(0, end), catalog)?.item;
  if (first && onlyNotices(text.slice(end), catalog)) return first;
}

function splitProductList(
  source: string,
  text: string,
  {
    names,
    knownNames,
    restricted,
    restrictedIndustries,
    selected,
  }: {
    names: string[];
    knownNames: Set<string>;
    restricted: Set<string>;
    restrictedIndustries: Set<string>;
    selected?: Set<string>;
  },
) {
  const insideName = catalogInterior(text, names);
  const named = (key: string) => knownNames.has(key) || selected?.has(key);
  const cuts: { index: number; token: string }[] = [];
  let depth = 0;
  for (const match of text.matchAll(/[（(［\[【）)］\]】,·+&/\n]|(?:와|과)(?=\s)|(?<=\s)및(?=\s)/gu)) {
    const token = match[0];
    if ('（(［[【'.includes(token)) {
      depth++;
      continue;
    }
    if ('）)］]】'.includes(token)) {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth) continue;
    const i = match.index;
    if (insideName(i)) continue;
    const prev = text[i - 1] ?? '';
    const next = text[i + 1] ?? '';
    if (token === ',' && /\p{N}/u.test(prev) && /\p{N}/u.test(next)) continue;
    if (token === '+' && (prev === '+' || next === '+' || (/\p{N}/u.test(prev) && /\s/.test(next)))) continue;
    if (token === '/' && /(?:^|\s)a\s*$/i.test(text.slice(0, i)) && /^\s*s\b/i.test(text.slice(i + 1)))
      continue;
    if ((token === '과' || token === '와') && /[가-힣]/.test(prev)) {
      const hasFinal = (prev.charCodeAt(0) - 0xac00) % 28 !== 0;
      if (token === '와' && hasFinal) continue;
      const noun = comparisonKey(
        text
          .slice(0, i + 1)
          .split(/[\s,·+&/]/u)
          .at(-1)!,
      );
      // After a vowel the conjunction is 와, so 과 belongs to the noun (사과).
      const keepNoun =
        (token === '과' && !hasFinal) ||
        knownNames.has(noun) ||
        selected?.has(noun) ||
        nounEnding.test(noun) ||
        foodNoun.test(noun);
      if (keepNoun || ambiguousEnding.test(noun)) {
        // Keep '학과 강의' together. A standalone restricted '술' still needs
        // confirmation, even after a noun ending in 과.
        const right = text
          .slice(i + 1)
          .split(/[,·+&/\n]|(?:와|과)(?=\s)|(?<=\s)및(?=\s)/u, 1)[0]
          .trim();
        const key = comparisonKey(listItemName(right, knownNames));
        // The last word in '옷 수정과' also spells a drink. Two complete
        // catalog names give stronger evidence than that last word alone.
        const left = comparisonKey(text.slice((cuts.at(-1)?.index ?? -1) + 1, i));
        if (
          token === '과' &&
          hasFinal &&
          left.length >= noun.length &&
          named(left) &&
          named(key) &&
          !named(left + token)
        ) {
          cuts.push({ index: i, token });
          continue;
        }
        // Longer product names have a separate confirmation path. Industry
        // names, including multi-word ones, require an exact segment here.
        if (!restricted.has(key) || (key.length !== 1 && !restrictedIndustries.has(key))) continue;
        // Split at the space in '약과 술', never infer a sale of '약'.
        // In '치약과 술' and '원단과 술', 과 is the conjunction.
        if (keepNoun || noun.length === 2) {
          cuts.push({ index: i + 1, token: ' ' });
          continue;
        }
      }
    }
    cuts.push({ index: i, token });
  }
  const parts: string[] = [];
  let start = 0;
  for (const [pos, { index, token }] of cuts.entries()) {
    const left = source.slice(start, index).trim();
    const right = source.slice(index + 1, cuts[pos + 1]?.index).trim();
    const a = comparisonKey(listItemName(left, knownNames));
    const b = comparisonKey(listItemName(right, knownNames));
    if (token === '와' || token === '과' || token === '·' || token === '+') {
      const bothKnown = named(a) && named(b);
      const needsCheck = restricted.has(a) || restricted.has(b);
      const hasSelected = selected?.has(a) || (token !== '과' && selected?.has(b));
      const paid = hits(templates.chat, left).required.length || hits(templates.chat, right).required.length;
      // A registered right-hand sale alone cannot turn the end of an unknown
      // noun (e.g. 연구결과 발표 판매) into the conjunction 과.
      const listed =
        ((token === '와' || token === '과') && named(a) && /\s/.test(right)) ||
        (token === '와' && named(b) && salesSuffix.test(right));
      if (!bothKnown && !needsCheck && !hasSelected && !paid && !listed) continue;
    }
    if (
      '/&'.includes(token) &&
      !/\s/.test(text[index - 1] ?? '') &&
      !/\s/.test(text[index + 1] ?? '') &&
      !named(a) &&
      !named(b)
    )
      continue;
    if (left) parts.push(left);
    start = index + 1;
  }
  const last = source.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

// Examples/keywords only explain a buyer's explicit selection. Never use them
// to infer a product, displace an exact catalog entry or unconditionally block.
function unambiguousExamples(selected: Catalog['products'][number], products: Catalog['products']) {
  const terms = (p: Catalog['products'][number]) =>
    [...(p.examples ?? '').split(','), ...(p.keywords ?? [])].map(comparisonKey).filter(Boolean);
  const others = new Set(products.filter((p) => p.id !== selected.id).flatMap(terms));
  const unique = new Set(terms(selected).filter((word) => !others.has(word)));
  unique.add(comparisonKey(selected.name));
  return { unique, others };
}

export type ProductAssessment = ProductCheck & {
  blocked: Block[];
  black: boolean;
  blackQuestionIds?: string[];
  configurationError: boolean;
  consultOnly: boolean;
  groupIds: string[];
  productIds: string[];
  names: string[];
  decided: ProductAnswer[];
  matched: string[];
  evidence: {
    pgId: string;
    ruleId: string;
    revision: number;
    expressions: string[];
    exceptions: string[];
    applied: boolean;
  }[];
};
const soloPrompt = (name: string) => '실제로 판매하는 상품이 ‘' + name + '’에 해당하나요?';
function productQuestion(p: Catalog['products'][number], solo: boolean) {
  const q = yesNoQuestion(
    'product-' + p.id,
    solo ? soloPrompt(p.name) : '‘' + p.name + '’도 함께 판매하나요?',
    [p.name],
    [p.name + '은 판매하지 않', p.name + '는 판매하지 않', p.name + ' 판매 안 함'],
  );
  q.choices[0].productId = p.id;
  q.choices[0].requiredBy = [p.name + ' 판매'];
  return q;
}
function industryQuestion(group: Catalog['groups'][number], solo: boolean) {
  const q = yesNoQuestion(
    'listed-group-' + group.id,
    solo ? soloPrompt(group.name) : '‘' + group.name + '’ 업종의 상품도 함께 판매하나요?',
    [],
  );
  q.choices[0].requiredBy = [group.name + ' 판매'];
  return q;
}

const repeat =
  '고객이 결제하면 무엇을 받는지 적어 주세요. 상담을 판매한다면 ‘전화 상담 1회’처럼 적어 주세요.';
export function assessProducts(
  input: ProductFacts,
  catalog: Catalog,
  policies: PgRules[],
  date: string,
): ProductAssessment {
  const out: ProductAssessment = {
    questions: [],
    blocked: [],
    black: false,
    configurationError: false,
    consultOnly: false,
    groupIds: [],
    productIds: [],
    names: [],
    decided: [],
    matched: [],
    evidence: [],
  };
  // Older requests can have an industry and no product. A supplement is
  // private, and must go through the exact same checks as an initial entry.
  const catalogNames = [...catalog.products, ...catalog.groups].map((p) => listPunctuation(p.name));
  const knownNames = new Set(catalogNames.map(comparisonKey));
  const manual = input.productOrigin === 'manual' && catalog.products.find((p) => p.id === input.productId);
  const manualExamples = manual ? unambiguousExamples(manual, catalog.products) : undefined;
  // A notice alone cannot answer what the customer pays for.
  // Preserve registered services and examples such as '전화 상담'.
  const registered = manualExamples ? new Set([...knownNames, ...manualExamples.unique]) : knownNames;
  const notices = { names: catalogNames, registered, products: catalog.products };
  const describesSale = (text: string) =>
    meaningful(text) && (registered.has(comparisonKey(text)) || !onlyNotices(text, notices));
  const manualSale = manual && meaningful(manual.name) && !genericChat(manual.name);
  const needsName = !meaningful(input.mainProducts) || (!manualSale && !describesSale(input.mainProducts));
  if (needsName) {
    const field: QuestionDefinition = {
      key: 'product-name',
      prompt: '고객이 결제하면 무엇을 받나요?',
      multi: false,
      choices: [{ id: 'name', label: '실제 판매하는 상품이나 서비스', detail: true }],
      triggers: [],
      exceptions: [],
    };
    const id = questionId(field, input);
    const answers = input.productAnswers?.filter((a) => a.questionId === id) ?? [];
    const choices = answers[0]?.choices ?? [];
    const name = choices[0]?.detail?.trim();
    if (
      answers.length !== 1 ||
      choices.length !== 1 ||
      choices[0].id !== 'name' ||
      !name ||
      name.length > 100 ||
      !describesSale(name)
    ) {
      out.questions.push({
        id,
        prompt: field.prompt,
        multi: false,
        choices: field.choices,
        ...(answers.length && { error: repeat }),
      });
      return out;
    }
    out.decided.push({ questionId: id, choices: [{ id: 'name', detail: name }] });
    input = { ...input, mainProducts: name };
  }
  const questionLimit = 40 - out.decided.length;
  const active = policies.flatMap((p) =>
    p.rules.filter((r) => effective(r, date)).map((rule) => ({ rule, pgId: p.pgId })),
  );
  const products = new Map(catalog.products.map((p) => [p.id, p]));
  const groups = new Map(catalog.groups.map((g) => [g.id, g]));
  if (active.some(({ rule }) => ruleProblem(rule, catalog))) {
    out.configurationError = true;
    return out;
  }
  if (
    (input.productId && !products.has(input.productId)) ||
    (input.industryGroupId && !groups.has(input.industryGroupId)) ||
    (input.productId &&
      input.industryGroupId &&
      products.get(input.productId)?.groupId !== input.industryGroupId)
  ) {
    out.error = '상품과 연결된 업종이 바뀌었어요. 판매 상품을 다시 선택해 주세요.';
    return out;
  }
  const raw = [...new Set([input.mainProducts, input.customIndustryName].filter((s): s is string => !!s))];
  const explicitProducts = new Set<string>();
  const explicitGroups = new Set<string>();
  const original = products.get(input.productId ?? '');
  const rawHits = hits(templates.chat, input.mainProducts);
  const inferred =
    input.productOrigin === 'auto' ||
    input.productOrigin === 'analysis' ||
    (!!original && input.productOrigin !== 'manual');
  const inferredGroup = input.industryGroupId ?? original?.groupId;
  const answers = input.productAnswers ?? [];
  const savedIds = new Set(answers.map((a) => a.questionId));
  const answered = (q: QuestionDefinition) => savedIds.size > 0 && savedIds.has(questionId(q, input));
  const inferredName = original?.name ?? groups.get(inferredGroup ?? '')?.name;
  const selection =
    inferred && inferredName && !rawHits.matched
      ? yesNoQuestion('group-' + (inferredGroup ?? original?.id), soloPrompt(inferredName), [])
      : undefined;
  if (original && selection) selection.choices[0].productId = original.id;
  const correctedSelection = selection && answered(selection);
  const guardedSelection =
    inferred &&
    (correctedSelection ||
      !!groups.get(inferredGroup ?? '')?.black ||
      active.some(
        ({ rule }) =>
          !rule.question &&
          ((rule.target === 'product' && rule.targetId === original?.id) ||
            (rule.target === 'industry' && rule.targetId === inferredGroup)),
      ));
  const askFirst = (rawHits.matched && input.productOrigin !== 'manual') || guardedSelection;
  const selected = new Set<string>();
  const titles = new Set<string>();
  const unresolved = new Set<string>();
  // Keep the question that introduced a restricted selection. Only the buyer's
  // own visible question IDs may be used for correction, never the rule data.
  const sources = new Map<string, string>();
  const trackGroup = (groupId: string, question?: string) => {
    if (question && !explicitGroups.has(groupId)) sources.set('industry/' + groupId, question);
    explicitGroups.add(groupId);
    if (groups.get(groupId)?.black) {
      out.black = true;
      if (question) (out.blackQuestionIds ??= []).push(question);
    }
  };
  const trackProduct = (p: Catalog['products'][number], question?: string) => {
    if (question && !explicitProducts.has(p.id)) sources.set('product/' + p.id, question);
    explicitProducts.add(p.id);
    if (p.groupId) trackGroup(p.groupId, question);
  };
  function registerName(value: string, question?: string) {
    const key = comparisonKey(value);
    let linked = false;
    for (const p of catalog.products)
      if (comparisonKey(p.name) === key) {
        trackProduct(p, question);
        if (p.groupId) linked = true;
      }
    for (const g of catalog.groups)
      if (comparisonKey(g.name) === key) {
        trackGroup(g.id, question);
        linked = true;
      }
    return linked;
  }
  // A generic word or a guessed product alone is not proof of a prohibited sale.
  for (const value of raw) if (!genericChat(value)) registerName(value);
  // A conjunction can name two different products even when the search UI
  // selected just one. Match complete segments, never arbitrary substrings.
  const restrictedGroups = new Set(catalog.groups.filter((g) => g.black).map((g) => g.id));
  const restrictedProducts = new Set<string>();
  for (const { rule } of active) {
    if (rule.target === 'industry') restrictedGroups.add(rule.targetId!);
    if (rule.target === 'product') restrictedProducts.add(rule.targetId!);
  }
  const restrictedIndustries = new Set(
    catalog.groups.filter((g) => restrictedGroups.has(g.id)).map((g) => comparisonKey(g.name)),
  );
  const restrictedNames = new Set(restrictedIndustries);
  for (const p of catalog.products)
    if (restrictedProducts.has(p.id) || (p.groupId && restrictedGroups.has(p.groupId)))
      restrictedNames.add(comparisonKey(p.name));
  // A buyer's answer to a built-in product question describes the sale
  // across routes. Reconstruct its identity from this catalog and input,
  // without importing another PG's rules or asking unrelated questions.
  if (correctedSelection && inferredName) restrictedNames.add(comparisonKey(inferredName));
  // The prompt only changes from “sell X?” to “also sell X?” as the
  // number of candidates changes. Reuse the exact variant the buyer saw.
  const recalledProducts = new Map<string, QuestionDefinition>();
  const recalledGroups = new Map<string, QuestionDefinition>();
  if (savedIds.size) {
    const descriptions = [...raw, ...answers.flatMap((a) => a.choices.map((c) => c.detail ?? ''))].map(
      comparisonKey,
    );
    const mentioned = (key: string) => descriptions.some((text) => text.includes(key));
    for (const product of catalog.products) {
      const key = comparisonKey(product.name);
      if (!mentioned(key)) continue;
      const saved = [productQuestion(product, true), productQuestion(product, false)].find(answered);
      if (saved) {
        restrictedNames.add(key);
        recalledProducts.set(product.id, saved);
      }
    }
    for (const group of catalog.groups) {
      const key = comparisonKey(group.name);
      if (!mentioned(key)) continue;
      const saved = [industryQuestion(group, true), industryQuestion(group, false)].find(answered);
      if (saved) {
        recalledGroups.set(group.id, saved);
        restrictedIndustries.add(key);
        restrictedNames.add(key);
      }
    }
  }
  const soleMention = new Map<string, string>();
  const productsToConfirm = new Set<string>();
  const groupsToConfirm = new Map<string, QuestionDefinition>();
  const registerSegments = (source: string, origin: 'main' | 'detail') => {
    const originalList = listPunctuation(source);
    let text = separateDenials(originalList);
    const separated = originalList !== text;
    if (knownNames.has(comparisonKey(text))) return;
    // A single item with placeholders such as '전화 상담 | 미정' still
    // identifies that item. Leave ordinary descriptions with bars intact.
    if (/[|｜;；]/u.test(text) && text.split(/[|｜;；]/u).filter(meaningful).length === 1)
      text = text.replace(/[|｜;；]/gu, ',');
    const list = /[,·+&/\n]|[와과및]\s/u.test(text);
    if (!list && !statedItem(text, notices) && !subjectToConfirm(text, restrictedNames, knownNames)) return;
    const examples = original?.groupId && origin === 'main' ? manualExamples : undefined;
    const segments = splitProductList(source, text, {
      names: catalogNames,
      knownNames,
      restricted: restrictedNames,
      restrictedIndustries,
      selected: examples?.unique,
    });
    // A direct listing outranks an indirect mention of the same product, in either order.
    const items = new Map<string, { name: string; needsConfirmation: boolean; extracted?: boolean }>();
    for (const segment of segments) {
      const rawName = listItemName(segment, knownNames);
      const item = statedItem(rawName, notices);
      const name = item ?? rawName;
      const key = comparisonKey(name);
      if (item && restrictedNames.has(key)) {
        if (!items.has(key)) items.set(key, { name, needsConfirmation: true });
        continue;
      }
      if (!knownNames.has(key) && !examples?.unique.has(key)) {
        const subject = subjectToConfirm(name, restrictedNames, knownNames);
        if (subject) {
          if (!items.has(subject)) items.set(subject, { name: subject, needsConfirmation: true });
          continue;
        }
        // Chat exceptions only suppress the chat question. A whole contact
        // instruction can be omitted, but 'ChatGPT 이용권' is still a sale.
        if (!describesSale(name) || offerNotice.test(key)) continue;
      }
      if (
        (!item && segments.length < 2) ||
        !meaningful(name) ||
        genericChat(name) ||
        hits(templates.chat, name).matched
      )
        continue;
      if (!items.has(key) || items.get(key)?.needsConfirmation)
        items.set(key, { name, needsConfirmation: false, extracted: !!item });
    }
    if (!items.size) return;
    let explained = 0;
    let unlisted = '';
    for (const [key, { name, needsConfirmation, extracted }] of items) {
      const product = catalog.products.find((p) => comparisonKey(p.name) === key);
      const group = catalog.groups.find((g) => comparisonKey(g.name) === key);
      // A note or a duplicate does not add another sale to the main input.
      // In an answer, the remaining item is itself the additional sale.
      if (origin === 'main' && items.size === 1 && !product && !group && !rawHits.matched) {
        // Save the stated item, not the entire notice, without adding a
        // second industry to a single unregistered sale.
        if (extracted || separated) titles.add(name);
        continue;
      }
      if (needsConfirmation) {
        if (items.size === 1) soleMention.set(source, key);
        // Let the existing selection question handle a guessed product. Its
        // negative answer must also discard the inferred industry.
        if (
          guardedSelection &&
          !rawHits.matched &&
          (original ? product?.id === original.id : group?.id === inferredGroup)
        )
          continue;
      }
      // A listed name still needs confirmation. Keep exact matches even when
      // a product is too short for substring matching or only the group exists.
      if (product && (needsConfirmation || (product.groupId && groups.get(product.groupId)?.black))) {
        productsToConfirm.add(product.id);
        continue;
      }
      if (group && (group.black || needsConfirmation)) {
        const q =
          recalledGroups.get(group.id) ??
          industryQuestion(
            group,
            needsConfirmation && items.size === 1 && !original && !input.industryGroupId,
          );
        if (!groupsToConfirm.has(group.id)) groupsToConfirm.set(group.id, q);
        continue;
      }
      if (product) {
        trackProduct(product);
        if (examples && product.id === original?.id) explained++;
      } else if (group) trackGroup(group.id);
      if (!product?.groupId && !group) {
        if (!product && examples?.unique.has(key)) explained++;
        else {
          unresolved.add(key);
          if (!product && examples && !examples.others.has(key)) unlisted = name;
        }
      }
      titles.add(product?.name ?? group?.name ?? name);
    }
    // One unknown item alongside the selected name or its unique examples.
    // Placeholders, repetition and contact details are not additional items.
    if (original && unlisted && explained > 0 && explained === items.size - 1 && !rawHits.matched) {
      const prompt = '‘' + unlisted + '’도 ‘' + original.name + '’에 해당하나요?';
      return {
        itemCheck: {
          key: comparisonKey(unlisted),
          question: yesNoQuestion(
            'item-of-' + original.id,
            prompt.length <= 160 ? prompt : '적어 주신 상품이 모두 ‘' + original.name + '’에 해당하나요?',
            [],
          ),
        },
      };
    }
    return { itemCheck: undefined };
  };
  const itemCheck = registerSegments(input.mainProducts, 'main')?.itemCheck;
  if (original && !askFirst) trackProduct(original);
  if (input.industryGroupId && !askFirst) trackGroup(input.industryGroupId);
  if (out.black) {
    out.groupIds = [...explicitGroups];
    return out;
  }
  // Several PGs can share the same question while using different expressions.
  // Retain only aliases actually present outside each definition's exceptions.
  const questions = new Map<
    string,
    { q: QuestionDefinition; required: Set<string>; aliases: Map<string, Set<string>> }
  >();
  const attach = (q: QuestionDefinition, force = false) => {
    const id = questionId(q, input);
    const found = raw.map((t) => hits(q, t));
    if (!force && !found.some((h) => h.matched)) return;
    const item = questions.get(id) ?? {
      q,
      required: new Set<string>(),
      aliases: new Map<string, Set<string>>(),
    };
    for (const hit of found) for (const c of hit.required) item.required.add(c);
    for (const choice of q.choices) {
      if (!choice.requiredBy?.length || choice.productId) continue;
      const names = item.aliases.get(choice.id) ?? new Set<string>();
      for (const word of choice.requiredBy) {
        const key = comparisonKey(word);
        if (!knownNames.has(key)) continue;
        if (
          (original && input.productOrigin === 'manual' && comparisonKey(original.name) === key) ||
          raw.some((text) => includesWord(text, stripped(text, q.exceptions), word))
        )
          names.add(key);
      }
      item.aliases.set(choice.id, names);
    }
    questions.set(id, item);
  };
  if (itemCheck) attach(itemCheck.question, true);
  const applies = (rule: EligibilityRule) =>
    rule.target === 'question' ||
    (rule.target === 'industry' ? explicitGroups.has(rule.targetId!) : explicitProducts.has(rule.targetId!));
  const matchesRule = (rule: EligibilityRule) => {
    if (!applies(rule)) return false;
    const q = rule.question;
    if (!q) return true;
    if (raw.some((t) => hits(q, t).matched)) return true;
    if (rule.target === 'question') {
      // The built-in chat question is asked even without a PG trigger. An
      // explicit answer also applies to the identical rule unless the PG has
      // exempted that phrase. Never carry a choice across different meanings.
      return (
        q.key === 'chat' &&
        sameQuestion(q, templates.chat) &&
        raw.some(
          (text) =>
            hits({ ...templates.chat, exceptions: [...templates.chat.exceptions, ...q.exceptions] }, text)
              .matched,
        )
      );
    }
    return !raw.some((t) => q.exceptions.some((w) => includesWord(t, comparisonKey(t), w)));
  };
  const addChat = () => {
    if (
      !active.some(
        ({ rule }) =>
          rule.question?.key === 'chat' && !sameQuestion(rule.question, templates.chat) && matchesRule(rule),
      )
    )
      attach(templates.chat);
  };
  addChat();
  const confirmSelection =
    guardedSelection &&
    !rawHits.matched &&
    !(original && (explicitProducts.has(original.id) || productsToConfirm.has(original.id))) &&
    !(
      inferredGroup &&
      !original &&
      (explicitGroups.has(inferredGroup) || groupsToConfirm.has(inferredGroup))
    );
  if (confirmSelection && selection) attach(selection, true);
  const discover = () => {
    for (const { rule } of active) if (rule.question && matchesRule(rule)) attach(rule.question, true);
    for (const question of groupsToConfirm.values()) attach(question, true);
    // Only exact registered names or explicit answers can block. A name inside a
    // sentence asks for confirmation instead, even if another industry was selected.
    for (const p of catalog.products) {
      if (
        explicitProducts.has(p.id) ||
        (comparisonKey(p.name).length < 2 && !productsToConfirm.has(p.id)) ||
        genericChat(p.name) ||
        (confirmSelection && original?.id === p.id)
      )
        continue;
      const restricted = restrictedProducts.has(p.id) || (p.groupId && restrictedGroups.has(p.groupId));
      if (!restricted && !recalledProducts.has(p.id)) continue;
      if (hits(templates.chat, p.name).matched && rawHits.matched) continue;
      const solo =
        !original && !input.industryGroupId && [...soleMention.values()].includes(comparisonKey(p.name));
      attach(recalledProducts.get(p.id) ?? productQuestion(p, solo));
    }
  };
  discover();
  const responses = new Map<string, ProductAnswer>();
  const invalid = new Map<string, string>();
  const visited = new Set<string>();
  // Resolve only reachable questions. A direct answer may introduce another
  // product/question, never a free-standing choice supplied by the client.
  for (const [key, { q, required, aliases }] of questions) {
    if (questions.size > questionLimit) {
      out.configurationError = true;
      return out;
    }
    const known =
      q.period &&
      questions.size === 1 &&
      explicitProducts.size <= 1 &&
      explicitGroups.size <= 1 &&
      !unresolved.size
        ? periodChoice(input, q.period)
        : undefined;
    const answer: ProductAnswer | undefined = known
      ? { questionId: key, choices: [{ id: known }] }
      : answers.find((a) => a.questionId === key);
    if (!answer) continue;
    const ids = new Set(answer.choices.map((c) => c.id));
    if (
      (!known && answers.filter((a) => a.questionId === key).length !== 1) ||
      ids.size !== answer.choices.length ||
      !ids.size ||
      (!q.multi && ids.size !== 1) ||
      answer.choices.some((c) => !q.choices.some((option) => option.id === c.id))
    ) {
      invalid.set(key, '해당하는 항목을 다시 골라 주세요.');
      continue;
    }
    for (const picked of answer.choices) {
      const option = q.choices.find((c) => c.id === picked.id)!;
      const detail = picked.detail?.trim();
      if (picked.id === 'yes') {
        if (itemCheck?.question === q) unresolved.delete(itemCheck.key);
        for (const [groupId, question] of groupsToConfirm) {
          if (q === question) trackGroup(groupId, key);
        }
      }
      if (confirmSelection && q.key === 'group-' + (inferredGroup ?? original?.id)) {
        if (picked.id === 'yes' && inferredGroup) trackGroup(inferredGroup, key);
        if (picked.id === 'no' && !titles.size && !soleMention.has(input.mainProducts))
          titles.add(input.mainProducts);
      }
      if (option.detail) {
        if (!detail || !describesSale(detail)) {
          invalid.set(key, repeat);
          continue;
        }
        const repeated = hits(q, detail);
        if (repeated.matched) {
          const mentioned = q.choices.filter((c) => !c.detail && repeated.required.includes(c.id));
          const choice = mentioned.find((c) => !ids.has(c.id)) ?? mentioned[0];
          if (choice) {
            const guidance = ids.has(choice.id)
              ? '‘' + choice.label + '’ 보기를 이미 골랐어요.'
              : '‘' + choice.label + '’ 보기를 골라 주세요.';
            const extra = q.multi ? ' 다른 상품이 없다면 ‘' + option.label + '’ 선택을 해제해 주세요.' : '';
            invalid.set(key, guidance + extra);
          } else {
            invalid.set(key, '앞에서 확인한 항목은 빼고 다른 상품이나 서비스의 이름만 적어 주세요.');
          }
          continue;
        }
        raw.push(detail);
        if (registerName(detail, key)) titles.add(detail);
        else if (!registerSegments(detail, 'detail')) {
          // Unsplit free text is one unclassified sale. A parsed list already
          // recorded each item, including any awaiting confirmation.
          titles.add(detail);
          unresolved.add(comparisonKey(detail));
        }
      } else if (detail) {
        invalid.set(key, '선택한 상품을 다시 확인해 주세요.');
      } else if (option.productId) {
        const p = products.get(option.productId);
        if (!p) {
          out.configurationError = true;
          return out;
        }
        trackProduct(p, key);
        titles.add(p.name);
        raw.push(p.name);
        if (!p.groupId) unresolved.add(p.id);
      } else if (q.multi) {
        const matched = aliases.get(option.id);
        if (matched?.size) {
          for (const name of matched) {
            const registered =
              catalog.products.find((p) => comparisonKey(p.name) === name) ??
              catalog.groups.find((g) => comparisonKey(g.name) === name);
            if (registered) {
              titles.add(registered.name);
              if (!registerName(registered.name, key)) unresolved.add(registered.id);
            }
          }
        } else {
          titles.add(option.label);
          if (!registerName(option.label, key)) unresolved.add(option.id);
        }
      }
      selected.add(key + '/' + option.id);
    }
    if ([...required].some((x) => !ids.has(x)))
      invalid.set(key, '함께 판매하는 상품을 모두 고르거나 처음 적은 내용을 수정해 주세요.');
    visited.add(key);
    responses.set(key, answer);
    discover();
    addChat();
  }
  for (const [key, { q, required }] of questions) {
    const answer = responses.get(key);
    if (answer && [...required].some((x) => !selected.has(key + '/' + x)))
      invalid.set(key, '결제하는 상품을 모두 확인해 주세요.');
    if (answer && !invalid.has(key)) out.decided.push(answer);
    if (!visited.has(key) || invalid.has(key))
      out.questions.push({
        id: key,
        prompt: q.prompt,
        multi: q.multi,
        choices: q.choices.map(({ id, label, detail }) => ({
          id,
          label,
          ...(detail ? { detail: true } : {}),
        })),
        ...(invalid.has(key) ? { error: invalid.get(key) } : {}),
      });
  }
  if (questions.size > questionLimit) {
    out.configurationError = true;
    return out;
  }
  if (
    askFirst &&
    rawHits.required.length &&
    original &&
    !genericChat(original.name) &&
    !groups.get(original.groupId ?? '')?.black &&
    comparisonKey(input.mainProducts).includes(comparisonKey(original.name))
  ) {
    trackProduct(original);
    titles.add(original.name);
  }
  out.groupIds = [...explicitGroups];
  out.productIds = [...explicitProducts];
  // Without a replacement sale, a rejected guess or an indirect mention
  // cannot restore the original industry or qualify for direct applications.
  const noConfirmedSale =
    !out.questions.length &&
    !explicitGroups.size &&
    !explicitProducts.size &&
    !titles.size &&
    ((guardedSelection && !rawHits.matched) ||
      soleMention.size > 0 ||
      productsToConfirm.size > 0 ||
      groupsToConfirm.size > 0);
  out.names = (needsName && !titles.size) || noConfirmedSale ? [input.mainProducts] : [...titles];
  out.consultOnly =
    noConfirmedSale ||
    explicitGroups.size > 1 ||
    (unresolved.size > 0 && explicitGroups.size + unresolved.size > 1);
  if (out.black) {
    out.questions = [];
    return out;
  }
  if (out.questions.length) return out;
  for (const { rule, pgId } of active) {
    const q = rule.question;
    const applied = matchesRule(rule);
    const found = (words: string[]) =>
      words.filter((w) => raw.some((t) => includesWord(t, comparisonKey(t), w)));
    const expressions = q ? found([...q.triggers, ...q.choices.flatMap((c) => c.requiredBy ?? [])]) : [];
    const exceptions = q ? found(q.exceptions) : [];
    if (applied || exceptions.length)
      out.evidence.push({ pgId, ruleId: rule.id, revision: rule.revision, expressions, exceptions, applied });
    if (!applied) continue;
    const question = q ? questionId(q, input) : sources.get(rule.target + '/' + rule.targetId);
    if (q && (!question || !responses.has(question))) continue;
    out.matched.push(rule.id);
    if (q && !rule.disallow.some((x) => selected.has(question + '/' + x))) continue;
    out.blocked.push({
      pgId,
      channels: rule.channels,
      ruleId: rule.id,
      revision: rule.revision,
      ...(question && { questionId: question }),
    });
  }
  return out;
}

export function allowsProduct(
  result: ProductAssessment,
  pgId: string,
  channel: Channel,
  partnerInstant = false,
) {
  return (
    !result.error &&
    !result.black &&
    !result.configurationError &&
    !result.questions.length &&
    (!result.consultOnly || channel === 'consult') &&
    !result.blocked.some(
      (b) =>
        b.pgId === pgId &&
        (b.channels.includes(channel) ||
          (channel === 'instant' && partnerInstant && b.channels.includes('signup'))),
    )
  );
}

export function kstDay(now = new Date()) {
  return new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);
}
