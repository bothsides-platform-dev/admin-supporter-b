import type { DocsContentState } from '@/lib/server/docs-content';

/** 편집기의 작성자·관련 글 선택지. 관련 글은 공개된 글만 고를 수 있다(docs 발행 검사와 같은 기준). */
export function editorOptions(state: DocsContentState) {
  return {
    authors: state.authors.map(author => ({ slug: author.slug, name: author.data.name })),
    publishedArticles: state.articles.filter(article => article.publishedSha && article.isPublished)
      .map(article => ({ slug: article.slug, title: article.data.title })),
  };
}
