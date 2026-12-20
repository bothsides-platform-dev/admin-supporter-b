import { checkSample, type Draft } from '@/lib/eligibility-editor';
import {
  comparisonKey,
  ruleProblem,
  sameQuestion,
  templates,
  type Catalog,
  type QuestionDefinition,
} from '@/lib/product-eligibility';

export const lists = ['triggers', 'exceptions'] as const;
export type List = (typeof lists)[number];
export const names = { triggers: '등록 표현', exceptions: '예외 표현' };
export const limit = 60;

export function additions(q: QuestionDefinition, list: List, text: string) {
  const words = text
    .split(/[,，\r\n]/)
    .map((word) => word.trim())
    .filter(Boolean);
  if (!words.length || words.some((word) => !comparisonKey(word) || word.length > 80))
    return { error: '표현마다 글자나 숫자를 포함해 80자 이내로 입력해 주세요.' } as const;

  const other = list === 'triggers' ? 'exceptions' : 'triggers';
  const conflicts = new Set(q[other].map(comparisonKey));
  const required = new Set(q.choices.flatMap((c) => c.requiredBy ?? []).map(comparisonKey));
  const seen = new Set(q[list].map(comparisonKey));
  const added: string[] = [];
  for (const word of words) {
    const key = comparisonKey(word);
    if (conflicts.has(key))
      return {
        error: '‘' + word + '’은 ' + names[other] + '에 있어요. 먼저 그 목록에서 삭제해 주세요.',
      } as const;
    if (list === 'exceptions' && required.has(key))
      return { error: '‘' + word + '’은 보기에서 필수 답변 표현으로 사용하고 있어요.' } as const;
    if (!seen.has(key)) added.push(word);
    seen.add(key);
  }
  if (!added.length)
    return { error: '이미 등록된 표현이에요. 대소문자, 공백, 기호가 달라도 같은 표현으로 봐요.' } as const;
  const room = limit - q[list].length;
  if (added.length > room)
    return { error: '최대 ' + limit + '개까지 등록할 수 있어요. 남은 자리는 ' + room + '개예요.' } as const;
  return { added, duplicates: words.length - added.length } as const;
}

// Only the first buyer step is simulated. The full preview handles answers and PG exclusion.
export function detect(draft: Draft, pgId: string, catalog: Catalog, mainProducts: string) {
  const q = draft.rule.question;
  const issue = ruleProblem(draft.rule, catalog);
  if (issue || !q?.prompt.trim() || !draft.rule.starts)
    return { label: '확인 필요', detail: issue ?? '질문과 시작일을 확인해 주세요.' };
  const result = checkSample(draft, pgId, catalog, { mainProducts });
  if (result.configurationError || result.error)
    return { label: '확인 필요', detail: result.error ?? '질문과 판정 기준을 확인해 주세요.' };
  if (result.black) return { label: '제한 업종', detail: '적용 전후 확인에서 업종을 확인해 주세요.' };
  const match = result.questions.find(
    (item) =>
      item.prompt === q.prompt &&
      item.multi === q.multi &&
      item.choices.length === q.choices.length &&
      item.choices.every((c, i) => c.id === q.choices[i].id && c.label === q.choices[i].label),
  );
  if (match && draft.rule.target === 'question' && sameQuestion(q, templates.chat)) {
    // A different product in a longer sentence can still trigger this rule.
    const key = comparisonKey(mainProducts);
    const exact = (word: string) => comparisonKey(word) === key;
    if (mainProducts.length <= 100 && q.exceptions.some(exact))
      return {
        label: '공통 질문 표시',
        detail: '기본 대화 질문은 표시되지만 이 구절만으로는 해당 PG사를 제외하지 않아요.',
      };
    if (templates.chat.triggers.some(exact) && !q.triggers.some(exact))
      return {
        label: '질문 표시',
        detail: '기본 대화 질문은 태그를 지워도 표시돼요. 이 PG사에서 건너뛸 구절은 예외 표현에 넣어 주세요.',
      };
  }
  if (match) return { label: '질문 표시', detail: match.prompt };
  if (result.questions.length) return { label: '상품 재확인', detail: result.questions[0].prompt };
  return { label: '질문 없음', detail: '이 항목의 확인 질문이 표시되지 않아요.' };
}
