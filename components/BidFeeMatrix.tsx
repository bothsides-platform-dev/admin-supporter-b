import type { BidFeeRow, BidFeeValue } from '@/lib/quote/read-rfp-bids';
import { AdminStatusBadge } from '@/components/AdminStatusBadge';

export type FeeMatrixBid = {
  id: string;
  pgWsName: string;
  round: number;
  status: string;
};

type BidFeeMatrixProps = {
  bids: FeeMatrixBid[];
  feeRows: BidFeeRow[];
};

function FeeCell({ value }: { value: BidFeeValue }) {
  if (value === null) return <span className="text-on-surface-variant">—</span>;
  if (typeof value === 'string') return <span>{value}</span>;
  return (
    <div className={value.compact ? 'flex flex-col gap-0.5' : 'space-y-1'}>
      {value.lines.map((line) => (
        <div key={line.label}>
          <span className="text-on-surface-variant">{line.label}</span>{' '}{line.value}
        </div>
      ))}
    </div>
  );
}

/**
 * 견적(bids) 간 결제수단별 수수료 비교표. 열 키는 pgWsId 가 아니라 bid.id —
 * bids_rfp_pg_round_unique(rfp_id, pg_ws_id, round) 로 같은 PG가 재견적(round≥2)
 * 시 여러 견적을 가질 수 있어 PG로 열을 잡으면 충돌한다.
 */
export function BidFeeMatrix({ bids, feeRows }: BidFeeMatrixProps) {
  if (bids.length === 0) return null;

  return (
    <div className="rounded border border-outline-variant overflow-x-auto">
      <table className="w-full text-body-small">
        <thead>
          <tr className="border-b border-outline-variant bg-surface-container-low">
            <th className="px-4 py-2 text-left text-label-small text-on-surface-variant font-medium sticky left-0 bg-surface-container-low">
              결제수단
            </th>
            {bids.map((b) => (
              <th
                key={b.id}
                className="px-4 py-2 text-left text-label-small font-medium whitespace-nowrap"
              >
                <div className="flex items-center gap-2">
                  <span className="text-on-surface">
                    {b.pgWsName}, {b.round}차
                  </span>
                  <AdminStatusBadge status={b.status} />
                </div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {feeRows.map((row) => (
            <tr key={row.key} className="border-b border-outline-variant last:border-0">
              <td className="px-4 py-3 text-on-surface-variant sticky left-0 bg-surface">
                {row.label}
              </td>
              {row.cells.map((cell) => (
                <td key={cell.bidId} className="px-4 py-3">
                  <FeeCell value={cell.value} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
