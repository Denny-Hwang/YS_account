/**
 * 화면이 쓰는 집계. 전부 순수 함수다. 시트 접근이 없다.
 * "실제" 는 status 가 active 또는 confirmed 인 행만 센다. expected 는 예정이고 deleted 는 없는 것이다.
 */
import { daysInMonth } from '@shared/Budget.js'
import { biweeklyPaydays, expectedAmountFor, matchPaydaySlots, parseAmountRule, payoffMonths } from '@shared/LedgerRules.js'
import { ASSET_KINDS, assetKindOf, assetUsd, budgetAmount, configList, configNumber, isCounted, isSettled, latestAssetRows, latestAssetsTotal, monthsBack, recurringTypeOf, type AssetKind, type SheetRow, type Workbook } from './ledger'

const r2 = (n: number) => Math.round(n * 100) / 100
const usd = (row: SheetRow) => Number(row.amount_usd) || 0
const monthOf = (row: SheetRow) => String(row.date).slice(0, 7)
const dayOf = (row: SheetRow) => String(row.date).slice(0, 10)

export interface MonthTotals {
  month: string
  income: number
  expense: number
  fixed: number
  variable: number
  net: number
}

/** 월별 수입·지출·고정·유동·순저축. transfer(저축 이동)는 어느 쪽도 아니다. */
export function monthlyTotals(wb: Workbook, months: string[]): MonthTotals[] {
  const map = new Map<string, MonthTotals>()
  months.forEach((m) => map.set(m, { month: m, income: 0, expense: 0, fixed: 0, variable: 0, net: 0 }))
  wb.transactions.forEach((row) => {
    if (!isCounted(row)) return
    const b = map.get(monthOf(row))
    if (!b) return
    const v = usd(row)
    if (String(row.type) === 'income') b.income += v
    else if (String(row.type) === 'expense') {
      b.expense += v
      if (String(row.kind) === 'fixed') b.fixed += v
      else b.variable += v
    }
  })
  return months.map((m) => {
    const b = map.get(m)!
    return { month: m, income: r2(b.income), expense: r2(b.expense), fixed: r2(b.fixed), variable: r2(b.variable), net: r2(b.income - b.expense) }
  })
}

/** 최근 N개월 평균 순저축. 기록이 전혀 없는 달은 뺀다. */
export function averageNet(totals: MonthTotals[]): number {
  const active = totals.filter((t) => t.income > 0 || t.expense > 0)
  if (!active.length) return 0
  return r2(active.reduce((a, t) => a + t.net, 0) / active.length)
}

/** 그 달 수입 합(USD). income_pct 규칙의 기준이다. */
export function monthIncome(wb: Workbook, month: string): number {
  return r2(
    wb.transactions
      .filter((t) => isCounted(t) && monthOf(t) === month && String(t.type) === 'income')
      .reduce((a, t) => a + usd(t), 0)
  )
}

/** 세부예산 하나의 월별 유동비 지출. */
export function envelopeMonthly(wb: Workbook, months: string[], envelope: string): number[] {
  return months.map((m) =>
    r2(
      wb.transactions
        .filter((row) => isCounted(row) && monthOf(row) === m && String(row.envelope).trim() === envelope &&
          String(row.type) === 'expense' && String(row.kind) === 'variable')
        .reduce((a, row) => a + usd(row), 0)
    )
  )
}

/** 세부예산별 이번 달 요약(예산·실행·잔액). */
export function envelopeSummary(wb: Workbook, month: string) {
  return configList(wb.config, 'envelopes').map((envelope) => {
    const budget = budgetAmount(wb, month, envelope)
    const spent = envelopeMonthly(wb, [month], envelope)[0]
    return { envelope, budget, spent, remaining: r2(budget - spent) }
  })
}

/**
 * 이번 달 누적 유동비: 실제(오늘까지) vs 계획(예산을 일수로 균등 배분).
 * 오늘 이후의 실제는 null 이라 선이 거기서 멈춘다.
 */
export function cumulativePace(wb: Workbook, month: string, today: string) {
  const dim = daysInMonth(month)
  const todayDay = today.slice(0, 7) === month ? Number(today.slice(8, 10)) : dim
  const budget = configList(wb.config, 'envelopes').reduce((a, e) => a + budgetAmount(wb, month, e), 0)
  const daily = new Array<number>(dim).fill(0)
  wb.transactions.forEach((row) => {
    if (!isCounted(row) || monthOf(row) !== month) return
    if (String(row.type) !== 'expense' || String(row.kind) !== 'variable') return
    const d = Number(dayOf(row).slice(8, 10))
    if (d >= 1 && d <= dim) daily[d - 1] += usd(row)
  })
  let acc = 0
  const actual: Array<number | null> = daily.map((v, i) => {
    if (i + 1 > todayDay) return null
    acc += v
    return r2(acc)
  })
  const plan = daily.map((_, i) => r2((budget * (i + 1)) / dim))
  const labels = Array.from({ length: dim }, (_, i) => (i === 0 || (i + 1) % 5 === 0 ? String(i + 1) : ''))
  return { days: dim, todayDay, budget, actual, plan, labels, daily: daily.map(r2) }
}

/** 최근 N일 일별 유동비. 오늘이 마지막. */
export function recentDaily(wb: Workbook, today: string, count: number) {
  const out: Array<{ day: string; value: number }> = []
  const [y, m, d] = today.split('-').map(Number)
  for (let i = count - 1; i >= 0; i--) {
    const dt = new Date(Date.UTC(y, m - 1, d - i))
    const key = dt.toISOString().slice(0, 10)
    const v = wb.transactions
      .filter((row) => isCounted(row) && dayOf(row) === key && String(row.type) === 'expense' && String(row.kind) === 'variable')
      .reduce((a, row) => a + usd(row), 0)
    out.push({ day: key, value: r2(v) })
  }
  return out
}

/** 카테고리별 지출과 전월 대비. */
export function categoryBreakdown(wb: Workbook, month: string) {
  const prev = monthsBack(month, 2)[0]
  const sum = (m: string) => {
    const acc = new Map<string, number>()
    wb.transactions.forEach((row) => {
      if (!isCounted(row) || monthOf(row) !== m || String(row.type) !== 'expense') return
      const k = String(row.category).trim() || '(분류 없음)'
      acc.set(k, (acc.get(k) ?? 0) + usd(row))
    })
    return acc
  }
  const cur = sum(month)
  const before = sum(prev)
  return Array.from(cur.entries())
    .map(([name, amount]) => ({ name, value: r2(amount), delta: r2(amount - (before.get(name) ?? 0)) }))
    .sort((a, b) => b.value - a.value)
}

/** 이번 달 가맹점 순위(유동비). */
export function topMerchants(wb: Workbook, month: string, limit: number) {
  const acc = new Map<string, { value: number; count: number }>()
  wb.transactions.forEach((row) => {
    if (!isCounted(row) || monthOf(row) !== month || String(row.type) !== 'expense' || String(row.kind) !== 'variable') return
    const k = String(row.merchant).trim() || '(이름 없음)'
    const cur = acc.get(k) ?? { value: 0, count: 0 }
    acc.set(k, { value: cur.value + usd(row), count: cur.count + 1 })
  })
  return Array.from(acc.entries())
    .map(([name, v]) => ({ name, value: r2(v.value), count: v.count }))
    .sort((a, b) => b.value - a.value)
    .slice(0, limit)
}

export interface RecurringActual {
  row: SheetRow
  id: string
  name: string
  kind: string
  category: string
  expectedUsd: number
  actualUsd: number
  status: string
  /** 그 달에 이 정의로 묶인 원장 행(삭제 제외, 날짜순). 화면에서 "무엇이 들어왔는지" 를 펼쳐 볼 때 쓴다. */
  rows: SheetRow[]
}

/**
 * Recurring 정의의 그 달 예상 금액(USD).
 * amount_rule 이 income_pct:N 이면 그 달 수입의 N% (수입이 없으면 expected_amount). 봇과 같은 규칙.
 */
export function expectedUsdOf(wb: Workbook, row: SheetRow, month: string): number {
  const fx = configNumber(wb.config, 'fx_usd_krw', 1332)
  const amount = expectedAmountFor(row, month, monthIncome(wb, month))
  // income_pct 는 이미 USD 로 계산된 값이라 다시 환산하지 않는다.
  if (parseAmountRule(String(row.amount_rule ?? '')).type === 'income_pct') return r2(amount)
  return String(row.currency).trim().toUpperCase() === 'KRW' ? r2(amount / fx) : r2(amount)
}

/** 2주급 항목이면 그 달 급여일 목록. 아니면 빈 배열. 화면 설명에 쓴다. */
export function paydaysOf(row: SheetRow, month: string): string[] {
  const rule = parseAmountRule(String(row.amount_rule ?? ''))
  return rule.type === 'biweekly' ? biweeklyPaydays(month, rule.anchor as string) : []
}

/** 2주급 1회 금액. 2주급이 아니면 null. */
export function perCheckOf(row: SheetRow): number | null {
  const rule = parseAmountRule(String(row.amount_rule ?? ''))
  return rule.type === 'biweekly' ? Number(rule.perCheck) || 0 : null
}

export interface PaydaySlot {
  date: string
  /** 이 급여일에 붙은 원장 행. 없으면 아직 예정 행도 기록도 없다. */
  row: SheetRow | null
  /** 'confirmed' 면 들어옴, 'reserved' 면 예정 행이 있음, 'none' 이면 행 없음(예정으로 보여 준다). */
  state: 'confirmed' | 'reserved' | 'none'
}

/**
 * 2주급 수입원의 그 달 급여일별 상태. 급여일 하나에 한 줄이다.
 * 예정 행은 봇이 달을 열 때 급여일마다 만들지만, 예전 방식(한 달 한 행)으로 열린 달이나 아직 안 열린 달도
 * 급여일 줄은 똑같이 보여 준다. 행이 없는 급여일을 "들어옴" 으로 누르면 확정 행을 새로 쓴다.
 */
export function paydaySlots(source: RecurringActual, month: string): PaydaySlot[] {
  const own = source.rows.filter((t) => String(t.recurring_id).trim() === source.id && String(t.status) !== 'deleted')
  return matchPaydaySlots(paydaysOf(source.row, month), own).slots.map((slot) => ({
    date: slot.date,
    row: slot.row,
    state: !slot.row ? 'none' : isSettled(slot.row) ? 'confirmed' : 'reserved',
  }))
}

/**
 * Recurring 정의별 이번 달 실제.
 * recurring_id 로 묶인 행을 합한다. variable 정의는 같은 category 의 기록도 합한다(사전이 category 만 남긴 경우).
 */
export function recurringActuals(wb: Workbook, month: string, type: 'income' | 'expense' | 'transfer'): RecurringActual[] {
  return wb.recurring
    .filter((row) => recurringTypeOf(row) === type)
    .map((row) => {
      const id = String(row.id).trim()
      const kind = String(row.kind || 'fixed').trim()
      const category = String(row.category).trim()
      const hits = wb.transactions.filter((t) => {
        if (monthOf(t) !== month || String(t.status) === 'deleted') return false
        if (String(t.recurring_id).trim() === id) return true
        return kind !== 'fixed' && isCounted(t) && String(t.type) === type && !String(t.recurring_id).trim() && String(t.category).trim() === category
      })
      const counted = hits.filter(isCounted)
      const actual = r2(counted.reduce((a, t) => a + usd(t), 0))
      const status = counted.length ? String(counted[counted.length - 1].status) : hits.length ? String(hits[hits.length - 1].status) : ''
      const rows = hits.slice().sort((a, b) => dayOf(a).localeCompare(dayOf(b)) || a._row - b._row)
      return { row, id, name: String(row.name) || id, kind, category, expectedUsd: expectedUsdOf(wb, row, month), actualUsd: actual, status, rows }
    })
}

/** 수입 계획 요약. */
export function incomePlan(wb: Workbook, month: string) {
  const sources = recurringActuals(wb, month, 'income').filter((s) => String(s.row.active).trim().toUpperCase() !== 'N')
  const expectedTotal = r2(sources.reduce((a, s) => a + s.expectedUsd, 0))
  const actualTotal = monthIncome(wb, month)
  return { sources, expectedTotal, actualTotal }
}

/** 저축(type=transfer) 계획과 실행. 먼저 저축의 진행률이다. */
export function savingsPlan(wb: Workbook, month: string) {
  const items = recurringActuals(wb, month, 'transfer').filter((s) => String(s.row.active).trim().toUpperCase() !== 'N')
  return {
    items,
    expected: r2(items.reduce((a, s) => a + s.expectedUsd, 0)),
    actual: r2(items.reduce((a, s) => a + s.actualUsd, 0)),
  }
}

/** active 고정비(type=expense, kind=fixed)의 월 예상 합(USD). 비상금 목표의 기준이다. */
export function fixedMonthlyExpense(wb: Workbook, month: string): number {
  return r2(
    wb.recurring
      .filter((r) => recurringTypeOf(r) === 'expense' && String(r.kind || 'fixed').trim() === 'fixed' && String(r.active).trim().toUpperCase() === 'Y')
      .reduce((a, r) => a + expectedUsdOf(wb, r, month), 0)
  )
}

/**
 * 비상금: 고정비 N개월치(Config.emergency_fund_months, 기본 3)를 목표로,
 * 최신 자산 스냅샷 중 아무 때나 빼 쓸 수 있는 돈(계좌 잔액)이 몇 개월분인지 본다.
 * 연금·401k 는 당장 못 쓰는 돈이라 넣지 않는다.
 */
export function emergencyFund(wb: Workbook, month: string) {
  const months = configNumber(wb.config, 'emergency_fund_months', 3)
  const monthly = fixedMonthlyExpense(wb, month)
  const assets = latestAssetsTotal(wb)
  const target = r2(monthly * months)
  const covered = monthly > 0 ? r2(assets.liquid / monthly) : null
  return { months, monthly, target, assets: assets.liquid, assetsTotal: assets.total, assetsDate: assets.date, covered }
}

export interface AssetGroup {
  kind: AssetKind
  total: number
  rows: Array<{ row: SheetRow; usd: number }>
}

/** 최신 스냅샷을 종류별로 묶는다. 행이 없는 종류는 뺀다. 합계 큰 순. */
export function assetsByKind(wb: Workbook): AssetGroup[] {
  const fx = configNumber(wb.config, 'fx_usd_krw', 1332)
  const groups = new Map<string, AssetGroup>()
  latestAssetRows(wb).forEach((row) => {
    const kind = assetKindOf(row)
    const g = groups.get(kind.id) ?? { kind, total: 0, rows: [] }
    const usd = r2(assetUsd(row, fx))
    g.total = r2(g.total + usd)
    g.rows.push({ row, usd })
    groups.set(kind.id, g)
  })
  return ASSET_KINDS.map((k) => groups.get(k.id)).filter((g): g is AssetGroup => Boolean(g))
}

/**
 * 부채 목록을 USD 로 맞추고 상환 종료를 계산한다.
 * payoffMonths 는 이자를 반영한 값이고 remaining 은 시트의 남은 회차다. 둘이 다르면 이자를 과소평가한 것이다.
 */
export function debtSchedule(wb: Workbook, today: string) {
  const fx = configNumber(wb.config, 'fx_usd_krw', 1332)
  const toUsd = (row: SheetRow, key: string) => {
    const v = Number(row[key]) || 0
    return String(row.currency).trim().toUpperCase() === 'KRW' ? r2(v / fx) : v
  }
  const [y, m] = today.split('-').map(Number)
  const endOf = (months: number) => {
    const end = new Date(Date.UTC(y, m - 1 + months, 1))
    return `${end.getUTCFullYear()}-${String(end.getUTCMonth() + 1).padStart(2, '0')}`
  }
  return wb.debts
    .map((row) => {
      const remaining = Number(row.remaining_count) || 0
      const rate = Number(row.rate_pct) || 0
      const amortized = payoffMonths(Number(row.principal) || 0, rate, Number(row.monthly_payment) || 0)
      return {
        row,
        id: String(row.id),
        name: String(row.name),
        principalUsd: toUsd(row, 'principal'),
        monthlyUsd: toUsd(row, 'monthly_payment'),
        remaining,
        amortized,
        rate,
        currency: String(row.currency || 'USD').trim().toUpperCase(),
        payoff: endOf(amortized ?? remaining),
        linked: String(row.recurring_id ?? '').trim(),
        /** 남은 원금이 0 이하면 상환이 끝난 부채다. 요약·순위에서 빼고 "상환 완료" 목록에 둔다. */
        paidOff: (Number(row.principal) || 0) <= 0,
      }
    })
    .sort((a, b) => b.principalUsd - a.principalUsd)
}

/** 부채 요약: 가중 평균 이율, 이율이 가장 높은 부채(눈사태 대상), 원화 부채 노출. */
export function debtOverview(debts: ReturnType<typeof debtSchedule>) {
  const totalPrincipal = debts.reduce((a, d) => a + d.principalUsd, 0)
  const totalMonthly = debts.reduce((a, d) => a + d.monthlyUsd, 0)
  const weightedRate = totalPrincipal > 0 ? debts.reduce((a, d) => a + d.rate * d.principalUsd, 0) / totalPrincipal : 0
  const avalanche = debts.filter((d) => d.principalUsd > 0).sort((a, b) => b.rate - a.rate)[0] ?? null
  const krwPrincipalUsd = debts.filter((d) => d.currency === 'KRW').reduce((a, d) => a + d.principalUsd, 0)
  return { totalPrincipal: r2(totalPrincipal), totalMonthly: r2(totalMonthly), weightedRate, avalanche, krwPrincipalUsd: r2(krwPrincipalUsd) }
}

/** 자산 스냅샷 날짜별 합계(USD). 오래된 순. */
export function assetsHistory(wb: Workbook) {
  const fx = configNumber(wb.config, 'fx_usd_krw', 1332)
  const acc = new Map<string, number>()
  wb.assets.forEach((row) => {
    const d = String(row.snapshot_date).slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return
    acc.set(d, (acc.get(d) ?? 0) + assetUsd(row, fx))
  })
  return Array.from(acc.entries())
    .map(([date, total]) => ({ date, total: r2(total) }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** 그 달 수입으로 센 원장 행(monthIncome 과 같은 기준). 최근 날짜가 위로 온다. */
export function monthIncomeRows(wb: Workbook, month: string): SheetRow[] {
  return wb.transactions
    .filter((t) => isCounted(t) && monthOf(t) === month && String(t.type) === 'income')
    .sort((a, b) => dayOf(b).localeCompare(dayOf(a)) || b._row - a._row)
}

/**
 * 십일조 정의. Recurring 에서 amount_rule 이 income_pct 인 항목을 찾는다.
 * 이름에 "십일조" 가 들어간 것, 그다음 사용 중(active=Y)인 것을 먼저 고른다. 없으면 null.
 */
export function titheDefinition(wb: Workbook): { row: SheetRow; id: string; name: string; category: string; pct: number } | null {
  const candidates = wb.recurring.filter((r) => parseAmountRule(String(r.amount_rule ?? '')).type === 'income_pct')
  if (!candidates.length) return null
  const score = (r: SheetRow) =>
    (String(r.name).includes('십일조') ? 2 : 0) + (String(r.active).trim().toUpperCase() === 'Y' ? 1 : 0)
  const row = candidates.slice().sort((a, b) => score(b) - score(a))[0]
  const pct = Number(parseAmountRule(String(row.amount_rule)).pct) || 10
  return { row, id: String(row.id).trim(), name: String(row.name) || '십일조', category: String(row.category).trim(), pct }
}

export interface TitheMonth {
  month: string
  /** 그 달 들어온 수입(USD). */
  income: number
  /** 수입 × 비율. 내야 할 십일조. */
  due: number
  /** 실제로 낸 금액(집행된 행만). */
  paid: number
  /** 아직 예정·선반영인 금액. 낸 것으로 세지 않는다. */
  pending: number
  /** due - paid. 양수면 덜 냈다. */
  balance: number
  paidRows: SheetRow[]
}

/**
 * 달마다 수입의 N% 와 실제로 낸 십일조를 비교한다.
 * 낸 금액: 십일조 정의(recurring_id)로 묶인 행, 또는 같은 카테고리로 적힌 지출 중 집행된 것(active·confirmed).
 */
export function titheReport(wb: Workbook, months: string[], pct: number, def: { id: string; category: string } | null): TitheMonth[] {
  return months.map((month) => {
    const income = monthIncome(wb, month)
    const hits = def
      ? wb.transactions.filter((t) => {
          if (monthOf(t) !== month || String(t.status) === 'deleted') return false
          if (String(t.recurring_id ?? '').trim() === def.id) return true
          return (
            def.category !== '' &&
            String(t.type) === 'expense' &&
            !String(t.recurring_id ?? '').trim() &&
            String(t.category ?? '').trim() === def.category
          )
        })
      : []
    const paidRows = hits.filter(isSettled).sort((a, b) => dayOf(b).localeCompare(dayOf(a)))
    const paid = r2(paidRows.reduce((a, t) => a + usd(t), 0))
    const pending = r2(hits.filter((t) => !isSettled(t)).reduce((a, t) => a + usd(t), 0))
    const due = r2((income * pct) / 100)
    return { month, income, due, paid, pending, balance: r2(due - paid), paidRows }
  })
}
