export function costLabel(q){
  if(!q.managed)return '로컬 · 차감 없음';
  if(!q.total)return '0크레딧';
  return (q.maximum?'최대 ':'')+q.total+'크레딧';
}
export async function acceptVideoCost(api,path,body) {
  const q=await api(path,body?{method:'POST',body}:{});
  const detail=[['분석',q.analysis],['내레이션',q.voice],['렌더',q.render],['화자 따라가기',q.tracking]].filter(([,n])=>n).map(([l,n])=>l+' '+n).join(' · ');
  return !q.total || window.confirm('이 작업에 '+costLabel(q)+'을 사용합니다. '+detail+'\n계속할까요?') ? q.total : null;
}
