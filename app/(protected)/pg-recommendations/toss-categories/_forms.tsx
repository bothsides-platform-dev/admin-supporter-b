import { redirect } from 'next/navigation';
import { actionDb } from '@/lib/server/actions/auth/_shared';
import { saveTossProductCategoryAction } from '@/lib/server/actions/admin/tossProductCategories';
import {
  TOSS_CHOICE_FIELDS, tossOriginal,
  type TossCategoryOptions, type TossChoice, type TossProductCategoryRow,
} from '@/lib/toss-product-categories';
import { inputClass, primaryButtonClass } from '../_forms';

// 토스 상품 분류의 목록·수정 화면이 함께 쓰는 폼과 안내.

export const TOSS_CATEGORIES_PATH = '/pg-recommendations/toss-categories';
const NEW_GROUP = '__new__';

export const TOSS_CATEGORY_ERRORS: Record<string, string> = {
  INVALID_INPUT: '입력한 내용을 확인해주세요. 이름(60자)·새 묶음 코드(영문 대문자로 시작하는 2~16자)·검색어(40개, 각 40자)·설명과 안내문(500자)·표시 순서를 다시 봐주세요.',
  CATEGORY_NOT_FOUND: '해당 분류를 찾을 수 없어요. 다른 사람이 먼저 지웠을 수 있으니 목록에서 다시 확인해주세요.',
  GROUP_NOT_FOUND: '고른 묶음을 찾을 수 없어요. 새로고침 후 다시 골라주세요.',
  DUPLICATE_GROUP_CODE: '같은 코드의 묶음이 이미 있어요. 목록에서 그 묶음을 고르거나 다른 코드를 적어주세요.',
  INVALID_CHOICE: '고른 구분 값이 목록에 없어요. 새로고침 후 다시 골라주세요.',
  DUPLICATE_CATEGORY_CODE: '같은 순간에 같은 묶음에 분류가 추가됐어요. 다시 저장하면 다음 번호를 받아요.',
};

/** 오류를 보여줄 화면. 수정 중인 분류가 사라졌으면 그 화면은 404라 목록으로 보낸다. */
export const errorPath = (id: string | undefined, error: string) =>
  id && error !== 'CATEGORY_NOT_FOUND' ? `${TOSS_CATEGORIES_PATH}/${id}` : TOSS_CATEGORIES_PATH;

/** 추가는 목록에서, 수정은 그 분류의 화면에서 한다. 저장하면 그 분류의 화면으로 간다(오류는 폼이 있던 화면으로). */
async function save(form: FormData) {
  'use server';
  const id = form.get('id');
  const existingId = typeof id === 'string' && id ? id : undefined;
  const group = String(form.get('groupCode') ?? '');
  const isNewGroup = group === NEW_GROUP;
  const choice = (name: string) => String(form.get(name) ?? '') || null;
  const result = await saveTossProductCategoryAction(actionDb(), {
    id: existingId,
    originName: String(form.get('originName') ?? ''),
    groupCode: isNewGroup ? String(form.get('newGroupCode') ?? '') : group,
    ...(isNewGroup ? { newGroupName: String(form.get('newGroupName') ?? '') } : {}),
    keywords: String(form.get('keywords') ?? '').split(',').map(value => value.trim()).filter(Boolean),
    description: String(form.get('description') ?? ''),
    disclaimer: String(form.get('disclaimer') ?? ''),
    cautionCode: choice('cautionCode'),
    shapeCode: choice('shapeCode'),
    wirelessCode: choice('wirelessCode'),
    liquidityCode: choice('liquidityCode'),
    sortOrder: Number(form.get('sortOrder')),
  });
  if (!result.ok) redirect(`${errorPath(existingId, result.error)}?error=${encodeURIComponent(result.error)}`);
  redirect(`${TOSS_CATEGORIES_PATH}/${result.id}?saved=1${existingId ? '' : '&created=1'}`);
}

const choiceLabel = (choice: TossChoice) => `${choice.name} (${choice.code})`;

export function TossCategoryForm({ row, options, nextOrder }: { row?: TossProductCategoryRow; options: TossCategoryOptions; nextOrder: number }) {
  const prefix = row?.id ?? 'new';
  return <form action={save} className="grid gap-3 sm:grid-cols-2">
    {row && <input type="hidden" name="id" value={row.id} />}
    <label className="space-y-1 text-body-small" htmlFor={`${prefix}-name`}><span className="block">이름</span>
      <input id={`${prefix}-name`} name="originName" required maxLength={60} defaultValue={row?.originName ?? ''} className={inputClass} />
    </label>
    <label className="space-y-1 text-body-small" htmlFor={`${prefix}-group`}><span className="block">묶음</span>
      <select id={`${prefix}-group`} name="groupCode" defaultValue={row?.groupCode ?? (options.groups[0]?.code ?? NEW_GROUP)} className={inputClass}>
        {options.groups.map(group => <option key={group.code} value={group.code}>{choiceLabel(group)}</option>)}
        <option value={NEW_GROUP}>새 묶음 만들기 — 아래에 코드와 이름을 적어요</option>
      </select>
    </label>
    <fieldset className="grid gap-3 rounded border border-outline-variant p-3 sm:col-span-2 sm:grid-cols-2">
      <legend className="px-1 text-label-small text-on-surface-variant">새 묶음 (묶음에서 ‘새 묶음 만들기’를 골랐을 때만 써요)</legend>
      <label className="space-y-1 text-body-small" htmlFor={`${prefix}-new-group-code`}><span className="block">새 묶음 코드 (영문 대문자로 시작하는 2~16자)</span>
        <input id={`${prefix}-new-group-code`} name="newGroupCode" maxLength={16} className={inputClass} />
      </label>
      <label className="space-y-1 text-body-small" htmlFor={`${prefix}-new-group-name`}><span className="block">새 묶음 이름</span>
        <input id={`${prefix}-new-group-name`} name="newGroupName" maxLength={40} className={inputClass} />
      </label>
    </fieldset>
    <label className="space-y-1 text-body-small sm:col-span-2" htmlFor={`${prefix}-keywords`}><span className="block">검색어 (쉼표로 구분)</span>
      <input id={`${prefix}-keywords`} name="keywords" defaultValue={row?.keywords.join(', ') ?? ''} className={inputClass} />
    </label>
    <label className="space-y-1 text-body-small sm:col-span-2" htmlFor={`${prefix}-description`}><span className="block">설명</span>
      <textarea id={`${prefix}-description`} name="description" rows={2} maxLength={500} defaultValue={row?.description ?? ''} className={inputClass} />
    </label>
    <label className="space-y-1 text-body-small sm:col-span-2" htmlFor={`${prefix}-disclaimer`}><span className="block">안내문</span>
      <textarea id={`${prefix}-disclaimer`} name="disclaimer" rows={2} maxLength={500} defaultValue={row?.disclaimer ?? ''} className={inputClass} />
    </label>
    {TOSS_CHOICE_FIELDS.map(field => <label key={field.key} className="space-y-1 text-body-small" htmlFor={`${prefix}-${field.key}`}>
      <span className="block">{field.label} <span className="text-on-surface-variant">({field.tossField})</span></span>
      <select id={`${prefix}-${field.key}`} name={`${field.key}Code`} defaultValue={row?.[`${field.key}Code`] ?? ''} className={inputClass}>
        <option value="">없음</option>
        {options[field.key].map(choice => <option key={choice.code} value={choice.code}>{choiceLabel(choice)}</option>)}
      </select>
    </label>)}
    <label className="space-y-1 text-body-small" htmlFor={`${prefix}-order`}><span className="block">표시 순서</span>
      <input id={`${prefix}-order`} name="sortOrder" type="number" min={0} max={100000} required defaultValue={row?.sortOrder ?? nextOrder} className={`${inputClass} md-numeric`} />
    </label>
    <div className="sm:col-span-2"><button type="submit" className={primaryButtonClass}>{row ? '변경 저장' : '분류 추가'}</button></div>
  </form>;
}

/** 토스에서 받은 원본. 콘솔이 고치지 않으므로 지금 값과 나란히 비교한다. */
export function TossOriginalPanel({ row, options }: { row: TossProductCategoryRow; options: TossCategoryOptions }) {
  const original = tossOriginal(row.raw);
  if (!original) return <p className="text-body-small text-on-surface-variant">여기서 더한 분류라 토스 원본이 없어요.</p>;
  const nameOf = (list: TossChoice[], code: string | null) => {
    if (!code) return '없음';
    const name = list.find(choice => choice.code === code)?.name;
    return name ? `${name} (${code})` : code;
  };
  const items: [string, string][] = [
    ['이름', original.originName],
    ['묶음', `${original.groupName} (${original.groupCode})`],
    ['검색어', original.keywords.join(', ') || '없음'],
    ['설명', original.description ?? '없음'],
    ['안내문', original.disclaimer ?? '없음'],
    ...TOSS_CHOICE_FIELDS.map(field => [field.label, nameOf(options[field.key], original[`${field.key}Code`])] as [string, string]),
  ];
  return <section className="space-y-2 rounded border border-outline-variant p-4 text-body-small">
    <h2 className="text-title-small font-semibold">토스 원본{row.capturedOn ? ` · ${row.capturedOn}에 받음` : ''}</h2>
    <p className="text-on-surface-variant">여기서 고쳐도 바뀌지 않는 값이에요. 지금 값과 비교해 보세요.</p>
    <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[8rem_minmax(0,1fr)]">
      {items.map(([label, value]) => <div key={label} className="contents"><dt className="text-on-surface-variant">{label}</dt><dd className="break-words">{value}</dd></div>)}
    </dl>
  </section>;
}
