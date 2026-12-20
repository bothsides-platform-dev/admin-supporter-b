'use server';

import { randomUUID } from 'node:crypto';
import { and, eq, ne } from 'drizzle-orm';
import { lockEligibilityCatalog } from './eligibility-references';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireAdminPermission } from '@/lib/auth/admin-session';
import { adminAuditLogs, pgEligibilityPolicies, workspaces } from '@/lib/db/schema';
import { comparisonKey, kstDay } from '@/lib/product-eligibility';
import {
  draftSchema,
  materialSchema,
  emptyState,
  importDiff,
  newDraft,
  profileSchema,
  releaseProblem,
  stateSchema,
  type State,
} from '@/lib/eligibility-editor';
import { eligibilityCatalog, pausedDrafts } from '@/lib/server/queries/admin/pgEligibility';
import { actionDb } from '../auth/_shared';

const changeSchema = z
  .object({
    pgId: z.uuid(),
    revision: z.int().nonnegative(),
    reason: z.string().trim().min(1).max(500),
    change: z.discriminatedUnion('op', [
      z.object({ op: z.literal('profile'), profile: profileSchema }).strict(),
      z
        .object({
          op: z.literal('import'),
          material: materialSchema.optional(),
          text: z.string().trim().min(1).max(60000),
        })
        .strict(),
      z.object({ op: z.literal('draft'), draft: draftSchema }).strict(),
      z.object({ op: z.literal('publish'), id: z.uuid() }).strict(),
      z.object({ op: z.literal('discard'), ids: z.array(z.uuid()).min(1).max(500) }).strict(),
      z.object({ op: z.literal('pause'), id: z.uuid() }).strict(),
      z.object({ op: z.literal('restore'), historyId: z.uuid() }).strict(),
    ]),
  })
  .strict();
export type EligibilityChange = z.input<typeof changeSchema>['change'];
type Result = { ok: true; state: State; itemId?: string } | { ok: false; error: string; latest?: State };

export async function editEligibility(raw: z.input<typeof changeSchema>): Promise<Result> {
  const session = await requireAdminPermission('recommendation.edit');
  await requireAdminPermission('data.view');
  const parsed = changeSchema.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      error: parsed.error.issues[0]?.message.startsWith('회신')
        ? parsed.error.issues[0].message
        : '필수 입력과 날짜, 보기, 적용할 경로를 확인해 주세요.',
    };
  const { pgId, revision, reason, change } = parsed.data;
  if (change.op === 'restore') await requireAdminPermission('audit.view');
  const result = await actionDb().transaction(async (tx): Promise<Result> => {
    // Serialize publication of shared question versions so two administrators
    // cannot concurrently map the same required expression to different answers.
    if (change.op === 'publish') await lockEligibilityCatalog(tx);
    // Lock the parent even on the first insert. Two operators cannot both create v1.
    const [pg] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(and(eq(workspaces.id, pgId), eq(workspaces.type, 'pg')))
      .for('update');
    if (!pg) return { ok: false, error: 'PG사를 찾을 수 없어요.' };
    const [row] = await tx
      .select()
      .from(pgEligibilityPolicies)
      .where(eq(pgEligibilityPolicies.pgId, pgId))
      .for('update');
    const before: State = row ? stateSchema.parse(row) : emptyState();
    const paused = row ? (await pausedDrafts(tx, pgId)).get(pgId) : undefined;
    before.pausedIds = [...(paused ?? [])].filter((id) => !before.published.some((r) => r.id === id));
    if (before.revision !== revision)
      return {
        ok: false,
        latest: before,
        error: '다른 관리자가 먼저 저장했어요. 달라진 내용을 확인해 주세요.',
      };
    const state = structuredClone(before);
    state.revision++;
    let itemId: string | undefined;
    let spellingDifferences: string[] = [];
    switch (change.op) {
      case 'profile':
        if (change.profile.received > kstDay())
          return { ok: false, error: '수신일은 오늘까지 입력해 주세요.' };
        if (change.profile.status === 'none' && state.published.some((r) => !r.ends || r.ends >= kstDay()))
          return {
            ok: false,
            error: '적용 중이거나 예약된 규칙을 확인한 후 불가 항목 없음을 기록해 주세요.',
          };
        state.profile = { ...change.profile, materials: before.profile.materials };
        break;
      case 'import': {
        const { added, changed } = importDiff(state.drafts, change.text);
        spellingDifferences = changed;
        if (!added.length && !change.material) return { ok: false, error: '새로 추가할 항목이 없어요.' };
        if (change.material) {
          const material = change.material;
          if (material.received > kstDay()) return { ok: false, error: '수신일은 오늘까지 입력해 주세요.' };
          if (
            state.profile.materials.some(
              (m) =>
                m.title === material.title &&
                m.received === material.received &&
                m.source === material.source &&
                m.original === change.text,
            )
          )
            return { ok: false, error: '이미 등록한 자료와 같아요. 출처와 판본을 확인해 주세요.' };
          state.profile.materials.push({
            ...material,
            id: randomUUID(),
            revision: state.revision,
            original: change.text,
          });
        }
        if (added.some((l) => l.length > 1000))
          return { ok: false, error: '항목 하나는 1,000자 이내로 적어 주세요.' };
        const source = change.material
          ? { ...state.profile, source: change.material.source, owner: change.material.owner }
          : state.profile;
        state.drafts.push(...added.map((title) => newDraft(randomUUID(), title, source)));
        break;
      }
      case 'restore':
      case 'draft': {
        let value;
        if (change.op === 'restore') {
          const [history] = await tx
            .select({ payload: adminAuditLogs.payloadJson })
            .from(adminAuditLogs)
            .where(
              and(
                eq(adminAuditLogs.id, change.historyId),
                eq(adminAuditLogs.entityType, 'pg_eligibility'),
                eq(adminAuditLogs.entityId, pgId),
              ),
            );
          const recovered = draftSchema.safeParse(history?.payload?.after?.draft);
          if (!recovered.success) return { ok: false, error: '복구할 항목을 찾을 수 없어요.' };
          value = recovered.data;
        } else value = change.draft;
        itemId = value.rule.id;
        if (
          !comparisonKey(value.rule.title) ||
          state.drafts.some(
            (d) => d.rule.id !== itemId && comparisonKey(d.rule.title) === comparisonKey(value.rule.title),
          )
        )
          return { ok: false, error: '항목 이름이 비어 있거나 중복돼요.' };
        value.rule.revision = state.revision;
        const index = state.drafts.findIndex((d) => d.rule.id === itemId);
        if (index < 0) state.drafts.push(value);
        else state.drafts[index] = value;
        break;
      }
      case 'publish': {
        itemId = change.id;
        const draft = state.drafts.find((d) => d.rule.id === itemId);
        if (!draft) return { ok: false, error: '먼저 초안을 저장해 주세요.' };
        if (state.profile.status === 'none')
          return { ok: false, error: '불가 항목 없음으로 기록한 자료 상태를 먼저 변경해 주세요.' };
        if (state.published.some((r) => r.id === itemId && r.revision === draft.rule.revision))
          return { ok: false, error: '이미 적용했거나 예약한 판본이에요.' };
        const related = draft.rule.question
          ? await tx
              .select({ rules: pgEligibilityPolicies.published })
              .from(pgEligibilityPolicies)
              .where(ne(pgEligibilityPolicies.pgId, pgId))
          : [];
        const issue = releaseProblem(
          draft,
          await eligibilityCatalog(tx),
          pgId,
          state.published,
          related.flatMap((p) => p.rules),
        );
        if (issue) return { ok: false, error: issue };
        const today = kstDay();
        const start = draft.rule.starts;
        state.published = state.published.flatMap((r) => {
          if (r.id !== itemId) return [r];
          if (start <= today || r.starts >= start || (r.ends && r.ends < today)) return [];
          const previous = new Date(start + 'T00:00:00Z');
          previous.setUTCDate(previous.getUTCDate() - 1);
          const last = previous.toISOString().slice(0, 10);
          return [{ ...r, ends: r.ends && r.ends < last ? r.ends : last }];
        });
        state.published.push(draft.rule);
        state.pausedIds = state.pausedIds?.filter((id) => id !== itemId);
        break;
      }
      case 'discard': {
        const ids = new Set(change.ids);
        if (
          ids.size !== change.ids.length ||
          state.drafts.filter((d) => ids.has(d.rule.id)).length !== ids.size
        )
          return { ok: false, error: '삭제할 초안이 바뀌었어요. 목록을 다시 확인해 주세요.' };
        if (state.published.some((r) => ids.has(r.id)) || state.pausedIds?.some((id) => ids.has(id)))
          return { ok: false, error: '한 번이라도 적용하거나 예약한 항목은 삭제할 수 없어요.' };
        state.drafts = state.drafts.filter((d) => !ids.has(d.rule.id));
        break;
      }
      case 'pause': {
        itemId = change.id;
        if (!state.published.some((r) => r.id === itemId))
          return { ok: false, error: '이미 중지한 항목이에요.' };
        state.published = state.published.filter((r) => r.id !== itemId);
        state.pausedIds = [...(state.pausedIds ?? []), change.id];
        break;
      }
    }
    if (!stateSchema.safeParse(state).success)
      return {
        ok: false,
        error: '자료의 형식과 항목 수를 확인해 주세요. 한 PG사에 최대 500개까지 저장할 수 있어요.',
      };
    const saved = {
      revision: state.revision,
      profile: state.profile,
      drafts: state.drafts,
      published: state.published,
      updatedAt: new Date(),
    };
    if (row) await tx.update(pgEligibilityPolicies).set(saved).where(eq(pgEligibilityPolicies.pgId, pgId));
    else await tx.insert(pgEligibilityPolicies).values({ pgId, ...saved });
    const snapshot = (value: State) => ({
      revision: value.revision,
      profile: { ...value.profile, materials: value.profile.materials.map((m) => m.id) },
      ...(itemId
        ? {
            draft: value.drafts.find((d) => d.rule.id === itemId),
            rules: value.published.filter((r) => r.id === itemId),
          }
        : {}),
    });
    await tx.insert(adminAuditLogs).values({
      actor: session.adminId,
      action: 'pg_eligibility.' + change.op,
      entityType: 'pg_eligibility',
      entityId: pgId,
      payloadJson: {
        reason,
        before: snapshot(before),
        after: snapshot(state),
        ...(change.op === 'import'
          ? {
              sourceText: change.text,
              material: change.material,
              spellingDifferences,
              added: state.drafts.slice(before.drafts.length).map((d) => d.original),
            }
          : {}),
        ...(change.op === 'discard'
          ? { removed: before.drafts.filter((d) => change.ids.includes(d.rule.id)) }
          : {}),
        ...(change.op === 'restore' ? { restoredFrom: change.historyId } : {}),
      },
    });
    return { ok: true, state, itemId };
  });
  if (result.ok) revalidatePath('/pg-recommendations/restrictions');
  return result;
}
