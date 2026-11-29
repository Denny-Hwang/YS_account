/**
 * apps-script/src 의 순수 모듈 타입 선언.
 * 실제 구현은 그 파일들에 있고, vite.config.ts 의 gasSharedModules 플러그인이
 * ESM export 를 붙여서 넘겨 준다. 여기서는 타입만 알려 준다.
 */

declare module '@shared/Budget.js' {
  export type Signal = 'green' | 'yellow' | 'red'
  export interface EnvelopeStatus {
    budget: number
    spentBeforeToday: number
    spentToday: number
    spentTotal: number
    remaining: number
    remainingDays: number
    /** 오늘 아침 기준 하루치. */
    allowanceToday: number
    /** 하루치에서 오늘 쓴 만큼 뺀 "지금 남은 오늘치". 먼저 보여 줄 숫자. */
    allowanceLeftToday: number
    plannedPaceToDate: number
    deltaVsPlan: number
    signal: Signal
  }
  export interface EnvelopeStatusInput {
    budget: number
    transactions: Array<Record<string, unknown>>
    envelope: string
    today: string
  }
  export function envelopeStatus(input: EnvelopeStatusInput): EnvelopeStatus
  export function formatStatusLine(status: EnvelopeStatus, envelopeName: string): string
  export function formatStatusShort(status: EnvelopeStatus, envelopeName: string): string
  export function formatUsd(n: number): string
  export function formatSigned(n: number): string
  export function daysInMonth(yyyyMm: string): number
  export function remainingDaysInclToday(today: string): number
  export function roundCents(n: number): number
  export function signalOf(status: { budget: number; remaining: number; deltaVsPlan: number }): Signal
  export function signalGlyph(signal: Signal): string
  /** 예산에 반영되는 상태인가. active | confirmed | committed */
  export function isSpentStatus(status: unknown): boolean
  /** 실제 집행이 끝난 상태인가. active | confirmed */
  export function isSettledStatus(status: unknown): boolean
  /** 이 거래가 그 달 그 세부예산의 유동비 지출로 세어지는가. envelopeStatus 와 같은 기준. */
  export function isVariableExpense(tx: Record<string, unknown>, envelope: string, month: string): boolean
}

declare module '@shared/Parser.js' {
  export interface ParseContext {
    today: string
    defaultCurrency: string
    fxUsdKrw: number
    incomeHints?: string[]
  }
  export interface AmountCandidate {
    amount: number
    currency: string
  }
  export interface ParsedMessage {
    intent: 'record' | 'query' | 'undo' | 'move' | 'unknown'
    type: string
    amount: number | null
    currency: string
    amount_usd: number | null
    amountCandidates: AmountCandidate[]
    ambiguous: boolean
    refund: boolean
    date: string
    merchantText: string
    merchantTextRaw: string
    memo: string
    confidence: 'high' | 'low'
    moveFrom?: string
    moveTo?: string
  }
  export function parseMessage(text: string, ctx: ParseContext): ParsedMessage | null
}

declare module '@shared/Classifier.js' {
  export function classify<T extends Record<string, unknown>>(
    merchantText: string,
    merchants: T[]
  ): T | null
  export function normalize(s: unknown): string
}

declare module '@shared/LedgerRules.js' {
  export interface AmountRule {
    type: 'fixed' | 'income_pct' | 'biweekly'
    pct?: number
    perCheck?: number
    anchor?: string
  }
  export function parseAmountRule(rule: string): AmountRule
  export function biweeklyPaydays(month: string, anchor: string): string[]
  /** 급여일마다 원장 행을 짝지운다(가장 가까운 급여일, 7일 이내). */
  export function matchPaydaySlots<T extends Record<string, unknown>>(
    paydays: string[],
    rows: T[]
  ): { slots: Array<{ date: string; row: T | null }>; extras: T[] }
  /** 둘로 나뉜 건별 수입원을 합칠 때 옮길 원장·가맹점 사전 행과 바꿀 값. index 는 넘긴 배열의 위치. */
  export function sourceMergePlan(
    from: Record<string, unknown>,
    to: Record<string, unknown>,
    transactions: Array<Record<string, unknown>>,
    merchants: Array<Record<string, unknown>>
  ): {
    transactions: Array<{ index: number; patch: Record<string, string> }>
    merchants: Array<{ index: number; patch: Record<string, string> }>
  }
  /** 'YYYY-MM-DD' 의 요일 한 글자('일'~'토'). 날짜가 아니면 빈 문자열. */
  export function weekdayLabel(ymd: string): string
  export interface PeriodReport {
    from: string
    to: string
    months: string[]
    /** 월평균을 셀 때 쓰는 달 수(아직 안 온 달 제외, 최소 1) */
    elapsedMonths: number
    income: number
    expense: number
    net: number
    monthly: Array<{ month: string; income: number; expense: number; net: number }>
    incomeGroups: Array<{ name: string; value: number; count: number }>
    expenseGroups: Array<{ name: string; value: number; count: number }>
    /** 기간 안의 실제 기록(최신순). index 는 넘긴 transactions 배열의 위치 */
    items: Array<{ index: number; date: string; type: string; group: string; amount: number }>
    /** 기간 안의 예정·선반영 기록. 수입·지출에 넣지 않았다 */
    pending: { count: number; income: number; expense: number }
  }
  /** 기간(양끝 포함)의 실제 수입·지출 요약. 예정·선반영·삭제·저축 이동은 세지 않는다. */
  export function periodReport(
    transactions: Array<Record<string, unknown>>,
    sources: Array<Record<string, unknown>>,
    from: string,
    to: string,
    todayMonth: string
  ): PeriodReport
  /** 'biweekly:<금액>@<기준일>'. 값이 틀리면 빈 문자열. */
  export function biweeklyRuleString(perCheck: number, anchor: string): string
  export function expectedAmountFor(
    definition: Record<string, unknown>,
    month: string,
    monthIncome: number
  ): number
  export function pickConfirmTarget<T extends Record<string, unknown>>(
    monthRows: T[],
    recurringId: string
  ): { target: T | null; confirmedCount: number }
  export function matchRecurringName<T extends Record<string, unknown>>(text: string, definitions: T[]): T | null
  /** 고정 항목의 금액이 미리 정해졌는지. fixed 면 달이 열릴 때 committed 로 잡힌다. */
  export function recurringCertainty(definition: Record<string, unknown>): 'fixed' | 'variable'
  export function initialRecurringStatus(definition: Record<string, unknown>): 'committed' | 'expected'
  /** 아직 집행 전인 예약 상태인가. expected | committed */
  export function isReservedStatus(status: unknown): boolean
  export function undoPlan(
    row: Record<string, unknown>,
    memo: { mode?: string; previous?: Record<string, unknown> } | null,
    fallbackExpected: Record<string, unknown> | null
  ): { action: 'delete' | 'revert'; patch: Record<string, unknown> }
  export function nextMonthBudgets(
    prevBudgets: Array<{ envelope: string; amount: number; carryover: string }>,
    statusByEnvelope: Record<string, { remaining: number }>,
    overspendEnvelope: string
  ): Array<{ envelope: string; amount: number; carryover: string; note: string }>
  export function amortizeOnce(
    principal: number,
    ratePct: number,
    payment: number
  ): { interest: number; principalPaid: number; newPrincipal: number }
  export function payoffMonths(principal: number, ratePct: number, payment: number): number | null
  export function monthScore(
    totals: { income: number; expense: number },
    envelopeStatuses: Array<{ remaining: number }>,
    deviationCount: number
  ): { savingRate: number | null; withinBudget: number; envelopes: number; deviations: number }
}
