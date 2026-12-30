import { useMemo } from 'react'
import {
  ComposedChart,
  Bar,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from 'recharts'
import type { KivaLoan } from '../types'
import { useI18n } from '../i18n'
import { MONTH_FORMAT } from '../../server/repaymentSchedule.mjs'

export default function RepaymentGraph({ loan, height }: { loan: KivaLoan; height: number }) {
  const { t, date, currency, percent } = useI18n()
  const data = useMemo(() => (loan.kl_repayments ?? []).map(p => ({
    label: p.date ? date(p.date, MONTH_FORMAT) : p.display,
    amount: p.amount, percent: p.percent ?? 0,
  })), [loan.kl_repayments, date])
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart
        data={data}
        layout="vertical"
        margin={{ left: 40, right: 10, top: 5, bottom: 5 }}
        barCategoryGap="25%"
      >
        {/* dataMax domain mimics highcharts: largest repayment spans the plot */}
        <XAxis xAxisId="amount" type="number" domain={[0, 'dataMax']} hide />
        <XAxis xAxisId="pct" type="number" domain={[0, 100]} hide />
        {/* label every month like the original (9px, rows compress as months grow) */}
        <YAxis dataKey="label" type="category" tick={{ fontSize: 9 }} width={60} interval={0} />
        <Tooltip
          formatter={(value, name) =>
            name === t('repayment')
              ? currency(value, 2)
              : percent(value, 1)
          }
        />
        {/* Bars and area are themed tokens held at 3:1 against each other (themeContrast.test.ts) */}
        {/* no barSize: bars scale with the row band (50% bar, 50% gap) */}
        <Bar
          xAxisId="amount"
          dataKey="amount"
          fill="var(--kl-chart-bar)"
          // A hairline in the surface colour parts each bar from the area behind
          // it by shape as well as by tone, which is what a colour-blind reader needs.
          stroke="var(--kl-surface)"
          strokeWidth={1}
          name={t('repayment')}
          isAnimationActive={false}
        />
        <Area
          xAxisId="pct"
          dataKey="percent"
          stroke="var(--kl-chart-ink)"
          fill="var(--kl-chart-area)"
          fillOpacity={1}
          name={t('cumulative_percent')}
          isAnimationActive={false}
        />
      </ComposedChart>
    </ResponsiveContainer>
  )
}
