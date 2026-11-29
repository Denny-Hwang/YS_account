import { useMemo, useState } from 'react'
import { envelopeStatus, formatSigned, formatUsd, isVariableExpense, remainingDaysInclToday, signalGlyph } from '@shared/Budget.js'
import { parseMessage } from '@shared/Parser.js'
import { classify } from '@shared/Classifier.js'
import { matchRecurringName } from '@shared/LedgerRules.js'
import { Bullet, MonthlyBars, Stat } from '../components/Charts'
import { Card, Empty, Notice } from '../components/Ui'
import {
  budgetAmount,
  categoryOptions,
  configList,
  configNumber,
  monthTransactions,
  patchTransaction,
  recordParsed,
  softDeleteTransaction,
  statusBadge,
  type SheetRow,
  type Workbook,
} from '../lib/ledger'
import { emergencyFund, recentDaily, savingsPlan } from '../lib/metrics'
import type { SheetsContext } from '../lib/sheets'
import { TransactionEditSheet } from './LedgerScreen'

const DETAIL_KEY = 'family-budget.today-detail.v1'

/** 자세히 칸을 펼쳐 둘지. 한 번도 안 만졌으면 펼친다. */
function readDetail(): boolean {
  try {
    return localStorage.getItem(DETAIL_KEY) !== 'closed'
  } catch {
    return true
  }
}

export function Today({
  workbook,
  ctx,
  today,
  onChanged,
}: {
  workbook: Workbook
  ctx: SheetsContext
  today: string
  onChanged: () => void
}) {
  const [quick, setQuick] = useState('')
  // 자세히 칸은 기본으로 펼쳐져 있다. 접어 두면 이 기기에서는 다음에도 접힌 채로 열린다.
  const [detail, setDetailState] = useState(() => readDetail())
  function setDetail(next: boolean) {
    setDetailState(next)
    try {
      localStorage.setItem(DETAIL_KEY, next ? 'open' : 'closed')
    } catch {
      // 저장이 막힌 브라우저에서는 이번 화면에서만 유지된다
    }
  }
  const [date, setDate] = useState('')
  const [category, setCategory] = useState('')
  const [type, setType] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null)
  // 방금 새로 추가한 행의 id. 잘못 적었을 때 한 번에 되돌릴 수 있게 한다. 확정(confirm)은 되돌리기 대상이 아니다.
  const [lastTxId, setLastTxId] = useState<string | null>(null)
  // 펼쳐 둔 세부예산. 누르면 이번 달 그 세부예산으로 센 기록이 아래에 나온다.
  const [openEnvelope, setOpenEnvelope] = useState<string | null>(null)
  const [editingTx, setEditingTx] = useState<SheetRow | null>(null)
  const [undoDelete, setUndoDelete] = useState<{ row: SheetRow; previousStatus: string } | null>(null)

  const month = today.slice(0, 7)
  const envelopes = configList(workbook.config, 'envelopes')
  const options = categoryOptions(workbook)
  const fx = configNumber(workbook.config, 'fx_usd_krw', 1332)
  const transactions = useMemo(() => monthTransactions(workbook, month), [workbook, month])

  const statuses = envelopes.map((envelope) => ({
    envelope,
    status: envelopeStatus({
      budget: budgetAmount(workbook, month, envelope),
      transactions: transactions as unknown as Array<Record<string, unknown>>,
      envelope,
      today,
    }),
    // 막대에 더해진 것과 같은 기준(isVariableExpense)으로 고른 행. 최근 날짜가 위로 온다.
    rows: transactions
      .filter((tx) => isVariableExpense(tx as unknown as Record<string, unknown>, envelope, month))
      .sort((a, b) => String(b.date).slice(0, 10).localeCompare(String(a.date).slice(0, 10))),
  }))
  const leftTotal = statuses.reduce((a, s) => a + s.status.allowanceLeftToday, 0)
  const allowanceTotal = statuses.reduce((a, s) => a + s.status.allowanceToday, 0)
  const remainingTotal = statuses.reduce((a, s) => a + s.status.remaining, 0)
  const spentTodayTotal = statuses.reduce((a, s) => a + s.status.spentToday, 0)
  const remainingDays = remainingDaysInclToday(today)
  const worst = statuses.some((s) => s.status.signal === 'red') ? 'red' : statuses.some((s) => s.status.signal === 'yellow') ? 'yellow' : 'green'
  const week = recentDaily(workbook, today, 7)
  const savings = savingsPlan(workbook, month)
  const fund = emergencyFund(workbook, month)

  async function submitQuick(e: React.FormEvent) {
    e.preventDefault()
    const text = quick.trim()
    if (!text || busy) return
    setBusy(true)
    setMessage(null)
    try {
      const parsed = parseMessage(text, {
        today,
        defaultCurrency: workbook.config.default_currency || 'USD',
        fxUsdKrw: fx,
        incomeHints: configList(workbook.config, 'income_hints'),
      })
      if (!parsed || parsed.intent !== 'record' || parsed.amount === null) {
        setMessage({ kind: 'error', text: '금액을 읽지 못했습니다. "코스트코 85.89" 처럼 적어 주세요.' })
        return
      }
      if (parsed.ambiguous) {
        setMessage({ kind: 'error', text: `금액이 여럿입니다 (${parsed.amountCandidates.map((c) => c.amount).join(', ')}). 하나만 남겨 주세요.` })
        return
      }
      const merchants = workbook.merchants as unknown as Array<Record<string, unknown>>
      let hit = classify(parsed.merchantText, merchants) || classify(parsed.merchantTextRaw, merchants)
      if (!hit) {
        const def = matchRecurringName(parsed.merchantTextRaw || parsed.merchantText, workbook.recurring as unknown as Array<Record<string, unknown>>)
        if (def) hit = { recurring_id: def.id, type: def.type, kind: def.kind, category: def.category, envelope: '' }
      }
      const result = await recordParsed(ctx, workbook, parsed, hit, 'web', { date, category, type })
      setQuick('')
      // 고른 값은 한 건에만 쓴다. 다음 입력이 지난 선택을 물려받으면 조용히 틀린 기록이 쌓인다.
      setDate('')
      setCategory('')
      setType('')
      const amount = formatUsd(Math.abs(Number(parsed.amount_usd)))
      setLastTxId(result.mode === 'confirm' ? null : result.txId)
      setMessage({
        kind: 'info',
        text:
          result.mode === 'confirm'
            ? `${result.name} ${amount} 확정했습니다.${result.nth > 1 ? ` (이번 달 ${result.nth}번째)` : ''}`
            : result.mode === 'refund'
              ? `${result.name} ${amount} 환불로 기록했습니다.`
              : `${result.name} ${amount} 기록했습니다.`,
      })
      onChanged()
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  // 되돌릴 행은 새로고침된 원장에서 찾는다. 아직 안 읽혔으면 버튼이 잠시 비활성이다.
  const lastRow = lastTxId ? workbook.transactions.find((r) => String(r.id) === lastTxId) ?? null : null

  async function undoLast() {
    if (!lastRow || busy) return
    setBusy(true)
    try {
      await softDeleteTransaction(ctx, workbook, lastRow, 'web')
      setLastTxId(null)
      setMessage({ kind: 'info', text: `${String(lastRow.merchant) || '항목'} ${formatUsd(Math.abs(Number(lastRow.amount_usd) || 0))} 기록을 되돌렸습니다.` })
      onChanged()
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  async function restoreDeleted() {
    if (!undoDelete || busy) return
    setBusy(true)
    try {
      await patchTransaction(ctx, workbook, undoDelete.row, { status: undoDelete.previousStatus, updated_by: 'web' })
      setUndoDelete(null)
      onChanged()
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="viz">
      {undoDelete && (
        <Notice kind="info">
          <span className="row" style={{ gap: 10 }}>
            <span className="grow">
              {String(undoDelete.row.merchant) || '항목'} {formatUsd(Math.abs(Number(undoDelete.row.amount_usd) || 0))} 을 지웠습니다.
            </span>
            <button className="ghost" style={{ padding: '2px 10px' }} disabled={busy} onClick={() => void restoreDeleted()}>
              되돌리기
            </button>
          </span>
        </Notice>
      )}
      {message && (
        <Notice kind={message.kind}>
          <span className="row" style={{ gap: 10 }}>
            <span className="grow">{message.text}</span>
            {message.kind === 'info' && lastTxId && (
              <button className="ghost" style={{ padding: '2px 10px' }} disabled={!lastRow || busy} onClick={() => void undoLast()}>
                되돌리기
              </button>
            )}
          </span>
        </Notice>
      )}

      <Card>
        <div className="stat-row">
          <Stat
            label={`${signalGlyph(worst)} 오늘 남은 돈`}
            value={formatUsd(leftTotal)}
            tone={leftTotal < 0 ? 'bad' : undefined}
            sub={`하루치 ${formatUsd(allowanceTotal)} · 남은 ${remainingDays}일${spentTodayTotal !== 0 ? ` · 오늘 ${formatUsd(spentTodayTotal)} 씀` : ''}`}
          />
          <Stat label="이달 남은 유동비" value={formatUsd(remainingTotal)} size="md" sub={`세부예산 ${statuses.length}개 합산`} />
        </div>
        <form onSubmit={submitQuick} style={{ marginTop: 14 }}>
          <div className="row">
            <input className="grow" value={quick} onChange={(e) => setQuick(e.target.value)} placeholder="코스트코 85.89 · 환불 코스트코 20" enterKeyHint="done" autoComplete="off" />
            <button className="primary" type="submit" disabled={busy || !quick.trim()}>
              {busy ? '기록 중' : '기록'}
            </button>
          </div>
          <div className="row controls" style={{ marginTop: 8 }}>
            <button
              className="ghost"
              type="button"
              aria-expanded={detail}
              onClick={() => setDetail(!detail)}
              style={{ padding: '2px 10px' }}
            >
              {detail ? '자세히 닫기' : '자세히'}
            </button>
            {!detail && <span className="meta">날짜·세부예산·유형을 직접 고르려면 누르세요</span>}
          </div>
          {detail && (
            <>
              <div className="row controls" style={{ marginTop: 8 }}>
                <div className="grow">
                  <label>날짜</label>
                  <input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
                </div>
                <div className="grow">
                  <label>유형</label>
                  <select value={type} onChange={(e) => setType(e.target.value)}>
                    <option value="">(자동)</option>
                    <option value="expense">지출</option>
                    <option value="income">수입</option>
                    <option value="transfer">저축</option>
                  </select>
                </div>
              </div>
              <div style={{ marginTop: 8 }}>
                <label>세부예산</label>
                <select value={category} onChange={(e) => setCategory(e.target.value)}>
                  <option value="">(자동 분류)</option>
                  <optgroup label="유동비 세부예산">
                    {options.filter((o) => o.budgeted).map((o) => (
                      <option key={o.name} value={o.name}>{o.name}</option>
                    ))}
                  </optgroup>
                  {options.some((o) => !o.budgeted) && (
                    <optgroup label="그 밖의 분류">
                      {options.filter((o) => !o.budgeted).map((o) => (
                        <option key={o.name} value={o.name}>{o.name}</option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>
              <p className="meta" style={{ margin: '6px 0 0' }}>
                비워 두면 지금까지처럼 문장에서 알아서 읽습니다. 고른 값이 있으면 그쪽이 우선입니다.
              </p>
            </>
          )}
        </form>
      </Card>

      <Card title="세부예산별 진행">
        {statuses.length === 0 ? (
          <Empty>Config 탭의 envelopes 가 비어 있습니다. 여기에 적은 것이 유동비 세부예산이 됩니다.</Empty>
        ) : (
          statuses.map(({ envelope, status, rows }) => {
            const expanded = openEnvelope === envelope
            return (
              <div key={envelope}>
                <Bullet
                  label={
                    <>
                      {signalGlyph(status.signal)} {envelope}
                      <span className="meta"> {expanded ? '▴' : '▾'}</span>
                    </>
                  }
                  value={status.spentTotal}
                  target={status.budget}
                  pace={status.plannedPaceToDate}
                  hint={
                    <>
                      오늘 남은 {formatUsd(status.allowanceLeftToday)} · 하루치 {formatUsd(status.allowanceToday)} · 잔액 {formatUsd(status.remaining)} · 계획 대비{' '}
                      {formatSigned(status.deltaVsPlan)}
                    </>
                  }
                  onClick={() => setOpenEnvelope(expanded ? null : envelope)}
                />
                {expanded && (
                  <div className="detail">
                    {rows.length === 0 ? (
                      <Empty>{month} 에 {envelope} 로 쓴 기록이 없습니다.</Empty>
                    ) : (
                      rows.map((row) => {
                        const badge = statusBadge(row)
                        const amount = Number(row.amount_usd) || 0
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
                              {String(row.merchant) || '(이름 없음)'}
                              {String(row.memo ?? '').trim() && <span className="meta"> · {String(row.memo)}</span>}
                              {badge && (
                                <>
                                  <br />
                                  <span className={`pill pill-${badge.tone}`}>{badge.label}</span>
                                </>
                              )}
                            </span>
                            {/* 환불은 음수 금액이라 + 로 보인다 */}
                            <span className={`amount ${amount < 0 ? 'income' : 'expense'}${badge ? ' pending' : ''}`}>
                              {amount < 0 ? '+' : '-'}
                              {formatUsd(Math.abs(amount))}
                            </span>
                          </div>
                        )
                      })
                    )}
                    <div className="detail-foot">
                      <span className="meta">
                        {rows.length > 0 && `${rows.length}건 · 합계 ${formatUsd(status.spentTotal)} · 항목을 누르면 고칠 수 있습니다`}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )
          })
        )}
        <p className="meta" style={{ marginTop: 10 }}>
          🟢 계획 안 · 🟡 계획보다 앞서 씀(예산의 10% 이내) · 🔴 그 이상 또는 예산 초과. 회색 트랙이 예산, 색 막대가 실제, 검은 눈금이 오늘까지의 계획 진도입니다. 세부예산을 누르면 이번 달 기록이 펼쳐집니다.
        </p>
      </Card>

      {savings.expected > 0 && (
        <Card title="이달 저축 (먼저 저축)">
          <Bullet
            label="저축"
            value={savings.actual}
            target={savings.expected}
            tone="income"
            hint={savings.actual >= savings.expected ? '이달 저축 목표를 채웠습니다' : `${formatUsd(savings.expected - savings.actual)} 남음 · 옮긴 뒤 봇에 "저축 금액" 을 보내면 확정됩니다`}
          />
        </Card>
      )}

      {fund.monthly > 0 && (
        <Card title={`비상금 (고정비 ${fund.months}개월치)`}>
          <Bullet
            label="비상금"
            value={Math.min(fund.assets, fund.target)}
            target={fund.target}
            tone="income"
            hint={
              fund.assetsDate
                ? `계좌 잔액 ${formatUsd(fund.assets)} (${fund.assetsDate}) = 고정비 ${fund.covered ?? 0}개월분 · 목표 ${formatUsd(fund.target)}`
                : `자산 스냅샷이 없습니다. 더보기 › 자산에서 잔액을 넣으면 몇 개월분인지 보입니다 · 목표 ${formatUsd(fund.target)}`
            }
          />
        </Card>
      )}

      {editingTx && (
        <TransactionEditSheet
          row={editingTx}
          workbook={workbook}
          ctx={ctx}
          onClose={() => setEditingTx(null)}
          onError={(m) => setMessage({ kind: 'error', text: m })}
          onDeleted={(row, previousStatus) => setUndoDelete({ row, previousStatus })}
          onChanged={() => {
            setEditingTx(null)
            onChanged()
          }}
        />
      )}

      <Card title="최근 7일 유동비">
        <MonthlyBars months={week.map((d) => d.day.slice(5))} series={[{ label: '지출', values: week.map((d) => d.value), tone: 'expense' }]} height={90} />
        <div className="row" style={{ marginTop: 6 }}>
          <span className="meta">7일 합계 {formatUsd(week.reduce((a, d) => a + d.value, 0))}</span>
          <span className="meta">하루 평균 {formatUsd(week.reduce((a, d) => a + d.value, 0) / 7)}</span>
        </div>
      </Card>
    </div>
  )
}
