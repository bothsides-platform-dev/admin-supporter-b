import { expect, it } from 'vitest';
import { matchesIndustry } from '../industry-display';
import { MCC_INDUSTRIES } from '../mcc-catalog';

const search = (query: string) =>
  MCC_INDUSTRIES.filter(({ code, name }) => matchesIndustry({ name, mccCode: code }, query)).map(({ code }) => code);

it('관리자가 한국어 업종 이름과 코드로 같은 항목을 찾는다', () => {
  expect(search('화장품')).toEqual(['5977']);
  expect(search('5977')).toEqual(['5977']);
  expect(search('  원격 교육 ')).toEqual(['8241']);
  expect(search('없는검색어')).toEqual([]);
});
