import { useState } from 'react'
import { formatUsd } from '@shared/Budget.js'
import { Bullet, Stat } from '../components/Charts'
import { Card, Empty, Notice } from '../components/Ui'
import { availableMonths, patchTransaction, type SheetRow, type Workbook } from '../lib/ledger'
import { monthIncomeRows, titheDefinition, titheReport } from '../lib/metrics'
import type { SheetsContext } from '../lib/sheets'
import { TransactionEditSheet } from './LedgerScreen'

/** 차이를 "+$12.00 더 냄 / $12.00 덜 냄" 으로. */
function balanceText(balance: number): string {
  if (Math.abs(balance) < 0.005) return '딱 맞게 냄'
  return balance > 0 ? `${formatUsd(balance)} 덜 냄` : `${formatUsd(-balance)} 더 냄`
}

/**
 * 십일조 화면. 그 달 들어온 수입의 N%(Recurring 의 income_pct 규칙, 없으면 10%)를 계산하고
 * 실제로 낸 금액과 비교한다. 올해 누적과 달별 표도 보여 준다.
 */
export function Tithe({ workbook, ctx, today, onChanged }: { workbook: Workbook; ctx: SheetsContext; today: string; onChanged: () => void }) {
  const months = availableMonths(workbook, today)
  const [month, setMonth] = useState(months[0] ?? today.slice(0, 7))
  const [openIncome, setOpenIncome] = useState(false)
  const [editingTx, setEditingTx] = useState<SheetRow | null>(null)
  const [undo, setUndo] = useState<{ row: SheetRow; previousStatus: string } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const def = titheDefinition(workbook)
  const pct = def?.pct ?? 10

  // 고른 달이 속한 해의 1월부터 그 달까지
  const year = month.slice(0, 4)
  const yearMonths = months.filter((m) => m.startsWith(year) && m <= month).sort()
  const report = titheReport(workbook, yearMonths, pct, def)
  const current = report.find((r) => r.month === month) ?? titheReport(workbook, [month], pct, def)[0]
  const yearIncome = report.reduce((a, r) => a + r.income, 0)
  const yearDue = report.reduce((a, r) => a + r.due, 0)
  const yearPaid = report.reduce((a, r) => a + r.paid, 0)
  const yearBalance = Math.round((yearDue - yearPaid) * 100) / 100
  const incomeRows = monthIncomeRows(workbook, month)

  async function restore() {
    if (!undo) return
    try {
      await patchTransaction(ctx, workbook, undo.row, { status: undo.previousStatus, updated_by: 'web' })
      setUndo(null)
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  function rowLine(row: SheetRow, sign: '+' | '-') {
    return (
      <div
        className="tx"
        key={String(row.id) || row._row}
        role="button"
        tabIndex={0}
        onClick={() => setEditingTx(row)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') setEditingTx(row)
        }}
      >
        <span className="date">{String(row.date).slice(5, 10)}</span>
        <span className="grow ellipsis">
          {String(row.merchant) || String(row.category) || '(이름 없음)'}
          {String(row.memo ?? '').trim() && <span className="meta"> · {String(row.memo)}</span>}
        </span>
        <span className={`amount${sign === '+' ? ' income' : ''}`}>
          {sign}
          {formatUsd(Math.abs(Number(row.amount_usd) || 0))}
        </span>
      </div>
    )
  }

  return (
    <div className="viz">
      {error && <Notice kind="error">{error}</Notice>}
      {undo && (
        <Notice kind="info">
          <span className="row" style={{ gap: 10 }}>
            <span className="grow">
              {String(undo.row.merchant) || '항목'} {formatUsd(Math.abs(Number(undo.row.amount_usd) || 0))} 을 지웠습니다.
            </span>
            <button className="ghost" style={{ padding: '2px 10px' }} onClick={() => void restore()}>
              되돌리기
            </button>
          </span>
        </Notice>
      )}
      {!def && (
        <Notice kind="info">
          고정비에 수입 비율(income_pct) 항목이 없어 10% 로 계산합니다. 낸 금액은 고정비에 십일조 항목이 있어야 셀 수 있습니다.
        </Notice>
      )}

      <Card>
        <div className="row">
          <select
            value={month}
            onChange={(e) => {
              setMonth(e.target.value)
              setOpenIncome(false)
            }}
            style={{ maxWidth: 160 }}
          >
            {months.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
          <span className="meta">수입의 {pct}%</span>
        </div>
        <div className="stat-row" style={{ marginTop: 14 }}>
          <Stat label={`이달 십일조 (${pct}%)`} value={formatUsd(current.due)} sub={`수입 ${formatUsd(current.income)} × ${pct}%`} />
          <Stat
            label="낸 금액"
            value={formatUsd(current.paid)}
            size="md"
            tone={current.paid > 0 ? 'good' : undefined}
            sub={current.pending > 0 ? `예정 ${formatUsd(current.pending)} 은 아직 안 셈` : undefined}
          />
        </div>
        <div style={{ marginTop: 10 }}>
          <Bullet label="낸 금액 / 십일조" value={current.paid} target={current.due} tone="income" hint={balanceText(current.balance)} />
        </div>
      </Card>

      <Card title="계산 근거">
        <Bullet
          label={
            <>
              {month} 들어온 수입<span className="meta"> {openIncome ? '▴' : '▾'}</span>
            </>
          }
          value={current.income}
          target={0}
          tone="income"
          hint={`${incomeRows.length}건 · × ${pct}% = ${formatUsd(current.due)}`}
          onClick={() => setOpenIncome(!openIncome)}
        />
        {openIncome && (
          <div className="detail">
            {incomeRows.length === 0 ? <Empty>{month} 에 들어온 수입 기록이 없습니다.</Empty> : incomeRows.map((row) => rowLine(row, '+'))}
          </div>
        )}
        <p className="meta" style={{ margin: '10px 0 6px' }}>{def ? `${def.name}로 낸 기록` : '낸 기록'}</p>
        {current.paidRows.length === 0 ? <Empty>{month} 에 낸 기록이 없습니다.</Empty> : current.paidRows.map((row) => rowLine(row, '-'))}
        <p className="meta" style={{ marginTop: 10 }}>
          수입은 실제로 들어와 기록된 것만 셉니다(예정은 빼고). 낸 금액은 집행된 기록만 셉니다. 항목을 누르면 고칠 수 있습니다.
        </p>
      </Card>

      <Card title={`${year}년 누적 (1월 ~ ${month.slice(5)}월)`}>
        <div className="stat-row">
          <Stat label={`십일조 합계 (${pct}%)`} value={formatUsd(yearDue)} size="md" sub={`수입 ${formatUsd(yearIncome)}`} />
          <Stat label="낸 금액 합계" value={formatUsd(yearPaid)} size="md" sub={balanceText(yearBalance)} tone={yearBalance > 0 ? 'bad' : 'good'} />
        </div>
        <div style={{ marginTop: 12 }}>
          {report
            .slice()
            .reverse()
            .map((r) => (
              <div
                className="tx"
                key={r.month}
                role="button"
                tabIndex={0}
                onClick={() => setMonth(r.month)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') setMonth(r.month)
                }}
                style={r.month === month ? { fontWeight: 600 } : undefined}
              >
                <span className="date">{r.month.slice(5)}월</span>
                <span className="grow ellipsis">
                  {formatUsd(r.due)} 중 {formatUsd(r.paid)}
                  <br />
                  <span className="meta">수입 {formatUsd(r.income)}</span>
                </span>
                <span className={`amount${r.balance <= 0.005 ? ' income' : ''}`}>{balanceText(r.balance)}</span>
              </div>
            ))}
        </div>
        <p className="meta" style={{ marginTop: 8 }}>달을 누르면 위에서 그 달을 자세히 봅니다. 비율은 더보기 › 고정비 › {def?.name ?? '십일조'} 에서 바꿉니다.</p>
      </Card>

      {editingTx && (
        <TransactionEditSheet
          row={editingTx}
          workbook={workbook}
          ctx={ctx}
          onClose={() => setEditingTx(null)}
          onError={setError}
          onDeleted={(row, previousStatus) => setUndo({ row, previousStatus })}
          onChanged={() => {
            setEditingTx(null)
            onChanged()
          }}
        />
      )}
    </div>
  )
}
