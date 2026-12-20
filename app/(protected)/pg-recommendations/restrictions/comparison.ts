import type { PreviewCatalog } from '@/lib/eligibility-editor';
import { comparisonKey, type EligibilityRule } from '@/lib/product-eligibility';

export function comparisonSearch(query: string, catalog: PreviewCatalog) {
  const key = comparisonKey(query);
  const terms = query.split(/\s+/u).map(comparisonKey).filter(Boolean);
  const match = (text: string) => {
    const value = comparisonKey(text);
    return value.includes(key) || (terms.length > 1 && terms.every((term) => value.includes(term)));
  };
  const products = new Map(catalog.products.map((product) => [product.id, product.name]));
  const groups = new Map(catalog.groups.map((group) => [group.id, group.name]));

  function ruleMatch(rule: EligibilityRule) {
    const target = rule.targetId && (rule.target === 'product' ? products : groups).get(rule.targetId);
    const q = rule.question;
    const topics = [rule.title, target ?? '', ...(q?.triggers ?? [])];
    const general = topics.some(match);
    const exceptions = key ? (q?.exceptions.filter(match) ?? []) : [];
    const all = (q?.choices ?? []).map((c) => ({
      ...c,
      productName: c.productId ? products.get(c.productId) : undefined,
    }));
    // Match terms within one answer and its own aliases, never across answers.
    // '유료 대화 이용권' can span a label and an alias. 'AI 채팅' also needs
    // the question's topic, but only if no single answer already matches.
    const fields = (c: (typeof all)[number]) => [c.label, c.productName ?? '', ...(c.requiredBy ?? [])];
    const excluded = all.filter((c) => rule.disallow.includes(c.id));
    let choices = key ? all.filter((c) => match(fields(c).join(' '))) : excluded;
    if (
      key &&
      general &&
      topics.some((topic) => comparisonKey(topic) === key) &&
      !choices.some((c) => fields(c).some((text) => comparisonKey(text) === key)) &&
      terms.length === 1
    )
      choices = all;
    if (!choices.length && !general && !exceptions.length) {
      const scope = topics.map(comparisonKey);
      // A topic can be joined directly to a choice, e.g. AI채팅.
      const topic =
        terms.length === 1 &&
        scope
          .filter(
            (t) => t.length >= 2 && key.length - t.length >= 2 && (key.startsWith(t) || key.endsWith(t)),
          )
          .sort((a, b) => b.length - a.length)[0];
      const specific = topic
        ? [key.replace(topic, '')]
        : terms.filter((term) => !scope.some((t) => t.includes(term)));
      if (specific.length)
        choices = all.filter((c) => {
          const values = fields(c).map(comparisonKey);
          return specific.every((term) => values.some((v) => v.includes(term)));
        });
    }
    return {
      rule,
      found: general || choices.length > 0 || exceptions.length > 0,
      choices: choices.length || !general ? choices : excluded,
      exceptions,
    };
  }
  return { match, ruleMatch };
}
