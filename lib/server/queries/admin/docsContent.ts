import { requireAdminPermission } from '@/lib/auth/admin-session';
import { readDocsGlossary, readDocsState } from '@/lib/server/docs-content';

/** 문서 사이트 원고 조회. 편집 권한이 있는 관리자만 본다(초안 내용 포함). */
export async function getDocsContentState() {
  await requireAdminPermission('docs.edit');
  return readDocsState();
}

export async function getDocsGlossary() {
  await requireAdminPermission('docs.edit');
  return readDocsGlossary();
}
